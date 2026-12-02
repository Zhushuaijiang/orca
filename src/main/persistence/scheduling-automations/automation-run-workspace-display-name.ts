import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { HostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { computeUpdatedRunsDelta } from '../loading-store/automation-state/automation-runs-change-tracker'
import { normalizeAutomationRunWorkspaceDisplayName } from './automation-context-migration'
import type { AutomationRunOperations } from './automation-run-operations'

export function snapshotAutomationRunWorkspaceDisplayName(
  operations: AutomationRunOperations,
  target: HostWorktreeTarget,
  displayName: string
): number {
  const normalizedDisplayName = normalizeAutomationRunWorkspaceDisplayName(displayName)
  if (!normalizedDisplayName) {
    return 0
  }
  // Folder UUIDs are globally unique even when the run's project host differs.
  const hostScoped = parseWorkspaceKey(target.id)?.type !== 'folder'
  const prev = operations.state.automationRuns
  const updatedRuns: AutomationRun[] = []
  const next = (prev ?? []).map((run) => {
    if (
      run.workspaceId !== target.id ||
      // Match same-ID runs by host when their context provides proof.
      (hostScoped && run.runContext && run.runContext.hostId !== target.hostId) ||
      run.workspaceDisplayName === normalizedDisplayName
    ) {
      return run
    }
    const nextRun = { ...run, workspaceDisplayName: normalizedDisplayName }
    updatedRuns.push(nextRun)
    return nextRun
  })
  operations.state.automationRuns = next
  operations.recordAutomationRunsDelta?.(computeUpdatedRunsDelta(updatedRuns), prev, next)
  if (updatedRuns.length > 0) {
    operations.flush()
  }
  return updatedRuns.length
}
