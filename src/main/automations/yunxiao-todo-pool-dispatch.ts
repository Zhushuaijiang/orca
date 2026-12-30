import type { Store } from '../persistence'
import type { AutomationBotLauncher, AutomationLauncher } from './launch/automation-launch'
import type { AutomationRunTargetResult } from './ownership/run-target-resolution'
import type { AutomationRunWriter, CancellableRunWriter } from './run-history/run-writer'
import type {
  Automation,
  AutomationDispatchResult,
  AutomationPrecheckResult,
  AutomationRun
} from '../../shared/automations-types'
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import { REQUIREMENT_PACKAGE_SCOPE_MARKER } from '../../shared/deepened-requirement-packages'
import { splitWorktreeIdForFilesystem } from '../../shared/worktree/id'
import {
  deepenClaimedRequirements,
  getRequirementDeepeningDeps
} from './yunxiao-requirement-deepening'
import {
  DEFAULT_YUNXIAO_TODO_POOL_AUTOMATION_STATUSES,
  type YunxiaoTodoPoolItem,
  type YunxiaoTodoPoolStatus
} from '../../shared/yunxiao-types'
import {
  YUNXIAO_DFHIS_CODE_CONSTRAINTS,
  YUNXIAO_REQUIREMENT_COMPACT_WORKFLOW,
  YUNXIAO_YGT_COMPACT_WORKFLOW
} from '../../shared/yunxiao-requirement-prompt-gate'
import {
  buildYgtWorkflowProfileInstruction,
  resolveYunxiaoRequirementWorkflowProfile
} from '../../shared/yunxiao-requirement-workflow-profile'

export const EMPTY_YUNXIAO_TODO_POOL_MESSAGE =
  'No matching actionable Yunxiao todo pool items are available.'

export type PreparedYunxiaoTodoPoolRun =
  | { ok: true; automation: Automation; run: AutomationRun }
  | { ok: false; run: AutomationRun }

export async function prepareYunxiaoTodoPoolRun(args: {
  store: Store
  runs?: Pick<AutomationRunWriter, 'updateRun'>
  automation: Automation
  run: AutomationRun
}): Promise<PreparedYunxiaoTodoPoolRun> {
  const source = args.automation.yunxiaoTodoPool
  if (!source || source.kind !== 'yunxiao-todo-pool') {
    return { ok: true, automation: args.automation, run: args.run }
  }
  const claimed = args.store.claimYunxiaoTodoPoolItems({
    automationId: args.automation.id,
    runId: args.run.id,
    statuses: getYunxiaoTodoPoolClaimStatuses(source.statuses),
    limit: source.batchSize
  })
  if (claimed.length === 0) {
    const skipUpdate = {
      runId: args.run.id,
      status: 'skipped_precheck' as const,
      workspaceId: args.automation.workspaceId,
      error: EMPTY_YUNXIAO_TODO_POOL_MESSAGE
    }
    const skipped = args.runs
      ? await args.runs.updateRun(skipUpdate)
      : args.store.updateAutomationRun(skipUpdate)
    return { ok: false, run: skipped }
  }
  const claimedAt = claimed[0]?.claimedAt ?? Date.now()
  // Why (fork): deepening is the default working mode, so the ticket the agent archives is
  // already rewritten; a failed pass keeps the original text and never blocks dispatch.
  await deepenClaimedRequirementsBeforeDispatch(args.automation, claimed)
  const updatedRun = args.store.setAutomationRunYunxiaoTodoPoolClaim(
    args.run.id,
    {
      itemIds: claimed.map((item) => item.id),
      claimedAt
    },
    buildYunxiaoTodoPoolRunTitle(claimed)
  )
  return {
    ok: true,
    automation: {
      ...args.automation,
      prompt: buildYunxiaoTodoPoolPrompt(args.automation.prompt, claimed)
    },
    run: updatedRun
  }
}

