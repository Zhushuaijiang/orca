import { activateAndRevealFolderWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { seedNativeChatLaunchDraftForAgentTab } from '@/lib/agent-session/launch/prompt/agent-launch-prompt-delivery'
import { ensureAgentStartupInTerminal } from '@/lib/workspace/creation/new-workspace'
import type { AgentSessionLaunchPlan } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { WorktreeStartupPayload } from '@/lib/workspace/creation/worktree-startup-payload'
import type { AgentStartupPlan } from '../../../../../../shared/agent-launch/startup/tui-agent-startup'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { FolderWorkspaceCreateResult } from '../../../../../../shared/folder-workspaces/folder-workspace-create'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'

export type ActivateCreatedFolderWorkspaceParams = {
  workspaceId: string
  setup?: FolderWorkspaceCreateResult['setup']
  startupTerminal?: FolderWorkspaceCreateResult['startupTerminal']
  quickAgent: TuiAgent | null
  agentArgs?: string | null
  startup: WorktreeStartupPayload | undefined
  startupPlan: AgentStartupPlan | null
  plan: AgentSessionLaunchPlan | null
  launchDraftPrompt: string | null
  runtimeEnvironmentId: string | null
  launchFailed: boolean
  structuredLaunch: boolean
  hostStartsTerminal: boolean
}

export function activateCreatedFolderWorkspace({
  workspaceId,
  setup,
  startupTerminal,
  quickAgent,
  agentArgs,
  startup,
  startupPlan,
  plan,
  launchDraftPrompt,
  runtimeEnvironmentId,
  launchFailed,
  structuredLaunch,
  hostStartsTerminal
}: ActivateCreatedFolderWorkspaceParams): void {
  try {
    const activationHolder: {
      value: ReturnType<typeof activateAndRevealFolderWorkspace>
    } = { value: false }
    const revealWorkspace = (): boolean => {
      activationHolder.value = activateAndRevealFolderWorkspace(workspaceId, {
        agent: launchFailed ? null : quickAgent,
        ...(!launchFailed && !structuredLaunch && !hostStartsTerminal && startup
          ? { startup }
          : {}),
        ...(setup ? { setup } : {}),
        backendStartupTerminalSpawned: startupTerminal?.spawned === true,
        ...(!launchFailed && structuredLaunch ? { providesInitialSurface: true } : {}),
        runtimeEnvironmentId
      })
      return activationHolder.value !== false
    }
    if (!launchFailed && plan?.route === 'structured-native-chat') {
      beginStructuredAgentSessionProvisionalLaunch({
        plan,
        hooks: {},
        declinedTerminal: { agentArgs },
        target: { worktreeId: folderWorkspaceKey(workspaceId) },
        beforeOpen: revealWorkspace
      })
    } else {
      revealWorkspace()
    }
    const activation = activationHolder.value
    const draftTabId = hostStartsTerminal
      ? startupTerminal?.tabId
      : activation !== false
        ? activation.primaryTabId
        : undefined
    if (!launchFailed && !structuredLaunch && quickAgent && launchDraftPrompt && draftTabId) {
      // TUI prefill needs a separate chat-composer copy to remain visible after switching views.
      seedNativeChatLaunchDraftForAgentTab({
        tabId: draftTabId,
        agent: quickAgent,
        text: launchDraftPrompt
      })
    }
    if (
      !launchFailed &&
      !runtimeEnvironmentId &&
      !structuredLaunch &&
      startupPlan &&
      (startupPlan.followupPrompt || startupPlan.draftPrompt) &&
      activation !== false
    ) {
      void ensureAgentStartupInTerminal({
        worktreeId: folderWorkspaceKey(workspaceId),
        primaryTabId: activation.primaryTabId,
        startup: startupPlan
      })
    }
  } catch (error) {
    // Creation succeeded; a transient activation failure must not keep its completed modal open.
    console.error('Failed to activate folder workspace after create:', error)
  }
}
