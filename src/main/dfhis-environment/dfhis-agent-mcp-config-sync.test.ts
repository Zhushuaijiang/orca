import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { afterEach, describe, expect, it } from 'vitest'
import { upsertProjectTrustContent } from '../codex/trust/toml/config-toml-project-trust'
import {
  renderCodexMcpServerSection,
  upsertCodexMcpConfigFile,
  upsertCodexMcpServerToml
} from './codex-toml-mcp-sync'
import { syncManagedAgentMcpConfigs } from './dfhis-agent-mcp-config-sync'

const tempDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirectories.push(dir)
  return dir
}

describe('Codex TOML anti-glue, Fail-Closed, and idempotent MCP sync', () => {
  it('inserts clean blank-line separator when appending after EOF without trailing newline (LF & CRLF)', () => {
    const lfInput = '[projects."/tmp/demo"]\ntrust_level = "trusted"'
    const lfResult = upsertCodexMcpServerToml(lfInput, 'his-plugin-dev', '/usr/bin/node', [
      '/tmp/mcp_server.mjs'
    ])
    expect(lfResult.ok).toBe(true)
    if (!lfResult.ok) {
      return
    }
    expect(lfResult.changed).toBe(true)
    expect(lfResult.content).not.toContain('trust_level = "trusted"[mcp_servers.')
    expect(lfResult.content).toContain('trust_level = "trusted"\n\n[mcp_servers.his-plugin-dev]\n')
    expect(parseToml(lfResult.content)).toMatchObject({
      mcp_servers: {
        'his-plugin-dev': {
          command: '/usr/bin/node',
          args: ['/tmp/mcp_server.mjs']
        }
      }
    })

    const crlfInput = '[projects."C:\\\\demo"]\r\ntrust_level = "trusted"'
    const crlfResult = upsertCodexMcpServerToml(
      crlfInput,
      'his-plugin-dev',
      'C:\\Program Files\\nodejs\\node.exe',
      ["C:\\Users\\O'Brien\\mcp_server.mjs"]
    )
    expect(crlfResult.ok).toBe(true)
    if (!crlfResult.ok) {
      return
    }
    expect(crlfResult.content).toContain(
      'trust_level = "trusted"\r\n\r\n[mcp_servers.his-plugin-dev]\r\n'
    )
    expect(parseToml(crlfResult.content)).toMatchObject({
      mcp_servers: {
        'his-plugin-dev': {
          command: 'C:\\Program Files\\nodejs\\node.exe',
          args: ["C:\\Users\\O'Brien\\mcp_server.mjs"]
        }
      }
    })
  })

  it('updates existing section in place while preserving user MCPs, comments, notify arrays, and projects', () => {
    const existing = [
      '# Top comment',
      'model = "gpt-5"',
      '',
      '[mcp_servers.his]',
      'url = "http://127.0.0.1:9020/mcp"',
      '',
      '[mcp_servers.his-plugin-dev]',
      'command = "/old/node"',
      'args = ["/old/mcp_server.mjs"]',
      '',
      '# Keep this comment attached to notify',
      '[[notify]]',
      'command = ["say", "done"]',
      '',
      '[projects."/tmp/demo"]',
      'trust_level = "trusted"',
      ''
    ].join('\n')

    const first = upsertCodexMcpServerToml(existing, 'his-plugin-dev', '/opt/homebrew/bin/node', [
      '/Users/dev/.agents/skills/his-plugin-dev/scripts/mcp_server.mjs'
    ])
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    expect(first.changed).toBe(true)
    expect(first.content).toContain('# Top comment')
    expect(first.content).toContain('[mcp_servers.his]')
    expect(first.content).toContain('# Keep this comment attached to notify\n[[notify]]')
    expect(first.content).toContain('[projects."/tmp/demo"]\ntrust_level = "trusted"')
    expect(first.content).not.toContain('/old/node')
    expect(() => parseToml(first.content)).not.toThrow()

    const second = upsertCodexMcpServerToml(
      first.content,
      'his-plugin-dev',
      '/opt/homebrew/bin/node',
      ['/Users/dev/.agents/skills/his-plugin-dev/scripts/mcp_server.mjs']
    )
    expect(second).toEqual({
      ok: true,
      status: 'already-current',
      content: first.content,
      changed: false
    })
  })

  it('fails closed on corrupted TOML (including glued trust_level + header) without touching bytes or writing backups', async () => {
    const home = await makeTempDir('orca-codex-corrupt-')
    const codexDir = path.join(home, '.codex')
    await mkdir(codexDir, { recursive: true })
    const tomlPath = path.join(codexDir, 'config.toml')
    const gluedCorrupt =
      '[projects."/tmp/demo"]\ntrust_level = "trusted"[mcp_servers.desktop-cua]\ncommand = "python3"\n'
    await writeFile(tomlPath, gluedCorrupt, 'utf8')

    const result = await upsertCodexMcpConfigFile({
      tomlPath,
      homeDirectory: home,
      serverName: 'his-plugin-dev',
      command: '/usr/bin/node',
      args: ['/tmp/mcp_server.mjs']
    })
    expect(result.status.startsWith('error-unparseable-toml')).toBe(true)
    expect(result.changed).toBe(false)
    expect(await readFile(tomlPath, 'utf8')).toBe(gluedCorrupt)
    await expect(stat(path.join(home, '.cache', 'his-mcp-backups'))).rejects.toThrow()
  })

  it('is idempotent on disk and creates 0700/0600 backup once on update', async () => {
    const home = await makeTempDir('orca-codex-idemp-')
    const codexDir = path.join(home, '.codex')
    await mkdir(codexDir, { recursive: true })
    const tomlPath = path.join(codexDir, 'config.toml')
    await writeFile(tomlPath, '[projects."/tmp/a"]\ntrust_level = "trusted"', 'utf8')

    const r1 = await upsertCodexMcpConfigFile({
      tomlPath,
      homeDirectory: home,
      serverName: 'his-plugin-dev',
      command: '/usr/bin/node',
      args: ['/tmp/mcp_server.mjs']
    })
    expect(r1.status).toBe('updated')
    expect(r1.changed).toBe(true)
    expect(r1.backupPath).toBeTruthy()

    const backupDir = path.join(home, '.cache', 'his-mcp-backups')
    const backupsAfterFirst = await readdir(backupDir)
    expect(backupsAfterFirst).toHaveLength(1)
    if (process.platform !== 'win32') {
      expect((await stat(backupDir)).mode & 0o777).toBe(0o700)
      expect((await stat(r1.backupPath!)).mode & 0o777).toBe(0o600)
    }

    const r2 = await upsertCodexMcpConfigFile({
      tomlPath,
      homeDirectory: home,
      serverName: 'his-plugin-dev',
      command: '/usr/bin/node',
      args: ['/tmp/mcp_server.mjs']
    })
    expect(r2.status).toBe('already-current')
    expect(r2.changed).toBe(false)
    expect(await readdir(backupDir)).toHaveLength(1)
    expect(
      renderCodexMcpServerSection('his-plugin-dev', '/usr/bin/node', ['/tmp/mcp_server.mjs'])
    ).toContain('[mcp_servers.his-plugin-dev]')
  })
})

