import WebSocket from 'ws'
import { createRoutedWebSocketAgentSelector } from '../network/websocket-proxy-route'
import type { DingTalkConnectionStatus } from '../../shared/dingtalk/dingtalk-connector-types'
import type { DingTalkCredentials } from './dingtalk-credential-store'
import { DingTalkApiError, type DingTalkOpenApiClient } from './dingtalk-openapi-client'
import { redactDingTalkSecrets } from './dingtalk-markdown-format'
import {
  buildStreamAck,
  DingTalkMsgIdDedupe,
  dispatchDingTalkStreamFrame
} from './dingtalk-stream-frames'

const INITIAL_BACKOFF_MS = 1_000
const MAX_BACKOFF_MS = 60_000
const DISCONNECT_RECONNECT_MS = 1_000
const HANDSHAKE_TIMEOUT_MS = 15_000
const WATCHDOG_INTERVAL_MS = 20_000
const IDLE_TIMEOUT_MS = 60_000
const PING_TIMEOUT_MS = 10_000

const noopErrorSink = (): void => undefined

export type DingTalkStreamClientOptions = {
  credentials: DingTalkCredentials
  api: DingTalkOpenApiClient
  /** Called synchronously before sending the Stream CALLBACK ACK so SQLite receipts commit first. */
  onCallback: (payload: unknown) => void
  onStatusChange?: (status: DingTalkConnectionStatus, error?: string) => void
  createWebSocket?: (url: string) => WebSocket
  ua?: string
  now?: () => number
  random?: () => number
  backoffBaseMs?: number
  backoffMaxMs?: number
  handshakeTimeoutMs?: number
  watchdogIntervalMs?: number
  idleTimeoutMs?: number
  pingTimeoutMs?: number
}

export class DingTalkStreamClient {
  private socket: WebSocket | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimeoutTimer: ReturnType<typeof setTimeout> | null = null
  private connectAbort: AbortController | null = null
  private readonly wsAgentFor = createRoutedWebSocketAgentSelector()
  private generation = 0
  private running = false
  private backoffAttempt = 0
  private lastFrameAt = 0
  private statusValue: DingTalkConnectionStatus = 'disconnected'
  private lastErrorValue: string | undefined
  private readonly dedupe: DingTalkMsgIdDedupe

  private readonly now: () => number
  private readonly random: () => number
  private readonly createWs: (url: string) => WebSocket
  private readonly backoffBaseMs: number
  private readonly backoffMaxMs: number
  private readonly handshakeTimeoutMs: number
  private readonly watchdogIntervalMs: number
  private readonly idleTimeoutMs: number
  private readonly pingTimeoutMs: number

  constructor(private readonly options: DingTalkStreamClientOptions) {
    this.now = options.now ?? Date.now
    this.random = options.random ?? Math.random
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS
    this.createWs =
      options.createWebSocket ??
      ((url) =>
        new WebSocket(url, {
          agent: this.wsAgentFor(url),
          perMessageDeflate: false,
          handshakeTimeout: this.handshakeTimeoutMs
        }))
    this.backoffBaseMs = options.backoffBaseMs ?? INITIAL_BACKOFF_MS
    this.backoffMaxMs = options.backoffMaxMs ?? MAX_BACKOFF_MS
    this.watchdogIntervalMs = options.watchdogIntervalMs ?? WATCHDOG_INTERVAL_MS
    this.idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS
    this.pingTimeoutMs = options.pingTimeoutMs ?? PING_TIMEOUT_MS
    this.dedupe = new DingTalkMsgIdDedupe(this.now)
  }

  get status(): DingTalkConnectionStatus {
    return this.statusValue
  }

  get lastError(): string | undefined {
    return this.lastErrorValue
  }

  start(): void {
    if (this.running) {
      return
    }
    this.running = true
    this.backoffAttempt = 0
    void this.connectOnce(false)
  }

  stop(): void {
    this.running = false
    this.generation += 1
    this.clearReconnectTimer()
    this.clearConnectionTimers()
    this.abortInFlightConnect()
    this.closeSocket()
    this.setStatus('disconnected')
  }

  /** Triggered after OS wake from sleep: resets backoff and probes/reconnects immediately. */
  resume(): void {
    if (!this.running || this.statusValue === 'auth_failed') {
      return
    }
    this.backoffAttempt = 0
    const ws = this.socket
    if (ws && ws.readyState === WebSocket.OPEN) {
      if (!this.watchdogTimer) {
        this.startWatchdog(ws, this.generation)
      }
      // Do not advance lastFrameAt on wake; require a real pong or inbound frame within pingTimeoutMs.
      this.sendPingProbe(ws, this.generation)
      return
    }
    this.clearReconnectTimer()
    void this.connectOnce(true)
  }

