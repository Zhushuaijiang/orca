import { mkdir } from 'node:fs/promises'
import { readDfHisEnvironmentConfig } from '../../dfhis-environment/config'
import { getYunxiaoRequirementDirectory } from '../../dfhis-environment/terminal-env'
import {
  THREAD_HOME_REQUEST,
  UNNAMED_THREAD_HOME
} from '../../../shared/folder-workspaces/thread-home'
import { createThreadWorkspace, isThreadHomeAllocation } from './thread-home'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'
import type { FolderWorkspaceCreateResult } from '../../../shared/folder-workspaces/folder-workspace-create'
import type { RuntimeGroupFolderCreateInput } from '../workspaces/creation/runtime-group-folder-setup'
import { refuseWslHostWindowsDrivePath } from '../terminal/launch/wsl-host-windows-drive-guard'
import {
  folderWorkspacePathRefusal,
  getFolderWorkspacePathStatusForPath
} from '../../project-groups/folder-workspace-path-status'
import { offlineWslFolderRefusal } from '../../wsl/host-lifecycle/wsl-offline-project-admission'
import { FolderWorkspaceCreateRefusedError } from '../../project-groups/folder-workspace-create-refusal'

export async function createFolderWorkspaceRow(
  deps: RuntimeProjectGroupDependencies,
  input: RuntimeGroupFolderCreateInput
): Promise<FolderWorkspaceCreateResult> {
  // Every refusal below comes before the store write, so it proves nothing was created.
  const store = deps.getStore()
  if (!store) {
    throw new FolderWorkspaceCreateRefusedError('runtime_unavailable')
  }
  if (input.projectGroupId === THREAD_HOME_REQUEST) {
    if (!isThreadHomeAllocation(input)) {
      throw new FolderWorkspaceCreateRefusedError('invalid_thread_home_request')
    }
    // No signal: a dropped connection must not undo a thread whose reply the client can still ask for.
    return createThreadWorkspace(store, (thread) =>
      createFolderWorkspaceInGroup(deps, store, {
        ...thread,
        name: UNNAMED_THREAD_HOME,
        pendingFirstAgentMessageRename: true,
        agentLaunchMode: 'structured',
        setupDecision: 'skip',
        creatorProvenance: input.creatorProvenance
      })
    )
  }
  return createFolderWorkspaceInGroup(deps, store, input)
}

async function createFolderWorkspaceInGroup(
  deps: RuntimeProjectGroupDependencies,
  store: RuntimeStore,
  input: RuntimeGroupFolderCreateInput & { workspaceId?: string }
): Promise<FolderWorkspaceCreateResult> {
  const projectGroups = store.getProjectGroups()
  const group = projectGroups.find((entry) => entry.id === input.projectGroupId)
  const explicitFolderPath =
    typeof input.folderPath === 'string' && input.folderPath.trim().length > 0
      ? input.folderPath.trim()
      : null
  const connectionId = input.connectionId ?? group?.connectionId ?? null
  let folderPath = explicitFolderPath ?? group?.parentPath
  if (!group || !folderPath) {
    throw new FolderWorkspaceCreateRefusedError('folder_workspace_project_group_not_found')
  }
  if (!explicitFolderPath && input.linkedTask?.provider === 'yunxiao') {
    // Why: a linked Yunxiao requirement defaults its workspace into the requirement
    // archive tree so agents operate inside the archived evidence layout.
    const config = await readDfHisEnvironmentConfig()
    const archiveRoot = config.archiveWorkspacePath || group.parentPath
    const requirementDirectory = getYunxiaoRequirementDirectory(
      archiveRoot,
      input.linkedTask.yunxiaoIdentifier
    )
    if (requirementDirectory) {
      folderPath = requirementDirectory
      if (!connectionId) {
        await mkdir(folderPath, { recursive: true })
      }
    }
  }
  if (folderPath === input.folderPath) {
    // An explicit folder on a WSL host must not be a Windows drive; refused before any store write.
    await refuseWslHostWindowsDrivePath(folderPath)
  }
  const offlineRefusal = connectionId ? null : offlineWslFolderRefusal(folderPath)
  if (offlineRefusal) {
    throw new FolderWorkspaceCreateRefusedError(offlineRefusal)
  }
  const status = await getFolderWorkspacePathStatusForPath({
    folderPath,
    projectGroupId: group.id,
    connectionId,
    projectGroups,
    repos: store.getRepos()
  })
  const pathRefusal = folderWorkspacePathRefusal(status)
  if (pathRefusal) {
    throw new FolderWorkspaceCreateRefusedError(pathRefusal)
  }
  const { refuseGroupFolderWindowsOnlyAgent } =
    await import('../workspaces/creation/group-folder-agent-refusal')
  await refuseGroupFolderWindowsOnlyAgent(input, group, folderPath, store.getSettings())
  const { terminalImageViewerSupported: _viewer, ...createInput } = input
  const { createFolderWorkspaceWithPluginHooks } =
    await import('../../plugins/hooks/workspace-create-plugin-hook')
  const workspace = await createFolderWorkspaceWithPluginHooks(
    { ...createInput, folderPath, connectionId },
    (request) => {
      if (store !== deps.getStore()) {
        throw new FolderWorkspaceCreateRefusedError('runtime_unavailable')
      }
      return store.createFolderWorkspace({
        ...request,
        creatorProvenance: request.creatorProvenance ?? { kind: 'host' }
      })
    }
  )
  input.onWorkspaceCreated?.(`folder:${workspace.id}`)
  deps.notifyReposChanged()
  try {
    return (
      (await deps.finishFolderCreation?.(input, group, workspace)) ?? {
        folderWorkspace: workspace
      }
    )
  } catch (error) {
    console.warn('[hooks] group workspace startup failed:', error)
    return {
      folderWorkspace: workspace,
      warning: 'Setup or the agent could not start. Open the workspace and try again.'
    }
  }
}
