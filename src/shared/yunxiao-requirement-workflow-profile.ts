import type { YunxiaoWorkItem } from './yunxiao-types'

export type YunxiaoRequirementWorkflowProfileId = 'dfhis' | 'ygt'

const YGT_WORKFLOW_GATE_MARKER = 'Orca YGT workflow harness gate'
const MANUAL_PROMPT_TITLE_MAX_LENGTH = 160
const YGT_SYSTEM_NAME = '\u533b\u5171\u4f53'

// All regex literals stay ASCII-only (\uXXXX) because the bundled orcad server rejects raw non-ASCII bytes.
const DFHIS_SERIAL_NUMBER_RE = /\bDFHIS-\d+\b/i
const YUNXIAO_PROJEX_URL_RE = /https?:\/\/devops\.aliyun\.com\/projex\/\S+/i
const LEADING_REFERENCE_PREFIX_RE =
  /^\s*(?:(?:https?:\/\/devops\.aliyun\.com\/projex\/\S+|(?:DFHIS|ORIGIN)-\d+)[\s:,\-\uFF1A]*)+/i
const LEADING_BRACKET_RE = /^\s*(?:\u3010([^\u3010\u3011]+)\u3011|\[([^[\]]+)\])\s*/

const YGT_NEGATION_RE =
  /(?:\u975e|\u4e0d\u662f|\u4e0d\u5c5e\u4e8e|\u8df3\u8fc7|\u4e0d\u8d70|\u4e0d\u8981\u8d70|\u975e\u5c5e)\s*(?:\u533b\u5171\u4f53(?:\u5e73\u53f0)?|YGT(?:\s*\u5e73\u53f0)?)/i

const YGT_REPO_ANCHOR_RE =
  /(?:df-ygt|df-web-ygt|df-web-base|ygt-workspace|ygt-workflow|ygt-harness|(?:^|[\s\u3010[,;:(\uff08])(?:\/ygt|\$ygt)(?=$|[\s\u3011\],;:)\uff09]))/i

const YGT_EXCLUSIVE_DOMAIN_RE =
  /\u60a3\u8005\s*360|\u4e3b\u7d22\u5f15|\bEMPI\b|\u53cc\u5411\u8f6c\u8bca|\u533b\u5171\u4f53\u6570\u636e\u8d28\u63a7|\u533b\u5171\u4f53\u6307\u6807\u4e2d\u5fc3|\u533b\u5171\u4f53\u4ea4\u4e92\u7533\u8bf7|\u533b\u5171\u4f53\u804c\u5de5\u7ba1\u7406|\u6570\u636e\u5143\u7ba1\u7406|\u533b\u5171\u4f53\u5e73\u53f0|YGT\s*\u5e73\u53f0/i

const YGT_PURE_PLATFORM_TAG_RE =
  /^(?:\u533b\u5171\u4f53|\u533b\u5171\u4f53\u5e73\u53f0|YGT|YGT\s*\u5e73\u53f0)$/i

const YGT_BRACKETED_PURE_TAG_RE =
  /(?:\u3010\s*(?:\u533b\u5171\u4f53|\u533b\u5171\u4f53\u5e73\u53f0|YGT|YGT\s*\u5e73\u53f0)\s*\u3011|\[\s*(?:\u533b\u5171\u4f53|\u533b\u5171\u4f53\u5e73\u53f0|YGT|YGT\s*\u5e73\u53f0)\s*\])/i

const YGT_POSITIVE_TOKEN_RE = /(?:^|[^a-z0-9_])YGT(?=$|[^a-z0-9_])/i

