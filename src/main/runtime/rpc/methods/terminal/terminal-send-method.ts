import { isTerminalInputPaused } from '../../../terminal/input/terminal-input-admission'
import { defineMethod } from '../../core'
import { isUntypedTerminalInput } from '../../../../../shared/terminal/input/terminal-untyped-input'
import { applyYunxiaoRequirementPromptGate } from '../../../../../shared/yunxiao-requirement-prompt-gate'
import { assertTerminalAgentSendable } from '../../terminal/terminal-agent-send-guard'
import { TerminalSend } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
import {
  assertTerminalSendExactPtyBinding,
  canonicalMobileViewportClient,
  getTerminalSendGuardRefusedReason,
  terminalInputSourceForClient,
  isTerminalSendGuardNotWritable,
  terminalSendAfterWrite,
  resolveMobileFloorClientId,
  validateMobileQueryReplyClientId,
  type MobileInputFloorClaimHolder
} from './terminal-input-delivery'
import { updateViewportForClient } from './terminal-viewport-update'
import { isGuardedCombinedTerminalSend } from './terminal-send-pre-wake-refusal'
import { assertTerminalSendTextsAllowed } from './terminal-send-text-check'
import {
  ensureUnsupportedTerminalPromptReceipt,
  observeReplayedTerminalPrompt
} from './terminal-prompt-receipt'
import { observeQuestionAnswerSend } from './terminal-send-question-answered'
import {
  TERMINAL_INPUT_SESSION_METHOD,
  withTerminalInputSequence
} from './terminal-send-input-sequence'
import { dispatchTerminalSendWrite, refusedTerminalSend } from './terminal-send-dispatch'

