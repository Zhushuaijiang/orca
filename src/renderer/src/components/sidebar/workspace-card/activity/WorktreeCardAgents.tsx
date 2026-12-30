import React, { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { appStoreActions } from '@/store/actions'
import { useNow } from '@/lib/window-activity/use-now'
import { useAgentPresentation } from './useWorktreeAgentRows'
import { useHostRootKeys } from './use-worktree-agent-host-roots'
import { useUnarchivedAgentKeys } from '../../threads/unified/unarchived-agent-rows'
import { KeyedSummary } from './worktree-card-agent-keyed-summary'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useWorktreeAgentDisplay } from './use-worktree-agent-display'
import { cn } from '@/lib/class-names'
import { useFocusedAgentPaneKey } from './focused-agent-row-highlight'
import { CompactAgentExpansion } from './worktree-card-compact-agents'
import type { ThreadRowLook } from './worktree-card-thread-row'
import { revealCompactAgentCard } from '../../worktree-list/navigation/worktree-sidebar-reveal'
import { useWorktreeAgentExpansionState } from './worktree-card-agents-expansion-state'
import { useTranslate } from '@/i18n/use-translate'
import { useWorktreeAgentActivation } from '@/lib/agent-session/open/use-worktree-agent-activation'
import { AgentBranches } from './WorktreeCardAgentBranches'
import {
  useIsWorktreePickingSendTarget,
  useWorktreeAgentSendTargets
} from './use-worktree-agent-send-targets'
import { closeAgentRow } from './close-agent-row'
import { useBotForChatTab } from '@/lib/bots/workspaces/bot-workspace'
import { workspaceHomeSessionId } from '#shared/bots/work/workspace-agent-resolution'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'

const stopBubble = (event: React.SyntheticEvent) => event.stopPropagation()
type Props = {
  worktreeId: string
  /** The card's host; local and remote copies can share a workspace ID, so activation must name it. */
  executionHostId?: ExecutionHostId
  /** Fold compact agents behind the mark stack in the details row. */
  newCardStyle?: boolean
  className?: string
}

export default React.memo(function WorktreeCardAgents({
  worktreeId,
  executionHostId,
  newCardStyle = false,
  className
}: Props) {
  const { roots, hostFiltered } = useCardAgentRoots(worktreeId, executionHostId)
  return roots.length ? (
    <WorktreeCardAgentsGate
      worktreeId={worktreeId}
      executionHostId={executionHostId}
      newCardStyle={newCardStyle}
      roots={roots}
      hostFiltered={hostFiltered}
      className={className}
    />
  ) : null
})

/** The agents a card lists, without the ones they started. */
export function useCardAgentRoots(worktreeId: string, executionHostId?: ExecutionHostId) {
  const allRoots = useAgentPresentation(
    `roots\0${worktreeId}`,
    useCallback((p) => p.display.roots(worktreeId), [worktreeId])
  )
  const roots = useUnarchivedAgentKeys(
    worktreeId,
    useHostRootKeys(worktreeId, executionHostId, allRoots)
  )
  return { roots, hostFiltered: roots !== allRoots }
}

/** The same agents as cards of their own, for a shared folder that has no card. */
export function ThreadAgentRows({
  look,
  roots
}: {
  look: ThreadRowLook
  roots: readonly string[]
}): React.JSX.Element {
  const { id, hostId } = look.card.worktree
  return (
    <WorktreeCardAgentsBody
      worktreeId={id}
      executionHostId={hostId}
      display={useWorktreeAgentDisplay()}
      expansion={useWorktreeAgentExpansionState(id, hostId)}
      roots={roots}
      hostFiltered={false}
      threads={look}
    />
  )
}

