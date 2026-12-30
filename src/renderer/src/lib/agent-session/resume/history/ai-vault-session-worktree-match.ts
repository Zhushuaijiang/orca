import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  resolveAiVaultSessionWorktreeInfo as resolveSharedWorktreeInfo,
  type AiVaultSessionWorktreeInfo
} from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  resolveAiVaultSessionYunxiaoRequirementId,
  resolveWorktreeYunxiaoRequirementId
} from '@/lib/workspace-yunxiao-requirement'

export type AiVaultWorktreeRepos = readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[]

// Why: Yunxiao runs several workspaces on one path; the requirement id picks the right one.
function requirementMatchedWorktrees(
  session: AiVaultSession,
  worktrees: readonly Worktree[]
): readonly Worktree[] {
  const requirementId = resolveAiVaultSessionYunxiaoRequirementId(session)
  return requirementId
    ? worktrees.filter(
        (worktree) => resolveWorktreeYunxiaoRequirementId(worktree) === requirementId
      )
    : []
}

export function resolveRequirementPreferredInfo(args: {
  session: AiVaultSession
  repos?: AiVaultWorktreeRepos
  worktrees: readonly Worktree[]
  activeWorktreeId: string | null
  paneOwnerWorkspaceId?: string | null
}): AiVaultSessionWorktreeInfo | null {
  const preferred = requirementMatchedWorktrees(args.session, args.worktrees)
  if (preferred.length === 0) {
    return null
  }
  const info = resolveSharedWorktreeInfo({ ...args, worktrees: preferred })
  return info?.worktreeId ? info : null
}

export function resolveAiVaultSessionWorktreeInfo(args: {
  session: AiVaultSession
  repos?: AiVaultWorktreeRepos
  worktrees: readonly Worktree[]
  activeWorktreeId: string | null
  paneOwnerWorkspaceId?: string | null
}): AiVaultSessionWorktreeInfo | null {
  return resolveRequirementPreferredInfo(args) ?? resolveSharedWorktreeInfo(args)
}
