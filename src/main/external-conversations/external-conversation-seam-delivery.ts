// Start, send, and native-chat delivery pipeline for ExternalConversationSeam.
import { isBotAgent } from '#shared/bot-types'
import { fetchAskerAttachments } from './connector-asker-images'
import { notePostsInChat } from './connector-post-note'
import { botChatFor } from './external-conversation-bots'
import type { ConversationChain, ReadyAsker } from './external-conversation-chain'
import * as chatHost from './external-conversation-chat'
import {
  type ChatDeliveries,
  linkedChat,
  type LinkableChat
} from './external-conversation-chat-delivery'
import type { Compactions } from './external-conversation-compact'
import {
  clearChat,
  cleared,
  commandRefused,
  compactOf,
  directCommandOf,
  sayInOrcasWords
} from './external-conversation-direct-command'
import type { GoneChats } from './external-conversation-gone-chats'
import type {
  ExternalConversationHost,
  ExternalConversationSeamDeps
} from './external-conversation-host'
import { recordLastTurn } from './external-conversation-last-turn'
import { findLink, type LinkedConversation } from './external-conversation-links'
import { labelLink } from './external-conversation-link-writes'
import { resumeRefusal } from './external-conversation-resume'
import {
  conversationId,
  refused,
  type ConnectorMessage,
  type ConnectorStartInput,
  type ConversationKey,
  type ConversationStart,
  type Delivery
} from './external-conversation-types'

export type SeamDeliveryContext = {
  deps: ExternalConversationSeamDeps
  chain: ConversationChain
  linked: Map<string, { key: ConversationKey; worktreeId: string }>
  chatDeliveries: ChatDeliveries
  goneChats: GoneChats
  compactions: Compactions
}

/** Orca's own answer to a command that runs no turn. */
async function sayCommandResult(
  ctx: SeamDeliveryContext,
  key: ConversationKey,
  sessionId: string,
  { reply, deliveryId }: ConnectorMessage & { deliveryId: string },
  prose: string,
  didClear = false
): Promise<Delivery> {
  const line = { ...reply!, deliveryId }
  const said = await sayInOrcasWords(key, sessionId, line, prose).catch(() => false)
  ctx.deps.repliesFilled()
  // Once cleared it is taken, said or not: a second delivery could clear newer words.
  return said || didClear
    ? { outcome: 'accepted', answered: true, ...(didClear ? { cleared: didClear } : {}) }
    : refused('agent_not_reachable')
}

export async function deliverToSeamChat(
  ctx: SeamDeliveryContext,
  host: ExternalConversationHost,
  key: ConversationKey,
  chat: LinkableChat,
  message: ConnectorMessage & { deliveryId: string },
  signal: AbortSignal
): Promise<Delivery> {
  ctx.linked.set(conversationId(key), { key, worktreeId: chat.worktreeId })
  ctx.compactions.retry()
  const command = chat.bot ? directCommandOf(key, message) : null
  if (command && !message.reply) {
    return refused('agent_not_reachable')
  }
  // The bot's Chat is others' too, and the next message leaves it for a chat of its own.
  if (command === 'compact' && chat.bot?.kind === 'bot-chat') {
    return sayCommandResult(ctx, key, chat.sessionId, message, commandRefused(['notDoneCommand']))
  }
  const compact = command && (await compactOf(host.chat, key, chat.sessionId, message))
  if (compact) {
    ctx.chatDeliveries.linkCommand(key, { ...chat, account: host.account }, message)
    await notePostsInChat(key.source, chat, message.sentBefore ?? [])
    const why =
      typeof compact === 'string'
        ? compact
        : await ctx.compactions.run(key, chat.sessionId, message, signal, compact)
    return typeof why === 'string'
      ? sayCommandResult(ctx, key, chat.sessionId, message, why)
      : why
  }
  if (command === 'new') {
    ctx.chatDeliveries.linkCommand(key, { ...chat, account: host.account }, message)
    const why = await clearChat(host.chat, key, chat.sessionId, message.deliveryId, signal)
    return why && typeof why !== 'string'
      ? why
      : sayCommandResult(ctx, key, chat.sessionId, message, why ?? cleared(), why === null)
  }
  // A bot's request (and any carried follow-ups) may list images or files; they go with its words.
  const agent = chatHost.sessionProviderOf(host.chat, chat.sessionId)
  const attachments = await fetchAskerAttachments(ctx.deps, chat, key, message, signal, agent)
  const payload = { ...message, ...attachments, signal }
  const linked = findLink(ctx.deps.store, key)
  // Before the send: the turn it starts may begin, and is told, before it returns.
  if (host.account && linked && linked.link.account !== host.account) {
    labelLink(ctx.deps.store, linked, host.account)
  }
  const delivered = await ctx.chatDeliveries.deliver(
    host.chat,
    key,
    { ...chat, account: host.account },
    payload
  )
  if (message.reply) {
    ctx.deps.replyAdmitted?.(chat.sessionId)
  }
  if (delivered.outcome !== 'refused') {
    const loc = { worktreeId: chat.worktreeId, sshHostId: null }
    recordLastTurn(ctx.deps, key, 'conversation', loc)
  }
  return delivered
}