  private setStatus(next: DingTalkConnectionStatus, error?: string): void {
    const cleanError = error
      ? redactDingTalkSecrets(error, [this.options.credentials.clientSecret])
      : undefined
    if (this.statusValue === next && this.lastErrorValue === cleanError) {
      return
    }
    this.statusValue = next
    this.lastErrorValue = cleanError
    this.options.onStatusChange?.(next, cleanError)
  }

  private async connectOnce(reconnecting: boolean): Promise<void> {
    if (!this.running) {
      return
    }
    const gen = ++this.generation
    this.clearReconnectTimer()
    this.clearConnectionTimers()
    this.abortInFlightConnect()
    this.closeSocket()
    this.setStatus(reconnecting ? 'reconnecting' : 'connecting')

    const abort = new AbortController()
    this.connectAbort = abort
    let endpointInfo: { endpoint: string; ticket: string }
    try {
      endpointInfo = await this.options.api.openStreamConnection(this.options.credentials, {
        ua: this.options.ua,
        signal: abort.signal
      })
    } catch (error) {
      if (this.connectAbort === abort) {
        this.connectAbort = null
      }
      if (!this.running || gen !== this.generation || abort.signal.aborted) {
        return
      }
      if (error instanceof DingTalkApiError && error.code === 'auth_failed') {
        this.running = false
        this.clearConnectionTimers()
        this.setStatus('auth_failed', error.message)
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      this.setStatus('reconnecting', message)
      this.scheduleReconnect()
      return
    }
    if (this.connectAbort === abort) {
      this.connectAbort = null
    }
    if (!this.running || gen !== this.generation || abort.signal.aborted) {
      return
    }
    const separator = endpointInfo.endpoint.includes('?') ? '&' : '?'
    const wsUrl = `${endpointInfo.endpoint}${separator}ticket=${encodeURIComponent(endpointInfo.ticket)}`
    let ws: WebSocket
    try {
      ws = this.createWs(wsUrl)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.setStatus('reconnecting', message)
      this.scheduleReconnect()
      return
    }
    this.attachSocket(ws, gen)
    this.armHandshakeTimer(ws, gen)
  }

  private attachSocket(ws: WebSocket, gen: number): void {
    this.socket = ws
    const isCurrent = (): boolean => this.running && this.generation === gen && this.socket === ws

    ws.on('open', () => {
      if (!isCurrent()) {
        this.terminateDetachedSocket(ws)
        return
      }
      this.clearHandshakeTimer()
      this.backoffAttempt = 0
      this.lastFrameAt = this.now()
      this.setStatus('connected')
      this.startWatchdog(ws, gen)
    })
    ws.on('pong', () => {
      if (isCurrent()) {
        this.noteSocketAlive()
      }
    })
    ws.on('ping', () => {
      if (isCurrent()) {
        this.noteSocketAlive()
      }
    })
    ws.on('message', (raw) => {
      if (!isCurrent()) {
        return
      }
      this.noteSocketAlive()
      this.handleRawFrame(ws, gen, typeof raw === 'string' ? raw : raw.toString('utf-8'))
    })
    ws.on('error', (error) => {
      if (isCurrent()) {
        this.setStatus('reconnecting', error.message)
      }
    })
    ws.on('close', () => {
      if (this.generation !== gen || this.socket !== ws) {
        return
      }
      this.socket = null
      this.clearConnectionTimers()
      if (this.running) {
        this.setStatus('reconnecting')
        this.scheduleReconnect()
      }
    })
  }

  private noteSocketAlive(): void {
    this.lastFrameAt = this.now()
    this.clearPingTimeoutTimer()
  }

  private handleRawFrame(ws: WebSocket, gen: number, raw: string): void {
    dispatchDingTalkStreamFrame(raw, {
      dedupe: this.dedupe,
      sendAck: (messageId, data) => this.sendAck(ws, messageId, data),
      onDisconnect: () => {
        this.forceReconnect(ws, gen, undefined, DISCONNECT_RECONNECT_MS)
      },
      onCallback: (payload) => this.options.onCallback(payload)
    })
  }

  private sendAck(ws: WebSocket, messageId: string, data: string): void {
    if (ws.readyState !== WebSocket.OPEN) {
      return
    }
    try {
      ws.send(buildStreamAck(messageId, data), noopErrorSink)
    } catch {
      // Connection closing; reconnect loop handles recovery.
    }
  }

  private forceReconnect(
    ws: WebSocket,
    gen: number,
    error?: string,
    explicitDelayMs?: number
  ): void {
    if (this.generation !== gen || this.socket !== ws) {
      return
    }
    this.generation += 1
    this.clearConnectionTimers()
    this.closeSocket()
    if (!this.running) {
      return
    }
    this.setStatus('reconnecting', error)
    this.scheduleReconnect(explicitDelayMs)
  }

  private scheduleReconnect(explicitDelayMs?: number): void {
    if (!this.running || this.reconnectTimer !== null) {
      return
    }
    const base =
      explicitDelayMs ??
      Math.min(this.backoffMaxMs, this.backoffBaseMs * 2 ** Math.min(this.backoffAttempt, 10))
    if (explicitDelayMs === undefined) {
      this.backoffAttempt += 1
    }
    const delayMs = Math.max(50, Math.round(base * (0.8 + this.random() * 0.4)))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connectOnce(true)
    }, delayMs)
    this.reconnectTimer.unref?.()
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private armHandshakeTimer(ws: WebSocket, gen: number): void {
    this.clearHandshakeTimer()
    if (this.handshakeTimeoutMs <= 0) {
      return
    }
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null
      if (this.running && this.generation === gen && this.socket === ws) {
        this.forceReconnect(ws, gen, 'WebSocket handshake timed out')
      }
    }, this.handshakeTimeoutMs)
    this.handshakeTimer.unref?.()
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer !== null) {
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = null
    }
  }

  private sendPingProbe(ws: WebSocket, gen: number): void {
    if (!this.running || this.generation !== gen || this.socket !== ws) {
      return
    }
    if (this.pingTimeoutMs > 0 && this.pingTimeoutTimer === null) {
      this.pingTimeoutTimer = setTimeout(() => {
        this.pingTimeoutTimer = null
        if (this.running && this.generation === gen && this.socket === ws) {
          this.forceReconnect(ws, gen, 'Stream heartbeat timed out', DISCONNECT_RECONNECT_MS)
        }
      }, this.pingTimeoutMs)
      this.pingTimeoutTimer.unref?.()
    }
    try {
      ws.ping(undefined, undefined, (err) => {
        if (err && this.running && this.generation === gen && this.socket === ws) {
          this.forceReconnect(ws, gen, err.message, DISCONNECT_RECONNECT_MS)
        }
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.forceReconnect(ws, gen, message, DISCONNECT_RECONNECT_MS)
    }
  }

  private clearPingTimeoutTimer(): void {
    if (this.pingTimeoutTimer !== null) {
      clearTimeout(this.pingTimeoutTimer)
      this.pingTimeoutTimer = null
    }
  }

  private startWatchdog(ws: WebSocket, gen: number): void {
    this.stopWatchdog()
    const schedule = (): void => {
      if (
        !this.running ||
        this.generation !== gen ||
        this.socket !== ws ||
        ws.readyState !== WebSocket.OPEN
      ) {
        this.watchdogTimer = null
        return
      }
      this.watchdogTimer = setTimeout(() => {
        this.watchdogTimer = null
        if (
          !this.running ||
          this.generation !== gen ||
          this.socket !== ws ||
          ws.readyState !== WebSocket.OPEN
        ) {
          return
        }
        const idleMs = this.now() - this.lastFrameAt
        if (idleMs >= this.idleTimeoutMs) {
          this.forceReconnect(ws, gen, 'Stream connection idle timeout', DISCONNECT_RECONNECT_MS)
          return
        }
        if (idleMs >= this.idleTimeoutMs / 2) {
          this.sendPingProbe(ws, gen)
        }
        schedule()
      }, this.watchdogIntervalMs)
      this.watchdogTimer.unref?.()
    }
    schedule()
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearTimeout(this.watchdogTimer)
      this.watchdogTimer = null
    }
  }

  private clearConnectionTimers(): void {
    this.clearHandshakeTimer()
    this.stopWatchdog()
    this.clearPingTimeoutTimer()
  }

  private abortInFlightConnect(): void {
    if (this.connectAbort) {
      this.connectAbort.abort()
      this.connectAbort = null
    }
  }

  private terminateDetachedSocket(ws: WebSocket): void {
    ws.removeAllListeners()
    ws.on('error', noopErrorSink)
    try {
      ws.terminate()
    } catch {
      // Ignore already-closed socket.
    }
  }

  private closeSocket(): void {
    const ws = this.socket
    this.socket = null
    if (!ws) {
      return
    }
    this.terminateDetachedSocket(ws)
  }
}
