import { assertRestartKeptConversation } from './structured-agent-session-lost-conversation'
import {
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionContinueInput
} from './structured-agent-session-input-admission'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionFailureWordsContext } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { continuingStructuredAgentSessionInput } from './structured-agent-session-handing-over'
import {
  awaitToolsRefresh,
  type LaunchToolsRefresh,
  type StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionRanRecorder } from '../options/structured-agent-session-ran-options'
import { providerStartupFailureFact } from '../startup/structured-agent-session-failure-text'
import {
  refusedStructuredAgentSessionStart,
  failedStructuredAgentSessionInputContinuation,
  type startThatFailedWhileQueued
} from '../startup/structured-agent-session-start-failure-row'
import { structuredAgentSessionEndedChildFailure } from '../termination/structured-agent-session-ended-child-failure'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import { previousExitUnverifiableRefusal } from '../termination/structured-agent-session-child-close'

const unreached = { failure: agentSessionFailureFact('restartFailed', { neverReachedAgent: true }) }

type StartFailure = NonNullable<Awaited<ReturnType<typeof startThatFailedWhileQueued>>>

export type StructuredAgentSessionHandoverBindingState = {
  binding: StructuredAgentSessionProviderChild
  recorder: ReturnType<StructuredAgentSessionRanRecorder> | undefined
}