async function deliverToLinkedChat(
  ctx: SeamDeliveryContext,
  host: ExternalConversationHost,
  key: ConversationKey,
  { workspace, link }: LinkedConversation,
  message: ConnectorMessage & { deliveryId: string },
  signal: AbortSignal
): Promise<Delivery> {
  const chat = link.bot
    ? await botChatFor(ctx.deps.store, host.bots, key, link.bot, message, signal)
    : linkedChat(workspace.worktreeId, link)
  return 'outcome' in chat
    ? chat
    : ((await resumeRefusal(message, host.chat, chat.sessionId, { workspace, link })) ??
        deliverToSeamChat(ctx, host, key, chat, message, signal))
}

export async function startSeamConversation(
  ctx: SeamDeliveryContext,
  host: ExternalConversationHost,
  key: ConversationKey,
  deliveryId: string,
  input: ConnectorStartInput,
  prepare?: ReadyAsker
): Promise<ConversationStart> {
  const { agent, target, prompt, ...message } = input
  const opening = { ...message, text: prompt, deliveryId }
  const initial = await ctx.deps.receipts.run(
    key,
    deliveryId,
    'connector.start',
    [agent, target, prompt],
    () =>
      ctx.chain.deliver(conversationId(key), opening, prepare, async (delivered, signal) => {
        if (!isBotAgent(agent)) {
          return refused('unsupported_agent')
        }
        const chat = await botChatFor(ctx.deps.store, host.bots, key, target, delivered, signal)
        return 'outcome' in chat ? chat : deliverToSeamChat(ctx, host, key, chat, delivered, signal)
      })
  )
  return { conversation: key, initial }
}

export function sendSeamConversation(
  ctx: SeamDeliveryContext,
  host: ExternalConversationHost,
  key: ConversationKey,
  deliveryId: string,
  message: ConnectorMessage,
  prepare?: ReadyAsker
): Promise<Delivery> {
  const id = conversationId(key)
  return ctx.deps.receipts.run(key, deliveryId, 'connector.send', [message.text], () => {
    const queued = findLink(ctx.deps.store, key)
    if (queued) {
      ctx.linked.set(id, { key, worktreeId: queued.workspace.worktreeId })
    }
    return ctx.chain.deliver(id, { ...message, deliveryId }, prepare, async (ready, signal) => {
      const linked = findLink(ctx.deps.store, key)
      if (!linked) {
        throw new Error('external_conversation_not_found')
      }
      const delivered = await deliverToLinkedChat(ctx, host, key, linked, ready, signal)
      return ctx.goneChats.settle(key, delivered)
    })
  })
}
