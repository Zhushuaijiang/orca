import type {
  YunxiaoListWorkItemsResult,
  YunxiaoWorkItemCategory,
  YunxiaoWorkItemDetailResult,
  YunxiaoWorkItemFilters
} from '../../shared/yunxiao-types'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatYunxiaoWorkItemDetail, formatYunxiaoWorkItemList } from './yunxiao-format'
import { parseYunxiaoWorkItemTarget } from './yunxiao-target'
import { YUNXIAO_TODO_POOL_HANDLERS } from './yunxiao-todo-pool'

function parseCategory(
  flags: Map<string, string | boolean>
): YunxiaoWorkItemCategory | 'all' | undefined {
  const raw = getOptionalStringFlag(flags, 'category')?.trim()
  if (raw === undefined) {
    return undefined
  }
  switch (raw.toLowerCase()) {
    case 'req':
      return 'Req'
    case 'task':
      return 'Task'
    case 'bug':
      return 'Bug'
    case 'all':
      return 'all'
    default:
      throw new RuntimeClientError('invalid_argument', '--category must be Req, Task, Bug, or all.')
  }
}

function parseStatusIds(flags: Map<string, string | boolean>): string[] | undefined {
  const values = getRepeatedStringFlag(flags, 'status')
    .flatMap((entry) => entry.split(','))
    .map((entry) => entry.trim())
    .filter(Boolean)
  return values.length > 0 ? values : undefined
}

function parsePersonSelector(
  flags: Map<string, string | boolean>,
  name: 'assignee' | 'participant'
): string | undefined {
  const raw = getOptionalStringFlag(flags, name)?.trim()
  if (raw === undefined) {
    return undefined
  }
  return raw.toLowerCase() === 'self' ? 'self' : raw
}

export const YUNXIAO_HANDLERS: Record<string, CommandHandler> = {
  ...YUNXIAO_TODO_POOL_HANDLERS,
  'yunxiao list': async (context) => {
    const category = parseCategory(context.flags)
    const statusIds = parseStatusIds(context.flags)
    const sprintId = getOptionalStringFlag(context.flags, 'sprint')?.trim()
    const assigneeId = parsePersonSelector(context.flags, 'assignee')
    const participantId = parsePersonSelector(context.flags, 'participant')
    const query = getOptionalStringFlag(context.flags, 'query')?.trim()
    const page = getOptionalPositiveIntegerFlag(context.flags, 'page')
    const perPage = getOptionalPositiveIntegerFlag(context.flags, 'per-page')
    const filters: YunxiaoWorkItemFilters = {
      ...(category !== undefined ? { category } : {}),
      ...(statusIds !== undefined ? { statusIds } : {}),
      ...(sprintId !== undefined ? { sprintId } : {}),
      ...(assigneeId !== undefined ? { assigneeId } : {}),
      ...(participantId !== undefined ? { participantId } : {}),
      ...(query !== undefined ? { query } : {}),
      ...(page !== undefined ? { page } : {}),
      ...(perPage !== undefined ? { perPage } : {})
    }
    const response = await context.client.call<YunxiaoListWorkItemsResult>(
      'yunxiao.listWorkItems',
      Object.keys(filters).length > 0 ? { filters } : {}
    )
    if (!response.result.ok) {
      throw new RuntimeClientError('yunxiao_request_failed', response.result.error)
    }
    printResult({ ...response, result: response.result }, context.json, formatYunxiaoWorkItemList)
  },
  'yunxiao show': async (context) => {
    const target = parseYunxiaoWorkItemTarget(getRequiredStringFlag(context.flags, 'id'))
    const response = await context.client.call<YunxiaoWorkItemDetailResult>(
      'yunxiao.getWorkItemDetail',
      { workItemIdOrUrl: target.workItemId }
    )
    if (!response.result.ok) {
      throw new RuntimeClientError('yunxiao_work_item_unavailable', response.result.error)
    }
    if (!response.result.subject.trim() && !response.result.workItem) {
      throw new RuntimeClientError(
        'yunxiao_work_item_not_found',
        `Yunxiao work item not found: ${target.raw}`
      )
    }
    printResult({ ...response, result: response.result }, context.json, formatYunxiaoWorkItemDetail)
  }
}
