import { extractString } from '../../../../shared/text/trimmed-string'
import { columnExists, tableExists } from '../../../opencode-usage/schema-helpers'
import { asRecord } from '../../parsing/session-record-fields'
import { readOpenCodeDatabase } from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import {
  parseAntigravityWorkspaceUris,
  type AntigravityConversationSummaryRow
} from './antigravity-summaries-uris'

const SUMMARIES_TABLE = 'conversation_summaries'
const MAX_SUMMARY_ROWS = 50_000

/** Worker-only SQLite read for Antigravity conversation_summaries.db. */
export function queryAntigravitySummariesEntries(
  dbPath: string
): [string, AntigravityConversationSummaryRow][] {
  return readOpenCodeDatabase({
    dbPath,
    read: (db) => {
      const entries: [string, AntigravityConversationSummaryRow][] = []
      if (
        !tableExists(db, SUMMARIES_TABLE) ||
        !columnExists(db, SUMMARIES_TABLE, 'conversation_id')
      ) {
        return entries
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
        entries.push([
          id,
          {
            workspace: parseAntigravityWorkspaceUris(row.workspace_uris),
            title: extractString(row.title)
          }
        ])
      }
      return entries
    }
  })
}
