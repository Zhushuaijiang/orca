import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { upsertCodexMcpConfigFile } from './codex-toml-mcp-sync'
import {
  createAtomicConfigBackup,
  isExistingDirectory,
  isExistingFile,
  writeConfigTextAtomically,
  type ManagedMcpTargetClient,
  type ManagedMcpTargetResult
} from './dfhis-config-file-write'

const ANTIGRAVITY_TIMEOUT_SECONDS = 300

export type { ManagedMcpTargetClient, ManagedMcpTargetResult }

export type ManagedMcpSyncResult = {
  ok: boolean
  changedAny: boolean
  targets: ManagedMcpTargetResult[]
}

export type ManagedMcpServerSpec = {
  serverName: string
  command: string
  args: readonly string[]
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function upsertJsonMcpConfigFile(options: {
  client: 'antigravity' | 'gemini'
  filePath: string
  homeDirectory: string
  serverName: string
  entry: Record<string, unknown>
  shouldCreate: boolean
}): Promise<ManagedMcpTargetResult> {
  const { client, filePath, homeDirectory, serverName, entry, shouldCreate } = options
  const existed = await isExistingFile(filePath)
  if (!existed && !shouldCreate) {
    return { client, target: filePath, status: 'skipped-not-installed', changed: false }
  }

  let data: Record<string, unknown> = {}
  if (existed) {
    try {
      const raw = await readFile(filePath, 'utf8')
      const parsed: unknown = raw.trim() ? JSON.parse(raw) : {}
      if (!isPlainRecord(parsed)) {
        return { client, target: filePath, status: 'error-root-not-object', changed: false }
      }
      data = parsed
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error)
      return {
        client,
        target: filePath,
        status: `error-unparseable-json: ${detail}`,
        changed: false
      }
    }
  }

  const rawServers = data.mcpServers
  if (rawServers !== undefined && rawServers !== null && !isPlainRecord(rawServers)) {
    return { client, target: filePath, status: 'error-mcpServers-not-object', changed: false }
  }
  const servers: Record<string, unknown> = isPlainRecord(rawServers) ? { ...rawServers } : {}
  if (isDeepStrictEqual(servers[serverName], entry)) {
    return { client, target: filePath, status: 'already-current', changed: false }
  }

  const backupPath = existed ? await createAtomicConfigBackup(homeDirectory, filePath) : undefined
  servers[serverName] = entry
  const rendered = `${JSON.stringify({ ...data, mcpServers: servers }, null, 2)}\n`
  await writeConfigTextAtomically(filePath, rendered)

  return {
    client,
    target: filePath,
    status: 'updated',
    changed: true,
    ...(backupPath ? { backupPath } : {})
  }
}

export async function syncManagedAgentMcpConfigs(options: {
  homeDirectory: string
  server: ManagedMcpServerSpec
  targets?: readonly ManagedMcpTargetClient[]
}): Promise<ManagedMcpSyncResult> {
  const { homeDirectory, server } = options
  const selected: readonly ManagedMcpTargetClient[] = options.targets ?? ['antigravity', 'gemini']
  const geminiRoot = path.join(homeDirectory, '.gemini')
  const hasGeminiFamily = await isExistingDirectory(geminiRoot)
  const results: ManagedMcpTargetResult[] = []

  for (const client of selected) {
    if (client === 'antigravity') {
      results.push(
        await upsertJsonMcpConfigFile({
          client,
          filePath: path.join(geminiRoot, 'config', 'mcp_config.json'),
          homeDirectory,
          serverName: server.serverName,
          entry: {
            command: server.command,
            args: [...server.args],
            timeoutSeconds: ANTIGRAVITY_TIMEOUT_SECONDS,
            eager: true
          },
          shouldCreate: hasGeminiFamily
        })
      )
    } else if (client === 'gemini') {
      results.push(
        await upsertJsonMcpConfigFile({
          client,
          filePath: path.join(geminiRoot, 'settings.json'),
          homeDirectory,
          serverName: server.serverName,
          entry: {
            command: server.command,
            args: [...server.args]
          },
          shouldCreate: hasGeminiFamily
        })
      )
    } else if (client === 'codex') {
      results.push(
        await upsertCodexMcpConfigFile({
          tomlPath: path.join(homeDirectory, '.codex', 'config.toml'),
          homeDirectory,
          serverName: server.serverName,
          command: server.command,
          args: server.args
        })
      )
    }
  }

  return {
    ok: !results.some((result) => result.status.startsWith('error')),
    changedAny: results.some((result) => result.changed),
    targets: results
  }
}
