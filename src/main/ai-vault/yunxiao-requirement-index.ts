import { readFile, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import type { AiVaultSession } from '../../shared/ai-vault/contracts/ai-vault-types'
import { extractString } from '../../shared/text/trimmed-string'
import { readDfHisEnvironmentConfig } from '../dfhis-environment/config'
import {
  kimiSessionIndexPathFromStatePath,
  readKimiWorkDirBySessionId,
  resolveKimiSessionsDir
} from './scanners/kimi/session-scanner-kimi-paths'
import { getNativeOpenCodeSqliteClient } from './scanners/opencode/reader-transport/session-scanner-opencode-sqlite-shared-client'
import { parseAgentSessionFileCached } from './parse-cache/session-scanner-parse-cache'
import { parseJsonObject } from './parsing/session-json-object'
import type { SessionFileCandidate } from './session-scanner-types'

// Why: requirement ids live in agent-owned metadata stores (codex threads table,
// opencode session/part tables, kimi state.json + session index), so a query is
// a handful of SQL/readdir lookups instead of a transcript corpus scan.
export type YunxiaoSearchOptions = {
  codexHomeDir?: string
  opencodeDbPath?: string
  kimiSessionsDir?: string
  archiveWorkspacePath?: string
}

function compactId(value: string): string {
  return value.replace(/[^a-z0-9]+/g, '')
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

async function matchedRequirementDirs(
  root: string,
  normalized: string,
  compact: string
): Promise<string[]> {
  let names: string[]
  try {
    names = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
  return names
    .filter((name) => {
      const lowered = name.toLowerCase()
      return lowered === normalized || (compact !== '' && compactId(lowered) === compact)
    })
    .map((name) => join(root, name))
}

async function codexStateDbPath(homeDir: string): Promise<string | null> {
  let names: string[]
  try {
    names = await readdir(homeDir)
  } catch {
    return null
  }
  let best: { path: string; version: number } | null = null
  for (const name of names) {
    const match = /^state_(\d+)\.sqlite$/.exec(name)
    const version = match ? Number(match[1]) : Number.NaN
    if (match && (!best || version > best.version)) {
      best = { path: join(homeDir, name), version }
    }
  }
  return best?.path ?? null
}

async function searchKimiStatePaths(
  sessionsDir: string,
  normalized: string,
  compact: string,
  dirs: string[]
): Promise<string[]> {
  const hits: string[] = []
  let workspaceEntries: string[]
  try {
    workspaceEntries = (await readdir(sessionsDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
  for (const workspaceName of workspaceEntries) {
    const workspaceDir = join(sessionsDir, workspaceName)
    let sessionNames: string[]
    try {
      sessionNames = (await readdir(workspaceDir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    } catch {
      continue
    }
    for (const sessionName of sessionNames) {
      const statePath = join(workspaceDir, sessionName, 'state.json')
      let record: Record<string, unknown> | null
      try {
        record = parseJsonObject(await readFile(statePath, 'utf-8'))
      } catch {
        continue
      }
      const workDirs = await readKimiWorkDirBySessionId(
        kimiSessionIndexPathFromStatePath(statePath)
      )
      const cwd = workDirs.get(sessionName) ?? null
      if (
        matchesText(extractString(record?.title), normalized, compact) ||
        matchesText(extractString(record?.lastPrompt), normalized, compact) ||
        (cwd !== null && dirs.some((dir) => isPathInsideOrEqual(dir, cwd)))
      ) {
        hits.push(statePath)
      }
    }
  }
  return hits
}

async function parseFileCandidate(
  agent: 'codex' | 'kimi',
  path: string
): Promise<AiVaultSession | null> {
  try {
    const fileStat = await stat(path)
    const candidate: SessionFileCandidate = {
      agent,
      file: {
        path,
        mtimeMs: fileStat.mtimeMs,
        modifiedAt: fileStat.mtime.toISOString(),
        sizeBytes: fileStat.size
      },
      codexHome: null
    }
    return await parseAgentSessionFileCached(candidate, process.platform)
  } catch {
    return null
  }
}

export async function searchYunxiaoSessions(
  yunxiaoId: string,
  options: YunxiaoSearchOptions = {}
): Promise<{ sessions: AiVaultSession[] }> {
  const normalized = yunxiaoId.trim().toLowerCase().slice(0, 200)
  if (!normalized) {
    return { sessions: [] }
  }
  const compact = compactId(normalized)
  const root =
    options.archiveWorkspacePath ?? (await readDfHisEnvironmentConfig()).archiveWorkspacePath
  const dirs = await matchedRequirementDirs(root, normalized, compact)

  const codexDb = await codexStateDbPath(options.codexHomeDir ?? join(homedir(), '.codex'))
  const opencodeDb =
    options.opencodeDbPath ?? join(homedir(), '.local', 'share', 'opencode', 'opencode.db')
  const kimiSessions = options.kimiSessionsDir ?? resolveKimiSessionsDir()

  const [sqliteHits, kimiStates] = await Promise.all([
    getNativeOpenCodeSqliteClient()
      .then((client) =>
        client.searchYunxiaoSqlite({
          codexDb,
          opencodeDb,
          normalized,
          compact,
          dirs,
          platform: process.platform
        })
      )
      .catch((): { codexRollouts: string[]; opencodeSessions: AiVaultSession[] } => ({
        codexRollouts: [],
        opencodeSessions: []
      })),
    searchKimiStatePaths(kimiSessions, normalized, compact, dirs)
  ])

  const parsed = await Promise.all([
    ...sqliteHits.codexRollouts.map((path) => parseFileCandidate('codex', path)),
    ...kimiStates.map((path) => parseFileCandidate('kimi', path))
  ])

  const byId = new Map<string, AiVaultSession>()
  for (const session of [...parsed, ...sqliteHits.opencodeSessions]) {
    if (session && !byId.has(session.id)) {
      byId.set(session.id, session)
    }
  }
  const sessions = [...byId.values()].sort(
    (left, right) =>
      Date.parse(right.updatedAt ?? right.modifiedAt) -
      Date.parse(left.updatedAt ?? left.modifiedAt)
  )
  return { sessions }
}
