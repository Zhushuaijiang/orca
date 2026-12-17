import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import type { AiVaultSession } from '../../shared/ai-vault/contracts/ai-vault-types'
import { extractString } from '../../shared/text/trimmed-string'
import SyncDatabase from '../sqlite/sync-database'
import { asRecord } from './parsing/session-record-fields'
import { parseOpenCodeSqliteSession } from './scanners/opencode/sqlite/session-scanner-opencode-sqlite'

export type YunxiaoSqliteSearchResult = {
  codexRollouts: string[]
  opencodeSessions: AiVaultSession[]
}

function compactId(value: string): string {
  return value.replace(/[^a-z0-9]+/g, '')
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
}

function matchesText(
  text: string | null | undefined,
  normalized: string,
  compact: string
): boolean {
  if (!text) {
    return false
  }
  const lowered = text.toLowerCase()
  return lowered.includes(normalized) || (compact !== '' && compactId(lowered).includes(compact))
}

function searchCodexRollouts(
  dbPath: string,
  normalized: string,
  compact: string,
  dirs: readonly string[]
): string[] {
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(dbPath, { readonly: true, fileMustExist: true })
    const rows = db
      .prepare('SELECT rollout_path, cwd, title, first_user_message, preview FROM threads')
      .all()
    const hits: string[] = []
    for (const rawRow of rows) {
      const row = asRecord(rawRow)
      if (!row) {
        continue
      }
      const rolloutPath = extractString(row.rollout_path)
      if (!rolloutPath) {
        continue
      }
      const cwd = extractString(row.cwd)
      if (
        matchesText(extractString(row.title), normalized, compact) ||
        matchesText(extractString(row.first_user_message), normalized, compact) ||
        matchesText(extractString(row.preview), normalized, compact) ||
        (cwd !== null && dirs.some((dir) => isPathInsideOrEqual(dir, cwd)))
      ) {
        hits.push(rolloutPath)
      }
    }
    return hits
  } catch {
    return []
  } finally {
    db?.close()
  }
}

function searchOpencodeSessionIds(
  dbPath: string,
  normalized: string,
  dirs: readonly string[]
): string[] {
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(dbPath, { readonly: true, fileMustExist: true })
    const ids = new Set<string>()
    for (const rawRow of db.prepare('SELECT id, directory, title FROM session').all()) {
      const row = asRecord(rawRow)
      const id = row ? extractString(row.id) : null
      if (!row || !id) {
        continue
      }
      const loweredTitle = extractString(row.title)?.toLowerCase() ?? ''
      const directory = extractString(row.directory)
      if (
        loweredTitle.includes(normalized) ||
        (directory !== null && dirs.some((dir) => isPathInsideOrEqual(dir, directory)))
      ) {
        ids.add(id)
      }
    }
    for (const rawRow of db
      .prepare('SELECT DISTINCT session_id FROM part WHERE data LIKE ? ESCAPE ?')
      .all(likePattern(normalized), '\\')) {
      const row = asRecord(rawRow)
      const sessionId = row ? extractString(row.session_id) : null
      if (sessionId) {
        ids.add(sessionId)
      }
    }
    return [...ids]
  } catch {
    return []
  } finally {
    db?.close()
  }
}

/** Worker-only SQLite search for Codex thread metadata and OpenCode sessions matching a Yunxiao requirement. */
export async function searchYunxiaoSqliteSessions(args: {
  codexDb: string | null
  opencodeDb: string
  normalized: string
  compact: string
  dirs: readonly string[]
  platform: NodeJS.Platform
}): Promise<YunxiaoSqliteSearchResult> {
  const codexRollouts = args.codexDb
    ? searchCodexRollouts(args.codexDb, args.normalized, args.compact, args.dirs)
    : []
  const opencodeIds = searchOpencodeSessionIds(args.opencodeDb, args.normalized, args.dirs)
  const parsed = await Promise.all(
    opencodeIds.map((sessionId) =>
      parseOpenCodeSqliteSession({
        dbPath: args.opencodeDb,
        sessionId,
        platform: args.platform
      }).catch(() => null)
    )
  )
  return {
    codexRollouts,
    opencodeSessions: parsed.filter((session): session is AiVaultSession => session !== null)
  }
}