export async function dispatchAutomationRunWithTodoPool(args: {
  store: Store
  runs: CancellableRunWriter
  automation: Automation
  run: AutomationRun
  target: AutomationRunTargetResult
  isActive: () => boolean
  launcher: () => AutomationLauncher | null
  botDispatcher: AutomationBotLauncher | null
  chatDispatcher: AutomationLauncher | null
  resolveTarget: (current: Automation) => AutomationRunTargetResult
  onRunRefused?: (automation: Automation, error: string) => void
  onLaunchTimedOut: () => void
  runPrecheck: (
    automationId: string,
    runId: string,
    signal: AbortSignal
  ) => Promise<AutomationPrecheckResult | null>
  finishPrecheck: () => Promise<void>
  markDispatchResult: (result: AutomationDispatchResult) => Promise<AutomationRun>
  watchRun: (dispatched: AutomationRun) => void
}): Promise<AutomationRun> {
  const prepared = await prepareYunxiaoTodoPoolRun({
    store: args.store,
    runs: args.runs,
    automation: args.automation,
    run: args.run
  })
  if (!prepared.ok) {
    return prepared.run
  }
  const { requestAutomationDispatch } = await import('./dispatch/automation-dispatch-request')
  return requestAutomationDispatch(
    {
      store: args.store,
      runs: args.runs,
      isActive: args.isActive,
      launcher: args.launcher,
      botDispatcher: args.botDispatcher,
      chatDispatcher: args.chatDispatcher,
      resolveTarget: args.resolveTarget,
      ...(args.onRunRefused ? { onRunRefused: args.onRunRefused } : {}),
      onLaunchTimedOut: args.onLaunchTimedOut,
      runPrecheck: (signal) => args.runPrecheck(prepared.automation.id, prepared.run.id, signal),
      finishPrecheck: args.finishPrecheck,
      markDispatchResult: args.markDispatchResult,
      watchRun: args.watchRun
    },
    args.automation,
    prepared.run,
    args.target,
    prepared.automation
  )
}

async function deepenClaimedRequirementsBeforeDispatch(
  automation: Automation,
  claimed: readonly YunxiaoTodoPoolItem[]
): Promise<void> {
  const deps = getRequirementDeepeningDeps()
  const worktreePath = automation.workspaceId
    ? splitWorktreeIdForFilesystem(automation.workspaceId)?.worktreePath
    : null
  if (!deps || !worktreePath || !isTuiAgent(automation.agentId)) {
    return
  }
  const primaryAgent = automation.agentId
  const outcomes = await deepenClaimedRequirements(
    claimed.map((item) => ({
      workItemId: item.id,
      title: item.title,
      worktreePath,
      primaryAgent
    })),
    deps
  )
  outcomes.forEach((outcome, index) => {
    if (outcome === 'failed') {
      console.warn('[yunxiao-todo-pool] requirement deepening failed:', claimed[index]?.id)
    }
  })
}

function buildYunxiaoTodoPoolRunTitle(items: readonly YunxiaoTodoPoolItem[]): string {
  const first = items[0]
  if (!first) {
    return 'Yunxiao todo pool run'
  }
  const identity = first.serialNumber ?? first.id
  const title = `${identity} ${first.title}`.trim()
  return items.length === 1 ? title : `${title} +${items.length - 1}`
}

function getYunxiaoTodoPoolClaimStatuses(
  statuses: readonly YunxiaoTodoPoolStatus[]
): readonly YunxiaoTodoPoolStatus[] {
  if (statuses.length === 0 || (statuses.length === 1 && statuses[0] === 'queued')) {
    return DEFAULT_YUNXIAO_TODO_POOL_AUTOMATION_STATUSES
  }
  return statuses
}

