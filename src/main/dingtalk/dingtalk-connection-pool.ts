import type WebSocket from 'ws'
import type { Bot, BotDingTalk } from '../../shared/bot-types'
import type { DingTalkCredentialStore } from './dingtalk-credential-store'
import type { DingTalkOpenApiClient } from './dingtalk-openapi-client'
import { DingTalkStreamClient } from './dingtalk-stream-client'

export type BotConnectionEntry = {
  clientId: string
  credentialRevision: number
  client: DingTalkStreamClient
  lastConnectedAt?: number
}

export type DingTalkConnectionPoolDeps = {
  api: DingTalkOpenApiClient
  credentials: DingTalkCredentialStore
  botsEnabled: () => boolean
  isFenced: () => boolean
  listBots: () => readonly Bot[]
  ensureSeamWatch: () => void
  onCallback: (botId: string, payload: unknown) => void
  notifyChanged: () => void
  ua?: string
  createWebSocket?: (url: string) => WebSocket
  now: () => number
}

export class DingTalkConnectionPool {
  private readonly connections = new Map<string, BotConnectionEntry>()
  private readonly credentialRevisions = new Map<string, number>()
  private reconciling: Promise<void> | null = null
  private reconcileAgain = false

  constructor(private readonly deps: DingTalkConnectionPoolDeps) {}

  connectionOf(botId: string): BotConnectionEntry | undefined {
    return this.connections.get(botId)
  }

  bumpCredentialRevision(botId: string): void {
    this.credentialRevisions.set(botId, (this.credentialRevisions.get(botId) ?? 0) + 1)
  }

  forgetBot(botId: string): void {
    this.disconnect(botId)
    this.credentialRevisions.delete(botId)
  }

  resumeAll(): void {
    for (const entry of this.connections.values()) {
      entry.client.resume()
    }
  }

  disconnect(botId: string): void {
    const entry = this.connections.get(botId)
    if (!entry) {
      return
    }
    this.connections.delete(botId)
    entry.client.stop()
  }

  stopAll(): void {
    for (const entry of this.connections.values()) {
      entry.client.stop()
    }
    this.connections.clear()
  }

  async reconcile(): Promise<void> {
    if (this.reconciling) {
      this.reconcileAgain = true
      return this.reconciling
    }
    this.reconciling = (async () => {
      do {
        this.reconcileAgain = false
        await this.reconcileOnce()
      } while (this.reconcileAgain && !this.deps.isFenced())
    })().finally(() => {
      this.reconciling = null
    })
    return this.reconciling
  }

  private async reconcileOnce(): Promise<void> {
    if (this.deps.isFenced()) {
      this.stopAll()
      return
    }
    const desired = new Map<string, Bot & { dingtalk: BotDingTalk }>()
    if (this.deps.botsEnabled()) {
      for (const bot of this.deps.listBots()) {
        if (bot.dingtalk && !bot.paused && !bot.dingtalk.disconnected) {
          desired.set(bot.id, { ...bot, dingtalk: bot.dingtalk })
        }
      }
    }

    for (const botId of this.connections.keys()) {
      if (!desired.has(botId)) {
        this.disconnect(botId)
      }
    }

    if (desired.size > 0) {
      this.deps.ensureSeamWatch()
    }

    for (const [botId, bot] of desired) {
      const rev = this.credentialRevisions.get(botId) ?? 0
      const existing = this.connections.get(botId)
      if (
        existing &&
        existing.clientId === bot.dingtalk.clientId &&
        existing.credentialRevision === rev
      ) {
        continue
      }
      if (existing) {
        this.disconnect(botId)
      }
      const credentials = await this.deps.credentials.read(botId).catch((error: unknown) => {
        console.warn('[dingtalk] failed to read credentials for bot', botId, error)
        return null
      })
      if (!credentials || credentials.clientId !== bot.dingtalk.clientId || this.deps.isFenced()) {
        continue
      }
      const client = new DingTalkStreamClient({
        credentials,
        api: this.deps.api,
        ua: this.deps.ua,
        createWebSocket: this.deps.createWebSocket,
        now: this.deps.now,
        onCallback: (payload) => this.deps.onCallback(botId, payload),
        onStatusChange: (status) => {
          const entry = this.connections.get(botId)
          if (entry && status === 'connected') {
            entry.lastConnectedAt = this.deps.now()
          }
          this.deps.notifyChanged()
        }
      })
      this.connections.set(botId, {
        clientId: bot.dingtalk.clientId,
        credentialRevision: rev,
        client
      })
      client.start()
    }
  }
}
