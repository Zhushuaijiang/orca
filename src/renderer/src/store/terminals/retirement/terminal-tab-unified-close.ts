import type { TerminalStoreGet } from '../terminal-state'
import { runAsAutomaticDeselection } from '../../workspaces/selection/active-worktree-deselection-intent'

export function closeRetiredTerminalUnifiedTabs(
  get: TerminalStoreGet,
  tabId: string,
  closeReason: string,
  opts?: { recordInteraction?: boolean; preserveWorktreeSelection?: boolean }
): void {
  for (const tabs of Object.values(get().unifiedTabsByWorktree)) {
    const workspaceItem = tabs.find(
      (entry) => entry.contentType === 'terminal' && entry.entityId === tabId
    )
    if (workspaceItem) {
      const closeUnifiedTab = (): void => {
        get().closeUnifiedTab(workspaceItem.id, {
          recordInteraction: opts?.recordInteraction,
          ...(opts?.preserveWorktreeSelection ? { preserveWorktreeSelection: true } : {}),
          terminalRetirementHandled: true
        })
      }
      if (closeReason === 'pty-exit') {
        runAsAutomaticDeselection(closeUnifiedTab)
      } else {
        closeUnifiedTab()
      }
    }
  }
}
