import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type {
  DfHisEnvironmentConfigInput,
  DfHisEnvironmentInstallResult,
  DfHisEnvironmentPrerequisiteResult
} from '../../../../shared/dfhis-environment-types'
import { defineMethod } from '../core'
import {
  OptionalBoolean,
  OptionalPlainString
} from '../../../../shared/rpc-contract/rpc-param-primitives'
import {
  loadDfHisEnvironmentConfigSnapshot,
  readDfHisEnvironmentConfig,
  saveDfHisEnvironmentConfig,
  snapshotDfHisEnvironmentConfig,
  type DfHisEnvironmentConfig
} from '../../../dfhis-environment/config'
import {
  checkArchiveWorkspacePrerequisite,
  checkHisCodeRootPrerequisite,
  checkHisWorkflowCatalogPrerequisite,
  ensureArchiveWorkspace
} from '../../../dfhis-environment/dfhis-workspace-prerequisites'
import {
  checkDfHisWorkflowPackPrerequisites,
  ensureDfHisWorkflowPackInstalled,
  pullAndEnsureDfHisWorkflowPack
} from '../../../dfhis-environment/dfhis-workflow-pack-installer'
import { deployDfHisWorkspaceSkillConfigs } from '../../../dfhis-environment/workspace-skills-deploy'
import {
  checkGitPrerequisite,
  checkPythonPrerequisite,
  ensureDfHisCliPrerequisitesInstalled,
  getGlabInstallCommand,
  runDfHisCommand,
  runDfHisCommandWithInput
} from '../../../dfhis-environment/cli-prerequisites'
import {
  checkHisMcpPrerequisite,
  checkHisMcpToolsPrerequisite,
  checkYunxiaoMcpPrerequisite,
  checkYunxiaoMcpToolsPrerequisite
} from '../../../dfhis-environment/mcp-tool-prerequisites'
import {
  checkHisRemoteOpsMcpPrerequisite,
  ensureHisRemoteOpsMcpInstalled
} from '../../../dfhis-environment/his-remote-ops-mcp'
import {
  checkDesktopCuaMcpPrerequisite,
  ensureDesktopCuaMcpInstalled
} from '../../../dfhis-environment/desktop-cua-mcp'
import {
  checkKimiCliPrerequisite,
  checkRelayExecModelPrerequisite,
  ensureKimiRelayInstalled
} from '../../../dfhis-environment/kimi-relay-prerequisites'
import { ensureVisionSkillInstalled } from '../../../dfhis-environment/vision-skill-config'
import { describeYgtCompanyEnvironmentStatus } from '../../../dfhis-environment/ygt-company-environment'
import {
  checkMagicApiSkillPackPrerequisite,
  pullAndEnsureMagicApiSkillPack
} from '../../../dfhis-environment/magic-api-skill-pack'

const DfHisEnvironmentConfigInputSchema = lazyZodSchema(() =>
  z
    .object({
      gitlabHost: OptionalPlainString,
      gitlabAccessToken: OptionalPlainString,
      yunxiaoAccessToken: OptionalPlainString,
      yunxiaoMcpUrl: OptionalPlainString,
      hisMcpToken: OptionalPlainString,
      hisMcpUrl: OptionalPlainString,
      hisCodeRoot: OptionalPlainString,
      hisWorkflowCatalogPath: OptionalPlainString,
      archiveWorkspacePath: OptionalPlainString,
      hisFactCardsRoot: OptionalPlainString,
      hisFactIndexPath: OptionalPlainString,
      ygtWorkspaceRoot: OptionalPlainString,
      projectIndexManifestPath: OptionalPlainString,
      projectCodeGraphPath: OptionalPlainString,
      projectKnowledgeIndexPath: OptionalPlainString,
      dfhisSkillPackUrl: OptionalPlainString,
      magicApiEnvironments: OptionalPlainString,
      magicApiBaseUrl: OptionalPlainString,
      magicApiUsername: OptionalPlainString,
      magicApiPassword: OptionalPlainString,
      magicApiVersion: OptionalPlainString,
      magicApiSkillPackUrl: OptionalPlainString,
      relayExecModel: OptionalPlainString,
      relayExecApiKey: OptionalPlainString,
      visionApiKey: OptionalPlainString,
      skillContributionUploadToken: OptionalPlainString,
      smtpHost: OptionalPlainString,
      smtpPort: OptionalPlainString,
      smtpUser: OptionalPlainString,
      smtpPassword: OptionalPlainString,
      smtpFromName: OptionalPlainString,
      emailCc: OptionalPlainString,
      hisWorkflow: z.object({ rcE2eGate: OptionalBoolean }).optional()
    })
    .optional()
    .nullable()
    .transform((value) => value ?? undefined)
)

async function checkGitLabPrerequisite(): Promise<DfHisEnvironmentPrerequisiteResult> {
  const config = await readDfHisEnvironmentConfig()
  const version = await runDfHisCommand('glab', ['--version'])
  if (!version.ok) {
    return {
      id: 'gitlab',
      label: 'GitLab access',
      status: 'missing',
      summary: 'glab is not installed',
      detail: 'Install GitLab CLI, then authenticate with the team GitLab host.',
      command: `${getGlabInstallCommand()} && glab auth login --hostname ${config.gitlabHost}`,
      fixable: true
    }
  }

  const auth = await runDfHisCommand('glab', ['auth', 'status', '--hostname', config.gitlabHost])
  if (!auth.ok) {
    return {
      id: 'gitlab',
      label: 'GitLab access',
      status: 'invalid',
      summary: config.gitlabAccessToken
        ? 'Saved token has not been installed into glab'
        : 'glab is installed but not authenticated',
      detail: auth.stderr.trim() || auth.stdout.trim() || auth.errorMessage,
      command: `glab auth login --hostname ${config.gitlabHost} --stdin`,
      fixable: Boolean(config.gitlabAccessToken)
    }
  }

  return {
    id: 'gitlab',
    label: 'GitLab access',
    status: 'ok',
    summary: 'glab is authenticated',
    detail: auth.stdout.trim() || auth.stderr.trim(),
    fixable: false
  }
}

