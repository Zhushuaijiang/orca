import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type MockUploadResult = { uploaded: string[]; unchanged: string[]; skipped: string[] }

const identityMock = vi.fn()
const uploadMock = vi.fn(async (_options?: { skillName?: string }): Promise<MockUploadResult> => ({
  uploaded: [],
  unchanged: [],
  skipped: []
}))

let configDirectory: string
let configPath: string

vi.mock('../dfhis-environment/config', () => ({
  hasDfHisEnvironmentConfig: async () => existsSync(configPath),
  readDfHisEnvironmentConfig: async () => ({
    dfhisSkillPackUrl: 'http://192.168.1.10:18800/static/downloads/dfhis/dfhis-skill-pack.json',
    skillContributionUploadToken: 'test-token'
  })
}))
vi.mock('./contributor-identity', () => ({
  getContributorIdentity: () => identityMock()
}))
vi.mock('./uploader', () => ({
  resolveSkillContributionUploadToken: () => 'test-token',
  runSkillContributionUpload: (options?: { skillName?: string }) => uploadMock(options)
}))
vi.mock('./server-origin', () => ({
  resolveSkillContributionServerOrigin: async () => 'http://192.168.1.10:18800'
}))

import {
  SseBlockSplitter,
  parseSseEventBlock,
  startSkillContributionChannel,
  stopSkillContributionChannel
} from './channel-listener'

type MockFetchResponse = { ok: boolean; body?: ReadableStream<Uint8Array> | null }

const fetchMock =
  vi.fn<
    (
      input: string,
      init?: { headers?: Record<string, string>; signal?: AbortSignal }
    ) => Promise<MockFetchResponse>
  >()

function streamFrom(text: string): ReadableStream<Uint8Array> {
  const encoded = new TextEncoder().encode(text)
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded)
      controller.close()
    }
  })
}

function emptyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close()
    }
  })
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  configDirectory = mkdtempSync(path.join(tmpdir(), 'orca-skill-channel-test-'))
  configPath = path.join(configDirectory, 'dfhis-environment.json')
  writeFileSync(configPath, '{}', 'utf8')
  identityMock.mockResolvedValue({ yunxiaoUserId: 'u-1', name: 'Alice', organization: 'DFHIS' })
  uploadMock.mockResolvedValue({ uploaded: [], unchanged: [], skipped: [] })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  stopSkillContributionChannel()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  rmSync(configDirectory, { recursive: true, force: true })
})

describe('parseSseEventBlock', () => {
  it('ignores comment (heartbeat) lines', () => {
    expect(parseSseEventBlock(': heartbeat')).toBeNull()
    expect(parseSseEventBlock(': heartbeat\nevent: collect\ndata: {"requestedAt":"t"}')).toEqual({
      event: 'collect',
      data: '{"requestedAt":"t"}'
    })
  })

  it('parses event and data lines with CRLF endings', () => {
    expect(parseSseEventBlock('event: collect\r\ndata: {}\r')).toEqual({
      event: 'collect',
      data: '{}'
    })
  })

  it('joins multi-line data with newlines', () => {
    expect(parseSseEventBlock('data: a\ndata: b')).toEqual({ event: 'message', data: 'a\nb' })
  })
})

describe('SseBlockSplitter', () => {
  it('holds an incomplete block until the next chunk completes it', () => {
    const splitter = new SseBlockSplitter()
    expect(splitter.push('event: collect\nda')).toEqual([])
    expect(splitter.push('ta: {}\n\n')).toEqual(['event: collect\ndata: {}'])
    expect(splitter.flush()).toEqual([])
  })

  it('emits multiple complete blocks at once', () => {
    const splitter = new SseBlockSplitter()
    expect(splitter.push(': hb\n\nevent: a\ndata: 1\n\n')).toEqual([': hb', 'event: a\ndata: 1'])
  })
})

describe('startSkillContributionChannel', () => {
  it('triggers one upload when a collect event arrives', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      body: streamFrom(': heartbeat\n\nevent: collect\ndata: {"requestedAt":"t"}\n\n')
    })

    startSkillContributionChannel()
    await flushAsync()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe(
      'http://192.168.1.10:18800/api/skill-contributions/channel?userId=u-1&capabilities=targeted-collect'
    )
    expect(init?.headers?.['X-API-Key']).toBe('test-token')
    expect(uploadMock).toHaveBeenCalledTimes(1)
  })

  it('forwards a targeted collect request to the uploader', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      body: streamFrom('event: collect\ndata: {"requestedAt":"t","skillName":"my-skill"}\n\n')
    })

    startSkillContributionChannel()
    await flushAsync()

    expect(uploadMock).toHaveBeenCalledWith({ skillName: 'my-skill' })
  })

  it('ignores an invalid targeted collect request instead of uploading every skill', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      body: streamFrom('event: collect\ndata: {"skillName":"INVALID"}\n\n')
    })

    startSkillContributionChannel()
    await flushAsync()

    expect(uploadMock).not.toHaveBeenCalled()
  })

  it('skips duplicate collect events while an upload is still running', async () => {
    let resolveUpload: ((value: MockUploadResult) => void) | undefined
    uploadMock.mockReturnValue(
      new Promise<MockUploadResult>((resolve) => {
        resolveUpload = resolve
      })
    )
    fetchMock.mockResolvedValue({
      ok: true,
      body: streamFrom('event: collect\ndata: {}\n\nevent: collect\ndata: {}\n\n')
    })

    startSkillContributionChannel()
    await flushAsync()

    expect(uploadMock).toHaveBeenCalledTimes(1)
    resolveUpload?.({ uploaded: [], unchanged: [], skipped: [] })
    await flushAsync()
    expect(uploadMock).toHaveBeenCalledTimes(1)
  })

  it('queues a different targeted request while an upload is running', async () => {
    let resolveFirstUpload: ((value: MockUploadResult) => void) | undefined
    uploadMock
      .mockReturnValueOnce(
        new Promise<MockUploadResult>((resolve) => {
          resolveFirstUpload = resolve
        })
      )
      .mockResolvedValue({ uploaded: [], unchanged: [], skipped: [] })
    fetchMock.mockResolvedValue({
      ok: true,
      body: streamFrom(
        'event: collect\ndata: {"skillName":"skill-a"}\n\n' +
          'event: collect\ndata: {"skillName":"skill-b"}\n\n'
      )
    })

    startSkillContributionChannel()
    await flushAsync()

    expect(uploadMock).toHaveBeenCalledTimes(1)
    expect(uploadMock).toHaveBeenLastCalledWith({ skillName: 'skill-a' })
    resolveFirstUpload?.({ uploaded: [], unchanged: [], skipped: [] })
    await flushAsync()
    expect(uploadMock).toHaveBeenCalledTimes(2)
    expect(uploadMock).toHaveBeenLastCalledWith({ skillName: 'skill-b' })
  })

  it('reconnects with exponential backoff after the stream ends', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => ({ ok: true, body: emptyStream() }))

    startSkillContributionChannel()
    await flushAsync()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5_000)
    await flushAsync()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(9_999)
    await flushAsync()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1)
    await flushAsync()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('does not send a request when the contributor identity is null', async () => {
    identityMock.mockResolvedValue(null)

    startSkillContributionChannel()
    await flushAsync()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(uploadMock).not.toHaveBeenCalled()
  })
})