export function createStructuredAgentSessionInputContinuation(input: {
  deps: StructuredAgentSessionDeliveryLoopDeps
  sessionId: string
  session: StructuredAgentSessionHostSession
  next: AgentJournalSubmission & { liveTurnId?: string }
  state: StructuredAgentSessionHandoverBindingState
  failureTextContext: AgentSessionFailureWordsContext
  ownsInput: () => boolean
  isBound: () => boolean
  isCurrent: () => boolean
  toolsRefresh: () => Promise<LaunchToolsRefresh>
  toolsDue: () => Promise<boolean>
  accountDue: (signal?: AbortSignal) => Promise<boolean>
  validate: (signal?: AbortSignal) => Promise<void>
}): StructuredAgentSessionContinueInput {
  const {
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
  } = input

  return async (signal, rebind, reason = 'auto') => {
    const failed = (cause: StartFailure['cause'], fence: number, startKey = next.clientMessageId) =>
      failedStructuredAgentSessionInputContinuation(
        session.journal,
        failureTextContext,
        cause,
        fence,
        startKey
      )
    // Never reached a child; a kept child lacking the launch's tools gets nothing, so a retry works.
    const restartFailed = () =>
      deps.serialize(sessionId, () => failed(unreached, state.binding.fence))
    try {
      const mode = await waitForPromiseWithSignal(
        deps.serialize(sessionId, async () => {
          await validate(signal)
          return reason === 'tools' || reason === 'replaced' || reason === 'account'
            ? null
            : deps.immediatePermission?.(sessionId)
        }),
        signal
      )
      const transitionNeeded =
        mode &&
        (reason === 'auto' ||
          mode !== state.binding.permissionMode ||
          deps.adapter.permissionModeRequiresAcquisition?.(sessionId, mode) !== undefined)
      if (
        transitionNeeded &&
        deps.adapter.settlePermissionTransition &&
        !(await waitForPromiseWithSignal(
          deps.adapter.settlePermissionTransition({
            sessionId,
            fence: state.binding.fence,
            mode,
            signal
          }),
          signal
        ))
      ) {
        // oxlint-disable-next-line typescript/return-await -- this already records the failure; the catch must not record a second one
        return restartFailed()
      }
      // Outside the chat's lane, bounded: the kept child's replay acks on its own meanwhile.
      const held = reason === 'tools' ? await awaitToolsRefresh(toolsRefresh, signal) : null
      if (held === 'pending') {
        // oxlint-disable-next-line typescript/return-await -- this already records the failure; the catch must not record a second one
        return restartFailed()
      }
      const claim = await waitForPromiseWithSignal(
        deps.serialize(sessionId, async () => {
          await validate(signal)
          if (
            !ownsInput() ||
            !continuingStructuredAgentSessionInput(session.journal, next.clientMessageId)
          ) {
            throw new Error('input continuation no longer owns its submission')
          }
          const latest = deps.immediatePermission?.(sessionId)
          const permissionAcquire =
            (reason === 'auto' && latest === 'auto') ||
            (!!latest &&
              (deps.adapter.permissionModeRequiresAcquisition?.(sessionId, latest) ??
                latest !== state.binding.permissionMode))
          // Past the hold a replay stays acked, so only 'due' (never 'pending') replaces a child.
          const acquire =
            reason === 'tools'
              ? await toolsDue()
              : reason === 'account'
                ? await accountDue(signal)
                : reason === 'replaced' || permissionAcquire
          if (!acquire) {
            return null
          }
          await (deps.stopPermissionTransitionChild
            ? deps.stopPermissionTransitionChild(sessionId, `input-${reason}`)
            : deps.retireOutgrownChild(sessionId, next.clientMessageId))
          signal?.throwIfAborted()
          const ended = session.lastEndedChild
          if (
            !ownsInput() ||
            session.child ||
            !ended ||
            !sameProviderChild(ended, state.binding) ||
            !ended.rootGone ||
            ended.cause !== 'evict'
          ) {
            throw new Error('input continuation lost its provider binding')
          }
          return deps.startProviderChild(sessionId, next)
        }),
        signal
      )
      if (!claim) {
        return { kind: 'ready', isCurrent }
      }
      const started = await waitForPromiseWithSignal(claim.outcome, signal)
      if (!started.ok) {
        // oxlint-disable-next-line typescript/return-await -- this already records the failure; the catch must not record a second one
        return deps.serialize(sessionId, () =>
          failed(
            started.aborted
              ? { failure: agentSessionFailureFact('cancelled') }
              : refusedStructuredAgentSessionStart(deps.record(sessionId), started).cause,
            deps.conversationFence(sessionId)
          )
        )
      }
      const child = deps.sessions.get(sessionId)?.child
      const rebound = await waitForPromiseWithSignal(
        deps.serialize(sessionId, async () => {
          signal?.throwIfAborted()
          const current = deps.sessions.get(sessionId)?.child
          if (
            !ownsInput() ||
            !current ||
            current !== child ||
            current.close ||
            current.phase !== 'ready'
          ) {
            const ended = session.lastEndedChild
            return failed(
              (ended && (!child || sameProviderChild(ended, child))
                ? structuredAgentSessionEndedChildFailure(ended)
                : undefined) ?? { failure: agentSessionFailureFact('startFailed') },
              child?.fence ?? deps.conversationFence(sessionId),
              child?.generation ?? next.clientMessageId
            )
          }
          state.binding = current
          await assertRestartKeptConversation(reason, next, sessionId, session, deps)
          state.recorder = deps.recordRanOptions?.(sessionId, state.binding.fence, next)
          await rebind(current.fence)
          await validate(signal)
          return null
        }),
        signal
      )
      if (rebound) {
        return rebound
      }
      return { kind: 'ready', isCurrent }
    } catch (error) {
      if (error instanceof StructuredAgentSessionInputNotAdmitted && error.outcome) {
        return { kind: 'failed', fence: state.binding.fence, outcome: error.outcome }
      }
      if (signal?.aborted) {
        return deps.serialize(sessionId, () => {
          const ended = session.lastEndedChild
          return failed(
            (ended?.cause === 'exit' ? structuredAgentSessionEndedChildFailure(ended) : null) ?? {
              failure: agentSessionFailureFact('cancelled')
            },
            deps.conversationFence(sessionId)
          )
        })
      }
      return deps.serialize(sessionId, () =>
        failed(
          state.binding.close && isBound()
            ? { refusal: previousExitUnverifiableRefusal() }
            : { failure: providerStartupFailureFact(error) },
          deps.conversationFence(sessionId)
        )
      )
    }
  }
}
