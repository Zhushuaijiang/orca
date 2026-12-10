import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { AutomationOwnerPrecondition } from '../../shared/automations/ownership/automation-owner-precondition'
import {
  YUNXIAO_TODO_POOL_STATUSES,
  type YunxiaoTodoPoolItem,
  type YunxiaoTodoPoolStatus,
  type YunxiaoTodoPoolUpdateArgs,
  type YunxiaoWorkItem
} from '../../shared/yunxiao-types'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  formatYunxiaoTodoPoolAdd,
  formatYunxiaoTodoPoolItemDetail,
  formatYunxiaoTodoPoolList,
  formatYunxiaoTodoPoolRemoved,
  formatYunxiaoTodoPoolRun,
  type YunxiaoTodoPoolAddCommandResult,
  type YunxiaoTodoPoolRemoveCommandResult,
  type YunxiaoTodoPoolRunResult
} from './yunxiao-format'
import { normalizeYunxiaoTodoPoolId, parseYunxiaoWorkItemTarget } from './yunxiao-target'
import {
  getYunxiaoTodoPoolKey,
  resolveYunxiaoWorkItemForTodoPool
} from './yunxiao-work-item-resolution'

function isYunxiaoTodoPoolAutomation(automation: Automation): boolean {
  return automation.yunxiaoTodoPool?.kind === 'yunxiao-todo-pool'
}

function parseTodoPoolStatus(
  flags: Map<string, string | boolean>
): YunxiaoTodoPoolStatus | undefined {
  const value = getOptionalStringFlag(flags, 'status')?.trim()
  if (value === undefined) {
    return undefined
  }
  const matched = YUNXIAO_TODO_POOL_STATUSES.find((status) => status === value)
  if (matched) {
    return matched
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `--status must be one of: ${YUNXIAO_TODO_POOL_STATUSES.join(', ')}.`
  )
}

