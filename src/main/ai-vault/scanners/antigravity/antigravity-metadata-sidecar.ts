import { basename, dirname } from 'node:path'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultScanIssueText } from '../../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import {
  ANTIGRAVITY_ACP_HOME,
  antigravitySessionOrigin
} from '../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { wslGatedStat } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { SessionSidecarObservation } from '../../parse-cache/session-sidecar-stat'
import { isMissingTranscriptPathError } from '../../discovery/session-path-absence'
import { recordSessionScanIssue } from '../../parsing/session-scan-issues'
import type { SessionFileDiscovery } from '../../session-scanner-types'
import { antigravityCachePath } from './session-scanner-antigravity-metadata'
import {
  antigravityAcpSessionMetadataPath,
  antigravityConversationIdFromTranscriptPath,
  antigravityHistoryPathForBrainDir,
  antigravityHistoryPathFromTranscriptPath,
  antigravitySummariesDbPath
} from './session-scanner-antigravity-paths'

export function antigravityAcpDependencyPath(filePath: string): string | undefined {
  if (antigravitySessionOrigin(filePath) !== ANTIGRAVITY_ACP_HOME) {
    return undefined
  }
  const sessionId = antigravityConversationIdFromTranscriptPath(filePath)
  const historyPath = antigravityHistoryPathFromTranscriptPath(filePath)
  return sessionId && historyPath
    ? antigravityAcpSessionMetadataPath(historyPath, sessionId)
    : undefined
}

export async function attachAntigravityMetadataSidecars(
  discovery: SessionFileDiscovery,
  issues: AiVaultScanIssue[],
  signal?: AbortSignal
): Promise<SessionFileDiscovery> {
  if (discovery.files.length === 0 && (discovery.scopeFiles?.length ?? 0) === 0) {
    return discovery
  }
  if (basename(dirname(discovery.rootDir)) === ANTIGRAVITY_ACP_HOME) {
    return discovery
  }
  const historyPath = antigravityHistoryPathForBrainDir(discovery.rootDir)
  const { sidecar, refusedPath } = await observeAntigravityOriginMetadataSidecar(
    historyPath,
    signal
  )
  if (sidecar === 'unknown') {
    recordSessionScanIssue(issues, {
      agent: 'antigravity',
      path: refusedPath ?? discovery.rootDir,
      ...aiVaultScanIssueText('sessionMetadataUnreadable')
    })
  }
  return {
    ...discovery,
    files: discovery.files.map((file) => ({ ...file, sidecar })),
    ...(discovery.scopeFiles
      ? { scopeFiles: discovery.scopeFiles.map((file) => ({ ...file, sidecar })) }
      : {})
  }
}

export async function observeAntigravityOriginMetadataSidecar(
  historyPath: string,
  signal?: AbortSignal
): Promise<{ sidecar: SessionSidecarObservation; refusedPath?: string }> {
  const summariesDbPath = antigravitySummariesDbPath(historyPath)
  const candidates = [
    summariesDbPath,
    `${summariesDbPath}-wal`,
    historyPath,
    antigravityCachePath(historyPath, 'conversation_metadata.json'),
    antigravityCachePath(historyPath, 'projects.json'),
    antigravityCachePath(historyPath, 'last_conversations.json')
  ]
  const found: { path: string; mtimeMs: number; sizeBytes: number }[] = []
  let refusedPath: string | undefined
  for (const path of candidates) {
    throwIfAiVaultScanCancelled(signal)
    try {
      const stat = await wslGatedStat(path, 'scan', signal)
      if (stat.isFile()) {
        found.push({ path, mtimeMs: stat.mtimeMs, sizeBytes: stat.size })
      }
    } catch (error) {
      throwIfAiVaultScanCancelled(signal)
      if (error instanceof Error && error.name === 'AbortError') {
        throw error
      }
      if (!isMissingTranscriptPathError(error)) {
        refusedPath ??= path
      }
    }
  }
  if (refusedPath) {
    return { sidecar: 'unknown', refusedPath }
  }
  if (found.length === 0) {
    return { sidecar: 'none' }
  }
  return {
    sidecar: {
      path: found.map((entry) => entry.path).join('\n'),
      mtimeMs: Math.max(...found.map((entry) => entry.mtimeMs)),
      sizeBytes: found.reduce((sum, entry) => sum + entry.sizeBytes, 0)
    }
  }
}
