import { useAppStore } from '../../store'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'

export function useAuxiliaryExecutionHost(): string {
  const worktree = useAppStore((state) => state.activeWorktreeId)
  const host = useAppStore((state) =>
    getResolvedExecutionHostIdForWorktree(state, state.activeWorktreeId)
  )
  const { agentRuntime } = useActiveProjectSkillRuntime()
  if (!worktree) {
    return 'local'
  }
  if (!host) {
    return 'unknown'
  }
  return host === 'local' && agentRuntime?.runtime === 'wsl' && agentRuntime.wslDistro
    ? `wsl:${agentRuntime.wslDistro}`
    : host
}