const CLASSIC_HIS_DOMAIN_RE =
  /\u95e8\u8bca\u533b\u751f\u7ad9|\u95e8\u6025\u8bca\u533b\u751f\u7ad9|\u75c5\u533a\u533b\u751f\u7ad9|\u4f4f\u9662\u533b\u751f\u7ad9|\u75c5\u533a\u62a4\u58eb\u7ad9|\u4f4f\u9662\u62a4\u58eb\u7ad9|\u6751\u533b(?:\u5de5\u4f5c\u7ad9|\u7cfb\u7edf)?|\u9884\u68c0\u5206\u8bca|\u4f20\u67d3\u75c5\u62a5\u5361|\u75be\u75c5\u62a5\u5361|\u4e0d\u826f\u4e8b\u4ef6|\u624b\u9ebb|\u624b\u672f\u5ba4|\u75c5\u6848\u9996\u9875|\u75c5\u5386\u5939|\u75c5\u7a0b(?:\u8bb0\u5f55)?|\u95e8\u8bca\u75c5\u5386|\u95e8\u8bca\u5904\u65b9|\u8349\u836f\u5904\u65b9|\u5904\u65b9\u7b7e|\u836f\u54c1\u8bf7\u9886|\u836f\u623f|\u836f\u5e93|\u53d1\u836f|\u9000\u836f|\u536b\u6750|\u8017\u6750|\u8ffd\u6eaf\u7801|\u6761\u5f62\u7801\u7ba1\u7406|\u533b\u5631\u5f00\u7acb|\u533b\u5631\u6253\u5370|\u4f4f\u9662\u533b\u5631|\u95e8\u8bca\u533b\u5631|\u6536\u8d39\u9879\u76ee\u5bfc\u5165|\u533b\u5631\u9879\u76ee|\u9000\u8d39\u7533\u8bf7|\u9000\u8d39|\u533b\u4fdd\u7ed3\u7b97|\u533b\u4fdd\u90e8\u5206\u9000\u8d39|\u8bfb\u5361|\u6302\u53f7\u6536\u8d39|\u8bca\u95f4\u6302\u53f7|\u95e8\u8bca\u6302\u53f7|\u8f93\u6db2|\u76ae\u8bd5|\bVTE\b|\u89c4\u5219\u7ef4\u62a4|\u7b80\u642d\u5e73\u53f0|\u6a21\u7248\u7f16\u8f91\u5668|\u6a21\u677f\u7f16\u8f91\u5668|\u7ecf\u5178(?:\u4e91)?HIS|dayinjl|yicijl|yz_bingrenyz|gy_canshu|df-(?:web-(?!ygt|base)|mic-|agg-|bff-)/i

const CLASSIC_HIS_SYSTEM_NAMES = new Set<string>([
  '村医系统',
  '疾病报卡',
  '病区医生站',
  '门急诊医生站',
  '门诊医生站',
  '病区护士站',
  '药库管理',
  '药房管理',
  '材料库',
  '挂号收费',
  '住院收费',
  '主数据管理',
  '基础主数据',
  '医技管理',
  '医技划价',
  '手麻管理',
  '手麻系统',
  '医保管理',
  '医保管理系统',
  '规则配置管理系统',
  '病历质控',
  '病案系统',
  '病案首页',
  '电子病历',
  '急诊预检分诊',
  '急诊留观医生站',
  '急诊留观护士站',
  '皮试输液',
  '门急诊输液',
  '表单中心',
  '财务查询',
  '费用管理',
  '物资系统',
  '卫材管理',
  '不良事件',
  '传染病报卡',
  '运维管理平台',
  '临床路径',
  '体检管理',
  '康复管理',
  '移动护理',
  '移动医护',
  '检查管理',
  '检验管理',
  '院感管理',
  '患者门户'
])

type WorkflowProfileItem = Pick<
  YunxiaoWorkItem,
  | 'serialNumber'
  | 'title'
  | 'category'
  | 'typeName'
  | 'statusName'
  | 'customer'
  | 'system'
  | 'spaceName'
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

function splitSystemValues(system: string | null | undefined): string[] {
  if (!system?.trim()) {
    return []
  }
  return system
    .split(/[,\uFF0C\u3001;\uFF1B]+/)
    .map((part) => part.trim())
    .filter(Boolean)
}

