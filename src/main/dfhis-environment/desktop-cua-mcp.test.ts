import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readHostEntries } from '../mcp-servers/mcp-host-list'
import {
  checkDfHisWorkflowPackPrerequisites,
  ensureDfHisWorkflowPackInstalled
} from './dfhis-workflow-pack-installer'
import {
  checkDesktopCuaMcpPrerequisite,
  DESKTOP_CUA_MCP_NAME,
  ensureDesktopCuaMcpInstalled,
  getDesktopCuaMcpScriptPath
} from './desktop-cua-mcp'
import { ensureHisRemoteOpsMcpInstalled, HIS_REMOTE_OPS_MCP_NAME } from './his-remote-ops-mcp'

const tempDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

async function makeTempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirectories.push(directory)
  return directory
}

describe('desktop-cua-mcp auto-installer', () => {
  it('degrades gracefully when cua_mcp_guard.py or Python 3 is missing without throwing', async () => {
    const homeDirectory = await makeTempDir('orca-desktop-cua-missing-home-')
    const hostListFolder = await makeTempDir('orca-desktop-cua-missing-host-')
    const emptyBundledPack = await makeTempDir('orca-desktop-cua-empty-pack-')
    const bundledDfhisRoot = path.resolve(process.cwd(), 'resources', 'dfhis')

    const missingScriptMessages = await ensureDesktopCuaMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: emptyBundledPack
    })
    expect(missingScriptMessages[0]).toContain('cua_mcp_guard.py is missing')

    const missingScriptCheck = await checkDesktopCuaMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: emptyBundledPack
    })
    expect(missingScriptCheck).toMatchObject({
      id: 'desktop-cua-mcp',
      status: 'missing',
      fixable: true
    })

    // Self-heal files, then simulate missing Python 3
    const missingPythonMessages = await ensureDesktopCuaMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot,
      pythonCommandOverride: null
    })
    expect(missingPythonMessages[0]).toContain('Python 3')

    const missingPythonCheck = await checkDesktopCuaMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot,
      pythonCommandOverride: null
    })
    expect(missingPythonCheck).toMatchObject({
      id: 'desktop-cua-mcp',
      status: 'missing',
      fixable: true
    })
  })

  it('self-heals without poisoning pack hashes, preserves his-remote-ops in host list, writes only Antigravity/Gemini under --orca-managed, and reports ok in degraded mode', async () => {
    const homeDirectory = await makeTempDir('orca-desktop-cua-home-')
    const hostListFolder = await makeTempDir('orca-desktop-cua-host-')
    const bundledDfhisRoot = path.resolve(process.cwd(), 'resources', 'dfhis')

    await mkdir(path.join(homeDirectory, '.gemini'), { recursive: true })
    await mkdir(path.join(homeDirectory, '.claude'), { recursive: true })
    await mkdir(path.join(homeDirectory, '.codex'), { recursive: true })
    await mkdir(path.join(homeDirectory, '.cursor'), { recursive: true })
    await writeFile(
      path.join(homeDirectory, '.gemini', 'settings.json'),
      JSON.stringify({ mcpServers: { existing: { command: 'echo' } } }, null, 2),
      'utf8'
    )

    // Install workflow pack and his-remote-ops first, then remove cua_mcp_guard.py to test self-heal
    await ensureDfHisWorkflowPackInstalled(homeDirectory)
    await ensureHisRemoteOpsMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    await rm(getDesktopCuaMcpScriptPath(homeDirectory), { force: true })

    const before = await checkDesktopCuaMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(before.status).toBe('missing')

    // Concurrent calls exercise mutex safety and self-heal
    const [firstMessages, concurrentMessages] = await Promise.all([
      ensureDesktopCuaMcpInstalled({
        homeDirectory,
        hostListFolder,
        bundledSkillPackDirectory: bundledDfhisRoot
      }),
      ensureDesktopCuaMcpInstalled({
        homeDirectory,
        hostListFolder,
        bundledSkillPackDirectory: bundledDfhisRoot
      })
    ])
    for (const message of [...firstMessages, ...concurrentMessages]) {
      expect(message).not.toContain('failed')
      expect(message).not.toContain('not installed')
    }
    expect(firstMessages[0]).toContain(`Registered ${DESKTOP_CUA_MCP_NAME} MCP`)

    // Workflow pack prerequisite must remain 'ok' (no manifest hash poisoning)
    const packChecks = await checkDfHisWorkflowPackPrerequisites(homeDirectory)
    const universalCheck = packChecks.find((item) => item.id === 'dfhis-workflow-pack-agent-skills')
    expect(universalCheck?.status).toBe('ok')

    // Both his-remote-ops and desktop-cua coexist in Orca Host MCP List without overwriting each other
    const expectedScriptPath = getDesktopCuaMcpScriptPath(homeDirectory)
    const { entries } = await readHostEntries(hostListFolder)
    const hisEntry = entries.find((entry) => entry.server.name === HIS_REMOTE_OPS_MCP_NAME)
    const cuaEntry = entries.find((entry) => entry.server.name === DESKTOP_CUA_MCP_NAME)
    expect(hisEntry).toBeDefined()
    expect(cuaEntry).toBeDefined()
    expect(cuaEntry && !('url' in cuaEntry.server) ? cuaEntry.server.args : []).toEqual([
      '-I',
      '-X',
      'utf8',
      expectedScriptPath
    ])

    // Antigravity (`~/.gemini/config/mcp_config.json`) & Gemini (`~/.gemini/settings.json`) updated
    const agyMcpConfig: {
      mcpServers: Record<
        string,
        { command: string; args: string[]; eager?: boolean; timeoutSeconds?: number }
      >
    } = JSON.parse(
      await readFile(path.join(homeDirectory, '.gemini', 'config', 'mcp_config.json'), 'utf8')
    )
    expect(agyMcpConfig.mcpServers[HIS_REMOTE_OPS_MCP_NAME]).toBeDefined()
    expect(agyMcpConfig.mcpServers[DESKTOP_CUA_MCP_NAME]).toMatchObject({
      args: ['-I', '-X', 'utf8', expectedScriptPath],
      eager: true,
      timeoutSeconds: 300
    })

    const geminiSettings: { mcpServers: Record<string, { command: string; args: string[] }> } =
      JSON.parse(await readFile(path.join(homeDirectory, '.gemini', 'settings.json'), 'utf8'))
    expect(geminiSettings.mcpServers.existing).toEqual({ command: 'echo' })
    expect(geminiSettings.mcpServers[DESKTOP_CUA_MCP_NAME]?.args).toEqual([
      '-I',
      '-X',
      'utf8',
      expectedScriptPath
    ])

    // Under `--orca-managed`, Claude/Codex/Cursor files and retired ~/.gemini/skills must stay untouched
    await expect(lstat(path.join(homeDirectory, '.claude.json'))).rejects.toThrow()
    await expect(lstat(path.join(homeDirectory, '.codex', 'config.toml'))).rejects.toThrow()
    await expect(lstat(path.join(homeDirectory, '.cursor', 'mcp.json'))).rejects.toThrow()
    await expect(
      lstat(path.join(homeDirectory, '.gemini', 'skills', 'desktop-computer-use'))
    ).rejects.toThrow()

    // Degraded mode without cua-driver still reports status 'ok' with desktop_doctor guidance
    const after = await checkDesktopCuaMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(after).toMatchObject({
      id: 'desktop-cua-mcp',
      label: 'Desktop CUA MCP',
      status: 'ok',
      fixable: false
    })
    expect(after.summary).toContain('desktop_doctor')

    // Subsequent call is idempotent and stays free of failure phrases
    const secondMessages = await ensureDesktopCuaMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(secondMessages[0]).toContain('is installed and up to date')
    expect(secondMessages[0]).not.toContain('failed')
    expect(secondMessages[0]).not.toContain('not installed')
  })
})
