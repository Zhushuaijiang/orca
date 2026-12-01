import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { setAppEnvironment } from '../../shared/app-environment'
import {
  checkDfHisWorkflowPackPrerequisites,
  ensureDfHisWorkflowPackInstalled,
  getDfHisSkillPath
} from './dfhis-workflow-pack-installer'
import { DFHIS_WORKFLOW_PACK_NAMES } from './dfhis-workflow-pack-targets'
import {
  getCachedDfHisWorkflowPackPathIfPresent,
  installRemoteDfHisWorkflowPack
} from './remote-workflow-pack-installer'

const testEnvironment = {
  getPath: () => '/tmp/orca-workflow-pack-local-edit-test',
  getVersion: () => '1.4.164-test',
  isPackaged: () => false,
  getAppPath: () => process.cwd(),
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
}

setAppEnvironment(testEnvironment)

const temporaryDirectories: string[] = []

async function createTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'orca-workflow-pack-local-edit-'))
  temporaryDirectories.push(directory)
  return directory
}

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

async function writeRemoteSkillPackManifest(
  directory: string,
  skillNames: readonly string[] = DFHIS_WORKFLOW_PACK_NAMES
): Promise<string> {
  const files = skillNames.map((name) => {
    const content = `---\nname: ${name}\n---\nremote ${name} skill\n`
    return { path: `${name}/SKILL.md`, sha256: sha256(content), content }
  })
  const manifestPath = path.join(directory, 'dfhis-skill-pack.json')
  await writeFile(
    manifestPath,
    `${JSON.stringify({ schemaVersion: 1, skillPackId: 'dfhis', version: 'test-pack', files }, null, 2)}\n`
  )
  return manifestPath
}

