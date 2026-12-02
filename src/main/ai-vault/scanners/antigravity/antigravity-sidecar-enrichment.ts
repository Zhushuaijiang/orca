import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { buildAiVaultResumeCommand } from '../../../../shared/ai-vault/resume/ai-vault-resume-command'
import {
  ANTIGRAVITY_ACP_HOME,
  antigravitySessionOrigin
} from '../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import type { SessionFileCandidate } from '../../session-scanner-types'
import { parseJsonObject } from '../../parsing/session-json-object'
import { observeAntigravityOriginMetadataSidecar } from './antigravity-metadata-sidecar'
import {
  readAntigravitySummariesIndex,
  type AntigravitySummariesIndex
} from './antigravity-summaries-db'
import {
  findAntigravityWorkspace,
  indexAntigravityHistory,
  readLocalAntigravityHistory,
  type AntigravityWorkspaceIndex
} from './session-scanner-antigravity-history'
import {
  antigravityCachePath,
  antigravityMetadataWorkspaces
} from './session-scanner-antigravity-metadata'
import {
  antigravityAcpSessionMetadataPath,
  antigravityHistoryPathFromTranscriptPath,
  antigravitySummariesDbPath
} from './session-scanner-antigravity-paths'

type CachedAntigravityMetadata = {
  historyIndex: AntigravityWorkspaceIndex
  cachePaths: Map<string, string | null>
  summaries: AntigravitySummariesIndex
}

const METADATA_CACHE_LIMIT = 8
const metadataCache = new Map<string, CachedAntigravityMetadata>()

export function resetAntigravitySidecarCacheForTests(): void {
  metadataCache.clear()
}

export async function enrichAntigravitySessionFromSidecar(
  candidate: SessionFileCandidate,
  foldSession: AiVaultSession | null,
  platform: NodeJS.Platform,
  signal?: AbortSignal
): Promise<{ session: AiVaultSession | null; refused: boolean }> {
  if (!foldSession) {
    return { session: null, refused: false }
  }
  const historyPath =
    candidate.antigravityHistoryPath ??
    antigravityHistoryPathFromTranscriptPath(candidate.file.path)
  if (!historyPath) {
    return { session: foldSession, refused: false }
  }
  if (antigravitySessionOrigin(candidate.file.path) === ANTIGRAVITY_ACP_HOME) {
    return enrichAcpSession(candidate, foldSession, historyPath, platform, signal)
  }

  const sidecar =
    candidate.file.sidecar ??
    (await observeAntigravityOriginMetadataSidecar(historyPath, signal)).sidecar
  if (sidecar === 'none') {
    return { session: foldSession, refused: false }
  }
  if (sidecar === 'unknown') {
    return { session: foldSession, refused: true }
  }

  const cacheKey = `${historyPath}\0${sidecar.path}\0${sidecar.mtimeMs}\0${sidecar.sizeBytes}`
  let metadata = metadataCache.get(cacheKey)
  if (!metadata) {
    try {
      const [history, conversationMetadata, projects, lastConversations, summaries] =
        await Promise.all([
          readLocalAntigravityHistory(historyPath, signal),
          readLocalAntigravityHistory(
            antigravityCachePath(historyPath, 'conversation_metadata.json'),
            signal
          ),
          readLocalAntigravityHistory(antigravityCachePath(historyPath, 'projects.json'), signal),
          readLocalAntigravityHistory(
            antigravityCachePath(historyPath, 'last_conversations.json'),
            signal
          ),
          readAntigravitySummariesIndex(antigravitySummariesDbPath(historyPath), signal)
        ])
      const baseHistoryIndex = indexAntigravityHistory(history)
      const { paths: cachePaths, workspaceUriPathById } = antigravityMetadataWorkspaces({
        metadata: conversationMetadata,
        projects,
        lastConversations
      })
      for (const [id, path] of cachePaths) {
        if (!baseHistoryIndex.byId.has(id)) {
          baseHistoryIndex.byId.set(id, path)
        } else if (baseHistoryIndex.byId.get(id) !== path) {
          baseHistoryIndex.byId.set(id, null)
        }
      }
      const historyIndex: AntigravityWorkspaceIndex = {
        ...baseHistoryIndex,
        workspaceUriPathById
      }
      const nextMetadata: CachedAntigravityMetadata = { historyIndex, cachePaths, summaries }
      metadata = nextMetadata
      if (metadataCache.size >= METADATA_CACHE_LIMIT) {
        const oldest = metadataCache.keys().next().value
        if (oldest !== undefined) {
          metadataCache.delete(oldest)
        }
      }
      metadataCache.set(cacheKey, nextMetadata)
    } catch (error) {
      throwIfAiVaultScanCancelled(signal)
      if (error instanceof Error && error.name === 'AbortError') {
        throw error
      }
      if (error instanceof WslTranscriptFsError) {
        return { session: foldSession, refused: true }
      }
      return { session: foldSession, refused: false }
    }
  } else {
    metadataCache.delete(cacheKey)
    metadataCache.set(cacheKey, metadata)
  }

  const summary = metadata.summaries.get(foldSession.sessionId)
  let cwd: string | null
  if (metadata.cachePaths.has(foldSession.sessionId)) {
    const cachedPath = metadata.cachePaths.get(foldSession.sessionId) ?? null
    cwd =
      cachedPath !== null && (!summary?.workspace || summary.workspace === cachedPath)
        ? cachedPath
        : null
  } else if (summary?.workspace) {
    cwd = summary.workspace
  } else {
    cwd = findAntigravityWorkspace(foldSession, metadata.historyIndex)
  }
  const summaryTitle = summary?.title ? normalizeTitleText(summary.title) : null
  return {
    session: mergeAntigravityMetadata(foldSession, cwd, summaryTitle, platform),
    refused: false
  }
}

