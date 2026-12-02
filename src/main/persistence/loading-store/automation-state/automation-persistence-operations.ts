import { getWorktreePathBasenameFromId } from '../../../../shared/worktree/id'
import { normalizeAutomationRunWorkspaceDisplayName } from '../../scheduling-automations/automation-context-migration'
import type { AutomationDefinitionOperations } from '../../scheduling-automations/automation-definition-operations'
import type { AutomationRunOperations } from '../../scheduling-automations/automation-run-operations'
import { automationPersistenceContext, type AutomationPersistence } from './automation-persistence'

export function getAutomationDefinitionOperations(
  owner: AutomationPersistence
): AutomationDefinitionOperations {
  const { runtime, flushBarriers, preferences } = owner[automationPersistenceContext]
  return {
    state: runtime.state,
    storageAuthority: runtime.storageAuthority,
    flush: () => {
      markAutomationDefinitionDomain(owner)
      flushBarriers.flush()
    },
    recordCreated: () => preferences.recordFeatureInteraction('automation-created'),
    recordAutomationRunsDelta: (delta, prev, next) =>
      runtime.automationRunsChanges.recordDeltaOrReplace(
        delta,
        prev,
        next,
        runtime.dirtyProfileStateDomains
      )
  }
}

export function getAutomationRunOperations(owner: AutomationPersistence): AutomationRunOperations {
  const { runtime, flushBarriers, preferences } = owner[automationPersistenceContext]
  return {
    state: runtime.state,
    flush: () => {
      markAutomationDomains(owner)
      flushBarriers.flush()
    },
    recordAutomationRunsDelta: (delta, prev, next) =>
      runtime.automationRunsChanges.recordDeltaOrReplace(delta, prev, next),
    recordManualRun: () => preferences.recordFeatureInteraction('automation-run'),
    getWorkspaceDisplayName: (workspaceId) =>
      getAutomationRunWorkspaceDisplayName(owner, workspaceId),
    applyYunxiaoRequirementGateOutcome: (args) =>
      owner[automationPersistenceContext].yunxiaoTodoPool.applyYunxiaoRequirementGateOutcome(args),
    updateYunxiaoTodoPoolClaimStatus: (args) =>
      owner[automationPersistenceContext].yunxiaoTodoPool.updateYunxiaoTodoPoolClaimStatus(args)
  }
}

export function getAutomationRunWorkspaceDisplayName(
  owner: AutomationPersistence,
  workspaceId: string | null | undefined
): string | null {
  if (!workspaceId) {
    return null
  }
  return normalizeAutomationRunWorkspaceDisplayName(
    owner[automationPersistenceContext].runtime.state.worktreeMeta[workspaceId]?.displayName ??
      getWorktreePathBasenameFromId(workspaceId)
  )
}

export function markAutomationDomains(owner: AutomationPersistence): void {
  const dirtyDomains = owner[automationPersistenceContext].runtime.dirtyProfileStateDomains
  if (dirtyDomains !== null) {
    dirtyDomains.add('automations')
    dirtyDomains.add('automationRuns')
    dirtyDomains.add('yunxiaoTodoPool')
  }
}

export function markAutomationDefinitionDomain(owner: AutomationPersistence): void {
  owner[automationPersistenceContext].runtime.dirtyProfileStateDomains?.add('automations')
}