function selectTodoPoolAutomation(
  automations: readonly Automation[],
  requestedId: string | undefined
): Automation {
  const todoPoolAutomations = automations.filter(isYunxiaoTodoPoolAutomation)
  if (requestedId) {
    const exactTodoPool = todoPoolAutomations.find((entry) => entry.id === requestedId)
    if (exactTodoPool) {
      return exactTodoPool
    }
    const nonTodoPool = automations.find((entry) => entry.id === requestedId)
    if (nonTodoPool) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Automation "${requestedId}" (${nonTodoPool.name}) is not a Yunxiao todo pool automation.`
      )
    }
    throw new RuntimeClientError(
      'not_found',
      `Yunxiao todo pool automation not found: ${requestedId}.`
    )
  }

  const enabled = todoPoolAutomations.filter((entry) => entry.enabled)
  if (enabled.length === 1) {
    return enabled[0]
  }
  if (enabled.length > 1) {
    const choices = enabled.map((entry) => `${entry.id}\t${entry.name}`).join('\n')
    throw new RuntimeClientError(
      'selector_ambiguous',
      `Multiple enabled Yunxiao todo pool automations found. Pass --automation <id>:\n${choices}`
    )
  }
  if (todoPoolAutomations.length > 0) {
    const disabled = todoPoolAutomations.map((entry) => `${entry.id}\t${entry.name}`).join('\n')
    throw new RuntimeClientError(
      'not_found',
      `No enabled Yunxiao todo pool automation found. Enable one or pass --automation <id>:\n${disabled}`
    )
  }
  throw new RuntimeClientError(
    'not_found',
    'No Yunxiao todo pool automation is configured. Configure one in Orca Tasks first.'
  )
}

export async function triggerYunxiaoTodoPoolAutomation(
  client: HandlerContext['client'],
  requestedAutomationId?: string
): Promise<{
  response: Awaited<ReturnType<HandlerContext['client']['call']>>
  payload: YunxiaoTodoPoolRunResult
}> {
  const listed = await client.call<{ automations: Automation[] }>('automation.list')
  const selected = selectTodoPoolAutomation(listed.result.automations ?? [], requestedAutomationId)
  const shown = await client.call<{
    automation: Automation
    owner?: AutomationOwnerPrecondition
  }>('automation.show', { id: selected.id })
  const runResponse = await client.call<{ run: AutomationRun }>('automation.runNow', {
    id: selected.id,
    ...(shown.result.owner ? { expectedOwner: shown.result.owner } : {})
  })
  const run = runResponse.result.run
  return {
    response: runResponse,
    payload: {
      automation: { id: selected.id, name: selected.name },
      run,
      runId: run.id
    }
  }
}

export const YUNXIAO_TODO_POOL_HANDLERS: Record<string, CommandHandler> = {
  'yunxiao todo-pool list': async (context) => {
    const response = await context.client.call<YunxiaoTodoPoolItem[]>('yunxiao.listTodoPool')
    printResult(response, context.json, formatYunxiaoTodoPoolList)
  },
  'yunxiao todo-pool add': async (context) => {
    const inputs = getRepeatedStringFlag(context.flags, 'id')
    if (inputs.length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass at least one Yunxiao work item ID or URL.'
      )
    }
    const shouldRun = context.flags.get('run') === true
    const automationId = getOptionalStringFlag(context.flags, 'automation')
    if (automationId && !shouldRun) {
      throw new RuntimeClientError('invalid_argument', '--automation requires --run.')
    }

    // Validate all targets up front before issuing any RPC calls.
    const seenInputs = new Set<string>()
    const uniqueInputs: string[] = []
    for (const rawInput of inputs) {
      const parsed = parseYunxiaoWorkItemTarget(rawInput)
      const dedupeKey = parsed.workItemId.toLowerCase()
      if (!seenInputs.has(dedupeKey)) {
        seenInputs.add(dedupeKey)
        uniqueInputs.push(rawInput)
      }
    }

    const resolvedByKey = new Map<string, YunxiaoWorkItem>()
    for (const rawInput of uniqueInputs) {
      const workItem = await resolveYunxiaoWorkItemForTodoPool(context.client, rawInput)
      resolvedByKey.set(getYunxiaoTodoPoolKey(workItem).toLowerCase(), workItem)
    }
    const resolvedItems = [...resolvedByKey.values()]

    const addResponse = await context.client.call<YunxiaoTodoPoolItem[]>(
      'yunxiao.addTodoPoolItems',
      { items: resolvedItems }
    )
    const addedKeys = new Set(
      resolvedItems.map((item) => getYunxiaoTodoPoolKey(item).toLowerCase())
    )
    const addedPoolItems = addResponse.result.filter(
      (entry) =>
        addedKeys.has(getYunxiaoTodoPoolKey(entry).toLowerCase()) ||
        addedKeys.has(entry.id.toLowerCase())
    )

    let result: YunxiaoTodoPoolAddCommandResult = {
      added: addedPoolItems,
      items: addResponse.result
    }
    if (shouldRun) {
      try {
        const triggered = await triggerYunxiaoTodoPoolAutomation(context.client, automationId)
        result = {
          ...result,
          automation: triggered.payload.automation,
          run: triggered.payload.run,
          runId: triggered.payload.runId
        }
      } catch (error) {
        const addedLabels = addedPoolItems.map((item) => item.serialNumber ?? item.id).join(', ')
        const reason = error instanceof Error ? error.message : String(error)
        const code = error instanceof RuntimeClientError ? error.code : 'runtime_error'
        throw new RuntimeClientError(
          code,
          `Added ${addedLabels || 'work items'} to Yunxiao todo pool, but could not start automation: ${reason}`
        )
      }
    }
    printResult({ ...addResponse, result }, context.json, formatYunxiaoTodoPoolAdd)
  },
  'yunxiao todo-pool update': async (context) => {
    const id = normalizeYunxiaoTodoPoolId(getRequiredStringFlag(context.flags, 'id'))
    const poolStatus = parseTodoPoolStatus(context.flags)
    const poolOrder = getOptionalPositiveIntegerFlag(context.flags, 'order')
    const notes = getOptionalStringFlagAllowingEmpty(context.flags, 'notes')
    const rawLastError = getOptionalStringFlagAllowingEmpty(context.flags, 'last-error')
    const updates: YunxiaoTodoPoolUpdateArgs['updates'] = {
      ...(poolStatus !== undefined ? { poolStatus } : {}),
      ...(poolOrder !== undefined ? { poolOrder } : {}),
      ...(notes !== undefined ? { notes } : {}),
      ...(rawLastError !== undefined
        ? { lastError: rawLastError === '' || rawLastError === 'null' ? null : rawLastError }
        : {})
    }
    if (Object.keys(updates).length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Provide at least one update flag: --status, --order, --notes, or --last-error.'
      )
    }
    const response = await context.client.call<YunxiaoTodoPoolItem | null>(
      'yunxiao.updateTodoPoolItem',
      { id, updates }
    )
    if (!response.result) {
      throw new RuntimeClientError('not_found', `Yunxiao todo pool item not found: ${id}`)
    }
    printResult(
      { ...response, result: response.result },
      context.json,
      formatYunxiaoTodoPoolItemDetail
    )
  },
  'yunxiao todo-pool remove': async (context) => {
    const id = normalizeYunxiaoTodoPoolId(getRequiredStringFlag(context.flags, 'id'))
    const response = await context.client.call<boolean>('yunxiao.removeTodoPoolItem', id)
    if (!response.result) {
      throw new RuntimeClientError('not_found', `Yunxiao todo pool item not found: ${id}`)
    }
    const payload: YunxiaoTodoPoolRemoveCommandResult = { removed: true, id }
    printResult({ ...response, result: payload }, context.json, formatYunxiaoTodoPoolRemoved)
  },
  'yunxiao todo-pool run': async (context) => {
    const automationId = getOptionalStringFlag(context.flags, 'automation')
    const { response, payload } = await triggerYunxiaoTodoPoolAutomation(
      context.client,
      automationId
    )
    printResult({ ...response, result: payload }, context.json, formatYunxiaoTodoPoolRun)
  }
}
