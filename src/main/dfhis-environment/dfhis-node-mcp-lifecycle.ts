import type { BotToolServer } from '../../shared/bot-tools'
import type {
  DfHisEnvironmentPrerequisiteId,
  DfHisEnvironmentPrerequisiteResult
} from '../../shared/dfhis-environment-types'
import type { HostEntry } from '../mcp-servers/mcp-host-list'
import { syncManagedAgentMcpConfigs } from './dfhis-agent-mcp-config-sync'
import {
  getNodeInstallCommand,
  isWindowsStoreStubPath,
  MIN_NODE_MAJOR,
  probeNodeCandidate,
  resolveNode18Executable,
  type NodeProbeOptions
} from './node-runtime-discovery'

export type NodeMcpLifecycleSpec = {
  readonly mcpName: string
  readonly prerequisiteId: DfHisEnvironmentPrerequisiteId
  readonly label: string
  readonly displayName: string
  readonly readySummary: string
}

export type NodeMcpLifecycleOptions = {
  homeDirectory: string
  scriptPath: string
  nodeCommandOverride?: string | null
  nodeProbeOptions?: NodeProbeOptions
}

export async function ensureNode18ManagedMcp(
  spec: NodeMcpLifecycleSpec,
  options: NodeMcpLifecycleOptions,
  upsertHostEntry: (desired: BotToolServer) => Promise<boolean>
): Promise<string[]> {
  const probeOptions: NodeProbeOptions = {
    homeDirectory: options.homeDirectory,
    ...options.nodeProbeOptions
  }
  const nodeInfo = await resolveNode18Executable(options.nodeCommandOverride, probeOptions)
  if (!nodeInfo) {
    console.warn(
      `[dfhis] ${spec.mcpName} MCP skipped: Node.js >= ${MIN_NODE_MAJOR} required (${getNodeInstallCommand(probeOptions.platform)})`
    )
    return [
      `Skipped ${spec.mcpName} MCP: Node.js >= ${MIN_NODE_MAJOR} required (optional; install Node.js ${MIN_NODE_MAJOR}+ and re-run DFHIS Setup to enable).`
    ]
  }

  const desired: BotToolServer = {
    name: spec.mcpName,
    command: nodeInfo.path,
    args: [options.scriptPath]
  }
  const hostChanged = await upsertHostEntry(desired)
  const sync = await syncManagedAgentMcpConfigs({
    homeDirectory: options.homeDirectory,
    server: { serverName: spec.mcpName, command: nodeInfo.path, args: [options.scriptPath] },
    targets: ['antigravity', 'gemini']
  })
  if (!sync.ok) {
    const detail = sync.targets
      .filter((target) => target.status.startsWith('error'))
      .map((target) => `${target.client}: ${target.status}`)
      .join('; ')
    return [`${spec.displayName} agent config sync failed: ${detail}`]
  }
  return [
    hostChanged || sync.changedAny
      ? `Registered ${spec.mcpName} MCP in Orca host list and Antigravity/Gemini configs.`
      : `${spec.mcpName} MCP is installed and up to date.`
  ]
}

async function isRegisteredNodeCommandValid(
  registeredCmd: string,
  options: NodeMcpLifecycleOptions,
  probeOptions: NodeProbeOptions,
  isWindows: boolean
): Promise<boolean> {
  if (options.nodeCommandOverride === null) {
    return false
  }
  if (isWindows && isWindowsStoreStubPath(registeredCmd)) {
    return false
  }
  const probe = probeOptions.probeCandidate ?? ((cmd) => probeNodeCandidate(cmd, probeOptions))
  const info = await probe(registeredCmd)
  return Boolean(
    info && info.version[0] >= MIN_NODE_MAJOR && (!isWindows || !isWindowsStoreStubPath(info.path))
  )
}

export async function checkNode18ManagedMcpPrerequisite(
  spec: NodeMcpLifecycleSpec,
  hostEntry: HostEntry | undefined,
  options: NodeMcpLifecycleOptions
): Promise<DfHisEnvironmentPrerequisiteResult> {
  const probeOptions: NodeProbeOptions = {
    homeDirectory: options.homeDirectory,
    ...options.nodeProbeOptions
  }
  const isWindows = (probeOptions.platform ?? process.platform) === 'win32'
  const installCmd = getNodeInstallCommand(probeOptions.platform)
  const availableNode = await resolveNode18Executable(options.nodeCommandOverride, probeOptions)

  if (!hostEntry || 'url' in hostEntry.server) {
    if (!availableNode) {
      return {
        id: spec.prerequisiteId,
        label: spec.label,
        status: 'missing',
        summary: `Node.js >= ${MIN_NODE_MAJOR} is required to run ${spec.mcpName} MCP (skipped without blocking other MCPs)`,
        detail: options.scriptPath,
        command: installCmd,
        fixable: false
      }
    }
    return {
      id: spec.prerequisiteId,
      label: spec.label,
      status: 'missing',
      summary: 'Not registered in Orca MCP host list yet',
      detail: options.scriptPath,
      fixable: true
    }
  }

  const registeredCmd = hostEntry.server.command
  const registeredValid = await isRegisteredNodeCommandValid(
    registeredCmd,
    options,
    probeOptions,
    isWindows
  )
  if (!registeredValid) {
    return availableNode
      ? {
          id: spec.prerequisiteId,
          label: spec.label,
          status: 'invalid',
          summary: `Registered Node.js executable is unavailable; re-run DFHIS Setup to switch to Node v${availableNode.version.join('.')}`,
          detail: registeredCmd,
          fixable: true
        }
      : {
          id: spec.prerequisiteId,
          label: spec.label,
          status: 'invalid',
          summary: `Registered Node.js >= ${MIN_NODE_MAJOR} executable is unavailable and no replacement Node ${MIN_NODE_MAJOR}+ was found`,
          detail: registeredCmd,
          command: installCmd,
          fixable: false
        }
  }

  if (hostEntry.server.args[0] !== options.scriptPath) {
    return {
      id: spec.prerequisiteId,
      label: spec.label,
      status: 'invalid',
      summary: `Registered ${spec.mcpName} script path is out of date`,
      detail: `${hostEntry.server.command} ${hostEntry.server.args.join(' ')}`,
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
