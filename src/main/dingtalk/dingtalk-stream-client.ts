import type WebSocket from 'ws'
import { createEnvProxiedWebSocket } from '../../shared/network/websocket/env-proxy-websocket-agent'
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
const WATCHDOG_INTERVAL_MS = 30_000
const IDLE_TIMEOUT_MS = 90_000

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
  watchdogIntervalMs?: number
  idleTimeoutMs?: number
}

export class DingTalkStreamClient {
  private socket: WebSocket | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null
  private abortController: AbortController | null = null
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
  private readonly watchdogIntervalMs: number
  private readonly idleTimeoutMs: number

  constructor(private readonly options: DingTalkStreamClientOptions) {
    this.now = options.now ?? Date.now
    this.random = options.random ?? Math.random
    this.createWs = options.createWebSocket ?? ((url) => createEnvProxiedWebSocket(url))
    this.backoffBaseMs = options.backoffBaseMs ?? INITIAL_BACKOFF_MS
    this.backoffMaxMs = options.backoffMaxMs ?? MAX_BACKOFF_MS
    this.watchdogIntervalMs = options.watchdogIntervalMs ?? WATCHDOG_INTERVAL_MS
    this.idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS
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
    this.abortController = new AbortController()
    this.startWatchdog()
    void this.connectOnce(false)
  }

  stop(): void {
    this.running = false
    this.clearReconnectTimer()
    this.stopWatchdog()
    this.abortController?.abort()
    this.abortController = null
    this.closeSocket()
    this.setStatus('disconnected')
  }

  /** Triggered after OS wake from sleep: resets backoff and probes/reconnects immediately. */
  resume(): void {
    if (!this.running || this.statusValue === 'auth_failed') {
      return
    }
    this.backoffAttempt = 0
    if (this.socket && this.socket.readyState === 1) {
      this.lastFrameAt = this.now()
      try {
        this.socket.ping()
      } catch {
        this.closeSocket()
        void this.connectOnce(true)
      }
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
    this.setStatus(reconnecting ? 'reconnecting' : 'connecting')
    const signal = this.abortController?.signal
    let endpointInfo: { endpoint: string; ticket: string }
    try {
      endpointInfo = await this.options.api.openStreamConnection(this.options.credentials, {
        ua: this.options.ua,
        signal
      })
    } catch (error) {
      if (!this.running || signal?.aborted) {
        return
      }
      if (error instanceof DingTalkApiError && error.code === 'auth_failed') {
        this.running = false
        this.stopWatchdog()
        this.setStatus('auth_failed', error.message)
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      this.setStatus('reconnecting', message)
      this.scheduleReconnect()
      return
    }
    if (!this.running || signal?.aborted) {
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
    this.attachSocket(ws)
  }

  private attachSocket(ws: WebSocket): void {
    this.socket = ws
    ws.on('open', () => {
      if (this.socket !== ws || !this.running) {
        ws.close()
        return
      }
      this.backoffAttempt = 0
      this.lastFrameAt = this.now()
      this.setStatus('connected')
    })
    ws.on('pong', () => {
      if (this.socket === ws) {
        this.lastFrameAt = this.now()
      }
    })
    ws.on('message', (raw) => {
      if (this.socket !== ws || !this.running) {
        return
      }
      this.lastFrameAt = this.now()
      this.handleRawFrame(ws, typeof raw === 'string' ? raw : raw.toString('utf-8'))
    })
    ws.on('error', (error) => {
      if (this.socket === ws && this.running) {
        this.setStatus('reconnecting', error.message)
      }
    })
    ws.on('close', () => {
      if (this.socket !== ws) {
        return
      }
      this.socket = null
      if (this.running) {
        this.setStatus('reconnecting')
        this.scheduleReconnect()
      }
    })
  }

  private handleRawFrame(ws: WebSocket, raw: string): void {
    dispatchDingTalkStreamFrame(raw, {
      dedupe: this.dedupe,
      sendAck: (messageId, data) => this.sendAck(ws, messageId, data),
      onDisconnect: () => {
        this.closeSocket()
        if (this.running) {
          this.setStatus('reconnecting')
          this.scheduleReconnect(DISCONNECT_RECONNECT_MS)
        }
      },
      onCallback: (payload) => this.options.onCallback(payload)
    })
  }

  private sendAck(ws: WebSocket, messageId: string, data: string): void {
    if (ws.readyState !== 1) {
      return
    }
    try {
      ws.send(buildStreamAck(messageId, data))
    } catch {
      // Connection closing; reconnect loop handles recovery.
    }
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

  private startWatchdog(): void {
    this.stopWatchdog()
    const schedule = (): void => {
      if (!this.running || !this.socket || this.socket.readyState !== 1) {
        this.watchdogTimer = null
        return
      }
      this.watchdogTimer = setTimeout(() => {
        this.watchdogTimer = null
        if (!this.running || !this.socket || this.socket.readyState !== 1) {
          return
        }
        const idleMs = this.now() - this.lastFrameAt
        if (idleMs > this.idleTimeoutMs) {
          this.socket.terminate()
          return
        }
        if (idleMs > this.idleTimeoutMs / 2) {
          try {
            this.socket.ping()
          } catch {
            this.socket.terminate()
            return
          }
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

  private closeSocket(): void {
    const ws = this.socket
    this.socket = null
    if (!ws) {
      return
    }
    ws.removeAllListeners()
    ws.on('error', () => {})
    try {
      if (ws.readyState === 0) {
        ws.terminate()
      } else {
        ws.close()
      }
    } catch {
      try {
        ws.terminate()
      } catch {
        // Ignore already-closed socket.
      }
    }
  }
}
