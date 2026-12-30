import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import type { DingTalkConnectionStatus } from '../../shared/dingtalk/dingtalk-connector-types'
import { DingTalkOpenApiClient } from './dingtalk-openapi-client'
import { DingTalkStreamClient } from './dingtalk-stream-client'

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

async function startWsServer(): Promise<{
  server: WebSocketServer
  endpoint: string
  sockets: WebSocket[]
  nextConnection: () => Promise<WebSocket>
  close: () => Promise<void>
}> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind local WebSocketServer')
  }
  const sockets: WebSocket[] = []
  const waiters: ((socket: WebSocket) => void)[] = []
  server.on('connection', (socket) => {
    sockets.push(socket)
    const next = waiters.shift()
    if (next) {
      next(socket)
    }
  })
  return {
    server,
    endpoint: `ws://127.0.0.1:${addr.port}/stream`,
    sockets,
    nextConnection: () =>
      new Promise<WebSocket>((resolve) => {
        waiters.push(resolve)
      }),
    close: async () => {
      for (const socket of sockets) {
        socket.terminate()
      }
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

class FakeStreamSocket extends EventEmitter {
  readyState: number = WebSocket.CONNECTING
  pingCount = 0
  terminated = false
  ping(_data?: unknown, _mask?: unknown, cb?: (err?: Error) => void): void {
    this.pingCount += 1
    cb?.()
  }
  send(_data: unknown, cb?: (err?: Error) => void): void {
    cb?.()
  }
  close(): void {
    this.readyState = WebSocket.CLOSED
  }
  terminate(): void {
    this.terminated = true
    this.readyState = WebSocket.CLOSED
  }
}

describe('DingTalkStreamClient', () => {
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('echoes SYSTEM/ping opaque, runs synchronous onCallback BEFORE ACK, and dedupes msgId', async () => {
    const ws = await startWsServer()
    cleanups.push(ws.close)

    const events: string[] = []
    const statuses: DingTalkConnectionStatus[] = []
    const pingAck = deferred<Record<string, unknown>>()
    const cbAck1 = deferred<Record<string, unknown>>()
    const cbAck2 = deferred<Record<string, unknown>>()
    const connected = ws.nextConnection()

    const api = new DingTalkOpenApiClient({
      fetch: async () =>
        new Response(JSON.stringify({ endpoint: ws.endpoint, ticket: 'ticket-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    })

    let callbackCount = 0
    const client = new DingTalkStreamClient({
      credentials: { clientId: 'cid-1', clientSecret: 'sec-1' },
      api,
      createWebSocket: (url) => new WebSocket(url),
      onCallback: (payload) => {
        callbackCount += 1
        const msgId =
          payload &&
          typeof payload === 'object' &&
          'msgId' in payload &&
          typeof payload.msgId === 'string'
            ? payload.msgId
            : ''
        events.push(`callback:${msgId}`)
      },
      onStatusChange: (status) => {
        statuses.push(status)
      }
    })
    cleanups.push(() => client.stop())

    client.start()
    const serverSocket = await connected

    const receivedAcks: Record<string, unknown>[] = []
    serverSocket.on('message', (raw) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects JSON ACK frame emitted by DingTalkStreamClient.
      const parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
      receivedAcks.push(parsed)
      const headers = parsed.headers
      const msgId =
        headers &&
        typeof headers === 'object' &&
        'messageId' in headers &&
        typeof headers.messageId === 'string'
          ? headers.messageId
          : undefined
      if (msgId === 'ping-1') {
        pingAck.resolve(parsed)
      } else if (msgId === 'cb-1') {
        events.push('ack:cb-1')
        cbAck1.resolve(parsed)
      } else if (msgId === 'cb-dup') {
        events.push('ack:cb-dup')
        cbAck2.resolve(parsed)
      }
    })

    serverSocket.send(
      JSON.stringify({
        type: 'SYSTEM',
        headers: { messageId: 'ping-1', topic: 'ping' },
        data: JSON.stringify({ opaque: 'opaque-xyz-99' })
      })
    )
    const ackPing = await pingAck.promise
    expect(ackPing.code).toBe(200)
    expect(typeof ackPing.data === 'string' ? JSON.parse(ackPing.data) : null).toEqual({
      opaque: 'opaque-xyz-99'
    })

    // Send first callback
    serverSocket.send(
      JSON.stringify({
        type: 'CALLBACK',
        headers: { messageId: 'cb-1', topic: '/v1.0/im/bot/messages/get' },
        data: JSON.stringify({ msgId: 'msg-unique-1', text: { content: 'hi' } })
      })
    )
    const ack1 = await cbAck1.promise
    expect(ack1.code).toBe(200)

    // Send duplicate msgId with new frame messageId
    serverSocket.send(
      JSON.stringify({
        type: 'CALLBACK',
        headers: { messageId: 'cb-dup', topic: '/v1.0/im/bot/messages/get' },
        data: JSON.stringify({ msgId: 'msg-unique-1', text: { content: 'hi' } })
      })
    )
    const ack2 = await cbAck2.promise
    expect(ack2.code).toBe(200)

    expect(callbackCount).toBe(1)
    expect(events).toEqual(['callback:msg-unique-1', 'ack:cb-1', 'ack:cb-dup'])
    expect(statuses).toContain('connected')
  })

  it('reconnects with a fresh ticket when receiving SYSTEM/disconnect', async () => {
    const ws = await startWsServer()
    cleanups.push(ws.close)

    let openCalls = 0
    const api = new DingTalkOpenApiClient({
      fetch: async () => {
        openCalls += 1
        return new Response(
          JSON.stringify({ endpoint: ws.endpoint, ticket: `ticket-${openCalls}` }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })

    const firstConn = ws.nextConnection()
    const client = new DingTalkStreamClient({
      credentials: { clientId: 'cid-2', clientSecret: 'sec-2' },
      api,
      createWebSocket: (url) => new WebSocket(url),
      backoffBaseMs: 20,
      backoffMaxMs: 50,
      onCallback: () => {}
    })
    cleanups.push(() => client.stop())

    client.start()
    const sock1 = await firstConn
    const secondConn = ws.nextConnection()

    sock1.send(
      JSON.stringify({
        type: 'SYSTEM',
        headers: { messageId: 'disc-1', topic: 'disconnect' },
        data: '{}'
      })
    )

    const sock2 = await secondConn
    expect(sock2).not.toBe(sock1)
    expect(openCalls).toBe(2)
  })

  it('stops retrying on 401 auth_failed circuit breaker', async () => {
    let openCalls = 0
    const failed = deferred<DingTalkConnectionStatus>()

    const api = new DingTalkOpenApiClient({
      fetch: async () => {
        openCalls += 1
        return new Response(JSON.stringify({ code: 'InvalidAuthentication' }), {
          status: 401,
          headers: { 'content-type': 'application/json' }
        })
      }
    })

    const client = new DingTalkStreamClient({
      credentials: { clientId: 'cid-bad', clientSecret: 'sec-bad' },
      api,
      backoffBaseMs: 10,
      backoffMaxMs: 20,
      onCallback: () => {},
      onStatusChange: (status) => {
        if (status === 'auth_failed') {
          failed.resolve(status)
        }
      }
    })
    cleanups.push(() => client.stop())

    client.start()
    expect(await failed.promise).toBe('auth_failed')
    expect(openCalls).toBe(1)
    expect(client.status).toBe('auth_failed')
  })

  it('starts watchdog on open, probes a silent zombie socket, and reconnects when pong times out', async () => {
    const sockets: FakeStreamSocket[] = []
    let openCalls = 0
    const reconnected = deferred<FakeStreamSocket>()
    const api = new DingTalkOpenApiClient({
      fetch: async () => {
        openCalls += 1
        return new Response(
          JSON.stringify({ endpoint: 'wss://dt.example/stream', ticket: `t-${openCalls}` }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })

    const client = new DingTalkStreamClient({
      credentials: { clientId: 'cid-zombie', clientSecret: 'sec-zombie' },
      api,
      watchdogIntervalMs: 25,
      idleTimeoutMs: 60,
      pingTimeoutMs: 40,
      backoffBaseMs: 20,
      backoffMaxMs: 40,
      createWebSocket: () => {
        const fake = new FakeStreamSocket()
        sockets.push(fake)
        queueMicrotask(() => {
          fake.readyState = WebSocket.OPEN
          fake.emit('open')
          if (sockets.length === 2) {
            reconnected.resolve(fake)
          }
        })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake WebSocket exercising ping timeout without OS TCP stalls.
        return fake as unknown as WebSocket
      },
      onCallback: () => {}
    })
    cleanups.push(() => client.stop())

    client.start()
    const secondSocket = await reconnected.promise
    expect(openCalls).toBe(2)
    expect(sockets[0].pingCount).toBeGreaterThanOrEqual(1)
    expect(sockets[0].terminated).toBe(true)
    expect(secondSocket.readyState).toBe(WebSocket.OPEN)
    expect(client.status).toBe('connected')
  })

  it('resume() probes a half-open socket without advancing lastFrameAt and reconnects when pong times out', async () => {
    const sockets: FakeStreamSocket[] = []
    let openCalls = 0
    const firstOpened = deferred<FakeStreamSocket>()
    const secondOpened = deferred<FakeStreamSocket>()
    const api = new DingTalkOpenApiClient({
      fetch: async () => {
        openCalls += 1
        return new Response(
          JSON.stringify({ endpoint: 'wss://dt.example/stream', ticket: `r-${openCalls}` }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })

    const client = new DingTalkStreamClient({
      credentials: { clientId: 'cid-resume', clientSecret: 'sec-resume' },
      api,
      watchdogIntervalMs: 10_000,
      idleTimeoutMs: 60_000,
      pingTimeoutMs: 40,
      backoffBaseMs: 20,
      backoffMaxMs: 40,
      createWebSocket: () => {
        const fake = new FakeStreamSocket()
        sockets.push(fake)
        queueMicrotask(() => {
          fake.readyState = WebSocket.OPEN
          fake.emit('open')
          if (sockets.length === 1) {
            firstOpened.resolve(fake)
          } else if (sockets.length === 2) {
            secondOpened.resolve(fake)
          }
        })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake WebSocket exercising OS resume probe timeout.
        return fake as unknown as WebSocket
      },
      onCallback: () => {}
    })
    cleanups.push(() => client.stop())

    client.start()
    const first = await firstOpened.promise
    client.resume()
    expect(first.pingCount).toBe(1)

    const second = await secondOpened.promise
    expect(first.terminated).toBe(true)
    expect(openCalls).toBe(2)
    expect(second.readyState).toBe(WebSocket.OPEN)
  })

  it('aborts a stalled CONNECTING handshake after handshakeTimeoutMs and reconnects', async () => {
    const sockets: FakeStreamSocket[] = []
    let openCalls = 0
    const secondOpened = deferred<FakeStreamSocket>()
    const api = new DingTalkOpenApiClient({
      fetch: async () => {
        openCalls += 1
        return new Response(
          JSON.stringify({ endpoint: 'wss://dt.example/stream', ticket: `hs-${openCalls}` }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })

    const client = new DingTalkStreamClient({
      credentials: { clientId: 'cid-hs', clientSecret: 'sec-hs' },
      api,
      handshakeTimeoutMs: 40,
      backoffBaseMs: 20,
      backoffMaxMs: 40,
      createWebSocket: () => {
        const fake = new FakeStreamSocket()
        sockets.push(fake)
        if (sockets.length === 2) {
          queueMicrotask(() => {
            fake.readyState = WebSocket.OPEN
            fake.emit('open')
            secondOpened.resolve(fake)
          })
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake WebSocket exercising stalled CONNECTING timeout.
        return fake as unknown as WebSocket
      },
      onCallback: () => {}
    })
    cleanups.push(() => client.stop())

    client.start()
    const second = await secondOpened.promise
    expect(sockets[0].terminated).toBe(true)
    expect(openCalls).toBe(2)
    expect(second.readyState).toBe(WebSocket.OPEN)
  })
})
