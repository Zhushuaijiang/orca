import { fileURLToPath } from 'node:url'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { wasWslDistroLastSeenRunningSettled } from '../../../wsl/discovery/wsl-background-distro-gate'
import { WSL_TRANSCRIPT_RUNNING_LEASE_MS } from '../../../native-chat/transcript-filesystem/wsl-transcript-running-admission'
import { wslGatedStat } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { columnExists, tableExists } from '../../../opencode-usage/schema-helpers'
import { readOpenCodeDatabase } from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { asRecord } from '../../parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'

export type AntigravityConversationSummaryRow = {
  workspace: string | null
  title: string | null
}

export type AntigravitySummariesIndex = Map<string, AntigravityConversationSummaryRow>

const SUMMARIES_TABLE = 'conversation_summaries'
const MAX_SUMMARY_ROWS = 50_000
const INDEX_CACHE_LIMIT = 8

const summariesCache = new Map<string, { signature: string; index: AntigravitySummariesIndex }>()

export function resetAntigravitySummariesCacheForTests(): void {
  summariesCache.clear()
}

export function parseAntigravityWorkspaceUris(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 32_768) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return null
    }
    for (const entry of parsed) {
      const resolved = fileUriToWorkspacePath(entry)
      if (resolved) {
        return resolved
      }
    }
    return null
  } catch {
    return null
  }
}

function fileUriToWorkspacePath(uri: unknown): string | null {
  if (typeof uri !== 'string' || !uri.startsWith('file://') || uri.length > 4096) {
    return null
  }
  try {
    const parsed = new URL(uri)
    if (parsed.protocol !== 'file:') {
      return null
    }
    const windows = /^\/[A-Za-z]:(?:\/|$)/.test(parsed.pathname) || parsed.hostname.length > 0
    const resolved = fileURLToPath(parsed, { windows }).trim()
    return resolved && resolved.length <= 4096 && !resolved.includes('\0') ? resolved : null
  } catch {
    return null
  }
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
    const index = queryAntigravitySummaries(dbPath)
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

function queryAntigravitySummaries(dbPath: string): AntigravitySummariesIndex {
  return readOpenCodeDatabase({
    dbPath,
    read: (db) => {
      const index: AntigravitySummariesIndex = new Map()
      if (
        !tableExists(db, SUMMARIES_TABLE) ||
        !columnExists(db, SUMMARIES_TABLE, 'conversation_id')
      ) {
        return index
      }
      const optional = (['workspace_uris', 'title'] as const).filter((column) =>
        columnExists(db, SUMMARIES_TABLE, column)
      )
      const sql = `SELECT conversation_id${optional.map((column) => `, ${column}`).join('')} FROM ${SUMMARIES_TABLE} LIMIT ${MAX_SUMMARY_ROWS}`
      for (const rawRow of db.prepare(sql).all()) {
        const row = asRecord(rawRow)
        const id = row ? extractString(row.conversation_id) : null
        if (!row || !id || id.length > 512) {
          continue
        }
        index.set(id, {
          workspace: parseAntigravityWorkspaceUris(row.workspace_uris),
          title: extractString(row.title)
        })
      }
      return index
    }
  })
}