function WorktreeCardAgentsGate({
  worktreeId,
  executionHostId,
  newCardStyle = false,
  roots,
  hostFiltered,
  className
}: Props & { roots: readonly string[]; hostFiltered: boolean }) {
  const display = useWorktreeAgentDisplay()
  const compact = display.agentActivityDisplayMode === 'compact'
  const expansion = useWorktreeAgentExpansionState(worktreeId, executionHostId)
  const pickingSendTarget = useIsWorktreePickingSendTarget(worktreeId, newCardStyle && compact)
  const foldedInNewStyle =
    newCardStyle && compact && !pickingSendTarget && !expansion.compactRootListExpanded
  const rootRef = useRef<HTMLDivElement | null>(null)
  const previousExpanded = useRef(expansion.compactRootListExpanded)
  useLayoutEffect(() => {
    const wasExpanded = previousExpanded.current
    previousExpanded.current = expansion.compactRootListExpanded
    if (!wasExpanded && expansion.compactRootListExpanded && compact) {
      // Defer reveal one frame to avoid synchronous sidebar layout during the opening animation.
      const handle = requestAnimationFrame(() => revealCompactAgentCard(rootRef.current))
      return () => cancelAnimationFrame(handle)
    }
    return undefined
  }, [compact, expansion.compactRootListExpanded])
  if (foldedInNewStyle) {
    return null
  }
  return (
    <WorktreeCardAgentsBody
      worktreeId={worktreeId}
      executionHostId={executionHostId}
      newCardStyle={newCardStyle}
      display={display}
      expansion={expansion}
      rootRef={rootRef}
      roots={roots}
      hostFiltered={hostFiltered}
      className={className}
    />
  )
}

function WorktreeCardAgentsBody({
  worktreeId,
  executionHostId,
  newCardStyle = false,
  display,
  expansion,
  rootRef,
  roots,
  hostFiltered,
  threads,
  className
}: Props & {
  display: ReturnType<typeof useWorktreeAgentDisplay>
  expansion: ReturnType<typeof useWorktreeAgentExpansionState>
  rootRef?: React.RefObject<HTMLDivElement | null>
  roots: readonly string[]
  hostFiltered: boolean
  threads?: ThreadRowLook
}) {
  const t = useTranslate()
  const focusedPaneKey = useFocusedAgentPaneKey(worktreeId)
  const homeSessionId = workspaceHomeSessionId(
    useBotForChatTab(worktreeId, executionHostId),
    worktreeId
  )
  const homePaneKey = homeSessionId ? chatPaneKey(homeSessionId) : null
  const onActivate = useWorktreeAgentActivation(worktreeId, executionHostId)
  const { sendPromptToSidebarAgentTarget: send } = appStoreActions
  const targets = useWorktreeAgentSendTargets(worktreeId)
  const onSend = useCallback(
    (key: string) => {
      void send(key)
    },
    [send]
  )
  const { toggleLineageParent: toggleLineage, toggleIdleChildGroup: toggleIdle } = expansion
  const compact = display.agentActivityDisplayMode === 'compact'
  const now = useNow(30_000, !compact)
  const context = useMemo(
    () => ({
      worktreeId,
      agentActivityDisplayMode: display.agentActivityDisplayMode,
      showAgentModels: display.showAgentModels,
      expansion,
      focusedPaneKey,
      homePaneKey,
      onActivate,
      onDismiss: (paneKey: string) => closeAgentRow(worktreeId, paneKey),
      targets,
      onSend,
      toggleLineage,
      toggleIdle,
      now,
      threads
    }),
    [
      worktreeId,
      display.agentActivityDisplayMode,
      display.showAgentModels,
      expansion,
      focusedPaneKey,
      homePaneKey,
      onActivate,
      targets,
      onSend,
      toggleLineage,
      toggleIdle,
      now,
      threads
    ]
  )
  const summary = !threads && !newCardStyle && compact && roots.length > 1 && !targets
  return (
    <div
      ref={rootRef}
      className={cn(
        'flex flex-col',
        threads ? 'gap-1.5' : compact ? 'mt-1 gap-0.5' : 'mt-1',
        className
      )}
      onClick={stopBubble}
      onDoubleClick={stopBubble}
      onMouseDown={stopBubble}
      onPointerDown={stopBubble}
      role="tree"
      aria-label={t('auto.components.sidebar.WorktreeCardAgents.1b0a156717', 'Agents')}
      data-compact-agent-list={(compact && !threads) || undefined}
    >
      {summary ? (
        <div
          className={cn(
            'compact-agent-summary-panel',
            expansion.compactRootListExpanded && 'compact-agent-summary-panel-expanded'
          )}
        >
          <KeyedSummary
            worktreeId={worktreeId}
            roots={roots}
            hostFiltered={hostFiltered}
            expanded={expansion.compactRootListExpanded}
            onToggle={expansion.toggleCompactRootList}
          />
          <CompactAgentExpansion expanded={expansion.compactRootListExpanded}>
            <AgentBranches
              keysToRender={roots}
              context={context}
              timerActive={expansion.compactRootListExpanded}
              root
            />
          </CompactAgentExpansion>
        </div>
      ) : (
        <AgentBranches keysToRender={roots} context={context} timerActive root />
      )}
    </div>
  )
}
