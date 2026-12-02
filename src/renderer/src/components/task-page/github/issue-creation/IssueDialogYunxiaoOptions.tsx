import React from 'react'
import { translate } from '@/i18n/i18n'
import { Checkbox } from '@/components/ui/checkbox'
import type { NewIssueProvider } from './use-task-page-github-issue-draft'

export function IssueDialogYunxiaoOptions({
  newIssueProvider,
  newIssueSubmitting,
  newIssueLinkYunxiao,
  setNewIssueLinkYunxiao,
  newIssueArchiveYunxiao,
  setNewIssueArchiveYunxiao
}: {
  newIssueProvider: NewIssueProvider
  newIssueSubmitting: boolean
  newIssueLinkYunxiao: boolean
  setNewIssueLinkYunxiao: (next: boolean) => void
  newIssueArchiveYunxiao: boolean
  setNewIssueArchiveYunxiao: (next: boolean) => void
}): React.JSX.Element | null {
  if (newIssueProvider === 'gitlab') {
    return (
      <div className="flex flex-col gap-2 rounded-md border border-border/50 bg-muted/30 px-3 py-2">
        <label className="flex items-center gap-2 text-xs text-foreground">
          <Checkbox
            checked={newIssueLinkYunxiao}
            disabled={newIssueSubmitting}
            onCheckedChange={(checked) => setNewIssueLinkYunxiao(checked === true)}
          />
          {translate(
            'auto.components.TaskPage.e65804f357',
            'Create and link a Yunxiao requirement'
          )}
        </label>
        {newIssueLinkYunxiao ? (
          <label className="flex items-center gap-2 pl-6 text-xs text-muted-foreground">
            <Checkbox
              checked={newIssueArchiveYunxiao}
              disabled={newIssueSubmitting}
              onCheckedChange={(checked) => setNewIssueArchiveYunxiao(checked === true)}
            />
            {translate(
              'auto.components.TaskPage.72c283c5e8',
              'Archive and dispatch to the Yunxiao requirement skill after creation'
            )}
          </label>
        ) : null}
      </div>
    )
  }
  if (newIssueProvider === 'yunxiao') {
    return (
      <label className="flex items-center gap-2 text-xs text-foreground">
        <Checkbox
          checked={newIssueArchiveYunxiao}
          disabled={newIssueSubmitting}
          onCheckedChange={(checked) => setNewIssueArchiveYunxiao(checked === true)}
        />
        {translate(
          'auto.components.TaskPage.72c283c5e8',
          'Archive and dispatch to the Yunxiao requirement skill after creation'
        )}
      </label>
    )
  }
  return null
}
