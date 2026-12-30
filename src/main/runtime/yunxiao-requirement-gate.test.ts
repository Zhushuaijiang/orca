import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi
} from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as WorktreeScanCacheModule from '../git/worktrees/catalog/worktree-scan-cache'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../shared/app-lifecycle/app-environment'
import { loadHeadlessEmulator } from '../daemon/emulation/headless-emulator-loader'
import { setYunxiaoRequirementPromptGateEnabled } from '../../shared/yunxiao-requirement-prompt-gate'
import { setDfHisWorkflowPackRefreshInstallerForTests } from '../dfhis-environment/workflow-pack-refresh'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { HostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import { setRuntimeDesktopSurface } from './construction/runtime-desktop-surface'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from './construction/test-context/runtime-store-partial-fixture'
import { quietRuntimeNotifier } from './client/events/runtime-notifier.test-fixture'
import { committingSpawn } from './terminal/layout/bind-first-pane.test-fixture'
import { OrcaRuntimeService } from './orca-runtime'

const TEST_REPO_ID = 'repo-1'
const TEST_REPO_PATH = '/tmp/repo'
const TEST_WORKTREE_PATH = '/tmp/worktree-a'
const TEST_WORKTREE_ID = `${TEST_REPO_ID}::${TEST_WORKTREE_PATH}`
const TEST_FOLDER_PROJECT_GROUP_ID = 'folder-project-group-1'
const TEST_FOLDER_WORKSPACE_ID = 'folder-workspace-1'
const TEST_FOLDER_WORKSPACE_KEY = `folder:${TEST_FOLDER_WORKSPACE_ID}`
const TEST_FOLDER_WORKSPACE_PATH = '/tmp/platform'

const MOCK_GIT_WORKTREES = [
  {
    path: TEST_WORKTREE_PATH,
    head: 'abc',
    branch: 'feature/foo',
    isBare: false,
    isMainWorktree: false
  }
]

vi.mock('../git/worktrees/catalog/worktree-scan-cache', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeScanCacheModule>()),
  listWorktrees: vi.fn(async () => MOCK_GIT_WORKTREES),
  listWorktreesSharedStrict: vi.fn(async () => MOCK_GIT_WORKTREES),
  listWorktreesSharedStrictAllowingTrueEmpty: vi.fn(async () => MOCK_GIT_WORKTREES)
}))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp'), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) }
}))

