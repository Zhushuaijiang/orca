import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deployDfHisWorkspaceSkillConfigs } from './workspace-skills-deploy'

const temporaryDirectories: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-workspace-skills-deploy-'))
  temporaryDirectories.push(dir)
  return dir
}

describe('deployDfHisWorkspaceSkillConfigs', () => {
  afterEach(async () => {
    await Promise.all(
      temporaryDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    )
  })

  it('deploys scoped .agents/skills.json for existing workspaces and updates .git/info/exclude', async () => {
    const root = await createTempDir()
    const packDir = path.join(root, 'cache', 'dfhis')
    const hisRoot = path.join(root, 'his')
    const backendDir = path.join(hisRoot, 'backend')
    const webDir = path.join(hisRoot, 'web')
    const qcAiDir = path.join(hisRoot, 'qc-ai')
    const ygtDir = path.join(root, 'ygt')
    const yunxiaoDir = path.join(root, 'yunxiao')

    await Promise.all([
      mkdir(packDir, { recursive: true }),
      mkdir(backendDir, { recursive: true }),
      mkdir(webDir, { recursive: true }),
      mkdir(path.join(qcAiDir, '.git'), { recursive: true }),
      mkdir(ygtDir, { recursive: true }),
      mkdir(yunxiaoDir, { recursive: true })
    ])

    const messages = await deployDfHisWorkspaceSkillConfigs(
      {
        hisCodeRoot: hisRoot,
        ygtWorkspaceRoot: ygtDir,
        archiveWorkspacePath: yunxiaoDir
      },
      packDir
    )

    expect(messages).toHaveLength(5)
    const qcConfig = JSON.parse(
      await readFile(path.join(qcAiDir, '.agents', 'skills.json'), 'utf8')
    ) as { managedBy: string; entries: { path: string; include_only?: string[] }[] }
    expect(qcConfig.managedBy).toBe('orca-dfhis-setup')
    expect(qcConfig.entries[0]?.path).toBe(packDir)
    expect(qcConfig.entries[0]?.include_only).toContain('qc-.*')
    expect(qcConfig.entries[0]?.include_only).toContain('dfhis-domain-bingli-bingan')

    const excludeText = await readFile(path.join(qcAiDir, '.git', 'info', 'exclude'), 'utf8')
    expect(excludeText).toContain('.agents/skills.json')
    expect(existsSync(path.join(backendDir, '.agents', 'skills.json'))).toBe(true)
    expect(existsSync(path.join(webDir, '.agents', 'skills.json'))).toBe(true)
    expect(existsSync(path.join(ygtDir, '.agents', 'skills.json'))).toBe(true)
    expect(existsSync(path.join(yunxiaoDir, '.agents', 'skills.json'))).toBe(true)
  })

  it('preserves user-customized unmanaged .agents/skills.json without overwriting', async () => {
    const root = await createTempDir()
    const packDir = path.join(root, 'cache', 'dfhis')
    const hisRoot = path.join(root, 'his')
    const backendDir = path.join(hisRoot, 'backend')
    await Promise.all([
      mkdir(packDir, { recursive: true }),
      mkdir(path.join(backendDir, '.agents'), { recursive: true })
    ])
    const customPath = path.join(backendDir, '.agents', 'skills.json')
    const customBody = '{"entries":[{"path":"~/custom-ssot"}]}\n'
    await writeFile(customPath, customBody, 'utf8')

    const messages = await deployDfHisWorkspaceSkillConfigs(
      { hisCodeRoot: hisRoot, ygtWorkspaceRoot: '', archiveWorkspacePath: '' },
      packDir
    )

    expect(messages[0]).toContain('Preserved custom workspace skills.json')
    await expect(readFile(customPath, 'utf8')).resolves.toBe(customBody)
  })
})
