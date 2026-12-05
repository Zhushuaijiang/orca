import { homedir } from 'node:os'
import type { DfHisEnvironmentPrerequisiteResult } from '../../shared/dfhis-environment-types'
import {
  checkBundledMcpPrerequisite,
  ensureBundledMcpInstalled,
  getBundledMcpScriptPath,
  type DfHisBundledMcpOptions,
  type DfHisBundledMcpSpec
} from './dfhis-bundled-mcp-installer'

export const HIS_REMOTE_OPS_MCP_NAME = 'his-remote-ops'

const HIS_REMOTE_OPS_MCP_SPEC: DfHisBundledMcpSpec = {
  mcpName: HIS_REMOTE_OPS_MCP_NAME,
  skillName: 'todesk-remote-terminal',
  serverScriptName: 'mcp_server.py',
  registerScriptName: 'register_mcp.py',
  prerequisiteId: 'his-remote-ops-mcp',
  label: 'HIS Remote Ops MCP (ToDesk)',
  displayName: 'HIS Remote Ops MCP',
  readySummary: 'Auto-registered for Orca chats & terminals',
  legacyGeminiMirror: 'retire-if-exists'
}

export const getHisRemoteOpsMcpScriptPath = (home = homedir()): string =>
  getBundledMcpScriptPath(HIS_REMOTE_OPS_MCP_SPEC, home)

export function ensureHisRemoteOpsMcpInstalled(
  options: DfHisBundledMcpOptions = {}
): Promise<string[]> {
  return ensureBundledMcpInstalled(HIS_REMOTE_OPS_MCP_SPEC, options)
}

export function checkHisRemoteOpsMcpPrerequisite(
  options: DfHisBundledMcpOptions = {}
): Promise<DfHisEnvironmentPrerequisiteResult> {
  return checkBundledMcpPrerequisite(HIS_REMOTE_OPS_MCP_SPEC, options)
}
