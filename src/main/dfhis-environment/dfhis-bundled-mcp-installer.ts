import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import type { BotToolServer } from '../../shared/bot-tools'
import type {
  DfHisEnvironmentPrerequisiteId,
  DfHisEnvironmentPrerequisiteResult
} from '../../shared/dfhis-environment-types'
import { changeHostEntries, readHostEntries, type HostEntry } from '../mcp-servers/mcp-host-list'
import { noteMcpHostListChanged } from '../mcp-servers/mcp-host-list-changes'
import { mcpHostListFolder } from '../mcp-servers/mcp-host-list-folder'
import { runDfHisCommand } from './cli-prerequisites'
import {
  ensureBundledSkillMcpFilesPresent,
  fileExists,
  findMissingBundledMcpFiles,
  getBundledMcpRegisterScriptPath,
  getBundledMcpScriptPath,
  type LegacyGeminiMirrorPolicy
} from './dfhis-bundled-mcp-files'
import {
  checkNode18ManagedMcpPrerequisite,
  ensureNode18ManagedMcp
} from './dfhis-node-mcp-lifecycle'
import type { NodeProbeOptions } from './node-runtime-discovery'

const PYTHON_PROBE = 'import sys; assert sys.version_info >= (3, 7); print(sys.executable)'

export { getBundledMcpScriptPath, type LegacyGeminiMirrorPolicy }

export type DfHisBundledMcpRuntime = 'python' | 'node18'

export type DfHisBundledMcpOptions = {
  homeDirectory?: string
  hostListFolder?: string
  bundledSkillPackDirectory?: string
  pythonCommandOverride?: string | null
  nodeCommandOverride?: string | null
  nodeProbeOptions?: NodeProbeOptions
}

export type DfHisBundledMcpSpec = {
  readonly mcpName: string
  readonly skillName: string
  readonly serverScriptName: string
  readonly registerScriptName?: string
  readonly requiredRelativeFiles?: readonly string[]
  readonly runtime?: DfHisBundledMcpRuntime
  readonly prerequisiteId: DfHisEnvironmentPrerequisiteId
  readonly label: string
  readonly displayName: string
  readonly readySummary: string
  readonly legacyGeminiMirror: LegacyGeminiMirrorPolicy
}

// Shared across managed MCP installers because they update the same host list and agent JSON files.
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

async function resolvePythonExecutable(override?: string | null): Promise<string | null> {
  if (override === null) {
    return null
  }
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

async function upsertOrcaHostMcpEntry(
  folder: string,
  mcpName: string,
  desired: BotToolServer
): Promise<boolean> {
  const { entries: currentEntries } = await readHostEntries(folder)
  const existing = currentEntries.find((entry) => entry.server.name === mcpName)
  if (existing && sameCommandServer(existing.server, desired)) {
    return false
  }
  let wrote = false
  await changeHostEntries(folder, (entries): HostEntry[] => {
    const foundIndex = entries.findIndex((entry) => entry.server.name === mcpName)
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
        extras: { ...prev.extras, id: prev.id, dfhisManaged: mcpName }
      }
      return next
    }
    wrote = true
    const id = randomUUID()
    return [...entries, { id, server: desired, extras: { id, dfhisManaged: mcpName } }]
  })
  if (wrote) {
    noteMcpHostListChanged()
  }
  return wrote
}