export const TERMINAL_SEND_METHODS = [
  defineMethod({
    name: 'terminal.send',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalSend,
    handler: withTerminalInputSequence(
      async (
        params,
        {
          runtime,
          caller,
          clientId,
          pairedDeviceId,
          signal,
          orchestrationMutation,
          recordMutationReceipt,
          markMutationEffectPossible,
          replayedMutationReceipt
        },
        assertSequenceBinding
      ) => {
        const inputSource = terminalInputSourceForClient(params.client, caller)
        await assertTerminalSendTextsAllowed(params, runtime)
        const canonicalClient = canonicalMobileViewportClient(params.client, pairedDeviceId)
        const queryReplyClientId = validateMobileQueryReplyClientId(
          params,
          clientId,
          canonicalClient
        )
        const replayObservation = await observeReplayedTerminalPrompt(
          runtime,
          params.terminal,
          replayedMutationReceipt,
          params.waitSubmitMs,
          signal
        )
        if (replayObservation) {
          return replayObservation
        }
        if (isGuardedCombinedTerminalSend(params)) {
          return refusedTerminalSend(params.terminal)
        }
        // A slept agent resumes in place first, so every check below reads its woken process.
        if (params.inputKind !== 'query-reply' && (params.text || params.enter)) {
          await runtime.parts.resume.wakeSleptAgentHandle(params.terminal, { signal })
        }
        // Reject stale handles before evaluating driver/lock state on the wrong PTY (#7718).
        const leaf = runtime.parts.records.resolveLiveLeafForHandle(params.terminal)
        const driver = leaf?.ptyId ? runtime.parts.views.getDriver(leaf.ptyId) : null
        if (
          queryReplyClientId &&
          leaf?.ptyId &&
          (!runtime.parts.views.isMobileTerminalQueryReplyAuthority(
            leaf.ptyId,
            queryReplyClientId
          ) ||
            !runtime.parts.views.shouldForwardTerminalQueryReply(leaf.ptyId, params.text!))
        ) {
          return refusedTerminalSend(params.terminal)
        }
        if (leaf?.ptyId && isTerminalInputPaused(runtime.parts.views, leaf.ptyId, inputSource)) {
          return refusedTerminalSend(params.terminal)
        }
        if (
          leaf?.ptyId &&
          inputSource === 'desktop' &&
          params.client?.type === 'desktop' &&
          params.claimViewport === true &&
          params.viewport &&
          // Only deliberate input may claim viewport ownership; focus/query sends otherwise trigger resize wars (#26469).
          !(
            typeof params.text === 'string' &&
            isUntypedTerminalInput(params.text) &&
            params.enter !== true &&
            params.interrupt !== true
          )
        ) {
          const claim = await updateViewportForClient(
            runtime,
            leaf.ptyId,
            `send:${params.client.id}`,
            params.client,
            params.viewport,
            'desktop',
            'refresh',
            true
          )
          // Without a stream, sends cannot safely claim ownership; refuse stale geometry.
          if (
            !claim.updated ||
            isTerminalInputPaused(runtime.parts.views, leaf.ptyId, inputSource)
          ) {
            return refusedTerminalSend(params.terminal)
          }
        }
        // Recheck permission and agent presence immediately before PTY acceptance.
        const assertSendPreconditions =
          params.requireAgentStatus === 'sendable'
            ? async (ptyId?: string): Promise<void> => {
                await assertTerminalAgentSendable({
                  runtime,
                  handle: params.terminal,
                  assertWritable: () => {
                    assertTerminalSendExactPtyBinding(runtime, params.terminal, ptyId)
                  }
                })
              }
            : undefined
        if (params.requireAgentStatus === 'sendable') {
          try {
            await assertSendPreconditions?.(leaf?.ptyId ?? undefined)
          } catch (error) {
            if (isTerminalSendGuardNotWritable(error)) {
              return refusedTerminalSend(params.terminal)
            }
            const refusedReason = getTerminalSendGuardRefusedReason(error)
            if (!refusedReason) {
              throw error
            }
            return refusedTerminalSend(params.terminal, refusedReason)
          }
        }
        const { requireStartupDialog } = params
        // Checked right before the bytes go out: the card's keys are aimed from the screen it was read off.
        const assertStartupDialogCurrent =
          requireStartupDialog !== undefined
            ? (ptyId?: string): void => {
                if (
                  !ptyId ||
                  !runtime.parts.agents.claimStartupDialogChoice(ptyId, requireStartupDialog)
                ) {
                  throw new Error('terminal_guard_not_writable')
                }
              }
            : undefined
        const mobileFloorClientId = resolveMobileFloorClientId(driver, canonicalClient)
        const mobileFloorClaim: MobileInputFloorClaimHolder = { current: null }
        const beforeWrite =
          assertSequenceBinding ||
          assertSendPreconditions ||
          assertStartupDialogCurrent ||
          (orchestrationMutation && params.agentPrompt === true)
            ? async (ptyId?: string): Promise<void> => {
                assertSequenceBinding?.(ptyId)
                await assertSendPreconditions?.(ptyId)
                assertSequenceBinding?.(ptyId)
                assertStartupDialogCurrent?.(ptyId)
                if (orchestrationMutation && params.agentPrompt === true) {
                  markMutationEffectPossible?.()
                }
              }
            : undefined
        const useSettledAgentPrompt =
          params.agentPrompt === true &&
          typeof params.text === 'string' &&
          params.text.length > 0 &&
          params.enter === true &&
          params.interrupt !== true &&
          params.client?.type === 'desktop' &&
          (await runtime.parts.mail.isTerminalRunningSettledPromptAgent(params.terminal))
        const reserveWrite =
          params.inputKind !== 'query-reply' && leaf?.ptyId && mobileFloorClientId
            ? (ptyId: string): void => {
                const claim = runtime.parts.views.beginMobileInputFloor(ptyId, mobileFloorClientId)
                // A send that names no client only borrowed the floor, so it finishes after that phone leaves.
                if (!claim && canonicalClient) {
                  throw new Error('mobile_input_floor_unavailable')
                }
                mobileFloorClaim.current = claim
              }
            : undefined
        const answered = observeQuestionAnswerSend(params, runtime)
        // Guarded agent sends must pass the Yunxiao requirement prompt gate before reaching the PTY.
        const text =
          params.requireAgentStatus === 'sendable' && params.text
            ? applyYunxiaoRequirementPromptGate(params.text)
            : params.text
        const afterWrite = terminalSendAfterWrite(
          runtime,
          params,
          mobileFloorClientId,
          mobileFloorClaim
        )
        const dispatched = await dispatchTerminalSendWrite({
          runtime,
          params,
          text,
          useSettledAgentPrompt,
          inputSource,
          signal,
          beforeWrite,
          reserveWrite,
          afterWrite,
          orchestrationMutation,
          recordMutationReceipt,
          mobileFloorClaim
        })
        if (dispatched.kind === 'response') {
          return dispatched.response
        }
        let result = dispatched.result
        if (result.accepted !== true) {
          mobileFloorClaim.current?.rollback()
        }
        if (
          result.accepted === true &&
          params.enter === true &&
          params.client?.type === 'mobile' &&
          params.resolvedLaunchDraft
        ) {
          runtime.notifyNativeChatLaunchDraftResolved(params.terminal, params.resolvedLaunchDraft)
        }
        if (orchestrationMutation && params.agentPrompt === true && !result.prompt) {
          result = ensureUnsupportedTerminalPromptReceipt(
            runtime,
            params.terminal,
            orchestrationMutation.requestId,
            result
          )
        }
        // Deliberate mobile input claims its driver floor; clientless sends use the current mobile driver.
        return { send: answered(result) }
      }
    )
  }),
  TERMINAL_INPUT_SESSION_METHOD
]
