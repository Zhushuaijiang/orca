import { redactLocalPaths } from '../../shared/connectors/slack-local-paths'

const DINGTALK_MAX_TITLE_CHARS = 40
export const DINGTALK_DEFAULT_MAX_CHARS = 4000
export const DINGTALK_DEFAULT_MAX_BYTES = 16_000

const SECRET_QUERY_PARAMS =
  /([?&](?:access_token|ticket|session|clientSecret|client_secret|signature|ossaccesskeyid|x-oss-signature|x-oss-security-token|auth_key|token|dd_token|security-token)=)([^&\s"']+)/gi
const BEARER_HEADER = /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi

/** Strips DingTalk query credentials (access_token, ticket, session) and bearer tokens from logs/errors. */
export function redactDingTalkSecrets(input: string, extraSecrets: readonly string[] = []): string {
  let out = input
    .replace(SECRET_QUERY_PARAMS, '$1[REDACTED]')
    .replace(BEARER_HEADER, '$1[REDACTED]')
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out
}

/** Extracts a concise single-line title required by DingTalk Markdown payloads. */
export function extractDingTalkTitle(markdown: string, fallback = 'Orca 回复'): string {
  for (const rawLine of markdown.split('\n')) {
    const cleaned = rawLine
      .replace(/^[\s>#*-]+/, '')
      .replace(/[*_`~[\]()]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (cleaned.length > 0) {
      return cleaned.length > DINGTALK_MAX_TITLE_CHARS
        ? `${cleaned.slice(0, DINGTALK_MAX_TITLE_CHARS - 1)}…`
        : cleaned
    }
  }
  return fallback
}

const TABLE_SEPARATOR = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/

function parseTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

/** Converts GFM Markdown tables (unsupported by DingTalk clients) into clean bulleted lists outside code fences. */
export function convertTablesForDingTalk(markdown: string): string {
  const lines = markdown.split('\n')
  const output: string[] = []
  let inFence = false
  let index = 0

  while (index < lines.length) {
    const line = lines[index]!
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      output.push(line)
      index += 1
      continue
    }
    if (
      !inFence &&
      index + 1 < lines.length &&
      line.includes('|') &&
      TABLE_SEPARATOR.test(lines[index + 1]!)
    ) {
      const headers = parseTableCells(line)
      index += 2
      const rows: string[][] = []
      while (index < lines.length && lines[index]!.includes('|') && lines[index]!.trim() !== '') {
        if (/^\s*```/.test(lines[index]!)) {
          break
        }
        rows.push(parseTableCells(lines[index]!))
        index += 1
      }
      for (const row of rows) {
        const parts = headers.map((header, col) => {
          const value = row[col] ?? ''
          return header ? `**${header}**: ${value}` : value
        })
        output.push(`- ${parts.filter(Boolean).join(' · ')}`)
      }
      continue
    }
    output.push(line)
    index += 1
  }

  return output.join('\n')
}

/** Formats Markdown for DingTalk delivery, optionally redacting local file paths for group chats. */
export function adaptMarkdownForDingTalk(
  markdown: string,
  options: { group?: boolean } = {}
): string {
  const sanitized = options.group ? redactLocalPaths(markdown) : markdown
  return convertTablesForDingTalk(sanitized).trim()
}

function fitsChunk(text: string, maxChars: number, maxBytes: number): boolean {
  return text.length <= maxChars && Buffer.byteLength(text, 'utf-8') <= maxBytes
}

function fenceInfoAtEnd(text: string): string | null {
  let openFence: string | null = null
  for (const line of text.split('\n')) {
    const match = /^\s*(`{3,})([^\s`]*)/.exec(line)
    if (!match) {
      continue
    }
    openFence = openFence === null ? `${match[1]}${match[2] ?? ''}` : null
  }
  return openFence
}

/** Splits long Markdown into DingTalk-safe chunks while keeping code fences balanced across chunks. */
export function splitDingTalkMarkdown(
  text: string,
  maxChars = DINGTALK_DEFAULT_MAX_CHARS,
  maxBytes = DINGTALK_DEFAULT_MAX_BYTES
): string[] {
  const normalized = text.trim()
  if (!normalized) {
    return []
  }
  if (fitsChunk(normalized, maxChars, maxBytes)) {
    return [normalized]
  }

  const lines = normalized.split('\n')
  const chunks: string[] = []
  let current = ''
  let reopenedFence: string | null = null

  const reserveClose = '\n```'

  const pushCurrent = (): void => {
    if (!current.trim()) {
      current = ''
      return
    }
    const open = fenceInfoAtEnd(current)
    if (open !== null) {
      chunks.push(`${current}${reserveClose}`)
      reopenedFence = open
    } else {
      chunks.push(current)
      reopenedFence = null
    }
    current = reopenedFence ? `${reopenedFence}\n` : ''
  }

  for (const line of lines) {
    const candidate = current ? `${current}\n${line}` : line
    if (fitsChunk(`${candidate}${reserveClose}`, maxChars, maxBytes)) {
      current = candidate
      continue
    }
    if (current.trim() && current !== `${reopenedFence ?? ''}\n`) {
      pushCurrent()
    }
    const singlePrefix = current ? `${current}\n` : ''
    if (fitsChunk(`${singlePrefix}${line}${reserveClose}`, maxChars, maxBytes)) {
      current = `${singlePrefix}${line}`
      continue
    }
    // Single line exceeds budget: hard-slice safely by code points.
    let remaining = line
    while (remaining.length > 0) {
      const prefix = current ? `${current}` : ''
      const maxSlice = Math.max(16, maxChars - prefix.length - reserveClose.length - 4)
      let take = Math.min(remaining.length, maxSlice)
      while (
        take > 1 &&
        !fitsChunk(`${prefix}${remaining.slice(0, take)}${reserveClose}`, maxChars, maxBytes)
      ) {
        take = Math.max(1, Math.floor(take * 0.75))
      }
      current = `${prefix}${remaining.slice(0, take)}`
      remaining = remaining.slice(take)
      if (remaining.length > 0) {
        pushCurrent()
      }
    }
  }

  if (current.trim() && current !== `${reopenedFence ?? ''}\n`) {
    const open = fenceInfoAtEnd(current)
    chunks.push(open !== null ? `${current}${reserveClose}` : current)
  }

  return chunks
}
