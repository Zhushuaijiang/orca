import { POWERSHELL_STARTUP_COMMAND_ENV } from '../../providers/windows-powershell-startup-command'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { ptySpawn } = vi.hoisted(() => ({ ptySpawn: vi.fn() }))

vi.mock('node-pty', () => ({ spawn: ptySpawn }))
vi.mock('../../windows/windows-pty-job', () => ({ assignHostProcessToKillOnCloseJob: vi.fn() }))
vi.mock('@orca/process-host/wsl-distro-allowlist', () => ({ assertWslDistroAllowed: vi.fn() }))
vi.mock('../process-scopes/terminal-scopes-runtime', () => ({
  wrapPtySpawnInTerminalScope: (file: string, args: string[], env: Record<string, string>) => ({
    file,
    args,
    env
  })
}))
vi.mock('../../providers/shell-launch/macos/tcc-login-shell', () => ({
  hostReportsChildExitStatus: () => true,
  wrapShellSpawnForMacosTccAttribution: (file: string, args: string[]) => ({ file, args })
}))
vi.mock('./conpty-startup-input-reader', () => ({
  spawnConptyWithInputReader: (spawn: () => Promise<unknown>) => spawn()
}))
vi.mock('./daemon-pty-physical-owner', () => ({
  createDaemonPtyPhysicalOwner: () => ({
    completion: Promise.resolve(),
    exitCode: () => null,
    recover: async () => {},
    observeExit: () => {}
  })
}))

const originalPlatform = process.platform
const originalUseRustPtyHost = process.env.ORCA_USE_RUST_PTY_HOST

describe('spawnNativeDaemonPty on Windows', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    process.env.ORCA_USE_RUST_PTY_HOST = '0'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    if (originalUseRustPtyHost === undefined) {
      delete process.env.ORCA_USE_RUST_PTY_HOST
    } else {
      process.env.ORCA_USE_RUST_PTY_HOST = originalUseRustPtyHost
    }
    vi.restoreAllMocks()
    ptySpawn.mockReset()
  })

  it('retries on the system ConPTY when the bundled one cannot launch (#47506)', async () => {
    const proc = { pid: 1 }
    ptySpawn.mockImplementation(
      (_file: string, _args: string[], opts: { useConptyDll: boolean }) => {
        if (opts.useConptyDll) {
          throw new Error(
            'Cannot launch conpty: ConptyCreatePseudoConsole failed with HRESULT 0x80070005'
          )
        }
        return proc
      }
    )
    const { spawnNativeDaemonPty } = await import('./native-pty-spawn')
    const spawned = await spawnNativeDaemonPty({
      shellPath: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      shellArgs: [],
      spawnCwd: 'C:\\Users\\user',
      env: {},
      cols: 80,
      rows: 24,
      windowsFallbackAttempts: []
    })
    expect(spawned.process).toBe(proc)
    expect(ptySpawn.mock.calls.map((call) => call[2].useConptyDll)).toEqual([true, false])
  })

  it.each([0, 1, 2])(
    'passes the long command only to the owning shell (winner %s)',
    async (winner) => {
      const command = `claude '${'定时任务'.repeat(2000)}'`
      const env = { orca_powershell_startup_command: 'stale', PATH: 'C:\\bin' }
      const attempts = [
        {
          shellPath: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
          shellArgs: [],
          effectiveCwd: 'C:\\Users\\user',
          validationCwd: 'C:\\Users\\user',
          startupCommandDeliveredInShellArgs: true,
          startupCommandEnv: command
        },
        {
          shellPath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
          shellArgs: [],
          effectiveCwd: 'C:\\Users\\user',
          validationCwd: 'C:\\Users\\user',
          startupCommandDeliveredInShellArgs: true,
          startupCommandEnv: command
        },
        {
          shellPath: 'C:\\Windows\\System32\\cmd.exe',
          shellArgs: [],
          effectiveCwd: 'C:\\Users\\user',
          validationCwd: 'C:\\Users\\user',
          startupCommandDeliveredInShellArgs: false
        }
      ]
      ptySpawn.mockImplementation((file: string) => {
        if (file !== attempts[winner].shellPath) {
          throw new Error('EACCES')
        }
        return { pid: 9876 }
      })
      const { spawnNativeDaemonPty } = await import('./native-pty-spawn')
      await spawnNativeDaemonPty({
        shellPath: attempts[0].shellPath,
        shellArgs: [],
        spawnCwd: 'C:\\Users\\user',
        env,
        cols: 80,
        rows: 24,
        windowsFallbackAttempts: attempts
      })
      for (const [index, call] of ptySpawn.mock.calls.entries()) {
        expect(call[2].env).toEqual({
          PATH: 'C:\\bin',
          ...(index < 2 ? { [POWERSHELL_STARTUP_COMMAND_ENV]: command } : {})
        })
      }
      expect(env.orca_powershell_startup_command).toBe('stale')
    }
  )
})
