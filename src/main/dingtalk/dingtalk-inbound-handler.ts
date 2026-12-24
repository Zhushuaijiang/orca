import { BARE_MENTION_NOTE } from '../connector-cloud/connector-delivery-notes'
import { isQuietBotResult } from '../../shared/bot-quiet-result'
import type { Bot, BotDingTalk } from '../../shared/bot-types'
import { CHAT_GONE_REFUSAL } from '../../shared/connectors/connector-cloud-contract'
import type { DingTalkUnauthorizedAttempt } from '../../shared/dingtalk/dingtalk-connector-types'
import {
  imageExtension,
  MAX_ASKER_IMAGE_BYTES,
  MAX_ASKER_IMAGES
} from '../external-conversations/connector-asker-images'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type {
  ConnectorInboundFile,
  DingTalkFileDownload,
  DingTalkImageDownload
} from '../external-conversations/external-conversation-types'
import { PI_UNSHRUNK_IMAGE_LIMITS } from '../pi/rpc/prompts/rpc-prompt'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { DingTalkCredentialStore } from './dingtalk-credential-store'
import {
  downloadDingTalkInboundFiles,
  type DingTalkAttachmentStoreWith
} from './dingtalk-inbound-files'
import { redactDingTalkSecrets } from './dingtalk-markdown-format'
import { parseAndAuthorizeDingTalkCallback } from './dingtalk-message-parser'
import type { DingTalkOpenApiClient } from './dingtalk-openapi-client'
import type { DingTalkReplyContextStore } from './dingtalk-reply-context-store'

const MAX_UNAUTHORIZED_PER_BOT = 20
const MAX_GLOBAL_UNAUTHORIZED = 1_000
const MAX_DEDUPE_TURN_ENDS = 500

export type DingTalkInboundHandlerDeps = {
  api: DingTalkOpenApiClient
  credentials: DingTalkCredentialStore
  replyContexts: DingTalkReplyContextStore
  botsEnabled: () => boolean
  isFenced: () => boolean
  listBots: () => readonly Bot[]
  updateBot: (
    botId: string,
    edit: (bot: Bot) => { dingtalk?: BotDingTalk | null; addMembers?: Bot['members'] } | null
  ) => Promise<Bot>
  getSeam: () => ExternalConversationSeam | null
  conversationHost: () => ExternalConversationHost
  ensureSeamWatch: () => void
  sendConversationText: (
    botId: string,
    externalId: string,
    turnId: number | null,
    text: string
  ) => Promise<void>
  notifyChanged: () => void
  storeAttachment?: (name: string, bytes: Buffer) => Promise<string>
  storeAttachmentWith?: DingTalkAttachmentStoreWith
  now: () => number
}

export class DingTalkInboundHandler {
  private readonly recentUnauthorized = new Map<string, DingTalkUnauthorizedAttempt[]>()
  private readonly sentTurnEnds = new Map<string, number>()

  constructor(private readonly deps: DingTalkInboundHandlerDeps) {}

  recentUnauthorizedForBot(botId: string): DingTalkUnauthorizedAttempt[] {
    return [...(this.recentUnauthorized.get(botId) ?? [])]
  }

  removeUnauthorizedSender(botId: string, staffId: string): void {
    const remaining = (this.recentUnauthorized.get(botId) ?? []).filter(
      (entry) => entry.staffId !== staffId
    )
    if (remaining.length > 0) {
      this.recentUnauthorized.set(botId, remaining)
    } else {
      this.recentUnauthorized.delete(botId)
    }
  }

  forgetBot(botId: string): void {
    this.recentUnauthorized.delete(botId)
  }

