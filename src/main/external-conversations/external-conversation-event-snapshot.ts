// Snapshot assembly, prompt publication, and async prompt sync for ConversationEvents.
import { connectorReplyStampsOf } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { AnsweredPrompts } from './external-conversation-answered-prompts'
import { isAsyncQuestionPrompt } from './external-conversation-async-questions'
import { liveLinkAgent } from './external-conversation-chat'
import type { ChatTurns } from './external-conversation-chat-turns'
import type {
  ConversationEvent,
  ConversationEventsDeps,
  ConversationSnapshot
} from './external-conversation-event-types'
import { allLinks, type LinkedConversation } from './external-conversation-links'
import { setPromptPublication } from './external-conversation-prompt-publication'
import type { ShownPrompts } from './external-conversation-snapshot-prompts'
import { stampedRequests } from './external-conversation-turn-opener'
import { conversationPane } from './external-conversation-types'

/** The requests the chat's running turn answers. */
export function conversationTurnAnswers(
  deps: Pick<ConversationEventsDeps, 'turnOpener'>,
  link: ExternalConversationLink
): Pick<ConversationEvent, 'answers'> {
  const opener = link.source === 'lark' ? deps.turnOpener(link.sessionId) : null
  return opener ? { answers: stampedRequests(connectorReplyStampsOf(opener, [opener]), link) } : {}
}

export function publishConversationPrompt(input: {
  deps: Pick<ConversationEventsDeps, 'promptCursor'>
  shown: ShownPrompts
  hasListeners: () => boolean
  linkedFor: (paneKey: string) => LinkedConversation | null
  confirmAsyncShown: (paneKey: string, promptId: string) => void
  target: Parameters<typeof setPromptPublication>[0]
  link: ExternalConversationLink
  promptId: string
  withCursor: boolean
}): void {
  const { deps, shown, hasListeners, linkedFor, confirmAsyncShown, target, link, promptId } = input
  const cursor = input.withCursor ? () => deps.promptCursor?.(link, promptId) : undefined
  const onDelivered = (delivered: Parameters<typeof isAsyncQuestionPrompt>[0]) => {
    if (
      isAsyncQuestionPrompt(delivered) &&
      hasListeners() &&
      linkedFor(link.paneKey)?.link.sessionId === link.sessionId
    ) {
      confirmAsyncShown(link.paneKey, promptId)
    }
  }
  setPromptPublication(target, shown.offer(link, promptId, cursor, onDelivered))
}

export function buildConversationSnapshot(input: {
  deps: ConversationEventsDeps
  chats: ChatTurns
  shown: ShownPrompts
  publishPrompt: (
    target: Parameters<typeof setPromptPublication>[0],
    link: ExternalConversationLink,
    promptId: string,
    withCursor: boolean
  ) => void
}): ConversationSnapshot {
  const { deps, chats, shown, publishPrompt } = input
  return {
    kind: 'snapshot',
    conversations: [...allLinks(deps.store)].map((linked) => {
      const { workspace, link } = linked
      const row = deps.readHookRow(link.paneKey)
      const live = chats.shownPrompt(linked, false)
      const hears = chats.hears(link)
      const restated = live
        ? null
        : shown.restate(link, (id, cursor) => deps.promptStanding(link, id, cursor))
      const prompt = live ?? restated?.prompt ?? null
      const entry: ConversationSnapshot['conversations'][number] = {
        ...conversationPane(link, workspace.worktreeId),
        agent: liveLinkAgent(deps.agentOf, link),
        working: hears && chats.dates.leadWorking(link.paneKey, row),
        prompt,
        turnId: hears ? chats.adopt(link.paneKey) : null,
        ...(hears ? conversationTurnAnswers(deps, link) : {}),
        activeAt: Math.max(link.createdAt, row?.receivedAt ?? 0),
        ...chats.workers.snapshotOf(link.paneKey),
        trace: {
          sessionId: link.sessionId,
          promptId: live?.promptId ?? restated?.promptId ?? null,
          heard: chats.heardBy(link),
          prompt: live ? 'live' : restated?.prompt ? 'restated' : 'none',
          ...(prompt && !isAsyncQuestionPrompt(prompt) && deps.willAskAgain?.(link, prompt.promptId)
            ? { waitsForAgent: true as const }
            : {}),
          ...(restated ? { standing: restated.standing } : {})
        }
      }
      if (prompt) {
        publishPrompt(entry, link, prompt.promptId, live !== null)
      }
      return entry
    })
  }
}

export function findAsyncPromptToEmit(input: {
  deps: Pick<ConversationEventsDeps, 'turnOpener' | 'asyncQuestionOpener' | 'pendingPrompt'>
  chats: Pick<ChatTurns, 'shownPrompt'>
  answered: Pick<AnsweredPrompts, 'isShownOrTold'>
  linked: LinkedConversation | null
  paneKey: string
  force: boolean
}): Extract<ConversationEvent, { kind: 'prompt' }> | null {
  const { deps, chats, answered, linked, paneKey, force } = input
  if (!linked) {
    return null
  }
  // Never emit a previous turn's open question once a newer turn has opened (e.g. a typed reply
  // after restart while its user message is still pending delivery).
  const turnOpener = deps.turnOpener(linked.link.sessionId)
  const askOpener = deps.asyncQuestionOpener?.(linked.link.sessionId) ?? null
  if (turnOpener && askOpener && turnOpener.itemId !== askOpener.itemId) {
    return null
  }
  const pending = deps.pendingPrompt(linked.link)
  const prompt = pending && isAsyncQuestionPrompt(pending) ? chats.shownPrompt(linked, false) : null
  if (
    prompt &&
    isAsyncQuestionPrompt(prompt) &&
    (force || !answered.isShownOrTold(paneKey, prompt.promptId))
  ) {
    return {
      kind: 'prompt',
      ...conversationPane(linked.link, linked.workspace.worktreeId),
      prompt
    }
  }
  return null
}