function isProtectedYgtBracketContent(inner: string): boolean {
  const trimmed = inner.trim()
  if (!trimmed || YGT_NEGATION_RE.test(trimmed)) {
    return false
  }
  return (
    YGT_REPO_ANCHOR_RE.test(trimmed) ||
    YGT_EXCLUSIVE_DOMAIN_RE.test(trimmed) ||
    YGT_PURE_PLATFORM_TAG_RE.test(trimmed) ||
    YGT_POSITIVE_TOKEN_RE.test(trimmed)
  )
}

function stripLeadingTenantBracketsFromLine(line: string): string {
  const refMatch = line.match(LEADING_REFERENCE_PREFIX_RE)
  const prefix = refMatch?.[0] ?? ''
  let rest = line.slice(prefix.length)
  while (true) {
    const match = rest.match(LEADING_BRACKET_RE)
    if (!match) {
      break
    }
    const inner = (match[1] ?? match[2] ?? '').trim()
    if (isProtectedYgtBracketContent(inner)) {
      break
    }
    rest = rest.slice(match[0].length)
  }
  return `${prefix}${rest}`
}

function stripTenantPrefixBrackets(text: string): string {
  return text
    .split('\n')
    .map((line) => stripLeadingTenantBracketsFromLine(line))
    .join('\n')
}

function classifyWorkflowProfile(args: {
  rawText: string
  strippedText: string
  system?: string | null
}): YunxiaoRequirementWorkflowProfileId {
  if (!args.rawText.trim() && !args.system?.trim()) {
    return 'dfhis'
  }
  // Tier 1: explicit negation always routes to classic CloudHIS
  if (YGT_NEGATION_RE.test(args.rawText)) {
    return 'dfhis'
  }
  // Tier 2: explicit YGT repository, harness, or skill invocation anchor
  if (YGT_REPO_ANCHOR_RE.test(args.rawText)) {
    return 'ygt'
  }
  // Tier 3: structured Yunxiao classic CloudHIS system field
  const systemParts = splitSystemValues(args.system)
  const hasYgtSystem = systemParts.includes(YGT_SYSTEM_NAME)
  if (!hasYgtSystem && systemParts.some((part) => CLASSIC_HIS_SYSTEM_NAMES.has(part))) {
    return 'dfhis'
  }
  // Tier 4: YGT exclusive platform domains, preserved pure platform tags, or standalone YGT token
  const sanitizedPositive = args.strippedText.replace(YGT_NEGATION_RE, ' ')
  if (
    YGT_EXCLUSIVE_DOMAIN_RE.test(sanitizedPositive) ||
    YGT_BRACKETED_PURE_TAG_RE.test(sanitizedPositive) ||
    YGT_POSITIVE_TOKEN_RE.test(sanitizedPositive)
  ) {
    return 'ygt'
  }
  // Tier 5: classic CloudHIS clinical/subsystem domain guard against misfiled 系统=医共体
  if (CLASSIC_HIS_DOMAIN_RE.test(args.rawText)) {
    return 'dfhis'
  }
  // Tier 6: structured Yunxiao 系统 = 医共体 fallback
  if (hasYgtSystem) {
    return 'ygt'
  }
  // Tier 7: default to classic CloudHIS
  return 'dfhis'
}

export function isYgtRequirementText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) {
    return false
  }
  return (
    classifyWorkflowProfile({
      rawText: trimmed,
      strippedText: stripTenantPrefixBrackets(trimmed),
      system: null
    }) === 'ygt'
  )
}

export function resolveYunxiaoRequirementWorkflowProfile(
  item: WorkflowProfileItem
): YunxiaoRequirementWorkflowProfileId {
  // Why: item.customer contains hospital tenant names like "新疆巩留医共体" and must never trigger YGT routing.
  const rawText = compactText([
    item.serialNumber,
    item.title,
    item.typeName,
    item.statusName,
    item.category,
    item.url,
    item.notes
  ])
  const strippedText = compactText([
    item.serialNumber,
    stripTenantPrefixBrackets(item.title),
    item.typeName,
    item.statusName,
    item.category,
    item.url,
    item.notes ? stripTenantPrefixBrackets(item.notes) : null
  ])
  return classifyWorkflowProfile({
    rawText,
    strippedText,
    system: item.system ?? null
  })
}

