import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
  it('self-heals from bundled resources without poisoning pack hashes, registers Orca host & Antigravity MCP, and propagates skill updates', async () => {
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
    await writeFile(
      path
        .join(homeDirectory, '.gemini', 'skills', 'todesk-remote-terminal', 'SKILL.md')
        .replace(/SKILL\.md$/, 'dummy.txt'),
      'stale',
      { flag: 'w' }
    ).catch(async () => {
      await mkdir(path.join(homeDirectory, '.gemini', 'skills', 'todesk-remote-terminal'), {
        recursive: true
      })
      await writeFile(
        path.join(homeDirectory, '.gemini', 'skills', 'todesk-remote-terminal', 'SKILL.md'),
        'stale skill v0',
        'utf8'
      )
    })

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
    const agyMcpConfig = JSON.parse(
      await readFile(path.join(homeDirectory, '.gemini', 'config', 'mcp_config.json'), 'utf8')
    ) as { mcpServers: Record<string, { command: string; args: string[] }> }
    expect(agyMcpConfig.mcpServers[HIS_REMOTE_OPS_MCP_NAME]?.args).toEqual([
      '-I',
      '-X',
      'utf8',
      expectedScriptPath
    ])

    const geminiSettings = JSON.parse(
      await readFile(path.join(homeDirectory, '.gemini', 'settings.json'), 'utf8')
    ) as { mcpServers: Record<string, { command: string; args: string[] }> }
    expect(geminiSettings.mcpServers.existing).toEqual({ command: 'echo' })
    expect(geminiSettings.mcpServers[HIS_REMOTE_OPS_MCP_NAME]?.args).toEqual([
      '-I',
      '-X',
      'utf8',
      expectedScriptPath
    ])

    // Under `--orca-managed`, `.claude.json` is left clean so Orca's Host MCP List is not shadowed
    await expect(readFile(path.join(homeDirectory, '.claude.json'), 'utf8')).rejects.toThrow()

    // Stale `~/.gemini/skills/todesk-remote-terminal/SKILL.md` was hash-synced to latest
    await expect(
      readFile(
        path.join(homeDirectory, '.gemini', 'skills', 'todesk-remote-terminal', 'SKILL.md'),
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
})
