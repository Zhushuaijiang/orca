import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { withAgentLaunchToken } from '../../../agent-launch/agent-launch-token'
import type { PaneSpawnOperation } from '../../../ipc/pty/pane/pane-spawn-operation'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import {
  getTerminalViewerColors,
  type PairedLauncherSpawnArgs
} from '../view/terminal-view-attribute-store'
import { mergeTerminalEnvDeletionKeys } from './runtime-agent-launch-resolution'
import { type PaneStartArgs, spawnInAdmittedPane } from './runtime-pane-admission'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { terminalCreateTeamAllocation } from './terminal-create-team-allocation'
import { terminalSpawnOptions } from './terminal-spawn-options'

type SpawnFn = NonNullable<RuntimePtyController['spawn']>
type SpawnResult = Awaited<ReturnType<SpawnFn>>
type InitialPaneSize = Pick<Parameters<SpawnFn>[0], 'cols' | 'rows'>

export async function spawnFreshTerminalPane(args: {
  store: RuntimeStore | null
  ptyController: Pick<RuntimePtyController, 'spawn'>
  workspace: TerminalWorkspaceLaunchScope
  list: string
  cwd: string
  tabId: string
  leafId: string
  preAllocatedHandle: string
  initialSize: InitialPaneSize
  launchOpts: TerminalCreateOptions
  launchToken: string | undefined
  launcherSpawnArgs: PairedLauncherSpawnArgs
  commit: () => void
  teamAllocation: ReturnType<typeof terminalCreateTeamAllocation>
  releaseStablePaneCreate: () => void
  checkFreshTerminalStart: () => Promise<void>
  buildTerminalWorkspaceEnv: (
    baseEnv: Record<string, string>,
    teamEnv: Record<string, string> | undefined
  ) => Promise<Record<string, string>>
  paneStartStatusArgs: () => PaneStartArgs
  operation: PaneSpawnOperation
}): Promise<{
  result: SpawnResult
  effectiveLaunchConfig: TerminalCreateOptions['launchConfig']
}> {
  const {
    store,
    ptyController,
    workspace,
    list,
    cwd,
    tabId,
    leafId,
    preAllocatedHandle,
    initialSize,
    launchOpts,
    launchToken,
    launcherSpawnArgs,
    commit,
    teamAllocation,
    releaseStablePaneCreate,
    operation
  } = args
  await args.checkFreshTerminalStart()
  const baseEnv = withAgentLaunchToken(launchOpts.env, launchToken)
  const agentTeams = await teamAllocation
    .prepare(
      {
        launchConfig: launchOpts.launchConfig,
        command: launchOpts.command,
        claudeAgentTeamsSourceCommand: launchOpts.claudeAgentTeamsSourceCommand,
        claudeAgentTeamsMode: store?.getSettings?.().claudeAgentTeamsMode,
        baseEnv: { ...process.env, ...baseEnv },
        adoptedBeforeLaunch: null
      },
      preAllocatedHandle
    )
    .catch((error: unknown) => {
      releaseStablePaneCreate()
      throw error
    })
  const { plan: agentTeamsPlan, sequencedStartupCommand, effectiveLaunchConfig } = agentTeams
  const env = await args.buildTerminalWorkspaceEnv(
    sequencedStartupCommand
      ? { ...baseEnv, [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: sequencedStartupCommand }
      : baseEnv,
    agentTeamsPlan?.env
  )
  if (launchOpts.signal?.aborted) {
    throw new Error('client_disconnected')
  }
  try {
    launchOpts.onPtySpawnDispatched?.({
      launchConfig: effectiveLaunchConfig,
      launchAgent: launchOpts.launchAgent
    })
    const result = await spawnInAdmittedPane(store, ptyController, {
      ...initialSize,
      cwd,
      command: sequencedStartupCommand
        ? launchOpts.command
        : (agentTeamsPlan?.command ?? launchOpts.command),
      launchAgent: launchOpts.launchAgent,
      ...(launchOpts.trustWorktreeId ? { trustWorktreeId: launchOpts.trustWorktreeId } : {}),
      launchConfig: effectiveLaunchConfig,
      ...(launchOpts.appliedSessionOptions
        ? { appliedSessionOptions: launchOpts.appliedSessionOptions }
        : {}),
      ...(launchToken ? { launchToken } : {}),
      commandDelivery: 'provider',
      startupCommandDelivery: launchOpts.startupCommandDelivery,
      env,
      envToDelete: mergeTerminalEnvDeletionKeys(
        launchOpts.envToDelete,
        agentTeamsPlan?.envToDelete
      ),
      resumeProviderSession: launchOpts.resumeProviderSession,
      ...(launchOpts.resumeOrigin ? { resumeOrigin: launchOpts.resumeOrigin } : {}),
      telemetry: launchOpts.telemetry,
      connectionId: workspace.connectionId,
      worktreeId: list,
      resolvedWorkspace: workspace,
      preAllocatedHandle,
      tabId,
      leafId,
      ...terminalSpawnOptions({
        launchOpts,
        workspace,
        preAllocatedHandle,
        tabId,
        leafId,
        terminalColorQueryReplies: getTerminalViewerColors(),
        launcherSpawnArgs,
        commit,
        operation
      }),
      ...args.paneStartStatusArgs()
    })
    return { result, effectiveLaunchConfig }
  } finally {
    releaseStablePaneCreate?.()
  }
}
