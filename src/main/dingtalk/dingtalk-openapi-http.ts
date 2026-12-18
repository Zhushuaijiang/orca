import { extname } from 'node:path'
import { redactDingTalkSecrets } from './dingtalk-markdown-format'

export const DINGTALK_API_BASE = 'https://api.dingtalk.com'
export const DINGTALK_OAPI_BASE = 'https://oapi.dingtalk.com'
export const DINGTALK_BOT_CALLBACK_TOPIC = '/v1.0/im/bot/messages/get'
export const DEFAULT_HTTP_TIMEOUT_MS = 15_000

export class DingTalkApiError extends Error {
  constructor(
    readonly code:
      | 'auth_failed'
      | 'stream_not_enabled'
      | 'rate_limited'
      | 'timeout'
      | 'http_error'
      | 'network_error',
    readonly status: number | null,
    message: string
  ) {
    super(message)
    this.name = 'DingTalkApiError'
  }
}

export function isAbortOrTimeoutError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) {
    return true
  }
  if (error instanceof Error) {
    return error.name === 'TimeoutError' || error.name === 'AbortError'
  }
  if (typeof error === 'object' && error !== null && 'name' in error) {
    return error.name === 'TimeoutError' || error.name === 'AbortError'
  }
  return false
}

export function classifyDingTalkApiError(
  status: number,
  bodyText: string
): DingTalkApiError['code'] {
  if (status === 401 || status === 403) {
    return 'auth_failed'
  }
  if (status === 429) {
    return 'rate_limited'
  }
  const lower = bodyText.toLowerCase()
  if (
    lower.includes('invalidclientid') ||
    lower.includes('invalidclientsecret') ||
    lower.includes('invalidappkey') ||
    lower.includes('authentication') ||
    lower.includes('invalid_client')
  ) {
    return 'auth_failed'
  }
  if (lower.includes('stream') && (lower.includes('not enable') || lower.includes('not open'))) {
    return 'stream_not_enabled'
  }
  return 'http_error'
}

/** Ensures sessionWebhook stays on HTTPS dingtalk.com so a spoofed URL cannot exfiltrate replies or SSRF local services. */
export function validateDingTalkWebhookUrl(webhookUrl: string): void {
  let parsed: URL
  try {
    parsed = new URL(webhookUrl)
  } catch {
    throw new DingTalkApiError('http_error', null, 'Invalid DingTalk sessionWebhook URL')
  }
  const host = parsed.hostname.toLowerCase()
  const allowedHost = host === 'dingtalk.com' || host.endsWith('.dingtalk.com')
  if (parsed.protocol !== 'https:' || !allowedHost) {
    throw new DingTalkApiError(
      'http_error',
      null,
      'Refused non-DingTalk or non-HTTPS sessionWebhook URL'
    )
  }
}

export async function requestDingTalkJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  secrets: readonly string[],
  signal?: AbortSignal
): Promise<T> {
  const combined = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS)])
    : AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetchImpl(url, { ...init, signal: combined })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const code = isAbortOrTimeoutError(error, combined) ? 'timeout' : 'network_error'
    throw new DingTalkApiError(code, null, redactDingTalkSecrets(message, secrets))
  }
  let text: string
  try {
    text = await response.text()
  } catch (error) {
    if (isAbortOrTimeoutError(error, combined)) {
      const message = error instanceof Error ? error.message : String(error)
      throw new DingTalkApiError('timeout', null, redactDingTalkSecrets(message, secrets))
    }
    text = ''
  }
  if (!response.ok) {
    const code = classifyDingTalkApiError(response.status, text)
    throw new DingTalkApiError(
      code,
      response.status,
      redactDingTalkSecrets(`HTTP ${response.status}: ${text.slice(0, 300)}`, secrets)
    )
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers validate required fields from DingTalk JSON responses immediately after requestDingTalkJson returns.
    return JSON.parse(text) as T
  } catch {
    throw new DingTalkApiError('http_error', response.status, 'Invalid JSON response from DingTalk')
  }
}

