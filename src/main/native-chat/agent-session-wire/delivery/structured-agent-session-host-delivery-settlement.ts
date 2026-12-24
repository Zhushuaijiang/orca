import type { UnsentSendHold } from '../../agent-session-journal/queued-messages/journal-unsent-send-hold'
import { resettleOpenStructuredAgentSessionConversation } from '../host/structured-agent-session-conversation-open'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { holdClosedStructuredAgentSessionSends } from '../termination/structured-agent-session-host-lifetime'
import { settleStructuredAgentSessionLeftovers } from '../termination/structured-agent-session-leftover-settlement'

export async function holdClosedHostDeliveryInput(
  deps: StructuredAgentSessionHostDeps,
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>,
  sessionId: string,
  clientMessageId: string,
  fence: number,
  cause: UnsentSendHold['cause']
): Promise<void> {
  const session = sessions.get(sessionId)
  if (
    session &&
    !(await holdClosedStructuredAgentSessionSends(
      deps,
      sessionId,
      session.journal,
      { mark: 'settled', unrun: { only: { clientMessageId, fence } } },
      cause
    ))
  ) {
    throw new Error('settling an unwritten closed input failed')
  }
}

export async function settleHostDeliveryLeftovers(
  deps: StructuredAgentSessionHostDeps,
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>,
  sessionId: string,
  owner: () => void
): Promise<void> {
  const session = sessions.get(sessionId)
  if (!session) {
    return
  }
  const result = await settleStructuredAgentSessionLeftovers({
    store: deps.store,
    sessionId,
    journal: session.journal,
    ended: session.lastEndedChild,
    finalizingOwner: owner
  })
  if (!result.ok) {
    throw result.error
  }
}

export function subscribeHostDeathEvidenceResettle(input: {
  deps: StructuredAgentSessionHostDeps
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  trackStart: <T>(start: Promise<T>) => Promise<T>
}): () => void {
  const { deps, sessions, serialize, trackStart } = input
  // Queue death-proof revisions without awaiting: the writer may already hold session serialization.
  return deps.store.onDeathEvidence((sessionId) => {
    const session = sessions.get(sessionId)
    // User-close retires its handle; the next open can derive proof.
    if (session && session.child?.close?.cause !== 'user-close') {
      void trackStart(
        serialize(sessionId, () =>
          resettleOpenStructuredAgentSessionConversation(deps, sessionId, sessions.get(sessionId))
        )
      ).catch((error: unknown) =>
        deps.logger.warn('resettling an open chat after its owner died failed', {
          scope: 'death-evidence-resettle',
          sessionId,
          error
        })
      )
    }
  })
}
