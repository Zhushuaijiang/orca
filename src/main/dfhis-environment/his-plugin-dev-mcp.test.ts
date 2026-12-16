import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { changeHostEntries, readHostEntries } from '../mcp-servers/mcp-host-list'
import { DESKTOP_CUA_MCP_NAME } from './desktop-cua-mcp'
import { ensureAllDfHisManagedMcpsInstalled } from './dfhis-managed-mcps'
import {
  checkDfHisWorkflowPackPrerequisites,
  ensureDfHisWorkflowPackInstalled
} from './dfhis-workflow-pack-installer'
import {
  checkHisPluginDevMcpPrerequisite,
  ensureHisPluginDevMcpInstalled,
  getHisPluginDevMcpScriptPath,
  HIS_PLUGIN_DEV_MCP_NAME
} from './his-plugin-dev-mcp'
import { HIS_REMOTE_OPS_MCP_NAME } from './his-remote-ops-mcp'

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

describe('his-plugin-dev-mcp dfhisManaged integration', () => {
  it('self-heals missing v1.1.0 dependency files without poisoning pack hashes, coexists with desktop-cua and his-remote-ops, and retires legacy ~/.gemini/skills mirror', async () => {
    const homeDirectory = await makeTempDir('orca-his-plugin-dev-home-')
    const hostListFolder = await makeTempDir('orca-his-plugin-dev-host-')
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

    const legacyGeminiSkillDir = path.join(homeDirectory, '.gemini', 'skills', 'his-plugin-dev')
    await mkdir(legacyGeminiSkillDir, { recursive: true })
    await writeFile(path.join(legacyGeminiSkillDir, 'SKILL.md'), '# stale mirror\n', 'utf8')

    await ensureDfHisWorkflowPackInstalled(homeDirectory)
    // Remove a v1.1.0 internal dependency while keeping mcp_server.mjs to verify P1-2 completeness check
    await rm(
      path.join(
        homeDirectory,
        '.agents',
        'skills',
        'his-plugin-dev',
        'scripts',
        'lib',
        'env_doc_loader.mjs'
      ),
      { force: true }
    )

    const beforeCheck = await checkHisPluginDevMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(beforeCheck).toMatchObject({
      id: 'his-plugin-dev-mcp',
      status: 'missing',
      fixable: true
    })
    expect(beforeCheck.detail).toContain('env_doc_loader.mjs')

    const messages = await ensureAllDfHisManagedMcpsInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(messages.some((m) => m.includes(`Registered ${HIS_PLUGIN_DEV_MCP_NAME} MCP`))).toBe(true)

    // Workflow pack manifest stays clean after self-heal
    const packChecks = await checkDfHisWorkflowPackPrerequisites(homeDirectory)
    const universalPack = packChecks.find((item) => item.id === 'dfhis-workflow-pack-agent-skills')
    expect(universalPack?.status).toBe('ok')

    // All 3 dfhisManaged MCPs coexist in bot-tools.json
    const { entries } = await readHostEntries(hostListFolder)
    const expectedScriptPath = getHisPluginDevMcpScriptPath(homeDirectory)
    expect(
      entries.find((e) => e.server.name === HIS_REMOTE_OPS_MCP_NAME)?.extras.dfhisManaged
    ).toBe(HIS_REMOTE_OPS_MCP_NAME)
    expect(entries.find((e) => e.server.name === DESKTOP_CUA_MCP_NAME)?.extras.dfhisManaged).toBe(
      DESKTOP_CUA_MCP_NAME
    )
    const pluginEntry = entries.find((e) => e.server.name === HIS_PLUGIN_DEV_MCP_NAME)
    expect(pluginEntry?.extras.dfhisManaged).toBe(HIS_PLUGIN_DEV_MCP_NAME)
    expect(pluginEntry && !('url' in pluginEntry.server) ? pluginEntry.server.args : []).toEqual([
      expectedScriptPath
    ])

    // Antigravity & Gemini updated; .claude.json, .codex/config.toml, .cursor/mcp.json left untouched
    const agyCfg: {
      mcpServers: Record<
        string,
        { command: string; args: string[]; timeoutSeconds?: number; eager?: boolean }
      >
    } = JSON.parse(
      await readFile(path.join(homeDirectory, '.gemini', 'config', 'mcp_config.json'), 'utf8')
    )
    expect(agyCfg.mcpServers[HIS_PLUGIN_DEV_MCP_NAME]).toMatchObject({
      args: [expectedScriptPath],
      timeoutSeconds: 300,
      eager: true
    })
    const geminiCfg: { mcpServers: Record<string, { command: string; args?: string[] }> } =
      JSON.parse(await readFile(path.join(homeDirectory, '.gemini', 'settings.json'), 'utf8'))
    expect(geminiCfg.mcpServers.existing).toEqual({ command: 'echo' })
    expect(geminiCfg.mcpServers[HIS_PLUGIN_DEV_MCP_NAME]?.args).toEqual([expectedScriptPath])
    await expect(lstat(path.join(homeDirectory, '.claude.json'))).rejects.toThrow()
    await expect(lstat(path.join(homeDirectory, '.codex', 'config.toml'))).rejects.toThrow()
    await expect(lstat(path.join(homeDirectory, '.cursor', 'mcp.json'))).rejects.toThrow()

    // Stale legacy ~/.gemini/skills/his-plugin-dev directory retired while canonical survives
    await expect(lstat(legacyGeminiSkillDir)).rejects.toThrow()
    await expect(readFile(expectedScriptPath, 'utf8')).resolves.toContain('his-plugin-dev')

    const afterCheck = await checkHisPluginDevMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(afterCheck).toMatchObject({ id: 'his-plugin-dev-mcp', status: 'ok', fixable: false })

    // Second run is idempotent
    const secondMessages = await ensureHisPluginDevMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(secondMessages[0]).toContain('is installed and up to date')
  })

  it('degrades gracefully without Node 18+ without blocking desktop-cua or his-remote-ops', async () => {
    const homeDirectory = await makeTempDir('orca-his-plugin-dev-nonode-home-')
    const hostListFolder = await makeTempDir('orca-his-plugin-dev-nonode-host-')
    const bundledDfhisRoot = path.resolve(process.cwd(), 'resources', 'dfhis')

    const allMessages = await ensureAllDfHisManagedMcpsInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot,
      nodeCommandOverride: null
    })
    const pluginSkip = allMessages.find((m) => m.includes('his-plugin-dev'))
    expect(pluginSkip).toContain('Skipped his-plugin-dev MCP')
    // Must NOT trip installDfHisEnvironment's failure substring check
    expect(pluginSkip).not.toContain('failed')
    expect(pluginSkip).not.toContain('not installed')

    // Skill files are still healed so the user only needs to install Node 18+ and re-run
    await expect(readFile(getHisPluginDevMcpScriptPath(homeDirectory), 'utf8')).resolves.toContain(
      'his-plugin-dev'
    )

    // desktop-cua and his-remote-ops still registered normally
    const { entries } = await readHostEntries(hostListFolder)
    expect(entries.some((e) => e.server.name === HIS_REMOTE_OPS_MCP_NAME)).toBe(true)
    expect(entries.some((e) => e.server.name === DESKTOP_CUA_MCP_NAME)).toBe(true)
    expect(entries.some((e) => e.server.name === HIS_PLUGIN_DEV_MCP_NAME)).toBe(false)

    // Unregistered + no Node 18+ -> missing, fixable: false, with install command
    const check = await checkHisPluginDevMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot,
      nodeCommandOverride: null
    })
    expect(check).toMatchObject({
      id: 'his-plugin-dev-mcp',
      status: 'missing',
      fixable: false
    })
    expect(check.command).toBeTruthy()
  })

  it('distinguishes dead registered command with replacement Node 18+ (invalid, fixable: true) vs without Node 18+ (invalid, fixable: false, conservative retention)', async () => {
    const homeDirectory = await makeTempDir('orca-his-plugin-dev-stale-home-')
    const hostListFolder = await makeTempDir('orca-his-plugin-dev-stale-host-')
    const bundledDfhisRoot = path.resolve(process.cwd(), 'resources', 'dfhis')

    await ensureHisPluginDevMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    const expectedScript = getHisPluginDevMcpScriptPath(homeDirectory)

    // Overwrite registered command in bot-tools.json with a dead binary path
    await changeHostEntries(hostListFolder, (entries) =>
      entries.map((entry) =>
        entry.server.name === HIS_PLUGIN_DEV_MCP_NAME
          ? {
              ...entry,
              server: {
                name: HIS_PLUGIN_DEV_MCP_NAME,
                command: '/nonexistent/removed/node',
                args: [expectedScript]
              }
            }
          : entry
      )
    )

    // P1-4(3): Standalone check BEFORE ensure sees dead command + available host Node 18+ -> invalid, fixable: true
    const staleWithReplacement = await checkHisPluginDevMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(staleWithReplacement).toMatchObject({
      id: 'his-plugin-dev-mcp',
      status: 'invalid',
      fixable: true,
      detail: '/nonexistent/removed/node'
    })

    // P1-4(2): Already registered + no Node 18+ on machine -> ensure preserves entry conservatively, check returns invalid, fixable: false
    const skipMessages = await ensureHisPluginDevMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot,
      nodeCommandOverride: null
    })
    expect(skipMessages[0]).toContain('Skipped his-plugin-dev MCP')
    const retained = (await readHostEntries(hostListFolder)).entries.find(
      (e) => e.server.name === HIS_PLUGIN_DEV_MCP_NAME
    )
    expect(retained && !('url' in retained.server) ? retained.server.command : '').toBe(
      '/nonexistent/removed/node'
    )

    const staleNoNode = await checkHisPluginDevMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot,
      nodeCommandOverride: null
    })
    expect(staleNoNode).toMatchObject({
      id: 'his-plugin-dev-mcp',
      status: 'invalid',
      fixable: false
    })
    expect(staleNoNode.command).toBeTruthy()

    // P1-4(3): Standalone check also flags registered Node < 18 or WindowsApps stub as invalid + fixable
    const oldNodeCheck = await checkHisPluginDevMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot,
      nodeProbeOptions: {
        platform: 'win32',
        probeCandidate: async (cand) =>
          cand === '/nonexistent/removed/node'
            ? { path: cand, version: [16, 20, 2] }
            : { path: 'C:\\Program Files\\nodejs\\node.exe', version: [20, 12, 0] },
        env: { PATH: 'C:\\Program Files\\nodejs' },
        statFile: async (p) =>
          p.toLowerCase().endsWith('program files\\nodejs\\node.exe')
            ? { isFile: true, size: 50_000_000 }
            : null
      }
    })
    expect(oldNodeCheck).toMatchObject({
      id: 'his-plugin-dev-mcp',
      status: 'invalid',
      fixable: true
    })

    // Re-running ensure with real Node 18+ repairs the registered path and check returns ok
    await ensureHisPluginDevMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    const repaired = await checkHisPluginDevMcpPrerequisite({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    expect(repaired).toMatchObject({ id: 'his-plugin-dev-mcp', status: 'ok', fixable: false })
  })

  it('protects canonical files when ~/.gemini/skills is symlinked to ~/.agents/skills', async () => {
    const homeDirectory = await makeTempDir('orca-his-plugin-dev-symlink-home-')
    const hostListFolder = await makeTempDir('orca-his-plugin-dev-symlink-host-')
    const bundledDfhisRoot = path.resolve(process.cwd(), 'resources', 'dfhis')

    await ensureDfHisWorkflowPackInstalled(homeDirectory)
    await mkdir(path.join(homeDirectory, '.gemini'), { recursive: true })
    await symlink(
      path.join(homeDirectory, '.agents', 'skills'),
      path.join(homeDirectory, '.gemini', 'skills'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    await ensureHisPluginDevMcpInstalled({
      homeDirectory,
      hostListFolder,
      bundledSkillPackDirectory: bundledDfhisRoot
    })
    await expect(readFile(getHisPluginDevMcpScriptPath(homeDirectory), 'utf8')).resolves.toContain(
      'his-plugin-dev'
    )
  })
})
