import type {
  RuntimeProjectGroupDependencies,
  FolderWorkspaceUpdates
} from './runtime-project-group-contract'
export type { RuntimeProjectGroupDependencies } from './runtime-project-group-contract'
import { getProjectGroupSubtreeIds } from '../../../shared/project/groups/project-groups'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { projectGroupHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { getEffectiveSetupRunPolicy } from '../../workspace-hooks/effective-hook-config'
import { getSetupConfig } from '../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import type { FolderWorkspaceCreateResult } from '../../../shared/folder-workspaces/folder-workspace-create'
import type { RuntimeGroupFolderCreateInput } from '../workspaces/creation/runtime-group-folder-setup'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type {
  ProjectGroup,
  ProjectGroupMutation,
  ProjectGroupUpdate
} from '../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  FolderWorkspacePathStatus,
  FolderWorkspacePathStatusRequest
} from '../../../shared/folder-workspaces/folder-workspace-path-status'
import {
  assertFolderWorkspacePathUsable,
  getFolderWorkspacePathStatus,
  getFolderWorkspacePathStatusForPath
} from '../../project-groups/folder-workspace-path-status'
import {
  runtimeVisibleFolderWorkspace,
  runtimeVisibleFolderWorkspaces,
  runtimeVisibleProjectGroups
} from '../workspaces/catalog/runtime-visible-catalog'
import {
  assertUniqueIdWhenRequired,
  type FolderWorkspaceMutationOptions
} from './folder-workspace-unique-id-mutation'
import type {
  deleteFolderWorkspaceRow,
  FolderWorkspaceDeleteOptions
} from './folder-workspace-deletion'
import { createFolderWorkspaceRow } from './folder-workspace-creation'
import {
  assertWslMoveRepoWritable,
  isLocalWslMoveRow,
  shouldDropWslMoveProjectUpdate
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { assertWslMoveProjectGroupsDeletable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-project-group-fence'

export class RuntimeProjectGroupController {
  constructor(private readonly deps: RuntimeProjectGroupDependencies) {}

  listGroups(): ProjectGroup[] {
    return this.deps.getStore()?.getProjectGroups() ?? []
  }

  listFolderWorkspaces(): FolderWorkspace[] {
    return this.deps.getStore()?.getFolderWorkspaces() ?? []
  }

  /** What a client may list; `listGroups`/`listFolderWorkspaces` keep the full store. */
  listVisibleGroups(): ProjectGroup[] {
    return runtimeVisibleProjectGroups(this.deps.getStore())
  }

  listVisibleFolderWorkspaces(): FolderWorkspace[] {
    return runtimeVisibleFolderWorkspaces(this.deps.getStore())
  }

  getVisibleFolderWorkspace(folderWorkspaceId: string): FolderWorkspace | null {
    return runtimeVisibleFolderWorkspace(this.deps.getStore(), folderWorkspaceId)
  }

  async checkGroupHooks(groupId: string, options: { background?: boolean } = {}) {
    const group = this.listGroups().find((entry) => entry.id === groupId)
    const owner = group && projectGroupHookOwner(group)
    if (!owner) {
      throw new Error('folder_workspace_project_group_not_found')
    }
    const { RuntimeRepositoryHooksCommands } = await import('./runtime-repository-hooks-commands')
    const checked = await new RuntimeRepositoryHooksCommands({
      resolveRepo: async () => owner,
      readCreateSourceHooks: async () => undefined
    }).checkRepoHooks(groupId, options)
    return {
      ...checked,
      hookSettings: owner.hookSettings,
      setupRunPolicy: getEffectiveSetupRunPolicy(owner),
      setupConfig: getSetupConfig(owner, checked.hooks)
    }
  }

  async createGroup(input: {
    name: string
    parentPath?: string | null
    connectionId?: string | null
    parentGroupId?: string | null
    createdFrom?: ProjectGroup['createdFrom']
  }): Promise<ProjectGroup> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const group = store.createProjectGroup({
      name: input.name,
      parentPath: input.parentPath ?? null,
      connectionId: input.connectionId ?? null,
      parentGroupId: input.parentGroupId ?? null,
      createdFrom: input.createdFrom ?? 'manual'
    })
    this.deps.notifyReposChanged()
    return group
  }

  async updateGroup(groupId: string, updates: ProjectGroupUpdate): Promise<ProjectGroup | null> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const updated = store.updateProjectGroup(groupId, updates)
    if (updated) {
      this.deps.notifyReposChanged()
    }
    return updated
  }

  /** Refuses while a live worker still belongs to one of the folders that go with the group. */
  assertGroupHasNoLiveChildWorker(groupId: string): void {
    const deleted = getProjectGroupSubtreeIds(this.listGroups(), groupId)
    const ids = this.listFolderWorkspaces()
      .filter((folder) => deleted.has(folder.projectGroupId))
      .map((folder) => folderWorkspaceKey(folder.id))
    if (ids.length > 0) {
      this.deps.assertNoLiveChildWorker(ids)
    }
  }

  /** Refuses while a listed workspace would go with the group without its own delete stopping its agents. */
  assertGroupWorkspacesDeleted(groupId: string): void {
    if (this.workspacesRemovedWithGroup(groupId).length > 0) {
      throw new Error('A workspace was added to this group while it was being deleted.')
    }
  }

  /** One made for a project stays with its project. */
  private workspacesRemovedWithGroup(groupId: string): FolderWorkspace[] {
    const deleted = getProjectGroupSubtreeIds(this.listGroups(), groupId)
    return this.listVisibleFolderWorkspaces().filter(
      (folder) => !folder.projectId && deleted.has(folder.projectGroupId)
    )
  }

  async deleteGroup(
    groupId: string,
    options: { workspacesDeletedFirst?: boolean } = {}
  ): Promise<{ deleted: boolean }> {
    if (options.workspacesDeletedFirst) {
      this.assertGroupWorkspacesDeleted(groupId)
    }
    this.assertGroupHasNoLiveChildWorker(groupId)
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const deleted = store.deleteProjectGroup(groupId)
    if (deleted) {
      this.deps.notifyReposChanged()
    }
    return { deleted }
  }

  async updateGroups(mutations: readonly ProjectGroupMutation[]): Promise<ProjectGroup[] | null> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const updated = store.updateProjectGroups(mutations)
    if (updated?.length) {
      this.deps.notifyReposChanged()
    }
    return updated
  }

  async moveProject(
    repoSelector: string,
    groupId: string | null,
    order?: number,
    connectionId?: string | null
  ): Promise<Repo> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const repo = await this.deps.resolveRepo(repoSelector, connectionId)
    assertWslMoveRepoWritable(store, repo)
    const moved = store.moveProjectToGroup(repo, groupId, order)
    if (!moved) {
      throw new Error('repo_not_found')
    }
    this.deps.notifyReposChanged()
    return moved
  }

  async createFolderWorkspace(
    input: RuntimeGroupFolderCreateInput
  ): Promise<FolderWorkspaceCreateResult> {
    return createFolderWorkspaceRow(this.deps, input)
  }

  async getFolderPathStatus(
    request: FolderWorkspacePathStatusRequest
  ): Promise<FolderWorkspacePathStatus> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    return getFolderWorkspacePathStatus(store, request)
  }

  async updateFolderWorkspace(
    folderWorkspaceId: string,
    updates: FolderWorkspaceUpdates,
    options: FolderWorkspaceMutationOptions = {}
  ): Promise<FolderWorkspace | null> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    assertUniqueIdWhenRequired(store, folderWorkspaceId, options)
    const existing = store.getFolderWorkspaces().find((entry) => entry.id === folderWorkspaceId)
    if (
      existing &&
      isLocalWslMoveRow(existing) &&
      shouldDropWslMoveProjectUpdate(store, { folderWorkspaceId }, updates)
    ) {
      return existing
    }
    if (typeof updates.folderPath === 'string' && updates.folderPath.trim().length > 0) {
      const workspace = store.getFolderWorkspaces().find((entry) => entry.id === folderWorkspaceId)
      if (!workspace) {
        return null
      }
      const projectGroups = store.getProjectGroups()
      const status = await getFolderWorkspacePathStatusForPath({
        folderPath: updates.folderPath,
        projectGroupId: workspace.projectGroupId,
        connectionId:
          workspace.connectionId ??
          projectGroups.find((entry) => entry.id === workspace.projectGroupId)?.connectionId ??
          null,
        projectGroups,
        repos: store.getRepos()
      })
      assertFolderWorkspacePathUsable(status)
      // The path check awaited; a twin added meanwhile must not receive this update.
      assertUniqueIdWhenRequired(store, folderWorkspaceId, options)
    }
    const updated = store.updateFolderWorkspace(folderWorkspaceId, updates)
    if (updated) {
      this.deps.notifyReposChanged()
    }
    return updated
  }

  async deleteFolderWorkspace(
    folderWorkspaceId: string,
    options: FolderWorkspaceDeleteOptions = {}
  ): ReturnType<typeof deleteFolderWorkspaceRow> {
    const { deletingGroupId } = options
    if (deletingGroupId) {
      this.assertGroupHasNoLiveChildWorker(deletingGroupId)
    }
    const { deleteFolderWorkspaceRow: removeRow, refuseUnsavedFolderDrafts } =
      await import('./folder-workspace-deletion')
    const store = this.deps.getStore()
    if (deletingGroupId && store) {
      assertWslMoveProjectGroupsDeletable(
        { repos: store.getRepos(), folderWorkspaces: store.getFolderWorkspaces() },
        getProjectGroupSubtreeIds(this.listGroups(), deletingGroupId)
      )
      for (const { id } of this.workspacesRemovedWithGroup(deletingGroupId)) {
        refuseUnsavedFolderDrafts(store, id)
      }
    }
    return removeRow(this.deps, folderWorkspaceId, options)
  }
}
