import { open, type FileHandle } from 'node:fs/promises'
import { redactDingTalkSecrets } from './dingtalk-markdown-format'
import { isAbortOrTimeoutError, requestDingTalkJson } from './dingtalk-openapi-http'

export const DINGTALK_FILE_DOWNLOAD_TIMEOUT_MS = 60_000
export const DINGTALK_MAX_DOWNLOAD_REDIRECTS = 5

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export type DingTalkFileStreamErrorReason =
  | 'too_large'
  | 'total_too_large'
  | 'download_http_error'
  | 'timeout'
  | 'io_error'
  | 'network_error'

export class DingTalkFileDownloadError extends Error {
  constructor(
    readonly reason: DingTalkFileStreamErrorReason,
    message: string,
    readonly status?: number
  ) {
    super(message)
    this.name = 'DingTalkFileDownloadError'
  }
}

function parseUrlSafely(raw: string): URL | null {
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

/**
 * Validates a DingTalk file download or redirect URL.
 * Allows HTTPS unconditionally (unless downgraded from HTTPS), and allows HTTP strictly for
 * local tests when `apiBase` is HTTP and target is loopback or same-origin with `apiBase`.
 */
export function validateDingTalkDownloadUrl(
  targetUrl: string,
  options: { apiBase?: string; previousProtocol?: string } = {}
): URL {
  const parsed = parseUrlSafely(targetUrl)
  if (!parsed) {
    throw new DingTalkFileDownloadError('download_http_error', 'Invalid DingTalk download URL')
  }
  if (parsed.protocol === 'https:') {
    return parsed
  }
  if (parsed.protocol === 'http:') {
    if (options.previousProtocol === 'https:') {
      throw new DingTalkFileDownloadError(
        'download_http_error',
        'Refused protocol downgrade while downloading DingTalk file'
      )
    }
    const base = options.apiBase ? parseUrlSafely(options.apiBase) : null
    const host = parsed.hostname.toLowerCase()
    const allowedLocalHttp =
      base !== null &&
      base.protocol === 'http:' &&
      (LOOPBACK_HOSTS.has(host) || parsed.origin === base.origin)
    if (allowedLocalHttp) {
      return parsed
    }
  }
  throw new DingTalkFileDownloadError(
    'download_http_error',
    'Refused disallowed DingTalk download URL protocol'
  )
}

export async function requestDingTalkMessageFileDownloadUrl(
  fetchImpl: typeof fetch,
  apiBase: string,
  token: string,
  clientSecret: string,
  input: { downloadCode: string; robotCode: string; signal?: AbortSignal }
): Promise<string | null> {
  const data = await requestDingTalkJson<{ downloadUrl?: string }>(
    fetchImpl,
    `${apiBase}/v1.0/robot/messageFiles/download`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-acs-dingtalk-access-token': token },
      body: JSON.stringify({ downloadCode: input.downloadCode, robotCode: input.robotCode })
    },
    [clientSecret, token],
    input.signal
  )
  return typeof data.downloadUrl === 'string' && data.downloadUrl.trim().length > 0
    ? data.downloadUrl.trim()
    : null
}

async function writeAllToHandle(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset)
    if (bytesWritten <= 0) {
      throw new Error('Short write returned 0 bytes')
    }
    offset += bytesWritten
  }
}

function redactErrorText(error: unknown, secrets: readonly string[]): string {
  const raw = error instanceof Error ? error.message : String(error)
  return redactDingTalkSecrets(raw, secrets)
}

