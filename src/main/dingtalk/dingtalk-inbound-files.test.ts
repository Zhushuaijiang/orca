import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES } from '../../shared/agent-session/agent-session-attachments'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { agentSessionAttachmentStoreRoot } from '../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  downloadDingTalkInboundFiles,
  formatDingTalkInboundFileLines,
  sanitizeDingTalkInboundFileName
} from './dingtalk-inbound-files'
import { redactDingTalkSecrets } from './dingtalk-markdown-format'
import { DingTalkApiError, DingTalkOpenApiClient } from './dingtalk-openapi-client'
import {
  DingTalkFileDownloadError,
  downloadDingTalkFileToPath,
  validateDingTalkDownloadUrl
} from './dingtalk-openapi-download'
import { requestDingTalkJson } from './dingtalk-openapi-http'

const CREDS = { clientId: 'cid-test', clientSecret: 'super-secret-value-123' }

function parseDownloadCode(body: BodyInit | null | undefined): string {
  const parsed: unknown = JSON.parse(typeof body === 'string' ? body : '{}')
  return parsed &&
    typeof parsed === 'object' &&
    'downloadCode' in parsed &&
    typeof parsed.downloadCode === 'string'
    ? parsed.downloadCode
    : ''
}

function makeChunkedStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let index = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index]!)
        index += 1
      } else {
        controller.close()
      }
    }
  })
}

describe('sanitizeDingTalkInboundFileName', () => {
  it('blocks path traversal, strips control/NUL/BiDi chars, handles dot/reserved names, and preserves extensions on long names', () => {
    expect(sanitizeDingTalkInboundFileName('../../../etc/passwd')).toBe('passwd')
    expect(sanitizeDingTalkInboundFileName('a\\b\\..\\c.md')).toBe('c.md')
    expect(sanitizeDingTalkInboundFileName('a/b/..')).toBe('attachment')
    expect(sanitizeDingTalkInboundFileName('.')).toBe('attachment')
    expect(sanitizeDingTalkInboundFileName('..')).toBe('attachment')
    expect(sanitizeDingTalkInboundFileName('   ')).toBe('attachment')
    expect(sanitizeDingTalkInboundFileName('///')).toBe('attachment')
    expect(sanitizeDingTalkInboundFileName(undefined)).toBe('attachment')
    expect(sanitizeDingTalkInboundFileName('report\u0000.pdf')).toBe('report.pdf')
    expect(sanitizeDingTalkInboundFileName('a\r\nb\u202Efdp.exe')).toBe('abfdp.exe')
    expect(sanitizeDingTalkInboundFileName('.upload.part')).toBe('upload.part')
    expect(sanitizeDingTalkInboundFileName('.env')).toBe('env')
    expect(sanitizeDingTalkInboundFileName('CON.txt')).toBe('_CON.txt')
    expect(sanitizeDingTalkInboundFileName('nul')).toBe('_nul')

    const longChinese = `${'临床检验报告明细汇总'.repeat(12)}.har`
    expect(Buffer.byteLength(longChinese, 'utf8')).toBeGreaterThan(
      AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES
    )
    const sanitizedLong = sanitizeDingTalkInboundFileName(longChinese)
    expect(Buffer.byteLength(sanitizedLong, 'utf8')).toBeLessThanOrEqual(
      AGENT_SESSION_ATTACHMENT_NAME_MAX_BYTES
    )
    expect(sanitizedLong.endsWith('.har')).toBe(true)
  })
})

