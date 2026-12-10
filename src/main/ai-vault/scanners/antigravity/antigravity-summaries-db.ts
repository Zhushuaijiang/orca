import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { wasWslDistroLastSeenRunningSettled } from '../../../wsl/discovery/wsl-background-distro-gate'
import { WSL_TRANSCRIPT_RUNNING_LEASE_MS } from '../../../native-chat/transcript-filesystem/wsl-transcript-running-admission'
import { wslGatedStat } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { getNativeOpenCodeSqliteClient } from '../opencode/reader-transport/session-scanner-opencode-sqlite-shared-client'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import {
  parseAntigravityWorkspaceUris,
  type AntigravityConversationSummaryRow
} from './antigravity-summaries-uris'

export { parseAntigravityWorkspaceUris, type AntigravityConversationSummaryRow }

export type AntigravitySummariesIndex = Map<string, AntigravityConversationSummaryRow>

const INDEX_CACHE_LIMIT = 8

const summariesCache = new Map<string, { signature: string; index: AntigravitySummariesIndex }>()

export function resetAntigravitySummariesCacheForTests(): void {
  summariesCache.clear()
}

/** Read Antigravity 1.5+ conversation_summaries.db when present as a regular file. */
export async function readAntigravitySummariesIndex(
  dbPath: string,
  signal?: AbortSignal
): Promise<AntigravitySummariesIndex> {
  throwIfAiVaultScanCancelled(signal)
  let dbStat: Awaited<ReturnType<typeof wslGatedStat>>
  try {
    dbStat = await wslGatedStat(dbPath, 'scan', signal)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    return new Map()
  }
  if (!dbStat.isFile()) {
    return new Map()
  }

  let signature = `${dbStat.mtimeMs}:${dbStat.size}`
  try {
    const walStat = await wslGatedStat(`${dbPath}-wal`, 'scan', signal)
    if (walStat.isFile()) {
      signature += `|wal:${walStat.mtimeMs}:${walStat.size}`
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
  }

  const cached = summariesCache.get(dbPath)
  if (cached && cached.signature === signature) {
    summariesCache.delete(dbPath)
    summariesCache.set(dbPath, cached)
    return cached.index
  }

  const distro = process.platform === 'win32' ? parseWslUncPath(dbPath)?.distro : undefined
  if (
    distro &&
    !wasWslDistroLastSeenRunningSettled(distro, { maxAgeMs: WSL_TRANSCRIPT_RUNNING_LEASE_MS })
  ) {
    return new Map()
  }

  try {
    const client = await getNativeOpenCodeSqliteClient()
    const entries = await client.readAntigravitySummaries(dbPath, signal)
    const index: AntigravitySummariesIndex = new Map(entries)
    if (summariesCache.size >= INDEX_CACHE_LIMIT) {
      const oldest = summariesCache.keys().next().value
      if (oldest !== undefined) {
        summariesCache.delete(oldest)
      }
    }
    summariesCache.set(dbPath, { signature, index })
    return index
  } catch {
    return new Map()
  }
}
