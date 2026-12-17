import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  collectPosixNodeCandidates,
  collectWindowsNodeCandidateTiers,
  isWindowsStoreStubPath,
  parseNodeProbeOutput,
  probeNodeCandidate,
  resolveNode18Executable,
  type NodeFileStat,
  type NodeRuntimeInfo
} from './node-runtime-discovery'

const tempDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirectories.push(dir)
  return dir
}

describe('node-runtime-discovery', () => {
  it('identifies WindowsApps store stub paths regardless of slash style or casing', () => {
    expect(
      isWindowsStoreStubPath('C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\node.exe')
    ).toBe(true)
    expect(
      isWindowsStoreStubPath('c:/users/dev/appdata/local/microsoft/windowsapps/node.exe')
    ).toBe(true)
    expect(isWindowsStoreStubPath('C:\\Program Files\\nodejs\\node.exe')).toBe(false)
    expect(isWindowsStoreStubPath('/opt/homebrew/bin/node')).toBe(false)
  })

  it('parses probe output and rejects Node versions below 18', () => {
    expect(parseNodeProbeOutput('v22.23.3|/usr/local/bin/node\n')).toEqual({
      path: '/usr/local/bin/node',
      version: [22, 23, 3]
    })
    expect(parseNodeProbeOutput('18.0.0|C:\\Program Files\\nodejs\\node.exe')).toEqual({
      path: 'C:\\Program Files\\nodejs\\node.exe',
      version: [18, 0, 0]
    })
    expect(parseNodeProbeOutput('16.20.2|/usr/bin/node')).toBeNull()
    expect(parseNodeProbeOutput('not-valid')).toBeNull()
  })

  it('skips WindowsApps stubs and 0-byte stubs before spawning and picks highest numerical semver per tier', async () => {
    const stubPath = 'C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\node.exe'
    const zeroBytePath = 'C:\\ZeroDir\\node.exe'
    const tier1Node16 = 'C:\\Node16\\node.exe'
    const tier2Node9 = 'C:\\Program Files\\nodejs\\node.exe'
    const tier2Node18 = 'C:\\Users\\dev\\.volta\\bin\\node.exe'
    const tier2Node20 = 'C:\\nodejs\\node.exe'

    const fileMap = new Map<string, NodeFileStat>([
      [stubPath.toLowerCase(), { isFile: true, size: 1024 }],
      [zeroBytePath.toLowerCase(), { isFile: true, size: 0 }],
      [tier1Node16.toLowerCase(), { isFile: true, size: 50_000_000 }],
      [tier2Node9.toLowerCase(), { isFile: true, size: 50_000_000 }],
      [tier2Node18.toLowerCase(), { isFile: true, size: 50_000_000 }],
      [tier2Node20.toLowerCase(), { isFile: true, size: 50_000_000 }]
    ])

    const statFile = async (p: string): Promise<NodeFileStat | null> =>
      fileMap.get(p.replaceAll('/', '\\').toLowerCase()) ?? null

    const env: NodeJS.ProcessEnv = {
      PATH: `C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps;C:\\ZeroDir;C:\\Node16`,
      ProgramFiles: 'C:\\Program Files',
      USERPROFILE: 'C:\\Users\\dev',
      LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
      APPDATA: 'C:\\Users\\dev\\AppData\\Roaming'
    }

    const tiers = await collectWindowsNodeCandidateTiers({
      env,
      homeDirectory: 'C:\\Users\\dev',
      statFile
    })
    expect(tiers[0]).toEqual([tier1Node16])
    expect(tiers[1]).toContain(tier2Node9)
    expect(tiers[1]).toContain(tier2Node18)
    expect(tiers[1]).toContain(tier2Node20)

    const probed: string[] = []
    const probeCandidate = vi.fn(async (candidate: string): Promise<NodeRuntimeInfo | null> => {
      probed.push(candidate)
      if (candidate === tier1Node16) {
        return { path: candidate, version: [16, 20, 0] }
      }
      if (candidate === tier2Node9) {
        return { path: candidate, version: [9, 11, 2] }
      }
      if (candidate === tier2Node18) {
        return { path: candidate, version: [18, 19, 1] }
      }
      if (candidate === tier2Node20) {
        return { path: candidate, version: [20, 12, 0] }
      }
      return null
    })

    const resolved = await resolveNode18Executable(undefined, {
      platform: 'win32',
      env,
      homeDirectory: 'C:\\Users\\dev',
      statFile,
      probeCandidate
    })

    expect(resolved).toEqual({ path: tier2Node20, version: [20, 12, 0] })
    expect(probed).not.toContain(stubPath)
    expect(probed).not.toContain(zeroBytePath)
  })

  it('rejects a probe returning a WindowsApps execPath or an explicit stub override', async () => {
    const fakeCand = 'C:\\Program Files\\nodejs\\node.exe'
    const statFile = async (p: string): Promise<NodeFileStat | null> =>
      p.toLowerCase() === fakeCand.toLowerCase() ? { isFile: true, size: 40_000_000 } : null

    const resolved = await resolveNode18Executable(undefined, {
      platform: 'win32',
      env: { ProgramFiles: 'C:\\Program Files', PATH: '' },
      homeDirectory: 'C:\\Users\\dev',
      statFile,
      probeCandidate: async () => ({
        path: 'C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\node.exe',
        version: [22, 0, 0]
      })
    })
    expect(resolved).toBeNull()

    const explicitStub = await resolveNode18Executable(
      'C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\node.exe',
      { platform: 'win32' }
    )
    expect(explicitStub).toBeNull()
  })

  it('compares POSIX multi-version candidates strictly by numerical semver (v22 > v20 > v9)', async () => {
    const home = await makeTempDir('orca-node-posix-')
    const nvmRoot = path.join(home, '.nvm', 'versions', 'node')
    for (const ver of ['v9.11.2', 'v16.20.2', 'v18.20.4', 'v20.11.0', 'v22.5.1']) {
      const binDir = path.join(nvmRoot, ver, 'bin')
      await mkdir(binDir, { recursive: true })
      await writeFile(path.join(binDir, 'node'), '#!/bin/sh\n', 'utf8')
    }

    const candidates = await collectPosixNodeCandidates({
      env: { PATH: '', HOME: home },
      homeDirectory: home
    })
    const nvmCandidates = candidates.filter((c) => c.startsWith(nvmRoot))
    expect(nvmCandidates).toHaveLength(5)

    const resolved = await resolveNode18Executable(undefined, {
      platform: 'darwin',
      env: { PATH: '', HOME: home },
      homeDirectory: home,
      probeCandidate: async (cand) => {
        const match = /v(\d+)\.(\d+)\.(\d+)/.exec(cand)
        if (!match) {
          return null
        }
        return { path: cand, version: [Number(match[1]), Number(match[2]), Number(match[3])] }
      }
    })
    expect(resolved?.version).toEqual([22, 5, 1])
    expect(resolved?.path).toBe(path.join(nvmRoot, 'v22.5.1', 'bin', 'node'))
  })

  it('probes the real host Node >= 18 binary, rejects Electron-flagged runtimes, and returns null cleanly when override is null', async () => {
    expect(await resolveNode18Executable(null)).toBeNull()
    const realInfo = await probeNodeCandidate(process.execPath)
    expect(realInfo).not.toBeNull()
    expect(realInfo!.version[0]).toBeGreaterThanOrEqual(18)

    if (process.platform !== 'win32') {
      const dir = await makeTempDir('orca-node-electron-probe-')
      const fakeElectron = path.join(dir, 'fake-electron-node')
      await writeFile(
        fakeElectron,
        `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} -e 'Object.defineProperty(process.versions, "electron", { value: "35.0.0" }); new Function(process.argv[1])()' "$2"\n`,
        'utf8'
      )
      await chmod(fakeElectron, 0o755)
      expect(await probeNodeCandidate(fakeElectron)).toBeNull()
    }
  })
})
