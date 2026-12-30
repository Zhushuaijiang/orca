import { readTranscriptLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'
import { openTranscriptReadStream } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import type {
  AiVaultSession,
  AiVaultTokenUsage
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  FileWithMtime,
  ResumableSessionParseState,
  SessionAccumulator
} from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  accumulatorFoldResumeState,
  createAccumulator,
  sessionIdFromFileName,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionText } from '../../parsing/session-scanner-messages'
import { asRecord } from '../../parsing/session-record-fields'
import {
  isCopilotAgentPrompt,
  isCopilotSubagentRecord
} from '../../parsing/copilot-subagent-records'
import {
  addTokenUsage,
  copilotModelMetricsTotal,
  emptyTokenUsage,
  hasTokenUsage,
  numberValue
} from '../../parsing/session-scanner-token-values'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../parsing/session-json-object'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'

type ParserSessionOptions = {
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
}

export async function parseCopilotSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink
): Promise<AiVaultSession | null> {
  const lines = readTranscriptLines(
    openTranscriptReadStream(file.path, { encoding: 'utf-8' }, 'scan')
  )
  return parseCopilotSessionLines({ file, lines, platform, messages })
}

function consumeCopilotRecordLine(accumulator: SessionAccumulator, line: string): void {
  const record = parseJsonObject(line)
  if (!record) {
    return
  }
  updateTimeline(accumulator, extractString(record.timestamp))
  const data = asRecord(record.data)
  if (!data || isCopilotSubagentRecord(record, data)) {
    return
  }
  if (record.type === 'session.start') {
    const sessionId = extractString(data.sessionId)
    if (sessionId) {
      accumulator.sessionId = sessionId
    }
    updateTimeline(accumulator, extractString(data.startTime))
    // Folder-trust notices are optional; session.start records the launch directory.
    const context = asRecord(data.context)
    if (context) {
      accumulator.cwd ??= extractString(context.cwd) ?? extractString(context.gitRoot)
      accumulator.branch ??= extractString(context.branch)
    }
    return
  }
  if (record.type === 'session.model_change') {
    accumulator.model = extractString(data.newModel) ?? accumulator.model
    return
  }
  if (record.type === 'session.info') {
    accumulator.cwd ??= extractTrustedFolder(data.message)
    return
  }
  if (record.type === 'user.message') {
    const source = extractString(data.source)
    const content = extractString(data.content)
    // Synthetic context turns (memory, autopilot nudges) carry a source tag and no content.
    if (isCopilotAgentPrompt(source) || (content === null && source !== null)) {
      return
    }
    accumulator.messageCount++
    // Why: transformedContent is the prompt plus context Copilot injects (`<current_datetime>`).
    const text = content ?? extractString(data.transformedContent)
    accumulator.title ??= normalizeTitleText(text ?? '')
    addSessionText(accumulator, { role: 'user', text, timestamp: record.timestamp })
    return
  }
  if (record.type === 'assistant.message') {
    accumulator.messageCount++
    addSessionText(accumulator, {
      role: 'assistant',
      text: extractString(data.content),
      timestamp: record.timestamp
    })
    return
  }
  if (record.type === 'session.shutdown') {
    accumulator.model = extractString(data.currentModel) ?? accumulator.model
    // currentTokens (context size) only stands in when modelMetrics is absent.
    const metrics = asRecord(data.modelMetrics)
    const tokens = metrics ? copilotModelMetricsTotal(metrics) : numberValue(data.currentTokens)
    const shutdownUsage = copilotShutdownUsage(metrics, accumulator.model, tokens)
    // Why: CLIs that write accountingSnapshot restore it on resume, so their next shutdown repeats
    // this one's usage. Older CLIs restart metrics at zero each run, so their shutdowns add up.
    const cumulative = asRecord(data.accountingSnapshot) !== null
    if (cumulative && accumulator.copilotCumulativeShutdownTokens !== undefined) {
      accumulator.totalTokens -= accumulator.copilotCumulativeShutdownTokens
      subtractCopilotShutdownUsage(accumulator, accumulator.copilotCumulativeShutdownUsage)
    }
    accumulator.totalTokens += tokens
    applyCopilotShutdownUsage(accumulator, shutdownUsage)
    if (cumulative) {
      accumulator.copilotCumulativeShutdownTokens = tokens
      accumulator.copilotCumulativeShutdownUsage = shutdownUsage
    } else if (tokens > 0) {
      // A zero-usage older-CLI run leaves the restored snapshot, and so the baseline, unchanged.
      accumulator.copilotCumulativeShutdownTokens = undefined
      accumulator.copilotCumulativeShutdownUsage = undefined
    }
  }
}

