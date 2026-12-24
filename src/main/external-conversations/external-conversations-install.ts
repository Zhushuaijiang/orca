import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  installLeaveLines,
  leaveLineReplyId,
  leaveLines,
  type LeaveLinesCloud
} from './external-conversation-leave-lines'
import { localLeaveLineJournalDeps } from './local-connector-replies'
import type { AgentTransitionDetector } from '../agent-hooks/observations/agent-transition-detector'
import type { RuntimeWorktreeLifecycleEvent } from '../runtime/workspaces/lifecycle/worktree-lifecycle-event'
import { createRuntimePlaceNamer, type LarkPlaceNameResolver } from './external-conversation-place'
import type { ConnectorRefResolver } from '../connector-cloud/connector-ref-resolution'
import type { Bot } from '../../shared/bot-types'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { SlackMirror } from './slack-mirror'
import { connectorTurnImages } from './connector-turn-images'
import type { SlackMirrorCloud } from './slack-mirror-cloud'
import { DeliveryReceipts, type DeliveryReceiptDb } from './external-conversation-delivery-receipts'
import { orchestrationDbClassLoading } from '../runtime/orchestration/db/orchestration-db-class'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { markThreadSeen } from './external-conversation-link-writes'
import type { ConnectorInboundFile, DingTalkFileDownload } from './external-conversation-types'
import { ExternalConversationSeam } from './external-conversation-seam'
import type { UnlinkedConversation } from './external-conversation-host'
import {
  connectorReplyOutbox,
  type ConnectorReplyOutbox
} from './external-conversation-reply-outbox-install'
import { endRestartCutTurns, heldTurnEnds } from './external-conversation-restart-cuts'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { threadActsFor } from '../../shared/bots/bot-acts-for'
import {
  readBotConversationActsFor,
  type BotConversationActsForSources
} from '../bots/bot-conversation-acts-for'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import {
  CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE,
  type ConnectorCloudFeature
} from '../../shared/connector-cloud-features'
import { ownsHostReadMarks } from '../bots/team-share/teammate-rules'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import { runtimeChatHost } from './external-conversation-chat'
import { wakeReplyDrainers } from './connector-replies-filled'

