import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { setYunxiaoRequirementPromptGateEnabled } from '../../../../shared/yunxiao-requirement-prompt-gate'
import { applyYunxiaoRequirementTerminalPasteGate } from './yunxiao-terminal-paste-gate'

function agentStatus(paneKey: string): AgentStatusEntry {
  return {
    paneKey,
    state: 'done',
    prompt: '',
    agentType: 'codex',
    updatedAt: 1_800_000_000_000,
    stateStartedAt: 1_800_000_000_000,
    stateHistory: []
  }
}

describe('Yunxiao terminal paste gate', () => {
  afterEach(() => {
    setYunxiaoRequirementPromptGateEnabled(false)
  })

  it('gates manual Yunxiao requirement paste for panes with a live agent row', () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    const paneKey = makePaneKey('tab-1', '11111111-1111-4111-8111-111111111111')
    const text = 'https://devops.aliyun.com/projex/req/DFHIS-31732 修一下'

    const gated = applyYunxiaoRequirementTerminalPasteGate(text, {
      tabId: 'tab-1',
      leafId: '11111111-1111-4111-8111-111111111111',
      agentStatusByPaneKey: new Map([[paneKey, agentStatus(paneKey)]])
    })

    expect(gated).toContain('Orca Yunxiao requirement workflow gate')
    expect(gated).toContain('原始用户请求：')
    expect(gated).toContain('DFHIS-31732')
  })

  it('leaves shell pane pastes unchanged', () => {
    const text = 'echo https://devops.aliyun.com/projex/req/DFHIS-31732'

    expect(
      applyYunxiaoRequirementTerminalPasteGate(text, {
        tabId: 'tab-1',
        leafId: '11111111-1111-4111-8111-111111111111',
        agentStatusByPaneKey: new Map()
      })
    ).toBe(text)
  })
})
