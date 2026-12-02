import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import {
  agentPromptTakesLeadLine,
  buildAgentPromptPasteBytes
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import type {
  RuntimeTerminalPromptDelivery,
  RuntimeTerminalSend
} from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import { wrapTerminalBracketedPasteText } from '../../../../shared/terminal/input/terminal-bracketed-paste-text'
import type { WriteSettlement } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'

export function buildTerminalSendWriteResult(
  handle: string,
  payload: string,
  writeSettlement: WriteSettlement | undefined
): RuntimeTerminalSend {
  const accepted = !writeSettlement || writeSettlement.outcome === 'accepted'
  return {
    handle,
    accepted,
    ...(writeSettlement ? { writeSettlement } : {}),
    bytesWritten: accepted ? Buffer.byteLength(payload, 'utf8') : 0
  }
}

export function buildAgentPromptPayloadBytes(
  gatedPrompt: string,
  options: RuntimeAgentPromptWriteOptions,
  agent: TerminalAgent | null | undefined
): string {
  // Why: a launch prompt replaced the desktop's draft paste, so it sends that paste's bytes.
  if (options.inputKind === 'launch') {
    return wrapTerminalBracketedPasteText(gatedPrompt)
  }
  return buildAgentPromptPasteBytes(
    gatedPrompt,
    agentPromptTakesLeadLine(agent) ? options.leadLine : undefined
  )
}

export function buildSubmittedAgentPromptResult(
  handle: string,
  payload: string,
  delivery: { submits: number; prompt?: RuntimeTerminalPromptDelivery }
): RuntimeTerminalSend {
  return {
    handle,
    accepted: true,
    bytesWritten: Buffer.byteLength(payload, 'utf8') + delivery.submits,
    ...(delivery.prompt ? { prompt: delivery.prompt } : {})
  }
}

export function agentPromptWriteOptsIn(options: RuntimeAgentPromptWriteOptions): boolean {
  return options.onPermission === 'wait' || options.expectedBinding !== undefined
}
