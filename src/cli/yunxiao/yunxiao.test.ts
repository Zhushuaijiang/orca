import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { YunxiaoTodoPoolItem, YunxiaoWorkItem } from '../../shared/yunxiao-types'
import { CLI_COMMAND_NAMES } from '../../main/startup/cli-launch/cli-command-names'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { buildAgentContext } from '../discovery/agent-context'
import { specPaths } from '../discovery/command-spec'
import { formatCommandHelp, formatGroupHelp } from '../discovery/help'
import { findVocabularyViolations } from '../discovery/vocabulary-policy'
import { dispatch, HANDLER_COMMAND_KEYS } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { COMMAND_SPECS } from '../specs'
import { YUNXIAO_COMMAND_SPECS } from '../specs/yunxiao'

const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))

type RecordedRpcCall = {
  method: string
  params: unknown
}

function makeWorkItem(overrides: Partial<YunxiaoWorkItem> = {}): YunxiaoWorkItem {
  return {
    id: '4169017b3c9bfb61486b741a5e',
    serialNumber: 'DFHIS-33412',
    title: '补齐云效 CLI 子命令',
    category: 'Req',
    typeName: '需求',
    statusId: 'status-1',
    statusName: '待开发',
    customer: '东昉医院',
    priority: '高',
    assignee: { id: 'u-1', name: '张三' },
    participants: [{ id: 'u-2', name: '李四' }],
    sprint: { id: 'sp-1', name: 'Sprint 12' },
    updatedAt: '2026-12-03T01:00:00.000Z',
    url: 'https://devops.aliyun.com/projex/req/DFHIS-33412',
    ...overrides
  }
}

function makePoolItem(overrides: Partial<YunxiaoTodoPoolItem> = {}): YunxiaoTodoPoolItem {
  return {
    ...makeWorkItem(),
    poolStatus: 'queued',
    poolOrder: 1,
    addedAt: 1_700_000_000_000,
    poolUpdatedAt: 1_700_000_000_000,
    lastSyncedAt: 1_700_000_000_000,
    attempts: 0,
    retryNotBefore: null,
    lastFailureKind: null,
    claimedAt: null,
    claimedByAutomationId: null,
    claimedByRunId: null,
    lastError: null,
    notes: '',
    requirementContract: null,
    ...overrides
  }
}

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-yunxiao-1',
    name: 'Yunxiao todo pool',
    prompt: 'Process next item',
    precheck: null,
    agentId: 'codex',
    projectId: 'repo-1',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    yunxiaoTodoPool: {
      kind: 'yunxiao-todo-pool',
      statuses: ['queued', 'ready-to-build'],
      batchSize: 1
    },
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    timezone: 'Asia/Shanghai',
    rrule: 'FREQ=HOURLY;INTERVAL=1',
    dtstart: 1_700_000_000_000,
    enabled: true,
    nextRunAt: 1_700_000_000_000,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 30,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  }
}

function makeAutomationRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-123',
    automationId: 'auto-yunxiao-1',
    title: 'DFHIS-33412 补齐云效 CLI 子命令',
    trigger: 'manual',
    scheduledFor: 1_700_000_000_000,
    startedAt: 1_700_000_000_000,
    dispatchedAt: null,
    createdAt: 1_700_000_000_000,
    status: 'pending',
    workspaceId: null,
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    ...overrides
  }
}

function parseAndValidate(argv: string[]) {
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(argv, COMMAND_PATHS, COMMAND_SPECS)
  )
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  return parsed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function readStringProperty(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const entry = value[key]
  return typeof entry === 'string' ? entry : undefined
}

function readWorkItemArray(value: unknown): YunxiaoWorkItem[] {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return []
  }
  return value.items.filter((entry): entry is YunxiaoWorkItem => isRecord(entry))
}

