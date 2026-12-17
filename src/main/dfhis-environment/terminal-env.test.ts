import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../shared/types'
import { buildYunxiaoTerminalEnv } from './terminal-env'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/tmp/orca-terminal-env-test-user-data'
  }
}))

let userDataDirectory: string
let previousUserDataPath: string | undefined

function folderWorkspace(
  provider: NonNullable<FolderWorkspace['linkedTask']>['provider']
): FolderWorkspace {
  return {
    id: 'folder-1',
    projectGroupId: 'group-1',
    name: 'DFHIS-31704',
    folderPath: '/workspace/yunxiao',
    linkedTask: {
      provider,
      type: 'issue',
      number: 0,
      title: 'DFHIS-31704 test',
      url: 'https://devops.aliyun.com/projex/req/DFHIS-31704',
      yunxiaoIdentifier: provider === 'yunxiao' ? 'DFHIS-31704' : undefined
    },
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
}

describe('Yunxiao terminal environment', () => {
  beforeEach(async () => {
    previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    userDataDirectory = await mkdtemp(join(tmpdir(), 'orca-dfhis-env-'))
    process.env.ORCA_USER_DATA_PATH = userDataDirectory
    await writeFile(
      join(userDataDirectory, 'dfhis-environment.json'),
      JSON.stringify({
        yunxiaoAccessToken: 'yunxiao-token',
        yunxiaoMcpUrl: 'https://openapi-rdc.aliyuncs.com/ai/mcp',
        hisMcpToken: 'his-token',
        hisMcpUrl: 'http://192.168.1.10:9020/mcp',
        magicApiEnvironments: '本地152=http://192.168.1.152:9059/magic/web',
        magicApiBaseUrl: 'http://192.168.1.152:9059/magic/web',
        magicApiUsername: 'admin',
        magicApiPassword: 'magic-secret',
        magicApiVersion: '2.2.2 / magic-script 1.9.0',
        hisCodeRoot: '/workspace/default-code',
        hisWorkflowCatalogPath: '/workspace/his-workflow-catalog.json',
        archiveWorkspacePath: '/workspace/yunxiao',
        hisFactCardsRoot: '/workspace/fact-cards',
        hisFactIndexPath: '/workspace/cache/fact-cards.json',
        ygtWorkspaceRoot: '/workspace/ygt',
        projectIndexManifestPath: '/workspace/cache/projects/manifest.json',
        projectCodeGraphPath: '/workspace/cache/projects/code-graph.json',
        projectKnowledgeIndexPath: '/workspace/cache/projects/knowledge.json'
      })
    )
  })

  afterEach(async () => {
    if (previousUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataPath
    }
    await rm(userDataDirectory, { recursive: true, force: true })
  })

  it('injects Yunxiao credentials and workspace-scoped paths into Yunxiao-linked workspaces', async () => {
    const env = await buildYunxiaoTerminalEnv(
      folderWorkspace('yunxiao'),
      { PATH: '/bin' },
      {
        codeWorkspaceRoot: '/workspace/selected-code-repo',
        workspaceRoot: '/workspace/yunxiao'
      }
    )

    expect(env).toMatchObject({
      PATH: '/bin',
      YUNXIAO_WORK_ITEM_ID: 'DFHIS-31704',
      YUNXIAO_REQUIREMENT_DIR: '/workspace/yunxiao/DFHIS-31704',
      YUNXIAO_CODE_WORKSPACE_ROOT: '/workspace/selected-code-repo',
      YUNXIAO_DEFAULT_CODE_ROOT: '/workspace/default-code',
      YUNXIAO_ACCESS_TOKEN: 'yunxiao-token',
      YUNXIAO_MCP_URL: 'https://openapi-rdc.aliyuncs.com/ai/mcp',
      HIS_MCP_TOKEN: 'his-token',
      HIS_MCP_URL: 'http://192.168.1.10:9020/mcp',
      MAGIC_BASE_URL: 'http://192.168.1.152:9059/magic/web',
      MAGIC_USERNAME: 'admin',
      MAGIC_PASSWORD: 'magic-secret',
      MAGIC_API_VERSION: '2.2.2 / magic-script 1.9.0',
      HIS_WORKFLOW_CATALOG: '/workspace/his-workflow-catalog.json',
      YUNXIAO_ARCHIVE_WORKSPACE: '/workspace/yunxiao',
      HIS_FACT_CARDS_ROOT: '/workspace/fact-cards',
      HIS_FACT_INDEX_PATH: '/workspace/cache/fact-cards.json',
      HIS_CODE_INDEX_PATH: '/workspace/cache/code-paths.json',
      ORCA_YGT_WORKSPACE_ROOT: '/workspace/ygt',
      ORCA_PROJECT_INDEX_MANIFEST: '/workspace/cache/projects/manifest.json',
      ORCA_PROJECT_CODE_GRAPH_PATH: '/workspace/cache/projects/code-graph.json',
      ORCA_PROJECT_KNOWLEDGE_INDEX_PATH: '/workspace/cache/projects/knowledge.json',
      HIS_WORKFLOW_HARNESS_ROOT: expect.stringContaining('his-workflow-harness'),
      DFHIS_PROJECT_FAMILY: 'unknown',
      DFHIS_NODE_SOURCE: 'unknown',
      DFHIS_PACKAGE_MANAGER: 'unknown'
    })
    expect(env.HIS_CODE_ROOT).toBeUndefined()
  })

  it('does not nest the requirement directory when the workspace already points at it', async () => {
    const env = await buildYunxiaoTerminalEnv(
      folderWorkspace('yunxiao'),
      {},
      { workspaceRoot: '/workspace/yunxiao/DFHIS-31704' }
    )

    expect(env.YUNXIAO_REQUIREMENT_DIR).toBe('/workspace/yunxiao/DFHIS-31704')
  })

  it('falls back to the configured default code root when no repo was selected', async () => {
    const env = await buildYunxiaoTerminalEnv(folderWorkspace('yunxiao'), {})

    expect(env.YUNXIAO_CODE_WORKSPACE_ROOT).toBe('/workspace/default-code')
  })

  it('does not inject saved credentials into non-Yunxiao workspaces', async () => {
    expect(await buildYunxiaoTerminalEnv(folderWorkspace('github'), { PATH: '/bin' })).toEqual({
      PATH: '/bin'
    })
  })

  it('does not override explicit shell credentials', async () => {
    const env = await buildYunxiaoTerminalEnv(folderWorkspace('yunxiao'), {
      HIS_MCP_TOKEN: 'shell-token'
    })

    expect(env.HIS_MCP_TOKEN).toBe('shell-token')
  })

  it('injects YGT company credentials from the installed reference document', async () => {
    const env = await buildYunxiaoTerminalEnv(folderWorkspace('yunxiao'), {})

    expect(env.YGT_JENKINS_USER).toBe('admin')
    expect(env.YGT_JENKINS_PASSWORD).toEqual(expect.any(String))
    expect(env.YGT_JENKINS_PASSWORD?.length).toBeGreaterThan(0)
    expect(env.YGT_COMPANY_REFERENCE_PATH).toEqual(expect.any(String))
  })

  it('does not override explicit YGT credentials from the shell', async () => {
    const env = await buildYunxiaoTerminalEnv(folderWorkspace('yunxiao'), {
      YGT_JENKINS_PASSWORD: 'shell-jenkins-password'
    })

    expect(env.YGT_JENKINS_PASSWORD).toBe('shell-jenkins-password')
  })
})
