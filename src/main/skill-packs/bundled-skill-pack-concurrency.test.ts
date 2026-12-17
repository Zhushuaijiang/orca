import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getCachedRemoteSkillPackPathIfPresent,
  installRemoteSkillPack,
  type RemoteSkillPackOptions
} from '../dfhis-environment/remote-workflow-pack-installer'
import { ensureBundledSkillMcpFilesPresent } from '../dfhis-environment/dfhis-bundled-mcp-files'
import {
  checkBundledSkillPackPrerequisites,
  ensureBundledSkillPackInstalled
} from './bundled-skill-pack-installer'
import type { EnvironmentBundledSkillPackDefinition } from './bundled-skill-pack-types'

const testUserDataRef = { current: '' }

vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({
    getVersion: () => '1.4.214-test',
    isPackaged: () => false,
    getPath: () => testUserDataRef.current
  })
}))

const tempDirectories: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirectories.push(dir)
  return dir
}

function createTestDefinition(): EnvironmentBundledSkillPackDefinition {
  return {
    id: 'test-pack',
    label: 'Test skill pack',
    bundledResourcePath: 'test-pack',
    manifestFileName: '.orca-test-pack.json',
    skillNames: ['alpha-skill'],
    targets: [
      {
        id: 'dfhis-workflow-pack-agent-skills',
        providerTarget: 'agent-skills',
        label: 'Test pack for universal agent skills',
        relativeDirectory: ['.agents', 'skills']
      },
      {
        id: 'dfhis-workflow-pack-claude',
        providerTarget: 'claude',
        label: 'Test pack for Claude Code',
        relativeDirectory: ['.claude', 'skills']
      },
      {
        id: 'dfhis-workflow-pack-codebuddy',
        providerTarget: 'codebuddy',
        label: 'Test pack for CodeBuddy',
        relativeDirectory: ['.codebuddy', 'skills']
      },
      {
        id: 'dfhis-workflow-pack-grok',
        providerTarget: 'grok',
        label: 'Test pack for Grok',
        relativeDirectory: ['.grok', 'skills']
      },
      {
        id: 'dfhis-workflow-pack-codex',
        providerTarget: 'codex',
        label: 'Test pack for Codex',
        relativeDirectory: ['.codex', 'skills']
      }
    ]
  }
}

