import type { TuiAgent } from './agent-launch/catalog/tui-agent'

/** Why: one workflow-pack row per supported agent home; keyed off TuiAgent so
 * newly supported agents join the checklist without another type edit. */
export type DfHisWorkflowPackPrerequisiteId =
  | 'dfhis-workflow-pack-agent-skills'
  | `dfhis-workflow-pack-${TuiAgent}`

/** Why: the MagicAPI pack mirrors the DFHIS pack homes; rows are aggregated into
 * one `oapi-develop-skill-pack` entry, but the per-home target ids stay typed. */
export type DfHisMagicApiSkillPackPrerequisiteId =
  | 'oapi-develop-skill-pack'
  | `oapi-develop-skill-pack-${TuiAgent}`

export type DfHisEnvironmentPrerequisiteId =
  | 'git'
  | 'python'
  | 'gitlab'
  | 'yunxiao-mcp'
  | 'his-mcp'
  | 'yunxiao-mcp-tools'
  | 'his-mcp-tools'
  | 'his-remote-ops-mcp'
  | 'desktop-cua-mcp'
  | 'his-plugin-dev-mcp'
  | DfHisMagicApiSkillPackPrerequisiteId
  | DfHisWorkflowPackPrerequisiteId
  | 'his-code-root'
  | 'his-workflow-catalog'
  | 'archive-workspace'
  | 'kimi-cli'
  | 'relay-exec-model'

export type DfHisEnvironmentPrerequisiteStatus = 'ok' | 'missing' | 'invalid'

export type DfHisEnvironmentPrerequisiteResult = {
  id: DfHisEnvironmentPrerequisiteId
  label: string
  status: DfHisEnvironmentPrerequisiteStatus
  summary: string
  detail?: string
  command?: string
  fixable: boolean
}

export type DfHisEnvironmentCheckResult = {
  checkedAt: string
  prerequisites: DfHisEnvironmentPrerequisiteResult[]
  config: DfHisEnvironmentConfigSnapshot
}

export type DfHisWorkflowGateSettings = {
  rcE2eGate: boolean
}

export type DfHisEnvironmentConfigInput = {
  gitlabHost?: string
  gitlabAccessToken?: string
  yunxiaoAccessToken?: string
  yunxiaoMcpUrl?: string
  hisMcpToken?: string
  hisMcpUrl?: string
  hisCodeRoot?: string
  hisWorkflowCatalogPath?: string
  archiveWorkspacePath?: string
  hisFactCardsRoot?: string
  hisFactIndexPath?: string
  ygtWorkspaceRoot?: string
  projectIndexManifestPath?: string
  projectCodeGraphPath?: string
  projectKnowledgeIndexPath?: string
  dfhisSkillPackUrl?: string
  magicApiEnvironments?: string
  magicApiBaseUrl?: string
  magicApiUsername?: string
  magicApiPassword?: string
  magicApiVersion?: string
  magicApiSkillPackUrl?: string
  relayExecModel?: string
  relayExecApiKey?: string
  visionApiKey?: string
  skillContributionUploadToken?: string
  smtpHost?: string
  smtpPort?: string
  smtpUser?: string
  smtpPassword?: string
  smtpFromName?: string
  emailCc?: string
  hisWorkflow?: { rcE2eGate?: boolean }
}

export type DfHisEnvironmentConfigSnapshot = {
  gitlabHost: string
  gitlabAccessToken: string
  hasGitlabAccessToken: boolean
  yunxiaoMcpUrl: string
  yunxiaoAccessToken: string
  hasYunxiaoAccessToken: boolean
  hisMcpUrl: string
  hisMcpToken: string
  hasHisMcpToken: boolean
  hisCodeRoot: string
  hisWorkflowCatalogPath: string
  archiveWorkspacePath: string
  hisFactCardsRoot: string
  hisFactIndexPath: string
  ygtWorkspaceRoot: string
  projectIndexManifestPath: string
  projectCodeGraphPath: string
  projectKnowledgeIndexPath: string
  dfhisSkillPackUrl: string
  magicApiEnvironments: string
  magicApiBaseUrl: string
  magicApiUsername: string
  magicApiPassword: string
  hasMagicApiPassword: boolean
  magicApiVersion: string
  magicApiSkillPackUrl: string
  relayExecModel: string
  relayExecApiKey: string
  hasRelayExecApiKey: boolean
  visionApiKey: string
  hasVisionApiKey: boolean
  hasSkillContributionUploadToken: boolean
  smtpHost: string
  smtpPort: string
  smtpUser: string
  smtpPassword: string
  hasSmtpPassword: boolean
  smtpFromName: string
  emailCc: string
  hisWorkflow: DfHisWorkflowGateSettings
}

export type DfHisEnvironmentInstallResult = {
  installed: boolean
  messages: string[]
  check: DfHisEnvironmentCheckResult
}
