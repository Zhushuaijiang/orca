import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../opencode/reader-transport/session-scanner-opencode-sqlite-shared-client', async () => {
  const { OpenCodeSqliteWorkerClient } =
    await import('../opencode/reader-transport/session-scanner-opencode-sqlite-worker-client')
  const { handleOpenCodeSqliteRequest } =
    await import('../opencode/reader-transport/session-scanner-opencode-sqlite-dispatch')
  const { inProcessWorker } = await import('../../../worker-threads/in-process-worker.test-fixture')
  const client = new OpenCodeSqliteWorkerClient({
    workerFactory: inProcessWorker(handleOpenCodeSqliteRequest).factory
  })
  return { getNativeOpenCodeSqliteClient: async () => client }
})
import SyncDatabase from '../../../sqlite/sync-database'
import { SessionSearchEngine } from '../../../ai-vault-search/query/session-search-engine'
import { registerSessionSearchIndexConsumer } from '../../../ai-vault-search/indexing/session-search-index-consumer'
import { runSessionSearchIndexPass } from '../../../ai-vault-search/indexing/session-search-index-pass'
import { SessionSearchDirectoryListings } from '../../../ai-vault-search/discovery/session-search-directory-listings'
import { discoverSessionSearchCandidates } from '../../../ai-vault-search/discovery/session-search-scan-roots'
import {
  SessionSearchStore,
  type SessionSearchFileRow
} from '../../../ai-vault-search/storage/session-search-store'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'
import { scanAiVaultSessions } from '../../session-scanner'
import {
  isolatedScanRoots,
  writeAntigravityHistory,
  writeAntigravityTranscript
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { resetTranscriptConsumersForTests } from '../../transcripts/session-transcript-consumers'
import { resetAntigravitySidecarCacheForTests } from './antigravity-sidecar-enrichment'
import {
  parseAntigravityWorkspaceUris,
  resetAntigravitySummariesCacheForTests
} from './antigravity-summaries-db'

const tempRoots: string[] = []
let activeStore: SessionSearchStore | null = null

afterEach(async () => {
  resetTranscriptConsumersForTests()
  activeStore?.close()
  activeStore = null
  resetSessionParseCacheForTests()
  resetAntigravitySidecarCacheForTests()
  resetAntigravitySummariesCacheForTests()
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function createTempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-agy-search-'))
  tempRoots.push(root)
  return root
}

function writeSummariesDb(
  brainDir: string,
  rows: readonly { id: string; title?: string; workspaceUris: readonly string[] }[]
): void {
  const dbPath = join(dirname(brainDir), 'conversation_summaries.db')
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        workspace_uris TEXT NOT NULL DEFAULT '[]'
      )
    `)
    const stmt = db.prepare(
      'INSERT INTO conversation_summaries(conversation_id, title, workspace_uris) VALUES (?, ?, ?)'
    )
    for (const row of rows) {
      stmt.run(row.id, row.title ?? '', JSON.stringify(row.workspaceUris))
    }
  } finally {
    db.close()
  }
}

function storeRowsMap(store: SessionSearchStore): Map<string, SessionSearchFileRow> {
  return new Map(store.files().map((row) => [row.path, row]))
}

describe('Antigravity workspace-scoped session search', () => {
  it('decodes POSIX and Windows file:// workspace URIs from conversation_summaries.db', () => {
    expect(parseAntigravityWorkspaceUris('["file:///Users/jianzhu/workspace/yunxiao"]')).toBe(
      '/Users/jianzhu/workspace/yunxiao'
    )
    expect(
      parseAntigravityWorkspaceUris(
        '["file:///var/folders/tmp/work","file:///private/var/folders/tmp/work"]'
      )
    ).toBe('/var/folders/tmp/work')
    expect(parseAntigravityWorkspaceUris('["file:///C:/Users/Ada/workspace/orca"]')).toBe(
      'C:\\Users\\Ada\\workspace\\orca'
    )
    expect(parseAntigravityWorkspaceUris('[]')).toBeNull()
    expect(parseAntigravityWorkspaceUris('invalid')).toBeNull()
  })

  it('indexes cwd and summary title from conversation_summaries.db for workspace search', async () => {
    const root = await createTempRoot()
    const roots = isolatedScanRoots(root)
    const sessionId = '685e805c-305a-4093-a17b-e8297b39b44d'
    const workspace = '/Users/jianzhu/workspace/yunxiao'
    const transcriptPath = await writeAntigravityTranscript(roots.antigravityBrainDir, sessionId, [
      {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-01T03:59:11.000Z',
        content:
          '<USER_REQUEST>Process the next actionable Yunxiao todo pool requirement.\n1. DFHIS-33372</USER_REQUEST>'
      },
      {
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-01T04:00:00.000Z',
        content: 'Delivered DFHIS-33372 tree select fix.'
      }
    ])
    await writeFile(
      join(dirname(transcriptPath), 'transcript_full.jsonl'),
      await readFile(transcriptPath, 'utf8')
    )
    writeSummariesDb(roots.antigravityBrainDir, [
      {
        id: sessionId,
        title: 'Yunxiao Requirement DFHIS-33372 Processing',
        workspaceUris: [`file://${workspace}`]
      }
    ])

    const searchDbPath = join(root, 'session-search.sqlite')
    activeStore = new SessionSearchStore(searchDbPath)
    registerSessionSearchIndexConsumer(activeStore)

    const discovery = await discoverSessionSearchCandidates(roots, {
      limitPerAgent: Number.POSITIVE_INFINITY
    })
    await runSessionSearchIndexPass(activeStore, discovery.candidates, {
      rows: storeRowsMap(activeStore),
      listings: new SessionSearchDirectoryListings()
    })

    const engine = new SessionSearchEngine(activeStore.connection)
    const inWorkspace = engine.search({
      query: 'DFHIS-33372',
      scope: 'all',
      filters: { scopePaths: [workspace] }
    })
    expect(inWorkspace.hits).toHaveLength(1)
    expect(inWorkspace.hits[0]).toMatchObject({
      agent: 'antigravity',
      sessionId,
      cwd: workspace,
      title: 'Yunxiao Requirement DFHIS-33372 Processing'
    })
    expect(inWorkspace.hits[0]?.resumeCommand).toContain(workspace)

    const otherWorkspace = engine.search({
      query: 'DFHIS-33372',
      scope: 'all',
      filters: { scopePaths: ['/Users/jianzhu/workspace/other'] }
    })
    expect(otherWorkspace.hits).toEqual([])
  })

  it('updates search index cwd when history.jsonl is written after an initial unenriched scan', async () => {
    const root = await createTempRoot()
    const roots = isolatedScanRoots(root)
    const sessionId = '732f46b7-e574-47ef-a6ae-fedf46089d1a'
    const workspace = join(root, 'yunxiao')
    await writeAntigravityTranscript(roots.antigravityBrainDir, sessionId, [
      {
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-01T03:59:03.000Z',
        content: '<USER_REQUEST>Investigate DFHIS-33373</USER_REQUEST>'
      }
    ])

    const searchDbPath = join(root, 'session-search.sqlite')
    activeStore = new SessionSearchStore(searchDbPath)
    registerSessionSearchIndexConsumer(activeStore)

    const initialDiscovery = await discoverSessionSearchCandidates(roots, {
      limitPerAgent: Number.POSITIVE_INFINITY
    })
    await runSessionSearchIndexPass(activeStore, initialDiscovery.candidates, {
      rows: storeRowsMap(activeStore),
      listings: new SessionSearchDirectoryListings()
    })
    const engine = new SessionSearchEngine(activeStore.connection)
    expect(
      engine.search({ query: 'DFHIS-33373', scope: 'all', filters: { scopePaths: [workspace] } })
        .hits
    ).toEqual([])

    await writeAntigravityHistory(roots.antigravityBrainDir, [
      {
        display: 'Investigate DFHIS-33373',
        timestamp: Date.parse('2026-12-01T03:59:03.100Z'),
        workspace,
        conversationId: sessionId
      }
    ])

    const refreshed = await scanAiVaultSessions({ ...roots, platform: 'darwin' })
    expect(refreshed.sessions[0]?.cwd).toBe(workspace)
    expect(
      engine.search({ query: 'DFHIS-33373', scope: 'all', filters: { scopePaths: [workspace] } })
        .hits
    ).toHaveLength(1)
  })

  it('marks pre-fix null-cwd Antigravity search rows due once on database open and backfills cwd', async () => {
    const root = await createTempRoot()
    const roots = isolatedScanRoots(root)
    const sessionId = '685e805c-305a-4093-a17b-e8297b39b44d'
    const workspace = '/Users/jianzhu/workspace/yunxiao'
    await writeAntigravityTranscript(roots.antigravityBrainDir, sessionId, [
      {
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-01T03:59:11.000Z',
        content: '<USER_REQUEST>Fix DFHIS-33372 tree select</USER_REQUEST>'
      }
    ])

    const searchDbPath = join(root, 'session-search.sqlite')
    activeStore = new SessionSearchStore(searchDbPath)
    const unregister = registerSessionSearchIndexConsumer(activeStore)
    const beforeDiscovery = await discoverSessionSearchCandidates(roots, {
      limitPerAgent: Number.POSITIVE_INFINITY
    })
    await runSessionSearchIndexPass(activeStore, beforeDiscovery.candidates, {
      rows: storeRowsMap(activeStore),
      listings: new SessionSearchDirectoryListings()
    })
    // Simulate a pre-fix index where history existed later and antigravity_cwd_backfill_v1 had not run.
    activeStore.connection
      .prepare("DELETE FROM meta WHERE key = 'antigravity_cwd_backfill_v1'")
      .run()
    expect(activeStore.files().every((row) => row.state === 'current')).toBe(true)
    unregister()
    activeStore.close()
    activeStore = null
    resetSessionParseCacheForTests()

    writeSummariesDb(roots.antigravityBrainDir, [
      {
        id: sessionId,
        title: 'Yunxiao Requirement DFHIS-33372 Processing',
        workspaceUris: [`file://${workspace}`]
      }
    ])

    activeStore = new SessionSearchStore(searchDbPath)
    registerSessionSearchIndexConsumer(activeStore)
    expect(activeStore.files().map((row) => row.state)).toEqual(['due'])

    const afterDiscovery = await discoverSessionSearchCandidates(roots, {
      limitPerAgent: Number.POSITIVE_INFINITY
    })
    await runSessionSearchIndexPass(activeStore, afterDiscovery.candidates, {
      rows: storeRowsMap(activeStore),
      listings: new SessionSearchDirectoryListings()
    })
    expect(activeStore.files().map((row) => row.state)).toEqual(['current'])

    const engine = new SessionSearchEngine(activeStore.connection)
    const hits = engine.search({
      query: 'DFHIS-33372',
      scope: 'all',
      filters: { scopePaths: [workspace] }
    }).hits
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({
      sessionId,
      cwd: workspace,
      title: 'Yunxiao Requirement DFHIS-33372 Processing'
    })
  })
})
