import {
  accountSwitchRefreshDue,
  createFreshInputAdmission
} from './structured-agent-session-fresh-input-admission'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  launchRefreshDue,
  type StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import {
  beginSubmissionHandover,
  type StructuredAgentSessionPendingHandover
} from './structured-agent-session-handover'
import {
  assertStructuredAgentSessionInputReady,
  rejectUnreadyInput,
  settleRestartSelection
} from './structured-agent-session-input-readiness'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import { createStructuredAgentSessionInputContinuation } from './structured-agent-session-input-continuation'

/** The scheduler's selected input keeps one handover while its exact child binding changes. */
export async function beginStructuredAgentSessionInputHandover(
  deps: StructuredAgentSessionDeliveryLoopDeps,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  awaitedChild: StructuredAgentSessionProviderChild,
  next: AgentJournalSubmission & { liveTurnId?: string },
  isDisposed: () => boolean
): Promise<StructuredAgentSessionPendingHandover | null> {
  const state = {
    binding: awaitedChild,
    recorder: deps.recordRanOptions?.(sessionId, awaitedChild.fence, next)
  }
  const ownsInput = () => deps.sessions.get(sessionId) === session
  const isBound = () => deps.sessions.get(sessionId) === session && session.child === state.binding
  const isCurrent = () => isBound() && !state.binding.close
  const toolsRefresh = () => launchRefreshDue(deps, sessionId, next.clientMessageId)
  const toolsDue = async () => (await toolsRefresh()) === 'due'
  const accountDue = (signal?: AbortSignal) =>
    accountSwitchRefreshDue(deps, sessionId, next.clientMessageId, signal)
  const validate = (signal?: AbortSignal) =>
    assertStructuredAgentSessionInputReady({
      deps,
      sessionId,
      session,
      binding: state.binding,
      next,
      disposed: isDisposed(),
      signal
    })
  try {
    await validate()
  } catch (error) {
    if (!(error instanceof StructuredAgentSessionInputNotAdmitted) || !error.outcome) {
      throw error
    }
    await rejectUnreadyInput(session, next.clientMessageId, state.binding.fence, error.outcome)
    return null
  }
  const failureTextContext = await deps.failureTextContext(sessionId)
  return beginSubmissionHandover(
    {
      sessionId,
      journal: session.journal,
      fence: awaitedChild.fence,
      adapter: deps.adapter,
      agents: deps.agents,
      failureTextContext: failureTextContext,
      record: () => deps.record(sessionId),
      prepareUserMessage: deps.prepareUserMessage,
      turnContext: deps.turnContext,
      ...(deps.clearProviderHandoff
        ? { clearProviderHandoff: () => deps.clearProviderHandoff!(sessionId) }
        : {}),
      ...(deps.onMessageAdmitted ? { onMessageAdmitted: deps.onMessageAdmitted } : {}),
      ...(deps.captureTurnBaseline
        ? {
            captureTurnBaseline: (
              clientMessageId: string,
              signal?: AbortSignal,
              skipSnapshot?: boolean
            ) => deps.captureTurnBaseline!(sessionId, clientMessageId, signal, skipSnapshot)
          }
        : {}),
      ...(deps.childOnOtherAccount ? { accountRefreshDue: accountDue } : {}),

      admitFreshInput: createFreshInputAdmission(
        deps,
        sessionId,
        next,
        () => state.binding,
        validate,
        toolsRefresh
      ),
      continueInput: createStructuredAgentSessionInputContinuation({
        deps,
        sessionId,
        session,
        next,
        state,
        failureTextContext,
        ownsInput,
        isBound,
        isCurrent,
        toolsRefresh,
        toolsDue,
        accountDue,
        validate
      }),

      currentWork: () => deps.currentWork(sessionId),
      readWork: deps.readWork(sessionId),
      childWork: () => deps.readChildWork(sessionId),
      childWorkOpen: () => deps.childWorkOpen(sessionId),
      now: deps.now,
      acquireAborts: deps.acquireAborts,
      deliveryOrder: deps.deliveryOrder,
      workChanged: () => deps.workChanged?.(sessionId),
      holdClosedInput: (id, fence, cause) =>
        deps.holdClosedInput?.(sessionId, id, fence, cause) ?? Promise.resolve(),
      settled: (id) => settleRestartSelection(session, id),
      settleEndedInput: async (owner) => {
        if (session.lastEndedChild && sameProviderChild(session.lastEndedChild, state.binding)) {
          await deps.settleLeftovers?.(sessionId, owner)
        }
      },
      get recordRanOptions() {
        return state.recorder
      }
    },
    next,
    // Re-read right before the provider call, which runs outside the serialize.
    isCurrent,
    isBound
  )
}
