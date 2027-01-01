import { dirname, join } from 'node:path'
import { readTranscriptLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import {
  openTranscriptReadStream,
  wslGatedReaddir,
  wslGatedReadFile
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { createInterface } from 'node:readline'
import type { AiVaultSession, AiVaultTokenUsage } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionContent, addSessionText } from '../../parsing/session-scanner-messages'
import {
  kimiPrimaryAgentWirePath,
  kimiSessionIdFromStatePath,
  kimiSessionIndexPathFromStatePath,
  readKimiSessionIndex
} from './session-scanner-kimi-paths'
import type { FileWithMtime, SessionAccumulator } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import { asRecord } from '../../parsing/session-record-fields'
import {
  extractContentText,
  normalizeTitleText
} from '../../parsing/session-scanner-text-normalization'
import { extractString } from '#shared/text/trimmed-string'
import { parseJsonObject } from '../../parsing/session-json-object'
import { addTokenUsage, numberValue } from '../../parsing/session-scanner-token-values'

// State supplies metadata, session_index supplies cwd, and the wire transcript supplies messages and usage.
export async function parseKimiSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  let stateRecord: Record<string, unknown> | null
  try {
    const parsed: unknown = JSON.parse(
      await waitForAiVaultScan(wslGatedReadFile(file.path, 'utf-8', 'scan', signal), signal)
    )
    stateRecord = asRecord(parsed)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    // Propagate WSL refusal so an unreachable state file is not cached as no session.
    if (
      error instanceof WslTranscriptFsError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error
    }
    return null
  }
  if (!stateRecord) {
    return null
  }

  const sessionId = kimiSessionIdFromStatePath(file.path)
  const accumulator = createAccumulator({
    agent: 'kimi',
    file,
    sessionId,
    messages
  })

  // Kimi resume requires the indexed work directory; session IDs alone are not sufficient.
  const sessionIndex = await readKimiSessionIndex(
    kimiSessionIndexPathFromStatePath(file.path),
    signal
  )
  accumulator.cwd = sessionIndex.get(sessionId)?.workDir ?? null

  accumulator.title = normalizeTitleText(extractString(stateRecord.title) ?? '')
  accumulator.fallbackTitle = normalizeTitleText(extractString(stateRecord.lastPrompt) ?? '')
  // Older Kimi state stores ISO strings; v2 state stores epoch milliseconds.
  updateTimeline(accumulator, stateRecord.createdAt)
  updateTimeline(accumulator, stateRecord.updatedAt)

  const primaryWirePath = kimiPrimaryAgentWirePath(file.path, stateRecord)
  await consumeKimiWireTranscript(accumulator, primaryWirePath, signal)
  await consumeKimiSubagentUsage(accumulator, file.path, primaryWirePath, signal)

  return finalizeSession(accumulator, platform)
}

async function consumeKimiSubagentUsage(
  accumulator: SessionAccumulator,
  statePath: string,
  primaryWirePath: string,
  signal?: AbortSignal
): Promise<void> {
  let entries
  try {
    entries = await waitForAiVaultScan(
      wslGatedReaddir(join(dirname(statePath), 'agents'), 'scan', signal),
      signal
    )
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    // Same rule as the primary transcript: a gate refusal must not be cached
    // as an under-counted session.
    if (
      error instanceof WslTranscriptFsError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error
    }
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue
    }
    const wirePath = join(dirname(statePath), 'agents', entry.name, 'wire.jsonl')
    if (wirePath === primaryWirePath) {
      continue
    }
    await consumeKimiWireUsage(accumulator, wirePath, signal)
  }
}

async function consumeKimiWireUsage(
  accumulator: SessionAccumulator,
  wirePath: string,
  signal?: AbortSignal
): Promise<void> {
  const input = openTranscriptReadStream(wirePath, { encoding: 'utf-8' }, 'scan', signal)
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      const record = parseJsonObject(line)
      if (record?.type === 'usage.record') {
        consumeKimiUsageRecord(accumulator, record)
      }
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    // Subagent transcript not flushed yet — its usage simply stays uncounted.
    // A gate refusal instead means a partial count must not be cached.
    if (
      error instanceof WslTranscriptFsError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error
    }
  } finally {
    lines.close()
    input.destroy()
  }
}

