import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp/orca-user-data'
  }
}))

import { qoderHookService, qoderCnHookService } from '../qoder/hook-service'
import { qwenCodeHookService } from '../qwen-code/hook-service'
import { codexHookService } from '../codex/hooks/installation/hook-service'
import { droidHookService } from '../droid/hook-service'
import { cursorHookService } from '../cursor/hook-service'
import { commandCodeHookService } from '../command-code/hook-service'
import { codebuddyHookService } from '../codebuddy/hook-service'
import { antigravityHookService } from '../antigravity/hooks/hook-service'
import { geminiHookService } from '../gemini/hook-service'
import { ampHookService } from '../amp/hook-service'
import { claudeHookService } from '../claude/hook-service'
import { grokHookService } from '../grok/hook-service'
import { copilotHookService } from '../copilot/hook-service'
import { hermesHookService } from '../hermes/hook-service'
import { devinHookService } from '../devin/hook-service'
import { kimiHookService } from '../kimi/hook-service'
import { museHookService } from '../muse/hook-service'
import { zcodeHookService } from '../zcode/hook-service'
import { dshHookService } from '../dsh/hook-service'
import { jcodeHookService } from '../jcode/hook-service'
import { kiroHookService } from '../kiro/hook-service'
import { openClaudeHookService } from '../openclaude/hook-service'
import { REMOTE_MANAGED_HOOK_INSTALLER_AGENTS } from './installation/remote-managed-hook-installers'
import { MANAGED_AGENT_HOOK_INSTALLERS } from './installation/managed-agent-hook-registry'

describe('remote managed hook installer registration', () => {
  // Why: Droid (and Copilot) each shipped a working installRemote but were never
  // registered in REMOTE_MANAGED_HOOK_INSTALLERS, so their status silently never
  // appeared over SSH (issue #7253). Guard the whole bug class, not one agent:
  // every locally-managed hook service that implements installRemote MUST be
  // wired into the remote installer.
  it('registers every managed agent that implements installRemote in the remote installer (issue #7253)', () => {
    const servicesByAgent = new Map<string, { installRemote?: unknown }>([
      ['claude', claudeHookService],
      ['openclaude', openClaudeHookService],
      ['codex', codexHookService as { installRemote?: unknown }],
      ['gemini', geminiHookService],
      ['qoder', qoderHookService],
      ['qoder-cn', qoderCnHookService],
      ['qwen-code', qwenCodeHookService],
      ['codebuddy', codebuddyHookService],
      ['antigravity', antigravityHookService],
      ['amp', ampHookService],
      ['cursor', cursorHookService],
      ['droid', droidHookService],
      ['command-code', commandCodeHookService],
      ['grok', grokHookService],
      ['copilot', copilotHookService],
      ['hermes', hermesHookService],
      ['devin', devinHookService],
      ['kimi', kimiHookService],
      ['muse', museHookService],
      ['zcode', zcodeHookService],
      ['dsh', dshHookService],
      ['jcode', jcodeHookService],
      ['kiro', kiroHookService]
    ])

    // Guard against a service silently missing from the map above as new agents land.
    for (const [agent] of MANAGED_AGENT_HOOK_INSTALLERS) {
      expect(servicesByAgent.has(agent)).toBe(true)
    }

    const registered = new Set<string>(REMOTE_MANAGED_HOOK_INSTALLER_AGENTS)
    const missing: string[] = []
    for (const [agent, service] of servicesByAgent) {
      if (typeof service.installRemote === 'function' && !registered.has(agent)) {
        missing.push(agent)
      }
    }
    expect(missing).toEqual([])
  })
})
