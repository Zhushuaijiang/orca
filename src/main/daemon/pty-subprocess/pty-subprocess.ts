import { wslPtyStartupShouldRetry } from './wsl-pty-startup'
import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import type { PtyCreationDisposition } from '../../../shared/terminal/pty/lifecycle/pty-creation-disposition'
import { TerminalCreationWork } from '../terminal-host/terminal-creation-work'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import { normalizePtySize } from '../protocol/daemon-pty-size'
import { TerminalAttachCanceledError } from '../protocol/daemon-errors'
import { createDaemonPtyEnvironment } from './spawn-environment'
import { isInheritedVsCodeGitAskpassDead } from '../../pty/shell-startup/vscode-git-askpass-env'
import { createPtyShellLaunchPlan } from './shell-launch-plan'
import { spawnNativeDaemonPty, type SpawnedDaemonPty } from './native-pty-spawn'
import {
  formatPtySpawnError,
  preflightPtySpawn,
  preflightPtySpawnHealth,
  runPtySpawnHealthProbe
} from './spawn-preflight'
import { createDaemonPtySubprocessHandle } from './subprocess-handle'
import { windowsAttemptStartupCommand } from '../../providers/shell-launch/windows/shell-fallback-chain'
import { noteTerminalRuntimeReleaseUser } from '../../node-runtime/managed-runtime-release-users'
import type { StartupCommandDelivery } from '../../../shared/agent-launch/startup/codex-startup-delivery'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'

const PTY_SPAWN_HEALTH_RETRY_ATTEMPTS = 2
const WSL_SERVICE_FAILURE_ATTEMPTS = 3
const WSL_SERVICE_FAILURE_OBSERVE_MS = 1500
const WSL_SERVICE_FAILURE_RETRY_DELAY_MS = 1000

export type PtySubprocessOptions = {
  sessionId: string
  cols: number
  rows: number
  cell?: PtyCellSize
  cwd?: string
  env?: Record<string, string>
  envToDelete?: string[]
  command?: string
  startupCommandDelivery?: StartupCommandDelivery
  launchAgent?: TuiAgent
  shellOverride?: string
  /** Unix interactive profile args are ignored for command and agent launches. */
  terminalShellArgs?: string[]
  terminalWindowsWslDistro?: string | null
  terminalWindowsPowerShellImplementation?: 'auto' | 'powershell.exe' | 'pwsh.exe'
  onCreationDisposition?: (disposition: PtyCreationDisposition) => void
  assertCreateAllowed?: () => void
  isCanceled?: () => boolean
  /** Aborts in-progress cwd validation; `isCanceled` is only polled between steps. */
  cancelSignal?: AbortSignal
  onMacosTccSpawnStrategy?: (strategy: 'wrapped' | 'direct') => void
}

