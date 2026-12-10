import { homedir } from 'node:os'
import type { DfHisEnvironmentPrerequisiteResult } from '../../shared/dfhis-environment-types'
import {
  checkBundledMcpPrerequisite,
  ensureBundledMcpInstalled,
  getBundledMcpScriptPath,
  type DfHisBundledMcpOptions,
  type DfHisBundledMcpSpec
} from './dfhis-bundled-mcp-installer'

export const DESKTOP_CUA_MCP_NAME = 'desktop-cua'

const DESKTOP_CUA_MCP_SPEC: DfHisBundledMcpSpec = {
  mcpName: DESKTOP_CUA_MCP_NAME,
  skillName: 'desktop-computer-use',
  serverScriptName: 'cua_mcp_guard.py',
  registerScriptName: 'register_mcp.py',
  prerequisiteId: 'desktop-cua-mcp',
  label: 'Desktop CUA MCP',
  displayName: 'Desktop CUA MCP',
  readySummary:
    'Auto-registered (degraded mode ready without cua-driver; run desktop_doctor for setup guidance)',
  legacyGeminiMirror: 'none'
}

export const getDesktopCuaMcpScriptPath = (home = homedir()): string =>
  getBundledMcpScriptPath(DESKTOP_CUA_MCP_SPEC, home)

export function ensureDesktopCuaMcpInstalled(
  options: DfHisBundledMcpOptions = {}
): Promise<string[]> {
  return ensureBundledMcpInstalled(DESKTOP_CUA_MCP_SPEC, options)
}

export function checkDesktopCuaMcpPrerequisite(
  options: DfHisBundledMcpOptions = {}
): Promise<DfHisEnvironmentPrerequisiteResult> {
  return checkBundledMcpPrerequisite(DESKTOP_CUA_MCP_SPEC, options)
}
