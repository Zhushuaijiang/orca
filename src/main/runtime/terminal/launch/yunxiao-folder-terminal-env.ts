import { buildYunxiaoTerminalEnv } from '../../../dfhis-environment/terminal-env'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../shared/repository/repo-types'

const AGENT_HOOK_RUNTIME_ENV_KEYS = [
  'ORCA_AGENT_HOOK_PORT',
  'ORCA_AGENT_HOOK_TOKEN',
  'ORCA_AGENT_HOOK_ENV',
  'ORCA_AGENT_HOOK_VERSION',
  'ORCA_AGENT_HOOK_TRANSPORT',
  'ORCA_AGENT_HOOK_ENDPOINT'
] as const

export function stripInheritedAgentHookRuntimeEnv(
  baseEnv: Record<string, string>
): Record<string, string> {
  const cleanBaseEnv = { ...baseEnv }
  for (const key of AGENT_HOOK_RUNTIME_ENV_KEYS) {
    delete cleanBaseEnv[key]
  }
  return cleanBaseEnv
}

export async function buildYunxiaoFolderTerminalEnv(args: {
  folderWorkspace: FolderWorkspace
  scopeId: string
  scopePath: string
  env: Record<string, string>
  repos: readonly Repo[]
}): Promise<Record<string, string>> {
  const { folderWorkspace, scopeId, scopePath, env, repos } = args
  // Why: a linked Yunxiao requirement workspace carries the DFHIS environment
  // (requirement dir, code root, MCP credentials) into every spawned PTY.
  const linkedRepo = folderWorkspace.linkedTask?.repoId
    ? (repos.find((repo) => repo.id === folderWorkspace.linkedTask?.repoId) ?? null)
    : null
  return buildYunxiaoTerminalEnv(
    folderWorkspace,
    {
      ...env,
      ORCA_WORKSPACE_ID: scopeId,
      ORCA_PROJECT_GROUP_ID: folderWorkspace.projectGroupId,
      ORCA_WORKSPACE_ROOT: scopePath
    },
    {
      codeWorkspaceRoot: linkedRepo?.path,
      workspaceRoot: scopePath
    }
  )
}