export async function checkPtySpawnHealth(): Promise<void> {
  if (!(await preflightPtySpawnHealth())) {
    return
  }
  let lastError: unknown
  for (let attempt = 1; attempt <= PTY_SPAWN_HEALTH_RETRY_ATTEMPTS; attempt++) {
    try {
      await runPtySpawnHealthProbe()
      return
    } catch (error) {
      lastError = error
      if (attempt < PTY_SPAWN_HEALTH_RETRY_ATTEMPTS) {
        console.warn(
          `[daemon] PTY spawn health probe attempt ${attempt} failed; retrying`,
          error instanceof Error ? error.message : error
        )
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/** Plan first so validation uses the host or WSL cwd that spawn will actually use. */
export async function createPtySubprocess(opts: PtySubprocessOptions): Promise<SubprocessHandle> {
  const work = new TerminalCreationWork()
  try {
    const size = normalizePtySize(opts.cols, opts.rows)
    const env = createDaemonPtyEnvironment(opts, await isInheritedVsCodeGitAskpassDead())
    const launch = createPtyShellLaunchPlan(opts, env)

    await preflightPtySpawn({
      validationCwd: launch.validationCwd,
      cwdWasExplicit: opts.cwd !== undefined,
      sessionId: opts.sessionId,
      ...(opts.cancelSignal ? { signal: opts.cancelSignal } : {})
    })
    if (opts.isCanceled?.()) {
      throw new TerminalAttachCanceledError(opts.sessionId)
    }

    // Why (fork): the WSL startup retry re-spawns, so the spawn+format block is a closure.
    const spawnPty = async (): Promise<SpawnedDaemonPty> => {
      try {
        return await spawnNativeDaemonPty({
          creationWork: work,
          assertCreateAllowed: opts.assertCreateAllowed,
          shellPath: launch.shellPath,
          shellArgs: launch.shellArgs,
          spawnCwd: launch.spawnCwd,
          env,
          cols: size.cols,
          rows: size.rows,
          cell: opts.cell,
          windowsFallbackAttempts: launch.windowsFallbackAttempts,
          // User-configured shell args can carry a command (`pwsh -Command ...`); never respawn those.
          primaryArgsRespawnSafe:
            !launch.startupCommandDeliveredInShellArgs && !opts.terminalShellArgs?.length,
          onMacosTccSpawnStrategy: opts.onMacosTccSpawnStrategy,
          ...(opts.cancelSignal ? { signal: opts.cancelSignal } : {})
        })
      } catch (error) {
        // A cancel that lands while ConPTY's startup is awaited is a cancel, not a spawn failure.
        if (opts.cancelSignal?.aborted) {
          throw new TerminalAttachCanceledError(opts.sessionId)
        }
        if (process.platform === 'win32') {
          throw formatPtySpawnError(error, launch.shellPath, launch.spawnCwd)
        }
        throw error
      }
    }

    const createHandle = (spawned: SpawnedDaemonPty): SubprocessHandle =>
      createDaemonPtySubprocessHandle({
        process: spawned.process,
        physicalOwner: spawned.physicalOwner,
        shellPath: spawned.shellPath,
        spawnCwd: spawned.spawnCwd,
        env,
        startupCommandDeliveredInShellArgs:
          spawned.startupCommandDeliveredInShellArgs ?? launch.startupCommandDeliveredInShellArgs,
        reportsChildExitStatus: spawned.reportsChildExitStatus,
        requestedCwd: opts.cwd,
        sessionId: opts.sessionId,
        isAgent: Boolean(opts.launchAgent || launch.startupAgentRecognition),
        startupAgentRecognition: launch.startupAgentRecognition,
        // Claimed here, synchronously with the handle's own subscription, so no event falls between.
        ...(spawned.claimStartupEvents ? { startupEvents: spawned.claimStartupEvents() } : {})
      })

    const finalizeHandle = (
      activeSpawned: SpawnedDaemonPty,
      activeHandle: SubprocessHandle
    ): SubprocessHandle => {
      // Recorded here too: the shell outlives an app that quits before writing its own record.
      noteTerminalRuntimeReleaseUser(
        env,
        [activeSpawned.shellPath, ...launch.shellArgs],
        activeSpawned.process.pid
      )
      const startupCommand = windowsAttemptStartupCommand(
        launch.windowsFallbackAttempts,
        activeSpawned.shellPath
      )
      return startupCommand === undefined ? activeHandle : { ...activeHandle, startupCommand }
    }

    let spawned = await spawnPty()
    let handle = createHandle(spawned)
    if (!isWslShellPath(spawned.shellPath)) {
      return finalizeHandle(spawned, handle)
    }

    // Why: wsl.exe dies in a few hundred ms with E_UNEXPECTED under spawn load, and
    // Chinese Windows prints 灾难性故障 instead of "Catastrophic failure".
    const observeMs = process.env.VITEST ? 0 : WSL_SERVICE_FAILURE_OBSERVE_MS
    const retryDelayMs = process.env.VITEST ? 0 : WSL_SERVICE_FAILURE_RETRY_DELAY_MS
    for (let attempt = 1; attempt < WSL_SERVICE_FAILURE_ATTEMPTS; attempt++) {
      if (!(await wslPtyStartupShouldRetry(spawned.process, observeMs))) {
        return finalizeHandle(spawned, handle)
      }
      if (opts.isCanceled?.()) {
        throw new TerminalAttachCanceledError(opts.sessionId)
      }
      try {
        spawned.process.kill()
      } catch {
        // The failed wsl.exe has already exited.
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
      if (opts.isCanceled?.()) {
        throw new TerminalAttachCanceledError(opts.sessionId)
      }
      spawned = await spawnPty()
      handle = createHandle(spawned)
    }
    return finalizeHandle(spawned, handle)
  } finally {
    await work.finish()
    opts.onCreationDisposition?.(await work.completion)
  }
}

function isWslShellPath(shellPath: string): boolean {
  const name = shellPath.replace(/\\/g, '/').split('/').pop()?.toLowerCase()
  return name === 'wsl.exe' || name === 'wsl'
}
