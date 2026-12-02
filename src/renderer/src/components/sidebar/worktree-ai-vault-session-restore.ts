import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { buildAiVaultResumeStartupForWorktree } from '../../lib/agent-session/resume/history/ai-vault-resume-command'
import { prepareAiVaultSessionForResume } from '../../lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { launchAiVaultSessionInNewTab } from '@/lib/agent-session/resume/history/launch-ai-vault-session'
import {
  activateAndRevealFolderWorkspace,
  activateAndRevealWorktree
} from '../../lib/workspace/activation/worktree-activation'
import type { AppState } from '@/store/types'
import {
  aiVaultAgentLabel,
  isAiVaultSessionResumableContent,
  type AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { resumeSleepingWorkspaceSession } from '@/lib/sleeping-workspace-session-restore'
import {
  resolveAgentRowWorkspaceTarget,
  type AgentRowWorkspaceTarget
} from './worktree-agent-session-resolution'

const VAULT_SESSION_LIMIT = 500

type OpenAgentSessionIdentity = {
  agent?: string
  sessionId: string
}

type VaultRestoreState = Pick<
  AppState,
  | 'agentStatusByPaneKey'
  | 'agentConversationsByPaneKey'
  | 'folderWorkspaces'
  | 'pendingStartupByTabId'
  | 'repos'
  | 'settings'
  | 'tabsByWorktree'
  | 'worktreesByRepo'
>

function activateRestoredWorkspace(workspaceId: string): void {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    activateAndRevealFolderWorkspace(scope.folderWorkspaceId)
    return
  }
  activateAndRevealWorktree(workspaceId)
}

function collectOpenAgentSessions(
  state: VaultRestoreState,
  workspaceId: string
): OpenAgentSessionIdentity[] {
  const tabIds = new Set((state.tabsByWorktree[workspaceId] ?? []).map((tab) => tab.id))
  const belongsToWorkspace = (worktreeId: string | undefined, paneKey: string): boolean =>
    worktreeId === workspaceId || tabIds.has(paneKey.slice(0, paneKey.indexOf(':')))
  const identities: OpenAgentSessionIdentity[] = []

  const liveEntries =
    typeof (state.agentStatusByPaneKey as { values?: unknown }).values === 'function'
      ? Array.from(state.agentStatusByPaneKey.values())
      : Object.values(
          state.agentStatusByPaneKey as unknown as Record<
            string,
            NonNullable<ReturnType<AppState['agentStatusByPaneKey']['get']>>
          >
        )
  for (const entry of liveEntries) {
    if (entry.providerSession && belongsToWorkspace(entry.worktreeId, entry.paneKey)) {
      identities.push({ agent: entry.agentType, sessionId: entry.providerSession.id })
    }
  }
  for (const conversation of Object.values(state.agentConversationsByPaneKey ?? {})) {
    if (
      belongsToWorkspace(conversation.worktreeId, conversation.paneKey) &&
      conversation.providerSession
    ) {
      identities.push({
        agent: conversation.agent,
        sessionId: conversation.providerSession.id
      })
    }
  }
  for (const [tabId, startup] of Object.entries(state.pendingStartupByTabId)) {
    if (tabIds.has(tabId) && startup.resumeProviderSession) {
      identities.push({
        agent: startup.launchAgent,
        sessionId: startup.resumeProviderSession.id
      })
    }
  }
  return identities
}

function sessionBelongsToWorkspace(
  session: AiVaultSession,
  workspace: AgentRowWorkspaceTarget
): boolean {
  if (!session.cwd) {
    return false
  }
  const sessionHostId = normalizeExecutionHostId(session.executionHostId) ?? LOCAL_EXECUTION_HOST_ID
  if (sessionHostId !== workspace.executionHostId) {
    return false
  }
  const normalizedCwd = normalizeRuntimePathForComparison(session.cwd)
  if (createNormalizedPathInsideOrEqualMatcher(workspace.path)(normalizedCwd)) {
    return true
  }
  const wslPath = parseWslUncPath(workspace.path)
  return Boolean(
    wslPath && createNormalizedPathInsideOrEqualMatcher(wslPath.linuxPath)(normalizedCwd)
  )
}

function isAlreadyOpen(
  session: AiVaultSession,
  openSessions: readonly OpenAgentSessionIdentity[]
): boolean {
  return openSessions.some(
    (open) => open.sessionId === session.sessionId && (!open.agent || open.agent === session.agent)
  )
}

function sessionTimestamp(session: AiVaultSession): number {
  return Math.max(
    Date.parse(session.modifiedAt) || 0,
    Date.parse(session.updatedAt ?? '') || 0,
    Date.parse(session.createdAt ?? '') || 0
  )
}

