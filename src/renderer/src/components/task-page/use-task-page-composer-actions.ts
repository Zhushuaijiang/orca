import type { TaskPageJiraListEffectsModel } from './jira/listing/use-task-page-jira-list-effects'
import { useCallback } from 'react'
import type { LinearIssue } from '../../../../shared/linear/issue-types'
import type { LinearWorkspaceSelection } from '../../../../shared/linear/workspace-types'
import { buildLinearWorkspaceSource } from '../../../../shared/new-workspace/workspace-source'
import { getLinearIssueWorkspaceName } from '../../../../shared/workspace/naming/workspace-name'
import { useAppStore } from '@/store'
import { openLinearIssueWorkspaceOrStart } from '@/lib/work-items/linear/linear-issue-workspace-open'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { shouldHideTaskPageListChrome } from './task-page-list-chrome-visibility'
import { useTaskPageGitLabFilesDialog } from '../use-task-page-gitlab-files-dialog'
import { useTaskPageJiraComposerActions } from './use-task-page-jira-composer-actions'
import { useTaskPageYunxiaoActions } from '../use-task-page-yunxiao-actions'
import { resolveNewIssueOpenSeed } from './task-page-new-issue-draft'
export function useTaskPageComposerActions(model: TaskPageJiraListEffectsModel) {
  const {
    setTaskResumeState,
    openModal,
    updateSettings,
    selectLinearWorkspace,
    listLinearTeams,
    checkLinearConnection,
    selectedLinearWorkspaceId,
    taskSource,
    linearTaskSourceContext,
    gitlabDialogItem,
    dialogWorkItem,
    selectedLinearIssue,
    clearSelectedLinearIssue,
    selectedJiraIssue,
    linearMode,
    setLinearIssues,
    setLinearLoading,
    setLinearError,
    setLinearRefreshNonce,
    setLinearProjectsResult,
    setLinearProjectsError,
    selectedLinearProject,
    setSelectedLinearProject,
    setSelectedLinearProjectDetail,
    setLinearProjectDetailError,
    setLinearProjectTab,
    setLinearProjectIssuesResult,
    setLinearCustomViewsResult,
    setLinearCustomViewsError,
    selectedLinearCustomView,
    setSelectedLinearCustomView,
    setLinearProjectParentView,
    setLinearCustomViewIssuesResult,
    setLinearCustomViewProjectsResult,
    setLinearCustomViewContentsError,
    linearContextResumeAttemptedRef,
    setAvailableTeams,
    setLinearTeamRefreshNonce,
    setLinearTeamSelection,
    eligibleRepos,
    selectedRepos,
    primaryRepo,
    yunxiaoTaskSourceContext,
    setNewIssueOpen,
    setNewIssueTitle,
    setNewIssueBody,
    setNewIssueLabels,
    setNewIssueAssignees,
    setNewIssueRepoId,
    setNewIssueProvider,
    setNewIssueLinkYunxiao,
    setNewIssueArchiveYunxiao
  } = model
  // Linear string IDs need the provider-generic numeric placeholder 0.
  const openComposerForLinearItem = useCallback(
    (issue: LinearIssue): void => {
      const linkedWorkItem = buildLinearWorkspaceSource(issue)
      openModal('new-workspace-composer', {
        linkedWorkItem,
        taskSourceContext: linearTaskSourceContext,
        prefilledName: getLinearIssueWorkspaceName(issue),
        telemetrySource: 'sidebar'
      })
    },
    [linearTaskSourceContext, openModal]
  )
  const handleUseLinearItem = useCallback(
    (issue: LinearIssue): void => {
      // Open the prefilled dialog so name, agent and setup still receive user confirmation.
      useAppStore.getState().recordFeatureInteraction('linear-tasks')
      openComposerForLinearItem(issue)
    },
    [openComposerForLinearItem]
  )
  const handleOpenOrUseLinearItem = useCallback(
    (issue: LinearIssue): void => {
      if (openLinearIssueWorkspaceOrStart(issue, () => handleUseLinearItem(issue)) === 'opened') {
        useAppStore.getState().recordFeatureInteraction('linear-tasks')
      }
    },
    [handleUseLinearItem]
  )
  const handleLinearWorkspaceChange = useCallback(
    (workspaceId: LinearWorkspaceSelection): void => {
      clearSelectedLinearIssue()
      setSelectedLinearProject(null)
      setSelectedLinearProjectDetail(null)
      setSelectedLinearCustomView(null)
      setLinearProjectParentView(null)
      setLinearProjectTab('overview')
      setLinearProjectsResult({
        items: []
      })
      setLinearCustomViewsResult({
        items: []
      })
      setLinearProjectIssuesResult({
        items: []
      })
      setLinearCustomViewIssuesResult({
        items: []
      })
      setLinearCustomViewProjectsResult({
        items: []
      })
      setLinearProjectDetailError(null)
      setLinearProjectsError(null)
      setLinearCustomViewsError(null)
      setLinearCustomViewContentsError(null)
      setTaskResumeState({
        linearMode,
        linearContext: undefined
      })
      linearContextResumeAttemptedRef.current = false
      setLinearIssues([])
      setLinearError(null)
      setLinearLoading(true)
      void selectLinearWorkspace(workspaceId)
        .then(() => {
          setLinearTeamRefreshNonce((n) => n + 1)
        })
        .catch(() => {
          setLinearLoading(false)
          toast.error(
            translate('auto.components.TaskPage.d0d570b306', 'Failed to switch Linear workspace.')
          )
        })
    },
    [
      clearSelectedLinearIssue,
      linearMode,
      selectLinearWorkspace,
      setTaskResumeState,
      linearContextResumeAttemptedRef,
      setSelectedLinearProjectDetail,
      setLinearProjectTab,
      setLinearProjectsError,
      setLinearProjectsResult,
      setLinearCustomViewIssuesResult,
      setLinearCustomViewsError,
      setSelectedLinearProject,
      setSelectedLinearCustomView,
      setLinearTeamRefreshNonce,
      setLinearProjectParentView,
      setLinearProjectIssuesResult,
      setLinearCustomViewsResult,
      setLinearCustomViewProjectsResult,
      setLinearError,
      setLinearLoading,
      setLinearProjectDetailError,
      setLinearCustomViewContentsError,
      setLinearIssues
    ]
  )
  const handleLinearTeamSelectionChange = useCallback(
    (next: ReadonlySet<string>, persisted: string[] | null): void => {
      setLinearTeamSelection(new Set(next))
      void updateSettings({
        defaultLinearTeamSelection: persisted
      }).catch(() => {
        toast.error(
          translate('auto.components.TaskPage.3f594861a5', 'Failed to save team selection.')
        )
      })
    },
    [updateSettings, setLinearTeamSelection]
  )
  const handleLinearScopeOpen = useCallback((): void => {
    void checkLinearConnection(true)
    void listLinearTeams(selectedLinearWorkspaceId, {
      force: true
    })
      .then((teams) => {
        setAvailableTeams(teams)
      })
      .catch(() => {
        console.warn('[TaskPage] Failed to refresh Linear teams')
      })
  }, [checkLinearConnection, listLinearTeams, selectedLinearWorkspaceId, setAvailableTeams])
  const handleLinearAccessConnected = useCallback((): void => {
    setLinearTeamRefreshNonce((n) => n + 1)
    setLinearRefreshNonce((n) => n + 1)
  }, [setLinearTeamRefreshNonce, setLinearRefreshNonce])
  const { openComposerForJiraItem, handleUseJiraItem } = useTaskPageJiraComposerActions(model)
  const taskPageListChromeHidden = shouldHideTaskPageListChrome({
    taskSource,
    hasGitHubDetail: Boolean(dialogWorkItem),
    hasGitLabDetail: Boolean(gitlabDialogItem),
    hasJiraDetail: Boolean(selectedJiraIssue),
    hasLinearIssueDetail: Boolean(selectedLinearIssue),
    hasLinearProjectContext: Boolean(selectedLinearProject),
    hasLinearViewContext: Boolean(selectedLinearCustomView)
  })
  const { handleUseYunxiaoItem, openComposerForCodeMerge } = useTaskPageYunxiaoActions({
    eligibleRepos,
    selectedRepos,
    openModal,
    yunxiaoTaskSourceContext
  })
  const {
    gitlabFilesDialogItem,
    setGitlabFilesDialogItem,
    gitlabFilesDialogRepo,
    gitlabFilesDialogSourceContext
  } = useTaskPageGitLabFilesDialog({ selectedRepos, primaryRepo })
  const resetNewIssueProviderToGithub = useCallback((): void => {
    setNewIssueProvider('github')
    setNewIssueLinkYunxiao(false)
  }, [setNewIssueProvider, setNewIssueLinkYunxiao])
  const onCreateGitLabIssue = useCallback((): void => {
    // Why: same draft-recovery seeding as the GitHub plus button, but the dialog opens pre-switched to the GitLab provider.
    const seed = resolveNewIssueOpenSeed({
      draft: useAppStore.getState().newIssueDraft,
      selectedRepoIds: selectedRepos.map((r) => r.id),
      issueSourceForRepo: () => 'origin'
    })
    setNewIssueTitle(seed.title)
    setNewIssueBody(seed.body)
    setNewIssueLabels([])
    setNewIssueAssignees([])
    setNewIssueRepoId(seed.repoId)
    setNewIssueProvider('gitlab')
    setNewIssueLinkYunxiao(true)
    setNewIssueArchiveYunxiao(true)
    setNewIssueOpen(true)
  }, [
    selectedRepos,
    setNewIssueArchiveYunxiao,
    setNewIssueAssignees,
    setNewIssueBody,
    setNewIssueLabels,
    setNewIssueLinkYunxiao,
    setNewIssueOpen,
    setNewIssueProvider,
    setNewIssueRepoId,
    setNewIssueTitle
  ])
  return {
    ...model,
    openComposerForLinearItem,
    handleUseLinearItem,
    handleOpenOrUseLinearItem,
    handleLinearWorkspaceChange,
    handleLinearTeamSelectionChange,
    handleLinearScopeOpen,
    handleLinearAccessConnected,
    openComposerForJiraItem,
    handleUseJiraItem,
    taskPageListChromeHidden,
    handleUseYunxiaoItem,
    openComposerForCodeMerge,
    gitlabFilesDialogItem,
    setGitlabFilesDialogItem,
    onOpenFiles: setGitlabFilesDialogItem,
    gitlabFilesDialogRepo,
    gitlabFilesDialogSourceContext,
    resetNewIssueProviderToGithub,
    onCreateGitLabIssue
  }
}
export type TaskPageComposerActionsModel = ReturnType<typeof useTaskPageComposerActions>