describe('DFHIS workflow pack local edits', () => {
  afterEach(async () => {
    delete process.env.ORCA_USER_DATA_PATH
    setAppEnvironment(testEnvironment)
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => rm(directory, { recursive: true, force: true }))
    )
  })

  it('installs and rechecks a pulled DFHIS pack without the separate ygt skill', async () => {
    const homeDirectory = await createTemporaryDirectory()
    const userDataDirectory = await createTemporaryDirectory()
    process.env.ORCA_USER_DATA_PATH = userDataDirectory
    const manifestPath = await writeRemoteSkillPackManifest(
      userDataDirectory,
      DFHIS_WORKFLOW_PACK_NAMES.filter((name) => name !== 'ygt')
    )

    await installRemoteDfHisWorkflowPack(manifestPath, homeDirectory)

    await expect(readFile(getDfHisSkillPath(homeDirectory), 'utf8')).resolves.toContain(
      'remote yunxiao-requirement-archiver skill'
    )
    await expect(getCachedDfHisWorkflowPackPathIfPresent()).resolves.toBe(
      path.join(userDataDirectory, 'dfhis-workflow-pack-cache', 'dfhis')
    )
    await ensureDfHisWorkflowPackInstalled(homeDirectory)
    const check = await checkDfHisWorkflowPackPrerequisites(homeDirectory)
    expect(check.every((result) => result.status === 'ok')).toBe(true)
  })

  it('keeps a locally edited skill when another skill in the pulled pack changes', async () => {
    const homeDirectory = await createTemporaryDirectory()
    const userDataDirectory = await createTemporaryDirectory()
    process.env.ORCA_USER_DATA_PATH = userDataDirectory
    await installRemoteDfHisWorkflowPack(
      await writeRemoteSkillPackManifest(userDataDirectory),
      homeDirectory
    )

    const contactsPath = path.join(
      homeDirectory,
      '.codex',
      'skills',
      'yunxiao-contacts',
      'SKILL.md'
    )
    const mergePath = path.join(homeDirectory, '.codex', 'skills', 'his-release-merge', 'SKILL.md')
    await writeFile(contactsPath, 'local contacts edit', 'utf8')
    const cacheRoot = path.join(userDataDirectory, 'dfhis-workflow-pack-cache', 'dfhis')
    await writeFile(
      path.join(cacheRoot, 'yunxiao-contacts', 'SKILL.md'),
      '---\nname: yunxiao-contacts\n---\nremote contacts skill updated\n',
      'utf8'
    )
    const installedManifestPath = path.join(
      homeDirectory,
      '.codex',
      'skills',
      '.orca-dfhis-workflow-pack.json'
    )
    const installedManifest = JSON.parse(await readFile(installedManifestPath, 'utf8')) as {
      skillHashes?: Record<string, string>
      packageHash: string
    }
    delete installedManifest.skillHashes
    installedManifest.packageHash = 'a'.repeat(64)
    await writeFile(installedManifestPath, `${JSON.stringify(installedManifest, null, 2)}\n`)

    await ensureDfHisWorkflowPackInstalled(homeDirectory)
    await expect(readFile(contactsPath, 'utf8')).resolves.toBe('local contacts edit')
    await expect(readFile(mergePath, 'utf8')).resolves.toContain('remote his-release-merge skill')

    await writeFile(
      path.join(cacheRoot, 'his-release-merge', 'SKILL.md'),
      '---\nname: his-release-merge\n---\nremote merge skill updated\n',
      'utf8'
    )
    await ensureDfHisWorkflowPackInstalled(homeDirectory)
    await expect(readFile(contactsPath, 'utf8')).resolves.toBe('local contacts edit')
    await expect(readFile(mergePath, 'utf8')).resolves.toContain('remote merge skill updated')
  })

  it('keeps a pulled DFHIS pack after the app version changes', async () => {
    const homeDirectory = await createTemporaryDirectory()
    const userDataDirectory = await createTemporaryDirectory()
    process.env.ORCA_USER_DATA_PATH = userDataDirectory
    await installRemoteDfHisWorkflowPack(
      await writeRemoteSkillPackManifest(userDataDirectory),
      homeDirectory
    )
    setAppEnvironment({ ...testEnvironment, getVersion: () => '1.4.164-upgraded' })

    await ensureDfHisWorkflowPackInstalled(homeDirectory)
    await expect(readFile(getDfHisSkillPath(homeDirectory), 'utf8')).resolves.toContain(
      'remote yunxiao-requirement-archiver skill'
    )
  })

  it('prunes unmodified retired skills after pack consolidation while preserving locally edited retired skills', async () => {
    const homeDirectory = await createTemporaryDirectory()
    const userDataDirectory = await createTemporaryDirectory()
    process.env.ORCA_USER_DATA_PATH = userDataDirectory
    const v1Manifest = await writeRemoteSkillPackManifest(userDataDirectory, [
      ...DFHIS_WORKFLOW_PACK_NAMES,
      'dfhis-legacy-unmodified',
      'dfhis-legacy-edited'
    ])
    await installRemoteDfHisWorkflowPack(v1Manifest, homeDirectory)

    const unmodifiedDir = path.join(homeDirectory, '.agents', 'skills', 'dfhis-legacy-unmodified')
    const editedDir = path.join(homeDirectory, '.agents', 'skills', 'dfhis-legacy-edited')
    expect(existsSync(unmodifiedDir)).toBe(true)
    expect(existsSync(editedDir)).toBe(true)

    // User locally edits one retired skill; leaves the other untouched
    await writeFile(path.join(editedDir, 'SKILL.md'), 'user custom local notes\n', 'utf8')

    // v2 remote pack consolidates away both legacy skills into a domain mother skill
    const v2Manifest = await writeRemoteSkillPackManifest(userDataDirectory, [
      ...DFHIS_WORKFLOW_PACK_NAMES,
      'dfhis-domain-menzhen'
    ])
    const messages = await installRemoteDfHisWorkflowPack(v2Manifest, homeDirectory)

    expect(existsSync(unmodifiedDir)).toBe(false)
    expect(existsSync(editedDir)).toBe(true)
    expect(
      existsSync(path.join(homeDirectory, '.agents', 'skills', 'dfhis-domain-menzhen', 'SKILL.md'))
    ).toBe(true)
    expect(messages.some((m) => m.includes('Pruned 1 retired skill(s)'))).toBe(true)
  })

  it('replaces colliding symlinks in agent skill homes instead of failing with EISDIR', async () => {
    const homeDirectory = await createTemporaryDirectory()
    const userDataDirectory = await createTemporaryDirectory()
    const externalSkillDir = await createTemporaryDirectory()
    process.env.ORCA_USER_DATA_PATH = userDataDirectory

    await writeFile(
      path.join(externalSkillDir, 'SKILL.md'),
      '---\nname: qc-ai-199-preprod\n---\nlegacy symlinked copy\n',
      'utf8'
    )
    const codexSkillsDir = path.join(homeDirectory, '.codex', 'skills')
    const claudeSkillsDir = path.join(homeDirectory, '.claude', 'skills')
    await mkdir(codexSkillsDir, { recursive: true })
    await mkdir(claudeSkillsDir, { recursive: true })
    await symlink(externalSkillDir, path.join(codexSkillsDir, 'qc-ai-199-preprod'))
    await symlink(
      path.join(externalSkillDir, 'missing-target'),
      path.join(claudeSkillsDir, 'qc-ai-199-preprod')
    )

    const manifestPath = await writeRemoteSkillPackManifest(userDataDirectory, [
      ...DFHIS_WORKFLOW_PACK_NAMES,
      'qc-ai-199-preprod'
    ])
    await installRemoteDfHisWorkflowPack(manifestPath, homeDirectory)

    const codexStat = await lstat(path.join(codexSkillsDir, 'qc-ai-199-preprod'))
    const claudeStat = await lstat(path.join(claudeSkillsDir, 'qc-ai-199-preprod'))
    expect(codexStat.isSymbolicLink()).toBe(false)
    expect(codexStat.isDirectory()).toBe(true)
    expect(claudeStat.isSymbolicLink()).toBe(false)
    expect(claudeStat.isDirectory()).toBe(true)
    await expect(
      readFile(path.join(codexSkillsDir, 'qc-ai-199-preprod', 'SKILL.md'), 'utf8')
    ).resolves.toContain('remote qc-ai-199-preprod skill')
    // External symlink target itself must remain untouched
    await expect(readFile(path.join(externalSkillDir, 'SKILL.md'), 'utf8')).resolves.toContain(
      'legacy symlinked copy'
    )
  })
})
