import { fileURLToPath } from 'node:url'

export type AntigravityConversationSummaryRow = {
  workspace: string | null
  title: string | null
}

export function parseAntigravityWorkspaceUris(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 32_768) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return null
    }
    for (const entry of parsed) {
      const resolved = fileUriToWorkspacePath(entry)
      if (resolved) {
        return resolved
      }
    }
    return null
  } catch {
    return null
  }
}

function fileUriToWorkspacePath(uri: unknown): string | null {
  if (typeof uri !== 'string' || !uri.startsWith('file://') || uri.length > 4096) {
    return null
  }
  try {
    const parsed = new URL(uri)
    if (parsed.protocol !== 'file:') {
      return null
    }
    const windows = /^\/[A-Za-z]:(?:\/|$)/.test(parsed.pathname) || parsed.hostname.length > 0
    const resolved = fileURLToPath(parsed, { windows }).trim()
    return resolved && resolved.length <= 4096 && !resolved.includes('\0') ? resolved : null
  } catch {
    return null
  }
}