export function findLatestRestorableVaultSession(args: {
  sessions: readonly AiVaultSession[]
  workspace: AgentRowWorkspaceTarget
  openSessions?: readonly OpenAgentSessionIdentity[]
}): AiVaultSession | null {
  return findRestorableVaultSessions(args)[0] ?? null
}

export function findRestorableVaultSessions(args: {
  sessions: readonly AiVaultSession[]
  workspace: AgentRowWorkspaceTarget
  openSessions?: readonly OpenAgentSessionIdentity[]
}): AiVaultSession[] {
  const openSessions = args.openSessions ?? []
  return args.sessions
    .filter((session) => !session.subagent)
    .filter(isAiVaultSessionResumableContent)
    .filter((session) => sessionBelongsToWorkspace(session, args.workspace))
    .filter((session) => !isAlreadyOpen(session, openSessions))
    .sort((left, right) => sessionTimestamp(right) - sessionTimestamp(left))
}

function findCandidateSessions(
  sessions: readonly AiVaultSession[],
  state: VaultRestoreState,
  workspace: AgentRowWorkspaceTarget
): AiVaultSession[] {
  return findRestorableVaultSessions({
    sessions,
    workspace,
    openSessions: collectOpenAgentSessions(state, workspace.workspaceId)
  })
}

async function scanWorkspaceSessions(
  workspace: AgentRowWorkspaceTarget,
  force: boolean
): Promise<AiVaultSession[]> {
  if (workspace.yunxiaoRequirementId) {
    return (
      await window.api.aiVault.searchYunxiaoSessions({
        yunxiaoId: workspace.yunxiaoRequirementId
      })
    ).sessions
  }
  return (
    await window.api.aiVault.listSessions({
      limit: VAULT_SESSION_LIMIT,
      scopePaths: [workspace.path],
      executionHostScope: workspace.executionHostId,
      force
    })
  ).sessions
}

export async function scanRestorableVaultSessions(workspaceId: string): Promise<AiVaultSession[]> {
  const initialState = useAppStore.getState()
  const workspace = resolveAgentRowWorkspaceTarget(initialState, workspaceId)
  if (!workspace) {
    return []
  }
  const cached = findCandidateSessions(
    await scanWorkspaceSessions(workspace, false),
    useAppStore.getState(),
    workspace
  )
  if (cached.length > 0 || workspace.yunxiaoRequirementId) {
    return cached
  }
  return findCandidateSessions(
    await scanWorkspaceSessions(workspace, true),
    useAppStore.getState(),
    workspace
  )
}

/**
 * Auto-kill any process holding the agent session lock before resume.
 * Works for all agent types (codex, claude, etc.). Local-only.
 */
async function releaseAgentSessionLockIfNeeded(session: AiVaultSession): Promise<void> {
  if (!session.sessionId) {
    return
  }
  const holders = await window.api.agentSession.findLockHolders(session.sessionId)
  if (!holders?.length) {
    return
  }
  await Promise.all(holders.map((h) => window.api.agentSession.killLockHolder(h.pid)))
}

export async function restoreAiVaultSession(
  workspaceId: string,
  session: AiVaultSession
): Promise<boolean> {
  const state = useAppStore.getState()
  const workspace = resolveAgentRowWorkspaceTarget(state, workspaceId)
  if (!workspace || !sessionBelongsToWorkspace(session, workspace)) {
    return false
  }
  if (resumeSleepingWorkspaceSession(workspace.workspaceId, session)) {
    toast.success(
      translate(
        'auto.components.sidebar.WorktreeContextMenu.agentSessionRestored',
        '{{value0}} session restored',
        { value0: aiVaultAgentLabel(session.agent) }
      )
    )
    return true
  }
  await releaseAgentSessionLockIfNeeded(session)
  const preparedSession = await prepareAiVaultSessionForResume(session)
  const startup = buildAiVaultResumeStartupForWorktree({
    state,
    worktreeId: workspace.workspaceId,
    session: preparedSession,
    commandOverride: state.settings?.agentCmdOverrides?.[session.agent]
  })
  const launch = launchAiVaultSessionInNewTab({
    agent: session.agent,
    worktreeId: workspace.workspaceId,
    ...startup
  })
  if (launch.tabId === null) {
    const outcome = await launch.runtimeLaunch
    if (outcome.status === 'failed') {
      throw new Error(outcome.message || 'Could not restore the agent session.')
    }
  }
  activateRestoredWorkspace(workspace.workspaceId)
  toast.success(
    translate(
      'auto.components.sidebar.WorktreeContextMenu.agentSessionRestored',
      '{{value0}} session restored',
      { value0: aiVaultAgentLabel(session.agent) }
    )
  )
  return true
}

export function notifyVaultSessionRestoreFailure(error: unknown): void {
  toast.error(
    error instanceof Error
      ? error.message
      : translate(
          'auto.components.sidebar.WorktreeContextMenu.sessionRestoreFailed',
          'Could not restore the agent session.'
        )
  )
}
