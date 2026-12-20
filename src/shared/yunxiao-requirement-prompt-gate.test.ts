import { afterEach, describe, expect, it } from 'vitest'
import {
  applyYunxiaoRequirementPromptGate,
  applyYunxiaoRequirementPromptGateToTerminalInput,
  containsYunxiaoRequirementReference,
  extractYunxiaoRequirementIdentifier,
  setYunxiaoRequirementPromptGateEnabled,
  shouldApplyYunxiaoRequirementPromptGate
} from './yunxiao-requirement-prompt-gate'

afterEach(() => {
  setYunxiaoRequirementPromptGateEnabled(false)
})

describe('Yunxiao requirement prompt gate', () => {
  it('detects DFHIS ids and Yunxiao requirement links', () => {
    expect(containsYunxiaoRequirementReference('处理 DFHIS-31732')).toBe(true)
    expect(containsYunxiaoRequirementReference('客户诉求 ORIGIN-11194')).toBe(true)
    expect(
      containsYunxiaoRequirementReference('https://devops.aliyun.com/projex/req/DFHIS-31732')
    ).toBe(true)
    expect(containsYunxiaoRequirementReference('plain request')).toBe(false)
  })

  it('routes ORIGIN-only prompts to read-only child lookup', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const gated = applyYunxiaoRequirementPromptGate('ORIGIN-11194 这个客户要什么')

    expect(gated).toContain('Orca Yunxiao requirement workflow gate: ORIGIN-11194')
    expect(gated).toContain('Customer Request Tracking')
    expect(gated).toContain('未定位到具体 DFHIS 子项前不得改代码')
    expect(gated).not.toContain('在需求隔离 worktree 中编辑')
    expect(gated).not.toContain('代码红线')
    expect(gated).not.toContain('Orca YGT workflow harness gate')
  })

  it('prefers DFHIS when a prompt carries both identifiers', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const prompt = 'ORIGIN-11194 已拆成 DFHIS-31732'
    const gated = applyYunxiaoRequirementPromptGate(prompt)

    expect(extractYunxiaoRequirementIdentifier(prompt)).toBe('DFHIS-31732')
    expect(gated).toContain('Orca Yunxiao requirement workflow gate: DFHIS-31732')
    expect(gated).toContain('在需求隔离 worktree 中编辑')
  })

  it('does not gate when disabled (default)', () => {
    setYunxiaoRequirementPromptGateEnabled(false)
    const prompt = 'https://devops.aliyun.com/projex/req/DFHIS-31732 修一下'
    expect(shouldApplyYunxiaoRequirementPromptGate(prompt)).toBe(false)
    expect(applyYunxiaoRequirementPromptGate(prompt)).toBe(prompt)
  })

  it('wraps manual requirement prompts with the closeout workflow gate when enabled', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const prompt = 'https://devops.aliyun.com/projex/req/DFHIS-31732 修一下'
    const gated = applyYunxiaoRequirementPromptGate(prompt)

    expect(gated).toContain('Orca Yunxiao requirement workflow gate: DFHIS-31732')
    expect(gated).toContain('执行 $yunxiao-requirement-archiver')
    expect(gated).toContain('事实卡/索引定位候选仓库')
    expect(gated).toContain('禁止因“多仓库”单一因素固定启动四个 reviewer')
    expect(gated).toContain('收尾四步必做')
    expect(gated).toContain('独立代码Review')
    expect(gated).toContain('check_data_change.py')
    expect(gated).toContain('RC_2.16.1_250514')
    expect(gated).toContain('远端无RC_2.16.1_250514禁盲建')
    expect(gated).not.toContain('低风险默认单 builder')
    expect(gated).toContain('不得为需求修改构建/锁文件')
    expect(gated).toContain('只改业务仓内已废弃的 *-api/DTO/Req/Feign 契约')
    expect(gated).toContain('先修改共享 df-his-api')
    expect(gated).toContain(`原始用户请求：\n${prompt}`)
    expect(gated.length).toBeLessThan(1_200)
  })

  it('does not trigger YGT harness for manual Gongliu 医共体 classic HIS prompts', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const prompt =
      'https://devops.aliyun.com/projex/req/DFHIS-33598 【新疆巩留医共体】村医无法开立草药处方'
    const gated = applyYunxiaoRequirementPromptGate(prompt)

    expect(gated).toContain('Orca Yunxiao requirement workflow gate: DFHIS-33598')
    expect(gated).toContain('收尾四步必做')
    expect(gated).toContain('先修改共享 df-his-api')
    expect(gated).not.toContain('Orca YGT workflow harness gate')
  })

  it('adds YGT harness instructions for manual YGT platform prompts without df-his-api or 16.1 conflicts', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const prompt = 'https://devops.aliyun.com/projex/req/DFHIS-31812 【患者360】页面体验优化'
    const gated = applyYunxiaoRequirementPromptGate(prompt)

    expect(gated).toContain('Orca Yunxiao requirement workflow gate')
    expect(gated).toContain('Orca YGT workflow harness gate')
    expect(gated).toContain('必须先使用 $ygt skill')
    expect(gated).toContain('node scripts/harness/ygt-workflow.mjs /ygt')
    expect(gated).toContain('--project auto --json')
    expect(gated).not.toContain('df-his-api')
    expect(gated).not.toContain('RC_2.16.1_250514')
  })

  it('requires evidence first when the requirement carries deepening gaps', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const prompt = `DFHIS-31732 退费后状态不对

### 待取证
待取证：退费消息消费方版本 / 在 152 环境查 mic-sapi 日志`
    const gated = applyYunxiaoRequirementPromptGate(prompt)

    expect(gated).toContain('需求带“待取证”清单')
    expect(gated).toContain('needs_clarification')
  })

  it('leaves plain requirements without the evidence-first instruction', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const gated = applyYunxiaoRequirementPromptGate('DFHIS-31732 修一下')

    expect(gated).not.toContain('需求带“待取证”清单')
  })

  it('does not wrap already gated or todo-pool prompts again', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const gated = applyYunxiaoRequirementPromptGate('DFHIS-31732')

    expect(shouldApplyYunxiaoRequirementPromptGate(gated)).toBe(false)
    expect(applyYunxiaoRequirementPromptGate(gated)).toBe(gated)
    expect(shouldApplyYunxiaoRequirementPromptGate('Yunxiao todo pool claim:\nDFHIS-31732')).toBe(
      false
    )
    expect(
      shouldApplyYunxiaoRequirementPromptGate('Orca Yunxiao review handoff: DFHIS-31732')
    ).toBe(false)
  })

  it('does not rewrite dispatched worker prompts', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const prompt =
      'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\nDFHIS-31732'

    expect(applyYunxiaoRequirementPromptGate(prompt)).toBe(prompt)
  })

  it('gates bare terminal input as bracketed paste and preserves submit', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const gated = applyYunxiaoRequirementPromptGateToTerminalInput('DFHIS-31732\r')

    expect(gated.startsWith('\u001b[200~')).toBe(true)
    expect(gated).toContain('Orca Yunxiao requirement workflow gate')
    expect(gated).toContain('原始用户请求：\rDFHIS-31732')
    expect(gated.endsWith('\u001b[201~\r')).toBe(true)
  })

  it('gates bracketed terminal paste without leaking framing into the prompt', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const gated = applyYunxiaoRequirementPromptGateToTerminalInput(
      '\u001b[200~https://devops.aliyun.com/projex/req/DFHIS-31732\u001b[201~'
    )

    expect(gated.startsWith('\u001b[200~')).toBe(true)
    expect(gated).toContain('Orca Yunxiao requirement workflow gate')
    expect(gated).toContain('原始用户请求：\rhttps://devops.aliyun.com/projex/req/DFHIS-31732')
    expect(gated.split('\u001b[200~')).toHaveLength(2)
    expect(gated.split('\u001b[201~')).toHaveLength(2)
  })
})