describe('config-toml-project-trust P1-1 Fail-Closed and EOF newline guards', () => {
  it('adds trailing newline only at EOF without inserting extra blank lines mid-file', () => {
    const eofReplace = upsertProjectTrustContent(
      '[projects."/tmp/a"]\ntrust_level = "untrusted"',
      '/tmp/a',
      'trusted',
      { alreadyCanonical: true }
    )
    expect(eofReplace).toBe('[projects."/tmp/a"]\ntrust_level = "trusted"\n')

    const eofInsert = upsertProjectTrustContent('[projects."/tmp/a"]', '/tmp/a', 'trusted', {
      alreadyCanonical: true
    })
    expect(eofInsert).toBe('[projects."/tmp/a"]\ntrust_level = "trusted"\n')

    const midFileReplace = upsertProjectTrustContent(
      '[projects."/tmp/a"]\ntrust_level = "untrusted"\n[mcp_servers.his]\nurl = "http://127.0.0.1:9020/mcp"\n',
      '/tmp/a',
      'trusted',
      { alreadyCanonical: true }
    )
    expect(midFileReplace).toBe(
      '[projects."/tmp/a"]\ntrust_level = "trusted"\n[mcp_servers.his]\nurl = "http://127.0.0.1:9020/mcp"\n'
    )
  })

  it('fails closed on corrupted TOML on both append and existing-header paths while preserving legacy duplicate self-heal', () => {
    const glued =
      '[projects."/tmp/a"]\ntrust_level = "trusted"[mcp_servers.desktop-cua]\ncommand = "python3"\n'
    expect(
      upsertProjectTrustContent(glued, '/tmp/new-project', 'trusted', { alreadyCanonical: true })
    ).toBe(glued)
    expect(upsertProjectTrustContent(glued, '/tmp/a', 'trusted', { alreadyCanonical: true })).toBe(
      glued
    )

    // Legacy Orca duplicate table (single-quoted user table + double-quoted Orca table) still self-heals
    const legacyDuplicate = [
      "[projects.'/tmp/a']",
      'trust_level = "untrusted"',
      '',
      '[projects."/tmp/a"]',
      'trust_level = "trusted"',
      ''
    ].join('\n')
    const repaired = upsertProjectTrustContent(legacyDuplicate, '/tmp/a', 'trusted', {
      alreadyCanonical: true
    })
    expect(() => parseToml(repaired)).not.toThrow()
    expect(repaired).toContain('trust_level = "trusted"')

    // Duplicate + unrelated glued corruption still returns original stripped bytes (zero disk write)
    const duplicatePlusCorrupt = `${legacyDuplicate}trust_level = "trusted"[mcp_servers.broken]\n`
    expect(
      upsertProjectTrustContent(duplicatePlusCorrupt, '/tmp/a', 'trusted', {
        alreadyCanonical: true
      })
    ).toBe(duplicatePlusCorrupt)
  })
})