export function ensureBundledMcpInstalled(
  spec: DfHisBundledMcpSpec,
  options: DfHisBundledMcpOptions = {}
): Promise<string[]> {
  return withInstallMutex(async () => {
    const home = options.homeDirectory ?? homedir()
    const folder = options.hostListFolder ?? mcpHostListFolder()
    if (!(await ensureBundledSkillMcpFilesPresent(spec, home, options.bundledSkillPackDirectory))) {
      return [`${spec.displayName} installation failed: ${spec.serverScriptName} is missing.`]
    }
    const scriptPath = getBundledMcpScriptPath(spec, home)
    if (spec.runtime === 'node18') {
      return ensureNode18ManagedMcp(
        spec,
        {
          homeDirectory: home,
          scriptPath,
          nodeCommandOverride: options.nodeCommandOverride,
          nodeProbeOptions: options.nodeProbeOptions
        },
        (desired) => upsertOrcaHostMcpEntry(folder, spec.mcpName, desired)
      )
    }
    const pythonCommand = await resolvePythonExecutable(options.pythonCommandOverride)
    if (!pythonCommand) {
      return [`${spec.displayName} requires Python 3, which is not installed yet.`]
    }
    const desired: BotToolServer = {
      name: spec.mcpName,
      command: pythonCommand,
      args: ['-I', '-X', 'utf8', scriptPath]
    }
    const hostChanged = await upsertOrcaHostMcpEntry(folder, spec.mcpName, desired)
    const registerScript = getBundledMcpRegisterScriptPath(spec, home)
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
        return [`${spec.displayName} agent config sync failed: ${detail}`]
      }
    }
    return [
      hostChanged
        ? `Registered ${spec.mcpName} MCP in Orca host list and Antigravity/Gemini configs.`
        : `${spec.mcpName} MCP is installed and up to date.`
    ]
  })
}

export async function checkBundledMcpPrerequisite(
  spec: DfHisBundledMcpSpec,
  options: DfHisBundledMcpOptions = {}
): Promise<DfHisEnvironmentPrerequisiteResult> {
  const home = options.homeDirectory ?? homedir()
  const folder = options.hostListFolder ?? mcpHostListFolder()
  const scriptPath = getBundledMcpScriptPath(spec, home)
  const missingFiles = await findMissingBundledMcpFiles(spec, home)
  if (missingFiles.length > 0) {
    const entryMissing = missingFiles.includes(path.join('scripts', spec.serverScriptName))
    return {
      id: spec.prerequisiteId,
      label: spec.label,
      status: 'missing',
      summary: entryMissing
        ? `${spec.serverScriptName} is not installed yet`
        : `Required ${spec.skillName} files are missing (${missingFiles.length})`,
      detail: entryMissing ? scriptPath : missingFiles.join(', '),
      fixable: true
    }
  }
  let hostEntry: HostEntry | undefined
  try {
    const { entries } = await readHostEntries(folder)
    hostEntry = entries.find((entry) => entry.server.name === spec.mcpName)
  } catch (error: unknown) {
    return {
      id: spec.prerequisiteId,
      label: spec.label,
      status: 'invalid',
      summary: 'Orca MCP host list is unreadable or invalid',
      detail: error instanceof Error ? error.message : String(error),
      fixable: false
    }
  }
  if (spec.runtime === 'node18') {
    return checkNode18ManagedMcpPrerequisite(spec, hostEntry, {
      homeDirectory: home,
      scriptPath,
      nodeCommandOverride: options.nodeCommandOverride,
      nodeProbeOptions: options.nodeProbeOptions
    })
  }
  const pythonCommand = await resolvePythonExecutable(options.pythonCommandOverride)
  if (!pythonCommand) {
    return {
      id: spec.prerequisiteId,
      label: spec.label,
      status: 'missing',
      summary: `Python 3 is required to run ${spec.mcpName} MCP`,
      fixable: true
    }
  }
  if (!hostEntry || 'url' in hostEntry.server) {
    return {
      id: spec.prerequisiteId,
      label: spec.label,
      status: 'missing',
      summary: 'Not registered in Orca MCP host list yet',
      detail: scriptPath,
      fixable: true
    }
  }
  return {
    id: spec.prerequisiteId,
    label: spec.label,
    status: 'ok',
    summary: spec.readySummary,
    detail: `${hostEntry.server.command} ${hostEntry.server.args.join(' ')}`,
    fixable: false
  }
}
