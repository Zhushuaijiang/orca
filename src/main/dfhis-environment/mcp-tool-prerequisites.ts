import type { DfHisEnvironmentPrerequisiteResult } from '../../shared/dfhis-environment-types'
import { getHisMcpConnection, getOfficialYunxiaoConnection } from '../yunxiao/mcp-connections'
import { listTools, openMcpSession, type McpConnection } from '../yunxiao/mcp-http-transport'

const REQUIRED_HIS_MCP_TOOLS = ['dfhis_agent_chat'] as const

const YUNXIAO_TOKEN_COMMAND =
  process.platform === 'win32' ? 'setx YUNXIAO_ACCESS_TOKEN ...' : 'export YUNXIAO_ACCESS_TOKEN=...'
const HIS_MCP_TOKEN_COMMAND =
  process.platform === 'win32' ? 'setx HIS_MCP_TOKEN ...' : 'export HIS_MCP_TOKEN=...'

export async function checkYunxiaoMcpPrerequisite(): Promise<DfHisEnvironmentPrerequisiteResult> {
  const connection = await getOfficialYunxiaoConnection()
  if (!connection) {
    return {
      id: 'yunxiao-mcp',
      label: 'Yunxiao MCP',
      status: 'missing',
      summary: 'YUNXIAO_ACCESS_TOKEN is not set',
      detail: 'Paste the Yunxiao access token in DFHIS Setup, then click Save & install.',
      command: YUNXIAO_TOKEN_COMMAND,
      fixable: true
    }
  }
  return {
    id: 'yunxiao-mcp',
    label: 'Yunxiao MCP',
    status: 'ok',
    summary: 'Token configured',
    detail: connection.url,
    fixable: false
  }
}

export async function checkHisMcpPrerequisite(): Promise<DfHisEnvironmentPrerequisiteResult> {
  const connection = await getHisMcpConnection()
  if (!connection.bearerToken && !connection.hasQueryToken) {
    return {
      id: 'his-mcp',
      label: 'HIS MCP business expert',
      status: 'missing',
      summary: 'HIS MCP credentials are required for business-semantics verification',
      detail:
        'Configure HIS MCP so diagnosis, rule, dictionary, tenant, and cross-station decisions can be verified before implementation.',
      command: HIS_MCP_TOKEN_COMMAND,
      fixable: true
    }
  }
  return {
    id: 'his-mcp',
    label: 'HIS MCP business expert',
    status: 'ok',
    summary: 'Credentials configured',
    detail: connection.url,
    fixable: false
  }
}

const REQUIRED_YUNXIAO_MCP_TOOLS = [
  'get_current_organization_info',
  'get_current_user',
  'get_work_item',
  'list_workitem_attachments',
  'get_workitem_file',
  'list_work_item_comments',
  'create_work_item_comment',
  'get_work_item_type_field_config',
  'get_work_item_workflow',
  'update_work_item'
] as const

async function checkRequiredMcpTools(args: {
  id: DfHisEnvironmentPrerequisiteResult['id']
  label: string
  missingTokenSummary: string
  connection: McpConnection | null
  clientName: string
  requiredTools: readonly string[]
}): Promise<DfHisEnvironmentPrerequisiteResult> {
  if (!args.connection || (!args.connection.bearerToken && !args.connection.hasQueryToken)) {
    return {
      id: args.id,
      label: args.label,
      status: 'missing',
      summary: args.missingTokenSummary,
      fixable: false
    }
  }
  try {
    const sessionId = await openMcpSession(args.connection, args.clientName)
    const availableTools = new Set(await listTools(args.connection, sessionId, 60_000))
    const missingTools = args.requiredTools.filter((tool) => !availableTools.has(tool))
    if (missingTools.length > 0) {
      return {
        id: args.id,
        label: args.label,
        status: 'invalid',
        summary: 'MCP server is reachable but required tools are missing',
        detail: `Missing: ${missingTools.join(', ')}`,
        fixable: false
      }
    }
    return {
      id: args.id,
      label: args.label,
      status: 'ok',
      summary: 'Required MCP tools are available',
      detail: args.requiredTools.join(', '),
      fixable: false
    }
  } catch (error) {
    return {
      id: args.id,
      label: args.label,
      status: 'invalid',
      summary: 'MCP tools could not be verified',
      detail: error instanceof Error ? error.message : String(error),
      fixable: false
    }
  }
}

export async function checkHisMcpToolsPrerequisite(): Promise<DfHisEnvironmentPrerequisiteResult> {
  return checkRequiredMcpTools({
    id: 'his-mcp-tools',
    label: 'HIS MCP business tools',
    missingTokenSummary: 'HIS MCP token is not set',
    connection: await getHisMcpConnection(),
    clientName: 'orca-dfhis-his-mcp-check',
    requiredTools: REQUIRED_HIS_MCP_TOOLS
  })
}

export async function checkYunxiaoMcpToolsPrerequisite(): Promise<DfHisEnvironmentPrerequisiteResult> {
  return checkRequiredMcpTools({
    id: 'yunxiao-mcp-tools',
    label: 'Yunxiao MCP tools',
    missingTokenSummary: 'Yunxiao access token is not set',
    connection: await getOfficialYunxiaoConnection(),
    clientName: 'orca-dfhis-yunxiao-mcp-check',
    requiredTools: REQUIRED_YUNXIAO_MCP_TOOLS
  })
}
