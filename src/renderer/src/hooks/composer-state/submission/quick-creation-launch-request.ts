import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { useAppStore } from '@/store/index'
import { isWorkspaceStatusAllowedOnHost } from '@/store/workspaces/status/host-workspace-status-columns'
import type { QuickCreationExecutionInput } from '../composer-model'
import type { PendingSmartGitHubSubmitResolution } from '../linked-work-items/source-selection-decisions'
import {
  buildQuickCreationRequest,
  quickLaunchRoutes,
  type QuickSubmitOptions
} from './quick-creation-request'

// Startup planning loads on Create; a failed load reports like any create error.
const loadQuickStartupPlan = () =>
  loadChunkWithRetry(() => import('./quick-startup-plan'), {
    reloadKey: 'quick-startup-plan',
    canRecover: () => false
  })

type PreparedQuickSubmit = NonNullable<
  Awaited<ReturnType<QuickCreationExecutionInput['prepareQuickSubmit']>>
>

export type PrepareQuickCreationWorktreeRequestParams = Pick<
  QuickCreationExecutionInput,
  | 'createMultiple'
  | 'effectivePresetId'
  | 'ephemeralVmRecipes'
  | 'ephemeralVmsEnabled'
  | 'isSubmissionCancelled'
  | 'linkedGitLabIssue'
  | 'linkedGitLabMR'
  | 'normalizedSparseDirectories'
  | 'parentWorktreeId'
  | 'resolvedInitialWorkspaceStatus'
  | 'selectedEphemeralVmRecipeId'
  | 'selectedRepoAgentLaunchFact'
  | 'selectedRepoExecutionHostId'
  | 'selectedRepoIsGit'
  | 'selectedRepoIsRemote'
  | 'selectedRepoTarget'
  | 'selectedRepoStartupShell'
  | 'selectedWorkspaceTarget'
  | 'settings'
  | 'sparseEnabled'
  | 'taskSourceContext'
  | 'telemetrySource'
> & {
  prepared: PreparedQuickSubmit
  repoId: string
  smartGitHubResolution: PendingSmartGitHubSubmitResolution
  workspaceRunContext: WorktreeCreationRequest['workspaceRunContext']
  options?: QuickSubmitOptions
  memberBaseBranches?: WorktreeCreationRequest['memberBaseBranches']
  selectedGitMemberIds?: WorktreeCreationRequest['selectedGitMemberIds']
  quickPrompt: string
  quickDraftPrompt: string | null | undefined
}

