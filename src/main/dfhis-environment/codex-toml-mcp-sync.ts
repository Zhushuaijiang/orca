import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { parseTomlTableHeaderPath } from '../codex/configuration/toml/config-toml-key-path'
import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  updateTomlLineScanState
} from '../codex/configuration/toml/config-toml-line-scan'
import { escapeTomlBasicString } from '../codex/configuration/toml/config-toml-syntax'
import {
  createAtomicConfigBackup,
  isExistingDirectory,
  isExistingFile,
  writeConfigTextAtomically,
  type ManagedMcpTargetResult
} from './dfhis-config-file-write'

const BARE_TOML_KEY = /^[A-Za-z0-9_-]+$/

type TomlHeaderSpan = {
  start: number
  end: number
  isTarget: boolean
}

export type CodexTomlUpsertResult =
  | { ok: true; status: 'already-current' | 'updated'; content: string; changed: boolean }
  | { ok: false; status: string; error: string }

function formatTomlString(value: string): string {
  const printableAscii = /^[\x20-\x7e]*$/.test(value)
  if (!value.includes("'") && printableAscii) {
    return `'${value}'`
  }
  return `"${escapeTomlBasicString(value)}"`
}

function formatTomlKeySegment(segment: string): string {
  return BARE_TOML_KEY.test(segment) ? segment : `"${escapeTomlBasicString(segment)}"`
}

export function renderCodexMcpServerSection(
  serverName: string,
  command: string,
  args: readonly string[],
  eol = '\n'
): string {
  const argsLiteral = args.map(formatTomlString).join(', ')
  return [
    `[mcp_servers.${formatTomlKeySegment(serverName)}]`,
    `command = ${formatTomlString(command)}`,
    `args = [${argsLiteral}]`,
    ''
  ].join(eol)
}

function validateTomlStrict(body: string): string | null {
  if (!body.trim()) {
    return null
  }
  try {
    parseToml(body)
    return null
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error)
  }
}

function isCommentOrBlankLine(line: string): boolean {
  const trimmed = line.trim()
  return trimmed === '' || trimmed.startsWith('#')
}

function scanTargetMcpSections(lines: readonly string[], serverName: string): TomlHeaderSpan[] {
  const headers: { index: number; isTarget: boolean }[] = []
  let state = createTomlLineScanState()
  for (let index = 0; index < lines.length; index += 1) {
    const bare = lines[index]!.replace(/\r?\n$/, '')
    if (isTomlStructuralLine(state)) {
      const header = getTomlTableHeader(bare)
      if (header) {
        const parsed = parseTomlTableHeaderPath(header)
        const isTarget = Boolean(
          parsed &&
          !parsed.isArray &&
          parsed.segments.length === 2 &&
          parsed.segments[0] === 'mcp_servers' &&
          parsed.segments[1] === serverName
        )
        headers.push({ index, isTarget })
      }
    }
    state = updateTomlLineScanState(state, bare)
  }

  return headers
    .filter((entry) => entry.isTarget)
    .map((entry) => {
      const pos = headers.indexOf(entry)
      const nextHeaderStart = pos + 1 < headers.length ? headers[pos + 1]!.index : lines.length
      let end = nextHeaderStart
      // Keep comments and blank lines sitting directly above the next table attached to that table.
      if (nextHeaderStart < lines.length) {
        while (end > entry.index + 1 && isCommentOrBlankLine(lines[end - 1]!)) {
          end -= 1
        }
      }
      return { start: entry.index, end, isTarget: true }
    })
}

function leadingSeparatorForAppend(prefix: string, eol: string): string {
  if (!prefix) {
    return ''
  }
  if (prefix.endsWith('\r\n\r\n') || prefix.endsWith('\n\n')) {
    return ''
  }
  if (prefix.endsWith('\n')) {
    return eol
  }
  return `${eol}${eol}`
}

