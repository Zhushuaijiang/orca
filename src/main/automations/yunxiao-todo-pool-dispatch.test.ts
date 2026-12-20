import { afterEach, describe, expect, it } from 'vitest'
import type { Automation, AutomationRun } from '../../shared/automations-types'
import type { YunxiaoWorkItem } from '../../shared/yunxiao-types'
import type { Store } from '../persistence'
import { prepareYunxiaoTodoPoolRun } from './yunxiao-todo-pool-dispatch'
import { setRequirementDeepeningDeps } from './yunxiao-requirement-deepening'

type TodoPoolStoreStub = {
  claimYunxiaoTodoPoolItems: () => (YunxiaoWorkItem & { claimedAt: number })[]
  setAutomationRunYunxiaoTodoPoolClaim: (
    runId: string,
    claim: unknown,
    title?: string
  ) => AutomationRun
  updateAutomationRun: () => AutomationRun
}

function asTodoPoolStore(stub: TodoPoolStoreStub): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prepareYunxiaoTodoPoolRun only calls claimYunxiaoTodoPoolItems, setAutomationRunYunxiaoTodoPoolClaim, and updateAutomationRun on store
  return stub as unknown as Store
}

const makeAutomation = (): Automation => ({
  id: 'automation-1',
  name: 'Yunxiao todo pool',
  prompt: 'Pick up the next Yunxiao item.',
  precheck: null,
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
  agentId: 'codex',
  projectId: 'project-1',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'existing',
  workspaceId: 'workspace-1',
  baseBranch: null,
  reuseSession: false,
  timezone: 'UTC',
  rrule: 'FREQ=HOURLY',
  dtstart: 1,
  nextRunAt: 2,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 720,
  yunxiaoTodoPool: { kind: 'yunxiao-todo-pool', statuses: ['queued'], batchSize: 1 }
})

const makeRun = (): AutomationRun => ({
  id: 'run-1',
  automationId: 'automation-1',
  title: 'Yunxiao todo pool run',
  status: 'dispatching',
  trigger: 'manual',
  scheduledFor: 1,
  workspaceId: 'workspace-1',
  sessionKind: 'terminal',
  chatSessionId: null,
  terminalSessionId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  outputSnapshot: null,
  precheckResult: null,
  yunxiaoTodoPoolClaim: null,
  yunxiaoRequirementOutcomes: null,
  yunxiaoRequirementOutcome: null,
  usage: null,
  error: null,
  startedAt: 1,
  dispatchedAt: null,
  createdAt: 1
})

const makeYunxiaoWorkItem = (overrides: Partial<YunxiaoWorkItem> = {}): YunxiaoWorkItem => ({
  id: 'item-1',
  serialNumber: 'DFHIS-31704',
  title: '折扣套餐，医嘱名称变更后，同步变更',
  category: 'Bug',
  typeName: '缺陷',
  statusId: 'todo',
  statusName: '待修复',
  customer: '奇台县中医医院',
  priority: '中',
  assignee: { id: 'u1', name: '竺帅江' },
  participants: [],
  sprint: { id: 's1', name: '20260813迭代' },
  updatedAt: null,
  url: 'https://devops.aliyun.com/projex/bug/DFHIS-31704',
  ...overrides
})

async function preparePrompt(item: YunxiaoWorkItem): Promise<string> {
  const run = makeRun()
  const result = await prepareYunxiaoTodoPoolRun({
    automation: makeAutomation(),
    run,
    store: asTodoPoolStore({
      claimYunxiaoTodoPoolItems: () => [{ ...item, claimedAt: 1 }],
      setAutomationRunYunxiaoTodoPoolClaim: () => run,
      updateAutomationRun: () => run
    })
  })
  if (!result.ok) {
    throw new Error('Expected Yunxiao todo pool run to be prepared')
  }
  return result.automation.prompt
}

