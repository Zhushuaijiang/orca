import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import type { Bot, BotDingTalk } from '../../shared/bot-types'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import { DingTalkHostService } from './dingtalk-host-service'
import { DingTalkOpenApiClient } from './dingtalk-openapi-client'

function memorySecretStore(): SecretStore {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (text) =>
      Buffer.from(`k:${Buffer.from(text, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf) => Buffer.from(buf.toString('utf8').slice(2), 'base64').toString('utf8'),
    describeProtectionGap: () => null
  }
}

function makeBot(id: string, dingtalk: BotDingTalk | null): Bot {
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

type FetchCall = { url: string; method: string; bodyText: string }

function makeMockFetch(endpoint: string): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = init?.method ?? 'GET'
    const bodyText = typeof init?.body === 'string' ? init.body : ''
    calls.push({ url, method, bodyText })
    if (url.includes('/v1.0/gateway/connections/open')) {
      return new Response(JSON.stringify({ endpoint, ticket: 'stream-ticket-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
    if (url.includes('/v1.0/oauth2/accessToken')) {
      return new Response(JSON.stringify({ accessToken: 'tok-live-1', expireIn: 7200 }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
    if (url.includes('sendBySession')) {
      return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }
  return { fetchImpl, calls }
}

describe('DingTalkHostService lifecycle', () => {
  let root: string
  let wsServer: WebSocketServer
  let wsEndpoint: string
  let wsSockets: WebSocket[]
  let nextSocketWaiters: ((socket: WebSocket) => void)[]
  let activeService: DingTalkHostService | null = null

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-dt-life-'))
    setSecretStore(memorySecretStore())
    wsSockets = []
    nextSocketWaiters = []
    wsServer = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await new Promise<void>((resolve) => wsServer.once('listening', resolve))
    const addr = wsServer.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind WS server')
    }
    wsEndpoint = `ws://127.0.0.1:${addr.port}/stream`
    wsServer.on('connection', (socket) => {
      wsSockets.push(socket)
      const waiter = nextSocketWaiters.shift()
      if (waiter) {
        waiter(socket)
      }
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

  function waitNextSocket(): Promise<WebSocket> {
    const latest = wsSockets.at(-1)
    if (latest) {
      return Promise.resolve(latest)
    }
    return new Promise((resolve) => nextSocketWaiters.push(resolve))
  }

  it('P1-1: auto-releases chat_gone link, rebinds reply slot to :reopen, and retries seam.start once', async () => {
    const now = 1_700_000_000_000
    const mock = makeMockFetch(wsEndpoint)
    const api = new DingTalkOpenApiClient({ fetch: mock.fetchImpl, now: () => now })
    const bot = makeBot('bot-gone', {
      clientId: 'cid-gone',
      appName: '群助手',
      accessMode: 'allowlist',
      ownerStaffId: 'staff-owner',
      connectedAt: now
    })

    const listeners: ConversationWatchListener[] = []
    const startDeliveryIds: string[] = []
    const releasedKeys: ConversationKey[] = []
    let startCalls = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: seam stub testing chat_gone release + single reopen retry.
    const seamStub = {
      watch: (_host: ExternalConversationHost, listener: ConversationWatchListener) => {
        listeners.push(listener)
        return () => {}
      },
      goneChats: {
        release: (key: ConversationKey) => {
          releasedKeys.push(key)
        }
      },
      start: async (
        _host: ExternalConversationHost,
        conversation: ConversationKey,
        deliveryId: string
      ) => {
        startCalls += 1
        startDeliveryIds.push(deliveryId)
        return {
          conversation,
          initial:
            startCalls === 1
              ? { outcome: 'refused' as const, reason: 'chat_gone' as const }
              : { outcome: 'accepted' as const }
        }
      }
    } as unknown as ExternalConversationSeam

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub ExternalConversationHost.
    const stubHost = {} as ExternalConversationHost
    const service = new DingTalkHostService({
      userDataPath: root,
      requireEncryption: true,
      botsEnabled: () => true,
      listBots: () => [bot],
      updateBot: async () => bot,
      getSeam: () => seamStub,
      conversationHost: () => stubHost,
      notifyChanged: () => {},
      isFenced: () => false,
      api,
      createWebSocket: (url) => new WebSocket(url),
      now: () => now,
      chunkDelayMs: 0
    })
    activeService = service

    await service.saveConfig({
      botId: 'bot-gone',
      clientId: 'cid-gone',
      clientSecret: 'sec-gone',
      appName: '群助手',
      accessMode: 'allowlist',
      ownerStaffId: 'staff-owner'
    })
    service.connect()
    const socket = await waitNextSocket()

    socket.send(
      JSON.stringify({
        type: 'CALLBACK',
        headers: { messageId: 'f-gone', topic: '/v1.0/im/bot/messages/get' },
        data: JSON.stringify({
          msgId: 'm-gone',
          msgtype: 'text',
          conversationType: '2',
          conversationId: 'cid_grp_gone',
          conversationTitle: '重建群',
          senderStaffId: 'staff-owner',
          senderNick: '张三',
          sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=HOOK_GONE',
          sessionWebhookExpiredTime: now + 3_600_000,
          text: { content: '重开对话' }
        })
      })
    )

    await expect.poll(() => startDeliveryIds.length).toBe(2)
    expect(startDeliveryIds).toEqual(['dingtalk:m-gone', 'dingtalk:m-gone:reopen'])
    expect(releasedKeys).toEqual([
      { source: 'dingtalk', externalId: 'dt:cid-gone:group:cid_grp_gone' }
    ])

    const key: ConversationKey = {
      source: 'dingtalk',
      externalId: 'dt:cid-gone:group:cid_grp_gone'
    }
    for (const listener of listeners) {
      listener({
        kind: 'turn-started',
        conversation: key,
        worktreeId: 'wt-1',
        paneKey: 'chat:sess-reopen',
        at: 301,
        deliveryId: 'dingtalk:m-gone:reopen'
      })
      listener({
        kind: 'turn-ended',
        conversation: key,
        worktreeId: 'wt-1',
        paneKey: 'chat:sess-reopen',
        turnId: 301,
        at: 301,
        origin: 'delivery',
        stopReason: 'success',
        lastAssistantMessage: '已重建并回复'
      })
    }

    await expect.poll(() => mock.calls.some((c) => c.url.includes('HOOK_GONE'))).toBe(true)
  })

  it('P1-3: non-credential saveConfig keeps active Stream WebSocket alive, while rotating secret reconnects', async () => {
    const mock = makeMockFetch(wsEndpoint)
    const api = new DingTalkOpenApiClient({ fetch: mock.fetchImpl })
    let bots: Bot[] = [
      makeBot('bot-keep', {
        clientId: 'cid-keep',
        appName: '原名称',
        accessMode: 'allowlist',
        ownerStaffId: 'staff-1',
        connectedAt: 1
      })
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub ExternalConversationHost.
    const stubHost = {} as ExternalConversationHost
    const service = new DingTalkHostService({
      userDataPath: root,
      requireEncryption: true,
      botsEnabled: () => true,
      listBots: () => bots,
      updateBot: async (botId, edit) => {
        bots = bots.map((b) => {
          if (b.id !== botId) {
            return b
          }
          const patch = edit(b)
          return patch?.dingtalk !== undefined ? { ...b, dingtalk: patch.dingtalk } : b
        })
        return bots.find((b) => b.id === botId)!
      },
      getSeam: () => null,
      conversationHost: () => stubHost,
      notifyChanged: () => {},
      isFenced: () => false,
      api,
      createWebSocket: (url) => new WebSocket(url),
      chunkDelayMs: 0
    })
    activeService = service

    await service.saveConfig({
      botId: 'bot-keep',
      clientId: 'cid-keep',
      clientSecret: 'sec-v1',
      appName: '原名称',
      accessMode: 'allowlist',
      ownerStaffId: 'staff-1'
    })
    service.connect()
    const firstSocket = await waitNextSocket()
    await expect.poll(() => service.stateForBot('bot-keep').status).toBe('connected')
    expect(wsSockets).toHaveLength(1)

    await service.saveConfig({
      botId: 'bot-keep',
      clientId: 'cid-keep',
      appName: '新名称',
      accessMode: 'allowlist',
      ownerStaffId: 'staff-1',
      allowedGroupIds: ['cid_grp_allow_1']
    })
    expect(wsSockets).toHaveLength(1)
    expect(firstSocket.readyState).toBe(WebSocket.OPEN)

    await service.saveConfig({
      botId: 'bot-keep',
      clientId: 'cid-keep',
      clientSecret: 'sec-v2',
      appName: '新名称',
      accessMode: 'allowlist',
      ownerStaffId: 'staff-1',
      allowedGroupIds: ['cid_grp_allow_1']
    })
    await expect.poll(() => wsSockets.length).toBe(2)
  })
})
