import { setPromptPublication } from './external-conversation-prompt-publication'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import {
  cloudConversation,
  type ConnectorActsFor
} from '../../shared/connectors/connector-cloud-contract'
import { ChatTurns, conversationWorking } from './external-conversation-chat-turns'
import { allLinks, findLinkForPane, type LinkedConversation } from './external-conversation-links'
import { writeLinkFact } from './external-conversation-link-writes'
import { AnsweredPrompts } from './external-conversation-answered-prompts'
import { ShownPrompts } from './external-conversation-snapshot-prompts'
import { ConversationTurnActivity } from './external-conversation-turn-activity'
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
  private readonly answered = new AnsweredPrompts({
    working: (paneKey) =>
      this.linkedFor(paneKey) !== null && conversationWorking(this.deps.readHookRow(paneKey)),
    emit: (event) => this.emit(event),
    resolvedPrompt: (sessionId, itemId) => this.deps.resolvedPrompt?.(sessionId, itemId) ?? null
  })
  // What each told turn is doing, from its status row's tool.
  private readonly activity: ConversationTurnActivity
  // Outlives a watch, so a reconnect never withdraws a prompt the chat still holds.
  private readonly shown = new ShownPrompts()
  private release: (() => void) | null = null

  constructor(private readonly deps: ConversationEventsDeps) {
    this.activity = new ConversationTurnActivity({
      ...deps,
      emit: (event) => this.emit(event),
      toldTurn: (paneKey) => this.chats.toldTurn(paneKey),
      linkedFor: (paneKey) => this.linkedFor(paneKey)
    })
    this.chats = new ChatTurns({
      ...deps,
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
        this.shown.forgetPane(paneKey)
        this.activity.forget(paneKey)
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
      })
      const releaseChats = this.deps.onChatNews((news) => this.chats.news(news))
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
      agent: link.agent,
      ...(actsFor ? { actsFor } : {})
    })
    this.chats.joined(link.paneKey, link.sessionId)
  }

  /** A link dropped because its chat is gone. */
  unlinked({ workspace, link }: LinkedConversation): void {
    this.shown.forgetConversation(link)
    this.chats.dates.forget(link.paneKey)
    this.activity.forget(link.paneKey)
    this.emit({ kind: 'unlinked', ...conversationPane(link, workspace.worktreeId) })
  }

  /** A delivery an already linked chat took. */
  delivered(link: ExternalConversationLink): void {
    this.chats.delivered(link.paneKey, link.sessionId)
  }

  /** Before a connector answers a prompt; call the result if the answer didn't land. */
  answering(paneKey: string, promptId: string): () => void {
    const { generation } = this.shown
    const restoreAnswered = this.answered.answering(paneKey, promptId)
    const restoreShown = this.shown.take(paneKey, promptId)
    // An answer that lands after an account reset restores nothing of the old account.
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
  }

  /** Full teardown (connectors_disabled): nothing from any watcher carries over. */
  reset(): void {
    this.dispose()
    this.chats.reset()
    this.shown.reset()
  }

  private snapshot(): ConversationSnapshot {
    return {
      kind: 'snapshot',
      conversations: [...allLinks(this.deps.store)].map((linked) => {
        const { workspace, link } = linked
        const row = this.deps.readHookRow(link.paneKey)
        // First, as showing a prompt can adopt the turn that raised it.
        const live = this.chats.shownPrompt(linked, false)
        const hears = this.chats.hears(link)
        // A prompt the cloud shows stays shown while the chat's journal still holds it.
        const restated = live
          ? null
          : this.shown.restate(link, (promptId, cursor) =>
              this.deps.promptStanding(link, promptId, cursor)
            )
        const prompt = live ?? restated?.prompt ?? null
        const entry: ConversationSnapshot['conversations'][number] = {
          ...conversationPane(link, workspace.worktreeId),
          agent: link.agent,
          working: hears && this.chats.dates.leadWorking(link.paneKey, row),
          prompt,
          turnId: hears ? this.chats.adopt(link.paneKey) : null,
          activeAt: Math.max(link.createdAt, row?.receivedAt ?? 0),
          ...this.chats.workers.snapshotOf(link.paneKey),
          trace: {
            sessionId: link.sessionId,
            promptId: live?.promptId ?? restated?.promptId ?? null,
            heard: this.chats.heardBy(link),
            prompt: live ? 'live' : restated?.prompt ? 'restated' : 'none',
            ...(restated ? { standing: restated.standing } : {})
          }
        }
        if (prompt) {
          this.publishPrompt(entry, link, prompt.promptId, live !== null)
        }
        return entry
      })
    }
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
    const cursor = withCursor ? () => this.deps.promptCursor?.(link, promptId) : undefined
    setPromptPublication(target, this.shown.offer(link, promptId, cursor))
  }

  private emit(event: ConversationEvent): void {
    this.answered.saw(event)
    if (event.kind === 'prompt') {
      if (event.answered) {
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
  }
}