async function fetchFollowingSafeRedirects(
  fetchImpl: typeof fetch,
  initialUrl: string,
  options: { apiBase?: string; signal: AbortSignal; seenSecrets: string[] }
): Promise<Response> {
  let currentParsed = validateDingTalkDownloadUrl(initialUrl, { apiBase: options.apiBase })
  let currentUrl = currentParsed.href
  options.seenSecrets.push(initialUrl, currentUrl)

  for (let hop = 0; ; hop += 1) {
    let response: Response
    try {
      // Never forward DingTalk access tokens to downloadUrl or redirect targets.
      response = await fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: options.signal
      })
    } catch (error) {
      if (isAbortOrTimeoutError(error, options.signal)) {
        throw new DingTalkFileDownloadError('timeout', 'DingTalk file download timed out')
      }
      throw new DingTalkFileDownloadError(
        'network_error',
        redactErrorText(error, options.seenSecrets)
      )
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      await response.body?.cancel().catch(() => {})
      if (hop >= DINGTALK_MAX_DOWNLOAD_REDIRECTS) {
        throw new DingTalkFileDownloadError(
          'download_http_error',
          `Too many redirects (HTTP ${response.status}) while downloading DingTalk file`,
          response.status
        )
      }
      const location = response.headers.get('location')?.trim()
      if (!location) {
        throw new DingTalkFileDownloadError(
          'download_http_error',
          `Redirect response (HTTP ${response.status}) missing Location header`,
          response.status
        )
      }
      options.seenSecrets.push(location)
      let resolved: URL
      try {
        resolved = new URL(location, currentUrl)
      } catch {
        throw new DingTalkFileDownloadError(
          'download_http_error',
          `Invalid redirect Location (HTTP ${response.status})`,
          response.status
        )
      }
      options.seenSecrets.push(resolved.href)
      currentParsed = validateDingTalkDownloadUrl(resolved.href, {
        apiBase: options.apiBase,
        previousProtocol: currentParsed.protocol
      })
      currentUrl = currentParsed.href
      continue
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new DingTalkFileDownloadError(
        'download_http_error',
        `DingTalk file download failed with HTTP ${response.status}`,
        response.status
      )
    }
    return response
  }
}

export async function downloadDingTalkFileToPath(
  fetchImpl: typeof fetch,
  url: string,
  destPath: string,
  options: {
    maxBytes: number
    singleFileMaxBytes?: number
    apiBase?: string
    secrets: readonly string[]
    timeoutMs?: number
    signal?: AbortSignal
  }
): Promise<{ byteLength: number }> {
  const singleFileMaxBytes = options.singleFileMaxBytes ?? options.maxBytes
  const timeoutMs = options.timeoutMs ?? DINGTALK_FILE_DOWNLOAD_TIMEOUT_MS
  const combined = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs)
  const seenSecrets = [...options.secrets]

  const response = await fetchFollowingSafeRedirects(fetchImpl, url, {
    apiBase: options.apiBase,
    signal: combined,
    seenSecrets
  })

  const rawContentLength = response.headers.get('content-length')?.trim()
  if (rawContentLength && /^\d+$/.test(rawContentLength)) {
    const declared = Number(rawContentLength)
    if (Number.isFinite(declared) && declared > options.maxBytes) {
      await response.body?.cancel().catch(() => {})
      throw new DingTalkFileDownloadError(
        declared > singleFileMaxBytes ? 'too_large' : 'total_too_large',
        `DingTalk file Content-Length exceeds limit (${declared} > ${options.maxBytes})`
      )
    }
  }

  let handle: FileHandle | null = null
  try {
    try {
      handle = await open(destPath, 'wx', 0o600)
    } catch (error) {
      await response.body?.cancel().catch(() => {})
      throw new DingTalkFileDownloadError('io_error', redactErrorText(error, seenSecrets))
    }

    if (!response.body) {
      return { byteLength: 0 }
    }

    const reader = response.body.getReader()
    let total = 0
    try {
      while (true) {
        let step: ReadableStreamReadResult<Uint8Array>
        try {
          step = await reader.read()
        } catch (error) {
          if (isAbortOrTimeoutError(error, combined)) {
            throw new DingTalkFileDownloadError('timeout', 'DingTalk file stream timed out')
          }
          throw new DingTalkFileDownloadError('network_error', redactErrorText(error, seenSecrets))
        }
        if (step.done) {
          break
        }
        const chunk = step.value
        if (!chunk || chunk.byteLength === 0) {
          continue
        }
        total += chunk.byteLength
        if (total > options.maxBytes) {
          await reader.cancel().catch(() => {})
          throw new DingTalkFileDownloadError(
            options.maxBytes < singleFileMaxBytes ? 'total_too_large' : 'too_large',
            `DingTalk file stream exceeded limit (${options.maxBytes} bytes)`
          )
        }
        try {
          await writeAllToHandle(handle, chunk)
        } catch (error) {
          await reader.cancel().catch(() => {})
          throw new DingTalkFileDownloadError('io_error', redactErrorText(error, seenSecrets))
        }
      }
    } finally {
      reader.releaseLock()
    }
    return { byteLength: total }
  } finally {
    // Always close handle before propagating so Windows removeOwnedUpload does not hit EBUSY/EPERM.
    if (handle) {
      await handle.close().catch(() => {})
    }
  }
}