export async function prepareQuickCreationWorktreeRequest({
  createMultiple,
  effectivePresetId,
  ephemeralVmRecipes,
  ephemeralVmsEnabled,
  isSubmissionCancelled,
  linkedGitLabIssue,
  linkedGitLabMR,
  normalizedSparseDirectories,
  parentWorktreeId,
  resolvedInitialWorkspaceStatus,
  selectedEphemeralVmRecipeId,
  selectedRepoAgentLaunchFact,
  selectedRepoExecutionHostId,
  selectedRepoIsGit,
  selectedRepoIsRemote,
  selectedRepoTarget,
  selectedRepoStartupShell,
  selectedWorkspaceTarget,
  settings,
  sparseEnabled,
  taskSourceContext,
  telemetrySource,
  prepared,
  repoId,
  smartGitHubResolution,
  workspaceRunContext,
  options,
  memberBaseBranches,
  selectedGitMemberIds,
  quickPrompt,
  quickDraftPrompt
}: PrepareQuickCreationWorktreeRequestParams): Promise<WorktreeCreationRequest | null> {
  const {
    submitLinkedWorkItem,
    agent,
    submitLinkedIssueNumber,
    submitLinkedPR,
    workspaceName,
    nameWasGenerated,
    nameIsAutoManaged,
    submitCompareBaseRef,
    submitPushTarget,
    effectiveSetupDecision,
    hookPreparation,
    linkedLinearIssue,
    linkedLinearIssueWorkspaceId,
    linkedLinearIssueOrganizationUrlKey,
    effectiveBranchNameOverride,
    branchIntent,
    submitBaseBranch,
    createDisplayName,
    pendingFirstAgentMessageRename,
    trimmedNote
  } = prepared

  let ephemeralVmRecipe: WorktreeCreationRequest['ephemeralVmRecipe']

  const activeEphemeralVmRecipeId = ephemeralVmsEnabled ? selectedEphemeralVmRecipeId : null

  if (activeEphemeralVmRecipeId && selectedWorkspaceTarget.status === 'ready') {
    const selectedRecipe = ephemeralVmRecipes.find(
      (recipe) => recipe.id === activeEphemeralVmRecipeId
    )
    ephemeralVmRecipe = {
      sourceRepoId: repoId,
      recipeId: activeEphemeralVmRecipeId,
      projectId: selectedWorkspaceTarget.target.projectId,
      ...(selectedRecipe?.checkoutMode ? { checkoutMode: selectedRecipe.checkoutMode } : {})
    }
  }

  const promptDelivery = quickDraftPrompt ? 'draft' : 'auto-submit'
  const launch = quickLaunchRoutes(useAppStore.getState(), {
    agent,
    choice: options?.launchChoice,
    workspace: {
      kind: selectedRepoIsGit ? 'git-worktree' : 'folder',
      repoId,
      executionHostId: ephemeralVmRecipe
        ? 'runtime:pending-ephemeral-vm'
        : (workspaceRunContext?.hostId ?? selectedRepoExecutionHostId ?? undefined)
    },
    prompt: quickDraftPrompt ?? quickPrompt,
    promptDelivery
  })

  const { prepareQuickComposerStartup } = await loadQuickStartupPlan()
  const quickStartup = await prepareQuickComposerStartup({
    agent,
    linkedWorkItem: submitLinkedWorkItem,
    note: trimmedNote,
    repoId,
    executionHostId: selectedRepoExecutionHostId,
    settings,
    launchHost: selectedRepoAgentLaunchFact,
    shell: selectedRepoStartupShell,
    isRemote: selectedRepoIsRemote,
    telemetrySource,
    route: launch.agentLaunchRoute,
    launchInputs: options?.launchInputs,
    legacyLaunchInputs: options?.legacyLaunchInputs,
    ephemeralVm: Boolean(ephemeralVmRecipe)
  })

  if (isSubmissionCancelled()) {
    return null
  }
  if (quickStartup.creationStartup) {
    quickStartup.creationStartup.onLegacyPreparationFailure = options?.onLegacyPreparationFailure
  }
  return buildQuickCreationRequest({
    repoId,
    ephemeralVmRecipe,
    indeterminateProgress:
      Boolean(activeEphemeralVmRecipeId) || selectedRepoTarget?.kind === 'environment',
    taskSourceContext,
    linkedWorkItem: submitLinkedWorkItem,
    workspaceRunContext,
    workspaceName,
    nameWasGenerated,
    displayName: createDisplayName,
    displayNameKind: createDisplayName ? (nameIsAutoManaged ? 'generated' : 'user') : undefined,
    selectedRepoIsGit,
    baseBranch: submitBaseBranch,
    memberBaseBranches,
    selectedGitMemberIds,
    compareBaseRef: submitCompareBaseRef,
    setupDecision: effectiveSetupDecision,
    sparseDirectories: selectedRepoIsGit && sparseEnabled ? normalizedSparseDirectories : null,
    sparsePresetId: effectivePresetId,
    telemetrySource,
    linkedIssue: submitLinkedIssueNumber,
    linkedPR: submitLinkedPR,
    pushTarget: submitPushTarget,
    agent,
    ...launch,
    launchInputs: options?.launchInputs,
    legacyLaunchInputs: options?.legacyLaunchInputs,
    creationStartup: quickStartup.creationStartup,
    linkedLinearIssue,
    linkedLinearIssueWorkspaceId,
    linkedLinearIssueOrganizationUrlKey,
    branchNameOverride: effectiveBranchNameOverride,
    branchIntent,
    parentWorktreeId,
    // A lane's host-only column applies only when creating on that host.
    workspaceStatus:
      resolvedInitialWorkspaceStatus &&
      isWorkspaceStatusAllowedOnHost(
        useAppStore.getState(),
        {
          hostId: workspaceRunContext?.hostId ?? selectedRepoExecutionHostId,
          runtimeOwnerEnvironmentId:
            selectedRepoTarget?.kind === 'environment' ? selectedRepoTarget.environmentId : null
        },
        resolvedInitialWorkspaceStatus
      )
        ? resolvedInitialWorkspaceStatus
        : undefined,
    linkedGitLabMR,
    linkedGitLabIssue,
    includeGitLabLinks: smartGitHubResolution.kind === 'none',
    startup: quickStartup.backendStartup,
    hookPreparation: ephemeralVmRecipe
      ? {
          ...hookPreparation,
          executionHostId: selectedRepoExecutionHostId ?? undefined,
          confirmVmRecipe: true
        }
      : hookPreparation,
    pendingFirstAgentMessageRename,
    note: trimmedNote,
    startupPlan: quickStartup.startupPlan,
    quickPrompt,
    launchDraftPrompt: quickDraftPrompt,
    promptDelivery,
    quickTelemetry: quickStartup.telemetry,
    suppressTerminalFocusOnCompletion: createMultiple,
    setupOnly: options?.setupOnly === true
  })
}
