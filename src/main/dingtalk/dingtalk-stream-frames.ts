import { DINGTALK_BOT_CALLBACK_TOPIC } from './dingtalk-openapi-http'

export type DingTalkStreamFrame = {
  specVersion?: string
  type?: string
  headers?: {
    appId?: string
    connectionId?: string
    contentType?: string
    messageId?: string
    time?: string
    topic?: string
  }
  data?: string
}

const DEDUPE_TTL_MS = 10 * 60 * 1000
const DEDUPE_MAX_ENTRIES = 2_000

export function parseStreamFrame(raw: string): DingTalkStreamFrame | null {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: all fields on DingTalkStreamFrame are optional and checked defensively by callers.
    return JSON.parse(raw) as DingTalkStreamFrame
  } catch {
    return null
  }
}

export function extractCallbackPayload(frame: DingTalkStreamFrame): {
  payload: unknown
  msgId?: string
} {
  let payload: unknown = null
  if (typeof frame.data === 'string' && frame.data.length > 0) {
    try {
      payload = JSON.parse(frame.data)
    } catch {
      payload = null
    }
  }
  const msgId =
    payload &&
    typeof payload === 'object' &&
    'msgId' in payload &&
    typeof payload.msgId === 'string'
      ? payload.msgId
      : undefined
  return { payload, msgId }
}

export function buildStreamAck(messageId: string, data: string): string {
  return JSON.stringify({
    code: 200,
    headers: { contentType: 'application/json', messageId },
    message: 'OK',
    data
  })
}

export class DingTalkMsgIdDedupe {
  private readonly seen = new Map<string, number>()

  constructor(private readonly now: () => number) {}

  isDuplicate(msgId: string): boolean {
    const seenAt = this.seen.get(msgId)
    if (seenAt === undefined) {
      return false
    }
    if (this.now() - seenAt > DEDUPE_TTL_MS) {
      this.seen.delete(msgId)
      return false
    }
    return true
  }

  record(msgId: string): void {
    const now = this.now()
    this.seen.delete(msgId)
    this.seen.set(msgId, now)
    while (this.seen.size > DEDUPE_MAX_ENTRIES) {
      const oldest = this.seen.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.seen.delete(oldest)
    }
  }
}

export function dispatchDingTalkStreamFrame(
  raw: string,
  deps: {
    dedupe: DingTalkMsgIdDedupe
    sendAck: (messageId: string, data: string) => void
    onDisconnect: () => void
    onCallback: (payload: unknown) => void
  }
): void {
  const frame = parseStreamFrame(raw)
  if (!frame) {
    return
  }
  const topic = frame.headers?.topic
  const messageId = frame.headers?.messageId
  if (frame.type === 'SYSTEM') {
    if (topic === 'ping' && messageId) {
      deps.sendAck(messageId, frame.data ?? '{}')
    } else if (topic === 'disconnect') {
      if (messageId) {
        deps.sendAck(messageId, '{}')
      }
      deps.onDisconnect()
    }
    return
  }
  if (frame.type === 'CALLBACK' && topic === DINGTALK_BOT_CALLBACK_TOPIC) {
    const { payload, msgId } = extractCallbackPayload(frame)
    if (msgId && deps.dedupe.isDuplicate(msgId)) {
      if (messageId) {
        deps.sendAck(messageId, '{}')
      }
      return
    }
    if (msgId) {
      deps.dedupe.record(msgId)
    }
    try {
      // Synchronous prologue (policy check + seam.start -> beginMutationReceipt) runs BEFORE ACK.
      if (payload !== null) {
        deps.onCallback(payload)
      }
    } catch (error) {
      console.warn('[dingtalk] callback handler threw before ACK', error)
    }
    if (messageId) {
      deps.sendAck(messageId, '{}')
    }
  }
}
