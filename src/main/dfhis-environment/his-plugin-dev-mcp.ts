import { homedir } from 'node:os'
import type { DfHisEnvironmentPrerequisiteResult } from '../../shared/dfhis-environment-types'
import {
  checkBundledMcpPrerequisite,
  ensureBundledMcpInstalled,
  getBundledMcpScriptPath,
  type DfHisBundledMcpOptions,
  type DfHisBundledMcpSpec
} from './dfhis-bundled-mcp-installer'

export const HIS_PLUGIN_DEV_MCP_NAME = 'his-plugin-dev'

export const HIS_PLUGIN_DEV_REQUIRED_FILES = [
  'SKILL.md',
  'scripts/mcp_server.mjs',
  'scripts/lib/browser_verify.mjs',
  'scripts/lib/confirm_tokens.mjs',
  'scripts/lib/env_config.mjs',
  'scripts/lib/env_doc_loader.mjs',
  'scripts/lib/his_client.mjs',
  'scripts/lib/magic_client.mjs',
  'scripts/lib/sandbox_vm.mjs',
  'scripts/lib/sandbox_worker.mjs',
  'scripts/lib/scaffold.mjs',
  'scripts/lib/static_lint.mjs',
  'scripts/lib/tools.mjs',
  'scripts/lib/zip_builder.mjs',
  'references/anchor-fixtures.json'
] as const

const HIS_PLUGIN_DEV_MCP_SPEC: DfHisBundledMcpSpec = {
  mcpName: HIS_PLUGIN_DEV_MCP_NAME,
  skillName: 'his-plugin-dev',
  serverScriptName: 'mcp_server.mjs',
  requiredRelativeFiles: HIS_PLUGIN_DEV_REQUIRED_FILES,
  runtime: 'node18',
  prerequisiteId: 'his-plugin-dev-mcp',
  label: 'HIS Plugin Dev MCP',
  displayName: 'HIS Plugin Dev MCP',
  readySummary: 'Auto-registered (Node 18+ stdio, 15 tools; zero-env hospital doc loader ready)',
  legacyGeminiMirror: 'retire-if-exists'
}

export const getHisPluginDevMcpScriptPath = (home = homedir()): string =>
  getBundledMcpScriptPath(HIS_PLUGIN_DEV_MCP_SPEC, home)

export function ensureHisPluginDevMcpInstalled(
  options: DfHisBundledMcpOptions = {}
): Promise<string[]> {
  return ensureBundledMcpInstalled(HIS_PLUGIN_DEV_MCP_SPEC, options)
}

export function checkHisPluginDevMcpPrerequisite(
  options: DfHisBundledMcpOptions = {}
): Promise<DfHisEnvironmentPrerequisiteResult> {
  return checkBundledMcpPrerequisite(HIS_PLUGIN_DEV_MCP_SPEC, options)
}
