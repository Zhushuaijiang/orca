import type { setPromptPublication } from './external-conversation-prompt-publication'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import {
  cloudConversation,
  type ConnectorActsFor
} from '../../shared/connectors/connector-cloud-contract'
import { chatPaneKey, liveLinkAgent } from './external-conversation-chat'
import { ChatTurns } from './external-conversation-chat-turns'
import { findLinkForPane, type LinkedConversation } from './external-conversation-links'
import { writeLinkFact } from './external-conversation-link-writes'
import { AnsweredPrompts } from './external-conversation-answered-prompts'
import { ShownPrompts } from './external-conversation-snapshot-prompts'
import { ConversationTurnActivity } from './external-conversation-turn-activity'
import {
  buildConversationSnapshot,
  conversationTurnAnswers,
  findAsyncPromptToEmit,
  publishConversationPrompt
} from './external-conversation-event-snapshot'
import { conversationPane, replyTargetOf, type ReplyTarget } from './external-conversation-types'
import type {
  ConversationEvent,
  ConversationEventsDeps,
  ConversationSnapshot,
  ConversationWatchListener,
  ConversationWatchScope
} from './external-conversation-event-types'

export type {
  ConversationEvent,
  ConversationEventsDeps,
  ConversationSnapshot,
  ConversationWatchListener,
  ConversationWatchScope
} from './external-conversation-event-types'

/** Linked chats' events: turn starts from their status rows, prompts and ends from their host's feed. */
export class ConversationEvents {
  private readonly cloudListeners = new Set<ConversationWatchListener>()
  private readonly localListeners = new Set<ConversationWatchListener>()
  private readonly chats: ChatTurns
  private readonly answered: AnsweredPrompts
  // What each told turn is doing, from its status row's tool.
  private readonly activity: ConversationTurnActivity
  // Outlives a watch, so a reconnect never withdraws a prompt the chat still holds.
  private readonly shown = new ShownPrompts()
  private readonly confirmedAsync = new Map<string, string>()
  private release: (() => void) | null = null

  constructor(private readonly deps: ConversationEventsDeps) {
    this.answered = new AnsweredPrompts({
      ...deps,
      news: (news) => this.chats.news(news),
      emit: (event) => this.emit(event)
    })
    this.activity = new ConversationTurnActivity({
      ...deps,
      emit: (event) => this.emit(event),
      toldTurn: (paneKey) => this.chats.toldTurn(paneKey),
      linkedFor: (paneKey) => this.linkedFor(paneKey)
    })
    this.chats = new ChatTurns({
      ...deps,
      asyncQuestionOpener: deps.asyncQuestionOpener ?? (() => null),
      linkedFor: (paneKey) => this.linkedFor(paneKey),
      emit: (event) => this.emit(event),
      keepAdoptedTurn: ({ link, workspace }, adoptedTurn) => {
        try {
          writeLinkFact(deps.store, link, { adoptedTurn }, workspace)
        } catch (error) {
          // Only a restarted watch reads it back; this one keeps the adoption in memory.
          console.warn('[connector] could not keep an adopted turn on its link', error)
        }
      },
      turnEnded: (paneKey) => {
        const sid = this.linkedFor(paneKey)?.link.sessionId
        this.shown.forgetPane(paneKey, sid ? (this.deps.openAsyncQuestionId?.(sid) ?? null) : null)
        this.activity.forget(paneKey)
      },
      shownAsyncPromptIds: (paneKey) => {
        const id = this.confirmedAsync.get(paneKey)
        const sid = id ? this.linkedFor(paneKey)?.link.sessionId : undefined
        const open = sid ? (this.deps.openAsyncQuestionId?.(sid) ?? null) : null
        // Keep delivery confirmation if the question was skipped/closed mid-turn (`!open`), but
        // do not strip an older question superseded by a newer still-open question (`open !== id`).
        return id && (!open || open === id) ? new Set([id]) : new Set()
      }
    })
  }

  private get listenerCount(): number {
    return this.cloudListeners.size + this.localListeners.size
  }