describe('P1-1: OSS presigned redaction, redirect safety, and http loopback guard', () => {
  it('redacts OSS and DingTalk presigned query parameters case-insensitively', () => {
    const raw =
      'GET https://oss.aliyuncs.com/file?Signature=sig_AAA&OSSAccessKeyId=ak_BBB&x-oss-signature=xsig_CCC&x-oss-security-token=xtok_DDD&auth_key=ak_EEE&token=tok_FFF&dd_token=dd_GGG&security-token=sec_HHH'
    const redacted = redactDingTalkSecrets(raw)
    for (const secret of [
      'sig_AAA',
      'ak_BBB',
      'xsig_CCC',
      'xtok_DDD',
      'ak_EEE',
      'tok_FFF',
      'dd_GGG',
      'sec_HHH'
    ]) {
      expect(redacted).not.toContain(secret)
    }
    expect(redacted).toContain('Signature=[REDACTED]')
    expect(redacted).toContain('OSSAccessKeyId=[REDACTED]')
    expect(redacted).toContain('x-oss-signature=[REDACTED]')
    expect(redacted).toContain('x-oss-security-token=[REDACTED]')
    expect(redacted).toContain('auth_key=[REDACTED]')
    expect(redacted).toContain('token=[REDACTED]')
    expect(redacted).toContain('dd_token=[REDACTED]')
    expect(redacted).toContain('security-token=[REDACTED]')
  })

  it('enforces strict https and loopback-only local http test exception', () => {
    expect(validateDingTalkDownloadUrl('https://cdn.example.com/a.pdf').protocol).toBe('https:')
    expect(
      validateDingTalkDownloadUrl('http://127.0.0.1:9999/a.pdf', {
        apiBase: 'http://127.0.0.1:8888'
      }).hostname
    ).toBe('127.0.0.1')
    expect(
      validateDingTalkDownloadUrl('http://localhost:9999/a.pdf', {
        apiBase: 'http://127.0.0.1:8888'
      }).hostname
    ).toBe('localhost')
    expect(
      validateDingTalkDownloadUrl('http://[::1]:9999/a.pdf', {
        apiBase: 'http://127.0.0.1:8888'
      }).protocol
    ).toBe('http:')

    // Disallow http when apiBase is https (production default)
    expect(() =>
      validateDingTalkDownloadUrl('http://127.0.0.1:9999/a.pdf', {
        apiBase: 'https://api.dingtalk.com'
      })
    ).toThrow(DingTalkFileDownloadError)
    // Disallow arbitrary remote http even when apiBase is local http
    expect(() =>
      validateDingTalkDownloadUrl('http://evil.example.com/a.pdf', {
        apiBase: 'http://127.0.0.1:8888'
      })
    ).toThrow(DingTalkFileDownloadError)
    // Disallow https -> http downgrade even to loopback
    expect(() =>
      validateDingTalkDownloadUrl('http://127.0.0.1:9999/a.pdf', {
        apiBase: 'http://127.0.0.1:8888',
        previousProtocol: 'https:'
      })
    ).toThrow(DingTalkFileDownloadError)
    // Disallow non-http(s) protocols
    expect(() => validateDingTalkDownloadUrl('file:///etc/passwd')).toThrow(
      DingTalkFileDownloadError
    )
  })

  it('follows up to 5 safe redirects without leaking access tokens and blocks downgrade/excess hops/missing location', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-dt-redir-'))
    try {
      const seenAuthHeaders: (string | null)[] = []
      const okFetch: typeof fetch = async (input, init) => {
        const url = String(input)
        expect(init?.redirect).toBe('manual')
        seenAuthHeaders.push(new Headers(init?.headers).get('x-acs-dingtalk-access-token'))
        if (url === 'https://dl.example.com/start?Signature=SECRET_START') {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://cdn.example.com/hop1?auth_key=SECRET_HOP1' }
          })
        }
        if (url === 'https://cdn.example.com/hop1?auth_key=SECRET_HOP1') {
          return new Response(null, {
            status: 307,
            headers: { location: '/final.md?token=SECRET_FINAL' }
          })
        }
        return new Response('redirected content', { status: 200 })
      }

      const dest = join(dir, 'ok.md')
      const res = await downloadDingTalkFileToPath(
        okFetch,
        'https://dl.example.com/start?Signature=SECRET_START',
        dest,
        { maxBytes: 1024, secrets: [] }
      )
      expect(res.byteLength).toBe(18)
      expect(await readFile(dest, 'utf8')).toBe('redirected content')
      expect(seenAuthHeaders).toEqual([null, null, null])

      // Downgrade https -> http must fail without leaking location secret
      const downgradeFetch: typeof fetch = async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1:9999/downgraded?Signature=LEAK_DOWN' }
        })
      let downgradeErr: unknown
      try {
        await downloadDingTalkFileToPath(
          downgradeFetch,
          'https://dl.example.com/start?Signature=LEAK_START',
          join(dir, 'down.md'),
          { maxBytes: 1024, apiBase: 'http://127.0.0.1:8888', secrets: [] }
        )
      } catch (error) {
        downgradeErr = error
      }
      expect(downgradeErr).toBeInstanceOf(DingTalkFileDownloadError)
      if (downgradeErr instanceof DingTalkFileDownloadError) {
        expect(downgradeErr.reason).toBe('download_http_error')
        expect(downgradeErr.message).not.toContain('LEAK_DOWN')
        expect(downgradeErr.message).not.toContain('LEAK_START')
      }

      // More than 5 redirects must fail cleanly without leaking URL
      let hopCounter = 0
      const loopFetch: typeof fetch = async () => {
        hopCounter += 1
        return new Response(null, {
          status: 302,
          headers: { location: `https://cdn.example.com/h${hopCounter}?Signature=LEAK_LOOP` }
        })
      }
      let loopErr: unknown
      try {
        await downloadDingTalkFileToPath(loopFetch, 'https://cdn.example.com/h0', join(dir, 'l'), {
          maxBytes: 1024,
          secrets: []
        })
      } catch (error) {
        loopErr = error
      }
      expect(loopErr).toBeInstanceOf(DingTalkFileDownloadError)
      if (loopErr instanceof DingTalkFileDownloadError) {
        expect(loopErr.reason).toBe('download_http_error')
        expect(loopErr.message).not.toContain('LEAK_LOOP')
      }

      // Missing Location header on 302
      const noLocFetch: typeof fetch = async () => new Response(null, { status: 302 })
      await expect(
        downloadDingTalkFileToPath(noLocFetch, 'https://cdn.example.com/noloc', join(dir, 'nl'), {
          maxBytes: 1024,
          secrets: []
        })
      ).rejects.toMatchObject({ reason: 'download_http_error' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('P1-3: requestDingTalkJson timeout classification', () => {
  it('classifies TimeoutError and AbortError as timeout instead of network_error', async () => {
    const abortFetch: typeof fetch = async (_url, init) =>
      await new Promise<Response>((_resolve, reject) => {
        const onAbort = () =>
          reject(init?.signal?.reason ?? new DOMException('aborted', 'AbortError'))
        if (init?.signal?.aborted) {
          onAbort()
        } else {
          init?.signal?.addEventListener('abort', onAbort, { once: true })
        }
      })

    const ac = new AbortController()
    ac.abort(new DOMException('timed out', 'TimeoutError'))
    let caught: unknown
    try {
      await requestDingTalkJson(
        abortFetch,
        'https://api.dingtalk.com/v1.0/oauth2/accessToken',
        { method: 'POST' },
        [CREDS.clientSecret],
        ac.signal
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(DingTalkApiError)
    if (caught instanceof DingTalkApiError) {
      expect(caught.code).toBe('timeout')
    }
  })
})

describe('downloadDingTalkInboundFiles: streaming limits, cleanup, budgets, and degradation', () => {
  let stateDir: string
  let storeRoot: string
  let store: AgentSessionAttachmentStore

  beforeEach(async () => {
    stateDir = await mkdtemp(join(tmpdir(), 'orca-dt-files-'))
    storeRoot = agentSessionAttachmentStoreRoot(stateDir)
    store = new AgentSessionAttachmentStore(storeRoot, { hasSession: () => true })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(stateDir, { recursive: true, force: true })
  })

  async function listStoreEntries(): Promise<string[]> {
    try {
      return await readdir(storeRoot)
    } catch {
      return []
    }
  }

  it('stores same-named files in isolated UUID folders, supports 0-byte 2xx null body and exact maxBytes boundary', async () => {
    const payloads: Record<string, () => Response> = {
      'https://oss.example.com/f1?Signature=s1': () =>
        new Response('first version', { status: 200 }),
      'https://oss.example.com/f2?Signature=s2': () =>
        new Response('second version', { status: 200 }),
      'https://oss.example.com/empty?Signature=s3': () => new Response(null, { status: 200 }),
      'https://oss.example.com/exact?Signature=s4': () =>
        new Response('1234567890', {
          status: 200,
          headers: { 'content-length': '10' }
        })
    }
    const api = new DingTalkOpenApiClient({
      fetch: async (input, init) => {
        const url = String(input)
        if (url.includes('/v1.0/oauth2/accessToken')) {
          return new Response(JSON.stringify({ accessToken: 'tok-1', expireIn: 7200 }))
        }
        if (url.includes('/v1.0/robot/messageFiles/download')) {
          const downloadCode = parseDownloadCode(init?.body)
          const map: Record<string, string> = {
            dc1: 'https://oss.example.com/f1?Signature=s1',
            dc2: 'https://oss.example.com/f2?Signature=s2',
            dc3: 'https://oss.example.com/empty?Signature=s3',
            dc4: 'https://oss.example.com/exact?Signature=s4'
          }
          return new Response(JSON.stringify({ downloadUrl: map[downloadCode] }))
        }
        return payloads[url]!()
      }
    })

    const results = await downloadDingTalkInboundFiles(
      {
        api,
        credentials: { read: async () => CREDS },
        storeAttachmentWith: (name, write) => store.storeWith(name, write),
        maxFileBytes: 10,
        maxTotalBytes: 100
      },
      {
        botId: 'bot-1',
        files: [
          { downloadCode: 'dc1', robotCode: 'rc-1', fileName: '../../report.md' },
          { downloadCode: 'dc2', robotCode: 'rc-1', fileName: 'report.md' },
          { downloadCode: 'dc3', robotCode: 'rc-1', fileName: 'empty.txt' },
          { downloadCode: 'dc4', robotCode: 'rc-1', fileName: 'exact.json' }
        ],
        signal: new AbortController().signal
      }
    )

    // First two exceed 10B limit (13B & 14B) — wait, check lengths: 'first version' is 13B!
    // Let's verify exact outcomes: dc1/dc2 > 10B fail too_large, dc3 (0B) & dc4 (10B) succeed!
    expect(results[0]).toEqual({
      status: 'failed',
      fileName: '../../report.md',
      reason: 'too_large'
    })
    expect(results[1]).toEqual({ status: 'failed', fileName: 'report.md', reason: 'too_large' })
    expect(results[2]).toMatchObject({ status: 'stored', fileName: 'empty.txt', byteLength: 0 })
    expect(results[3]).toMatchObject({ status: 'stored', fileName: 'exact.json', byteLength: 10 })

    // Now test same-name non-overwrite with larger limit
    const sameNameRes = await downloadDingTalkInboundFiles(
      {
        api,
        credentials: { read: async () => CREDS },
        storeAttachmentWith: (name, write) => store.storeWith(name, write),
        maxFileBytes: 64,
        maxTotalBytes: 256
      },
      {
        botId: 'bot-1',
        files: [
          { downloadCode: 'dc1', robotCode: 'rc-1', fileName: '../../report.md' },
          { downloadCode: 'dc2', robotCode: 'rc-1', fileName: 'report.md' }
        ],
        signal: new AbortController().signal
      }
    )
    expect(sameNameRes[0]?.status).toBe('stored')
    expect(sameNameRes[1]?.status).toBe('stored')
    if (sameNameRes[0]?.status === 'stored' && sameNameRes[1]?.status === 'stored') {
      expect(sameNameRes[0].path).not.toBe(sameNameRes[1].path)
      expect(dirname(sameNameRes[0].path)).not.toBe(dirname(sameNameRes[1].path))
      expect(basename(sameNameRes[0].path)).toBe('report.md')
      expect(relative(storeRoot, sameNameRes[0].path).startsWith('..')).toBe(false)
      expect(await readFile(sameNameRes[0].path, 'utf8')).toBe('first version')
      expect(await readFile(sameNameRes[1].path, 'utf8')).toBe('second version')
    }
  })

  it('aborts on Content-Length precheck and chunked/lying stream overflow, leaving zero .upload.part or empty dirs', async () => {
    let headerBodyRead = false
    let headerCancelled = false
    let chunkedCancelled = false
    const api = new DingTalkOpenApiClient({
      fetch: async (input, init) => {
        const url = String(input)
        if (url.includes('/v1.0/oauth2/accessToken')) {
          return new Response(JSON.stringify({ accessToken: 'tok-2', expireIn: 7200 }))
        }
        if (url.includes('/v1.0/robot/messageFiles/download')) {
          const downloadCode = parseDownloadCode(init?.body)
          return new Response(
            JSON.stringify({ downloadUrl: `https://oss.example.com/${downloadCode}` })
          )
        }
        if (url.endsWith('/header-over')) {
          const stream = new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                headerBodyRead = true
                controller.enqueue(new Uint8Array(100))
                controller.close()
              },
              cancel() {
                headerCancelled = true
              }
            },
            { highWaterMark: 0 }
          )
          return new Response(stream, { status: 200, headers: { 'content-length': '999' } })
        }
        if (url.endsWith('/chunked-over')) {
          let n = 0
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              n += 1
              controller.enqueue(new Uint8Array(8).fill(65))
              if (n >= 5) {
                controller.close()
              }
            },
            cancel() {
              chunkedCancelled = true
            }
          })
          // Lies about Content-Length being 4 bytes while streaming 40 bytes
          return new Response(stream, { status: 200, headers: { 'content-length': '4' } })
        }
        return new Response(null, { status: 404 })
      }
    })

    const results = await downloadDingTalkInboundFiles(
      {
        api,
        credentials: { read: async () => CREDS },
        storeAttachmentWith: (name, write) => store.storeWith(name, write),
        maxFileBytes: 16,
        maxTotalBytes: 64
      },
      {
        botId: 'bot-1',
        files: [
          { downloadCode: 'header-over', robotCode: 'rc-1', fileName: 'huge-header.pdf' },
          { downloadCode: 'chunked-over', robotCode: 'rc-1', fileName: 'lying-chunked.har' }
        ],
        signal: new AbortController().signal
      }
    )

    expect(results).toEqual([
      { status: 'failed', fileName: 'huge-header.pdf', reason: 'too_large' },
      { status: 'failed', fileName: 'lying-chunked.har', reason: 'too_large' }
    ])
    expect(headerBodyRead).toBe(false)
    expect(headerCancelled).toBe(true)
    expect(chunkedCancelled).toBe(true)
    expect(await listStoreEntries()).toEqual([])
  })

  it('P1-2: distinguishes too_many_files and total_too_large from single-file too_large with exact Chinese copy', async () => {
    const requestedCodes: string[] = []
    const api = new DingTalkOpenApiClient({
      fetch: async (input, init) => {
        const url = String(input)
        if (url.includes('/v1.0/oauth2/accessToken')) {
          return new Response(JSON.stringify({ accessToken: 'tok-budget', expireIn: 7200 }))
        }
        if (url.includes('/v1.0/robot/messageFiles/download')) {
          const downloadCode = parseDownloadCode(init?.body)
          requestedCodes.push(downloadCode)
          return new Response(
            JSON.stringify({ downloadUrl: `https://oss.example.com/${downloadCode}` })
          )
        }
        if (url.endsWith('/c3')) {
          // 12 bytes chunked: <= maxFileBytes (20) but > remaining total (5) -> must be total_too_large!
          return new Response(
            makeChunkedStream([new Uint8Array(6).fill(97), new Uint8Array(6).fill(98)]),
            {
              status: 200
            }
          )
        }
        return new Response(new Uint8Array(15).fill(120), {
          status: 200,
          headers: { 'content-length': '15' }
        })
      }
    })

    const results = await downloadDingTalkInboundFiles(
      {
        api,
        credentials: { read: async () => CREDS },
        storeAttachmentWith: (name, write) => store.storeWith(name, write),
        maxFiles: 4,
        maxFileBytes: 20,
        maxTotalBytes: 35
      },
      {
        botId: 'bot-1',
        files: [
          { downloadCode: 'c1', robotCode: 'rc-1', fileName: 'one.md' },
          { downloadCode: 'c2', robotCode: 'rc-1', fileName: 'two.md' },
          { downloadCode: 'c3', robotCode: 'rc-1', fileName: 'three.md' },
          { downloadCode: 'c4', robotCode: 'rc-1', fileName: 'four.md' },
          { downloadCode: 'c5', robotCode: 'rc-1', fileName: 'five.md' }
        ],
        signal: new AbortController().signal
      }
    )

    expect(results[0]).toMatchObject({ status: 'stored', fileName: 'one.md', byteLength: 15 })
    expect(results[1]).toMatchObject({ status: 'stored', fileName: 'two.md', byteLength: 15 })
    expect(results[2]).toEqual({
      status: 'failed',
      fileName: 'three.md',
      reason: 'total_too_large'
    })
    expect(results[3]).toEqual({ status: 'failed', fileName: 'four.md', reason: 'total_too_large' })
    expect(results[4]).toEqual({ status: 'failed', fileName: 'five.md', reason: 'too_many_files' })
    // File 5 must never hit OpenAPI
    expect(requestedCodes).not.toContain('c5')

    const lines = formatDingTalkInboundFileLines(results)
    expect(lines[2]).toBe('[文件下载失败：three.md（单条消息附件总大小超过 40 MB 限制）]')
    expect(lines[4]).toBe('[文件下载失败：five.md（单条消息最多接收 4 个文件）]')
  })

  it('degrades cleanly across auth/API/HTTP/timeout/io/missing-metadata failures without creating empty dirs or leaking secrets', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let mode: 'auth' | 'missing_url' | 'http_404' | 'timeout' | 'io' = 'auth'

    const api = new DingTalkOpenApiClient({
      fetch: async (input) => {
        const url = String(input)
        if (url.includes('/v1.0/oauth2/accessToken')) {
          if (mode === 'auth') {
            return new Response(JSON.stringify({ code: 'invalidClientSecret' }), { status: 401 })
          }
          if (mode === 'timeout') {
            throw new DOMException('request timed out', 'TimeoutError')
          }
          return new Response(JSON.stringify({ accessToken: 'tok-secret-999', expireIn: 7200 }))
        }
        if (url.includes('/v1.0/robot/messageFiles/download')) {
          if (mode === 'missing_url') {
            return new Response(JSON.stringify({}), { status: 200 })
          }
          return new Response(
            JSON.stringify({
              downloadUrl:
                'https://oss.example.com/file?Signature=OSS_SIG_SECRET&OSSAccessKeyId=AK_SECRET'
            }),
            { status: 200 }
          )
        }
        if (mode === 'http_404') {
          return new Response('sensitive-error-body', { status: 404 })
        }
        return new Response('ok bytes', { status: 200 })
      }
    })

    const runOne = async (
      nextMode: typeof mode,
      override?: {
        files?: { downloadCode?: string; robotCode?: string; fileName?: string }[]
        storeAttachmentWith?: (
          name: string,
          write: (partPath: string) => Promise<void>
        ) => Promise<string>
        noCreds?: boolean
      }
    ) => {
      mode = nextMode
      api.clearTokenCache()
      return await downloadDingTalkInboundFiles(
        {
          api,
          credentials: { read: async () => (override?.noCreds ? null : CREDS) },
          storeAttachmentWith:
            override && 'storeAttachmentWith' in override
              ? override.storeAttachmentWith
              : (name, write) => store.storeWith(name, write)
        },
        {
          botId: 'bot-1',
          files: override?.files ?? [
            { downloadCode: 'dc-x', robotCode: 'rc-x', fileName: 'doc.pdf' }
          ],
          signal: new AbortController().signal
        }
      )
    }

    expect(await runOne('auth')).toEqual([
      { status: 'failed', fileName: 'doc.pdf', reason: 'auth_failed' }
    ])
    expect(await runOne('missing_url')).toEqual([
      { status: 'failed', fileName: 'doc.pdf', reason: 'api_error' }
    ])
    expect(await runOne('timeout')).toEqual([
      { status: 'failed', fileName: 'doc.pdf', reason: 'timeout' }
    ])
    expect(await runOne('http_404')).toEqual([
      { status: 'failed', fileName: 'doc.pdf', reason: 'download_http_error' }
    ])
    expect(
      await runOne('auth', { files: [{ robotCode: 'rc-x', fileName: 'no-code.md' }] })
    ).toEqual([{ status: 'failed', fileName: 'no-code.md', reason: 'missing_metadata' }])
    expect(await runOne('auth', { noCreds: true })).toEqual([
      { status: 'failed', fileName: 'doc.pdf', reason: 'missing_credentials' }
    ])
    expect(await runOne('auth', { storeAttachmentWith: undefined })).toEqual([
      { status: 'failed', fileName: 'doc.pdf', reason: 'storage_unavailable' }
    ])
    expect(
      await runOne('io', {
        storeAttachmentWith: async () => {
          throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
        }
      })
    ).toEqual([{ status: 'failed', fileName: 'doc.pdf', reason: 'io_error' }])

    // Zero residual UUID directories created across all failures
    expect(await listStoreEntries()).toEqual([])

    // Verify ZERO secrets or raw response bodies leaked into console.warn logs
    const serializedLogs = JSON.stringify(warnSpy.mock.calls)
    expect(serializedLogs).not.toContain(CREDS.clientSecret)
    expect(serializedLogs).not.toContain('tok-secret-999')
    expect(serializedLogs).not.toContain('OSS_SIG_SECRET')
    expect(serializedLogs).not.toContain('AK_SECRET')
    expect(serializedLogs).not.toContain('sensitive-error-body')
  })
})
