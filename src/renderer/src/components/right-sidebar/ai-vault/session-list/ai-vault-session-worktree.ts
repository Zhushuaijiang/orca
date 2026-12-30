import { useMemo } from 'react'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { FloatingSessionOwnerWorkspace } from '@/lib/agent-session/resume/history/ai-vault-session-resume'
import {
  resolveRequirementPreferredInfo,
  type AiVaultWorktreeRepos
} from '@/lib/agent-session/resume/history/ai-vault-session-worktree-match'
import { createAiVaultSessionWorktreeResolver } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'

/** Git, then folder, then floating rows: the stable sort gives equal-path ties to the first. */
export function aiVaultSessionOwnerWorkspaces(
  worktrees: readonly Worktree[],
  folderWorkspaces: readonly FolderWorkspace[],
  floatingWorkspace: FloatingSessionOwnerWorkspace | null
): readonly Worktree[] {
  return folderWorkspaces.length === 0 && !floatingWorkspace
    ? worktrees
    : [
        ...worktrees,
        ...folderWorkspaces.map(folderWorkspaceToWorktree),
        ...(floatingWorkspace ? [floatingWorkspace] : [])
      ]
}

export function useAiVaultSessionOwnerWorkspaces(
  worktrees: readonly Worktree[],
  {
    folderWorkspaces,
    floatingWorkspace = null
  }: {
    folderWorkspaces: readonly FolderWorkspace[]
    floatingWorkspace?: FloatingSessionOwnerWorkspace | null
  }
): readonly Worktree[] {
  return useMemo(
    () => aiVaultSessionOwnerWorkspaces(worktrees, folderWorkspaces, floatingWorkspace),
    [floatingWorkspace, folderWorkspaces, worktrees]
  )
}

export function useAiVaultSessionWorktreeResolver({
  repos = [],
  worktrees
}: {
  repos?: AiVaultWorktreeRepos
  worktrees: readonly Worktree[]
}): ReturnType<typeof createAiVaultSessionWorktreeResolver> {
  return useMemo(() => {
    const sharedResolve = createAiVaultSessionWorktreeResolver({ repos, worktrees })
    return (session, paneOwnerWorkspaceId = null) =>
      resolveRequirementPreferredInfo({
        session,
        repos,
        worktrees,
        activeWorktreeId: null,
        paneOwnerWorkspaceId
      }) ?? sharedResolve(session, paneOwnerWorkspaceId)
  }, [repos, worktrees])
}