export function createCopilotSessionResumeState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ResumableSessionParseState {
  return accumulatorFoldResumeState(
    createAccumulator({
      agent: 'copilot',
      file,
      sessionId: sessionIdFromFileName(file.path),
      messages
    }),
    consumeCopilotRecordLine
  )
}

async function parseCopilotSessionLines(args: {
  file: FileWithMtime
  lines: AsyncIterable<string> | Iterable<string>
  platform: NodeJS.Platform
  options?: ParserSessionOptions
  messages?: TranscriptMessageSink
}): Promise<AiVaultSession | null> {
  const state = createCopilotSessionResumeState(args.file, args.messages)
  for await (const line of args.lines) {
    state.consumeLine(line)
  }
  return state.finalize(args.platform, args.options)
}

function extractTrustedFolder(value: unknown): string | null {
  const message = extractString(value)
  if (!message) {
    return null
  }
  return message.match(/^Folder (.+) has been added to trusted folders\.$/)?.[1] ?? null
}

function copilotShutdownUsage(
  metrics: Record<string, unknown> | null,
  fallbackModel: string | null,
  tokens: number
): {
  tokenUsage: AiVaultTokenUsage
  tokenUsageByModel: Record<string, AiVaultTokenUsage>
} {
  const tokenUsageByModel: Record<string, AiVaultTokenUsage> = {}
  const snapshot = {
    tokenUsage: emptyTokenUsage(),
    tokenUsageByModel
  }
  if (!metrics) {
    if (tokens > 0) {
      addTokenUsage(snapshot, fallbackModel, { ...emptyTokenUsage(), total: tokens })
    }
    return snapshot
  }
  for (const [metricModel, metric] of Object.entries(metrics)) {
    const usage = asRecord(asRecord(metric)?.usage)
    if (!usage) {
      continue
    }
    const inputTotal = numberValue(usage.inputTokens)
    const outputTotal = numberValue(usage.outputTokens)
    const cacheRead = numberValue(usage.cacheReadTokens) || numberValue(usage.cachedInputTokens)
    const cacheWrite = numberValue(usage.cacheWriteTokens)
    const reasoning = numberValue(usage.reasoningTokens) || numberValue(usage.reasoningOutputTokens)
    addTokenUsage(snapshot, metricModel, {
      input: Math.max(0, inputTotal - cacheRead - cacheWrite),
      cacheRead,
      cacheWrite,
      output: Math.max(0, outputTotal - reasoning),
      reasoning,
      total: inputTotal + outputTotal
    })
  }
  return snapshot
}

function applyCopilotShutdownUsage(
  accumulator: SessionAccumulator,
  snapshot: {
    tokenUsage: AiVaultTokenUsage
    tokenUsageByModel: Record<string, AiVaultTokenUsage>
  }
): void {
  const models = Object.entries(snapshot.tokenUsageByModel)
  if (models.length > 0) {
    for (const [model, usage] of models) {
      addTokenUsage(accumulator, model, usage)
    }
    return
  }
  addTokenUsage(accumulator, null, snapshot.tokenUsage)
}

function subtractCopilotShutdownUsage(
  accumulator: SessionAccumulator,
  previous:
    | {
        tokenUsage: AiVaultTokenUsage
        tokenUsageByModel: Record<string, AiVaultTokenUsage>
      }
    | undefined
): void {
  if (!previous) {
    return
  }
  subtractFromTokenUsage(accumulator.tokenUsage, previous.tokenUsage)
  for (const [model, usage] of Object.entries(previous.tokenUsageByModel)) {
    const target = accumulator.tokenUsageByModel[model]
    if (!target) {
      continue
    }
    subtractFromTokenUsage(target, usage)
    if (!hasTokenUsage(target)) {
      delete accumulator.tokenUsageByModel[model]
    }
  }
}

function subtractFromTokenUsage(target: AiVaultTokenUsage, delta: AiVaultTokenUsage): void {
  target.input = Math.max(0, target.input - delta.input)
  target.cacheRead = Math.max(0, target.cacheRead - delta.cacheRead)
  target.cacheWrite = Math.max(0, target.cacheWrite - delta.cacheWrite)
  target.output = Math.max(0, target.output - delta.output)
  target.reasoning = Math.max(0, target.reasoning - delta.reasoning)
  target.total = Math.max(0, target.total - delta.total)
}
