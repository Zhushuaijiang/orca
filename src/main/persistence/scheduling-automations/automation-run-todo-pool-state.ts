import {
  isFinalAutomationRunStatus,
  type AutomationDispatchResult,
  type AutomationRun,
  type AutomationRunOutputSnapshot,
  type AutomationYunxiaoTodoPoolClaim
} from '../../../shared/automations-types'
import { extractYunxiaoRequirementGateOutcomesFromSnapshot } from '../../../shared/yunxiao-requirement-gate-outcome'
import type { YunxiaoRequirementGateOutcome } from '../../../shared/yunxiao-types'
import { replaceAutomationRunById } from '../loading-store/automation-state/automation-runs-change-tracker'
import { normalizeAutomationYunxiaoTodoPoolClaim } from './yunxiao-automation-todo-pool-source'
import { normalizeYunxiaoRequirementGateOutcomes } from './yunxiao-requirement-contract-normalization'
import type { AutomationRunOperations } from './automation-run-operations'
import { inferYunxiaoTodoPoolCompletedStatus } from './yunxiao-todo-pool-item-normalization'

export function normalizeLoadedRunYunxiaoOutcomes(run: AutomationRun): {
  changed: boolean
  yunxiaoRequirementOutcomes: YunxiaoRequirementGateOutcome[] | null
  yunxiaoRequirementOutcome: YunxiaoRequirementGateOutcome | null
} {
  const yunxiaoRequirementOutcomes =
    normalizeYunxiaoRequirementGateOutcomes(run.yunxiaoRequirementOutcomes) ??
    normalizeYunxiaoRequirementGateOutcomes(
      run.yunxiaoRequirementOutcome ? [run.yunxiaoRequirementOutcome] : null
    ) ??
    normalizeYunxiaoRequirementGateOutcomes(
      extractYunxiaoRequirementGateOutcomesFromSnapshot(run.outputSnapshot ?? null)
    )
  const yunxiaoRequirementOutcome = yunxiaoRequirementOutcomes?.[0] ?? null
  const changed =
    !Object.hasOwn(run, 'yunxiaoRequirementOutcomes') ||
    !Object.hasOwn(run, 'yunxiaoRequirementOutcome') ||
    JSON.stringify(run.yunxiaoRequirementOutcomes ?? null) !==
      JSON.stringify(yunxiaoRequirementOutcomes) ||
    JSON.stringify(run.yunxiaoRequirementOutcome ?? null) !==
      JSON.stringify(yunxiaoRequirementOutcome)
  return { changed, yunxiaoRequirementOutcomes, yunxiaoRequirementOutcome }
}

export function resolveUpdatedRunYunxiaoFields(
  current: AutomationRun,
  result: AutomationDispatchResult,
  outputSnapshot: AutomationRunOutputSnapshot | null
): Pick<
  AutomationRun,
  'yunxiaoTodoPoolClaim' | 'yunxiaoRequirementOutcomes' | 'yunxiaoRequirementOutcome'
> {
  const snapshotOutcomes = normalizeYunxiaoRequirementGateOutcomes(
    extractYunxiaoRequirementGateOutcomesFromSnapshot(outputSnapshot)
  )
  const resultOutcomes = Object.hasOwn(result, 'yunxiaoRequirementOutcomes')
    ? normalizeYunxiaoRequirementGateOutcomes(result.yunxiaoRequirementOutcomes)
    : null
  const legacyOutcome = Object.hasOwn(result, 'yunxiaoRequirementOutcome')
    ? normalizeYunxiaoRequirementGateOutcomes(
        result.yunxiaoRequirementOutcome ? [result.yunxiaoRequirementOutcome] : null
      )
    : null
  const yunxiaoRequirementOutcomes = Object.hasOwn(result, 'yunxiaoRequirementOutcomes')
    ? (resultOutcomes ?? snapshotOutcomes)
    : Object.hasOwn(result, 'yunxiaoRequirementOutcome')
      ? (legacyOutcome ?? snapshotOutcomes)
      : (snapshotOutcomes ??
        normalizeYunxiaoRequirementGateOutcomes(current.yunxiaoRequirementOutcomes) ??
        normalizeYunxiaoRequirementGateOutcomes(
          current.yunxiaoRequirementOutcome ? [current.yunxiaoRequirementOutcome] : null
        ))
  return {
    yunxiaoTodoPoolClaim: Object.hasOwn(result, 'yunxiaoTodoPoolClaim')
      ? normalizeAutomationYunxiaoTodoPoolClaim(result.yunxiaoTodoPoolClaim)
      : normalizeAutomationYunxiaoTodoPoolClaim(current.yunxiaoTodoPoolClaim),
    yunxiaoRequirementOutcomes,
    yunxiaoRequirementOutcome: yunxiaoRequirementOutcomes?.[0] ?? null
  }
}

export function reconcileAutomationRunTodoPool(
  operations: Pick<
    AutomationRunOperations,
    'applyYunxiaoRequirementGateOutcome' | 'updateYunxiaoTodoPoolClaimStatus'
  >,
  updated: AutomationRun
): void {
  const structuredOutcomeItems =
    updated.yunxiaoRequirementOutcomes?.flatMap(
      (outcome) =>
        operations.applyYunxiaoRequirementGateOutcome?.({
          runId: updated.id,
          itemIds: updated.yunxiaoTodoPoolClaim?.itemIds,
          outcome
        }) ?? []
    ) ?? []
  if (
    updated.yunxiaoTodoPoolClaim &&
    (updated.status === 'dispatched' || isFinalAutomationRunStatus(updated.status))
  ) {
    operations.updateYunxiaoTodoPoolClaimStatus?.({
      runId: updated.id,
      itemIds: updated.yunxiaoTodoPoolClaim.itemIds,
      excludeItemIds:
        updated.status === 'dispatched' ? [] : structuredOutcomeItems.map((item) => item.id),
      poolStatus:
        updated.status === 'dispatched'
          ? 'dispatched'
          : updated.status === 'completed'
            ? inferYunxiaoTodoPoolCompletedStatus(updated)
            : 'failed',
      automationRunStatus: updated.status,
      error: updated.error
    })
  }
}

export function setAutomationRunYunxiaoTodoPoolClaim(
  operations: AutomationRunOperations,
  runId: string,
  claim: AutomationYunxiaoTodoPoolClaim,
  title?: string
): AutomationRun {
  const index = (operations.state.automationRuns ?? []).findIndex((entry) => entry.id === runId)
  if (index === -1) {
    throw new Error('Automation run not found.')
  }
  const current = operations.state.automationRuns[index]
  const updated: AutomationRun = {
    ...current,
    title: title?.trim() || current.title,
    yunxiaoTodoPoolClaim: normalizeAutomationYunxiaoTodoPoolClaim(claim)
  }
  // Replaced, not patched in place: the list projection caches on array identity.
  const prev = operations.state.automationRuns
  const { nextRuns, delta } = replaceAutomationRunById(prev, runId, updated)
  operations.state.automationRuns = nextRuns
  operations.recordAutomationRunsDelta?.(delta, prev, nextRuns)
  operations.flush()
  return updated
}