async function prepareRun(items: YunxiaoWorkItem[]): Promise<AutomationRun> {
  const run = makeRun()
  const result = await prepareYunxiaoTodoPoolRun({
    automation: makeAutomation(),
    run,
    store: asTodoPoolStore({
      claimYunxiaoTodoPoolItems: () => items.map((item) => ({ ...item, claimedAt: 1 })),
      setAutomationRunYunxiaoTodoPoolClaim: (_runId: string, _claim: unknown, title?: string) => ({
        ...run,
        title: title ?? run.title
      }),
      updateAutomationRun: () => run
    })
  })
  if (!result.ok) {
    throw new Error('Expected Yunxiao todo pool run to be prepared')
  }
  return result.run
}

describe('prepareYunxiaoTodoPoolRun', () => {
  afterEach(() => {
    setRequirementDeepeningDeps(null)
  })

  it('names a claimed run after its Yunxiao work item', async () => {
    const run = await prepareRun([makeYunxiaoWorkItem()])

    expect(run.title).toBe('DFHIS-31704 折扣套餐，医嘱名称变更后，同步变更')
  })

  it('keeps batch run titles concise', async () => {
    const run = await prepareRun([
      makeYunxiaoWorkItem(),
      makeYunxiaoWorkItem({ id: 'item-2', serialNumber: 'DFHIS-31705' })
    ])

    expect(run.title).toBe('DFHIS-31704 折扣套餐，医嘱名称变更后，同步变更 +1')
  })

  it('puts the full Yunxiao URL, system, closeout workflow, and guards in dfhis prompts', async () => {
    const prompt = await preparePrompt(
      makeYunxiaoWorkItem({
        system: '病区医生站',
        spaceName: '云HIS项目'
      })
    )

    expect(prompt).toContain('提交信息: https://devops.aliyun.com/projex/bug/DFHIS-31704')
    expect(prompt).toContain('链接: https://devops.aliyun.com/projex/bug/DFHIS-31704')
    expect(prompt).toContain('项目: 云HIS项目')
    expect(prompt).toContain('系统: 病区医生站')
    expect(prompt).toContain('工作流: dfhis-requirement-gate')
    expect(prompt).toContain('代码提交信息必须精确使用 claim 的“提交信息”完整 URL')
    expect(prompt).toContain('收尾四步必做')
    expect(prompt).toContain('独立代码Review')
    expect(prompt).toContain('http://192.168.1.10:18100/s/iYe53rCGTZgzFFY/download')
    expect(prompt).toContain('check_data_change.py')
    expect(prompt).toContain('RC_2.16.1_250514')
    expect(prompt).toContain('远端无RC_2.16.1_250514禁盲建')
    expect(prompt).toContain('不得为需求修改构建/锁文件')
    expect(prompt).toContain('先修改共享 df-his-api')
    expect(prompt).toContain('事实卡/索引定位候选仓库')
    expect(prompt).toContain('UI 必须用路由/挂载/import 证据确认真实仓库')
    expect(prompt).not.toContain('Orca YGT workflow harness gate')
    expect(prompt.length).toBeLessThan(4_000)
  })

  it('routes Gongliu 医共体 classic HIS items to dfhis without YGT gate injection', async () => {
    const prompt = await preparePrompt(
      makeYunxiaoWorkItem({
        serialNumber: 'DFHIS-33598',
        category: 'Req',
        typeName: '产品类需求',
        title: '【新疆巩留医共体】村医无法开立草药处方',
        customer: '新疆巩留医共体',
        system: '村医系统',
        spaceName: '云HIS项目',
        url: 'https://devops.aliyun.com/projex/req/DFHIS-33598'
      })
    )

    expect(prompt).toContain('工作流: dfhis-requirement-gate')
    expect(prompt).toContain('系统: 村医系统')
    expect(prompt).toContain('收尾四步必做')
    expect(prompt).not.toContain('Orca YGT workflow harness gate')
    expect(prompt).not.toContain('ygt-workflow.mjs')
  })

  it('synthesizes a full Yunxiao URL from category and serial number when the item has no URL', async () => {
    const prompt = await preparePrompt(
      makeYunxiaoWorkItem({ serialNumber: 'DFHIS-31762', category: 'Bug', url: null })
    )

    expect(prompt).toContain('提交信息: https://devops.aliyun.com/projex/bug/DFHIS-31762')
    expect(prompt).toContain('链接: https://devops.aliyun.com/projex/bug/DFHIS-31762')
  })

  it('adds the YGT harness profile for 医共体 platform items without df-his-api or 16.1 merge conflicts', async () => {
    const prompt = await preparePrompt(
      makeYunxiaoWorkItem({
        serialNumber: 'DFHIS-31812',
        category: 'Req',
        typeName: '需求',
        title: '公告管理页面体验优化',
        system: '医共体',
        spaceName: '云HIS项目',
        url: 'https://devops.aliyun.com/projex/req/DFHIS-31812'
      })
    )

    expect(prompt).toContain('工作流: ygt-harness')
    expect(prompt).toContain('系统: 医共体')
    expect(prompt).toContain('Orca YGT workflow harness gate')
    expect(prompt).toContain('必须先使用 $ygt skill')
    expect(prompt).toContain('仅先归档证据并核实实际目标仓库')
    expect(prompt).toContain("node scripts/harness/ygt-workflow.mjs /ygt 'DFHIS-31812")
    expect(prompt).toContain('--project auto --json')
    expect(prompt).toContain('df-web-base layout README 和 STYLE_CONSTRAINTS.md')
    expect(prompt).not.toContain('df-his-api')
    expect(prompt).not.toContain('RC_2.16.1_250514')
    expect(prompt).not.toContain('不允许绕过 df-ygt-main/scripts/harness/ygt-workflow.mjs')
  })

  it('splits mixed dfhis and ygt todo pool batches into scoped sections', async () => {
    const run = makeRun()
    const result = await prepareYunxiaoTodoPoolRun({
      automation: makeAutomation(),
      run,
      store: asTodoPoolStore({
        claimYunxiaoTodoPoolItems: () => [
          {
            ...makeYunxiaoWorkItem({
              serialNumber: 'DFHIS-33598',
              title: '【新疆巩留医共体】村医无法开立草药处方',
              customer: '新疆巩留医共体',
              system: '村医系统'
            }),
            claimedAt: 1
          },
          {
            ...makeYunxiaoWorkItem({
              id: 'item-2',
              serialNumber: 'DFHIS-31864',
              title: '【患者360】列表导出报错',
              customer: '新疆巩留医共体',
              system: '医共体',
              url: 'https://devops.aliyun.com/projex/req/DFHIS-31864'
            }),
            claimedAt: 1
          }
        ],
        setAutomationRunYunxiaoTodoPoolClaim: () => run,
        updateAutomationRun: () => run
      })
    })
    if (!result.ok) {
      throw new Error('Expected mixed batch to be prepared')
    }
    const prompt = result.automation.prompt
    expect(prompt).toContain('工作流: dfhis-requirement-gate')
    expect(prompt).toContain('工作流: ygt-harness')
    expect(prompt).toContain('【仅适用于工作流: dfhis-requirement-gate】')
    expect(prompt).toContain('【仅适用于工作流: ygt-harness】')
    expect(prompt).toContain('RC_2.16.1_250514')
    expect(prompt).toContain('Orca YGT workflow harness gate')
  })

  it('deepens claimed tickets before the dispatch prompt is built', async () => {
    const run = makeRun()
    const written: string[] = []
    const automation = {
      ...makeAutomation(),
      workspaceId: 'repo-1::/workspace/yunxiao'
    }
    setRequirementDeepeningDeps({
      readDescription: async () => '处方签 2 个以上药品时医师签名为空，目标：全部正常显示。',
      generate: async () => '## 重写稿\n处方签多药品场景签名图逐行渲染，单药品不回归。',
      writeDescription: async (workItemId, description) => {
        written.push(`${workItemId}|${description}`)
      }
    })
    const result = await prepareYunxiaoTodoPoolRun({
      automation,
      run,
      store: asTodoPoolStore({
        claimYunxiaoTodoPoolItems: () => [{ ...makeYunxiaoWorkItem(), claimedAt: 1 }],
        setAutomationRunYunxiaoTodoPoolClaim: () => run,
        updateAutomationRun: () => run
      })
    })

    expect(result.ok).toBe(true)
    expect(written).toHaveLength(1)
    expect(written[0]).toContain('item-1|')
    expect(written[0]).toContain('处方签多药品场景签名图逐行渲染')
  })
})
