import type { AgentJournalCursor } from '../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { PendingPrompt } from '../../shared/agent-status/contracts/agent-pending-prompt'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type {
  ConnectorActsFor,
  ConnectorFailure,
  ConnectorPrompt,
  ConnectorTurnFor,
  ConnectorTurnOrigin
} from '../../shared/connectors/connector-cloud-contract'
import type {
  ConnectorSource,
  ExternalConversationLink
} from '../../shared/connectors/external-conversation-link'
import type { ConnectorWorkLink } from '../../shared/connector-work-link-contract'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { StructuredAgentSessionPromptStanding } from '../native-chat/agent-session-wire/observations/structured-agent-session-prompt-standing'
import type { ChatNews } from './external-conversation-chat'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import type { ConversationReplyFill } from './external-conversation-reply-fill'
import type { SnapshotEntryTrace } from './external-conversation-snapshot-prompts'
import type { ActivityEvent, ConversationTurnActivity } from './external-conversation-turn-activity'
import type { ConversationPane } from './external-conversation-types'
import type { ConversationWorkersDeps } from './external-conversation-workers'
import type { SlackMirrorTurn } from './slack-mirror'

export type ConversationEvent =
  // actsFor: whom the linked chat acts for, once Orca recorded it.
  | (ConversationPane & {
      kind: 'linked'
      agent: ExternalConversationLink['agent']
      actsFor?: ConnectorActsFor
    })
  // The linked chat was deleted, so its thread is free.
  | (ConversationPane & { kind: 'unlinked' })
  // answered: the agent worked past this prompt, so someone answered it in Orca.
  | (ConversationPane & {
      kind: 'prompt'
      prompt: ConnectorPrompt
      answered?: true
      answeredWith?: string
    })
  // deliveryId: the delivery the turn answers, when exactly one started it.
  | (ConversationPane & { kind: 'turn-started'; at: number; deliveryId?: string })
  | (ConversationPane & {
      kind: 'turn-ended'
      /** The ended turn's turn-started `at`; null when its start predates this watch. */
      turnId: number | null
      /** Host verdict; null means none was recorded. */
      stopReason: AgentTurnOutcome | null
      lastAssistantMessage?: string
      at: number
      /** Whether a connector delivery or someone in Orca asked for the turn. */
      origin?: ConnectorTurnOrigin
      /** Why a failed turn failed. */
      failure?: ConnectorFailure
      /** Pull requests the conversation's bot work opened. */
      links?: ConnectorWorkLink[]
      /** An Orca-typed turn whose owner's words posted to the Slack thread: its reply posts too. */
      mirror?: true
      /** Whom a turn no delivery started acts for, so its final post counts as them on Slack. */
      turnFor?: ConnectorTurnFor
      /** The thread's turn state only: its answer goes through the reply outbox. */
      stateOnly?: true
      /** Paused at a usage limit with a known reset: an automatic continue picks it up then. */
      resumes?: true
    })
  // Whether orchestration workers the chat started still run, told on each change.
  | (ConversationPane & { kind: 'workers'; running: boolean })
  // What a heard turn is doing now (the tool it is inside), a few seconds apart at most.
  | ActivityEvent

export type ConversationSnapshot = {
  kind: 'snapshot'
  conversations: (ConversationPane & {
    agent: ExternalConversationLink['agent']
    working: boolean
    prompt: ConnectorPrompt | null
    /** The pane's latest turn, as its turn events name it; null before any. */
    turnId: number | null
    /** When the conversation last showed activity: its link, or its agent's latest status report. */
    activeAt: number
    /** Once the chat's workers were read. */
    workersRunning?: boolean
    /** Why the entry reads as it does, for the snapshot's trace only; never sent. */
    trace?: SnapshotEntryTrace
  })[]
}

export type ConversationWatchScope = 'cloud' | 'local'
export type ConversationWatchListener = (event: ConversationSnapshot | ConversationEvent) => void

export type ConversationEventsDeps = {
  store: ExternalConversationLinkStore
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  onAgentPaneChange: (listener: (change: AgentPaneChange) => void) => () => void
  pendingPrompt: (link: ExternalConversationLink) => PendingPrompt | null
  promptStanding: (
    link: ExternalConversationLink,
    promptId: string,
    cursor?: AgentJournalCursor
  ) => StructuredAgentSessionPromptStanding
  promptCursor?: (link: ExternalConversationLink, id: string) => AgentJournalCursor | undefined
  onChatNews: (listener: (news: ChatNews) => void) => () => void
  onWatchDisposed?: () => void
  chatTurnOrigin: (sessionId: string, turnAt: number | null) => ConnectorTurnOrigin
  chatTurnDelivered: (sessionId: string) => boolean
  chatTurnDelivery: (sessionId: string, turnAt: number) => string | undefined
  chatTurnWaiting: (sessionId: string) => boolean
  runningTurnReported: (sessionId: string) => boolean
  workLinks: (link: ExternalConversationLink) => Promise<ConnectorWorkLink[]>
  workerActivities: ConversationWorkersDeps['workerActivities']
  promptsAudience: () => boolean
  mirrorTurn?: (sessionId: string) => SlackMirrorTurn | null
  actsForOf?: (sessionId: string) => ConnectorActsFor | undefined
  replyFill?: () => ConversationReplyFill | null
  turnOpener: (sessionId: string) => AgentJournalRenderItem | null
  turnPlan?: ConstructorParameters<typeof ConversationTurnActivity>[0]['turnPlan']
  resolvedPrompt?: (
    sessionId: string,
    itemId: string
  ) => AgentJournalRenderItem | null | Promise<AgentJournalRenderItem | null>
  turnStartedAt?: (sessionId: string) => number | null
  /** In-flight connector source for unlinked panes so cloud resets never evict local deliveries. */
  paneSource?: (paneKey: string) => ConnectorSource | undefined
  setTimer: (callback: () => void, ms: number) => { cancel(): void }
  now: () => number
}
