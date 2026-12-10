import type { YunxiaoWorkItem } from './yunxiao-types'

export type YunxiaoRequirementWorkflowProfileId = 'dfhis' | 'ygt'

const YGT_WORKFLOW_GATE_MARKER = 'Orca YGT workflow harness gate'

const YGT_STRONG_SIGNALS = [
  /\u533b\u5171\u4f53/i,
  /\bYGT\b/i,
  /df-ygt/i,
  /df-web-ygt/i,
  /ygt-workspace/i,
  /ygt-workflow/i
] as const

const YGT_PAGE_GOVERNANCE_SIGNALS = [
  /\u524d\u7aef\u9875\u9762\u4f53\u9a8c/,
  /\u9875\u9762\u4f53\u9a8c.*\u4f18\u5316/,
  /\u516c\u5171\u5e03\u5c40/,
  /\u89c4\u8303\u57fa\u7ebf/,
  /\u516c\u544a\u7ba1\u7406/,
  /\u7cfb\u7edf\u7ba1\u7406\u57fa\u7840\u9875/,
  /\u83dc\u5355\u7ba1\u7406/,
  /\u4e3b\u6570\u636e.*(\u804c\u5de5|\u7528\u6237)/,
  /(\u804c\u5de5|\u7528\u6237)\u7ba1\u7406.*\u4f53\u9a8c/,
  /\u4e3b\u7d22\u5f15/,
  /\u60a3\u8005\s*360/i,
  /\u6620\u5c04\u914d\u7f6e/,
  /\u5408\u5e76\u89c4\u5219/,
  /\u7edf\u4e00\u9a8c\u6536/,
  /\u67e5\u8be2\u680f/,
  /\u8868\u683c.*\u64cd\u4f5c\u5217/,
  /\u5f39\u7a97.*\u4f53\u9a8c/
] as const

type WorkflowProfileItem = Pick<
  YunxiaoWorkItem,
  | 'serialNumber'
  | 'title'
  | 'category'
  | 'typeName'
  | 'statusName'
  | 'customer'
  | 'priority'
  | 'url'
> & {
  notes?: string | null
}

function compactText(parts: readonly (string | null | undefined)[]): string {
  return parts
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join('\n')
}

export function isYgtRequirementText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) {
    return false
  }
  return (
    YGT_STRONG_SIGNALS.some((pattern) => pattern.test(trimmed)) ||
    YGT_PAGE_GOVERNANCE_SIGNALS.some((pattern) => pattern.test(trimmed))
  )
}

export function resolveYunxiaoRequirementWorkflowProfile(
  item: WorkflowProfileItem
): YunxiaoRequirementWorkflowProfileId {
  const text = compactText([
    item.serialNumber,
    item.title,
    item.typeName,
    item.statusName,
    item.category,
    item.customer,
    item.priority,
    item.url,
    item.notes
  ])
  return isYgtRequirementText(text) ? 'ygt' : 'dfhis'
}

export function buildYgtHarnessRequest(item: WorkflowProfileItem): string {
  return compactText([
    item.serialNumber,
    item.title,
    item.typeName ? `类型：${item.typeName}` : null,
    item.customer ? `客户：${item.customer}` : null,
    item.url ? `链接：${item.url}` : null,
    item.notes ? `备注：${item.notes}` : null
  ])
    .replace(/\s+/g, ' ')
    .trim()
}

function quotePosixShellArgument(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`
}

function formatYgtHarnessIntakeCommand(item: WorkflowProfileItem): string {
  return `node scripts/harness/ygt-workflow.mjs /ygt ${quotePosixShellArgument(
    buildYgtHarnessRequest(item)
  )} --project auto --json`
}

export function buildYgtWorkflowProfileInstruction(
  items: readonly WorkflowProfileItem[]
): string | null {
  const ygtItems = items.filter((item) => resolveYunxiaoRequirementWorkflowProfile(item) === 'ygt')
  if (ygtItems.length === 0) {
    return null
  }
  const targets = ygtItems
    .map((item) => {
      const target = item.serialNumber ?? item.url ?? item.title
      return `- ${target}: ${formatYgtHarnessIntakeCommand(item)}`
    })
    .join('\n')

  return `${YGT_WORKFLOW_GATE_MARKER}

命中的工作项属于医共体/YGT workflow profile。YGT profile 是通用路由，不只服务某一批 DFHIS 编号。

必须执行的 YGT 流程：
- 第一条用户可见进展消息必须包含精确标记：${YGT_WORKFLOW_GATE_MARKER}。
- 在实现、评审或验收前，必须先使用 $ygt skill；如果 skill 未自动触发，手动定位 df-ygt-main 并从该目录运行下面的 harness intake。
- 必须读取 intake 返回的 projects、standards、commands、notes，再决定修改哪些仓库和跑哪些验证。
- 不允许绕过 df-ygt-main/scripts/harness/ygt-workflow.mjs 直接按普通 DFHIS/HIS 需求处理。
- 页面、布局、查询栏、表格、弹窗、分栏、DevExtreme 类需求必须读取 df-web-base layout README 和 STYLE_CONSTRAINTS.md。
- 多页面、多项目或统一治理类需求必须使用 manifest、claim 和单一 integrator 收口，避免多个 agent 同时改共享布局、依赖、全局样式或 harness。
- 如果领取到父需求/总控需求，默认不要直接实现；应只做拆分、依赖梳理或验收收口，具体代码变更落到子需求、缺陷或测试任务。
- harness/plugin/installer/YGT 文档变化必须运行 selftest：node scripts/harness/ygt-workflow.mjs selftest --project main --json。

YGT harness intake 命令：
${targets}`
}

export function buildYgtManualPromptInstruction(prompt: string): string | null {
  if (!isYgtRequirementText(prompt)) {
    return null
  }
  return buildYgtWorkflowProfileInstruction([
    {
      serialNumber: null,
      title: prompt,
      category: 'Req',
      typeName: null,
      statusName: null,
      customer: null,
      priority: null,
      url: null
    }
  ])
}
