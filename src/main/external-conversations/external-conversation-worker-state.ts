// Pure state transitions and timeout caps for ConversationWorkers.
import type { ConversationEvent } from './external-conversation-event-types'
import type { ConversationPane } from './external-conversation-types'
import { NONE_WORKERS, type WorkerRead } from './external-conversation-worker-activities'

// While some run, how often their end is looked for.
export const CONVERSATION_WORKERS_POLL_MS = 10_000
// A worker that never settles cannot keep a conversation working past this after the bot's last turn.
export const CONVERSATION_WORKERS_MAX_RUNNING_MS = 6 * 60 * 60 * 1000
// Lost contact is no exit, but a host that never answers again cannot hold the conversation either.
export const CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS = 15 * 60 * 1000

/**
 * Why a chat's workers are read: its turn ended (which restarts the running bound), a watch began
 * (whose first read is told even when none runs, since an earlier process may have told otherwise),
 * a poll while some run, or a tasks-only refresh on an idle status update.
 */
export type ConversationWorkersRead = 'turn-ended' | 'watch' | 'poll' | 'tasks'

export type TrackedConversationWorkers = {
  pane: ConversationPane
  running: boolean
  // An idle worker is read on: it resumes without a turn of this conversation's.
  open: number
  active: number
  tasks: number
  // Separate 6-hour bounds for workers and background tasks so one never shortens the other.
  since: number
  tasksSince: number
  unverifiableSince: number | null
  // The last worker read failed; keep retrying on the poll until one succeeds.
  workersUnverified: boolean
}

export function boundedWorkerTasks(
  rawTasks: number,
  prior: Pick<TrackedConversationWorkers, 'tasks' | 'tasksSince'> | undefined,
  now: number
): { tasks: number; tasksSince: number } {
  const tasksSince = !prior || prior.tasks === 0 ? now : prior.tasksSince
  const tasksWithinCap = rawTasks > 0 && now - tasksSince < CONVERSATION_WORKERS_MAX_RUNNING_MS
  return {
    tasks: tasksWithinCap ? Math.min(Math.max(0, rawTasks), 1_000) : 0,
    tasksSince
  }
}

// An unread worker read keeps open workers under the out-of-contact bound, with any fresh task count.
export function unreadWorkerActivity(
  prior: TrackedConversationWorkers | undefined,
  freshTasks?: number
): WorkerRead {
  const tasks = freshTasks ?? prior?.tasks ?? 0
  if (!prior || prior.open === 0) {
    return tasks > 0 ? { activity: 'none', open: 0, active: 0, tasks } : NONE_WORKERS
  }
  return { activity: prior.running ? 'unverifiable' : 'idle', open: prior.open, active: 0, tasks }
}

export function applyWorkerRead(input: {
  prior: TrackedConversationWorkers | undefined
  pane: ConversationPane
  read: WorkerRead
  reasons: ReadonlySet<ConversationWorkersRead>
  workersUnverified: boolean
  now: number
}): { tracked: TrackedConversationWorkers; event: ConversationEvent | null } {
  const { prior, pane, read, reasons, workersUnverified, now } = input
  const since = !prior || prior.open === 0 ? now : prior.since
  const { tasks, tasksSince } = boundedWorkerTasks(read.tasks, prior, now)
  const unverifiableSince =
    read.activity === 'unverifiable' ? (prior?.unverifiableSince ?? now) : null
  const workersWithinCap = read.open > 0 && now - since < CONVERSATION_WORKERS_MAX_RUNNING_MS
  const unverifiableExpired =
    unverifiableSince !== null &&
    now - unverifiableSince >= CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
  // Past 15 min unverifiable, drop `running` without dropping `open` to 0 so an unreachable
  // paired host does not latch a live status line closed before the 6-hour cap.
  const open = workersWithinCap ? read.open : 0
  const active = workersWithinCap && !unverifiableExpired ? Math.min(read.active, open) : 0
  const counts = { open, active, tasks }
  const running = open > 0 && !unverifiableExpired && read.activity !== 'idle'
  const tracked: TrackedConversationWorkers = {
    pane,
    running,
    ...counts,
    since,
    tasksSince,
    unverifiableSince,
    workersUnverified
  }
  const changed = prior
    ? running !== prior.running ||
      open !== prior.open ||
      active !== prior.active ||
      tasks !== prior.tasks
    : reasons.has('watch') || open > 0 || tasks > 0
  return {
    tracked,
    event: changed ? { kind: 'workers', ...pane, running, ...counts } : null
  }
}

export function applyWorkerTasksOnly(input: {
  prior: TrackedConversationWorkers
  pane: ConversationPane
  rawTasks: number
  now: number
}): { tracked: TrackedConversationWorkers; event: ConversationEvent | null } {
  const { prior, pane, rawTasks, now } = input
  const { tasks, tasksSince } = boundedWorkerTasks(rawTasks, prior, now)
  const tracked: TrackedConversationWorkers = { ...prior, pane, tasks, tasksSince }
  const event: ConversationEvent | null =
    tasks !== prior.tasks
      ? {
          kind: 'workers',
          ...pane,
          running: prior.running,
          open: prior.open,
          active: prior.active,
          tasks
        }
      : null
  return { tracked, event }
}