  /** Downloads inbound DingTalk images asynchronously inside `deliverToChat` after Stream ACK. */
  async downloadAskerImages(request: {
    botId: string
    images: readonly DingTalkImageDownload[]
    agent?: string
    signal: AbortSignal
  }): Promise<string[]> {
    const credentials = await this.deps.credentials.read(request.botId).catch(() => null)
    if (!credentials) {
      return []
    }
    const storeFile =
      this.deps.storeAttachment ??
      (async (name: string, bytes: Buffer) => {
        const attachments = getAgentSessionAttachmentStore()
        if (!attachments) {
          throw new Error('no attachment store')
        }
        return await attachments.storeFile(name, bytes)
      })
    const maxImageBytes =
      request.agent === 'pi'
        ? Math.min(MAX_ASKER_IMAGE_BYTES, PI_UNSHRUNK_IMAGE_LIMITS.image)
        : MAX_ASKER_IMAGE_BYTES
    let remainingTotalBytes =
      request.agent === 'pi'
        ? PI_UNSHRUNK_IMAGE_LIMITS.total
        : MAX_ASKER_IMAGES * MAX_ASKER_IMAGE_BYTES

    const paths: string[] = []
    for (const [index, image] of request.images.slice(0, MAX_ASKER_IMAGES).entries()) {
      const limit = Math.min(maxImageBytes, remainingTotalBytes)
      if (limit <= 0 || request.signal.aborted) {
        break
      }
      try {
        const bytes = await this.deps.api.downloadMessageFile(credentials, {
          downloadCode: image.downloadCode,
          robotCode: image.robotCode,
          maxBytes: limit,
          signal: request.signal
        })
        const extension = bytes && imageExtension(bytes)
        if (!bytes || !extension) {
          continue
        }
        paths.push(await storeFile(`dingtalk-image-${index + 1}${extension}`, bytes))
        remainingTotalBytes -= bytes.byteLength
      } catch {
        // Ignore failed image download so text delivery still proceeds.
      }
    }
    return paths
  }

  /** Downloads inbound DingTalk ordinary files asynchronously inside `deliverToChat` after Stream ACK. */
  async downloadAskerFiles(request: {
    botId: string
    files: readonly DingTalkFileDownload[]
    signal: AbortSignal
  }): Promise<ConnectorInboundFile[]> {
    return await downloadDingTalkInboundFiles(
      {
        api: this.deps.api,
        credentials: this.deps.credentials,
        storeAttachmentWith: this.deps.storeAttachmentWith
      },
      request
    )
  }

  /**
   * Synchronous inbound handler executed BEFORE StreamClient sends the CALLBACK ACK (Hard Gate 1).
   * `seam.start` synchronously commits SQLite `DeliveryReceipts` and enqueues on `ConversationChain`
   * before its first `await`; image download and agent execution proceed asynchronously afterward.
   */
  handleInboundCallback(botId: string, rawPayload: unknown): void {
    if (this.deps.isFenced() || !this.deps.botsEnabled()) {
      return
    }
    const bot = this.deps.listBots().find((entry) => entry.id === botId)
    if (!bot?.dingtalk || bot.paused || bot.dingtalk.disconnected) {
      return
    }
    const parsed = parseAndAuthorizeDingTalkCallback(
      rawPayload,
      { ...bot, dingtalk: bot.dingtalk },
      this.deps.now
    )
    if (parsed.kind === 'ignored') {
      return
    }
    if (parsed.kind === 'unauthorized') {
      this.recordUnauthorized(botId, parsed.attempt)
      return
    }

    this.deps.replyContexts.recordInbound(parsed.route, parsed.slot)
    if (parsed.route.robotCode && bot.dingtalk.robotCode !== parsed.route.robotCode) {
      void this.deps
        .updateBot(botId, (saved) =>
          saved.dingtalk
            ? { dingtalk: { ...saved.dingtalk, robotCode: parsed.route.robotCode } }
            : null
        )
        .catch(() => undefined)
    }

    const seam = this.deps.getSeam()
    if (!seam) {
      return
    }
    this.deps.ensureSeamWatch()
    const startInput = {
      agent: bot.agent,
      target: { kind: 'bot' as const, botId: bot.id },
      prompt: parsed.prompt,
      asker: parsed.asker,
      ...(parsed.bareMention ? { note: BARE_MENTION_NOTE } : {}),
      ...(parsed.images.length > 0 ? { dingtalkImages: parsed.images } : {}),
      ...(parsed.files.length > 0 ? { dingtalkFiles: parsed.files } : {})
    }
    void seam
      .start(this.deps.conversationHost(), parsed.conversation, parsed.deliveryId, startInput)
      .then(async (started) => {
        if (started.initial.outcome !== 'refused' || started.initial.reason !== CHAT_GONE_REFUSAL) {
          return
        }
        // Locally deleted chat: release stale link and re-deliver once with a fresh receipt id.
        seam.goneChats.release(parsed.conversation)
        const reopenDeliveryId = `${parsed.deliveryId}:reopen`
        this.deps.replyContexts.rebindSlotDeliveryId(
          parsed.conversation.externalId,
          parsed.deliveryId,
          reopenDeliveryId
        )
        await seam.start(
          this.deps.conversationHost(),
          parsed.conversation,
          reopenDeliveryId,
          startInput
        )
      })
      .catch((error: unknown) => {
        console.warn('[dingtalk] failed to deliver inbound message to seam', error)
      })
  }

