import type { z } from 'zod'
import {
  TerminalInputPausedError,
  type TerminalInputSource
} from '../../../terminal/input/terminal-input-admission'
import { isComposerOccupiedRefusal } from '../../../terminal/input/occupied-agent-composer'
import type { RpcContext } from '../../core'
import type { TerminalSend } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
import type { RuntimeTerminalSend } from '../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import {
  getTerminalSendGuardRefusedReason,
  isTerminalSendGuardNotWritable,
  type MobileInputFloorClaimHolder
} from './terminal-input-delivery'

type SendParams = z.infer<typeof TerminalSend>

// Every refused send reports the same zero-byte result, with the guard's reason when it has one.
export function refusedTerminalSend(
  handle: string,
  refusedReason?: NonNullable<ReturnType<typeof getTerminalSendGuardRefusedReason>>
): { send: RuntimeTerminalSend } {
  return {
    send: { handle, accepted: false, bytesWritten: 0, ...(refusedReason ? { refusedReason } : {}) }
  }
}

export async function dispatchTerminalSendWrite(args: {
  runtime: RpcContext['runtime']
  params: SendParams
  text: string | undefined
  useSettledAgentPrompt: boolean
  inputSource: TerminalInputSource
  signal: AbortSignal | undefined
  beforeWrite: ((ptyId?: string) => Promise<void>) | undefined
  reserveWrite: ((ptyId: string) => void) | undefined
  afterWrite: (() => void) | undefined
  orchestrationMutation: RpcContext['orchestrationMutation']
  recordMutationReceipt: RpcContext['recordMutationReceipt']
  mobileFloorClaim: MobileInputFloorClaimHolder
}): Promise<
  | { kind: 'response'; response: { send: RuntimeTerminalSend } }
  | { kind: 'sent'; result: RuntimeTerminalSend }
> {
  const {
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
  } = args
  let acceptedPromptCheckpoint: { send: RuntimeTerminalSend } | undefined
  try {
    const result = useSettledAgentPrompt
      ? await runtime.parts.input.sendTerminalAgentPrompt(params.terminal, text!, {
          inputKind: 'driving',
          inputSource,
          beforeWrite,
          refuseComposerDraft: 'person-typed',
          ...(afterWrite ? { afterWrite } : {}),
          observationSignal: signal,
          ...(orchestrationMutation
            ? {
                acceptQueued: true,
                observationTimeoutMs: params.waitSubmitMs ?? 0,
                requestId: orchestrationMutation.requestId,
                onInputAccepted: (send) => {
                  acceptedPromptCheckpoint = { send }
                  recordMutationReceipt?.(acceptedPromptCheckpoint)
                }
              }
            : {})
        })
      : await runtime.parts.input.sendTerminal(
          params.terminal,
          {
            text,
            enter: params.enter === true,
            interrupt: params.interrupt === true
          },
          {
            beforeWrite,
            inputSource,
            signal,
            // Why: a wire write carries no provenance beyond a client's own query reply.
            inputKind: params.inputKind === 'query-reply' ? 'query-reply' : 'driving',
            ...(params.requireWriteSettlement || params.inputSequence
              ? { requireWriteSettlement: true as const }
              : {}),
            ...(params.enter === true ? { waitForLaunchComposer: true as const } : {}),
            ...(params.submitsPrompt || params.requireAgentStatus === 'sendable'
              ? { submitsPrompt: true as const }
              : {}),
            ...(params.clientWriteId ? { finishOnceTyping: true as const } : {}),
            ...(reserveWrite ? { reserveWrite } : {}),
            ...(afterWrite ? { afterWrite } : {})
          }
        )
    return { kind: 'sent', result }
  } catch (error) {
    mobileFloorClaim.current?.rollback()
    if (acceptedPromptCheckpoint) {
      return { kind: 'response', response: acceptedPromptCheckpoint }
    }
    const refusedReason = getTerminalSendGuardRefusedReason(error)
    if (refusedReason) {
      return { kind: 'response', response: refusedTerminalSend(params.terminal, refusedReason) }
    }
    if (
      error instanceof TerminalInputPausedError ||
      isTerminalSendGuardNotWritable(error) ||
      isComposerOccupiedRefusal(error)
    ) {
      return { kind: 'response', response: refusedTerminalSend(params.terminal) }
    }
    throw error
  }
}
