import './dispatch/testing/unused-default-rpc-methods.test-fixture'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { RpcDispatcher } from './dispatcher'
import type { RpcRequest } from './core'
import type { OrcaRuntimeService } from '../orca-runtime'
import { TERMINAL_METHODS } from './methods/terminal/terminal'
import { noClientBrowserPages } from './testing/no-client-browser-pages.test-fixtures'
import { setYunxiaoRequirementPromptGateEnabled } from '../../../shared/yunxiao-requirement-prompt-gate'

function stubRuntime(): {
  runtime: OrcaRuntimeService
  sendTerminal: ReturnType<typeof vi.fn>
} {
  const sendTerminal = vi.fn().mockResolvedValue({
    handle: 'terminal-1',
    accepted: true,
    bytesWritten: 1
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow OrcaRuntimeService stub providing only the parts exercised by terminal.send in this test.
  const runtime = {
    parts: {
      host: {
        getRuntimeId: () => 'test-runtime'
      },
      browser: noClientBrowserPages,
      chatHost: {
        ensureStructuredAgentSessionHost: vi.fn().mockResolvedValue(null)
      },
      resume: {
        wakeSleptAgentHandle: vi.fn().mockResolvedValue(undefined),
        resolveTerminalResumeScopeForHandle: vi.fn().mockReturnValue(null)
      },
      records: {
        resolveLiveLeafForHandle: vi.fn().mockReturnValue({ ptyId: 'pty-1' }),
        getLiveTerminalPaneKey: vi.fn().mockReturnValue(null)
      },
      views: {
        getDriver: vi.fn().mockReturnValue({ kind: 'desktop' }),
        beginMobileInputFloor: vi.fn(() => ({
          commit: async () => {},
          rollback: vi.fn()
        }))
      },
      agents: {
        getTerminalAgentStatus: vi.fn().mockResolvedValue({
          handle: 'terminal-1',
          isRunningAgent: true,
          status: 'working'
        })
      },
      launches: {
        hookSilentSendGuard: {
          isApprovalUnseen: vi.fn().mockResolvedValue(false)
        }
      },
      mail: {
        isTerminalRunningSettledPromptAgent: vi.fn().mockResolvedValue(false)
      },
      input: {
        sendTerminal
      }
    }
  } as unknown as OrcaRuntimeService
  return { runtime, sendTerminal }
}

function makeRequest(method: string, params?: unknown): RpcRequest {
  return { id: 'req-1', authToken: 'tok', method, params }
}

describe('terminal send Yunxiao prompt gate', () => {
  it('gates manual Yunxiao text for guarded terminal sends', async () => {
    // Why: the prompt gate is settings-gated and defaults off; enable it for this gating case.
    setYunxiaoRequirementPromptGateEnabled(true)
    onTestFinished(() => setYunxiaoRequirementPromptGateEnabled(false))
    const { runtime, sendTerminal } = stubRuntime()
    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_METHODS })

    const response = await dispatcher.dispatch(
      makeRequest('terminal.send', {
        terminal: 'terminal-1',
        text: 'https://devops.aliyun.com/projex/req/DFHIS-31732 修一下',
        requireAgentStatus: 'sendable',
        client: { id: 'desktop-1', type: 'desktop' }
      })
    )

    expect(response.ok).toBe(true)
    expect(sendTerminal).toHaveBeenCalledWith(
      'terminal-1',
      expect.objectContaining({
        text: expect.stringContaining('Orca Yunxiao requirement workflow gate')
      }),
      expect.any(Object)
    )
  })
})
