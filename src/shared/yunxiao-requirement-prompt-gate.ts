import type { YunxiaoRequirementContractSnapshot } from './yunxiao-types'
import { hasDeepeningEvidenceGaps } from './requirement-deepening'
import { buildYgtManualPromptInstruction } from './yunxiao-requirement-workflow-profile'

const DFHIS_WORK_ITEM_RE = /\bDFHIS-\d+\b/i
const ORIGIN_WORK_ITEM_RE = /\bORIGIN-\d+\b/i
const YUNXIAO_WORK_ITEM_URL_RE = /https?:\/\/devops\.aliyun\.com\/projex\/\S+/i
const YUNXIAO_GATE_MARKER = 'Orca Yunxiao requirement workflow gate'
const SOURCE_PROMPT_PREVIEW_LIMIT = 2048
const TERMINAL_SUBMIT = '\r'
const BRACKETED_PASTE_START = '\u001b[200~'
const BRACKETED_PASTE_END = '\u001b[201~'

let gateEnabled = false

export function setYunxiaoRequirementPromptGateEnabled(enabled: boolean): void {
  gateEnabled = enabled
}

export const YUNXIAO_DFHIS_CODE_CONSTRAINTS = `代码红线：不得为需求修改构建/锁文件、切换为本地 project 依赖，或只改业务仓内已废弃的 *-api/DTO/Req/Feign 契约。确需契约变更时先修改共享 df-his-api，并记录发布与调用方编译计划；路径不清则停止编辑并标记 needs_clarification/blocked。`

export const YUNXIAO_DEEPENING_EVIDENCE_GAP_INSTRUCTION = `需求带“待取证”清单：动手前逐条取证，把结论写回 Requirement Contract；取不到的条目标记 needs_clarification，不得凭猜测编辑代码。`

export const YUNXIAO_CLOSEOUT_WORKFLOW = `收尾四步必做（零跳过）：①独立代码Review（0 P0/P1复审通过）；②真实测试验证（单测/构建/运行或UI，涉SQL须按 http://192.168.1.10:18100/s/iYe53rCGTZgzFFY/download 过 check_data_change.py 退出码0）；③验证结果与脱敏截图评论回写云效并回读无误；④全部通过且无冲突后隔离worktree合入16.1（RC_2.16.1_250514）显式推送并 ls-remote 回读远端SHA（须有DFHIS单号、分支含DFHIS-*、commit用精确云效URL）。防误合守卫：任一步失败/冲突严禁推16.1；非标准16.1仓按仓契约（df-web-vte双合16.1+15.3、qc-ai/YGT合master、df-his-api合dev、指定非16.1线按指定线、远端无RC_2.16.1_250514禁盲建）。详表见 delivery-workflow.md。`

export const YUNXIAO_REQUIREMENT_COMPACT_WORKFLOW = `执行 $yunxiao-requirement-archiver：先归档证据并建精简 Requirement Contract，用事实卡/索引定位候选仓库，在需求隔离 worktree 中编辑；禁止因“多仓库”单一因素固定启动四个 reviewer，但全部改动须经独立代码 Review。${YUNXIAO_CLOSEOUT_WORKFLOW}按当前阶段读 skill references，禁一次全量加载。`

export const YUNXIAO_YGT_COMPACT_WORKFLOW = `仅先归档证据并核实实际目标仓库（即便上游引导提到 archiver 也不直接套经典 HIS 规则）：确属医共体平台仓（df-ygt-* / df-web-ygt* / df-web-base）则全程走 $ygt + df-ygt-main harness（独立 Review + 实测 + 脱敏截图评论回写云效并回读无误后落 master，不套经典 HIS 共享契约或发布线）；若归档证实属经典云 HIS 院端仓，立即切回 $yunxiao-requirement-archiver 经典 HIS 四步收尾流程。`

export const YUNXIAO_ORIGIN_COMPACT_WORKFLOW = `执行 $yunxiao-requirement-archiver 的 Customer Request Tracking：ORIGIN 是客户诉求父项，先按 parentId 查子项 DFHIS 并输出只读台账；未定位到具体 DFHIS 子项前不得改代码、不得回写或流转工作项。`

export type ManualYunxiaoRequirementGate = {
  identifier: string
  source: 'manual-prompt'
  sourcePromptPreview: string
  requirementContract: YunxiaoRequirementContractSnapshot | null
  lastCompletionBlocker: string | null
  createdAt: number
  updatedAt: number
}

const SKIP_MARKERS = [
  YUNXIAO_GATE_MARKER,
  'Yunxiao todo pool claim:',
  'Orca Yunxiao review handoff',
  'yunxiaoRequirementOutcomes',
  'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.'
]

export function containsYunxiaoRequirementReference(prompt: string): boolean {
  return (
    DFHIS_WORK_ITEM_RE.test(prompt) ||
    ORIGIN_WORK_ITEM_RE.test(prompt) ||
    YUNXIAO_WORK_ITEM_URL_RE.test(prompt)
  )
}

