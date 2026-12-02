import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { BotToolServer } from '../../shared/bot-tools'
import type { DfHisEnvironmentPrerequisiteResult } from '../../shared/dfhis-environment-types'
import { UNIVERSAL_AGENT_SKILL_HOME_DIRECTORY } from '../../shared/agent-skill-home-directories'
import {
  getBundledSkillPackPath,
  getTargetManifestPath,
  hashPackDirectory,
  hashSkillDirectory,
  readManifest,
  shouldSkipPackFile
} from '../skill-packs/bundled-skill-pack-files'
import { changeHostEntries, readHostEntries, type HostEntry } from '../mcp-servers/mcp-host-list'
import { noteMcpHostListChanged } from '../mcp-servers/mcp-host-list-changes'
import { mcpHostListFolder } from '../mcp-servers/mcp-host-list-folder'
import { runDfHisCommand } from './cli-prerequisites'
import { DFHIS_BUNDLED_SKILL_PACK } from './dfhis-workflow-pack-targets'

export const HIS_REMOTE_OPS_MCP_NAME = 'his-remote-ops'
const TODESK_SKILL_NAME = 'todesk-remote-terminal'
const PYTHON_PROBE = 'import sys; assert sys.version_info >= (3, 7); print(sys.executable)'

type HisRemoteOpsMcpOptions = {
  homeDirectory?: string
  hostListFolder?: string
  bundledSkillPackDirectory?: string
  pythonCommandOverride?: string
}

let installMutex: Promise<void> = Promise.resolve()

async function withInstallMutex<T>(work: () => Promise<T>): Promise<T> {
  const previous = installMutex
  let release!: () => void
  installMutex = new Promise<void>((resolve) => {
    release = resolve
  })
  await previous
  try {
    return await work()
  } finally {
    release()
  }
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath, constants.F_OK)
    return true
  } catch {
    return false
  }
}

const getUniversalSkillsRoot = (home: string): string =>
  path.join(home, ...UNIVERSAL_AGENT_SKILL_HOME_DIRECTORY)
const getUniversalTodeskSkillDir = (home: string): string =>
  path.join(getUniversalSkillsRoot(home), TODESK_SKILL_NAME)

export const getHisRemoteOpsMcpScriptPath = (home = homedir()): string =>
  path.join(getUniversalTodeskSkillDir(home), 'scripts', 'mcp_server.py')

const getRegisterScriptPath = (home = homedir()): string =>
  path.join(getUniversalTodeskSkillDir(home), 'scripts', 'register_mcp.py')

async function resolvePythonExecutable(override?: string): Promise<string | null> {
  if (override?.trim()) {
    return override.trim()
  }
  const winCandidates: readonly (readonly [string, readonly string[]])[] = [
    ['py', ['-3', '-c', PYTHON_PROBE]],
    ['python', ['-c', PYTHON_PROBE]],
    ['python3', ['-c', PYTHON_PROBE]]
  ]
  const posixCandidates: readonly (readonly [string, readonly string[]])[] = [
    ['/opt/homebrew/bin/python3', ['-c', PYTHON_PROBE]],
    ['/usr/local/bin/python3', ['-c', PYTHON_PROBE]],
    ['/usr/bin/python3', ['-c', PYTHON_PROBE]],
    ['python3', ['-c', PYTHON_PROBE]],
    ['python', ['-c', PYTHON_PROBE]]
  ]
  for (const [command, args] of process.platform === 'win32' ? winCandidates : posixCandidates) {
    const result = await runDfHisCommand(command, args, 5000)
    const resolved = result.ok
      ? result.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .findLast((line) => line.length > 0)
      : undefined
    if (resolved && (await fileExists(resolved))) {
      return resolved
    }
  }
  return null
}

async function copyCleanSkillDirectory(sourceDir: string, targetDir: string): Promise<void> {
  const stagingDir = `${targetDir}.staging-${process.pid}-${Date.now()}`
  await rm(stagingDir, { recursive: true, force: true })
  await mkdir(path.dirname(targetDir), { recursive: true })
  await cp(sourceDir, stagingDir, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(sourceDir, src)
      return !rel || !shouldSkipPackFile(rel, DFHIS_BUNDLED_SKILL_PACK.manifestFileName)
    }
  })
  await rm(targetDir, { recursive: true, force: true })
  await cp(stagingDir, targetDir, { recursive: true })
  await rm(stagingDir, { recursive: true, force: true })
}

