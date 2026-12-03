import type { YunxiaoWorkItemCategory } from '../../shared/yunxiao-types'
import { RuntimeClientError } from '../runtime/connection/types'

const SERIAL_NUMBER_PATTERN = /^[A-Za-z][A-Za-z0-9_]*-\d+$/
const OPAQUE_WORK_ITEM_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/
const PROJEX_PATH_PATTERN = /^\/projex\/(?:project\/[^/]+\/)?(req|task|bug|risk)\/([^/?#]+)/i

export type ParsedYunxiaoWorkItemTarget = {
  raw: string
  workItemId: string
  serialNumber: string | null
  category: YunxiaoWorkItemCategory | null
  url: string | null
}

function categoryFromSegment(segment: string | undefined): YunxiaoWorkItemCategory | null {
  if (!segment) {
    return null
  }
  switch (segment.toLowerCase()) {
    case 'req':
      return 'Req'
    case 'task':
      return 'Task'
    case 'bug':
      return 'Bug'
    default:
      return null
  }
}

export function isYunxiaoSerialNumber(value: string): boolean {
  return SERIAL_NUMBER_PATTERN.test(value)
}

export function buildYunxiaoProjexUrl(
  serialNumber: string | null,
  category: string | null
): string | null {
  if (!serialNumber) {
    return null
  }
  const segment = category === 'Task' ? 'task' : category === 'Bug' ? 'bug' : 'req'
  return `https://devops.aliyun.com/projex/${segment}/${encodeURIComponent(serialNumber)}`
}

function parseYunxiaoUrl(trimmed: string): ParsedYunxiaoWorkItemTarget {
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new RuntimeClientError('invalid_argument', `Invalid Yunxiao work item URL: ${trimmed}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new RuntimeClientError(
      'invalid_argument',
      `Expected a Yunxiao work item ID (e.g. DFHIS-33412) or devops.aliyun.com URL, got: ${trimmed}`
    )
  }
  if (parsed.hostname.toLowerCase() !== 'devops.aliyun.com') {
    throw new RuntimeClientError(
      'invalid_argument',
      `Expected a Yunxiao URL on devops.aliyun.com, got: ${trimmed}`
    )
  }
  const pathMatch = PROJEX_PATH_PATTERN.exec(parsed.pathname)
  const queryId =
    parsed.searchParams.get('workitemId') ??
    parsed.searchParams.get('workItemId') ??
    parsed.searchParams.get('id')
  const extracted = decodeURIComponent(pathMatch?.[2] ?? queryId ?? '').trim()
  if (!extracted || /\s/.test(extracted)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Could not extract a Yunxiao work item ID from URL: ${trimmed}`
    )
  }
  const serialNumber = isYunxiaoSerialNumber(extracted) ? extracted.toUpperCase() : null
  return {
    raw: trimmed,
    workItemId: serialNumber ?? extracted,
    serialNumber,
    category: categoryFromSegment(pathMatch?.[1]),
    url: `${parsed.origin}${parsed.pathname}`
  }
}

export function parseYunxiaoWorkItemTarget(raw: string): ParsedYunxiaoWorkItemTarget {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new RuntimeClientError('invalid_argument', 'Yunxiao work item ID or URL cannot be blank.')
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    return parseYunxiaoUrl(trimmed)
  }
  if (/\s/.test(trimmed)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid Yunxiao work item ID or URL: ${trimmed}`
    )
  }
  if (isYunxiaoSerialNumber(trimmed)) {
    const serialNumber = trimmed.toUpperCase()
    return {
      raw: trimmed,
      workItemId: serialNumber,
      serialNumber,
      category: null,
      url: null
    }
  }
  if (!OPAQUE_WORK_ITEM_ID_PATTERN.test(trimmed)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Expected a Yunxiao work item ID (e.g. DFHIS-33412) or devops.aliyun.com URL, got: ${trimmed}`
    )
  }
  return {
    raw: trimmed,
    workItemId: trimmed,
    serialNumber: null,
    category: null,
    url: null
  }
}

export function normalizeYunxiaoTodoPoolId(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new RuntimeClientError('invalid_argument', 'Yunxiao todo pool item ID cannot be blank.')
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    return parseYunxiaoUrl(trimmed).workItemId
  }
  return isYunxiaoSerialNumber(trimmed) ? trimmed.toUpperCase() : trimmed
}
