import { shouldRunSetupForCreate } from '../../../workspace-hooks/effective-hook-config'
import { getEffectiveHooksAsync } from '../../../workspace-hooks/hooks'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  readDefaultBaseRefWithLocalGit,
  type LocalGitExecOptions
} from '../../../git/refs/resolution/repo-default-base-ref'
import { resolveWorktreeCreateBase } from '../../../workspaces/creation/worktree-create-base'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { RemoteTrackingBase } from '../../repositories/runtime-remote-fetch-controller'
import {
  hasLocalWorktreeBaseRef,
  isTrackingCandidateFallbackUsable
} from '../../../git/worktrees/creation/worktree-base-ref-probe'
import { resolveRuntimeSetupDecision } from './runtime-local-worktree-setup'
import { WorktreeCreateSetupChoiceRefusedError } from './worktree-create-setup-choice-refusal'

export async function assertRuntimeLocalSetupDecisionAllowed(
  repo: Repo,
  request: RuntimeManagedWorktreeCreateArgs
): Promise<void> {
  // Resolve ask setup before Git work; checking after add formerly orphaned refused worktrees.
  if ((await getEffectiveHooksAsync(repo))?.scripts.setup) {
    try {
      shouldRunSetupForCreate(repo, resolveRuntimeSetupDecision(request))
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'Setup decision required for this repository'
      ) {
        throw new WorktreeCreateSetupChoiceRefusedError(error.message, { cause: error })
      }
      throw error
    }
  }
}

export async function resolveRuntimeLocalCreateBaseBranch(args: {
  repo: Repo
  requestedBaseBranch: string | undefined
  repoWorktreeBaseRef: string | undefined
  gitExecOptions: Parameters<typeof readDefaultBaseRefWithLocalGit>[0]
  worktreeGitOptions: LocalGitExecOptions
  resolveRemoteTrackingBase: (
    path: string,
    base: string,
    options?: LocalGitExecOptions
  ) => Promise<RemoteTrackingBase | null>
  hasRemoteTrackingRef: (
    path: string,
    base: RemoteTrackingBase,
    options?: LocalGitExecOptions
  ) => Promise<boolean>
}): Promise<{ baseBranch: string | null; reusedTrackingBase: RemoteTrackingBase | undefined }> {
  const { repo, gitExecOptions, worktreeGitOptions } = args
  const resolvedTrackingBaseProbes = new Map<string, RemoteTrackingBase>()
  const baseBranch = await resolveWorktreeCreateBase({
    requestedBaseBranch: args.requestedBaseBranch,
    repoWorktreeBaseRef: args.repoWorktreeBaseRef,
    resolveDefaultBaseRef: () => readDefaultBaseRefWithLocalGit(gitExecOptions),
    explicitBaseHint: 'pass an explicit --base-branch',
    isBaseUsable: async (candidate) => {
      const remoteBase = await args.resolveRemoteTrackingBase(
        repo.path,
        candidate,
        worktreeGitOptions
      )
      if (remoteBase) {
        if (await args.hasRemoteTrackingRef(repo.path, remoteBase, worktreeGitOptions)) {
          // Only cache positive tracking hits so transient misses never suppress a refresh.
          resolvedTrackingBaseProbes.set(candidate, remoteBase)
          return true
        }
        return isTrackingCandidateFallbackUsable(
          repo.path,
          candidate,
          remoteBase.ref,
          worktreeGitOptions
        )
      }
      return hasLocalWorktreeBaseRef(repo.path, candidate, worktreeGitOptions)
    }
  })
  return {
    baseBranch,
    reusedTrackingBase: baseBranch ? resolvedTrackingBaseProbes.get(baseBranch) : undefined
  }
}