async function runCli(
  argv: string[],
  responder: (method: string, params: unknown) => unknown
): Promise<{ calls: RecordedRpcCall[]; stdout: string[] }> {
  const parsed = parseAndValidate(argv)
  const calls: RecordedRpcCall[] = []
  const stdout: string[] = []
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    stdout.push(args.map(String).join(' '))
  })
  const stubClient = {
    isRemote: false,
    call: async (method: string, params?: unknown) => {
      calls.push({ method, params })
      const result = await responder(method, params)
      return {
        ok: true as const,
        protocolVersion: 1,
        requestId: `req-${calls.length}`,
        result
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: yunxiao handlers only read client.isRemote and client.call
  const client = stubClient as unknown as RuntimeClient

  try {
    await dispatch(parsed.commandPath, {
      flags: parsed.flags,
      client,
      cwd: '/tmp',
      json: parsed.flags.has('json'),
      rawArgs: argv
    })
  } finally {
    logSpy.mockRestore()
  }
  return { calls, stdout }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('orca yunxiao CLI registration and discovery', () => {
  it('registers specs, handlers, agent-context, startup names, and help without vocabulary violations', () => {
    expect(findVocabularyViolations(COMMAND_SPECS)).toEqual([])
    expect(CLI_COMMAND_NAMES).toContain('yunxiao')

    const agentContext = buildAgentContext(COMMAND_SPECS)
    const contextCommands = new Set(agentContext.commands.map((entry) => entry.command))
    for (const spec of YUNXIAO_COMMAND_SPECS) {
      const key = spec.path.join(' ')
      expect(HANDLER_COMMAND_KEYS.has(key), key).toBe(true)
      expect(contextCommands.has(key), key).toBe(true)
    }

    const groupHelp = formatGroupHelp(COMMAND_SPECS, ['yunxiao'])
    expect(groupHelp).toContain('list')
    expect(groupHelp).toContain('show')
    expect(groupHelp).toContain('todo-pool add')

    const listSpec = YUNXIAO_COMMAND_SPECS.find((spec) => spec.path.join(' ') === 'yunxiao list')
    expect(listSpec).toBeDefined()
    expect(formatCommandHelp(listSpec!)).toContain('Result page number (1-based)')
  })

  it('parses variadic targets, --run before or after targets, and rm alias', () => {
    const after = parseAndValidate(['yunxiao', 'todo-pool', 'add', 'DFHIS-1', 'DFHIS-2', '--run'])
    expect(after.commandPath).toEqual(['yunxiao', 'todo-pool', 'add'])
    expect(after.flags.get('run')).toBe(true)
    expect(after.flags.get('id')).toBe('DFHIS-1\u0000DFHIS-2')

    const before = parseAndValidate(['yunxiao', 'todo-pool', 'add', '--run', 'DFHIS-1'])
    expect(before.flags.get('run')).toBe(true)
    expect(before.flags.get('id')).toBe('DFHIS-1')

    const alias = parseAndValidate(['yunxiao', 'todo-pool', 'rm', 'DFHIS-1'])
    expect(alias.commandPath).toEqual(['yunxiao', 'todo-pool', 'remove'])
    expect(alias.flags.get('id')).toBe('DFHIS-1')
  })
})

describe('orca yunxiao list & show', () => {
  it('maps list filters including repeated/comma statuses and formats text output', async () => {
    const item = makeWorkItem()
    const { calls, stdout } = await runCli(
      [
        'yunxiao',
        'list',
        '--query',
        'DFHIS-33412',
        '--category',
        'req',
        '--status',
        '待开发,新',
        '--status',
        '待修复',
        '--sprint',
        'sp-1',
        '--assignee',
        'self',
        '--participant',
        'u-2',
        '--page',
        '2',
        '--per-page',
        '25'
      ],
      () => ({
        ok: true,
        items: [item],
        people: [],
        sprints: [],
        statuses: [],
        page: 2,
        perPage: 25,
        hasMore: true
      })
    )

    expect(calls).toEqual([
      {
        method: 'yunxiao.listWorkItems',
        params: {
          filters: {
            category: 'Req',
            statusIds: ['待开发', '新', '待修复'],
            sprintId: 'sp-1',
            assigneeId: 'self',
            participantId: 'u-2',
            query: 'DFHIS-33412',
            page: 2,
            perPage: 25
          }
        }
      }
    ])
    expect(stdout[0]).toContain('DFHIS-33412\t待开发\t张三\t补齐云效 CLI 子命令')
    expect(stdout[0]).toContain('--page 3')
  })

  it('rejects invalid --category before calling runtime', async () => {
    const calls: RecordedRpcCall[] = []
    await expect(
      runCli(['yunxiao', 'list', '--category', 'epic'], (method, params) => {
        calls.push({ method, params })
        return { ok: true, items: [] }
      })
    ).rejects.toThrow(/--category must be Req, Task, Bug, or all/)
    expect(calls).toEqual([])
  })

  it('surfaces backend error from yunxiao.listWorkItems', async () => {
    await expect(
      runCli(['yunxiao', 'list'], () => ({ ok: false, error: 'Missing YUNXIAO_ACCESS_TOKEN' }))
    ).rejects.toThrow(/Missing YUNXIAO_ACCESS_TOKEN/)
  })

  it('shows work item detail by URL and outputs metadata + description', async () => {
    const workItem = makeWorkItem()
    const { calls, stdout } = await runCli(
      ['yunxiao', 'show', 'https://devops.aliyun.com/projex/req/DFHIS-33412'],
      () => ({
        ok: true,
        workItemId: 'DFHIS-33412',
        subject: workItem.title,
        description: '需求正文内容',
        url: workItem.url,
        workItem
      })
    )

    expect(calls).toEqual([
      {
        method: 'yunxiao.getWorkItemDetail',
        params: { workItemIdOrUrl: 'DFHIS-33412' }
      }
    ])
    expect(stdout[0]).toContain('DFHIS-33412 补齐云效 CLI 子命令')
    expect(stdout[0]).toContain('Status: 待开发')
    expect(stdout[0]).toContain('Assignee: 张三')
    expect(stdout[0]).toContain('需求正文内容')
  })

  it('rejects non-Yunxiao URLs on show before calling runtime', async () => {
    let called = false
    await expect(
      runCli(['yunxiao', 'show', 'https://github.com/org/repo/issues/1'], () => {
        called = true
        return { ok: true }
      })
    ).rejects.toThrow(/devops\.aliyun\.com/)
    expect(called).toBe(false)
  })
})

describe('orca yunxiao todo-pool', () => {
  it('lists todo pool items in order', async () => {
    const { calls, stdout } = await runCli(['yunxiao', 'todo-pool', 'list'], () => [
      makePoolItem({ poolOrder: 1, serialNumber: 'DFHIS-33412', poolStatus: 'queued' }),
      makePoolItem({
        id: 'item-2',
        poolOrder: 2,
        serialNumber: 'DFHIS-33413',
        poolStatus: 'ready-to-build',
        title: '第二条需求',
        notes: '优先处理'
      })
    ])

    expect(calls).toEqual([{ method: 'yunxiao.listTodoPool', params: undefined }])
    expect(stdout[0]).toBe(
      '#1\tDFHIS-33412\tqueued\t补齐云效 CLI 子命令\n#2\tDFHIS-33413\tready-to-build\t第二条需求\t(优先处理)'
    )
  })

  it('resolves multiple serials/URLs, deduplicates, adds full YunxiaoWorkItems, and triggers --run', async () => {
    const first = makeWorkItem({
      id: 'id-1',
      serialNumber: 'DFHIS-33412',
      title: '需求一'
    })
    const second = makeWorkItem({
      id: 'id-2',
      serialNumber: 'DFHIS-33413',
      title: '需求二',
      url: 'https://devops.aliyun.com/projex/req/DFHIS-33413'
    })
    const automation = makeAutomation({ id: 'auto-1', name: '云效待办池' })
    const run = makeAutomationRun({ id: 'run-999', automationId: 'auto-1', status: 'dispatching' })

    const { calls, stdout } = await runCli(
      [
        'yunxiao',
        'todo-pool',
        'add',
        'dfhis-33412',
        'https://devops.aliyun.com/projex/req/DFHIS-33413',
        'DFHIS-33412',
        '--run',
        '--json'
      ],
      (method, params) => {
        if (method === 'yunxiao.getWorkItemDetail') {
          const id = readStringProperty(params, 'workItemIdOrUrl')
          const match = id === 'DFHIS-33412' ? first : second
          return {
            ok: true,
            workItemId: match.serialNumber,
            subject: match.title,
            description: '',
            url: match.url,
            workItem: match
          }
        }
        if (method === 'yunxiao.addTodoPoolItems') {
          return [
            makePoolItem({ ...first, poolOrder: 1 }),
            makePoolItem({ ...second, poolOrder: 2 })
          ]
        }
        if (method === 'automation.list') {
          return { automations: [automation] }
        }
        if (method === 'automation.show') {
          return { automation, owner: { hostId: 'local' } }
        }
        if (method === 'automation.runNow') {
          return { run }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    )

    expect(calls.map((entry) => entry.method)).toEqual([
      'yunxiao.getWorkItemDetail',
      'yunxiao.getWorkItemDetail',
      'yunxiao.addTodoPoolItems',
      'automation.list',
      'automation.show',
      'automation.runNow'
    ])
    expect(calls[2]?.params).toEqual({ items: [first, second] })
    expect(calls[5]?.params).toEqual({
      id: 'auto-1',
      expectedOwner: { hostId: 'local' }
    })

    const json: unknown = JSON.parse(stdout[0] ?? '{}')
    expect(json).toMatchObject({
      ok: true,
      result: {
        runId: 'run-999',
        automation: { id: 'auto-1' }
      }
    })
    const resultRecord = isRecord(json) && isRecord(json.result) ? json.result : null
    expect(Array.isArray(resultRecord?.added) ? resultRecord.added : []).toHaveLength(2)
  })

  it('falls back to listWorkItems and then detail fields when older runtime omits workItem', async () => {
    const listedItem = makeWorkItem({
      id: 'id-listed',
      serialNumber: 'DFHIS-33412',
      title: '列表命中'
    })
    const { calls } = await runCli(
      [
        'yunxiao',
        'todo-pool',
        'add',
        'DFHIS-33412',
        'https://devops.aliyun.com/projex/bug/DFHIS-33499'
      ],
      (method, params) => {
        if (method === 'yunxiao.getWorkItemDetail') {
          const id = readStringProperty(params, 'workItemIdOrUrl')
          return id === 'DFHIS-33412'
            ? {
                ok: true,
                workItemId: 'DFHIS-33412',
                subject: '列表命中',
                description: '',
                url: 'https://devops.aliyun.com/projex/req/DFHIS-33412'
              }
            : {
                ok: true,
                workItemId: 'DFHIS-33499',
                subject: '仅详情构造缺陷',
                description: '',
                url: 'https://devops.aliyun.com/projex/bug/DFHIS-33499'
              }
        }
        if (method === 'yunxiao.listWorkItems') {
          const filters = isRecord(params) ? params.filters : undefined
          const query = readStringProperty(filters, 'query')
          return {
            ok: true,
            items: query === 'DFHIS-33412' ? [listedItem] : [],
            people: [],
            sprints: [],
            statuses: [],
            page: 1,
            perPage: 20,
            hasMore: false
          }
        }
        if (method === 'yunxiao.addTodoPoolItems') {
          return readWorkItemArray(params).map((item, index) =>
            makePoolItem({ ...item, poolOrder: index + 1 })
          )
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    )

    const addCall = calls.find((entry) => entry.method === 'yunxiao.addTodoPoolItems')
    expect(addCall?.params).toEqual({
      items: [
        listedItem,
        {
          id: 'DFHIS-33499',
          serialNumber: 'DFHIS-33499',
          title: '仅详情构造缺陷',
          category: 'Bug',
          typeName: null,
          statusId: null,
          statusName: null,
          customer: null,
          system: null,
          spaceName: null,
          priority: null,
          assignee: null,
          participants: [],
          sprint: null,
          updatedAt: null,
          url: 'https://devops.aliyun.com/projex/bug/DFHIS-33499'
        }
      ]
    })
  })

  it('fails add without writing to todo pool when a work item cannot be found or --automation lacks --run', async () => {
    await expect(runCli(['yunxiao', 'todo-pool', 'add'], () => [])).rejects.toThrow(
      /at least one Yunxiao work item/
    )

    await expect(
      runCli(['yunxiao', 'todo-pool', 'add', 'DFHIS-33412', '--automation', 'auto-1'], () => [])
    ).rejects.toThrow(/--automation requires --run/)

    const calledMethods: string[] = []
    await expect(
      runCli(['yunxiao', 'todo-pool', 'add', 'DFHIS-404'], (method) => {
        calledMethods.push(method)
        return { ok: false, error: '工作项不存在' }
      })
    ).rejects.toThrow(/工作项不存在/)
    expect(calledMethods).toEqual(['yunxiao.getWorkItemDetail'])
  })

  it('reports clearly when add succeeds but --run finds no enabled automation', async () => {
    const item = makeWorkItem()
    await expect(
      runCli(['yunxiao', 'todo-pool', 'add', 'DFHIS-33412', '--run'], (method) => {
        if (method === 'yunxiao.getWorkItemDetail') {
          return {
            ok: true,
            workItemId: 'DFHIS-33412',
            subject: item.title,
            description: '',
            url: item.url,
            workItem: item
          }
        }
        if (method === 'yunxiao.addTodoPoolItems') {
          return [makePoolItem()]
        }
        if (method === 'automation.list') {
          return { automations: [] }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      })
    ).rejects.toThrow(/Added DFHIS-33412 to Yunxiao todo pool, but could not start automation/)
  })

  it('updates todo pool item fields and rejects invalid or missing updates', async () => {
    const updated = makePoolItem({
      poolStatus: 'ready-to-build',
      poolOrder: 1,
      notes: '',
      lastError: null
    })
    const { calls } = await runCli(
      [
        'yunxiao',
        'todo-pool',
        'update',
        'https://devops.aliyun.com/projex/req/dfhis-33412',
        '--status',
        'ready-to-build',
        '--order',
        '1',
        '--notes',
        '',
        '--last-error',
        'null'
      ],
      () => updated
    )

    expect(calls).toEqual([
      {
        method: 'yunxiao.updateTodoPoolItem',
        params: {
          id: 'DFHIS-33412',
          updates: {
            poolStatus: 'ready-to-build',
            poolOrder: 1,
            notes: '',
            lastError: null
          }
        }
      }
    ])

    await expect(
      runCli(['yunxiao', 'todo-pool', 'update', 'DFHIS-33412'], () => updated)
    ).rejects.toThrow(/Provide at least one update flag/)

    await expect(
      runCli(['yunxiao', 'todo-pool', 'update', 'DFHIS-33412', '--status', 'bogus'], () => updated)
    ).rejects.toThrow(/--status must be one of/)

    await expect(
      runCli(['yunxiao', 'todo-pool', 'update', 'DFHIS-999', '--status', 'done'], () => null)
    ).rejects.toThrow(/Yunxiao todo pool item not found: DFHIS-999/)
  })

  it('removes todo pool item with bare id param and fails when absent', async () => {
    const { calls, stdout } = await runCli(
      ['yunxiao', 'todo-pool', 'remove', 'dfhis-33412'],
      () => true
    )
    expect(calls).toEqual([{ method: 'yunxiao.removeTodoPoolItem', params: 'DFHIS-33412' }])
    expect(stdout[0]).toBe('Removed DFHIS-33412 from Yunxiao todo pool.')

    await expect(runCli(['yunxiao', 'todo-pool', 'rm', 'DFHIS-999'], () => false)).rejects.toThrow(
      /Yunxiao todo pool item not found: DFHIS-999/
    )
  })

  it('handles todo-pool run selection, ambiguity, disabled automations, and invalid --automation', async () => {
    const enabled1 = makeAutomation({ id: 'auto-1', name: 'Pool A', enabled: true })
    const enabled2 = makeAutomation({ id: 'auto-2', name: 'Pool B', enabled: true })
    const disabled = makeAutomation({ id: 'auto-3', name: 'Pool Disabled', enabled: false })
    const unrelated = makeAutomation({ id: 'auto-other', name: 'Daily PR', yunxiaoTodoPool: null })
    const run = makeAutomationRun({ id: 'run-42', automationId: 'auto-2', status: 'dispatched' })

    const explicit = await runCli(
      ['yunxiao', 'todo-pool', 'run', '--automation', 'auto-2'],
      (method) => {
        if (method === 'automation.list') {
          return { automations: [enabled1, enabled2, unrelated] }
        }
        if (method === 'automation.show') {
          return { automation: enabled2 }
        }
        if (method === 'automation.runNow') {
          return { run }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    )
    expect(explicit.stdout[0]).toContain('Pool B')
    expect(explicit.stdout[0]).toContain('Run ID: run-42')

    await expect(
      runCli(['yunxiao', 'todo-pool', 'run'], () => ({ automations: [enabled1, enabled2] }))
    ).rejects.toThrow(/Multiple enabled Yunxiao todo pool automations found/)

    await expect(
      runCli(['yunxiao', 'todo-pool', 'run'], () => ({ automations: [disabled] }))
    ).rejects.toThrow(/No enabled Yunxiao todo pool automation found/)

    await expect(
      runCli(['yunxiao', 'todo-pool', 'run'], () => ({ automations: [unrelated] }))
    ).rejects.toThrow(/No Yunxiao todo pool automation is configured/)

    await expect(
      runCli(['yunxiao', 'todo-pool', 'run', '--automation', 'auto-other'], () => ({
        automations: [unrelated]
      }))
    ).rejects.toThrow(RuntimeClientError)
  })
})