async function createSourcePack(sourceRoot: string, versionTag: string): Promise<void> {
  for (const skill of ['alpha-skill', 'beta-skill', 'gamma-skill']) {
    const skillDir = path.join(sourceRoot, skill)
    await mkdir(path.join(skillDir, 'references'), { recursive: true })
    await writeFile(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: ${skill}\n---\n${skill} ${versionTag}\n`
    )
    await writeFile(path.join(skillDir, 'LICENSE'), `MIT ${versionTag} ${'x'.repeat(2048)}\n`)
    await writeFile(path.join(skillDir, 'references', 'guide.md'), `guide ${skill} ${versionTag}\n`)
  }
}

async function createSymlinkedAgentHome(homeDir: string): Promise<string> {
  const canonicalSkillsDir = path.join(homeDir, '.agents', 'skills')
  await mkdir(canonicalSkillsDir, { recursive: true })
  for (const agentDir of ['.claude', '.codebuddy', '.grok']) {
    await mkdir(path.join(homeDir, agentDir), { recursive: true })
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    const linkTarget = process.platform === 'win32' ? canonicalSkillsDir : '../.agents/skills'
    await symlink(linkTarget, path.join(homeDir, agentDir, 'skills'), linkType)
  }
  return canonicalSkillsDir
}

afterEach(async () => {
  delete process.env.ORCA_USER_DATA_PATH
  testUserDataRef.current = ''
  await Promise.all(
    tempDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

describe('bundled skill pack concurrency and symlink deduplication', () => {
  it('installs once into symlink-aliased skill directories without ENOENT/EEXIST races or manifest corruption', async () => {
    const root = await createTempDir('orca-skill-pack-symlink-')
    const homeDir = path.join(root, 'home')
    const sourceDir = path.join(root, 'source')
    await createSourcePack(sourceDir, 'v1')
    const canonicalSkillsDir = await createSymlinkedAgentHome(homeDir)
    const definition = createTestDefinition()

    // Seed an existing skill with an extra local file and a pre-corrupted manifest (exact field state).
    await mkdir(path.join(canonicalSkillsDir, 'alpha-skill', 'references'), { recursive: true })
    await writeFile(path.join(canonicalSkillsDir, 'alpha-skill', 'SKILL.md'), 'old v0\n')
    await writeFile(path.join(canonicalSkillsDir, 'alpha-skill', 'LICENSE'), 'old license\n')
    await writeFile(
      path.join(canonicalSkillsDir, 'alpha-skill', 'references', 'extended-notes.md'),
      'local extra file\n'
    )
    await writeFile(
      path.join(canonicalSkillsDir, definition.manifestFileName),
      '{"schemaVersion":1,"providerTarget":"claude"}\n}\n}\n'
    )

    // Repeat several rounds of concurrent refreshes to expose any unlink/mkdir or manifest race.
    for (let round = 0; round < 5; round += 1) {
      await Promise.all([
        ensureBundledSkillPackInstalled(definition, homeDir, sourceDir),
        ensureBundledSkillPackInstalled(definition, homeDir, sourceDir)
      ])
    }

    const rawManifest = await readFile(
      path.join(canonicalSkillsDir, definition.manifestFileName),
      'utf8'
    )
    const manifest: unknown = JSON.parse(rawManifest)
    expect(manifest).toMatchObject({
      providerTarget: 'agent-skills',
      skillHashes: {
        'alpha-skill': expect.any(String),
        'beta-skill': expect.any(String),
        'gamma-skill': expect.any(String)
      }
    })
    expect(
      await readFile(
        path.join(canonicalSkillsDir, 'alpha-skill', 'references', 'extended-notes.md'),
        'utf8'
      )
    ).toBe('local extra file\n')

    const checks = await checkBundledSkillPackPrerequisites(definition, homeDir, sourceDir)
    expect(checks.map((row) => row.id)).toEqual(definition.targets.map((target) => target.id))
    expect(checks.find((row) => row.id === 'dfhis-workflow-pack-codex')?.status).toBe('ok')
  })

  it('deduplicates dangling symlinks that resolve to a target directory created during install', async () => {
    const root = await createTempDir('orca-skill-pack-dangling-')
    const homeDir = path.join(root, 'home')
    const sourceDir = path.join(root, 'source')
    await createSourcePack(sourceDir, 'v1')
    // Create ~/.claude/skills -> ../.agents/skills BEFORE ~/.agents/skills exists.
    await mkdir(path.join(homeDir, '.claude'), { recursive: true })
    if (process.platform !== 'win32') {
      await symlink('../.agents/skills', path.join(homeDir, '.claude', 'skills'), 'dir')
    }
    const definition = createTestDefinition()

    const messages = await ensureBundledSkillPackInstalled(definition, homeDir, sourceDir)
    expect(messages).toHaveLength(definition.targets.length)
    expect(
      await readFile(path.join(homeDir, '.claude', 'skills', 'alpha-skill', 'SKILL.md'), 'utf8')
    ).toContain('alpha-skill v1')
    if (process.platform !== 'win32') {
      const manifest: unknown = JSON.parse(
        await readFile(path.join(homeDir, '.agents', 'skills', definition.manifestFileName), 'utf8')
      )
      expect(manifest).toMatchObject({ providerTarget: 'agent-skills' })
    }
  })

  it('serializes concurrent install and prerequisite checks across overlapping targets', async () => {
    const root = await createTempDir('orca-skill-pack-concurrent-')
    const homeDir = path.join(root, 'home')
    const sourceV1 = path.join(root, 'source-v1')
    const sourceV2 = path.join(root, 'source-v2')
    await createSourcePack(sourceV1, 'v1')
    await createSourcePack(sourceV2, 'v2')
    await createSymlinkedAgentHome(homeDir)
    const definition = createTestDefinition()

    await ensureBundledSkillPackInstalled(definition, homeDir, sourceV1)

    await Promise.all([
      ensureBundledSkillPackInstalled(definition, homeDir, sourceV2),
      ensureBundledSkillPackInstalled(definition, homeDir, sourceV2),
      checkBundledSkillPackPrerequisites(definition, homeDir, sourceV2),
      ensureBundledSkillPackInstalled(definition, homeDir, sourceV2)
    ])

    const manifest: unknown = JSON.parse(
      await readFile(path.join(homeDir, '.agents', 'skills', definition.manifestFileName), 'utf8')
    )
    expect(manifest).toMatchObject({ providerTarget: 'agent-skills' })
    expect(
      await readFile(path.join(homeDir, '.agents', 'skills', 'alpha-skill', 'LICENSE'), 'utf8')
    ).toContain('MIT v2')
    expect(
      await readFile(path.join(homeDir, '.codex', 'skills', 'alpha-skill', 'LICENSE'), 'utf8')
    ).toContain('MIT v2')
  })

  it('serializes concurrent remote pack cache swaps with cached pack installs and lookups', async () => {
    const root = await createTempDir('orca-skill-pack-remote-')
    const homeDir = path.join(root, 'home')
    const userDataDir = path.join(root, 'user-data')
    testUserDataRef.current = userDataDir
    process.env.ORCA_USER_DATA_PATH = userDataDir
    await createSymlinkedAgentHome(homeDir)

    const definition = createTestDefinition()
    const options: RemoteSkillPackOptions = {
      cacheDirectoryName: 'test-pack-cache',
      packId: 'test-pack',
      label: 'Test skill pack',
      definition,
      retainCacheAcrossAppUpgrades: true
    }

    const writeManifestFile = async (tag: string): Promise<string> => {
      const files = ['alpha-skill', 'beta-skill'].flatMap((skill) => {
        const skillMd = `---\nname: ${skill}\n---\nremote ${skill} ${tag}\n`
        const license = `MIT ${tag} ${'y'.repeat(1024)}\n`
        return [
          {
            path: `${skill}/SKILL.md`,
            sha256: createHash('sha256').update(skillMd).digest('hex'),
            content: skillMd
          },
          {
            path: `${skill}/LICENSE`,
            sha256: createHash('sha256').update(license).digest('hex'),
            content: license
          }
        ]
      })
      const manifestPath = path.join(root, `manifest-${tag}.json`)
      await writeFile(
        manifestPath,
        `${JSON.stringify({ schemaVersion: 1, skillPackId: 'test-pack', version: tag, files }, null, 2)}\n`
      )
      return manifestPath
    }

    const v1Manifest = await writeManifestFile('v1')
    const v2Manifest = await writeManifestFile('v2')
    await installRemoteSkillPack(v1Manifest, options, homeDir)
    const cachePath = path.join(userDataDir, 'test-pack-cache', 'test-pack')

    const results = await Promise.all([
      installRemoteSkillPack(v2Manifest, options, homeDir),
      ensureBundledSkillPackInstalled(definition, homeDir, cachePath),
      getCachedRemoteSkillPackPathIfPresent(options),
      installRemoteSkillPack(v2Manifest, options, homeDir)
    ])

    expect(results[2]).toBe(cachePath)
    const metadata: unknown = JSON.parse(
      await readFile(path.join(userDataDir, 'test-pack-cache', 'metadata.json'), 'utf8')
    )
    expect(metadata).toMatchObject({ manifestVersion: 'v2' })
    expect(
      await readFile(path.join(homeDir, '.agents', 'skills', 'alpha-skill', 'SKILL.md'), 'utf8')
    ).toContain('remote alpha-skill v2')
  })

  it('serializes concurrent MCP self-heal and legacy symlink retirement without ENOENT', async () => {
    const root = await createTempDir('orca-mcp-self-heal-')
    const homeDir = path.join(root, 'home')
    const bundledPackDir = path.join(root, 'bundled')
    await createSymlinkedAgentHome(homeDir)

    const skillName = 'alpha-mcp-skill'
    const bundledSkillDir = path.join(bundledPackDir, skillName)
    await mkdir(path.join(bundledSkillDir, 'scripts'), { recursive: true })
    await writeFile(path.join(bundledSkillDir, 'SKILL.md'), '---\nname: alpha-mcp-skill\n---\n')
    await writeFile(path.join(bundledSkillDir, 'scripts', 'server.py'), 'print("ok")\n')

    const legacyGeminiRoot = path.join(homeDir, '.gemini', 'skills')
    await mkdir(legacyGeminiRoot, { recursive: true })
    const legacyLink = path.join(legacyGeminiRoot, skillName)
    await symlink(
      path.join(homeDir, '.agents', 'skills', skillName),
      legacyLink,
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    const spec = {
      skillName,
      serverScriptName: 'server.py',
      legacyGeminiMirror: 'retire-if-exists' as const
    }

    const results = await Promise.all([
      ensureBundledSkillMcpFilesPresent(spec, homeDir, bundledPackDir),
      ensureBundledSkillMcpFilesPresent(spec, homeDir, bundledPackDir),
      ensureBundledSkillMcpFilesPresent(spec, homeDir, bundledPackDir)
    ])

    expect(results).toEqual([true, true, true])
    expect(
      await readFile(
        path.join(homeDir, '.agents', 'skills', skillName, 'scripts', 'server.py'),
        'utf8'
      )
    ).toContain('ok')
  })
})