  handleSeamEvent(event: ConversationSnapshot | ConversationEvent): void {
    if (event.kind === 'snapshot' || event.conversation.source !== 'dingtalk') {
      return
    }
    if (event.kind === 'turn-started') {
      this.deps.replyContexts.bindTurn(event.conversation.externalId, event.at, event.deliveryId)
      return
    }
    if (event.kind !== 'turn-ended' || event.origin !== 'delivery') {
      return
    }
    const externalId = event.conversation.externalId
    const turnKey = `${externalId}\0${event.turnId ?? event.at}`
    if (this.sentTurnEnds.has(turnKey)) {
      return
    }
    this.sentTurnEnds.set(turnKey, this.deps.now())
    while (this.sentTurnEnds.size > MAX_DEDUPE_TURN_ENDS) {
      const oldest = this.sentTurnEnds.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.sentTurnEnds.delete(oldest)
    }

    const route = this.deps.replyContexts.routeOf(externalId)
    if (!route) {
      return
    }
    const rawAssistant = event.lastAssistantMessage?.trim() ?? ''
    const text =
      rawAssistant && !isQuietBotResult(rawAssistant)
        ? rawAssistant
        : event.stopReason === 'failure'
          ? '处理这次请求时遇到错误，未能完成回复，请稍后重试或在 Orca 中查看详情。'
          : ''
    if (!text) {
      this.deps.replyContexts.forgetTurn(externalId, event.turnId)
      return
    }

    void this.deps
      .sendConversationText(route.botId, externalId, event.turnId, text)
      .catch((error: unknown) => {
        console.warn(
          '[dingtalk] failed to send final reply:',
          redactDingTalkSecrets(error instanceof Error ? error.message : String(error))
        )
      })
      .finally(() => {
        this.deps.replyContexts.forgetTurn(externalId, event.turnId)
      })
  }

  private recordUnauthorized(botId: string, attempt: DingTalkUnauthorizedAttempt): void {
    const existing = this.recentUnauthorized.get(botId) ?? []
    const filtered = existing.filter((entry) => entry.staffId !== attempt.staffId)
    filtered.unshift(attempt)
    this.recentUnauthorized.set(botId, filtered.slice(0, MAX_UNAUTHORIZED_PER_BOT))
    let total = 0
    for (const list of this.recentUnauthorized.values()) {
      total += list.length
    }
    if (total > MAX_GLOBAL_UNAUTHORIZED) {
      for (const [key, list] of this.recentUnauthorized) {
        if (key !== botId && list.length > 0) {
          this.recentUnauthorized.delete(key)
          total -= list.length
          if (total <= MAX_GLOBAL_UNAUTHORIZED) {
            break
          }
        }
      }
    }
    this.deps.notifyChanged()
  }
}
