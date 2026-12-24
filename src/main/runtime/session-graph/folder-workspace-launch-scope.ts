import { stat } from 'node:fs/promises'
import { getYunxiaoRequirementDirectory } from '../../dfhis-environment/terminal-env'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { WORKSPACE_ON_OTHER_RUNTIME } from '../../../shared/remote-runtime/protocol/preflight-runtime-capabilities'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import {
  assertFolderWorkspacePathUsable,
  getResolvedFolderWorkspacePathStatus,
  inferFolderWorkspacePathConnection
} from '../../project-groups/folder-workspace-path-status'
import {
  blockedWslDistroForPath,
  runAsWslUserAct,
  WslBridgeOfflineError,
  wslDistroForPath
} from '../../wsl/filesystem/wsl-unc-access-gate'
import { wslDistroHoldMessage } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import type { TerminalWorkspaceLaunchScope } from '../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  resolveKeyedFolderWorkspaceFromStore as resolveFolderKey,
  type FolderCatalog
} from '../workspaces/catalog/workspace-selector-candidates'
import type { RuntimeStore } from '../construction/runtime-store-contract'

export function resolveFolderWorkspaceConnection(
  store: RuntimeStore | null,
  workspace: FolderWorkspace
): string | null {
  const repos = store?.getRepos() ?? []
  const projectGroups = store?.getProjectGroups?.() ?? []
  const connection = inferFolderWorkspacePathConnection({
    folderPath: workspace.folderPath,
    projectGroupId: workspace.projectGroupId,
    connectionId: workspace.connectionId ?? null,
    projectGroups,
    repos
  })
  if (connection.kind === 'ambiguous') {
    // Why: a PTY spawns on one runtime target; mixed child-repo connections need an explicit V2 routing decision.
    throw new Error('folder_workspace_connection_ambiguous')
  }
  return connection.kind === 'ssh' ? connection.connectionId : null
}

/** `wslUserAct`: the user's start, so its folder check may start a stopped WSL distro (E9). */
export async function resolveFolderWorkspaceLaunchTarget(
  store: RuntimeStore | null,
  selector: string,
  options: { wslUserAct?: boolean; folderCatalog?: FolderCatalog } = {},
  resolvedFolder?: FolderWorkspace,
  checkPath = true
): Promise<(TerminalWorkspaceLaunchScope & { folderWorkspace: FolderWorkspace }) | null> {
  const workspace =
    resolvedFolder ?? resolveFolderKey(store, selector, undefined, options.folderCatalog)
  if (!workspace) {
    return null
  }
  if (!store) {
    throw new Error('runtime_unavailable')
  }
  const host = parseExecutionHostId(workspace.executionHostId)
  if (resolvedFolder && host?.kind === 'runtime' && checkPath) {
    throw new Error(WORKSPACE_ON_OTHER_RUNTIME)
  }
  const connectionId = getRepoSshConnectionId(workspace)
  if (checkPath) {
    const readStatus = () =>
      getResolvedFolderWorkspacePathStatus(workspace, getRepoExecutionHostId(workspace))
    if (options.wslUserAct) {
      assertFolderWorkspacePathUsable(
        await runAsWslUserAct(wslDistroForPath(workspace.folderPath), readStatus)
      )
    } else {
      // Background work holds with Start, before any physical folder check.
      const blocked = await blockedWslDistroForPath(workspace.folderPath)
      if (blocked?.state === 'offline') {
        throw new WslBridgeOfflineError(blocked.distro, blocked.drive, blocked.driveProject)
      }
      if (blocked) {
        throw new Error(wslDistroHoldMessage(blocked.distro, blocked.state))
      }
      assertFolderWorkspacePathUsable(await readStatus())
    }
  }
  let launchPath = workspace.folderPath
  // Why: a linked Yunxiao requirement workspace launches inside its requirement
  // archive directory when that directory already exists locally.
  const requirementDirectory = getYunxiaoRequirementDirectory(
    workspace.folderPath,
    workspace.linkedTask?.provider === 'yunxiao' ? workspace.linkedTask.yunxiaoIdentifier : null
  )
  if (!connectionId && requirementDirectory && requirementDirectory !== workspace.folderPath) {
    try {
      const requirementDirectoryStats = await stat(requirementDirectory)
      if (requirementDirectoryStats.isDirectory()) {
        launchPath = requirementDirectory
      }
    } catch {
      launchPath = workspace.folderPath
    }
  }
  return {
    id: folderWorkspaceKey(workspace.id),
    path: launchPath,
    connectionId,
    repo: null,
    folderWorkspace: workspace
  }
}
