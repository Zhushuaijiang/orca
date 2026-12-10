import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readHostEntries } from '../mcp-servers/mcp-host-list'
import {
  checkDfHisWorkflowPackPrerequisites,
  ensureDfHisWorkflowPackInstalled
} from './dfhis-workflow-pack-installer'
import {
  checkHisRemoteOpsMcpPrerequisite,
  ensureHisRemoteOpsMcpInstalled,
  getHisRemoteOpsMcpScriptPath,
  HIS_REMOTE_OPS_MCP_NAME
} from './his-remote-ops-mcp'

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

describe('his-remote-ops-mcp auto-installer', () => {
  it('self-heals from bundled resources without poisoning pack hashes, registers Orca host & Antigravity MCP, and retires stale ~/.gemini/skills real directory', async () => {
    const homeDirectory = await makeTempDir('orca-his-remote-ops-home-')
    const hostListFolder = await makeTempDir('orca-his-remote-ops-host-')
    const bundledDfhisRoot = path.resolve(process.cwd(), 'resources', 'dfhis')

    await mkdir(path.join(homeDirectory, '.gemini'), { recursive: true })
    await mkdir(path.join(homeDirectory, '.claude'), { recursive: true })
    await mkdir(path.join(homeDirectory, '.codex'), { recursive: true })
    await writeFile(
      path.join(homeDirectory, '.gemini', 'settings.json'),
      JSON.stringify({ mcpServers: { existing: { command: 'echo' } } }, null, 2),
      'utf8'
    )

    // Install workflow pack first, then simulate an older cached skill lacking `scripts/mcp_server.py`
    await ensureDfHisWorkflowPackInstalled(homeDirectory)
    await rm(getHisRemoteOpsMcpScriptPath(homeDirectory), { force: true })

    const legacyGeminiSkillDir = path.join(
      homeDirectory,
      '.gemini',
      'skills',
      'todesk-remote-terminal'
    )
    await mkdir(legacyGeminiSkillDir, { recursive: true })
    await writeFile(path.join(legacyGeminiSkillDir, 'SKILL.md'), 'stale skill v0', 'utf8')

    const before = await checkHisRemoteOpsMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(before.status).toBe('missing')

    // Run concurrent installs to verify mutex safety + self-heal
    const [firstMessages] = await Promise.all([
      ensureHisRemoteOpsMcpInstalled({
        homeDirectory,
        hostListFolder,
        bundledSkillPackDirectory: bundledDfhisRoot
      }),
      ensureHisRemoteOpsMcpInstalled({
        homeDirectory,
        hostListFolder,
        bundledSkillPackDirectory: bundledDfhisRoot
      })
    ])
    expect(firstMessages[0]).toContain(`Registered ${HIS_REMOTE_OPS_MCP_NAME} MCP`)

    // Workflow pack prerequisite must remain 'ok' (no hash poisoning!)
    const packChecks = await checkDfHisWorkflowPackPrerequisites(homeDirectory)
    const universalCheck = packChecks.find((item) => item.id === 'dfhis-workflow-pack-agent-skills')
    expect(universalCheck?.status).toBe('ok')

    const expectedScriptPath = getHisRemoteOpsMcpScriptPath(homeDirectory)
    const { entries } = await readHostEntries(hostListFolder)
    const hostEntry = entries.find((entry) => entry.server.name === HIS_REMOTE_OPS_MCP_NAME)
    expect(hostEntry).toBeDefined()
    expect(hostEntry && !('url' in hostEntry.server) ? hostEntry.server.args : []).toEqual([
      '-I',
      '-X',
      'utf8',
      expectedScriptPath
    ])

    // Antigravity (`~/.gemini/config/mcp_config.json`) AND Gemini (`~/.gemini/settings.json`) updated
    const agyMcpConfig: { mcpServers: Record<string, { command: string; args: string[] }> } =
      JSON.parse(
        await readFile(path.join(homeDirectory, '.gemini', 'config', 'mcp_config.json'), 'utf8')
      )
    expect(agyMcpConfig.mcpServers[HIS_REMOTE_OPS_MCP_NAME]?.args).toEqual([
      '-I',
      '-X',
      'utf8',
      expectedScriptPath
    ])

    const geminiSettings: { mcpServers: Record<string, { command: string; args: string[] }> } =
      JSON.parse(await readFile(path.join(homeDirectory, '.gemini', 'settings.json'), 'utf8'))
    expect(geminiSettings.mcpServers.existing).toEqual({ command: 'echo' })
    expect(geminiSettings.mcpServers[HIS_REMOTE_OPS_MCP_NAME]?.args).toEqual([
      '-I',
      '-X',
      'utf8',
      expectedScriptPath
    ])

    // Under `--orca-managed`, `.claude.json` is left clean so Orca's Host MCP List is not shadowed
    await expect(readFile(path.join(homeDirectory, '.claude.json'), 'utf8')).rejects.toThrow()

    // Retired real directory under `~/.gemini/skills/todesk-remote-terminal` is removed while canonical survives
    await expect(lstat(legacyGeminiSkillDir)).rejects.toThrow()
    await expect(
      readFile(
        path.join(homeDirectory, '.agents', 'skills', 'todesk-remote-terminal', 'SKILL.md'),
        'utf8'
      )
    ).resolves.toContain('his-remote-ops')

    const after = await checkHisRemoteOpsMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(after).toMatchObject({
      id: 'his-remote-ops-mcp',
      status: 'ok'
    })

    // Subsequent call is idempotent
    const secondMessages = await ensureHisRemoteOpsMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(secondMessages[0]).toContain('is installed and up to date')
  })

  it('unlinks a legacy ~/.gemini/skills symlink without touching the canonical ~/.agents/skills target', async () => {
    const homeDirectory = await makeTempDir('orca-his-remote-ops-link-home-')
    const hostListFolder = await makeTempDir('orca-his-remote-ops-link-host-')
    const bundledDfhisRoot = path.resolve(process.cwd(), 'resources', 'dfhis')

    await ensureDfHisWorkflowPackInstalled(homeDirectory)
    const canonicalSkillDir = path.join(
      homeDirectory,
      '.agents',
      'skills',
      'todesk-remote-terminal'
    )
    const legacySkillsRoot = path.join(homeDirectory, '.gemini', 'skills')
    const legacySkillLink = path.join(legacySkillsRoot, 'todesk-remote-terminal')
    await mkdir(legacySkillsRoot, { recursive: true })
    await symlink(
      canonicalSkillDir,
      legacySkillLink,
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    const messages = await ensureHisRemoteOpsMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(messages[0]).toContain(`Registered ${HIS_REMOTE_OPS_MCP_NAME} MCP`)

    // Symlink itself is removed, while canonical SKILL.md and mcp_server.py remain intact
    await expect(lstat(legacySkillLink)).rejects.toThrow()
    await expect(readFile(path.join(canonicalSkillDir, 'SKILL.md'), 'utf8')).resolves.toContain(
      'his-remote-ops'
    )
    await expect(readFile(getHisRemoteOpsMcpScriptPath(homeDirectory), 'utf8')).resolves.toContain(
      'his-remote-ops'
    )
  })

  it('does not delete canonical skill files when ~/.gemini/skills itself is symlinked to ~/.agents/skills', async () => {
    const homeDirectory = await makeTempDir('orca-his-remote-ops-rootlink-home-')
    const hostListFolder = await makeTempDir('orca-his-remote-ops-rootlink-host-')
    const bundledDfhisRoot = path.resolve(process.cwd(), 'resources', 'dfhis')

    await ensureDfHisWorkflowPackInstalled(homeDirectory)
    const canonicalSkillsRoot = path.join(homeDirectory, '.agents', 'skills')
    const legacySkillsRoot = path.join(homeDirectory, '.gemini', 'skills')
    await mkdir(path.join(homeDirectory, '.gemini'), { recursive: true })
    await symlink(
      canonicalSkillsRoot,
      legacySkillsRoot,
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    await ensureHisRemoteOpsMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })

    // Canonical files must remain intact because realpath matches canonical target
    await expect(
      readFile(path.join(canonicalSkillsRoot, 'todesk-remote-terminal', 'SKILL.md'), 'utf8')
    ).resolves.toContain('his-remote-ops')
    await expect(readFile(getHisRemoteOpsMcpScriptPath(homeDirectory), 'utf8')).resolves.toContain(
      'his-remote-ops'
    )
  })
})