describe('syncManagedAgentMcpConfigs (Antigravity & Gemini JSON)', () => {
  it('skips absent homes without creating fake dirs, updates installed Gemini/Antigravity cleanly, and fails closed on corrupt JSON', async () => {
    const emptyHome = await makeTempDir('orca-mcp-empty-')
    const skipped = await syncManagedAgentMcpConfigs({
      homeDirectory: emptyHome,
      server: { serverName: 'his-plugin-dev', command: '/usr/bin/node', args: ['/tmp/s.mjs'] }
    })
    expect(skipped.ok).toBe(true)
    expect(skipped.changedAny).toBe(false)
    expect(await readdir(emptyHome)).toEqual([])

    const home = await makeTempDir('orca-mcp-json-')
    await mkdir(path.join(home, '.gemini'), { recursive: true })
    const geminiPath = path.join(home, '.gemini', 'settings.json')
    await writeFile(
      geminiPath,
      JSON.stringify({ theme: 'dark', mcpServers: { his: { url: 'http://127.0.0.1:9020/mcp' } } }),
      'utf8'
    )

    const s1 = await syncManagedAgentMcpConfigs({
      homeDirectory: home,
      server: { serverName: 'his-plugin-dev', command: '/usr/bin/node', args: ['/tmp/s.mjs'] }
    })
    expect(s1.ok).toBe(true)
    expect(s1.changedAny).toBe(true)

    const agy: { mcpServers: Record<string, unknown> } = JSON.parse(
      await readFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8')
    )
    expect(agy.mcpServers['his-plugin-dev']).toEqual({
      command: '/usr/bin/node',
      args: ['/tmp/s.mjs'],
      timeoutSeconds: 300,
      eager: true
    })

    const gemini: { theme: string; mcpServers: Record<string, unknown> } = JSON.parse(
      await readFile(geminiPath, 'utf8')
    )
    expect(gemini.theme).toBe('dark')
    expect(gemini.mcpServers.his).toEqual({ url: 'http://127.0.0.1:9020/mcp' })
    expect(gemini.mcpServers['his-plugin-dev']).toEqual({
      command: '/usr/bin/node',
      args: ['/tmp/s.mjs']
    })

    const s2 = await syncManagedAgentMcpConfigs({
      homeDirectory: home,
      server: { serverName: 'his-plugin-dev', command: '/usr/bin/node', args: ['/tmp/s.mjs'] }
    })
    expect(s2.ok).toBe(true)
    expect(s2.changedAny).toBe(false)

    // Corrupted JSON must Fail-Closed without modifying original bytes
    await writeFile(geminiPath, '{ broken json', 'utf8')
    const sBad = await syncManagedAgentMcpConfigs({
      homeDirectory: home,
      server: { serverName: 'his-plugin-dev', command: '/usr/bin/node', args: ['/tmp/new.mjs'] },
      targets: ['gemini']
    })
    expect(sBad.ok).toBe(false)
    expect(await readFile(geminiPath, 'utf8')).toBe('{ broken json')
  })
})
