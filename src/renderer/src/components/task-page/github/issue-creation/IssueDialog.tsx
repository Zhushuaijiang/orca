import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'
import { useRef, useState } from 'react'
import { getGitHubRuntimeRepoId } from '@/lib/work-items/github/github-source-runtime-context'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { useTranslate } from '@/i18n/use-translate'
import { sameGitHubOwnerRepo } from '@/components/github/IssueSourceIndicator'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import IssueSourceSelector from '@/components/github/IssueSourceSelector'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { resolveUserRepoSwitchReset } from '@/components/task-page/task-page-new-issue-draft'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import { Input } from '@/components/ui/input'
import { GitHubMarkdownComposer } from '@/components/github/GitHubMarkdownComposer'
import { GitHubIssueLabelSelector, GitHubIssueAssigneeSelector } from './IssueSelectors'
import { IssueDialogYunxiaoOptions } from './IssueDialogYunxiaoOptions'
import { Button } from '@/components/ui/button'
import { LoaderCircle } from 'lucide-react'
import { getNewIssueProviderLabel, type NewIssueProvider } from './use-task-page-github-issue-draft'

function isNewIssueProvider(value: string): value is NewIssueProvider {
  return value === 'github' || value === 'gitlab' || value === 'yunxiao'
}

export function TaskPageGitHubIssueDialog({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    setIssueSourcePreference,
    submitShortcutLabel,
    selectedRepos,
    githubSourceDisplayState,
    newIssueOpen,
    setNewIssueOpen,
    newIssueTitle,
    setNewIssueTitle,
    newIssueBody,
    setNewIssueBody,
    newIssueLabels,
    setNewIssueLabels,
    newIssueAssignees,
    setNewIssueAssignees,
    newIssueSubmitting,
    newIssueRepoId,
    setNewIssueRepoId,
    newIssueTargetRepo,
    newIssueRuntimeTarget,
    newIssueSourceContext,
    newIssueRepoLabels,
    newIssueRepoAssignees,
    newIssueProvider,
    setNewIssueProvider,
    newIssueWorkspaceRepo,
    newIssueLinkYunxiao,
    setNewIssueLinkYunxiao,
    newIssueArchiveYunxiao,
    setNewIssueArchiveYunxiao,
    handleCreateNewIssue
  } = model
  const [uploading, setUploading] = useState(false)
  const uploadPending = useRef(false)
  const submit = () => {
    if (!uploadPending.current) {
      void handleCreateNewIssue()
    }
  }
  return (
    <Dialog
      open={newIssueOpen}
      onOpenChange={(open) => {
        if (!newIssueSubmitting) {
          setNewIssueOpen(open)
        }
      }}
    >
      <DialogContent
        className="sm:max-w-2xl"
        onKeyDown={(event) => {
          if (isScreenSubmitShortcut(event)) {
            event.preventDefault()
            submit()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {newIssueProvider === 'yunxiao'
              ? t('auto.components.TaskPage.7c80f6a313', 'New Yunxiao requirement')
              : t('auto.components.TaskPage.2fc21cc61c', 'New {{value0}} issue', {
                  value0: getNewIssueProviderLabel(newIssueProvider)
                })}
          </DialogTitle>
          {(() => {
            if (newIssueProvider === 'yunxiao') {
              return (
                <DialogDescription>
                  {t(
                    'auto.components.TaskPage.c57bf5f830',
                    'Submits through official Yunxiao MCP. After creation, Orca can archive it and dispatch it to the Yunxiao requirement skill.'
                  )}
                </DialogDescription>
              )
            }
            // Use the resolved slug as the source indicator, falling back to displayName.
            const entry = newIssueTargetRepo
              ? githubSourceDisplayState.find((s) =>
                  repoMatchesHostIdentity(newIssueTargetRepo, s.repoId, s.hostId)
                )
              : undefined
            const issuesSlug = entry?.sources?.issues
              ? `${entry.sources.issues.owner}/${entry.sources.issues.repo}`
              : null
            const target = issuesSlug ?? newIssueTargetRepo?.displayName
            if (
              newIssueProvider === 'gitlab' &&
              newIssueWorkspaceRepo &&
              newIssueTargetRepo &&
              newIssueWorkspaceRepo.id !== newIssueTargetRepo.id
            ) {
              return (
                <DialogDescription>
                  {t('auto.components.TaskPage.a4498dc284', 'Filing GitLab issue in')}{' '}
                  {target ??
                    t(
                      'auto.components.TaskPage.filingInThisRepository',
                      'Filing in this repository'
                    )}
                  {t('auto.components.TaskPage.c4e4b59344', ', code changes in')}{' '}
                  {newIssueWorkspaceRepo.displayName}
                </DialogDescription>
              )
            }
            return (
              <DialogDescription>
                {target
                  ? t('auto.components.TaskPage.filingInTarget', 'Filing in {{target}}', {
                      target
                    })
                  : t(
                      'auto.components.TaskPage.filingInThisRepository',
                      'Filing in this repository'
                    )}
              </DialogDescription>
            )
          })()}
          {(() => {
            if (newIssueProvider !== 'github') {
              return null
            }
            // Keep the fork target selector beside DialogDescription; its div cannot nest inside the description’s p.
            if (!newIssueTargetRepo) {
              return null
            }
            const entry = githubSourceDisplayState.find((s) =>
              repoMatchesHostIdentity(newIssueTargetRepo, s.repoId, s.hostId)
            )
            if (!entry || !entry.sources?.upstreamCandidate || !entry.sources?.originCandidate) {
              return null
            }
            if (
              sameGitHubOwnerRepo(entry.sources.originCandidate, entry.sources.upstreamCandidate)
            ) {
              return null
            }
            return (
              <div className="mt-1">
                <IssueSourceSelector
                  preference={newIssueTargetRepo.issueSourcePreference}
                  origin={entry.sources.originCandidate}
                  upstream={entry.sources.upstreamCandidate}
                  disabled={newIssueSubmitting}
                  // Why: composer only files issues, so the source tooltip is redundant here (kept on the Tasks header, which also lists PRs).
                  suppressTooltip
                  onChange={(next) => {
                    void setIssueSourcePreference(
                      newIssueTargetRepo.id,
                      newIssueTargetRepo.path,
                      next,
                      getRepoExecutionHostId(newIssueTargetRepo)
                    )
                  }}
                />
              </div>
            )
          })()}
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-[11px] font-medium text-muted-foreground">
              {t('auto.components.TaskPage.1d4de0491e', 'Target')}
            </label>
            <Select
              value={newIssueProvider}
              onValueChange={(value) => {
                if (!isNewIssueProvider(value)) {
                  return
                }
                setNewIssueProvider(value)
                setNewIssueLinkYunxiao(value === 'gitlab')
                if (value !== 'github') {
                  setNewIssueLabels([])
                  setNewIssueAssignees([])
                }
              }}
              disabled={newIssueSubmitting}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="github">
                  {t('auto.components.TaskPage.c7759fab5d', 'GitHub issue')}
                </SelectItem>
                <SelectItem value="gitlab">
                  {t('auto.components.TaskPage.3b86ec0b27', 'GitLab issue')}
                </SelectItem>
                <SelectItem value="yunxiao">
                  {t('auto.components.TaskPage.14cb2e282f', 'Yunxiao requirement')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          {newIssueProvider === 'gitlab' && newIssueWorkspaceRepo ? (
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t('auto.components.TaskPage.c5769a85fd', 'Code workspace')}
              </label>
              <div className="flex min-h-9 items-center justify-between gap-3 rounded-md border border-border/50 bg-muted/30 px-3 py-2 text-sm">
                <RepoBadgeLabel
                  name={newIssueWorkspaceRepo.displayName}
                  color={newIssueWorkspaceRepo.badgeColor}
                  repo={newIssueWorkspaceRepo}
                />
                {newIssueTargetRepo && newIssueWorkspaceRepo.id !== newIssueTargetRepo.id ? (
                  <span className="truncate text-xs text-muted-foreground">
                    {t(
                      'auto.components.TaskPage.7dd5845268',
                      'Used for code changes after creation'
                    )}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}
          {selectedRepos.length > 1 ? (
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t('auto.components.TaskPage.00022ec0ba', 'Project')}
              </label>
              <Select
                value={newIssueRepoId ?? undefined}
                onValueChange={(v) => {
                  // Why: repo-scoped labels/assignees can't survive a real repo switch, so clear them here (restore never routes through this handler).
                  setNewIssueRepoId(v)
                  const reset = resolveUserRepoSwitchReset()
                  setNewIssueLabels(reset.labels)
                  setNewIssueAssignees(reset.assignees)
                }}
                disabled={newIssueSubmitting}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {selectedRepos.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      <RepoBadgeLabel name={r.displayName} color={r.badgeColor} repo={r} />
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="flex flex-col gap-1">
            <label className="text-[11px] font-medium text-muted-foreground">
              {t('auto.components.TaskPage.16cba35bee', 'Title')}
            </label>
            <Input
              autoFocus
              value={newIssueTitle}
              onChange={(e) => setNewIssueTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  submit()
                }
              }}
              placeholder={t('auto.components.TaskPage.578f730c16', 'Short summary')}
              disabled={newIssueSubmitting}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[11px] font-medium text-muted-foreground">
              {t('auto.components.TaskPage.7f3f7b4c18', 'Description (optional, markdown)')}
            </label>
            <GitHubMarkdownComposer
              key={newIssueTargetRepo?.id}
              imageUploadAddress={
                newIssueTargetRepo
                  ? {
                      runtime: newIssueRuntimeTarget ?? { kind: 'local' },
                      target: {
                        kind: 'repo',
                        repo: getGitHubRuntimeRepoId(newIssueSourceContext, newIssueTargetRepo.id),
                        source: 'issue'
                      }
                    }
                  : undefined
              }
              onImageUploadPendingChange={(pending) => {
                uploadPending.current = pending
                setUploading(pending)
              }}
              value={newIssueBody}
              onChange={setNewIssueBody}
              placeholder={t('auto.components.TaskPage.34d97ca682', "What's going on?")}
              disabled={newIssueSubmitting}
              minHeightClassName="min-h-40"
              onSubmitShortcut={submit}
            />
          </div>
          {newIssueProvider === 'github' ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <GitHubIssueLabelSelector
                labels={newIssueRepoLabels.data}
                selectedLabels={newIssueLabels}
                loading={newIssueRepoLabels.loading}
                error={newIssueRepoLabels.error}
                disabled={newIssueSubmitting || !newIssueTargetRepo}
                onChange={setNewIssueLabels}
              />
              <GitHubIssueAssigneeSelector
                assignees={newIssueRepoAssignees.data}
                selectedAssignees={newIssueAssignees}
                loading={newIssueRepoAssignees.loading}
                error={newIssueRepoAssignees.error}
                disabled={newIssueSubmitting || !newIssueTargetRepo}
                onChange={setNewIssueAssignees}
              />
            </div>
          ) : null}
          <IssueDialogYunxiaoOptions
            newIssueProvider={newIssueProvider}
            newIssueSubmitting={newIssueSubmitting}
            newIssueLinkYunxiao={newIssueLinkYunxiao}
            setNewIssueLinkYunxiao={setNewIssueLinkYunxiao}
            newIssueArchiveYunxiao={newIssueArchiveYunxiao}
            setNewIssueArchiveYunxiao={setNewIssueArchiveYunxiao}
          />
          <p className="text-[10px] text-muted-foreground">
            {t('auto.components.TaskPage.shortcutToSubmit', '{{shortcut}} to submit.', {
              shortcut: submitShortcutLabel
            })}
          </p>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => setNewIssueOpen(false)}
            disabled={newIssueSubmitting}
          >
            {t('auto.components.TaskPage.ff69a30681', 'Cancel')}
          </Button>
          <Button
            onClick={submit}
            disabled={
              !newIssueTargetRepo || !newIssueTitle.trim() || newIssueSubmitting || uploading
            }
          >
            {newIssueSubmitting ? (
              <>
                <LoaderCircle className="size-4 animate-spin" />
                {t('auto.components.TaskPage.8ff6fdc368', 'Creating…')}
              </>
            ) : newIssueProvider === 'yunxiao' ? (
              t('auto.components.TaskPage.56851d859e', 'Create requirement')
            ) : (
              t('auto.components.TaskPage.e15ba2d2eb', 'Create issue')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