async function refreshPackManifestAfterSelfHeal(
  universalSkillsRoot: string,
  healedSkillDir: string
): Promise<void> {
  const existing = await readManifest(DFHIS_BUNDLED_SKILL_PACK, universalSkillsRoot)
  if (!existing) {
    return
  }
  const skillHash = await hashSkillDirectory(DFHIS_BUNDLED_SKILL_PACK, healedSkillDir)
  const skillHashes = existing.skillHashes
    ? { ...existing.skillHashes, [TODESK_SKILL_NAME]: skillHash }
    : undefined
  const packageHash = await hashPackDirectory(DFHIS_BUNDLED_SKILL_PACK, universalSkillsRoot)
  const updated = {
    ...existing,
    packageHash,
    ...(skillHashes ? { skillHashes } : {})
  }
  await writeFile(
    getTargetManifestPath(DFHIS_BUNDLED_SKILL_PACK, universalSkillsRoot),
    `${JSON.stringify(updated, null, 2)}\n`,
    { mode: 0o644 }
  )
}

async function ensureTodeskSkillMcpFilesPresent(
  homeDirectory: string,
  bundledPackDir?: string
): Promise<boolean> {
  const universalSkillsRoot = getUniversalSkillsRoot(homeDirectory)
  const targetSkillDir = getUniversalTodeskSkillDir(homeDirectory)
  const scriptPath = getHisRemoteOpsMcpScriptPath(homeDirectory)
  if (!(await fileExists(scriptPath))) {
    const fallbackRoot = bundledPackDir ?? getBundledSkillPackPath(DFHIS_BUNDLED_SKILL_PACK)
    const bundledSkillDir = path.join(fallbackRoot, TODESK_SKILL_NAME)
    if (await fileExists(path.join(bundledSkillDir, 'scripts', 'mcp_server.py'))) {
      await copyCleanSkillDirectory(bundledSkillDir, targetSkillDir)
      await refreshPackManifestAfterSelfHeal(universalSkillsRoot, targetSkillDir)
    }
  }
  if (!(await fileExists(scriptPath))) {
    return false
  }

  const geminiHome = path.join(homeDirectory, '.gemini')
  if (await fileExists(geminiHome)) {
    const geminiSkillDir = path.join(geminiHome, 'skills', TODESK_SKILL_NAME)
    const sourceHash = await hashSkillDirectory(DFHIS_BUNDLED_SKILL_PACK, targetSkillDir)
    const geminiHash = (await fileExists(path.join(geminiSkillDir, 'SKILL.md')))
      ? await hashSkillDirectory(DFHIS_BUNDLED_SKILL_PACK, geminiSkillDir).catch(() => null)
      : null
    if (geminiHash !== sourceHash) {
      await copyCleanSkillDirectory(targetSkillDir, geminiSkillDir)
    }
  }
  return true
}

function sameCommandServer(current: BotToolServer, desired: BotToolServer): boolean {
  return (
    !('url' in current) &&
    !('url' in desired) &&
    current.name === desired.name &&
    current.command === desired.command &&
    current.args.length === desired.args.length &&
    current.args.every((arg, index) => arg === desired.args[index])
  )
}

async function upsertOrcaHostMcpEntry(folder: string, desired: BotToolServer): Promise<boolean> {
  const { entries: currentEntries } = await readHostEntries(folder)
  const existing = currentEntries.find((entry) => entry.server.name === HIS_REMOTE_OPS_MCP_NAME)
  if (existing && sameCommandServer(existing.server, desired)) {
    return false
  }
  let wrote = false
  await changeHostEntries(folder, (entries): HostEntry[] => {
    const foundIndex = entries.findIndex((entry) => entry.server.name === HIS_REMOTE_OPS_MCP_NAME)
    if (foundIndex !== -1) {
      const prev = entries[foundIndex]!
      if (sameCommandServer(prev.server, desired)) {
        return entries
      }
      wrote = true
      const next = [...entries]
      next[foundIndex] = {
        ...prev,
        server: desired,
        extras: { ...prev.extras, id: prev.id, dfhisManaged: HIS_REMOTE_OPS_MCP_NAME }
      }
      return next
    }
    wrote = true
    const id = randomUUID()
    return [
      ...entries,
      { id, server: desired, extras: { id, dfhisManaged: HIS_REMOTE_OPS_MCP_NAME } }
    ]
  })
  if (wrote) {
    noteMcpHostListChanged()
  }
  return wrote
}