export function buildYgtHarnessRequest(item: WorkflowProfileItem): string {
  return compactText([
    item.serialNumber,
    item.title,
    item.system ? `系统：${item.system}` : null,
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

function formatYgtWorkflowProfileInstruction(ygtItems: readonly WorkflowProfileItem[]): string {
  const targets = ygtItems
    .map((item) => {
      const target = item.serialNumber ?? item.url ?? item.title
      return `- ${target}: ${formatYgtHarnessIntakeCommand(item)}`
    })
    .join('\n')

  return `${YGT_WORKFLOW_GATE_MARKER}

命中的工作项初步路由为医共体/YGT workflow profile。YGT profile 是通用路由，不只服务某一批 DFHIS 编号。

必须执行的 YGT 流程与归档核实兜底：
- 第一条用户可见进展消息必须包含精确标记：${YGT_WORKFLOW_GATE_MARKER}。
- 先归档并核实需求正文/附件对应的真实目标仓库：确属 df-ygt-* / df-web-ygt* / df-web-base 时，必须先使用 $ygt skill（若未自动触发则手动定位 df-ygt-main 并运行下方 harness intake），按 intake 返回的 projects、standards、commands、notes 修改并验证，收尾完成独立代码 Review、实测验证、脱敏截图评论回写云效并回读无误后合入 master。
- 若归档证据证实该工单实际属于经典云 HIS 院端仓（如 df-web-* / df-mic-* / df-agg-* / df-bff-*），不要运行 YGT harness，立即切回 $yunxiao-requirement-archiver 经典 HIS 四步收尾流程。
- 页面、布局、查询栏、表格、弹窗、分栏、DevExtreme 类需求必须读取 df-web-base layout README 和 STYLE_CONSTRAINTS.md。
- 多页面、多项目或统一治理类需求必须使用 manifest、claim 和单一 integrator 收口，避免多个 agent 同时改共享布局、依赖、全局样式或 harness。
- 如果领取到父需求/总控需求，默认不要直接实现；应只做拆分、依赖梳理或验收收口，具体代码变更落到子需求、缺陷或测试任务。
- harness/plugin/installer/YGT 文档变化必须运行 selftest：node scripts/harness/ygt-workflow.mjs selftest --project main --json。

YGT harness intake 命令：
${targets}`
}

export function buildYgtWorkflowProfileInstruction(
  items: readonly WorkflowProfileItem[]
): string | null {
  const ygtItems = items.filter((item) => resolveYunxiaoRequirementWorkflowProfile(item) === 'ygt')
  if (ygtItems.length === 0) {
    return null
  }
  return formatYgtWorkflowProfileInstruction(ygtItems)
}

function summarizeManualPromptTitle(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, ' ').trim()
  if (singleLine.length <= MANUAL_PROMPT_TITLE_MAX_LENGTH) {
    return singleLine
  }
  return `${singleLine.slice(0, MANUAL_PROMPT_TITLE_MAX_LENGTH - 3).trimEnd()}...`
}

export function buildYgtManualPromptInstruction(prompt: string): string | null {
  if (!isYgtRequirementText(prompt)) {
    return null
  }
  const serialNumber = prompt.match(DFHIS_SERIAL_NUMBER_RE)?.[0]?.toUpperCase() ?? null
  const url = prompt.match(YUNXIAO_PROJEX_URL_RE)?.[0] ?? null
  return formatYgtWorkflowProfileInstruction([
    {
      serialNumber,
      title: summarizeManualPromptTitle(prompt),
      category: 'Req',
      typeName: null,
      statusName: null,
      customer: null,
      system: null,
      spaceName: null,
      priority: null,
      url
    }
  ])
}
