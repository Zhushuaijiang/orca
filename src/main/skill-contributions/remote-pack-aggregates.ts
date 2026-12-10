import { aggregateSkillFilesSha256 } from './upload-state'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'

const FETCH_TIMEOUT_MS = 30_000

/** Per-skill content digests of the official pack the team server distributes. */
export async function fetchRemoteOfficialAggregates(
  skillPackUrl: string
): Promise<Map<string, Set<string>>> {
  const aggregates = new Map<string, Set<string>>()
  try {
    const response = await fetch(skillPackUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!response.ok) {
      // Why: an unread body can crash undici (orca#8695).
      await cancelUnreadResponseBody(response)
      return aggregates
    }
    const manifest: unknown = await response.json()
    const manifestFiles =
      manifest &&
      typeof manifest === 'object' &&
      'files' in manifest &&
      Array.isArray(manifest.files)
        ? manifest.files
        : []
    const bySkill = new Map<string, { path: string; sha256: string }[]>()
    for (const file of manifestFiles) {
      if (!file || typeof file !== 'object') {
        continue
      }
      const record: Record<string, unknown> = Object.fromEntries(Object.entries(file))
      const fullPath = typeof record.path === 'string' ? record.path : ''
      const sha256 = typeof record.sha256 === 'string' ? record.sha256 : ''
      const separator = fullPath.indexOf('/')
      if (separator <= 0 || !/^[0-9a-f]{64}$/.test(sha256)) {
        continue
      }
      const skillName = fullPath.slice(0, separator)
      const relativePath = fullPath.slice(separator + 1)
      const entries = bySkill.get(skillName) ?? []
      entries.push({ path: relativePath, sha256 })
      bySkill.set(skillName, entries)
    }
    for (const [skillName, files] of bySkill) {
      const existing = aggregates.get(skillName) ?? new Set<string>()
      existing.add(aggregateSkillFilesSha256(files))
      aggregates.set(skillName, existing)
    }
  } catch {
    // Why: without the remote reference we simply fall back to bundle-only checks.
  }
  return aggregates
}