export function ensureHisRemoteOpsMcpInstalled(
  options: HisRemoteOpsMcpOptions = {}
): Promise<string[]> {
  return withInstallMutex(async () => {
    const home = options.homeDirectory ?? homedir()
    const folder = options.hostListFolder ?? mcpHostListFolder()
    if (!(await ensureTodeskSkillMcpFilesPresent(home, options.bundledSkillPackDirectory))) {
      return ['HIS Remote Ops MCP installation failed: mcp_server.py is missing.']
    }
    const pythonCommand = await resolvePythonExecutable(options.pythonCommandOverride)
    if (!pythonCommand) {
      return ['HIS Remote Ops MCP requires Python 3, which is not installed yet.']
    }
    const scriptPath = getHisRemoteOpsMcpScriptPath(home)
    const desired: BotToolServer = {
      name: HIS_REMOTE_OPS_MCP_NAME,
      command: pythonCommand,
      args: ['-I', '-X', 'utf8', scriptPath]
    }
    const hostChanged = await upsertOrcaHostMcpEntry(folder, desired)
    const registerScript = getRegisterScriptPath(home)
    if (await fileExists(registerScript)) {
      const regArgs = [
        '-I',
        '-X',
        'utf8',
        registerScript,
        '--home',
        home,
        '--python-cmd',
        pythonCommand,
        '--server-script',
        scriptPath,
        '--orca-managed',
        '--json'
      ]
      const reg = await runDfHisCommand(pythonCommand, regArgs, 10_000)
      if (!reg.ok) {
        const detail = reg.stderr.trim() || reg.stdout.trim() || reg.errorMessage || 'Unknown error'
        return [`HIS Remote Ops MCP agent config sync failed: ${detail}`]
      }
    }
    return [
      hostChanged
        ? `Registered ${HIS_REMOTE_OPS_MCP_NAME} MCP in Orca host list and Antigravity/Gemini configs.`
        : `${HIS_REMOTE_OPS_MCP_NAME} MCP is installed and up to date.`
    ]
  })
}

export async function checkHisRemoteOpsMcpPrerequisite(
  options: HisRemoteOpsMcpOptions = {}
): Promise<DfHisEnvironmentPrerequisiteResult> {
  const home = options.homeDirectory ?? homedir()
  const folder = options.hostListFolder ?? mcpHostListFolder()
  const scriptPath = getHisRemoteOpsMcpScriptPath(home)
  if (!(await fileExists(scriptPath))) {
    return {
      id: 'his-remote-ops-mcp',
      label: 'HIS Remote Ops MCP (ToDesk)',
      status: 'missing',
      summary: 'mcp_server.py is not installed yet',
      detail: scriptPath,
      fixable: true
    }
  }
  const pythonCommand = await resolvePythonExecutable(options.pythonCommandOverride)
  if (!pythonCommand) {
    return {
      id: 'his-remote-ops-mcp',
      label: 'HIS Remote Ops MCP (ToDesk)',
      status: 'missing',
      summary: 'Python 3 is required to run his-remote-ops MCP',
      fixable: true
    }
  }
  const { entries } = await readHostEntries(folder)
  const hostEntry = entries.find((entry) => entry.server.name === HIS_REMOTE_OPS_MCP_NAME)
  if (!hostEntry || 'url' in hostEntry.server) {
    return {
      id: 'his-remote-ops-mcp',
      label: 'HIS Remote Ops MCP (ToDesk)',
      status: 'missing',
      summary: 'Not registered in Orca MCP host list yet',
      detail: scriptPath,
      fixable: true
    }
  }
  return {
    id: 'his-remote-ops-mcp',
    label: 'HIS Remote Ops MCP (ToDesk)',
    status: 'ok',
    summary: 'Auto-registered for Orca chats & terminals',
    detail: `${hostEntry.server.command} ${hostEntry.server.args.join(' ')}`,
    fixable: false
  }
}
