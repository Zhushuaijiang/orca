export function extractWorkItemId(text: string): string | null {
  return text.match(/\bDFHIS-\d+\b/i)?.[0]?.toUpperCase() ?? null
}

export function extractYunxiaoUrl(text: string): string | null {
  return text.match(/https?:\/\/[^\s)\uff09\]]*devops\.aliyun\.com[^\s)\uff09\]]*/i)?.[0] ?? null
}

function isIndexableRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object'
}

export function valueFromPath(value: unknown, path: string[]): string | null {
  let current = value
  for (const key of path) {
    if (!isIndexableRecord(current) || !(key in current)) {
      return null
    }
    current = current[key]
  }
  return typeof current === 'string' && current.trim() ? current.trim() : null
}

export function extractWorkItemIdFromValue(value: unknown): string | null {
  const directPaths = [
    ['serialNumber'],
    ['result', 'identifier'],
    ['identifier'],
    ['result', 'serialNumber'],
    ['workItemId'],
    ['workitemId'],
    ['id'],
    ['result', 'workItemId'],
    ['result', 'workitemId'],
    ['result', 'id']
  ]
  for (const path of directPaths) {
    const found = valueFromPath(value, path)
    if (found) {
      return found
    }
  }
  return extractWorkItemId(JSON.stringify(value))
}

export function extractYunxiaoUrlFromValue(value: unknown): string | null {
  return extractYunxiaoUrl(JSON.stringify(value))
}

export function tryParseJson(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch {
    return text
  }
}
