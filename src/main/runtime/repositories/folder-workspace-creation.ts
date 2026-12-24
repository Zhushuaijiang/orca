import { mkdir } from 'node:fs/promises'
import { readDfHisEnvironmentConfig } from '../../dfhis-environment/config'
import { getYunxiaoRequirementDirectory } from '../../dfhis-environment/terminal-env'
import { THREAD_HOME_REQUEST } from '../../../shared/folder-workspaces/thread-home'
import { ensureThreadHome, isThreadHomeAllocation } from './thread-home'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'
import type { FolderWorkspaceCreateResult } from '../../../shared/folder-workspaces/folder-workspace-create'
import type { RuntimeGroupFolderCreateInput } from '../workspaces/creation/runtime-group-folder-setup'
import { refuseWslHostWindowsDrivePath } from '../terminal/launch/wsl-host-windows-drive-guard'
import {
  folderWorkspacePathRefusal,
  getFolderWorkspacePathStatusForPath
} from '../../project-groups/folder-workspace-path-status'
import { FolderWorkspaceCreateRefusedError } from '../../project-groups/folder-workspace-create-refusal'

export async function createFolderWorkspaceRow(
  deps: RuntimeProjectGroupDependencies,
  input: RuntimeGroupFolderCreateInput,
  createNested: (nextInput: RuntimeGroupFolderCreateInput) => Promise<FolderWorkspaceCreateResult>
): Promise<FolderWorkspaceCreateResult> {
  // Every refusal below comes before the store write, so it proves nothing was created.
  const store = deps.getStore()
  if (!store?.createFolderWorkspace) {
    throw new FolderWorkspaceCreateRefusedError('runtime_unavailable')
  }
  if (input.projectGroupId === THREAD_HOME_REQUEST) {
    if (!isThreadHomeAllocation(input)) {
      throw new FolderWorkspaceCreateRefusedError('invalid_thread_home_request')
    }
    return ensureThreadHome(store, (projectGroupId) =>
      createNested({
        projectGroupId,
        name: 'Home',
        agentLaunchMode: 'structured',
        setupDecision: 'skip',
        creatorProvenance: input.creatorProvenance
      })
    )
  }
  const createFolder = store.createFolderWorkspace.bind(store)
  const projectGroups = store.getProjectGroups?.() ?? []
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
  const { terminalImageViewerSupported: _viewer, ...createInput } = input
  const { createFolderWorkspaceWithPluginHooks } =
    await import('../../plugins/hooks/workspace-create-plugin-hook')
  const workspace = await createFolderWorkspaceWithPluginHooks(
    { ...createInput, folderPath, connectionId },
    (request) =>
      createFolder({
        ...request,
        creatorProvenance: request.creatorProvenance ?? { kind: 'host' }
      })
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