export async function openDingTalkStreamConnection(
  fetchImpl: typeof fetch,
  apiBase: string,
  credentials: { clientId: string; clientSecret: string },
  options: { ua?: string; signal?: AbortSignal } = {}
): Promise<{ endpoint: string; ticket: string }> {
  const data = await requestDingTalkJson<{ endpoint?: string; ticket?: string }>(
    fetchImpl,
    `${apiBase}/v1.0/gateway/connections/open`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        clientId: credentials.clientId,
        clientSecret: credentials.clientSecret,
        subscriptions: [{ type: 'CALLBACK', topic: DINGTALK_BOT_CALLBACK_TOPIC }],
        ua: options.ua ?? 'orca-desktop',
        localIp: '127.0.0.1'
      })
    },
    [credentials.clientSecret],
    options.signal
  )
  if (!data.endpoint || !data.ticket) {
    throw new DingTalkApiError(
      'stream_not_enabled',
      200,
      'DingTalk gateway returned no endpoint/ticket. Verify Stream mode is enabled for the robot.'
    )
  }
  return { endpoint: data.endpoint, ticket: data.ticket }
}

export async function postDingTalkSessionWebhook(
  fetchImpl: typeof fetch,
  webhookUrl: string,
  payload: {
    msgtype: 'markdown' | 'text'
    markdown?: { title: string; text: string }
    text?: { content: string }
    at?: { atUserIds?: string[]; isAtAll?: boolean }
  },
  signal?: AbortSignal
): Promise<void> {
  validateDingTalkWebhookUrl(webhookUrl)
  const data = await requestDingTalkJson<{ errcode?: number; errmsg?: string }>(
    fetchImpl,
    webhookUrl,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    },
    [webhookUrl],
    signal
  )
  if (typeof data.errcode === 'number' && data.errcode !== 0) {
    throw new DingTalkApiError(
      'http_error',
      200,
      redactDingTalkSecrets(`sessionWebhook error ${data.errcode}: ${data.errmsg ?? 'failed'}`, [
        webhookUrl
      ])
    )
  }
}

export async function uploadDingTalkMedia(
  fetchImpl: typeof fetch,
  oapiBase: string,
  token: string,
  clientSecret: string,
  input: { name: string; bytes: Uint8Array; type: 'image' | 'file' },
  signal?: AbortSignal
): Promise<string> {
  const form = new FormData()
  form.append('media', new Blob([Uint8Array.from(input.bytes)]), input.name)
  const url = `${oapiBase}/media/upload?access_token=${encodeURIComponent(token)}&type=${input.type}`
  const data = await requestDingTalkJson<{ errcode?: number; errmsg?: string; media_id?: string }>(
    fetchImpl,
    url,
    { method: 'POST', body: form },
    [clientSecret, token],
    signal
  )
  if ((data.errcode && data.errcode !== 0) || !data.media_id) {
    throw new DingTalkApiError(
      'http_error',
      200,
      redactDingTalkSecrets(
        `DingTalk media upload failed (${data.errcode ?? 'unknown'}): ${data.errmsg ?? 'no media_id'}`,
        [clientSecret, token]
      )
    )
  }
  return data.media_id
}

export async function downloadDingTalkFileStream(
  fetchImpl: typeof fetch,
  url: string,
  maxBytes: number,
  secrets: readonly string[],
  signal?: AbortSignal
): Promise<Buffer | null> {
  const combined = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS)])
    : AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS)
  try {
    const response = await fetchImpl(url, { signal: combined })
    if (!response.ok || !response.body) {
      return null
    }
    const chunks: Uint8Array[] = []
    let total = 0
    for await (const chunk of response.body) {
      total += chunk.length
      if (total > maxBytes) {
        await response.body.cancel().catch(() => {})
        return null
      }
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new DingTalkApiError('network_error', null, redactDingTalkSecrets(message, secrets))
  }
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'])

export function dingtalkMediaTypeForFile(filename: string): 'image' | 'file' {
  return IMAGE_EXTENSIONS.has(extname(filename).toLowerCase()) ? 'image' : 'file'
}