function makeFolderProjectGroup(overrides: Partial<ProjectGroup> = {}): ProjectGroup {
  return {
    id: TEST_FOLDER_PROJECT_GROUP_ID,
    name: 'Platform',
    parentPath: TEST_FOLDER_WORKSPACE_PATH,
    parentGroupId: null,
    createdFrom: 'folder-scan',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeFolderWorkspace(overrides: Partial<FolderWorkspace> = {}): FolderWorkspace {
  return storeFolderWorkspace({
    id: TEST_FOLDER_WORKSPACE_ID,
    projectGroupId: TEST_FOLDER_PROJECT_GROUP_ID,
    folderPath: TEST_FOLDER_WORKSPACE_PATH,
    name: 'Refund fix',
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  })
}

const baseWorktreeMeta = {
  displayName: 'foo',
  comment: '',
  linkedIssue: 123,
  linkedPR: null,
  linkedLinearIssue: null,
  linkedGitLabMR: null,
  linkedGitLabIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

const baseStoreFields = {
  getRepos: () => [
    {
      id: TEST_REPO_ID,
      path: TEST_REPO_PATH,
      displayName: 'repo',
      badgeColor: 'blue',
      addedAt: 1
    }
  ],
  getRepo: (id: string) => (id === TEST_REPO_ID ? baseStoreFields.getRepos()[0] : undefined),
  getProjects: () => [],
  getProjectHostSetups: () => [],
  getAllWorktreeMeta: () => ({ [TEST_WORKTREE_ID]: baseWorktreeMeta }),
  getWorktreeMeta: (worktreeId: string) =>
    worktreeId === TEST_WORKTREE_ID ? baseWorktreeMeta : undefined,
  setWorktreeMeta: (_target: HostWorktreeTarget, meta: Partial<typeof baseWorktreeMeta>) => ({
    ...baseWorktreeMeta,
    ...meta
  }),
  removeWorktreeMeta: () => {},
  getSettings: () => ({
    workspaceDir: '/tmp/workspaces',
    nestWorkspaces: false,
    refreshLocalBaseRefOnWorktreeCreate: false,
    branchPrefix: 'none' as const,
    branchPrefixCustom: ''
  })
}

let store = partialRuntimeStore(baseStoreFields)

function createFolderWorkspaceRuntimeStore(
  folderWorkspace: FolderWorkspace = makeFolderWorkspace(),
  projectGroup: ProjectGroup = makeFolderProjectGroup()
) {
  return partialRuntimeStore({
    ...baseStoreFields,
    getProjectGroups: () => [projectGroup],
    getFolderWorkspaces: () => [folderWorkspace],
    getFolderWorkspace: (id) => (id === folderWorkspace.id ? folderWorkspace : undefined)
  })
}

function acknowledgeAgentPromptSubmit(
  runtime: OrcaRuntimeService,
  ptyId: string,
  data: string
): void {
  if (data === '\r') {
    runtime.parts.ingestion.onPtyData(ptyId, '\x1b]0;Codex working\x07', Date.now())
  }
}

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')
let originalAppEnv: AppEnvironment | null = null

describe('Yunxiao requirement gate', () => {
  beforeAll(async () => {
    await loadHeadlessEmulator()
    originalAppEnv = hasAppEnvironment() ? getAppEnvironment() : null
    if (!originalAppEnv) {
      setAppEnvironment({
        getPath: (name) => (name === 'userData' ? '/tmp/orca-yunxiao-gate-test' : '/tmp'),
        getAppPath: () => process.cwd(),
        getVersion: () => '0.0.0-test',
        isPackaged: () => false,
        getCliLauncherPath: () => null,
        onWillQuit: () => {},
        exit: () => {},
        getAppMetrics: () => []
      })
    }
  })

  afterAll(() => {
    if (originalAppEnv) {
      setAppEnvironment(originalAppEnv)
    } else {
      Reflect.deleteProperty(globalThis, APP_ENV_SLOT)
    }
  })

  beforeEach(() => {
    store = partialRuntimeStore(baseStoreFields)
    setDfHisWorkflowPackRefreshInstallerForTests(async () => undefined)
  })
  afterEach(() => {
    setDfHisWorkflowPackRefreshInstallerForTests(null)
    setRuntimeDesktopSurface(null)
  })

  it('gates raw Yunxiao terminal sends when the target is an agent', async () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    onTestFinished(() => setYunxiaoRequirementPromptGateEnabled(false))
    const writes: string[] = []
    const runtime = new OrcaRuntimeService(store)
    runtime.parts.ptyHost.setPtyController({
      write: (_ptyId, data) => {
        writes.push(data)
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => null
    })

    runtime.parts.graph.attachWindow(1)
    runtime.parts.graph.syncWindowGraph(1, {
      tabs: [
        {
          tabId: 'tab-1',
          worktreeId: TEST_WORKTREE_ID,
          title: 'Codex',
          activeLeafId: '11111111-1111-4111-8111-111111111111',
          layout: null
        }
      ],
      leaves: [
        {
          tabId: 'tab-1',
          worktreeId: TEST_WORKTREE_ID,
          leafId: '11111111-1111-4111-8111-111111111111',
          paneRuntimeId: 1,
          ptyId: 'pty-1'
        }
      ]
    })

    const [terminal] = (await runtime.parts.queries.listTerminals()).terminals
    await runtime.parts.input.sendTerminal(
      terminal.handle,
      {
        text: 'https://devops.aliyun.com/projex/req/DFHIS-31732 修一下',
        enter: true
      },
      { inputKind: 'driving' }
    )

    expect(writes[0]).toContain('Orca Yunxiao requirement workflow gate')
    expect(writes[0]).toContain('原始用户请求：')
    expect(writes[0]).toContain('DFHIS-31732')
    expect(writes[1]).toBe('\r')
  })

  it('does not gate raw Yunxiao terminal sends for shell terminals', async () => {
    const writes: string[] = []
    const runtime = new OrcaRuntimeService(store)
    runtime.parts.ptyHost.setPtyController({
      write: (_ptyId, data) => {
        writes.push(data)
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => null
    })

    runtime.parts.graph.attachWindow(1)
    runtime.parts.graph.syncWindowGraph(1, {
      tabs: [
        {
          tabId: 'tab-1',
          worktreeId: TEST_WORKTREE_ID,
          title: 'zsh',
          activeLeafId: '11111111-1111-4111-8111-111111111111',
          layout: null
        }
      ],
      leaves: [
        {
          tabId: 'tab-1',
          worktreeId: TEST_WORKTREE_ID,
          leafId: '11111111-1111-4111-8111-111111111111',
          paneRuntimeId: 1,
          ptyId: 'pty-1'
        }
      ]
    })

    const [terminal] = (await runtime.parts.queries.listTerminals()).terminals
    const text = 'echo https://devops.aliyun.com/projex/req/DFHIS-31732'
    await runtime.parts.input.sendTerminal(terminal.handle, { text }, { inputKind: 'driving' })

    expect(writes).toEqual([text])
  })

  it('rejects bare Yunxiao requirement agent commands that bypass the prompt gate', async () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    onTestFinished(() => setYunxiaoRequirementPromptGateEnabled(false))
    const spawn = vi.fn().mockResolvedValue({ id: 'pty-bg' })
    const runtime = new OrcaRuntimeService(store)
    runtime.parts.ptyHost.setPtyController({
      spawn: committingSpawn(runtime, spawn),
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })

    await expect(
      runtime.parts.launches.createTerminal(`path:${TEST_WORKTREE_PATH}`, {
        command: 'codex "https://devops.aliyun.com/projex/req/DFHIS-31732 修一下"'
      })
    ).rejects.toThrow('yunxiao_requirement_agent_command_requires_prompt_gate')
    expect(spawn).not.toHaveBeenCalled()
  })

  it('refreshes the DFHIS workflow pack before runtime terminal agent commands', async () => {
    const order: string[] = []
    const ensureDfHisWorkflowPackInstalled = vi.fn(async () => {
      order.push('ensure-pack')
    })
    setDfHisWorkflowPackRefreshInstallerForTests(ensureDfHisWorkflowPackInstalled)
    onTestFinished(() => setDfHisWorkflowPackRefreshInstallerForTests(null))
    const spawn = vi.fn().mockImplementation(async () => {
      order.push('spawn')
      return { id: 'pty-bg' }
    })
    const runtime = new OrcaRuntimeService(store)
    runtime.parts.ptyHost.setPtyController({
      spawn: committingSpawn(runtime, spawn),
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })

    await runtime.parts.launches.createTerminal(`path:${TEST_WORKTREE_PATH}`, {
      command: "codex 'Orca Yunxiao requirement workflow gate\n\n原始用户请求：\nDFHIS-31732'",
      launchAgent: 'codex'
    })

    expect(ensureDfHisWorkflowPackInstalled).toHaveBeenCalledOnce()
    expect(order).toEqual(['ensure-pack', 'spawn'])
  })

  it('starts existing Yunxiao folder workspaces from the requirement directory when present', async () => {
    const archiveWorkspacePath = await mkdtemp(join(tmpdir(), 'orca-runtime-yunxiao-archive-'))
    const requirementDirectory = join(archiveWorkspacePath, 'DFHIS-31721')
    await mkdir(requirementDirectory)
    const spawn = vi.fn(
      async (_opts: {
        cwd?: string
        env?: Record<string, string>
        worktreeId?: string
        tabId?: string
        leafId?: string
        connectionId?: string | null
      }) => ({
        id: 'pty-yunxiao-folder'
      })
    )
    const folderWorkspace = makeFolderWorkspace({
      folderPath: archiveWorkspacePath,
      name: 'DFHIS-31721',
      linkedTask: {
        provider: 'yunxiao',
        type: 'issue',
        number: 0,
        title: 'DFHIS-31721',
        url: 'https://devops.aliyun.com/projex/req/DFHIS-31721',
        yunxiaoIdentifier: 'DFHIS-31721'
      }
    })
    const projectGroup = makeFolderProjectGroup({ parentPath: archiveWorkspacePath })
    const runtime = new OrcaRuntimeService(
      createFolderWorkspaceRuntimeStore(folderWorkspace, projectGroup)
    )
    runtime.parts.ptyHost.setPtyController({
      spawn: committingSpawn(runtime, spawn),
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })

    try {
      await expect(
        runtime.parts.launches.createTerminal(TEST_FOLDER_WORKSPACE_KEY)
      ).resolves.toMatchObject({
        worktreeId: TEST_FOLDER_WORKSPACE_KEY
      })

      const spawnCall = spawn.mock.calls[0]?.[0]
      expect(spawnCall?.cwd).toBe(requirementDirectory)
      expect(spawnCall?.env?.ORCA_WORKSPACE_ROOT).toBe(requirementDirectory)
      expect(spawnCall?.env?.YUNXIAO_REQUIREMENT_DIR).toBe(requirementDirectory)
    } finally {
      await rm(archiveWorkspacePath, { recursive: true, force: true })
    }
  })

  it('creates Yunxiao folder workspaces inside the requirement archive directory', async () => {
    const userDataDirectory = await mkdtemp(join(tmpdir(), 'orca-runtime-yunxiao-config-'))
    const previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    const archiveWorkspacePath = join(userDataDirectory, 'yunxiao')
    await mkdir(archiveWorkspacePath, { recursive: true })
    await writeFile(
      join(userDataDirectory, 'dfhis-environment.json'),
      JSON.stringify({ archiveWorkspacePath })
    )
    process.env.ORCA_USER_DATA_PATH = userDataDirectory
    try {
      const projectGroup = makeFolderProjectGroup({ parentPath: archiveWorkspacePath })
      const createFolderWorkspace = vi.fn(
        (input: Parameters<OrcaRuntimeService['createFolderWorkspace']>[0]) =>
          makeFolderWorkspace({
            ...input,
            folderPath: input.folderPath ?? archiveWorkspacePath,
            connectionId: input.connectionId ?? null
          })
      )
      const runtime = new OrcaRuntimeService(
        partialRuntimeStore({
          ...store,
          getProjectGroups: () => [projectGroup],
          getRepos: () => [],
          createFolderWorkspace
        })
      )

      const created = await runtime.createFolderWorkspace({
        projectGroupId: projectGroup.id,
        name: 'DFHIS-31721',
        linkedTask: {
          provider: 'yunxiao',
          type: 'issue',
          number: 0,
          title: 'DFHIS-31721',
          url: 'https://devops.aliyun.com/projex/req/DFHIS-31721',
          yunxiaoIdentifier: 'DFHIS-31721'
        }
      })

      const expectedPath = join(archiveWorkspacePath, 'DFHIS-31721')
      expect(created.folderWorkspace.folderPath).toBe(expectedPath)
      expect(createFolderWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ folderPath: expectedPath, connectionId: null })
      )
    } finally {
      if (previousUserDataPath === undefined) {
        delete process.env.ORCA_USER_DATA_PATH
      } else {
        process.env.ORCA_USER_DATA_PATH = previousUserDataPath
      }
      await rm(userDataDirectory, { recursive: true, force: true })
    }
  })

  it('refreshes the DFHIS workflow pack before pty-backed Yunxiao split commands', async () => {
    const order: string[] = []
    const ensureDfHisWorkflowPackInstalled = vi.fn(async () => {
      order.push('ensure-pack')
    })
    let spawnCount = 0
    const spawn = vi.fn().mockImplementation(async () => {
      spawnCount += 1
      order.push('spawn')
      return { id: spawnCount === 1 ? 'pty-source' : 'pty-split' }
    })
    const runtime = new OrcaRuntimeService(store)
    runtime.parts.ptyHost.setPtyController({
      spawn: committingSpawn(runtime, spawn),
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    runtime.parts.window.setNotifier(
      quietRuntimeNotifier({
        revealTerminalSession: vi.fn().mockResolvedValue({ tabId: 'tab-bg' })
      })
    )
    runtime.parts.graph.attachWindow(1)
    runtime.parts.graph.syncWindowGraph(1, { tabs: [], leaves: [] })
    const { handle } = await runtime.parts.launches.createTerminal(`path:${TEST_WORKTREE_PATH}`)
    order.length = 0
    setDfHisWorkflowPackRefreshInstallerForTests(ensureDfHisWorkflowPackInstalled)
    onTestFinished(() => setDfHisWorkflowPackRefreshInstallerForTests(null))

    await runtime.parts.launches.splitTerminal(handle, {
      command: "codex 'Orca Yunxiao requirement workflow gate\n\n原始用户请求：\nDFHIS-31732'"
    })

    expect(ensureDfHisWorkflowPackInstalled).toHaveBeenCalledOnce()
    expect(order).toEqual(['ensure-pack', 'spawn'])
  })

  it('rejects bare Yunxiao agent commands before pty-backed terminal splits spawn', async () => {
    setYunxiaoRequirementPromptGateEnabled(true)
    onTestFinished(() => setYunxiaoRequirementPromptGateEnabled(false))
    const ensureDfHisWorkflowPackInstalled = vi.fn(async () => undefined)
    setDfHisWorkflowPackRefreshInstallerForTests(ensureDfHisWorkflowPackInstalled)
    const spawn = vi.fn().mockResolvedValueOnce({ id: 'pty-source' })
    const runtime = new OrcaRuntimeService(store)
    runtime.parts.ptyHost.setPtyController({
      spawn: committingSpawn(runtime, spawn),
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    runtime.parts.window.setNotifier(
      quietRuntimeNotifier({
        revealTerminalSession: vi.fn().mockResolvedValue({ tabId: 'tab-bg' })
      })
    )
    runtime.parts.graph.attachWindow(1)
    runtime.parts.graph.syncWindowGraph(1, { tabs: [], leaves: [] })
    const { handle } = await runtime.parts.launches.createTerminal(`path:${TEST_WORKTREE_PATH}`)

    await expect(
      runtime.parts.launches.splitTerminal(handle, {
        command: "codex 'DFHIS-31732'"
      })
    ).rejects.toThrow('yunxiao_requirement_agent_command_requires_prompt_gate')

    expect(ensureDfHisWorkflowPackInstalled).toHaveBeenCalledOnce()
    expect(spawn).toHaveBeenCalledOnce()
  })

  it('refreshes the DFHIS workflow pack before raw Yunxiao terminal writes', async () => {
    const order: string[] = []
    const ensureDfHisWorkflowPackInstalled = vi.fn(async () => {
      order.push('ensure-pack')
    })
    setDfHisWorkflowPackRefreshInstallerForTests(ensureDfHisWorkflowPackInstalled)
    onTestFinished(() => setDfHisWorkflowPackRefreshInstallerForTests(null))
    const runtime = new OrcaRuntimeService(store)
    runtime.parts.ptyHost.setPtyController({
      spawn: committingSpawn(runtime, vi.fn().mockResolvedValue({ id: 'pty-bg' })),
      write: (_ptyId, _data) => {
        order.push('write')
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => null
    })
    const { handle } = await runtime.parts.launches.createTerminal(`path:${TEST_WORKTREE_PATH}`)

    await runtime.parts.input.sendTerminal(
      handle,
      {
        text: 'Orca Yunxiao requirement workflow gate\n\n原始用户请求：\nDFHIS-31732'
      },
      { inputKind: 'driving' }
    )

    expect(ensureDfHisWorkflowPackInstalled).toHaveBeenCalledOnce()
    expect(order).toEqual(['ensure-pack', 'write'])
  })

  it('refreshes the DFHIS workflow pack before existing-agent Yunxiao prompt paste', async () => {
    vi.useFakeTimers()
    try {
      const order: string[] = []
      const ensureDfHisWorkflowPackInstalled = vi.fn(async () => {
        order.push('ensure-pack')
      })
      setDfHisWorkflowPackRefreshInstallerForTests(ensureDfHisWorkflowPackInstalled)
      onTestFinished(() => setDfHisWorkflowPackRefreshInstallerForTests(null))
      const runtime = new OrcaRuntimeService(store)
      runtime.parts.ptyHost.setPtyController({
        spawn: committingSpawn(runtime, vi.fn().mockResolvedValue({ id: 'pty-bg' })),
        write: (_ptyId, data) => {
          order.push('write')
          acknowledgeAgentPromptSubmit(runtime, 'pty-bg', data)
          return true
        },
        kill: () => true,
        getForegroundProcess: async () => null
      })
      const { handle } = await runtime.parts.launches.createTerminal(`path:${TEST_WORKTREE_PATH}`)

      const sendPromise = runtime.parts.input.sendTerminalAgentPrompt(handle, 'DFHIS-31732', {
        inputKind: 'driving'
      })
      await vi.runAllTimersAsync()
      await expect(sendPromise).resolves.toMatchObject({ accepted: true })

      expect(ensureDfHisWorkflowPackInstalled).toHaveBeenCalledOnce()
      expect(order[0]).toBe('ensure-pack')
      expect(order).toContain('write')
    } finally {
      vi.useRealTimers()
    }
  })

  it('refreshes the DFHIS workflow pack before mobile Yunxiao agent prompts', async () => {
    const order: string[] = []
    const ensureDfHisWorkflowPackInstalled = vi.fn(async () => {
      order.push('ensure-pack')
    })
    const spawn = vi.fn().mockImplementation(async () => {
      order.push('spawn')
      return { id: 'pty-agent-prompt' }
    })
    setDfHisWorkflowPackRefreshInstallerForTests(ensureDfHisWorkflowPackInstalled)
    onTestFinished(() => setDfHisWorkflowPackRefreshInstallerForTests(null))
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({
        ...store,
        getSettings: () => ({
          ...store.getSettings(),
          disabledTuiAgents: [],
          agentCmdOverrides: { codex: 'codex' },
          agentDefaultArgs: {}
        })
      })
    )
    runtime.parts.ptyHost.setPtyController({
      spawn: committingSpawn(runtime, spawn),
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    runtime.parts.graph.syncWindowGraph(0, { tabs: [], leaves: [] })

    await runtime.parts.mobileTerminals.createMobileSessionTerminal(`id:${TEST_WORKTREE_ID}`, {
      agent: 'codex',
      agentPrompt: 'DFHIS-31732',
      person: 'owner'
    })

    expect(ensureDfHisWorkflowPackInstalled).toHaveBeenCalledTimes(2)
    expect(order.at(-1)).toBe('spawn')
    expect(order.slice(0, -1)).toEqual(['ensure-pack', 'ensure-pack'])
  })
})