function buildYunxiaoTodoPoolPrompt(
  basePrompt: string,
  items: readonly YunxiaoTodoPoolItem[]
): string {
  const itemProfiles = items.map((item) => ({
    item,
    profile: resolveYunxiaoRequirementWorkflowProfile(item)
  }))
  const hasDfhis = itemProfiles.some(({ profile }) => profile === 'dfhis')
  const hasYgt = itemProfiles.some(({ profile }) => profile === 'ygt')

  const targets = itemProfiles
    .map(({ item, profile }, index) => {
      const target = item.serialNumber ?? item.url ?? item.id
      const workItemUrl = resolveYunxiaoWorkItemUrl(item)
      const metadata = [
        workItemUrl ? `提交信息: ${workItemUrl}` : null,
        `标题: ${item.title}`,
        `工作流: ${formatWorkflowProfile(profile)}`,
        item.spaceName ? `项目: ${item.spaceName}` : null,
        item.system ? `系统: ${item.system}` : null,
        item.typeName ? `类型: ${item.typeName}` : null,
        item.statusName ? `状态: ${item.statusName}` : null,
        item.customer ? `客户: ${item.customer}` : null,
        item.priority ? `优先级: ${item.priority}` : null,
        item.assignee?.name ? `负责人: ${item.assignee.name}` : null,
        item.sprint?.name ? `迭代: ${item.sprint.name}` : null,
        workItemUrl ? `链接: ${workItemUrl}` : null,
        item.notes ? `备注: ${item.notes}` : null,
        // Why (fork): split execution packages carry their scope in notes; pin the
        // executor to it so the shared parent description stays context, not scope.
        item.notes?.includes(REQUIREMENT_PACKAGE_SCOPE_MARKER)
          ? '执行边界: 本条目是拆分后的执行包，只实现备注【本包范围】内的验收标准；共享的接口事实与待取证同样以备注为准，其余模块由其他包负责。'
          : null
      ]
        .filter(Boolean)
        .join('\n  ')
      return `${index + 1}. ${target}\n  ${metadata}`
    })
    .join('\n\n')
  const workflowProfileInstruction = buildYgtWorkflowProfileInstruction(items)
  const sharedBullets = [
    '- 代码提交信息必须精确使用 claim 的“提交信息”完整 URL。',
    '- 自动化结果返回 yunxiaoRequirementOutcomes；阻断时写明合同状态和精确原因。'
  ].join('\n')

  if (hasYgt && !hasDfhis) {
    return `${basePrompt.trim() || '处理下一条云效 todo pool 需求。'}

Yunxiao todo pool claim:
${targets}

用户可见内容使用中文。
${YUNXIAO_YGT_COMPACT_WORKFLOW}
${sharedBullets}

${workflowProfileInstruction ?? ''}`.trimEnd()
  }

  if (hasDfhis && hasYgt) {
    return `${basePrompt.trim() || '处理下一条云效 todo pool 需求。'}

Yunxiao todo pool claim:
${targets}

用户可见内容使用中文。
本批次同时包含经典云 HIS（工作流: dfhis-requirement-gate）与医共体平台（工作流: ygt-harness）工作项，必须严格按每条 claim 的“工作流”分流执行，严禁混用目标分支或共享契约。
${sharedBullets}

【仅适用于工作流: dfhis-requirement-gate】
${YUNXIAO_REQUIREMENT_COMPACT_WORKFLOW}
- 代码根目录按 YUNXIAO_CODE_WORKSPACE_ROOT → YUNXIAO_DEFAULT_CODE_ROOT → DFHIS Setup hisCodeRoot 解析；UI 必须用路由/挂载/import 证据确认真实仓库。
${YUNXIAO_DFHIS_CODE_CONSTRAINTS}

【仅适用于工作流: ygt-harness】
${YUNXIAO_YGT_COMPACT_WORKFLOW}

${workflowProfileInstruction ?? ''}`.trimEnd()
  }

  return `${basePrompt.trim() || '处理下一条云效 todo pool 需求。'}

Yunxiao todo pool claim:
${targets}

用户可见内容使用中文。
${YUNXIAO_REQUIREMENT_COMPACT_WORKFLOW}
- 代码根目录按 YUNXIAO_CODE_WORKSPACE_ROOT → YUNXIAO_DEFAULT_CODE_ROOT → DFHIS Setup hisCodeRoot 解析；UI 必须用路由/挂载/import 证据确认真实仓库。
${sharedBullets}

${YUNXIAO_DFHIS_CODE_CONSTRAINTS}`
}

function formatWorkflowProfile(
  profile: ReturnType<typeof resolveYunxiaoRequirementWorkflowProfile>
): string {
  return profile === 'ygt' ? 'ygt-harness' : 'dfhis-requirement-gate'
}

function resolveYunxiaoWorkItemUrl(item: YunxiaoTodoPoolItem): string | null {
  if (item.url) {
    return item.url
  }
  if (!item.serialNumber) {
    return null
  }
  return `https://devops.aliyun.com/projex/${getYunxiaoWorkItemRouteSegment(
    item.category
  )}/${encodeURIComponent(item.serialNumber)}`
}

function getYunxiaoWorkItemRouteSegment(category: string | null): string {
  if (category === 'Task') {
    return 'task'
  }
  if (category === 'Bug') {
    return 'bug'
  }
  return 'req'
}