  private isCloudPane(paneKey: string): boolean {
    const linked = this.linkedFor(paneKey)
    if (linked) {
      return cloudConversation(linked.link) !== null
    }
    const source = this.deps.paneSource?.(paneKey)
    return source !== undefined && cloudConversation({ source, externalId: '' }) !== null
  }

  watch(
    listener: ConversationWatchListener,
    options?: { scope?: ConversationWatchScope }
  ): () => void {
    const scope = options?.scope ?? 'cloud'
    const bucket = scope === 'local' ? this.localListeners : this.cloudListeners
    if (!this.release) {
      const unsubscribe = this.deps.onAgentPaneChange((change) => {
        // The turn's start first, then what that turn is doing.
        ;[this.chats, this.activity].forEach((watcher) => watcher.observe(change.paneKey))
        this.answered.settle(change.paneKey)
        if (this.chats.turnBusy(change.paneKey)) {
          this.syncAsync(change.paneKey)
        }
      })
      const releaseChats = this.deps.onChatNews(
        (news) => this.answered.tell(news),
        (sessionId, revision) => this.activity.observe(chatPaneKey(sessionId), revision)
      )
      this.release = () => {
        unsubscribe()
        releaseChats()
      }
    }
    bucket.add(listener)
    // Subscribe before reading the snapshot to avoid losing intervening changes.
    const snapshot = this.snapshot()
    // Chats closed or unlinked while nothing watched leave no turn dates behind.
    this.chats.dates.retain(new Set(snapshot.conversations.map(({ paneKey }) => paneKey)))
    this.answered.saw(snapshot)
    listener(snapshot)
    this.chats.workers.watched(snapshot.conversations)
    return () => {
      bucket.delete(listener)
      if (this.listenerCount === 0) {
        this.dispose()
      }
    }
  }

  linked({ workspace, link }: LinkedConversation, actsFor?: ConnectorActsFor): void {
    this.emit({
      kind: 'linked',
      ...conversationPane(link, workspace.worktreeId),
      agent: liveLinkAgent(this.deps.agentOf, link),
      ...(actsFor ? { actsFor } : {})
    })
    this.chats.joined(link.paneKey, link.sessionId)
  }

  /** A link dropped because its chat is gone. */
  unlinked({ workspace, link }: LinkedConversation): void {
    this.shown.forgetConversation(link)
    this.confirmedAsync.delete(link.paneKey)
    this.chats.dates.forget(link.paneKey)
    this.activity.forget(link.paneKey)
    const pane = conversationPane(link, workspace.worktreeId)
    this.emit({ kind: 'unlinked', ...pane, account: link.account })
  }

  /** Records that a connector posted an interactive card for `promptId` in `paneKey`. */
  confirmAsyncShown(paneKey: string, promptId: string): void {
    this.confirmedAsync.set(paneKey, promptId)
  }

  /** A delivery an already linked chat took. */
  delivered(link: ExternalConversationLink): void {
    this.chats.delivered(link.paneKey, link.sessionId)
  }

  /** Marks a typed connector reply at admission so a closed async card reads "Answered here". */
  noteConversationReply(paneKey: string): () => void {
    return this.answered.noteConversationReply(paneKey)
  }

  /** Before a connector answers a prompt; call the result if the answer didn't land. */
  answering(paneKey: string, promptId: string): () => void {
    const { generation } = this.shown
    const restoreAnswered = this.answered.answering(paneKey, promptId)
    const restoreShown = this.shown.take(paneKey, promptId)
    // An answer that lands after the seam is gone restores nothing.
    return () => {
      if (generation === this.shown.generation && restoreShown()) {
        restoreAnswered()
      }
    }
  }

  /** The last watch went: what the chat's turns were is read afresh next time; shown prompts stay. */
  dispose(): void {
    this.release?.()
    this.release = null
    this.cloudListeners.clear()
    this.localListeners.clear()
    this.chats.clear()
    this.activity.clear()
    this.answered.clear()
    this.confirmedAsync.clear()
    this.deps.onWatchDisposed?.()
  }

