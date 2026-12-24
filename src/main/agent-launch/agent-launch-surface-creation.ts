import type { RuntimeTerminalCreate } from '../../shared/terminal/runtime/runtime-terminal-create-contract'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import type {
  AgentLaunchModeReceipt,
  AgentLaunchResult
} from '../../shared/agent-launch/contracts/agent-launch-intent'
import { ignoredStructuredLaunchInputsWarning } from './agent-launch-warnings'
import {
  launchPromptCreateInputs,
  terminalPromptCreateInputs
} from './agent-launch-prompt-delivery'
import {
  assertTerminalLaunchAdmissible,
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
      ...launchPromptCreateInputs(intent, execution.signal)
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
  { intent, surfaces, signal }: AgentLaunchSurfaceExecution,
  workspace: { worktreeId: string; connectionId?: string | null }
): Promise<CreatedSurface> {
  assertTerminalLaunchAdmissible(intent, 'terminal')
  const prompt = terminalPromptCreateInputs(intent)
  const terminal = await surfaces.createTerminalAgent({
    worktreeId: workspace.worktreeId,
    agent: intent.agent,
    ...prompt,
    ...terminalLaunchInputs(intent),
    viewMode: 'terminal',
    ...(signal ? { signal } : {})
  })
  const carried = Boolean(prompt.startupPrompt && terminal.promptRodeLaunchCommand)
  return {
    outcome: {
      kind: 'terminal',
      handle: terminal.handle,
      ...(terminal.paneKey ? { paneKey: terminal.paneKey } : {})
    },
    terminalCreation: terminal.terminalCreation,
    ...(terminal.warning ? { warning: terminal.warning } : {}),
    ...(carried ? { promptRodeLaunchCommand: true } : {})
  }
}
