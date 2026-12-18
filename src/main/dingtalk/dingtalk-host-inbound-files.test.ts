import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import type { Bot, BotDingTalk } from '../../shared/bot-types'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type {
  ConnectorStartInput,
  ConversationKey
} from '../external-conversations/external-conversation-types'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { agentSessionAttachmentStoreRoot } from '../native-chat/agent-session-attachments/agent-session-attachment-references'
import { DingTalkHostService } from './dingtalk-host-service'
import { DingTalkOpenApiClient } from './dingtalk-openapi-client'

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])

function parseDownloadCode(body: BodyInit | null | undefined): string {
  const parsed: unknown = JSON.parse(typeof body === 'string' ? body : '{}')
  return parsed &&
    typeof parsed === 'object' &&
    'downloadCode' in parsed &&
    typeof parsed.downloadCode === 'string'
    ? parsed.downloadCode
    : ''
}

function memorySecretStore(): SecretStore {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (text) =>
      Buffer.from(`k:${Buffer.from(text, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf) => Buffer.from(buf.toString('utf8').slice(2), 'base64').toString('utf8'),
    describeProtectionGap: () => null
  }
}

function makeBot(id: string, dingtalk: BotDingTalk): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture with fields read by DingTalkHostService.
  return {
    id,
    name: `Bot ${id}`,
    hostId: 'local',
    folder: `/tmp/${id}`,
    folderWorkspaceId: `ws-${id}`,
    agent: 'claude',
    members: [],
    dingtalk,
    slack: null,
    slackApps: [],
    linear: null,
    linearWorkspaces: [],
    github: null,
    google: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1
  } as unknown as Bot
}

describe('DingTalkHostService inbound file E2E and picture/text regression', () => {
  let root: string
  let store: AgentSessionAttachmentStore
  let wsServer: WebSocketServer
  let wsEndpoint: string
  let wsSockets: WebSocket[]
  let activeService: DingTalkHostService | null = null

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-dt-file-e2e-'))
    store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(root), {
      hasSession: () => true
    })
    setSecretStore(memorySecretStore())
    wsSockets = []
    wsServer = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await new Promise<void>((resolve) => wsServer.once('listening', resolve))
    const addr = wsServer.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind WS server')
    }
    wsEndpoint = `ws://127.0.0.1:${addr.port}/stream`
    wsServer.on('connection', (socket) => {
      wsSockets.push(socket)
    })
  })

  afterEach(async () => {
    if (activeService) {
      activeService.stop()
      await activeService.flushRoutes()
      activeService = null
    }
    _resetSecretStoreForTests()
    for (const socket of wsSockets) {
      socket.terminate()
    }
    await new Promise<void>((resolve) => wsServer.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  })

  it('acknowledges Stream callbacks synchronously, downloads .md/.json/.har/.pdf into AgentSessionAttachmentStore, degrades failures, and preserves text/picture behavior', async () => {
    const fileFixtures: Record<string, Buffer> = {
      'dc-md': Buffer.from('# 设计文档\n内容正常\n', 'utf8'),
      'dc-json': Buffer.from(JSON.stringify({ ok: true, count: 42 }), 'utf8'),
      'dc-har': Buffer.from('{"log":{"version":"1.2","entries":[]}}', 'utf8'),
      'dc-pdf': Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'utf8'),
      'dc-img': PNG_BYTES
    }

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.includes('/v1.0/gateway/connections/open')) {
        return new Response(JSON.stringify({ endpoint: wsEndpoint, ticket: 't-1' }))
      }
      if (url.includes('/v1.0/oauth2/accessToken')) {
        return new Response(JSON.stringify({ accessToken: 'tok-e2e', expireIn: 7200 }))
      }
      if (url.includes('/v1.0/robot/messageFiles/download')) {
        const downloadCode = parseDownloadCode(init?.body)
        if (downloadCode === 'dc-fail') {
          return new Response('upstream error', { status: 500 })
        }
        return new Response(
          JSON.stringify({
            downloadUrl: `https://files.dingtalk.test/${downloadCode}?Signature=sig_secret`
          })
        )
      }
      const code = new URL(url).pathname.slice(1)
      const bytes = fileFixtures[code]
      if (!bytes) {
        return new Response(null, { status: 404 })
      }
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { 'content-length': String(bytes.byteLength) }
      })
    }

    const api = new DingTalkOpenApiClient({ fetch: fetchImpl })
    const bots: Bot[] = [
      makeBot('bot-files', {
        clientId: 'cid-files',
        appName: '文件助手',
        accessMode: 'allowlist',
        ownerStaffId: 'staff-owner',
        connectedAt: 1
      })
    ]

    const startedInputs: ConnectorStartInput[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal seam stub capturing start inputs.
    const seamStub = {
      watch: () => () => {},
      start: async (
        _host: ExternalConversationHost,
        conversation: ConversationKey,
        _deliveryId: string,
        input: ConnectorStartInput
      ) => {
        startedInputs.push(input)
        return { conversation, initial: { outcome: 'accepted' as const } }
      }
    } as unknown as ExternalConversationSeam
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub ExternalConversationHost.
    const stubHost = {} as ExternalConversationHost

    const service = new DingTalkHostService({
      userDataPath: root,
      requireEncryption: true,
      botsEnabled: () => true,
      listBots: () => bots,
      updateBot: async () => bots[0]!,
      getSeam: () => seamStub,
      conversationHost: () => stubHost,
      notifyChanged: () => {},
      isFenced: () => false,
      api,
      createWebSocket: (url) => new WebSocket(url),
      storeAttachment: (name, bytes) => store.storeFile(name, bytes),
      storeAttachmentWith: (name, write) => store.storeWith(name, write),
      chunkDelayMs: 0
    })
    activeService = service

    await service.saveConfig({
      botId: 'bot-files',
      clientId: 'cid-files',
      clientSecret: 'sec-files',
      appName: '文件助手',
      accessMode: 'allowlist',
      ownerStaffId: 'staff-owner'
    })
    service.connect()
    await expect.poll(() => wsSockets.length).toBe(1)
    const socket = wsSockets[0]!

    const sendFrame = (msgId: string, body: Record<string, unknown>) =>
      new Promise<void>((resolve) => {
        socket.once('message', () => resolve())
        socket.send(
          JSON.stringify({
            type: 'CALLBACK',
            headers: { messageId: `frame-${msgId}`, topic: '/v1.0/im/bot/messages/get' },
            data: JSON.stringify({
              msgId,
              conversationType: '1',
              conversationId: 'cid_dm_1',
              senderStaffId: 'staff-owner',
              senderNick: '张三',
              robotCode: 'rc-e2e',
              ...body
            })
          })
        )
      })

    // 1. Send .md, .json, .har, .pdf files
    const samples = [
      { id: 'm-md', code: 'dc-md', name: 'readme.md' },
      { id: 'm-json', code: 'dc-json', name: 'config.json' },
      { id: 'm-har', code: 'dc-har', name: 'network trace.har' },
      { id: 'm-pdf', code: 'dc-pdf', name: 'spec.pdf' }
    ]
    for (const sample of samples) {
      await sendFrame(sample.id, {
        msgtype: 'file',
        content: { downloadCode: sample.code, fileName: sample.name }
      })
    }

    // 2. Send a failing file, a plain text message, and a picture message
    await sendFrame('m-fail', {
      msgtype: 'file',
      content: { downloadCode: 'dc-fail', fileName: 'broken.pdf' }
    })
    await sendFrame('m-text', {
      msgtype: 'text',
      text: { content: '纯文本消息零回归' }
    })
    await sendFrame('m-pic', {
      msgtype: 'picture',
      content: { downloadCode: 'dc-img' }
    })

    expect(startedInputs).toHaveLength(7)

    // Verify all 4 ordinary files download cleanly into AgentSessionAttachmentStore with exact bytes
    for (const [idx, sample] of samples.entries()) {
      const input = startedInputs[idx]!
      expect(input.dingtalkFiles).toEqual([
        { downloadCode: sample.code, robotCode: 'rc-e2e', fileName: sample.name }
      ])
      expect(input.dingtalkImages).toBeUndefined()
      const downloaded = await service.downloadAskerFiles({
        botId: 'bot-files',
        files: input.dingtalkFiles!,
        signal: new AbortController().signal
      })
      expect(downloaded).toHaveLength(1)
      expect(downloaded[0]?.status).toBe('stored')
      if (downloaded[0]?.status === 'stored') {
        expect(basename(downloaded[0].path)).toBe(sample.name)
        expect(await readFile(downloaded[0].path)).toEqual(fileFixtures[sample.code])
      }
    }

    // Verify failing file degrades without throwing
    const failedInput = startedInputs[4]!
    const degraded = await service.downloadAskerFiles({
      botId: 'bot-files',
      files: failedInput.dingtalkFiles!,
      signal: new AbortController().signal
    })
    expect(degraded).toEqual([{ status: 'failed', fileName: 'broken.pdf', reason: 'api_error' }])

    // Verify plain text message has neither dingtalkImages nor dingtalkFiles
    expect(startedInputs[5]?.prompt).toBe('纯文本消息零回归')
    expect(startedInputs[5]?.dingtalkFiles).toBeUndefined()
    expect(startedInputs[5]?.dingtalkImages).toBeUndefined()

    // Verify picture message keeps image download path intact
    const picInput = startedInputs[6]!
    expect(picInput.dingtalkFiles).toBeUndefined()
    expect(picInput.dingtalkImages).toEqual([{ downloadCode: 'dc-img', robotCode: 'rc-e2e' }])
    const picPaths = await service.downloadAskerImages({
      botId: 'bot-files',
      images: picInput.dingtalkImages!,
      signal: new AbortController().signal
    })
    expect(picPaths).toHaveLength(1)
    expect(await readFile(picPaths[0]!)).toEqual(PNG_BYTES)
  })
})
