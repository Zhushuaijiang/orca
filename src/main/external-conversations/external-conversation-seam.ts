import {
  cloudConversation,
  type ConnectorAsker,
  type ConnectorAnswer
} from '#shared/connectors/connector-cloud-contract'
import { slackChannelPlaceOf, type SlackPlace } from '#shared/connectors/slack-place'
import type { AdmittedMessage } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { nameLinkedPlace } from './external-conversation-place'
import * as chatHost from './external-conversation-chat'
import { answersNothing } from './external-conversation-direct-command'
import { Compactions } from './external-conversation-compact'
import { answerConversation, type AnswerMeta } from './external-conversation-answer'
import * as aq from './external-conversation-async-questions'
import { ChatDeliveries, type LinkableChat } from './external-conversation-chat-delivery'
import { cancelConversation } from './external-conversation-cancel'
import { ConversationChain, type QueuedWork, type ReadyAsker } from './external-conversation-chain'
import { GoneChats, unlinkedByRelink, unlinkedOf } from './external-conversation-gone-chats'
import type {
  ConversationEvents,
  ConversationWatchListener,
  ConversationWatchScope
} from './external-conversation-events'
import { WatchAudiences } from './external-conversation-watch-audiences'
import { conversationOwnsTurn } from './external-conversation-turn-state'
import type { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type {
  ExternalConversationHost,
  ExternalConversationSeamDeps
} from './external-conversation-host'
import {
  findLink,
  findLinkForSession,
  findLinksForSession,
  findConversationChat,
  type LinkedConversation
} from './external-conversation-links'
import {
  claimLinks,
  noteOpaqueSlackPlace,
  readSlackPlace,
  writeChatLink
} from './external-conversation-link-writes'
import {
  conversationId,
  type ConnectorMessage,
  type ConnectorStartInput,
  refused,
  type ConversationKey,
  type ConversationStart,
  type Delivery
} from './external-conversation-types'

import { recordAdmittedTurn } from './external-conversation-last-turn'
import {
  sendSeamConversation,
  startSeamConversation,
  type SeamDeliveryContext
} from './external-conversation-seam-delivery'
import { createSeamEvents, followUnwatchedSeam } from './external-conversation-seam-events'
export type { ExternalConversationSeamDeps } from './external-conversation-host'

/** One enabled period: disabling settles queued work and aborts running work at its next boundary. */
export class ExternalConversationSeam {
  private readonly abort = new AbortController()
  readonly signal = this.abort.signal
  private readonly chain = new ConversationChain(this.abort.signal)
  /** Runs `work` in the conversation's queue after its deliveries; a Stop settles it or aborts it. */
  readonly queued = (key: ConversationKey, work?: QueuedWork): Promise<Delivery> =>
    this.chain.after(conversationId(key), work)
  private readonly linked = new Map<string, { key: ConversationKey; worktreeId: string }>()
  private readonly chatDeliveries = new ChatDeliveries(
    (...link) => this.linkChat(...link),
    (sessionId) => this.events?.noteConversationReply(chatHost.chatPaneKey(sessionId))
  )
  /** Built by the first watcher, so an unwatched seam subscribes to nothing. */
  private events: ConversationEvents | null = null
  private readonly audiences = new WatchAudiences(
    () => this.deps.promptsAudience(),
    (key) => findLink(this.deps.store, key)?.link.account
  )
  private readonly releaseRemovals: () => void
  private readonly compactions: Compactions
  /** Links whose chat was deleted: dropped, and the cloud told the thread is free. */
  readonly goneChats: GoneChats

  constructor(private readonly deps: ExternalConversationSeamDeps) {
    this.goneChats = new GoneChats({ ...deps, released: (dropped) => this.unlinked(dropped) })
    // Cancel removed-workspace lanes; surviving links distinguish same-path twins on other hosts.
    this.releaseRemovals = deps.onWorkspaceRemoved((worktreeId) => {
      for (const [id, { key, worktreeId: linkedTo }] of this.linked) {
        if (linkedTo === worktreeId && !findLink(this.deps.store, key)) {
          this.linked.delete(id)
          this.chain.cancel(id, 'agent_not_reachable')
          this.deps.onUnlinked(unlinkedOf(key))
        }
      }
    })
    followUnwatchedSeam(deps, this.chatDeliveries, deps.unwatchedChatHost, this.abort.signal)
    this.compactions = new Compactions({ ...deps, chats: deps.unwatchedChatHost }, this.signal)
  }

  flushSlackHolds(): void {
    this.deps.flushSlackHolds?.()
  }

  dispose(reason: 'connectors_disabled'): void {
    this.releaseRemovals()
    this.events?.reset()
    this.chatDeliveries.clear()
    this.chatDeliveries.stopFollowing()
    this.abort.abort(reason)
  }

  private isCloudSession(sessionId: string): boolean {
    const links = findLinksForSession(this.deps.store, sessionId)
    if (links.length > 0) {
      return links.every(({ link }) => cloudConversation(link) !== null)
    }
    // Unlinked in-flight deliveries must never default to cloud (e.g. first DingTalk message).
    const source = this.chatDeliveries.sourceOf(sessionId)
    return source !== undefined && cloudConversation({ source, externalId: '' }) !== null
  }

  /** Orca Cloud sign-out or account switch: clear cloud watchers and cloud sessions while preserving local connectors. */
  resetCloudAccount(): void {
    this.audiences.dropCloud()
    this.events?.resetCloud()
    this.chatDeliveries.clearWhere((sessionId) => this.isCloudSession(sessionId))
  }

  /** Backwards-compatible alias for cloud account reset. */
  resetAccount(): void {
    this.resetCloudAccount()
  }

  async answer(
    host: ExternalConversationHost,
    key: ConversationKey,
    promptId: string,
    answer: string | ConnectorAnswer,
    meta?: AnswerMeta
  ): Promise<Delivery> {
    const given = typeof answer === 'string' ? { optionId: answer } : answer
    if (given.text !== undefined && meta?.asker && meta.deliveryId) {
      const words = { ...meta, text: given.text, asker: { ...meta.asker, text: given.text } }
      // A command answers nothing: its question stays open unless its chat was cleared.
      const asked = this.linkedChat(key)?.sessionId
      if (await answersNothing(host.chat, key, asked, words)) {
        return this.send(host, key, meta.deliveryId, words).then((sent) =>
          sent.outcome === 'accepted' && !sent.cleared ? refused('prompt_unsupported') : sent
        )
      }
    }
    const seam = { ...this.deps, events: this.events, send: this.send.bind(this) }
    return answerConversation(host, seam, key, {
      promptId,
      ...given,
      ...meta,
      signal: this.abort.signal
    })
  }

  /** Confirms a connector posted an interactive card for `promptId` in `key`. */
  promptShown(key: ConversationKey, promptId: string): void {
    const linked = findLink(this.deps.store, key)
    if (linked) {
      this.events?.confirmAsyncShown(linked.link.paneKey, promptId)
    }
  }

  /** Single-chat check for a still-open async question (in-memory first, one point read at rest). */
  openAsyncQuestion = (host: ExternalConversationHost, key: ConversationKey, promptId?: string) =>
    aq.openAsyncQuestionForConversation(host, this.deps.store, key, this.abort.signal, promptId)
  warmCloudPrompts = (host: ExternalConversationHost) =>
    aq.warmCloudAsyncQuestions(host, this.deps.store, this.abort.signal)

  /** Receipted like a send, so a retried delivery never cancels twice. */
  cancel(
    host: ExternalConversationHost,
    key: ConversationKey,
    id: string,
    turnId?: number
  ): Promise<Delivery> {
    const seam = { ...this.deps, chain: this.chain }
    const args = turnId === undefined ? [] : [turnId]
    // A Stop bound to a turn never lands on a later one.
    const turnIsCurrent = () =>
      turnId === undefined ||
      this.replyTarget(findLink(this.deps.store, key)?.link.paneKey ?? '')?.turnId === turnId
    return this.deps.receipts.run(key, id, 'connector.cancel', args, async () =>
      turnIsCurrent()
        ? cancelConversation(host, seam, key, this.abort.signal, turnIsCurrent)
        : refused('turn_not_running')
    )
  }

  /** Whether a chat's current or next turn is a connector's delivery, not its owner's. */
  deliveredTurn(sessionId: string): boolean {
    return this.chatDeliveries.pending(sessionId)
  }

  /** Whether the chat's running turn is its conversation's, so workers it starts report there too: a
   *  turn the owner typed that the Slack mirror posted to the thread is the thread's ask as well. */
  conversationTurn(chats: chatHost.ConversationChatHost | undefined, sessionId: string): boolean {
    const linked = findLinkForSession(this.deps.store, sessionId)
    return Boolean(
      linked &&
      (conversationOwnsTurn(linked.link, this.turnFacts(chats)) ||
        this.deps.slackMirror()?.turnPosted(sessionId))
    )
  }

  /** The single connector delivery the chat's running turn answers, if any. */
  turnAnswerDeliveryId = (
    chats: chatHost.ConversationChatHost | undefined,
    sessionId: string,
    workIsFor?: readonly BotRequestAsker[]
  ) =>
    chatHost.runningTurnAnswerDeliveryId(
      chats,
      sessionId,
      this.linkForSession(sessionId),
      workIsFor
    )
  linkForSession = (sessionId: string) => findLinkForSession(this.deps.store, sessionId)?.link
  private turnFacts = (chats: chatHost.ConversationChatHost | undefined) =>
    chatHost.chatTurnFacts(chats, this.deps.store, (id) => this.chatDeliveries.pending(id))
  replyTarget = (paneKey: string): ReturnType<ConversationEvents['replyTarget']> =>
    this.events?.replyTarget(paneKey) ?? null
  turnBusy = (paneKey: string): boolean => this.events?.turnBusy(paneKey) ?? false

  /** A snapshot of every linked conversation first, then its events; returns the release. */
  watch(
    host: ExternalConversationHost,
    listener: ConversationWatchListener,
    options?: { scope?: ConversationWatchScope }
  ): () => void {
    if (this.abort.signal.aborted) {
      throw new Error('connectors_disabled')
    }
    const events = (this.events ??= createSeamEvents(
      this.deps,
      this.chatDeliveries,
      this.abort.signal,
      host,
      this.audiences.any
    ))
    this.chatDeliveries.stopFollowing()
    this.compactions.retry()
    if (host.account) {
      claimLinks(this.deps.store, host.account)
    }
    const watchOptions = options?.scope
      ? options
      : host.localBridge
        ? ({ scope: 'local' } as const)
        : undefined
    return this.audiences.watch(
      host,
      listener,
      (heard) => events.watch(heard, watchOptions),
      this.deps.watched
    )
  }

  /** A turn end held for the owner's Slack posts, told now; false while no watch takes it. */
  tellTurnEnd = (event: Parameters<ConversationEvents['tell']>[0]): boolean =>
    this.audiences.takes(event.conversation) && (this.events?.tell(event) ?? false)

  /** A bot's conversation is a native chat, which starts whether or not status hooks are on.
   *  `prepare` runs in the conversation's queue, just before the message goes to the chat. */
  start(
    host: ExternalConversationHost,
    key: ConversationKey,
    deliveryId: string,
    input: ConnectorStartInput,
    prepare?: ReadyAsker
  ): Promise<ConversationStart> {
    return startSeamConversation(this.deliveryContext(), host, key, deliveryId, input, prepare)
  }

  send(
    host: ExternalConversationHost,
    key: ConversationKey,
    deliveryId: string,
    message: ConnectorMessage,
    prepare?: ReadyAsker
  ): Promise<Delivery> {
    return sendSeamConversation(this.deliveryContext(), host, key, deliveryId, message, prepare)
  }

  compacting = (account: string): string[] => this.compactions.pending(account)

  /** Its delivery receipts: what an earlier process's received delivery came to (never run again),
   *  and the receipts a batch's later sends settle through (connector-delivery-batches). */
  get receipts(): DeliveryReceipts {
    return this.deps.receipts
  }

  /** The chat a conversation is linked to on this host, if any. */
  linkedChat = (key: ConversationKey, botId?: string) =>
    findConversationChat(this.deps.store, key, botId)

  /** Resolved Slack coordinates for a linked conversation (persisted `slackPlace` or parsed `externalId`). */
  slackPlaceOf = (key: ConversationKey): SlackPlace | null => readSlackPlace(this.deps.store, key)

  /** Records validated Slack coordinates once on an existing opaque Slack link; false when unchanged. */
  noteSlackPlace = (key: ConversationKey, place: SlackPlace | null): boolean =>
    !this.abort.signal.aborted && noteOpaqueSlackPlace(this.deps, key, place)

  /**
   * Links an event's conversation to the chat its automation run already started, as a delivery would:
   * the turn's replies and final message go to the event's thread. False once connectors are off.
   */
  adoptRun(key: ConversationKey, chat: LinkableChat, text: string): boolean {
    if (this.abort.signal.aborted) {
      return false
    }
    try {
      this.chatDeliveries.adopt(key, chat, text)
    } catch (error) {
      console.warn('[connectors] could not link an automation run to its thread', error)
      return false
    }
    this.linked.set(conversationId(key), { key, worktreeId: chat.worktreeId })
    return true
  }

  /** Links a conversation to an existing native chat, which runs only on this host. */
  linkChat(key: ConversationKey, chat: LinkableChat, text?: string, asker?: ConnectorAsker): void {
    const fresh = findLink(this.deps.store, key) === null
    const dropped = unlinkedByRelink(this.deps.store, key, chat)
    const written = writeChatLink(this.deps.store, key, chat, text, asker?.appName)
    dropped.forEach((d) => this.deps.onUnlinked(d))
    const linked = (asker && this.deps.slackMirror()?.opened(written, asker, fresh)) || written
    const kept = !linked ? findLink(this.deps.store, key) : null
    if (linked) {
      this.events?.linked(linked, this.deps.actsForOf(chat.sessionId))
      this.deps.onLinked()
    } else if (kept) {
      // One an automation began, or an older Orca, may learn only now that it is in a Teams channel.
      const known = (asker && this.deps.slackMirror()?.opened(kept, asker, false)) || kept
      this.events?.delivered(known.link)
    }
    const place = asker?.place ?? slackChannelPlaceOf(key, chat.slackPlace)
    if (place && chat.bot) {
      void nameLinkedPlace(this.deps, key, chat.bot.botId, place, this.abort.signal, asker)
    }
  }

  /** Which side began the chat's latest turn, as its host admitted the message. */
  messageAdmitted(message: AdmittedMessage): void {
    if (recordAdmittedTurn(this.deps, message, this.abort.signal)) {
      this.deps.slackMirror()?.admitted(message)
    }
  }

  private unlinked(dropped: LinkedConversation): void {
    this.linked.delete(conversationId(dropped.link))
    this.events?.unlinked(dropped)
    this.deps.onUnlinked(unlinkedOf(dropped.link, dropped.link.bot))
    this.deps.onLinked()
  }

  private deliveryContext(): SeamDeliveryContext {
    return {
      deps: this.deps,
      chain: this.chain,
      linked: this.linked,
      chatDeliveries: this.chatDeliveries,
      goneChats: this.goneChats,
      compactions: this.compactions
    }
  }
}
