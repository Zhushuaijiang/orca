import { errorMessage } from '../../../../shared/errors/error-message'
import { formatTerminalStartFailure } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import { readableWslDistroHoldText } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { paneIdentity } from '../../terminal/identity/runtime-terminal-pane-identity'
import { shouldSeedWorktreePrimaryTerminal } from '../../../../shared/worktree/creation/worktree-first-surface'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type {
  WorktreeStartupDraftPaste,
  WorktreeStartupFollowup
} from '../startup/runtime-worktree-agent-startup'
import type { RuntimeLocalWorktreeTerminalPorts } from '../startup/runtime-local-worktree-terminal-startup'

export async function startRuntimeFolderWorktreeTerminals(args: {
  request: RuntimeManagedWorktreeCreateArgs
  worktree: Worktree
  startup?: WorktreeStartupLaunch
  startupFollowup?: WorktreeStartupFollowup
  startupLaunchRuntime?: AgentLaunchRuntime | Error
  createdWithAgent?: TuiAgent
  promisedAgentChat?: boolean
  draftPaste?: WorktreeStartupDraftPaste
  terminals: RuntimeLocalWorktreeTerminalPorts
  shouldActivate: boolean
  initialWarning?: string
}): Promise<{
  startupTerminal?: CreateWorktreeResult['startupTerminal']
  warning?: string
}> {
  const { request, worktree, terminals, shouldActivate } = args
  let warning = args.initialWarning
  let didSpawnStartup = false
  let startupTerminal: CreateWorktreeResult['startupTerminal']
  // Main owns failed agent startup too, so its pane can show the reason without a terminal service.
  if (args.startup) {
    try {
      const launchRuntime = args.startupLaunchRuntime
      const terminal = await terminals.createTerminal(`id:${worktree.id}`, {
        command: args.startup.command,
        ...(request.startupCwd ? { cwd: request.startupCwd } : {}),
        ...paneIdentity(request.startupPaneKey),
        ...(request.startupTitle ? { title: request.startupTitle } : {}),
        env: args.startup.env,
        ...(args.startup.launchConfig ? { launchConfig: args.startup.launchConfig } : {}),
        appliedSessionOptions: args.startup.sessionOptions,
        ...(args.createdWithAgent ? { launchAgent: args.createdWithAgent } : {}),
        ...(launchRuntime instanceof Error
          ? { startFailure: launchRuntime }
          : launchRuntime
            ? { launchRuntime }
            : {}),
        ...(args.startup.viewMode ? { viewMode: args.startup.viewMode } : {}),
        startupCommandDelivery: args.startup.startupCommandDelivery,
        telemetry: args.startup.telemetry,
        // Keep failed main-owned starts visible in their panes.
        keepPaneOnStartFailure: true as const,
        ...(shouldActivate ? {} : { surfaceOwner: false })
      })
      request.onStartupTerminalCreated?.(terminal)
      if (args.draftPaste) {
        terminals.pasteDraft(terminal.handle, args.draftPaste)
      }
      if (args.startupFollowup) {
        terminals.sendFollowup(terminal.handle, args.startupFollowup, terminal)
      }
      didSpawnStartup = true
      startupTerminal = {
        spawned: true,
        handle: terminal.handle,
        ...(terminal.tabId ? { tabId: terminal.tabId } : {}),
        ...(terminal.paneKey ? { paneKey: terminal.paneKey } : {}),
        ...(terminal.ptyId ? { ptyId: terminal.ptyId } : {}),
        surface: 'background'
      }
    } catch (error) {
      const message = readableWslDistroHoldText(
        formatTerminalStartFailure(error) ?? errorMessage(error)
      )
      warning = `Failed to create the startup terminal for ${worktree.path}: ${message}`
      console.warn(`[worktree-create] ${warning}`)
    }
  }
  if (
    (!shouldActivate ||
      (!args.startup && request.terminalImageViewerSupported !== undefined) ||
      terminals.provisionInBackground?.() === true) &&
    terminals.canSpawn &&
    shouldSeedWorktreePrimaryTerminal({
      // Failed agents retain their panes; do not seed a shell beside them.
      hasPrimarySurface: didSpawnStartup || Boolean(args.startup),
      // Background attribution-only creates have historically omitted the shell.
      callerProvidesSurface: args.promisedAgentChat === true || args.createdWithAgent !== undefined
    })
  ) {
    try {
      await terminals.createTerminal(`id:${worktree.id}`, { surfaceOwner: false })
    } catch (error) {
      const message = readableWslDistroHoldText(
        formatTerminalStartFailure(error) ?? errorMessage(error)
      )
      const initialWarning = `Failed to create the initial terminal for ${worktree.path}: ${message}`
      warning = warning
        ? `${warning} Also failed to create the initial terminal for ${worktree.path}: ${message}`
        : initialWarning
      console.warn(`[worktree-create] ${warning}`)
    }
  }
  return { startupTerminal, warning }
}
