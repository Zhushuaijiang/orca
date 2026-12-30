import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'
import { quietSeamDeps } from '../external-conversations/external-conversation-seam-deps.test-fixture'
import { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { asLocalBridge } from '../external-conversations/external-conversation-watch-audiences'
import { DingTalkApiError, DingTalkOpenApiClient } from './dingtalk-openapi-client'
import { DingTalkReplyContextStore } from './dingtalk-reply-context-store'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('P0-2: real ExternalConversationSeam resetCloudAccount isolation', () => {
  it('preserves an unlinked in-flight DingTalk first delivery across resetCloudAccount', async () => {
    const folderLinks: ExternalConversationLink[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal in-memory link store matching ExternalConversationLinkStore.
    const store = {
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorktreeMeta: () => undefined,
      getFolderWorkspaces: () => [{ id: 'ws-dt', externalConversations: folderLinks }],
      getFolderWorkspace: (id: string) =>
        id === 'ws-dt' ? { id: 'ws-dt', externalConversations: folderLinks } : undefined,
      setWorktreeMeta: () => {},
      updateFolderWorkspace: (
        _id: string,
        patch: { externalConversations?: ExternalConversationLink[] }
      ) => {
        if (patch.externalConversations) {
          folderLinks.splice(0, folderLinks.length, ...patch.externalConversations)
        }
      }
    } as unknown as ExternalConversationLinkStore

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pass-through DeliveryReceipts stub for real seam start flow.
    const receipts = {
      run: async (
        _key: unknown,
        _id: unknown,
        _op: unknown,
        _args: unknown,
        fn: () => Promise<unknown>
      ) => await fn()
    } as unknown as DeliveryReceipts

    const seam = new ExternalConversationSeam(quietSeamDeps({ store, receipts }))

    const sendEntered = deferred<void>()
    const allowSendFinish = deferred<void>()
    const completionHolder: { emit: ((event: unknown) => void) | null } = { emit: null }

    const fakeChat = {
      send: async () => {
        sendEntered.resolve()
        await allowSendFinish.promise
        return {
          ok: true,
          value: { clientMessageId: 'cm-1', submission: { dispatchState: 'dispatched' } }
        }
      },
      conversation: async () => ({
        journal: { queuedMessages: { returned: async () => [] } }
      }),
      publishedWork: () => null,
      subscribeTurnCompletions: (sub: { emit: (event: unknown) => void }) => {
        completionHolder.emit = sub.emit
        return () => {
          completionHolder.emit = null
        }
      },
      deps: {
        store: {
          getConversation: (id: string) => (id === 'dt-sess-1' ? { currentFence: 1 } : null)
        }
      },
      journalReads: async () => ({
        operationWindow: async () => ({
          snapshot: {
            cursor: { epoch: 1, sequence: 2 },
            submissions: [],
            items: [
              {
                itemId: 'msg-assistant-1',
                revision: 0,
                sequence: 2,
                observedAt: 500,
                body: {
                  kind: 'message',
                  role: 'assistant',
                  blocks: [{ type: 'text', text: 'survived-unlinked-reset' }]
                }
              }
            ]
          }
        }),
        item: async () => null
      })
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ExternalConversationHost for real seam test.
    const host = {
      chat: {
        current: () => fakeChat,
        ensure: async () => fakeChat,
        onChanged: () => () => {}
      },
      bots: {
        refusal: () => null,
        open: async () => ({
          worktreeId: 'folder:ws-dt',
          sessionId: 'dt-sess-1',
          agent: 'claude' as const
        }),
        workLinks: async () => []
      }
    } as unknown as ExternalConversationHost

    const localEvents: (ConversationSnapshot | ConversationEvent)[] = []
    const cloudEvents: (ConversationSnapshot | ConversationEvent)[] = []
    seam.watch(asLocalBridge(host), (event) => localEvents.push(event), { scope: 'local' })
    seam.watch(host, (event) => cloudEvents.push(event), { scope: 'cloud' })

    const dtKey = { source: 'dingtalk' as const, externalId: 'dt:cid-1:dm:staff-1' }
    const startPromise = seam.start(host, dtKey, 'dingtalk:first-1', {
      agent: 'claude',
      target: { kind: 'bot', botId: 'bot-1' },
      prompt: '你好'
    })

    // Suspend BEFORE linkChat writes the store (links.length === 0!)
    await sendEntered.promise
    expect(folderLinks).toHaveLength(0)

    // Trigger Orca Cloud sign-out mid-flight
    seam.resetCloudAccount()

    // Delivery tracking for the unlinked DingTalk session MUST survive!
    expect(seam.deliveredTurn('dt-sess-1')).toBe(true)

    allowSendFinish.resolve()
    const started = await startPromise
    expect(started.initial).toEqual({ outcome: 'accepted' })
    expect(folderLinks).toHaveLength(1)

    const cloudCountBeforeEnd = cloudEvents.length
    // Emit turn completion through host turn-completion subscriber
    expect(completionHolder.emit).not.toBeNull()
    completionHolder.emit!({
      type: 'completion',
      completion: {
        sessionId: 'dt-sess-1',
        turnId: 'turn-1',
        outcome: 'success',
        completedAt: 500,
        journalCursor: { epoch: 1, sequence: 2 }
      }
    })

    await expect.poll(() => localEvents.some((e) => e.kind === 'turn-ended')).toBe(true)
    const dtEnd = localEvents.find((e) => e.kind === 'turn-ended')
    expect(dtEnd).toMatchObject({
      kind: 'turn-ended',
      conversation: dtKey,
      origin: 'delivery',
      lastAssistantMessage: 'survived-unlinked-reset'
    })
    // Cloud listener was dropped by resetCloudAccount
    expect(cloudEvents.length).toBe(cloudCountBeforeEnd)

    seam.dispose('connectors_disabled')
  })
})

describe('P2-1: DingTalkReplyContextStore FIFO & concurrent ambiguity safety', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-dt-ctx-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('uses FIFO for bindTurn without deliveryId and returns null when multiple unpaired slots are ambiguous', async () => {
    const store = new DingTalkReplyContextStore(root, () => 1_000)
    const externalId = 'dt:cid:group:grp-1'
    const baseRoute = {
      externalId,
      botId: 'bot-1',
      clientId: 'cid',
      robotCode: 'cid',
      conversationType: '2' as const,
      openConversationId: 'grp-1',
      lastSenderStaffId: 'staff-1',
      updatedAt: 1_000
    }
    store.recordInbound(baseRoute, {
      deliveryId: 'dingtalk:m1',
      senderStaffId: 'staff-1',
      sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=HOOK_1',
      sessionWebhookExpiredTime: 500_000,
      receivedAt: 1_000
    })
    store.recordInbound(
      { ...baseRoute, lastSenderStaffId: 'staff-2', updatedAt: 1_001 },
      {
        deliveryId: 'dingtalk:m2',
        senderStaffId: 'staff-2',
        sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=HOOK_2',
        sessionWebhookExpiredTime: 500_000,
        receivedAt: 1_001
      }
    )

    // 2 ambiguous unpaired slots -> resolveSlot MUST return null rather than cross-wiring to m2!
    expect(store.resolveSlot(externalId, null)).toBeNull()
    expect(store.resolveSlot(externalId, 999)).toBeNull()

    // bindTurn without deliveryId must pick FIFO (m1, NOT m2)
    store.bindTurn(externalId, 201)
    expect(store.resolveSlot(externalId, 201)?.deliveryId).toBe('dingtalk:m1')
    expect(store.resolveSlot(externalId, 201)?.senderStaffId).toBe('staff-1')

    // Now exactly 1 unpaired slot (m2) remains -> fallback safely resolves m2
    expect(store.resolveSlot(externalId, null)?.deliveryId).toBe('dingtalk:m2')
    await store.flush()
  })
})

describe('P2-3: DingTalkOpenApiClient webhook SSRF guard, redaction & testConnection cache isolation', () => {
  it('blocks non-HTTPS or non-dingtalk sessionWebhook URLs and redacts webhook secret on network failure', async () => {
    let fetchCount = 0
    const api = new DingTalkOpenApiClient({
      fetch: async (url) => {
        fetchCount += 1
        throw new Error(`ECONNRESET posting to ${String(url)}`)
      }
    })

    await expect(
      api.sendSessionWebhook('http://oapi.dingtalk.com/robot/sendBySession?session=SECRET', {
        msgtype: 'text',
        text: { content: 'hi' }
      })
    ).rejects.toThrow('Refused non-DingTalk or non-HTTPS')
    await expect(
      api.sendSessionWebhook('https://evil.example.com/robot/sendBySession?session=SECRET', {
        msgtype: 'text',
        text: { content: 'hi' }
      })
    ).rejects.toThrow('Refused non-DingTalk or non-HTTPS')
    expect(fetchCount).toBe(0)

    const validUrl = 'https://oapi.dingtalk.com/robot/sendBySession?session=TOP_SECRET_TOK'
    let caught: unknown
    try {
      await api.sendSessionWebhook(validUrl, { msgtype: 'text', text: { content: 'hi' } })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(DingTalkApiError)
    expect(caught instanceof Error ? caught.message : '').not.toContain('TOP_SECRET_TOK')
    expect(fetchCount).toBe(1)
  })

  it('testConnection bypasses tokenCache so wrong clientSecret still fails and does not poison cached token', async () => {
    let tokenFetches = 0
    const api = new DingTalkOpenApiClient({
      fetch: async (input, init) => {
        const url = String(input)
        if (url.includes('/v1.0/oauth2/accessToken')) {
          tokenFetches += 1
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: inspect JSON body in test stub.
          const body = JSON.parse(String(init?.body ?? '{}')) as { appSecret?: string }
          if (body.appSecret !== 'good-secret') {
            return new Response(JSON.stringify({ code: 'invalidClientSecret' }), { status: 400 })
          }
          return new Response(JSON.stringify({ accessToken: 'tok-valid', expireIn: 7200 }), {
            status: 200
          })
        }
        return new Response(JSON.stringify({ endpoint: 'wss://example', ticket: 't1' }), {
          status: 200
        })
      }
    })

    // Populate tokenCache with valid credentials
    expect(await api.getAccessToken({ clientId: 'cid-1', clientSecret: 'good-secret' })).toBe(
      'tok-valid'
    )
    expect(tokenFetches).toBe(1)

    // testConnection with WRONG secret for the SAME clientId MUST NOT reuse cached token
    const bad = await api.testConnection({ clientId: 'cid-1', clientSecret: 'wrong-secret' })
    expect(bad.ok).toBe(false)
    expect(bad.ok ? null : bad.code).toBe('auth_failed')
    expect(tokenFetches).toBe(2)

    // Existing valid cache entry stays intact
    expect(await api.getAccessToken({ clientId: 'cid-1', clientSecret: 'good-secret' })).toBe(
      'tok-valid'
    )
    expect(tokenFetches).toBe(2)
  })

  it('WatchAudiences treats dingtalk as a local source and keeps localBridge watch alive across dropCloud()', async () => {
    const { WatchAudiences } =
      await import('../external-conversations/external-conversation-watch-audiences')
    const audiences = new WatchAudiences(() => false)
    const key = { source: 'dingtalk' as const, externalId: 'dt:cid-1:group:grp-1' }
    expect(audiences.takes(key)).toBe(false)

    let stopped = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host stub verifying localBridge classification.
    const host = { localBridge: true } as unknown as ExternalConversationHost
    const unwatch = audiences.watch(
      host,
      () => {},
      () => () => {
        stopped = true
      }
    )

    expect(audiences.takes(key)).toBe(true)
    audiences.dropCloud()
    expect(stopped).toBe(false)
    expect(audiences.takes(key)).toBe(true)

    unwatch()
    expect(stopped).toBe(true)
    expect(audiences.takes(key)).toBe(false)
  })

  it('evicts stale cached accessToken on 401 and retries sendGroupMessage once with a fresh token', async () => {
    let tokenFetches = 0
    let sendCalls = 0
    const api = new DingTalkOpenApiClient({
      fetch: async (input, init) => {
        const url = String(input)
        if (url.includes('/v1.0/oauth2/accessToken')) {
          tokenFetches += 1
          return new Response(
            JSON.stringify({ accessToken: `tok-${tokenFetches}`, expireIn: 7200 }),
            { status: 200 }
          )
        }
        sendCalls += 1
        const headers = new Headers(init?.headers)
        if (headers.get('x-acs-dingtalk-access-token') === 'tok-1') {
          return new Response(JSON.stringify({ code: 'InvalidAuthentication' }), { status: 401 })
        }
        return new Response(JSON.stringify({ processQueryKey: 'ok-key' }), { status: 200 })
      }
    })

    const creds = { clientId: 'cid-retry', clientSecret: 'sec-retry' }
    expect(await api.getAccessToken(creds)).toBe('tok-1')

    const result = await api.sendGroupMessage(creds, {
      openConversationId: 'cid_grp',
      robotCode: 'cid-retry',
      msgKey: 'sampleMarkdown',
      msgParam: { title: 't', text: 'hello' }
    })
    expect(result.processQueryKey).toBe('ok-key')
    expect(tokenFetches).toBe(2)
    expect(sendCalls).toBe(2)
  })
})