function trailingSeparatorForRest(rest: string, eol: string): string {
  if (!rest) {
    return ''
  }
  return rest.startsWith('\r\n') || rest.startsWith('\n') ? '' : eol
}

export function upsertCodexMcpServerToml(
  existing: string,
  serverName: string,
  command: string,
  args: readonly string[]
): CodexTomlUpsertResult {
  const bom = existing.startsWith('\uFEFF') ? '\uFEFF' : ''
  const body = existing.slice(bom.length)
  const beforeErr = validateTomlStrict(body)
  if (beforeErr) {
    return { ok: false, status: `error-unparseable-toml: ${beforeErr}`, error: beforeErr }
  }

  const eol = body.includes('\r\n') ? '\r\n' : '\n'
  const desiredBlock = renderCodexMcpServerSection(serverName, command, args, eol)
  const lines = body.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const targetSections = scanTargetMcpSections(lines, serverName)

  if (targetSections.length === 1) {
    const current = lines.slice(targetSections[0]!.start, targetSections[0]!.end).join('')
    if (current.trim() === desiredBlock.trim()) {
      return { ok: true, status: 'already-current', content: existing, changed: false }
    }
  }

  let nextBody: string
  if (targetSections.length === 0) {
    nextBody = `${body}${leadingSeparatorForAppend(body, eol)}${desiredBlock}`
  } else {
    const parts: string[] = []
    let cursor = 0
    for (const [idx, span] of targetSections.entries()) {
      if (span.start > cursor) {
        parts.push(lines.slice(cursor, span.start).join(''))
      }
      if (idx === 0) {
        const prefix = parts.join('')
        const sep = leadingSeparatorForAppend(prefix, eol)
        parts.push(sep, desiredBlock)
        const nextRemaining = lines.slice(span.end).join('')
        if (nextRemaining) {
          parts.push(trailingSeparatorForRest(nextRemaining, eol))
        }
      }
      cursor = Math.max(cursor, span.end)
    }
    if (cursor < lines.length) {
      parts.push(lines.slice(cursor).join(''))
    }
    nextBody = parts.join('')
    if (nextBody && !nextBody.endsWith('\n')) {
      nextBody = `${nextBody}${eol}`
    }
  }

  const afterErr = validateTomlStrict(nextBody)
  if (afterErr) {
    return { ok: false, status: `error-toml-validation: ${afterErr}`, error: afterErr }
  }
  return { ok: true, status: 'updated', content: `${bom}${nextBody}`, changed: true }
}

export async function upsertCodexMcpConfigFile(options: {
  tomlPath: string
  homeDirectory: string
  serverName: string
  command: string
  args: readonly string[]
}): Promise<ManagedMcpTargetResult> {
  const { tomlPath, homeDirectory, serverName, command, args } = options
  const existed = await isExistingFile(tomlPath)
  if (!existed && !(await isExistingDirectory(path.dirname(tomlPath)))) {
    return { client: 'codex', target: tomlPath, status: 'skipped-not-installed', changed: false }
  }

  let existing = ''
  if (existed) {
    try {
      existing = await readFile(tomlPath, 'utf8')
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error)
      return {
        client: 'codex',
        target: tomlPath,
        status: `error-unparseable-toml: ${detail}`,
        changed: false
      }
    }
  }

  const outcome = upsertCodexMcpServerToml(existing, serverName, command, args)
  if (!outcome.ok) {
    return { client: 'codex', target: tomlPath, status: outcome.status, changed: false }
  }
  if (!outcome.changed) {
    return { client: 'codex', target: tomlPath, status: 'already-current', changed: false }
  }

  const backupPath = existed ? await createAtomicConfigBackup(homeDirectory, tomlPath) : undefined
  await writeConfigTextAtomically(tomlPath, outcome.content)
  return {
    client: 'codex',
    target: tomlPath,
    status: 'updated',
    changed: true,
    ...(backupPath ? { backupPath } : {})
  }
}
