import { chatPromptFacts } from './external-conversation-chat-prompts'
import { watchChatNews, type ConversationChatHost } from './external-conversation-chat'
import type { ChatDeliveries } from './external-conversation-chat-delivery'
import { ConversationEvents } from './external-conversation-events'
import {
  HOST_CLOCK,
  type ExternalConversationHost,
  type ExternalConversationSeamDeps
} from './external-conversation-host'
import { chatPromptReads } from './external-conversation-prompt-standing'
import { conversationWorkerActivities } from './external-conversation-workers'

export function createSeamConversationEvents(
  deps: ExternalConversationSeamDeps,
  host: ExternalConversationHost,
  chatDeliveries: ChatDeliveries,
  turnFacts: (chats: ConversationChatHost | undefined) => {
    delivered: (sessionId: string) => boolean
    reported: (sessionId: string) => boolean
  }
): ConversationEvents {
  const facts = turnFacts(host.chat)
  return new ConversationEvents({
    store: deps.store,
    readHookRow: deps.readHookRow,
    onAgentPaneChange: deps.onAgentPaneChange,
    ...chatPromptReads(host.chat),
    onChatNews: (listener) => (host.chat ? watchChatNews(host.chat, listener) : () => {}),
    onWatchDisposed: () => chatDeliveries.followUnwatched(host.chat),
    chatTurnOrigin: (sessionId, turnAt) => chatDeliveries.origin(sessionId, turnAt),
    ...(deps.actsForOf ? { actsForOf: deps.actsForOf } : {}),
    chatTurnDelivered: facts.delivered,
    runningTurnReported: facts.reported,
    chatTurnDelivery: (sessionId, turnAt) => chatDeliveries.started(sessionId, turnAt),
    chatTurnWaiting: (sessionId) => chatDeliveries.waiting(sessionId),
    paneSource: (paneKey) => chatDeliveries.sourceForPane(paneKey),
    workLinks: async (link) => (await host.bots?.workLinks(link)) ?? [],
    workerActivities: (links) => conversationWorkerActivities(host, links),
    promptsAudience: () => deps.promptsAudience?.() === true,
    mirrorTurn: (sessionId) => deps.slackMirror?.()?.turnEnded(sessionId) ?? null,
    replyFill: () => deps.replyFill?.() ?? null,
    ...chatPromptFacts(host.chat),
    ...HOST_CLOCK
  })
}
