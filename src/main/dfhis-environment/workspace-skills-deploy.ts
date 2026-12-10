import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { DfHisEnvironmentConfig } from './config'
import { getCachedDfHisWorkflowPackPathIfPresent } from './remote-workflow-pack-installer'

const MANAGED_BY_MARKER = 'orca-dfhis-setup'

type WorkspaceSkillEntry = {
  path: string
  include_only?: string[]
  exclude?: string[]
}

type WorkspaceSkillsManifest = {
  managedBy: string
  entries: WorkspaceSkillEntry[]
}

type WorkspaceMountRule = {
  workspacePath: string
  label: string
  includeOnly?: string[]
  exclude?: string[]
}

async function isDirectory(targetPath: string): Promise<boolean> {
  if (!targetPath) {
    return false
  }
  try {
    return (await stat(targetPath)).isDirectory()
  } catch {
    return false
  }
}

async function addLocalGitExclude(
  workspacePath: string,
  patterns: readonly string[]
): Promise<void> {
  const gitDirectory = path.join(workspacePath, '.git')
  if (!(await isDirectory(gitDirectory))) {
    return
  }
  const excludePath = path.join(gitDirectory, 'info', 'exclude')
  await mkdir(path.dirname(excludePath), { recursive: true })
  let existingLines: string[] = []
  try {
    existingLines = (await readFile(excludePath, 'utf8')).split(/\r?\n/)
  } catch {
    existingLines = []
  }
  const nextLines = [...existingLines]
  let changed = false
  for (const pattern of patterns) {
    if (!nextLines.includes(pattern)) {
      nextLines.push(pattern)
      changed = true
    }
  }
  if (changed) {
    const cleaned = nextLines.filter((line, idx) => idx < nextLines.length - 1 || line !== '')
    await writeFile(excludePath, `${cleaned.join('\n')}\n`, 'utf8')
  }
}

async function isManagedOrMissing(configPath: string): Promise<boolean> {
  let content: string
  try {
    content = await readFile(configPath, 'utf8')
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
  }
  try {
    const parsed: unknown = JSON.parse(content)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'managedBy' in parsed &&
      parsed.managedBy === MANAGED_BY_MARKER
    )
  } catch {
    return false
  }
}

function buildWorkspaceMountRules(
  config: Pick<DfHisEnvironmentConfig, 'hisCodeRoot' | 'archiveWorkspacePath' | 'ygtWorkspaceRoot'>
): WorkspaceMountRule[] {
  const rules: WorkspaceMountRule[] = []
  if (config.hisCodeRoot) {
    rules.push(
      {
        workspacePath: path.join(config.hisCodeRoot, 'backend'),
        label: 'HIS backend',
        exclude: [
          'qc-.*',
          'his-qc-.*',
          'his-ai-release',
          'ygt',
          'ui-spec-review',
          'devextreme-.*',
          'dfhis-domain-frontend-ui',
          'dfhis-frontend-unit-test-guide',
          'dfhis-e2e-reuse',
          'dfhis-ui-test-delivery',
          'cors-browser',
          'orca-secret-token-filling',
          'dfai-deploy'
        ]
      },
      {
        workspacePath: path.join(config.hisCodeRoot, 'web'),
        label: 'HIS frontend',
        exclude: [
          'qc-.*',
          'his-qc-.*',
          'his-ai-release',
          'ygt',
          'dfhis-java-unit-test-guide',
          'dfhis-domain-external-api',
          'dfhis-agg-requirement-merge',
          'dfai-deploy'
        ]
      },
      {
        workspacePath: path.join(config.hisCodeRoot, 'qc-ai'),
        label: 'QC-AI',
        includeOnly: [
          'qc-.*',
          'his-qc-.*',
          'his-ai-release',
          'dfhis-domain-bingli-bingan',
          'dfhis-company-environment',
          'his-workflow-harness',
          'dfhis-e2e-reuse'
        ]
      }
    )
  }
  if (config.ygtWorkspaceRoot) {
    rules.push({
      workspacePath: config.ygtWorkspaceRoot,
      label: 'YGT',
      includeOnly: [
        'ygt',
        'dfhis-company-environment',
        'ui-spec-review',
        'devextreme-diagnostics',
        'gitlab-network-delivery',
        'yunxiao-requirement-archiver',
        'requirement-.*'
      ]
    })
  }
  if (config.archiveWorkspacePath) {
    rules.push({
      workspacePath: config.archiveWorkspacePath,
      label: 'Yunxiao archive workspace',
      exclude: ['qc-.*', 'his-qc-.*', 'dfai-deploy']
    })
  }
  return rules
}

/**
 * One-click workspace skill routing deployment:
 * Writes scoped `.agents/skills.json` into configured HIS/YGT/Yunxiao workspaces
 * pointing at the cached team skill pack so each workspace loads only its relevant
 * skills without exceeding context budgets or dirtying Git working trees.
 */
export async function deployDfHisWorkspaceSkillConfigs(
  config: Pick<DfHisEnvironmentConfig, 'hisCodeRoot' | 'archiveWorkspacePath' | 'ygtWorkspaceRoot'>,
  packDirectoryOverride?: string | null
): Promise<string[]> {
  const packDirectory = packDirectoryOverride ?? (await getCachedDfHisWorkflowPackPathIfPresent())
  if (!packDirectory || !(await isDirectory(packDirectory))) {
    return []
  }

  const rules = buildWorkspaceMountRules(config)
  const messages: string[] = []
  for (const rule of rules) {
    if (!(await isDirectory(rule.workspacePath))) {
      continue
    }
    const configPath = path.join(rule.workspacePath, '.agents', 'skills.json')
    if (!(await isManagedOrMissing(configPath))) {
      messages.push(`Preserved custom workspace skills.json for ${rule.label} at ${configPath}.`)
      continue
    }
    const entry: WorkspaceSkillEntry = {
      path: packDirectory,
      ...(rule.includeOnly ? { include_only: rule.includeOnly } : {}),
      ...(rule.exclude ? { exclude: rule.exclude } : {})
    }
    const manifest: WorkspaceSkillsManifest = {
      managedBy: MANAGED_BY_MARKER,
      entries: [entry]
    }
    await mkdir(path.dirname(configPath), { recursive: true })
    await writeFile(configPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    await addLocalGitExclude(rule.workspacePath, ['.agents/skills.json'])
    messages.push(`Deployed scoped workspace skills.json for ${rule.label} at ${configPath}.`)
  }
  return messages
}
