import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { getYunxiaoRequirementCompletionGate } from '../../../../shared/yunxiao-requirement-review-policy'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeStoredTaskSourceContext } from '../../../../shared/work-items/task-source-context'
import { normalizeWorkspaceLinkedItem } from '../../../../shared/workspace-attachments/workspace-linked-item'
import { isWorkspaceLinkedItemSourceContextMatch } from '../../../../shared/workspace-attachments/workspace-linked-item-source-context'
import { DEFAULT_WORKSPACE_STATUS_ID } from '../../../../shared/workspace/status/workspace-statuses'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type {
  MobileDiffReviewMutation,
  MobileDiffReviewState
} from '../../../../shared/file-review/diff-comment-types'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '../../../../shared/worktree/metadata/meta-persisted-defaults'
import { normalizeGitHubPRSuppressionUpdate } from '../../../../shared/worktree/hosted-review/github-pr-suppression'
import type { WorkspaceAttachmentMutation } from '../../../../shared/workspace-attachments/workspace-attachment-mutation'
import { normalizeWorkspaceAttachmentUpdate } from '../../../../shared/workspace-attachments/workspace-attachments'
import {
  applyDiffCommentWrite,
  type DiffCommentBaseMutation
} from '../../../../shared/file-review/diff-comment-mutation'

/** Create-time write only; never persisted. A create at a reused path replaces the old row. */
export type WorktreeMetaCreateMutation = {
  replaceExisting?: true
}

export type WorktreeMetaUpdateInput = Partial<WorktreeMeta> &
  WorkspaceAttachmentMutation &
  DiffCommentBaseMutation &
  MobileDiffReviewMutation &
  WorktreeMetaCreateMutation

type WorktreeMetaIdentity = {
  instanceId: string
  hostId: ExecutionHostId
}

// Use the serializer/loader default table so omitted fields rehydrate identically.
function createDefaultWorktreeMeta(): WorktreeMeta {
  return {
    ...WORKTREE_META_PERSISTED_DEFAULTS,
    instanceId: randomUUID(),
    displayName: '',
    comment: '',
    isUnread: false,
    sortOrder: Date.now(),
    lastActivityAt: 0,
    workspaceStatus: DEFAULT_WORKSPACE_STATUS_ID
  }
}

export function mergeWorktreeMetaForWrite(
  existing: WorktreeMeta | undefined,
  updates: WorktreeMetaUpdateInput,
  identity?: WorktreeMetaIdentity
): WorktreeMeta {
  const {
    diffCommentsBase: _diffCommentsBase,
    deliveredDiffCommentSnapshots,
    mobileDiffReviewFileKey,
    replaceExisting,
    ...metaUpdates
  } = updates
  const base = replaceExisting ? undefined : existing
  if (metaUpdates.diffComments !== undefined || deliveredDiffCommentSnapshots !== undefined) {
    metaUpdates.diffComments = applyDiffCommentWrite(base?.diffComments, updates)
  }
  if (mobileDiffReviewFileKey !== undefined && metaUpdates.mobileDiffReview) {
    metaUpdates.mobileDiffReview = mergeMobileDiffReviewFile(
      base?.mobileDiffReview,
      metaUpdates.mobileDiffReview,
      mobileDiffReviewFileKey
    )
  }
  const normalizedUpdates = normalizeWorkspaceAttachmentUpdate(base, metaUpdates)
  const updated = {
    ...(base ?? createDefaultWorktreeMeta()),
    // Yunxiao gate coerces last so it rules over the status the sanitized updates carry.
    ...coerceManualYunxiaoWorktreeCompletion(
      base,
      normalizeGitHubPRSuppressionUpdate(normalizedUpdates, base?.linkedPR)
    ),
    ...identity
  }
  const nextInstanceId = identity?.instanceId ?? metaUpdates.instanceId
  const rotatingInstance =
    Boolean(existing?.instanceId) &&
    Boolean(nextInstanceId) &&
    existing!.instanceId !== nextInstanceId
  for (const key of [
    'botOwner',
    'automationProvenance',
    'cliProvenance',
    'orchestrationProvenance'
  ] as const) {
    if (
      (rotatingInstance && metaUpdates[key] === undefined) ||
      (Object.hasOwn(metaUpdates, key) && metaUpdates[key] === undefined)
    ) {
      delete updated[key]
    }
  }
  updated.linkedWorkItem = normalizeWorkspaceLinkedItem(updated.linkedWorkItem)
  const sourceContext = normalizeStoredTaskSourceContext(updated.linkedTaskSourceContext)
  updated.linkedTaskSourceContext = isWorkspaceLinkedItemSourceContextMatch(
    updated.linkedWorkItem,
    sourceContext
  )
    ? sourceContext
    : null
  updated.instanceId ||= randomUUID()
  return updated
}

function mergeMobileDiffReviewFile(
  current: MobileDiffReviewState | undefined,
  requested: MobileDiffReviewState,
  key: string
): MobileDiffReviewState {
  const file = requested.files[key]
  return {
    version: 1,
    updatedAt: requested.updatedAt,
    completedAt: file.reviewedAt === undefined ? undefined : requested.completedAt,
    files: { ...current?.files, [key]: file }
  }
}

let identityStampDefaults: WorktreeMeta | undefined

/** True for the empty row a scan stamps to give a checkout an identity: nothing saved beyond instance, host and sort order. */
export function isIdentityStampWorktreeMeta(meta: WorktreeMeta): boolean {
  // Built once: a fresh write also mints a UUID, and only its field defaults are compared.
  identityStampDefaults ??= mergeWorktreeMetaForWrite(undefined, {})
  const fresh: Readonly<Record<string, unknown>> = identityStampDefaults
  return Object.entries(meta).every(
    ([key, value]) =>
      key === 'instanceId' ||
      key === 'hostId' ||
      key === 'sortOrder' ||
      value === undefined ||
      isDeepStrictEqual(value, fresh[key])
  )
}

/** A manual Yunxiao gate that has not passed blocks 'completed'; park the worktree in review with the blocker recorded. */
function coerceManualYunxiaoWorktreeCompletion(
  existing: WorktreeMeta | undefined,
  updates: Partial<WorktreeMeta>
): Partial<WorktreeMeta> {
  if (updates.workspaceStatus !== 'completed') {
    return updates
  }
  const gate = updates.yunxiaoRequirementGate ?? existing?.yunxiaoRequirementGate
  if (!gate) {
    return updates
  }
  const completionGate = getYunxiaoRequirementCompletionGate(gate.requirementContract)
  if (completionGate.ready) {
    return updates
  }
  return {
    ...updates,
    workspaceStatus: 'in-review',
    yunxiaoRequirementGate: {
      ...gate,
      lastCompletionBlocker: completionGate.gaps.join(' '),
      updatedAt: Date.now()
    }
  }
}
