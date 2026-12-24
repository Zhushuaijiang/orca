import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import type { Bot, BotDingTalk } from '../../shared/bot-types'
import { DINGTALK_MAX_FILE_BYTES } from '../../shared/dingtalk/dingtalk-connector-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { chatPaneKey } from '../external-conversations/external-conversation-chat'
import type { ChatNews } from '../external-conversations/external-conversation-chat'
import { ChatTurns } from '../external-conversations/external-conversation-chat-turns'
import type { EndedChatTurn } from '../external-conversations/external-conversation-ended-turn'
import {
  ConversationEvents,
  type ConversationEvent,
  type ConversationWatchListener,
  type ConversationWatchScope
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type {
  ConnectorStartInput,
  ConversationKey
} from '../external-conversations/external-conversation-types'
import { DingTalkHostService } from './dingtalk-host-service'
import { DingTalkOpenApiClient } from './dingtalk-openapi-client'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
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

function makeBot(id: string, dingtalk: BotDingTalk | null, members: Bot['members'] = []): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture with fields read by DingTalkHostService.
  return {
    id,
    name: `Bot ${id}`,
    hostId: 'local',
    folder: `/tmp/${id}`,
    folderWorkspaceId: `ws-${id}`,
    agent: 'claude',
    members,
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

type FetchCall = { url: string; method: string; bodyText: string; headers: Record<string, string> }

function makeMockFetch(endpoint: string): {
  fetchImpl: typeof fetch
  calls: FetchCall[]
  webhookFailNext: { value: boolean }
} {
  const calls: FetchCall[] = []
  const webhookFailNext = { value: false }
  const fetchImpl: typeof fetch = async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = init?.method ?? 'GET'
    const headers: Record<string, string> = {}
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => {
        headers[key.toLowerCase()] = value
      })
    }
    let bodyText = ''
    if (typeof init?.body === 'string') {
      bodyText = init.body
    } else if (init?.body instanceof FormData) {
      bodyText = '[FormData]'
    }
    calls.push({ url, method, bodyText, headers })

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
      if (webhookFailNext.value) {
        webhookFailNext.value = false
        return new Response('session expired', { status: 400 })
      }
      return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
    if (url.includes('/media/upload')) {
      return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', media_id: '@lADP_media_1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
    if (
      url.includes('/v1.0/robot/groupMessages/send') ||
      url.includes('/v1.0/robot/oToMessages/batchSend')
    ) {
      return new Response(JSON.stringify({ processQueryKey: 'pq-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }
  return { fetchImpl, calls, webhookFailNext }
}

describe('DingTalkHostService', () => {
  let root: string
  let wsServer: WebSocketServer
  let wsEndpoint: string
  let wsSockets: WebSocket[]
  let nextSocketWaiters: ((socket: WebSocket) => void)[]
  let activeService: DingTalkHostService | null = null

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-dt-host-'))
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

  it('delivers via sessionWebhook with @mention, keeps secrets off disk, falls back to OpenAPI, and prevents concurrent group cross-wiring', async () => {
    const now = 1_700_000_000_000
    const mock = makeMockFetch(wsEndpoint)
    const api = new DingTalkOpenApiClient({ fetch: mock.fetchImpl, now: () => now })

    let bots: Bot[] = [
      makeBot(
        'bot-1',
        {
          clientId: 'cid-group',
          appName: '研发助手',
          accessMode: 'allowlist',
          ownerStaffId: 'staff-a',
          connectedAt: now
        },
        [{ source: 'dingtalk', workspaceId: 'cid-group', id: 'staff-b', name: '李四' }]
      )
    ]

    const listeners: ConversationWatchListener[] = []
    const startedInputs: ConnectorStartInput[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ExternalConversationSeam stub exercising watch and start.
    const seamStub = {
      watch: (_host: ExternalConversationHost, listener: ConversationWatchListener) => {
        listeners.push(listener)
        return () => {}
      },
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

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub ExternalConversationHost passed to stubbed seam.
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
          if (!patch) {
            return b
          }
          return {
            ...b,
            ...(patch.dingtalk !== undefined ? { dingtalk: patch.dingtalk } : {}),
            ...(patch.addMembers ? { members: [...b.members, ...patch.addMembers] } : {})
          }
        })
        return bots.find((b) => b.id === botId)!
      },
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
      botId: 'bot-1',
      clientId: 'cid-group',
      clientSecret: 'sec-group',
      appName: '研发助手',
      accessMode: 'allowlist',
      ownerStaffId: 'staff-a'
    })
    service.connect()
    const socket = await waitNextSocket()

    // Concurrent asks from User A and User B in the SAME group
    const sendCb = (
      msgId: string,
      staffId: string,
      nick: string,
      webhook: string,
      text: string
    ) => {
      socket.send(
        JSON.stringify({
          type: 'CALLBACK',
          headers: { messageId: `frame-${msgId}`, topic: '/v1.0/im/bot/messages/get' },
          data: JSON.stringify({
            msgId,
            msgtype: 'text',
            conversationType: '2',
            conversationId: 'cid_grp_shared',
            conversationTitle: '研发群',
            senderStaffId: staffId,
            senderNick: nick,
            sessionWebhook: webhook,
            sessionWebhookExpiredTime: now + 3_600_000,
            text: { content: text }
          })
        })
      )
    }

    const ackedBoth = deferred<void>()
    let ackCount = 0
    socket.on('message', () => {
      ackCount += 1
      if (ackCount === 2) {
        ackedBoth.resolve()
      }
    })

    sendCb(
      'mA',
      'staff-a',
      '张三',
      'https://oapi.dingtalk.com/robot/sendBySession?session=HOOK_A',
      '问题A'
    )
    sendCb(
      'mB',
      'staff-b',
      '李四',
      'https://oapi.dingtalk.com/robot/sendBySession?session=HOOK_B',
      '问题B'
    )
    await ackedBoth.promise

    const externalId = 'dt:cid-group:group:cid_grp_shared'
    const key: ConversationKey = { source: 'dingtalk', externalId }

    // Bind distinct turnIds as turn-started arrives for delivery A and B
    for (const listener of listeners) {
      listener({
        kind: 'turn-started',
        conversation: key,
        worktreeId: 'wt-1',
        paneKey: 'chat:sess-dt-1',
        at: 101,
        deliveryId: 'dingtalk:mA'
      })
      listener({
        kind: 'turn-started',
        conversation: key,
        worktreeId: 'wt-1',
        paneKey: 'chat:sess-dt-1',
        at: 102,
        deliveryId: 'dingtalk:mB'
      })
    }

    // Deliver turn B first, then turn A — must NOT cross-wire webhooks or @mentions!
    for (const listener of listeners) {
      listener({
        kind: 'turn-ended',
        conversation: key,
        worktreeId: 'wt-1',
        paneKey: 'chat:sess-dt-1',
        turnId: 102,
        at: 102,
        origin: 'delivery',
        stopReason: 'success',
        lastAssistantMessage: '回答给李四'
      })
      listener({
        kind: 'turn-ended',
        conversation: key,
        worktreeId: 'wt-1',
        paneKey: 'chat:sess-dt-1',
        turnId: 101,
        at: 101,
        origin: 'delivery',
        stopReason: 'success',
        lastAssistantMessage: '回答给张三'
      })
    }

    // Wait for async outbound sends to finish
    await expect
      .poll(() => mock.calls.filter((c) => c.url.includes('sendBySession')).length)
      .toBe(2)

    const webhookCalls = mock.calls.filter((c) => c.url.includes('sendBySession'))
    const callB = webhookCalls.find((c) => c.url.includes('HOOK_B'))!
    const callA = webhookCalls.find((c) => c.url.includes('HOOK_A'))!
    expect(callB).toBeDefined()
    expect(callA).toBeDefined()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test verifies JSON payload sent to DingTalk sessionWebhook.
    const payloadB = JSON.parse(callB.bodyText) as {
      markdown: { text: string }
      at: { atUserIds: string[] }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test verifies JSON payload sent to DingTalk sessionWebhook.
    const payloadA = JSON.parse(callA.bodyText) as {
      markdown: { text: string }
      at: { atUserIds: string[] }
    }
    expect(payloadB.at.atUserIds).toEqual(['staff-b'])
    expect(payloadB.markdown.text).toContain('@staff-b')
    expect(payloadB.markdown.text).toContain('回答给李四')
    expect(payloadA.at.atUserIds).toEqual(['staff-a'])
    expect(payloadA.markdown.text).toContain('@staff-a')
    expect(payloadA.markdown.text).toContain('回答给张三')

    // Verify persisted routes on disk contain ZERO sessionWebhook or accessToken secrets!
    await service.flushRoutes()
    const routesFile = join(root, 'dingtalk-reply-routes.json')
    const diskText = await readFile(routesFile, 'utf8')
    expect(diskText).toContain('cid_grp_shared')
    expect(diskText).not.toContain('HOOK_A')
    expect(diskText).not.toContain('HOOK_B')
    expect(diskText).not.toContain('sessionWebhook')
    expect(diskText).not.toContain('tok-live-1')

    // Explicit reply() + OpenAPI fallback when sessionWebhook fails (verify msgParam is JSON string!)
    // Re-bind a fresh delivery slot for fallback test
    mock.webhookFailNext.value = true
    const replyRes = await service.reply({
      botId: 'bot-1',
      externalId,
      turnId: 101,
      replyId: 'post-fallback-1',
      text: 'OpenAPI 兜底回复'
    })
    expect(replyRes.status).toBe('posted')

    const openApiGroupCall = mock.calls.find((c) =>
      c.url.includes('/v1.0/robot/groupMessages/send')
    )!
    expect(openApiGroupCall).toBeDefined()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test verifies JSON payload sent to DingTalk OpenAPI groupMessages/send.
    const openApiBody = JSON.parse(openApiGroupCall.bodyText) as {
      msgKey: string
      msgParam: unknown
      openConversationId: string
    }
    expect(openApiBody.msgKey).toBe('sampleMarkdown')
    expect(typeof openApiBody.msgParam).toBe('string')
    const openApiParam: unknown =
      typeof openApiBody.msgParam === 'string' ? JSON.parse(openApiBody.msgParam) : null
    expect(openApiParam).toMatchObject({
      text: expect.stringContaining('OpenAPI 兜底回复')
    })
    // P2-2: OpenAPI groupMessages/send does not render @mentions, so raw @staffId must NOT be printed.
    const openApiText =
      openApiParam &&
      typeof openApiParam === 'object' &&
      'text' in openApiParam &&
      typeof openApiParam.text === 'string'
        ? openApiParam.text
        : ''
    expect(openApiText).not.toContain('@staff-a')
    expect(openApiText).not.toContain('@staff-b')

    // Quiet NO_REPLY turn end after explicit reply does NOT duplicate
    const beforeQuietCount = mock.calls.length
    for (const listener of listeners) {
      listener({
        kind: 'turn-ended',
        conversation: key,
        worktreeId: 'wt-1',
        paneKey: 'chat:sess-dt-1',
        turnId: 103,
        at: 103,
        origin: 'delivery',
        stopReason: 'success',
        lastAssistantMessage: 'NO_REPLY'
      })
    }
    await Promise.resolve()
    expect(mock.calls.length).toBe(beforeQuietCount)
  })

  it('enforces one-time upload slot token, <=20MB limit, and sessionId/botId ownership', async () => {
    const mock = makeMockFetch(wsEndpoint)
    const api = new DingTalkOpenApiClient({ fetch: mock.fetchImpl })
    const bot = makeBot('bot-up', {
      clientId: 'cid-up',
      appName: '文件助手',
      accessMode: 'allowlist',
      ownerStaffId: 'staff-1',
      connectedAt: 1
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub ExternalConversationHost for upload slot test.
    const stubHost = {} as ExternalConversationHost
    const service = new DingTalkHostService({
      userDataPath: root,
      requireEncryption: true,
      botsEnabled: () => true,
      listBots: () => [bot],
      updateBot: async () => bot,
      getSeam: () => null,
      conversationHost: () => stubHost,
      notifyChanged: () => {},
      isFenced: () => false,
      api,
      chunkDelayMs: 0
    })
    activeService = service

    await service.saveConfig({
      botId: 'bot-up',
      clientId: 'cid-up',
      clientSecret: 'sec-up',
      appName: '文件助手',
      accessMode: 'allowlist',
      ownerStaffId: 'staff-1'
    })

    // Reject >20MB at stage time
    await expect(
      service.stageUploadSlot({
        sessionId: 'sess-1',
        botId: 'bot-up',
        postId: 'p-huge',
        name: 'huge.zip',
        size: DINGTALK_MAX_FILE_BYTES + 1
      })
    ).rejects.toThrow('20 MB')

    // Valid stage
    const staged = await service.stageUploadSlot({
      sessionId: 'sess-1',
      botId: 'bot-up',
      postId: 'p-file-1',
      name: 'report.txt',
      size: 11
    })
    expect(staged.upload.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/upload\/[a-f0-9]{64}$/)

    // Upload bytes once -> 200 OK
    const uploadRes = await fetch(staged.upload.url, { method: 'POST', body: 'hello world' })
    expect(uploadRes.status).toBe(200)

    // Replay same one-time URL -> 404 rejected
    const replayRes = await fetch(staged.upload.url, { method: 'POST', body: 'hello world' })
    expect(replayRes.status).toBe(404)

    // Seed DM route via inbound callback before testing ownership & upload commit
    service.connect()
    const socket = await waitNextSocket()
    const acked = deferred<void>()
    socket.once('message', () => acked.resolve())
    socket.send(
      JSON.stringify({
        type: 'CALLBACK',
        headers: { messageId: 'f-dm-route', topic: '/v1.0/im/bot/messages/get' },
        data: JSON.stringify({
          msgId: 'm-dm-route',
          msgtype: 'text',
          conversationType: '1',
          conversationId: 'cid_dm_up',
          senderStaffId: 'staff-1',
          senderNick: '张三',
          text: { content: '发文件给我' }
        })
      })
    )
    await acked.promise

    // Cross-session ownership steal -> rejected!
    await expect(
      service.replyWithStagedFiles({
        sessionId: 'sess-OTHER',
        botId: 'bot-up',
        externalId: 'dt:cid-up:dm:staff-1',
        turnId: 1,
        postId: 'p-commit-bad',
        text: 'stolen',
        filePostIds: ['p-file-1']
      })
    ).rejects.toThrow('belongs to another session')

    // Legitimate owner consumes staged file & posts to DingTalk
    const okRes = await service.replyWithStagedFiles({
      sessionId: 'sess-1',
      botId: 'bot-up',
      externalId: 'dt:cid-up:dm:staff-1',
      turnId: 1,
      postId: 'p-commit-ok',
      text: '请查收报告',
      filePostIds: ['p-file-1']
    })
    expect(okRes.status).toBe('posted')
    expect(mock.calls.some((c) => c.url.includes('/media/upload'))).toBe(true)
    expect(mock.calls.some((c) => c.url.includes('/v1.0/robot/oToMessages/batchSend'))).toBe(true)
  })

  it('P0-4: resetCloudAccount does NOT abort in-flight DingTalk ChatTurns or drop local ConversationEvents watchers', async () => {
    const dtKey: ConversationKey = { source: 'dingtalk', externalId: 'dt:cid:dm:staff-1' }
    const cloudKey: ConversationKey = { source: 'slack', externalId: 'T1:C1:1.0:U1' }

    const dtPane = chatPaneKey('chat-dt')
    const cloudPane = chatPaneKey('chat-cloud')
    const dtLink: ExternalConversationLink = {
      ...dtKey,
      sessionId: 'chat-dt',
      agent: 'claude',
      paneKey: dtPane,
      bot: { kind: 'bot-chat', botId: 'bot-1' },
      createdAt: 1
    }
    const cloudLink: ExternalConversationLink = {
      ...cloudKey,
      sessionId: 'chat-cloud',
      agent: 'claude',
      paneKey: cloudPane,
      bot: { kind: 'bot-chat', botId: 'bot-1' },
      createdAt: 1
    }

    const dtReadGate = deferred<EndedChatTurn>()
    const cloudReadGate = deferred<EndedChatTurn>()
    const emitted: ConversationEvent[] = []

    const turns = new ChatTurns({
      setTimer: () => ({ cancel: () => {} }),
      now: () => 50,
      workerActivities: async () => null,
      linkedFor: (paneKey) =>
        paneKey === dtPane
          ? { link: dtLink, workspace: { worktreeId: 'wt-1', sshHostId: null } }
          : paneKey === cloudPane
            ? { link: cloudLink, workspace: { worktreeId: 'wt-1', sshHostId: null } }
            : null,
      emit: (event) => emitted.push(event),
      readHookRow: () => null,
      pendingPrompt: () => null,
      chatTurnOrigin: () => 'delivery',
      chatTurnDelivered: () => true,
      chatTurnDelivery: () => 'dingtalk:m1',
      chatTurnWaiting: () => false,
      runningTurnReported: () => false,
      workLinks: async () => [],
      promptsAudience: () => true,
      turnOpener: () => null,
      asyncQuestionOpener: () => null,
      keepAdoptedTurn: () => {}
    })

    // Start both a DingTalk turn-ended read AND a Slack cloud turn-ended read in flight
    const dtNews: ChatNews = {
      kind: 'turn-ended',
      sessionId: 'chat-dt',
      outcome: 'success',
      readTurn: () => dtReadGate.promise,
      at: 50
    }
    const cloudNews: ChatNews = {
      kind: 'turn-ended',
      sessionId: 'chat-cloud',
      outcome: 'success',
      readTurn: () => cloudReadGate.promise,
      at: 50
    }
    turns.news(dtNews)
    turns.news(cloudNews)

    // Simulate Orca Cloud sign-out / account switch reset: only cloud panes reset!
    turns.resetWhere((paneKey) => paneKey !== dtPane)

    // Now resolve both reads
    const sampleTurn: EndedChatTurn = {
      lastAssistantMessage: 'DingTalk reply survives cloud reset!',
      opener: null,
      stamps: []
    }
    dtReadGate.resolve(sampleTurn)
    cloudReadGate.resolve({ ...sampleTurn, lastAssistantMessage: 'Cloud reply should be dropped' })

    await expect.poll(() => emitted.some((e) => e.kind === 'turn-ended')).toBe(true)
    const ended = emitted.filter((e) => e.kind === 'turn-ended')
    expect(ended).toHaveLength(1)
    expect(ended[0]?.conversation).toEqual(dtKey)
    expect(ended[0]?.lastAssistantMessage).toBe('DingTalk reply survives cloud reset!')

    // Also verify ConversationEvents.resetCloud() keeps local listeners subscribed and working
    let releasedPaneSub = false
    let releasedChatSub = false
    const events = new ConversationEvents({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal deps for scope isolation test.
      store: {
        getRepos: () => [],
        getAllWorktreeMeta: () => ({}),
        getFolderWorkspaces: () => [{ id: 'ws-dt', externalConversations: [dtLink, cloudLink] }]
      } as never,
      readHookRow: () => null,
      onAgentPaneChange: () => () => {
        releasedPaneSub = true
      },
      pendingPrompt: () => null,
      promptStanding: () => 'unknown',
      onChatNews: () => () => {
        releasedChatSub = true
      },
      chatTurnOrigin: () => 'delivery',
      chatTurnDelivered: () => false,
      chatTurnDelivery: () => undefined,
      chatTurnWaiting: () => false,
      runningTurnReported: () => false,
      workLinks: async () => [],
      workerActivities: async () => null,
      promptsAudience: () => true,
      turnOpener: () => null,
      setTimer: () => ({ cancel: () => {} }),
      now: () => 50
    })

    const localSeen: unknown[] = []
    const cloudSeen: unknown[] = []
    const scopes: ConversationWatchScope[] = ['local', 'cloud']
    const unsubLocal = events.watch((e) => localSeen.push(e), { scope: scopes[0] })
    events.watch((e) => cloudSeen.push(e), { scope: scopes[1] })

    events.resetCloud()
    // Must NOT release host subscriptions while local watcher is active!
    expect(releasedPaneSub).toBe(false)
    expect(releasedChatSub).toBe(false)
    unsubLocal()
    expect(releasedPaneSub).toBe(true)
    expect(releasedChatSub).toBe(true)
  })

  it('rejects duplicate clientId across bots, stays silent on unauthorized senders, and cleans up on forgetBot', async () => {
    const mock = makeMockFetch(wsEndpoint)
    const api = new DingTalkOpenApiClient({ fetch: mock.fetchImpl })

    let bots: Bot[] = [
      makeBot('bot-a', {
        clientId: 'cid-shared',
        appName: 'Bot A',
        accessMode: 'allowlist',
        ownerStaffId: 'owner-a',
        connectedAt: 1
      }),
      makeBot('bot-b', null)
    ]

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub ExternalConversationHost for conflict/forget test.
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
          if (!patch) {
            return b
          }
          return {
            ...b,
            ...(patch.dingtalk !== undefined ? { dingtalk: patch.dingtalk } : {}),
            ...(patch.addMembers ? { members: [...b.members, ...patch.addMembers] } : {})
          }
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

    // Save bot-a credentials
    await service.saveConfig({
      botId: 'bot-a',
      clientId: 'cid-shared',
      clientSecret: 'sec-a',
      appName: 'Bot A',
      accessMode: 'allowlist',
      ownerStaffId: 'owner-a'
    })

    // Duplicate clientId on bot-b must be rejected
    await expect(
      service.saveConfig({
        botId: 'bot-b',
        clientId: 'cid-shared',
        clientSecret: 'sec-b',
        appName: 'Bot B',
        accessMode: 'allowlist'
      })
    ).rejects.toThrow('already bound to bot')

    // Connect bot-a and send unauthorized callback: must be 100% silent (zero outbound HTTP calls)
    service.connect()
    const socket = await waitNextSocket()
    const acked = deferred<void>()
    socket.once('message', () => acked.resolve())
    const callsBefore = mock.calls.length
    socket.send(
      JSON.stringify({
        type: 'CALLBACK',
        headers: { messageId: 'f-unauth', topic: '/v1.0/im/bot/messages/get' },
        data: JSON.stringify({
          msgId: 'm-unauth',
          msgtype: 'text',
          conversationType: '2',
          conversationId: 'cid_g1',
          conversationTitle: '测试群',
          senderStaffId: 'stranger-99',
          senderNick: '未授权用户',
          sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=NEVER_CALL',
          text: { content: '你好' }
        })
      })
    )
    await acked.promise
    expect(mock.calls.length).toBe(callsBefore)

    const view = service.stateForBot('bot-a')
    expect(view.recentUnauthorized).toHaveLength(1)
    expect(view.recentUnauthorized[0]?.staffId).toBe('stranger-99')

    // Owner approves sender -> added to members and removed from recentUnauthorized
    await service.approveSender({
      botId: 'bot-a',
      staffId: 'stranger-99',
      name: '未授权用户',
      role: 'member'
    })
    expect(service.stateForBot('bot-a').recentUnauthorized).toHaveLength(0)
    expect(bots.find((b) => b.id === 'bot-a')?.members.some((m) => m.id === 'stranger-99')).toBe(
      true
    )

    // forgetBot disconnects and removes credential file
    const credPath = join(root, 'dingtalk-credentials', 'bot-a.bin')
    await expect(stat(credPath)).resolves.toBeDefined()
    await service.forgetBot('bot-a')
    await expect(stat(credPath)).rejects.toThrow()
  })
})
