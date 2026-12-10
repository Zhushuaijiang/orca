import type { RuntimeTerminalCreate } from '../../shared/terminal/runtime/runtime-terminal-create-contract'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import type {
  AgentLaunchModeReceipt,
  AgentLaunchResult
} from '../../shared/agent-launch/contracts/agent-launch-intent'
import { ignoredStructuredLaunchInputsWarning } from './agent-launch-warnings'
import { argvLaunchPrompt, launchPromptCreateInputs } from './agent-launch-prompt-delivery'
import {
  terminalLaunchInputs,
  type AgentLaunchStructuredSurface
} from './agent-launch-surface-factories'
import type { AgentLaunchSurfaceExecution } from './agent-launch-execution'

/** Keep the structured create receipt for prompt settlement. */
export type CreatedSurface = {
  outcome: AgentLaunchResult['outcome']
  warning?: string
  terminalCreation?: RuntimeTerminalCreate
  structured?: AgentLaunchStructuredSurface
  promptRodeLaunchCommand?: boolean
}

export async function createSurface(
  execution: AgentLaunchSurfaceExecution,
  workspace: { worktreeId: string; connectionId?: string | null },
  settled: AgentLaunchModeReceipt
): Promise<CreatedSurface> {
  const { intent, surfaces } = execution
  if (settled.mode === 'structured') {
    const reservedTabId = intent.paneKey ? parsePaneKey(intent.paneKey)?.tabId : undefined
    const session = await surfaces.createStructuredSession({
      worktreeId: workspace.worktreeId,
      agent: intent.agent,
      ...(intent.sessionOptions ? { options: intent.sessionOptions } : {}),
      ...(intent.chatOptions ? { chatOptions: intent.chatOptions } : {}),
      ...(intent.sessionId ? { sessionId: intent.sessionId } : {}),
      ...(reservedTabId ? { tabId: reservedTabId } : {}),
      ...launchPromptCreateInputs(intent, execution.signal),
      ...(intent.prompt ? {} : { withoutPrompt: true as const })
    })
    return {
      outcome: {
        kind: 'structured',
        sessionId: session.sessionId,
        handle: session.handle,
        ...(session.tabId ? { tabId: session.tabId } : {})
      },
      structured: session,
      ...ignoredStructuredLaunchInputsWarning(intent)
    }
  }
  return createTerminalSurface(execution, workspace)
}

export async function createTerminalSurface(
  execution: AgentLaunchSurfaceExecution,
  workspace: { worktreeId: string; connectionId?: string | null }
): Promise<CreatedSurface> {
  const { intent, surfaces } = execution
  const startupPrompt = argvLaunchPrompt(intent)
  const terminal = await surfaces.createTerminalAgent({
    worktreeId: workspace.worktreeId,
    agent: intent.agent,
    ...(startupPrompt ? { startupPrompt } : {}),
    ...terminalLaunchInputs(intent),
    viewMode: 'terminal',
    ...(execution.signal ? { signal: execution.signal } : {})
  })
  return {
    outcome: {
      kind: 'terminal',
      handle: terminal.handle,
      ...(terminal.paneKey ? { paneKey: terminal.paneKey } : {})
    },
    terminalCreation: terminal.terminalCreation,
    ...(terminal.warning ? { warning: terminal.warning } : {}),
    ...(startupPrompt && terminal.promptRodeLaunchCommand ? { promptRodeLaunchCommand: true } : {})
  }
}
