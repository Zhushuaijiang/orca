import type {
  YunxiaoListWorkItemsResult,
  YunxiaoWorkItem,
  YunxiaoWorkItemDetailResult
} from '../../shared/yunxiao-types'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  buildYunxiaoProjexUrl,
  isYunxiaoSerialNumber,
  parseYunxiaoWorkItemTarget,
  type ParsedYunxiaoWorkItemTarget
} from './yunxiao-target'

function sameIdentifier(
  left: string | null | undefined,
  right: string | null | undefined
): boolean {
  return Boolean(left && right && left.trim().toLowerCase() === right.trim().toLowerCase())
}

function findMatchingListItem(
  items: readonly YunxiaoWorkItem[],
  candidates: readonly string[]
): YunxiaoWorkItem | null {
  return (
    items.find((item) =>
      candidates.some(
        (candidate) =>
          sameIdentifier(item.serialNumber, candidate) || sameIdentifier(item.id, candidate)
      )
    ) ?? null
  )
}

export function getYunxiaoTodoPoolKey(item: Pick<YunxiaoWorkItem, 'id' | 'serialNumber'>): string {
  return item.serialNumber?.trim() || item.id
}

async function findWorkItemInListFallback(
  client: HandlerContext['client'],
  target: ParsedYunxiaoWorkItemTarget,
  detailWorkItemId: string
): Promise<YunxiaoWorkItem | null> {
  const query = target.serialNumber ?? detailWorkItemId
  const candidates = [detailWorkItemId, target.workItemId, target.serialNumber].filter(
    (value): value is string => Boolean(value)
  )
  try {
    const listed = await client.call<YunxiaoListWorkItemsResult>('yunxiao.listWorkItems', {
      filters: {
        category: target.category ?? 'all',
        query,
        page: 1,
        perPage: 20
      }
    })
    if (!listed.result.ok) {
      return null
    }
    return findMatchingListItem(listed.result.items, candidates)
  } catch {
    return null
  }
}

export async function resolveYunxiaoWorkItemForTodoPool(
  client: HandlerContext['client'],
  rawInput: string
): Promise<YunxiaoWorkItem> {
  const target = parseYunxiaoWorkItemTarget(rawInput)
  const response = await client.call<YunxiaoWorkItemDetailResult>('yunxiao.getWorkItemDetail', {
    workItemIdOrUrl: target.workItemId
  })
  const detail = response.result
  if (!detail.ok) {
    throw new RuntimeClientError(
      'yunxiao_work_item_unavailable',
      `Could not resolve Yunxiao work item "${target.raw}": ${detail.error}`
    )
  }

  if (detail.workItem) {
    return {
      ...detail.workItem,
      serialNumber: detail.workItem.serialNumber ?? target.serialNumber,
      url:
        detail.workItem.url ??
        detail.url ??
        target.url ??
        buildYunxiaoProjexUrl(
          detail.workItem.serialNumber ?? target.serialNumber,
          detail.workItem.category
        )
    }
  }

  const fromList = await findWorkItemInListFallback(client, target, detail.workItemId)
  if (fromList) {
    return {
      ...fromList,
      url: fromList.url ?? detail.url ?? target.url
    }
  }

  const title = detail.subject.trim()
  if (!title) {
    throw new RuntimeClientError(
      'yunxiao_work_item_not_found',
      `Yunxiao work item not found or returned no title: ${target.raw}`
    )
  }

  const serialNumber =
    (isYunxiaoSerialNumber(detail.workItemId) ? detail.workItemId.toUpperCase() : null) ??
    target.serialNumber
  const category = target.category ?? 'Req'
  return {
    id: detail.workItemId || target.workItemId,
    serialNumber,
    title,
    category,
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
    url: detail.url ?? target.url ?? buildYunxiaoProjexUrl(serialNumber, category)
  }
}
