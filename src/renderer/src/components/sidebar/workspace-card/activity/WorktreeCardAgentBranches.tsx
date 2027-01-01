import React, { useCallback } from 'react'
import { Collapse } from '@/components/ui/collapse'
import DashboardAgentRow from '@/components/dashboard/DashboardAgentRow'
import type { DashboardAgentRow as AgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { useTranslate } from '@/i18n/use-translate'
import { opensClaudeParentConversation } from '@/lib/agent-session/navigation/claude-agent-row-view'
import { cn } from '@/lib/class-names'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { AgentChildren } from '@/store/slices/agent-status/projection/agent-row-display-model'
import { useRowArchive } from '../../threads/unified/use-row-archive'
import { useAgentPresentation, useWorktreeAgentRow } from './useWorktreeAgentRows'
import { isAgentRowUnvisited } from './worktree-card-agent-ack-inputs'
import type { BranchContext } from './worktree-agent-branch-context'
import { WorktreeAgentSessionContextMenu } from './worktree-agent-session-context-menu'
import { shouldShowAgentSessionContextMenu } from './worktree-agent-session-resolution'
import { CompactAgentRow } from './worktree-card-compact-agent-row'
import { CompactAgentExpansion } from './worktree-card-compact-agents'
import { IdleChildAgentGroupRow } from './worktree-card-idle-child-agents'
import { ThreadAgentRow } from './worktree-card-thread-row'

export const AgentBranches = React.memo(function AgentBranches({
  keysToRender,
  context,
  timerActive,
  root = false
}: {
  keysToRender: readonly string[]
  context: BranchContext
  timerActive: boolean
  root?: boolean
}) {
  return (
    <>
      {keysToRender.map((key) => (
        <AgentBranch
          key={key}
          paneKey={key}
          context={context}
          timerActive={timerActive}
          root={root}
        />
      ))}
    </>
  )
})

const AgentBranch = React.memo(function AgentBranch({
  paneKey,
  context,
  timerActive,
  root
}: {
  paneKey: string
  context: BranchContext
  timerActive: boolean
  root: boolean
}) {
  const row = useWorktreeAgentRow(paneKey)
  const children = useAgentPresentation(
    `children\0${paneKey}`,
    useCallback((p) => p.display.children(paneKey), [paneKey])
  )
  const focusedDescendant = useAgentPresentation(
    `children\0${paneKey}`,
    useCallback(
      (p) => {
        const seen = new Set<string>()
        for (
          let key = context.focusedPaneKey;
          key && !seen.has(key);
          key = p.row(key)?.lineage?.parentPaneKey ?? null
        ) {
          if (key === paneKey) {
            return true
          }
          seen.add(key)
        }
        return false
      },
      [context.focusedPaneKey, paneKey]
    )
  )
  const acknowledgedAt = useAppStoreEntry('acknowledgedAgentsByPaneKey', paneKey) ?? 0
  const archive = useRowArchive(paneKey, Boolean(row?.entry.orchestration))
  const t = useTranslate()
  if (!row) {
    return null
  }
  const compact = context.agentActivityDisplayMode === 'compact',
    expanded = Boolean(context.targets) || context.expansion.expandedLineageParents.has(paneKey)
  const hasChildren = children.keys.length > 0,
    idleExpanded = context.expansion.expandedIdleChildGroups.has(paneKey)
  const target = context.targets
    ? (context.targets.get(paneKey) ?? {
        status: 'disabled' as const,
        disabledReason: t(
          'auto.components.sidebar.WorktreeCardAgents.agentUnavailable',
          'Agent is not available'
        )
      })
    : undefined
  const threads = root ? context.threads : undefined
  const common = {
    agent: row,
    showModel: context.showAgentModels,
    isUnvisited: isAgentRowUnvisited(row, acknowledgedAt),
    onActivate: context.onActivate,
    childAgentCount: hasChildren ? children.keys.length : undefined,
    childAgentsExpanded: expanded,
    collapsedChildAgentsState: hasChildren && !expanded ? children.signal : undefined,
    onToggleChildAgents:
      hasChildren && !context.targets ? () => context.toggleLineage(paneKey) : undefined,
    isFocusedPane: paneKey === context.focusedPaneKey || (!expanded && focusedDescendant),
    sendTargetStatus: target?.status,
    sendTargetDisabledReason: target?.disabledReason,
    onSendTargetClick: context.targets ? context.onSend : undefined
  }
  const childList = (
    <AgentBranchChildren
      row={row}
      childState={children}
      context={context}
      timerActive={timerActive && expanded}
      idleExpanded={idleExpanded}
    />
  )
  const parentConversationDescription = opensClaudeParentConversation(row)
    ? t('auto.lib.claudeAgentRowView.openParentConversation', 'Open parent conversation')
    : undefined
  const childBranches = compact ? (
    <CompactAgentExpansion expanded={expanded}>
      <div className="worktree-agent-lineage-children flex flex-col gap-0.5">{childList}</div>
    </CompactAgentExpansion>
  ) : (
    <Collapse open={expanded}>
      <div className="worktree-agent-lineage-children">{childList}</div>
    </Collapse>
  )
  const agentRow = threads ? (
    <ThreadAgentRow
      {...common}
      look={threads}
      // The row stands for its sub-agents too, as the folder's card did.
      isFocusedPane={paneKey === context.focusedPaneKey || focusedDescendant}
      parentConversationDescription={parentConversationDescription}
      onArchive={archive.onArchive}
      archiveRunning={archive.dismissAs === 'running'}
    />
  ) : compact ? (
    <CompactAgentRow
      {...common}
      parentConversationDescription={parentConversationDescription}
      cacheTimerActive={timerActive}
      onArchive={archive.onArchive}
      archiveRunning={archive.dismissAs === 'running'}
    />
  ) : (
    <DashboardAgentRow
      {...common}
      now={context.now}
      onDismiss={archive.onArchive ?? context.onDismiss}
      dismissAs={
        archive.dismissAs === 'dismiss' && paneKey === context.homePaneKey
          ? 'none'
          : archive.dismissAs
      }
      stateDotSize="sm"
      hideExpand
      hideLineageConnectors
    />
  )
  return (
    <div className={threads ? 'min-w-0' : compact ? cn('min-w-0', root && 'ms-2') : undefined}>
      {!threads && shouldShowAgentSessionContextMenu(row) ? (
        <WorktreeAgentSessionContextMenu
          agent={row}
          worktreeId={context.worktreeId}
          onActivate={context.onActivate}
        >
          {agentRow}
        </WorktreeAgentSessionContextMenu>
      ) : (
        agentRow
      )}
      {hasChildren ? (
        threads ? (
          <div className="ps-5 pe-1">
            <div data-compact-agent-list={compact || undefined}>{childBranches}</div>
          </div>
        ) : (
          childBranches
        )
      ) : null}
    </div>
  )
})

const AgentBranchChildren = React.memo(
  function AgentBranchChildren({
    row,
    childState: children,
    context,
    timerActive,
    idleExpanded
  }: {
    row: AgentRow
    childState: AgentChildren
    context: BranchContext
    timerActive: boolean
    idleExpanded: boolean
  }) {
    const compact = context.agentActivityDisplayMode === 'compact',
      active = context.targets ? children.keys : children.active,
      idle = context.targets ? [] : children.idle
    return (
      <>
        <AgentBranches keysToRender={active} context={context} timerActive={timerActive} />
        {idle.length > 0 ? (
          <>
            <IdleChildAgentGroupRow
              count={idle.length}
              expanded={idleExpanded}
              onToggle={() => context.toggleIdle(row.paneKey)}
              layout={compact ? 'compact' : 'full'}
              ariaLevel={(row.lineage?.depth ?? 0) + 2}
            />
            {compact ? (
              <CompactAgentExpansion expanded={idleExpanded}>
                <AgentBranches
                  keysToRender={idle}
                  context={context}
                  timerActive={timerActive && idleExpanded}
                />
              </CompactAgentExpansion>
            ) : (
              <Collapse open={idleExpanded}>
                <AgentBranches
                  keysToRender={idle}
                  context={context}
                  timerActive={timerActive && idleExpanded}
                />
              </Collapse>
            )}
          </>
        ) : null}
      </>
    )
  },
  (before, after) =>
    before.row.paneKey === after.row.paneKey &&
    before.row.lineage === after.row.lineage &&
    before.childState === after.childState &&
    before.context === after.context &&
    before.timerActive === after.timerActive &&
    before.idleExpanded === after.idleExpanded
)