/** The seam is local and subscribes to nothing until watched, so it lives for the process, built on first use. */
export function installExternalConversations(
  store:
    | (ExternalConversationLinkStore & {
        getBots?: () => readonly Bot[]
        flushPendingOrThrowAsync?: RuntimeStore['flushPendingOrThrowAsync']
      })
    | null,
  runtime: {
    getOrchestrationDb: () => DeliveryReceiptDb & OrchestrationDb
    getExistingOrchestrationDb: BotConversationActsForSources['getExistingOrchestrationDb']
    listAutomationRuns: BotConversationActsForSources['listAutomationRuns']
    showAutomation: BotConversationActsForSources['showAutomation']
    onWorktreeLifecycle: (listener: (event: RuntimeWorktreeLifecycleEvent) => void) => () => void
    agentTransitions: Pick<AgentTransitionDetector, 'latestRow' | 'subscribe'>
    onConversationLinked?: () => void
    onConversationUnlinked?: (dropped: UnlinkedConversation) => void
    ensureStructuredAgentSessionHost?: () => Promise<unknown>
    /** Settles once this start continued what the last run cut, naming what it did not. */
    structuredAgentSessionLaunchContinuation?: {
      continued: Promise<{ cutByLastRun: ReadonlySet<string> }>
    }
    getConnectorCloud?: () =>
      | (SlackMirrorCloud & {
          refResolver(): ConnectorRefResolver | null
          orcaAccountName(): string
          repliesFilled(): void
          reply: LeaveLinesCloud['reply']
        })
      | null
    getDingTalk?: () => {
      downloadAskerImages(request: {
        botId: string
        images: readonly { downloadCode: string; robotCode: string }[]
        agent?: string
        signal: AbortSignal
      }): Promise<string[]>
      downloadAskerFiles(request: {
        botId: string
        files: readonly DingTalkFileDownload[]
        signal: AbortSignal
      }): Promise<ConnectorInboundFile[]>
      placeLabel(botId: string, placeId: string): string | null
    } | null
    telegramHost?: { repliesFilled(): void } | null
    larkHost?: { repliesFilled(): void; placeNames?: { resolve: LarkPlaceNameResolver } } | null
    botItems?: { slackDrain?: { onConversationSettled(externalId?: string): void } | null }
  }
): {
  current(): ExternalConversationSeam | null
  /** Posts the owner's Orca-typed messages to their bot chats' Slack threads; lives with the seam. */
  slackMirror(): SlackMirror | null
  /** A bot thread in this chat is no longer new, on every client; a teammate's read leaves it (rule 6). */
  threadSeen(sessionId: string, reader: RpcCallerScope | undefined): void
} {
  if (!store) {
    return { current: () => null, slackMirror: () => null, threadSeen: () => {} }
  }
  let seam: ExternalConversationSeam | null = null
  let mirror: SlackMirror | null = null
  const linked = () => runtime.onConversationLinked?.()
  const current = (): ExternalConversationSeam => {
    if (seam) {
      return seam
    }
    const made = (signal: AbortSignal) =>
      new SlackMirror({
        store,
        cloud: () => runtime.getConnectorCloud?.() ?? null,
        orcaName: () => runtime.getConnectorCloud?.()?.orcaAccountName() ?? '',
        botSetting: (botId) => store.getBots?.().find((bot) => bot.id === botId)?.slackMirror,
        readMessage: async (sessionId, itemId) => {
          const reads = await getStructuredAgentSessionHost()?.journalReads(sessionId)
          const item = await reads?.item(itemId)
          return item?.body.kind === 'message' ? item.body : null
        },
        emitTurnEnd: (event) => seam?.tellTurnEnd(event) ?? false,
        onLinked: linked,
        signal
      })
    let replyOutbox: ConnectorReplyOutbox | null = null
    const lines = leaveLines({
      store,
      cloud: () => runtime.getConnectorCloud?.() ?? null,
      ...localLeaveLineJournalDeps(
        () => Promise.resolve(runtime.ensureStructuredAgentSessionHost?.()),
        () => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null,
        () => wakeReplyDrainers(runtime),
        leaveLineReplyId
      ),
      ...(store.flushPendingOrThrowAsync
        ? {
            flush: () =>
              store.flushPendingOrThrowAsync!({
                drainToStableGeneration: false,
                trackedOnly: true
              })
          }
        : {})
    })
    installLeaveLines(lines)
    const restartCuts = heldTurnEnds(() => seam)
    const ensureAttachmentStore = async (): Promise<void> => {
      if (!getAgentSessionAttachmentStore()) {
        await runtime.ensureStructuredAgentSessionHost?.().catch(() => undefined)
      }
    }
    seam = new ExternalConversationSeam({
      slackMirror: () => mirror,
      watched: () => {
        mirror?.flushHeld()
        restartCuts.flush()
        replyOutbox?.flushLocalTurnReplies()
        // Lines a quit or a reset cut short; a turn still running posts its own as it ends.
        lines.resume((link) => seam?.replyTarget(link.paneKey)?.turnId ?? null)
      },
      replyFill: () => replyOutbox?.fill ?? null,
      enqueueLocalTurnReply: (event, mode) =>
        replyOutbox?.enqueueLocalTurnReply(event, mode) ?? false,
      unwatchedChatHost: runtimeChatHost({
        ensureStructuredAgentSessionHost: async () => {
          await runtime.ensureStructuredAgentSessionHost?.()
        }
      }),
      replyAdmitted: (sessionId) => replyOutbox?.admitted(sessionId),
      store,
      receipts: new DeliveryReceipts(
        () => runtime.getOrchestrationDb(),
        orchestrationDbClassLoading
      ),
      onWorkspaceRemoved: (listener) =>
        runtime.onWorktreeLifecycle((event) => {
          if (event.kind === 'removed') {
            listener(event.worktreeId)
          }
        }),
      readHookRow: (paneKey) => runtime.agentTransitions.latestRow(paneKey),
      onAgentPaneChange: (listener) => runtime.agentTransitions.subscribe(listener),
      onLinked: () => runtime.onConversationLinked?.(),
      onUnlinked: (dropped) => runtime.onConversationUnlinked?.(dropped),
      onTurnEndSettled: (id) => runtime.botItems?.slackDrain?.onConversationSettled(id),
      chatHost: getStructuredAgentSessionHost,
      // Cloud downloads through Orca Cloud's `read --download`; DingTalk downloads locally after Stream ACK.
      askerImages: (() => {
        const cloudImages = connectorTurnImages({
          cloud: () => runtime.getConnectorCloud?.() ?? null
        })
        return async (request) => {
          if (request.conversation.source === 'dingtalk') {
            if (!request.dingtalkImages?.length) {
              return []
            }
            await ensureAttachmentStore()
            return (
              (await runtime.getDingTalk?.()?.downloadAskerImages({
                botId: request.botId,
                images: request.dingtalkImages,
                agent: request.agent,
                signal: request.signal
              })) ?? []
            )
          }
          await ensureAttachmentStore()
          return await cloudImages(request)
        }
      })(),
      askerFiles: async (request) => {
        if (request.conversation.source !== 'dingtalk' || !request.dingtalkFiles?.length) {
          return []
        }
        await ensureAttachmentStore()
        return (
          (await runtime.getDingTalk?.()?.downloadAskerFiles({
            botId: request.botId,
            files: request.dingtalkFiles,
            signal: request.signal
          })) ?? []
        )
      },
      namePlace: createRuntimePlaceNamer(runtime),
      // Keyed by the chat's /clear root, as it was recorded.
      actsForOf: (sessionId) => {
        const recorded = readBotConversationActsFor(
          runtime,
          isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
        )
        return recorded && threadActsFor(recorded.actsFor)
      },
      freesGoneChats: () =>
        runtime
          .getConnectorCloud?.()
          ?.cloudFeatures()
          ?.has('threads.owner' satisfies ConnectorCloudFeature) === true,
      promptsAudience: () =>
        runtime
          .getConnectorCloud?.()
          ?.cloudFeatures()
          ?.has(CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE) === true
    })
    mirror = made(seam.signal)
    replyOutbox = connectorReplyOutbox(store, runtime, seam.signal)
    endRestartCutTurns(
      store,
      runtime.structuredAgentSessionLaunchContinuation,
      seam.signal,
      restartCuts.tell
    )
    return seam
  }
  return {
    current,
    slackMirror: () => (current(), mirror),
    threadSeen: (sessionId, reader) => {
      if (ownsHostReadMarks(reader) && markThreadSeen(store, sessionId)) {
        runtime.onConversationLinked?.()
      }
    }
  }
}
