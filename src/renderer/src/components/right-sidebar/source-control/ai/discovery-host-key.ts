import { useMemo } from 'react'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { getRuntimeGitRepoDiscoveryHostKey } from '../../../../runtime/source-control/git/runtime-git-client-context'
import { getCommitMessageModelDiscoveryHostKeyForLocalRuntime } from '../../../../../../shared/source-control/ai/generation/commit-message-host-key'
import type { SourceControlAiControllerParams } from './controller-types'

export function getSourceControlAiControllerDiscoveryHostKey(
  target: SourceControlAiControllerParams['target'],
  activeConnectionId: string | null | undefined,
  wslDistro?: string | null,
  repo?: { connectionId?: string | null; executionHostId?: string | null } | null
): string {
  const baseKey = getRuntimeGitRepoDiscoveryHostKey(
    target ?? { kind: 'local' },
    repo,
    activeConnectionId
  )
  // Why: local WSL agents route auxiliary models per distro, not as the plain local host.
  return baseKey === 'local' && wslDistro
    ? getCommitMessageModelDiscoveryHostKeyForLocalRuntime(wslDistro)
    : baseKey
}

export function useSourceControlAiDiscoveryHostKey(
  target: SourceControlAiControllerParams['target'],
  activeConnectionId: string | null | undefined,
  repo?: { connectionId?: string | null; executionHostId?: string | null } | null
): string {
  const { agentRuntime } = useActiveProjectSkillRuntime()
  const wslDistro = agentRuntime?.runtime === 'wsl' ? agentRuntime.wslDistro : undefined
  return useMemo(
    () => getSourceControlAiControllerDiscoveryHostKey(target, activeConnectionId, wslDistro, repo),
    [activeConnectionId, repo, target, wslDistro]
  )
}