export function extractYunxiaoRequirementIdentifier(prompt: string): string | null {
  const dfhisId = prompt.match(DFHIS_WORK_ITEM_RE)?.[0]
  if (dfhisId) {
    return dfhisId.toUpperCase()
  }
  return prompt.match(ORIGIN_WORK_ITEM_RE)?.[0]?.toUpperCase() ?? null
}

export function shouldApplyYunxiaoRequirementPromptGate(prompt: string): boolean {
  if (!gateEnabled) {
    return false
  }
  const trimmed = prompt.trim()
  return (
    trimmed.length > 0 &&
    containsYunxiaoRequirementReference(trimmed) &&
    !SKIP_MARKERS.some((marker) => trimmed.includes(marker))
  )
}

export function applyYunxiaoRequirementPromptGate(prompt: string): string {
  if (!shouldApplyYunxiaoRequirementPromptGate(prompt)) {
    return prompt
  }
  const originOnly = !DFHIS_WORK_ITEM_RE.test(prompt) && ORIGIN_WORK_ITEM_RE.test(prompt)
  const workflowProfileInstruction = originOnly ? null : buildYgtManualPromptInstruction(prompt)
  const isYgtPrompt = !originOnly && workflowProfileInstruction !== null
  const evidenceGapInstruction = hasDeepeningEvidenceGaps(prompt)
    ? `${YUNXIAO_DEEPENING_EVIDENCE_GAP_INSTRUCTION}\n\n`
    : ''
  const codeConstraintBlock =
    originOnly || isYgtPrompt ? '' : `${YUNXIAO_DFHIS_CODE_CONSTRAINTS}\n\n`
  const workflow = originOnly
    ? YUNXIAO_ORIGIN_COMPACT_WORKFLOW
    : isYgtPrompt
      ? YUNXIAO_YGT_COMPACT_WORKFLOW
      : YUNXIAO_REQUIREMENT_COMPACT_WORKFLOW
  const identifier = extractYunxiaoRequirementIdentifier(prompt) ?? '云效工作项'
  return `${YUNXIAO_GATE_MARKER}: ${identifier}

用户可见内容使用中文。${workflow}

${workflowProfileInstruction ? `${workflowProfileInstruction}\n\n` : ''}${evidenceGapInstruction}${codeConstraintBlock}原始用户请求：
${prompt}`
}

function sanitizeTerminalPasteText(text: string): string {
  return text.split('\u001b').join('\u241b')
}

function wrapTerminalBracketedPasteText(text: string): string {
  return `${BRACKETED_PASTE_START}${sanitizeTerminalPasteText(text.replace(/\r?\n/g, TERMINAL_SUBMIT))}${BRACKETED_PASTE_END}`
}

function splitTerminalSubmitSuffix(input: string): { body: string; suffix: string } {
  return input.endsWith(TERMINAL_SUBMIT)
    ? { body: input.slice(0, -TERMINAL_SUBMIT.length), suffix: TERMINAL_SUBMIT }
    : { body: input, suffix: '' }
}

export function applyYunxiaoRequirementPromptGateToTerminalInput(input: string): string {
  const { body, suffix } = splitTerminalSubmitSuffix(input)
  if (body.startsWith(BRACKETED_PASTE_START)) {
    const endIndex = body.lastIndexOf(BRACKETED_PASTE_END)
    if (endIndex !== -1) {
      const pasted = body.slice(BRACKETED_PASTE_START.length, endIndex)
      const tail = body.slice(endIndex + BRACKETED_PASTE_END.length)
      if (tail.length === 0 && shouldApplyYunxiaoRequirementPromptGate(pasted)) {
        return `${wrapTerminalBracketedPasteText(applyYunxiaoRequirementPromptGate(pasted))}${suffix}`
      }
    }
  }
  if (!shouldApplyYunxiaoRequirementPromptGate(body)) {
    return input
  }
  return `${wrapTerminalBracketedPasteText(applyYunxiaoRequirementPromptGate(body))}${suffix}`
}

export function createManualYunxiaoRequirementGate(
  prompt: string,
  existing?: ManualYunxiaoRequirementGate | null,
  now = Date.now()
): ManualYunxiaoRequirementGate | null {
  const identifier = extractYunxiaoRequirementIdentifier(prompt)
  if (!identifier) {
    return null
  }
  return {
    identifier,
    source: 'manual-prompt',
    sourcePromptPreview: prompt.trim().slice(0, SOURCE_PROMPT_PREVIEW_LIMIT),
    requirementContract:
      existing?.identifier === identifier ? (existing.requirementContract ?? null) : null,
    lastCompletionBlocker:
      existing?.identifier === identifier ? (existing.lastCompletionBlocker ?? null) : null,
    createdAt: existing?.identifier === identifier ? existing.createdAt : now,
    updatedAt: now
  }
}
