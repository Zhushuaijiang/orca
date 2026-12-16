import type { DfHisEnvironmentPrerequisiteResult } from '../../shared/dfhis-environment-types'
import { checkDesktopCuaMcpPrerequisite, ensureDesktopCuaMcpInstalled } from './desktop-cua-mcp'
import type { DfHisBundledMcpOptions } from './dfhis-bundled-mcp-installer'
import {
  checkHisPluginDevMcpPrerequisite,
  ensureHisPluginDevMcpInstalled
} from './his-plugin-dev-mcp'
import {
  checkHisRemoteOpsMcpPrerequisite,
  ensureHisRemoteOpsMcpInstalled
} from './his-remote-ops-mcp'

type ManagedMcpRunner = {
  readonly logLabel: string
  readonly ensure: (options?: DfHisBundledMcpOptions) => Promise<string[]>
  readonly check: (options?: DfHisBundledMcpOptions) => Promise<DfHisEnvironmentPrerequisiteResult>
}

const DFHIS_MANAGED_MCPS: readonly ManagedMcpRunner[] = [
  {
    logLabel: 'HIS remote ops MCP',
    ensure: ensureHisRemoteOpsMcpInstalled,
    check: checkHisRemoteOpsMcpPrerequisite
  },
  {
    logLabel: 'Desktop CUA MCP',
    ensure: ensureDesktopCuaMcpInstalled,
    check: checkDesktopCuaMcpPrerequisite
  },
  {
    logLabel: 'HIS plugin dev MCP',
    ensure: ensureHisPluginDevMcpInstalled,
    check: checkHisPluginDevMcpPrerequisite
  }
]

/** Runs every DFHIS-managed MCP installer with per-MCP isolation so one failure never blocks the others. */
export async function ensureAllDfHisManagedMcpsInstalled(
  options: DfHisBundledMcpOptions = {}
): Promise<string[]> {
  const messages: string[] = []
  for (const runner of DFHIS_MANAGED_MCPS) {
    try {
      messages.push(...(await runner.ensure(options)))
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error)
      console.warn(`[dfhis] ${runner.logLabel} auto-refresh failed:`, detail)
      messages.push(`${runner.logLabel} auto-refresh failed: ${detail}`)
    }
  }
  return messages
}

export async function checkAllDfHisManagedMcpPrerequisites(
  options: DfHisBundledMcpOptions = {}
): Promise<DfHisEnvironmentPrerequisiteResult[]> {
  return Promise.all(DFHIS_MANAGED_MCPS.map((runner) => runner.check(options)))
}
