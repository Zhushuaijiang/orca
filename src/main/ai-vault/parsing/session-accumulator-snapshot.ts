import { isPlainRecord } from '#shared/validation/plain-record'
import type {
  AiVaultAgent,
  AiVaultSessionPreviewMessage,
  AiVaultTokenUsage
} from '#shared/ai-vault/contracts/ai-vault-types'
import { emptyTokenUsage } from './session-scanner-token-values'
import type { SessionAccumulator } from '../session-scanner-types'
import type { TranscriptMessageSink } from '../transcripts/session-transcript-consumers'

const NULLABLE_STRING_FIELDS = [
  'title',
  'fallbackTitle',
  'cwd',
  'branch',
  'model',
  'createdAt',
  'updatedAt',
  'firstUserPrompt',
  'lastUserPrompt'
] as const
const NUMBER_FIELDS = [
  'messageCount',
  'totalTokens',
  'queuedMessageCount',
  'subagentTranscriptCount',
  'earliestTimestampMs',
  'latestTimestampMs'
] as const
const PREVIEW_ROLES: ReadonlySet<string> = new Set<AiVaultSessionPreviewMessage['role']>([
  'user',
  'assistant',
  'system',
  'tool',
  'unknown'
])

/** Plain data only: the message sink is runtime-only and is rebound on restore. */
export function sessionAccumulatorSnapshot(
  accumulator: SessionAccumulator
): Omit<SessionAccumulator, 'messages'> {
  const { messages: _messages, ...snapshot } = accumulator
  return {
    ...snapshot,
    tokenUsage: { ...snapshot.tokenUsage },
    tokenUsageByModel: Object.fromEntries(
      Object.entries(snapshot.tokenUsageByModel).map(([model, usage]) => [model, { ...usage }])
    ),
    previewMessages: snapshot.previewMessages.map((message) => ({ ...message }))
  }
}

/** Snapshots come from disk: anything off-shape is a miss that costs one full parse. */
export function readSessionAccumulatorSnapshot(
  value: unknown,
  agent: AiVaultAgent,
  filePath: string,
  messages: TranscriptMessageSink
): SessionAccumulator | null {
  if (
    !isPlainRecord(value) ||
    value.agent !== agent ||
    value.filePath !== filePath ||
    typeof value.sessionId !== 'string' ||
    typeof value.modifiedAt !== 'string' ||
    typeof value.previewMessagesTruncated !== 'boolean' ||
    !NULLABLE_STRING_FIELDS.every((field) => isNullableString(value[field])) ||
    !NUMBER_FIELDS.every((field) => Number.isFinite(value[field])) ||
    !Array.isArray(value.previewMessages) ||
    !value.previewMessages.every(isPreviewMessage)
  ) {
    return null
  }
  const tokenUsage = readTokenUsage(value.tokenUsage)
  const tokenUsageByModel = readTokenUsageByModel(value.tokenUsageByModel)
  if (!tokenUsage || !tokenUsageByModel) {
    return null
  }
  const accumulator: SessionAccumulator = {
    sessionOrigin:
      value.sessionOrigin === 'main' ||
      value.sessionOrigin === 'orca' ||
      value.sessionOrigin === 'codex'
        ? value.sessionOrigin
        : undefined,
    agent,
    messages,
    sessionId: value.sessionId,
    filePath,
    modifiedAt: value.modifiedAt,
    previewMessages: value.previewMessages.map((message) => ({ ...message })),
    previewMessagesTruncated: value.previewMessagesTruncated,
    title: null,
    fallbackTitle: null,
    cwd: null,
    latestCwd: typeof value.latestCwd === 'string' ? value.latestCwd : undefined,
    branch: null,
    model: null,
    createdAt: null,
    updatedAt: null,
    firstUserPrompt: null,
    lastUserPrompt: null,
    messageCount: 0,
    totalTokens: 0,
    tokenUsage,
    tokenUsageByModel,
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    earliestTimestampMs: 0,
    latestTimestampMs: 0
  }
  for (const field of NULLABLE_STRING_FIELDS) {
    accumulator[field] = readNullableString(value[field])
  }
  for (const field of NUMBER_FIELDS) {
    accumulator[field] = Number(value[field])
  }
  return accumulator
}

function isPreviewMessage(value: unknown): value is AiVaultSessionPreviewMessage {
  return (
    isPlainRecord(value) &&
    typeof value.role === 'string' &&
    PREVIEW_ROLES.has(value.role) &&
    typeof value.text === 'string' &&
    isNullableString(value.timestamp)
  )
}

export function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function readNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function readTokenUsage(value: unknown): AiVaultTokenUsage | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const fields: readonly (keyof AiVaultTokenUsage)[] = [
    'input',
    'cacheRead',
    'cacheWrite',
    'output',
    'reasoning',
    'total'
  ]
  const out = emptyTokenUsage()
  for (const field of fields) {
    const num = value[field]
    if (typeof num !== 'number' || !Number.isFinite(num)) {
      return null
    }
    out[field] = num
  }
  return out
}

function readTokenUsageByModel(value: unknown): Record<string, AiVaultTokenUsage> | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const out: Record<string, AiVaultTokenUsage> = {}
  for (const [model, entry] of Object.entries(value)) {
    const parsed = readTokenUsage(entry)
    if (!parsed) {
      return null
    }
    out[model] = parsed
  }
  return out
}