async function enrichAcpSession(
  candidate: SessionFileCandidate,
  foldSession: AiVaultSession,
  historyPath: string,
  platform: NodeJS.Platform,
  signal?: AbortSignal
): Promise<{ session: AiVaultSession; refused: boolean }> {
  if (candidate.file.sidecar === 'none') {
    return { session: foldSession, refused: false }
  }
  if (candidate.file.sidecar === 'unknown') {
    return { session: foldSession, refused: true }
  }
  try {
    const raw = await readLocalAntigravityHistory(
      antigravityAcpSessionMetadataPath(historyPath, foldSession.sessionId),
      signal
    )
    const parsed = parseJsonObject(raw ?? '')
    const cwd = typeof parsed?.cwd === 'string' ? parsed.cwd.trim() : ''
    const resolvedCwd = cwd && cwd.length <= 4096 ? cwd : null
    return {
      session: mergeAntigravityMetadata(foldSession, resolvedCwd, null, platform),
      refused: false
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    return {
      session: foldSession,
      refused: error instanceof WslTranscriptFsError
    }
  }
}

function mergeAntigravityMetadata(
  session: AiVaultSession,
  cwd: string | null,
  summaryTitle: string | null,
  platform: NodeJS.Platform
): AiVaultSession {
  const nextCwd = session.cwd ?? cwd
  const nextTitle = summaryTitle || session.title
  const nextTitleKind = summaryTitle ? 'named' : session.titleKind
  if (
    nextCwd === session.cwd &&
    nextTitle === session.title &&
    nextTitleKind === session.titleKind
  ) {
    return session
  }
  const merged: AiVaultSession = {
    ...session,
    cwd: nextCwd,
    title: nextTitle,
    ...(nextTitleKind ? { titleKind: nextTitleKind } : {})
  }
  if (nextCwd === session.cwd) {
    return merged
  }
  return {
    ...merged,
    resumeCommand: buildAiVaultResumeCommand({
      agent: merged.agent,
      sessionId: merged.sessionId,
      resumeFilePath: merged.filePath,
      cwd: nextCwd,
      platform
    })
  }
}
