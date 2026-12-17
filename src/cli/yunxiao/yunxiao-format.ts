import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type {
  YunxiaoListWorkItemsResult,
  YunxiaoTodoPoolItem,
  YunxiaoWorkItemDetailResult
} from '../../shared/yunxiao-types'

export type YunxiaoTodoPoolAutomationRef = {
  id: string
  name: string
}

export type YunxiaoTodoPoolRunResult = {
  automation: YunxiaoTodoPoolAutomationRef
  run: AutomationRun
  runId: string
}

export type YunxiaoTodoPoolAddCommandResult = {
  added: YunxiaoTodoPoolItem[]
  items: YunxiaoTodoPoolItem[]
  automation?: YunxiaoTodoPoolAutomationRef
  run?: AutomationRun
  runId?: string
}

export type YunxiaoTodoPoolRemoveCommandResult = {
  removed: boolean
  id: string
}

function truncateSingleLine(text: string, maxLength = 80): string {
  const compact = text.replace(/\s+/g, ' ').trim()
  return compact.length <= maxLength ? compact : `${compact.slice(0, maxLength - 1)}…`
}

export function formatYunxiaoWorkItemList(
  result: Extract<YunxiaoListWorkItemsResult, { ok: true }>
): string {
  if (result.items.length === 0) {
    return 'No Yunxiao work items.'
  }
  const lines = result.items.map(
    (item) =>
      `${item.serialNumber ?? item.id}\t${item.statusName ?? '-'}\t${item.assignee?.name ?? 'unassigned'}\t${item.title}`
  )
  if (result.hasMore) {
    lines.push(
      `Showing page ${result.page} (${result.items.length} items); run with --page ${result.page + 1} for more.`
    )
  }
  return lines.join('\n')
}

export function formatYunxiaoWorkItemDetail(
  detail: Extract<YunxiaoWorkItemDetailResult, { ok: true }>
): string {
  const item = detail.workItem
  const headlineId = item?.serialNumber ?? detail.workItemId
  const headlineTitle = detail.subject.trim() || item?.title || '(untitled)'
  const lines = [`${headlineId} ${headlineTitle}`]
  const url = detail.url ?? item?.url
  if (url) {
    lines.push(`URL: ${url}`)
  }
  if (item) {
    if (item.statusName) {
      lines.push(`Status: ${item.statusName}`)
    }
    if (item.typeName || item.category) {
      lines.push(`Type: ${item.typeName ?? item.category}`)
    }
    if (item.priority) {
      lines.push(`Priority: ${item.priority}`)
    }
    if (item.customer) {
      lines.push(`Customer: ${item.customer}`)
    }
    lines.push(`Assignee: ${item.assignee?.name ?? 'unassigned'}`)
    if (item.sprint?.name) {
      lines.push(`Sprint: ${item.sprint.name}`)
    }
    if (item.updatedAt) {
      lines.push(`Updated: ${item.updatedAt}`)
    }
  }
  if (detail.description.trim()) {
    lines.push('', detail.description)
  }
  return lines.join('\n')
}

export function formatYunxiaoTodoPoolItemRow(item: YunxiaoTodoPoolItem): string {
  const identity = item.serialNumber ?? item.id
  const notesSuffix = item.notes.trim() ? `\t(${truncateSingleLine(item.notes)})` : ''
  return `#${item.poolOrder}\t${identity}\t${item.poolStatus}\t${item.title}${notesSuffix}`
}

export function formatYunxiaoTodoPoolList(items: YunxiaoTodoPoolItem[]): string {
  if (items.length === 0) {
    return 'No Yunxiao todo pool items.'
  }
  return items.map(formatYunxiaoTodoPoolItemRow).join('\n')
}

export function formatYunxiaoTodoPoolItemDetail(item: YunxiaoTodoPoolItem): string {
  const lines = [formatYunxiaoTodoPoolItemRow(item)]
  if (item.url) {
    lines.push(`URL: ${item.url}`)
  }
  if (item.notes.trim()) {
    lines.push(`Notes: ${item.notes}`)
  }
  if (item.lastError) {
    lines.push(`Last error: ${item.lastError}`)
  }
  return lines.join('\n')
}

export function formatYunxiaoTodoPoolRun(result: YunxiaoTodoPoolRunResult): string {
  const lines = [
    `Started Yunxiao todo pool automation "${result.automation.name}" (${result.automation.id})`,
    `Run ID: ${result.runId}`,
    `Status: ${result.run.status}`
  ]
  if (result.run.error) {
    lines.push(`Error: ${result.run.error}`)
  }
  return lines.join('\n')
}

export function formatYunxiaoTodoPoolAdd(result: YunxiaoTodoPoolAddCommandResult): string {
  const lines = result.added.map((item) => `Added ${formatYunxiaoTodoPoolItemRow(item)}`)
  if (result.automation && result.run && result.runId) {
    lines.push(
      formatYunxiaoTodoPoolRun({
        automation: result.automation,
        run: result.run,
        runId: result.runId
      })
    )
  }
  return lines.join('\n') || 'No Yunxiao todo pool items added.'
}

export function formatYunxiaoTodoPoolRemoved(result: YunxiaoTodoPoolRemoveCommandResult): string {
  return `Removed ${result.id} from Yunxiao todo pool.`
}
