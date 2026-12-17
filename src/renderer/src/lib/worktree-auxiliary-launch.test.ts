import { afterEach, describe, expect, it, vi } from 'vitest'

const call = vi.fn()
const ownerEnvironment = vi.fn()
const state = { settings: { activeRuntimeEnvironmentId: 'focused-other-host' } }
vi.mock('@/store', () => ({ useAppStore: { getState: () => state } }))
vi.mock('./workspace/ownership/worktree-runtime-owner', () => ({
  runtimeEnvironmentIdOrLocalUnlessTwin: (...args: unknown[]) => ownerEnvironment(...args)
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: (...args: unknown[]) => call(...args)
}))

import { resolveWorktreeAuxiliaryLaunch } from './worktree-auxiliary-launch'

afterEach(() => vi.clearAllMocks())

describe('workspace auxiliary launch route', () => {
  it('resolves the review model on the workspace owner instead of the focused host', async () => {
    ownerEnvironment.mockReturnValue('workspace-owner')
    call.mockResolvedValue({ agentId: 'codex', modelId: 'owner-review-model', hostKey: 'local' })
    const result = await resolveWorktreeAuxiliaryLaunch({
      worktreeId: 'folder:one',
      task: 'review',
      primaryAgent: 'kimi',
      agentOverride: 'codex'
    })
    expect(ownerEnvironment).toHaveBeenCalledWith(state, 'folder:one')
    expect(call).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'workspace-owner' },
      'auxiliary.resolveLaunch',
      { worktree: 'id:folder:one', task: 'review', primaryAgent: 'kimi', agentOverride: 'codex' }
    )
    expect(result.modelId).toBe('owner-review-model')
  })
})
