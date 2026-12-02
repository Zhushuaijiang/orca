import { useTaskPageGitLabIssueCreation } from '@/components/use-task-page-gitlab-issue-creation'
import type { TaskPageWorkspaceActionsModel } from '../../use-task-page-workspace-actions'
import { useCallback } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
type TaskPageGitHubIssueCreationInput = Pick<
  TaskPageWorkspaceActionsModel,
  | 'setTaskRefreshNonce'
  | 'setDialogWorkItem'
  | 'openGitHubDetailPage'
  | 'handleUseWorkItem'
  | 'setNewIssueOpen'
  | 'newIssueTitle'
  | 'setNewIssueTitle'
  | 'newIssueBody'
  | 'setNewIssueBody'
  | 'newIssueLabels'
  | 'setNewIssueLabels'
  | 'newIssueAssignees'
  | 'setNewIssueAssignees'
  | 'newIssueSubmitting'
  | 'setNewIssueSubmitting'
  | 'setNewIssueDraft'
  | 'clearNewIssueDraft'
  | 'newIssueTargetRepo'
  | 'newIssueSourceContext'
  | 'newIssueRuntimeTarget'
  | 'newIssueProvider'
  | 'newIssueArchiveYunxiao'
>

export function useTaskPageGitHubIssueCreation<Model extends TaskPageGitHubIssueCreationInput>(
  model: Model
) {
  const {
    setTaskRefreshNonce,
    setDialogWorkItem,
    openGitHubDetailPage,
    setNewIssueOpen,
    newIssueTitle,
    setNewIssueTitle,
    newIssueBody,
    setNewIssueBody,
    newIssueLabels,
    setNewIssueLabels,
    newIssueAssignees,
    setNewIssueAssignees,
    newIssueProvider,
    newIssueArchiveYunxiao,
    newIssueSubmitting,
    setNewIssueSubmitting,
    setNewIssueDraft,
    clearNewIssueDraft,
    newIssueTargetRepo,
    newIssueSourceContext,
    newIssueRuntimeTarget
  } = model
  // SAFETY: composer callers pass the full workspace model; the narrow input type exists for hook tests.
  const handleCreateGitLabIssue = useTaskPageGitLabIssueCreation(
    model as unknown as TaskPageWorkspaceActionsModel
  )
  const handleCreateNewIssue = useCallback(async (): Promise<void> => {
    if (!newIssueTargetRepo && newIssueProvider !== 'yunxiao') {
      return
    }
    const title = newIssueTitle.trim()
    if (!title || newIssueSubmitting) {
      return
    }
    setNewIssueSubmitting(true)
    try {
      if (newIssueProvider === 'yunxiao') {
        const result = await window.api.yunxiao.createRequirement({
          title,
          description: newIssueBody,
          archiveAfterCreate: newIssueArchiveYunxiao
        })
        if (!result.ok) {
          toast.error(
            result.error ||
              translate(
                'auto.components.TaskPage.ae3894e891',
                'Failed to create Yunxiao requirement.'
              )
          )
          return
        }
        const identifier =
          result.workItemId ??
          translate('auto.components.TaskPage.14cb2e282f', 'Yunxiao requirement')
        const requirementUrl = result.url
        toast.success(
          translate('auto.components.TaskPage.633c9bd347', 'Created {{value0}}', {
            value0: identifier
          }),
          {
            description: result.archiveMessage
              ? translate(
                  'auto.components.TaskPage.f1a03a62c3',
                  'Archived and dispatched to the Yunxiao requirement skill.'
                )
              : undefined,
            action: requirementUrl
              ? {
                  label: translate('auto.components.TaskPage.9c57663908', 'View'),
                  onClick: () => openAppHttpLink(requirementUrl)
                }
              : undefined
          }
        )
        setNewIssueOpen(false)
        setNewIssueTitle('')
        setNewIssueBody('')
        setNewIssueLabels([])
        setNewIssueAssignees([])
        clearNewIssueDraft()
        return
      }
      if (newIssueProvider === 'gitlab') {
        await handleCreateGitLabIssue(title)
        return
      }
      if (!newIssueTargetRepo) {
        return
      }
      const sourceReady = await useAppStore
        .getState()
        .githubSourceCollections.awaitSave(newIssueTargetRepo)
      // Why: the awaited save's own toast already reports its failure; any other unsafe target is this press's.
      if (sourceReady === 'save-failed') {
        return
      }
      if (!sourceReady()) {
        toast.error(translate('auto.components.TaskPage.7437e340b4', 'Failed to create issue.'))
        return
      }
      const result = newIssueRuntimeTarget
        ? await callRuntimeRpc<Awaited<ReturnType<typeof window.api.gh.createIssue>>>(
            newIssueRuntimeTarget,
            'github.createIssue',
            {
              repo:
                newIssueSourceContext?.provider === 'github'
                  ? (newIssueSourceContext.repoId ?? newIssueTargetRepo.id)
                  : newIssueTargetRepo.id,
              title,
              body: newIssueBody,
              labels: newIssueLabels,
              assignees: newIssueAssignees.map((assignee) => assignee.login)
            },
            // Why: oversized-body recovery can need two 30s writes after GitHub rejects the initial create.
            {
              timeoutMs: 65_000
            }
          )
        : await window.api.gh.createIssue({
            repoPath: newIssueTargetRepo.path,
            repoId: newIssueTargetRepo.id,
            sourceContext: newIssueSourceContext,
            title,
            body: newIssueBody,
            labels: newIssueLabels,
            assignees: newIssueAssignees.map((assignee) => assignee.login)
          })
      if (!result.ok) {
        toast.error(
          codeHostErrorText(result) ||
            translate('auto.components.TaskPage.7437e340b4', 'Failed to create issue.')
        )
        return
      }
      const createdIssueToast = translate(
        'auto.components.TaskPage.3f9604efc7',
        'Opened issue #{{value0}}',
        {
          value0: result.number
        }
      )
      const createdIssueToastOptions = {
        action: result.url
          ? {
              label: translate('auto.components.TaskPage.9c57663908', 'View'),
              onClick: () => openAppHttpLink(result.url)
            }
          : undefined
      }
      if (result.bodySaveWarning) {
        toast.warning(createdIssueToast, {
          ...createdIssueToastOptions,
          description: result.bodySaveWarning
        })
      } else {
        toast.success(createdIssueToast, createdIssueToastOptions)
      }
      setNewIssueOpen(false)
      if (result.bodySaveWarning) {
        // Why: keep the unsaved body for recovery but clear the title so reopening can't one-click repeat the create.
        setNewIssueTitle('')
        setNewIssueDraft({
          title: ''
        })
      } else {
        setNewIssueTitle('')
        setNewIssueBody('')
        setNewIssueLabels([])
        setNewIssueAssignees([])
        clearNewIssueDraft()
      }
      setTaskRefreshNonce((current) => current + 1)

      // Open immediately from an optimistic stub, then refine it with the full work-item read.
      const stub: GitHubWorkItem = {
        id: `issue:${String(result.number)}`,
        repoId: newIssueTargetRepo.id,
        type: 'issue',
        number: result.number,
        title,
        state: 'open',
        url: result.url,
        labels: newIssueLabels,
        assignees: newIssueAssignees,
        updatedAt: new Date().toISOString(),
        author: null
      }
      openGitHubDetailPage(stub)
      setDialogWorkItem(stub)
      const stubRepoId = newIssueTargetRepo.id
      const fullIssuePromise = newIssueRuntimeTarget
        ? callRuntimeRpc<Awaited<ReturnType<typeof window.api.gh.workItem>>>(
            newIssueRuntimeTarget,
            'github.workItem',
            {
              repo:
                newIssueSourceContext?.provider === 'github'
                  ? (newIssueSourceContext.repoId ?? newIssueTargetRepo.id)
                  : newIssueTargetRepo.id,
              number: result.number,
              type: 'issue'
            },
            {
              timeoutMs: 30_000
            }
          )
        : window.api.gh.workItem({
            repoPath: newIssueTargetRepo.path,
            repoId: newIssueTargetRepo.id,
            sourceContext: newIssueSourceContext,
            number: result.number,
            type: 'issue'
          })
      void fullIssuePromise
        .then((full) => {
          const state = useAppStore.getState()
          if (
            full &&
            state.taskPageData.openGitHubWorkItem === stub &&
            state.githubTaskDrawerWorkItem === stub
          ) {
            // Why: cast through unknown — spreading the discriminated union loses the discriminant, so { ...full, repoId } won't typecheck.
            const withRepoId = {
              ...full,
              repoId: stubRepoId
            } as unknown as GitHubWorkItem
            setDialogWorkItem(withRepoId)
          }
        })
        .catch(() => {})
    } finally {
      setNewIssueSubmitting(false)
    }
  }, [
    newIssueBody,
    newIssueAssignees,
    newIssueLabels,
    newIssueRuntimeTarget,
    newIssueSourceContext,
    newIssueSubmitting,
    newIssueTargetRepo,
    newIssueTitle,
    openGitHubDetailPage,
    setDialogWorkItem,
    clearNewIssueDraft,
    setNewIssueDraft,
    setNewIssueTitle,
    setTaskRefreshNonce,
    setNewIssueSubmitting,
    setNewIssueOpen,
    setNewIssueBody,
    setNewIssueLabels,
    setNewIssueAssignees,
    newIssueProvider,
    newIssueArchiveYunxiao,
    handleCreateGitLabIssue
  ])
  const nextModel = model as typeof model & {
    handleCreateNewIssue: typeof handleCreateNewIssue
  }
  nextModel.handleCreateNewIssue = handleCreateNewIssue
  return nextModel
}
export type TaskPageGitHubIssueCreationModel = ReturnType<
  typeof useTaskPageGitHubIssueCreation<TaskPageWorkspaceActionsModel>
>
