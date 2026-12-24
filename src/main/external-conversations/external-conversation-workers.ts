// Whether a chat conversation's orchestration workers still run, so its connector shows it working
// after the turn that started them ends.
import type { ConversationEvent, ConversationEventsDeps } from './external-conversation-events'
import { CONNECTOR_CLIENT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { LinkedConversation } from './external-conversation-links'
import { conversationPane } from './external-conversation-types'
import {
  CLEAR_WORKERS,
  type ConversationWorkerAnswer,
  type ConversationWorkerReadOptions,
  type WorkerRead,
  type WorkersSnapshot
} from './external-conversation-worker-activities'
import {
  applyWorkerRead,
  applyWorkerTasksOnly,
  CONVERSATION_WORKERS_MAX_RUNNING_MS,
  CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS,
  CONVERSATION_WORKERS_POLL_MS,
  unreadWorkerActivity,
  type ConversationWorkersRead,
  type TrackedConversationWorkers
} from './external-conversation-worker-state'

export {
  conversationWorkerActivities,
  type ConversationWorkerActivity,
  type ConversationWorkerAnswer,
  type ConversationWorkerReadOptions,
  type ConversationWorkersHost,
  type WorkersCounts,
  type WorkersSnapshot
} from './external-conversation-worker-activities'
export {
  CONVERSATION_WORKERS_MAX_RUNNING_MS,
  CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS,
  CONVERSATION_WORKERS_POLL_MS,
  type ConversationWorkersRead
}

export type ConversationWorkersDeps = Pick<ConversationEventsDeps, 'setTimer' | 'now'> & {
  /** What the workers each of these chat conversations started are doing, by session id, in one
   *  read; null where none can be read. */
  workerActivities: (
    links: readonly ExternalConversationLink[],
    options?: ConversationWorkerReadOptions
  ) => Promise<ReadonlyMap<string, ConversationWorkerAnswer> | null>
  linkedFor: (paneKey: string) => LinkedConversation | null
  emit: (event: ConversationEvent) => void
}

/** A pane's checks waiting for the next read; each resolves once a read begun after it applies. */
type PendingCheck = { reasons: Set<ConversationWorkersRead>; settled: (() => void)[] }

/**
 * Tells a `workers` event whenever a chat conversation's running state changes. Checks wait for one
 * read of every conversation asked about, and one read runs at a time, so a poll of many
 * conversations is a single read off the runtime's thread rather than one per conversation.
 */
export class ConversationWorkers {
  private readonly tracked = new Map<string, TrackedConversationWorkers>()
  // Read before, or being read now.
  private readonly known = new Set<string>()
  private pending = new Map<string, PendingCheck>()
  // A read is queued or in flight; checks made meanwhile join the next one.
  private reading = false
  private poll: { cancel: () => void } | null = null
  // A clear outdates reads still in flight.
  private generation = 0

  constructor(private readonly deps: ConversationWorkersDeps) {}

  /** Undefined before its first read. */
  runningOf(paneKey: string): boolean | undefined {
    return this.tracked.get(paneKey)?.running
  }

  /** A snapshot entry's workers fields, absent before the first read. */
  snapshotOf(paneKey: string): WorkersSnapshot {
    const tracked = this.tracked.get(paneKey)
    return tracked === undefined
      ? {}
      : {
          workersRunning: tracked.running,
          workers: { open: tracked.open, active: tracked.active, tasks: tracked.tasks }
        }
  }

  /** Whether the last read saw live Claude background tasks on this pane. */
  hasTasks(paneKey: string): boolean {
    return (this.tracked.get(paneKey)?.tasks ?? 0) > 0
  }

  /** Read before, or being read now. */
  isKnown(paneKey: string): boolean {
    return this.known.has(paneKey)
  }

  check(paneKey: string, reason: ConversationWorkersRead): Promise<void> {
    const linked = this.deps.linkedFor(paneKey)
    if (!linked || linked.link.bot?.kind === 'bot-chat') {
      this.forget(paneKey)
      return Promise.resolve()
    }
    this.known.add(paneKey)
    return new Promise((resolve) => {
      const entry = this.pending.get(paneKey) ?? { reasons: new Set(), settled: [] }
      entry.reasons.add(reason)
      entry.settled.push(resolve)
      this.pending.set(paneKey, entry)
      if (!this.reading) {
        this.reading = true
        // Checks made in the same turn, as a poll's, share one read.
        queueMicrotask(() => void this.readPending())
      }
    })
  }

  private async readPending(): Promise<void> {
    while (this.pending.size > 0) {
      const batch = this.pending
      this.pending = new Map()
      try {
        await this.read(batch)
      } catch (error) {
        // One failed apply must not wedge every later check behind it.
        console.warn('[connector] could not apply conversations’ workers', error)
        for (const entry of batch.values()) {
          settle(entry)
        }
        this.schedule()
      }
    }
    this.reading = false
  }

  private async read(batch: Map<string, PendingCheck>): Promise<void> {
    const { generation } = this
    const linked = new Map<string, LinkedConversation>()
    const readWorkers = new Set<string>()
    for (const [paneKey, entry] of batch) {
      const conversation = this.deps.linkedFor(paneKey)
      if (conversation) {
        linked.set(paneKey, conversation)
        const prior = this.tracked.get(paneKey)
        const needsWorkers =
          entry.reasons.has('watch') ||
          entry.reasons.has('turn-ended') ||
          !prior ||
          (entry.reasons.has('poll') && (prior.open > 0 || prior.workersUnverified))
        if (needsWorkers) {
          readWorkers.add(conversation.link.sessionId)
        }
      } else {
        this.forget(paneKey)
      }
    }
    let activities: ReadonlyMap<string, ConversationWorkerAnswer> | null | undefined
    try {
      activities =
        linked.size > 0
          ? await this.deps.workerActivities(
              [...linked.values()].map(({ link }) => link),
              { readWorkers }
            )
          : null
    } catch (error) {
      console.warn('[connector] could not read conversations’ workers', error)
      activities = undefined
    }
    for (const [paneKey, entry] of batch) {
      const conversation = linked.get(paneKey)
      const newer = this.pending.get(paneKey)
      if (generation !== this.generation || !conversation) {
        settle(entry)
      } else if (newer) {
        // Only a pane's newest read applies; it keeps what this one was asked for.
        for (const reason of entry.reasons) {
          newer.reasons.add(reason)
        }
        newer.settled.push(...entry.settled)
      } else {
        const answer =
          activities === undefined
            ? 'unread'
            : (activities?.get(conversation.link.sessionId) ?? null)
        if (answer !== null && typeof answer === 'object' && 'tasksOnly' in answer) {
          this.applyTasksOnly(paneKey, conversation, answer.tasks)
        } else {
          const unread = answer === 'unread' || (answer !== null && 'unread' in answer)
          const activity = unread
            ? this.unreadActivity(paneKey, answer === 'unread' ? undefined : answer.tasks)
            : answer
          if (activity !== null) {
            this.apply(paneKey, conversation, activity, entry.reasons, unread)
          }
        }
        settle(entry)
      }
    }
    this.schedule()
  }

  private unreadActivity(paneKey: string, freshTasks?: number): WorkerRead {
    return unreadWorkerActivity(this.tracked.get(paneKey), freshTasks)
  }

  private apply(
    paneKey: string,
    linked: LinkedConversation,
    read: WorkerRead,
    reasons: ReadonlySet<ConversationWorkersRead>,
    workersUnverified: boolean
  ): void {
    const { tracked, event } = applyWorkerRead({
      prior: this.tracked.get(paneKey),
      pane: conversationPane(linked.link, linked.workspace.worktreeId),
      read,
      reasons,
      workersUnverified,
      now: this.deps.now()
    })
    this.tracked.set(paneKey, tracked)
    if (event) {
      this.deps.emit(event)
    }
  }

  private applyTasksOnly(paneKey: string, linked: LinkedConversation, rawTasks: number): void {
    const prior = this.tracked.get(paneKey)
    if (!prior) {
      return
    }
    const { tracked, event } = applyWorkerTasksOnly({
      prior,
      pane: conversationPane(linked.link, linked.workspace.worktreeId),
      rawTasks,
      now: this.deps.now()
    })
    this.tracked.set(paneKey, tracked)
    if (event) {
      this.deps.emit(event)
    }
  }

  // An unlinked conversation's workers no longer hold it.
  private forget(paneKey: string): void {
    const tracked = this.tracked.get(paneKey)
    this.tracked.delete(paneKey)
    if (tracked && (tracked.running || tracked.open > 0 || tracked.tasks > 0)) {
      this.deps.emit({ kind: 'workers', ...tracked.pane, ...CLEAR_WORKERS })
    }
  }

  /** Recent chats' workers, each once: a restart may have outlived or missed their end. */
  watched(conversations: readonly { paneKey: string; activeAt: number }[]): void {
    const since = this.deps.now() - CONNECTOR_CLIENT_LIMITS.snapshotActiveWindowMs
    for (const { paneKey, activeAt } of conversations) {
      if (activeAt >= since && !this.isKnown(paneKey)) {
        void this.check(paneKey, 'watch')
      }
    }
  }

  clearWhere(predicate: (paneKey: string) => boolean): void {
    for (const paneKey of this.tracked.keys()) {
      if (predicate(paneKey)) {
        this.tracked.delete(paneKey)
      }
    }
    for (const paneKey of this.known) {
      if (predicate(paneKey)) {
        this.known.delete(paneKey)
      }
    }
    for (const [paneKey, entry] of this.pending) {
      if (predicate(paneKey)) {
        settle(entry)
        this.pending.delete(paneKey)
      }
    }
    if (this.openPanes().length === 0) {
      this.poll?.cancel()
      this.poll = null
    }
  }

  clear(): void {
    this.generation++
    this.poll?.cancel()
    this.poll = null
    this.tracked.clear()
    this.known.clear()
    for (const entry of this.pending.values()) {
      settle(entry)
    }
    this.pending.clear()
  }

  // Only conversations with open workers are polled; one without is read again at its next turn end.
  private schedule(): void {
    if (this.poll || this.openPanes().length === 0) {
      return
    }
    this.poll = this.deps.setTimer(() => {
      this.poll = null
      for (const paneKey of this.openPanes()) {
        void this.check(paneKey, 'poll')
      }
    }, CONVERSATION_WORKERS_POLL_MS)
  }

  private openPanes(): string[] {
    return [...this.tracked].flatMap(([k, t]) => (t.open > 0 || t.tasks > 0 ? [k] : []))
  }
}

function settle(entry: PendingCheck): void {
  for (const resolve of entry.settled) {
    resolve()
  }
}