  /** Orca Cloud sign-out / account switch: drop cloud watchers and cloud panes while keeping local connectors alive. */
  resetCloud(): void {
    this.cloudListeners.clear()
    if (this.localListeners.size === 0) {
      this.reset()
      return
    }
    const cloudPane = (paneKey: string) => this.isCloudPane(paneKey)
    this.chats.resetWhere(cloudPane)
    this.shown.resetWhere(cloudPane)
    this.activity.forgetWhere(cloudPane)
    this.answered.clearWhere(cloudPane)
    for (const paneKey of this.confirmedAsync.keys()) {
      if (cloudPane(paneKey)) {
        this.confirmedAsync.delete(paneKey)
      }
    }
  }

  /** Full teardown (connectors_disabled): nothing from any watcher carries over. */
  reset(): void {
    this.dispose()
    this.chats.reset()
    this.shown.reset()
  }

  private snapshot(): ConversationSnapshot {
    return buildConversationSnapshot({
      deps: this.deps,
      chats: this.chats,
      shown: this.shown,
      publishPrompt: (target, link, promptId, withCursor) =>
        this.publishPrompt(target, link, promptId, withCursor)
    })
  }

  /** Whether a turn is running or settling its end on `paneKey`. */
  turnBusy(paneKey: string): boolean {
    return this.chats.turnBusy(paneKey)
  }

  /** Where this chat's agent replies: its conversation and the turn it is in, as turn events name it. */
  replyTarget(paneKey: string): ReplyTarget | null {
    const linked = this.linkedFor(paneKey)
    const opener = linked && this.deps.turnOpener(linked.link.sessionId)
    return linked && replyTargetOf(linked, this.chats.turnOf(paneKey), opener)
  }

  private linkedFor(paneKey: string): LinkedConversation | null {
    return findLinkForPane(this.deps.store, paneKey)
  }

  /** A turn end told from outside the chats' feed (one the Slack mirror held); false with no watcher. */
  tell(event: Extract<ConversationEvent, { kind: 'turn-ended' }>): boolean {
    if (this.listenerCount === 0) {
      return false
    }
    this.emit(event)
    return true
  }

  private publishPrompt(
    target: Parameters<typeof setPromptPublication>[0],
    link: ExternalConversationLink,
    promptId: string,
    withCursor: boolean
  ): void {
    publishConversationPrompt({
      deps: this.deps,
      shown: this.shown,
      hasListeners: () => this.listenerCount > 0,
      linkedFor: (paneKey) => this.linkedFor(paneKey),
      confirmAsyncShown: (paneKey, id) => this.confirmAsyncShown(paneKey, id),
      target,
      link,
      promptId,
      withCursor
    })
  }

  private syncAsync(paneKey: string, force = false): void {
    const promptEvent = findAsyncPromptToEmit({
      deps: this.deps,
      chats: this.chats,
      answered: this.answered,
      linked: this.linkedFor(paneKey),
      paneKey,
      force
    })
    if (promptEvent) {
      this.emit(promptEvent)
    }
  }

  /** The requests the chat's running turn answers. */
  private answersOf(link: ExternalConversationLink): Pick<ConversationEvent, 'answers'> {
    return conversationTurnAnswers(this.deps, link)
  }

  private emit(told: ConversationEvent): void {
    const running = ['turn-started', 'activity', 'prompt'].includes(told.kind)
    const link = running ? this.linkedFor(told.paneKey)?.link : undefined
    const event = link ? { ...told, ...this.answersOf(link) } : told
    this.answered.saw(event)
    if (event.kind === 'turn-started') {
      this.confirmedAsync.delete(event.paneKey)
    }
    if (event.kind === 'prompt') {
      if (event.answered || event.closed) {
        this.shown.forgetPrompt(event.paneKey, event.prompt.promptId)
      } else {
        const linked = this.linkedFor(event.paneKey)
        if (linked) {
          this.publishPrompt(event, linked.link, event.prompt.promptId, true)
        }
      }
    }
    for (const listener of [...this.cloudListeners, ...this.localListeners]) {
      // Isolate listener failures so other watchers still receive the event.
      try {
        listener(event)
      } catch (error) {
        console.error('[connector] watch listener threw', error)
      }
    }
    if (event.kind === 'turn-ended') {
      this.syncAsync(event.paneKey, true)
    }
  }
}