async function checkDfHisEnvironment() {
  await ensureDfHisWorkflowPackInstalled()
  await ensureHisRemoteOpsMcpInstalled()
  await ensureDesktopCuaMcpInstalled()
  const config = await readDfHisEnvironmentConfig()
  const [
    git,
    python,
    gitlab,
    yunxiaoMcp,
    hisMcp,
    yunxiaoMcpTools,
    hisMcpTools,
    hisRemoteOpsMcp,
    desktopCuaMcp,
    dfhisWorkflowPack,
    hisCodeRoot,
    hisWorkflowCatalog,
    archiveWorkspace,
    kimiCli,
    relayExecModel,
    magicApiSkillPack
  ] = await Promise.all([
    checkGitPrerequisite(),
    checkPythonPrerequisite(),
    checkGitLabPrerequisite(),
    checkYunxiaoMcpPrerequisite(),
    checkHisMcpPrerequisite(),
    checkYunxiaoMcpToolsPrerequisite(),
    checkHisMcpToolsPrerequisite(),
    checkHisRemoteOpsMcpPrerequisite(),
    checkDesktopCuaMcpPrerequisite(),
    checkDfHisWorkflowPackPrerequisites(),
    checkHisCodeRootPrerequisite(),
    checkHisWorkflowCatalogPrerequisite(),
    checkArchiveWorkspacePrerequisite(),
    checkKimiCliPrerequisite(),
    checkRelayExecModelPrerequisite(config),
    checkMagicApiSkillPackPrerequisite()
  ])
  return {
    checkedAt: new Date().toISOString(),
    prerequisites: [
      git,
      python,
      gitlab,
      yunxiaoMcp,
      hisMcp,
      yunxiaoMcpTools,
      hisMcpTools,
      hisRemoteOpsMcp,
      desktopCuaMcp,
      ...dfhisWorkflowPack,
      ...(magicApiSkillPack ? [magicApiSkillPack] : []),
      hisCodeRoot,
      hisWorkflowCatalog,
      archiveWorkspace,
      kimiCli,
      relayExecModel
    ],
    config: snapshotDfHisEnvironmentConfig(config)
  }
}

async function installGitLabAccess(config: DfHisEnvironmentConfig): Promise<string> {
  const version = await runDfHisCommand('glab', ['--version'])
  if (!version.ok) {
    return `GitLab CLI is not installed. Run ${getGlabInstallCommand()}, then Save & install again.`
  }
  if (!config.gitlabAccessToken) {
    return 'GitLab access token is not saved yet.'
  }
  const auth = await runDfHisCommandWithInput(
    'glab',
    ['auth', 'login', '--hostname', config.gitlabHost, '--stdin'],
    config.gitlabAccessToken
  )
  if (!auth.ok) {
    return `GitLab auth failed: ${auth.stderr.trim() || auth.stdout.trim() || auth.errorMessage || 'Unknown error'}`
  }
  return `GitLab access installed for ${config.gitlabHost}.`
}

async function installDfHisEnvironment(
  configInput?: DfHisEnvironmentConfigInput
): Promise<DfHisEnvironmentInstallResult> {
  const config = configInput
    ? await saveDfHisEnvironmentConfig(configInput)
    : await readDfHisEnvironmentConfig()
  const messages = [
    configInput ? 'Saved DFHIS setup configuration.' : 'Using saved DFHIS setup configuration.',
    ...(await ensureDfHisCliPrerequisitesInstalled()),
    await installGitLabAccess(config),
    ...(await pullAndEnsureDfHisWorkflowPack(config.dfhisSkillPackUrl)),
    ...(await ensureHisRemoteOpsMcpInstalled()),
    ...(await ensureDesktopCuaMcpInstalled()),
    ...(await deployDfHisWorkspaceSkillConfigs(config)),
    ...(await pullAndEnsureMagicApiSkillPack(config.magicApiSkillPackUrl)),
    await describeYgtCompanyEnvironmentStatus(),
    await ensureArchiveWorkspace(config),
    ...(await ensureKimiRelayInstalled(config)),
    ...(await ensureVisionSkillInstalled(config))
  ]
  return {
    installed: messages.every(
      (message) => !message.includes('failed') && !message.includes('not installed')
    ),
    messages,
    check: await checkDfHisEnvironment()
  }
}

export const DFHIS_ENVIRONMENT_METHODS = [
  defineMethod({
    name: 'dfhisEnvironment.getConfig',
    permission: 'workspace',
    params: null,
    handler: async () => ({ config: await loadDfHisEnvironmentConfigSnapshot() })
  }),
  defineMethod({
    name: 'dfhisEnvironment.check',
    permission: 'workspace',
    params: null,
    handler: async () => ({ check: await checkDfHisEnvironment() })
  }),
  defineMethod({
    name: 'dfhisEnvironment.install',
    permission: 'host-admin',
    params: DfHisEnvironmentConfigInputSchema,
    handler: async (params) => ({ result: await installDfHisEnvironment(params) })
  })
]