async function consumeKimiWireTranscript(
  accumulator: SessionAccumulator,
  wirePath: string,
  signal?: AbortSignal
): Promise<void> {
  let pendingAssistantText: string[] = []
  const flushAssistant = (): void => {
    const text = pendingAssistantText.join('')
    pendingAssistantText = []
    if (text.trim()) {
      accumulator.messageCount++
      addSessionText(accumulator, { role: 'assistant', text })
    }
  }

  const input = openTranscriptReadStream(wirePath, { encoding: 'utf-8' }, 'scan', signal)
  const lines = readTranscriptLines(input)
  try {
    for await (const line of lines) {
      await waitForAiVaultScan(accumulator.messages.drain?.() ?? Promise.resolve(), signal)
      const record = parseJsonObject(line)
      if (!record) {
        continue
      }
      switch (record.type) {
        case 'config.update':
          accumulator.model = extractString(record.modelAlias) ?? accumulator.model
          break
        case 'usage.record':
          consumeKimiUsageRecord(accumulator, record)
          break
        case 'context.append_message':
          consumeKimiUserMessage(accumulator, record.message, flushAssistant)
          break
        case 'context.append_loop_event':
          consumeKimiLoopEvent(record.event, pendingAssistantText, flushAssistant)
          break
        default:
          break
      }
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    // Metadata-only sessions may list, but WSL refusal must propagate so missing wire content remains retryable.
    if (
      error instanceof WslTranscriptFsError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      throw error
    }
  } finally {
    // Destroy the gated stream after read failures too.
    input.destroy()
  }
  flushAssistant()
  await waitForAiVaultScan(accumulator.messages.drain?.() ?? Promise.resolve(), signal)
}

function consumeKimiUserMessage(
  accumulator: SessionAccumulator,
  value: unknown,
  flushAssistant: () => void
): void {
  const message = asRecord(value)
  // Kimi also labels injected reminders as user-role messages; origin.kind distinguishes real input.
  if (!message || message.role !== 'user' || asRecord(message.origin)?.kind !== 'user') {
    return
  }
  // Flush an interrupted assistant turn before the next user prompt arrives.
  flushAssistant()
  accumulator.messageCount++
  accumulator.title ??= extractContentText(message.content)
  addSessionContent(accumulator, 'user', message.content)
}

function consumeKimiLoopEvent(
  value: unknown,
  pendingAssistantText: string[],
  flushAssistant: () => void
): void {
  const event = asRecord(value)
  if (!event) {
    return
  }
  if (event.type === 'content.part') {
    const part = asRecord(event.part)
    // Normalize after joining chunks so per-chunk trimming cannot erase spacing.
    if (part?.type === 'text' && typeof part.text === 'string') {
      pendingAssistantText.push(part.text)
    }
    return
  }
  // Collapse streamed text chunks into one preview per assistant turn.
  if (event.type === 'step.end') {
    flushAssistant()
  }
}

function consumeKimiUsageRecord(
  accumulator: SessionAccumulator,
  record: Record<string, unknown>
): void {
  const usage = kimiUsageBreakdown(record.usage, record.usageScope)
  if (!usage) {
    return
  }
  accumulator.model = extractString(record.model) ?? accumulator.model
  accumulator.totalTokens += usage.total
  addTokenUsage(accumulator, extractString(record.model), usage)
}

// Kimi reports per-turn usage as {inputOther, output, inputCacheRead,
// inputCacheCreation}; sum all four for a session total. Skip any future
// cumulative ("session"-scoped) record so turn deltas are not double-counted.
function kimiUsageBreakdown(value: unknown, usageScope: unknown): AiVaultTokenUsage | null {
  if (usageScope === 'session') {
    return null
  }
  const usage = asRecord(value)
  if (!usage) {
    return null
  }
  const input = numberValue(usage.inputOther)
  const cacheRead = numberValue(usage.inputCacheRead)
  const cacheWrite = numberValue(usage.inputCacheCreation)
  const output = numberValue(usage.output)
  return {
    input,
    cacheRead,
    cacheWrite,
    output,
    reasoning: 0,
    total: input + cacheRead + cacheWrite + output
  }
}
