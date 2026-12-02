import { useAppStore } from '../../store'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { runtimeTargetForOwnerEnvironment } from '../../runtime/rpc/targets/runtime-client-target'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export function useAuxiliaryExecutionHost(settings: GlobalSettings): string {
  const worktree = useAppStore((state) => state.activeWorktreeId)
  const host = useAppStore((state) =>
    getResolvedExecutionHostIdForWorktree(state, state.activeWorktreeId)
  )
  const { agentRuntime } = useActiveProjectSkillRuntime()
  if (!worktree) {
    const target = runtimeTargetForOwnerEnvironment(settings.activeRuntimeEnvironmentId ?? null)
    return target.kind === 'environment' ? `runtime:${target.environmentId}` : 'local'
  }
  if (!host) {
    return 'unknown'
  }
  return host === 'local' && agentRuntime?.runtime === 'wsl' && agentRuntime.wslDistro
    ? `wsl:${agentRuntime.wslDistro}`
    : host
}
