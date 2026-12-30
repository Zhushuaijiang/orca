import type WebSocket from 'ws'
import type { Bot, BotDingTalk } from '../../shared/bot-types'
import {
  maskDingTalkClientId,
  type BotDingTalkStateView,
  type DingTalkConnectionStatus,
  type DingTalkKnownGroup,
  type DingTalkTestResult
} from '../../shared/dingtalk/dingtalk-connector-types'
import type {
  BotDingTalkApproveSenderParams,
  BotDingTalkSaveParams,
  BotDingTalkTestParams
} from '../../shared/rpc-contract/bots-dingtalk-params'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { asLocalBridge } from '../external-conversations/external-conversation-watch-audiences'
import type {
  ConnectorInboundFile,
  DingTalkFileDownload,
  DingTalkImageDownload
} from '../external-conversations/external-conversation-types'
import { DingTalkConfigManager } from './dingtalk-config-manager'
import { DingTalkConnectionPool } from './dingtalk-connection-pool'
import { DingTalkCredentialStore } from './dingtalk-credential-store'
import type { DingTalkAttachmentStoreWith } from './dingtalk-inbound-files'
import { DingTalkInboundHandler } from './dingtalk-inbound-handler'
import { DingTalkOpenApiClient } from './dingtalk-openapi-client'
import { DingTalkOutboundSender } from './dingtalk-outbound-sender'
import { DingTalkReplyContextStore } from './dingtalk-reply-context-store'
import { DingTalkUploadSlotServer } from './dingtalk-upload-slot-server'

const CHUNK_SEND_DELAY_MS = 250

export type DingTalkHostServiceDeps = {
  userDataPath: string
  /** Desktop requires OS Keychain encryption; headless orcad allows private-ACL fallback. */
  requireEncryption: boolean
  ua?: string
  botsEnabled: () => boolean
  listBots: () => readonly Bot[]
  updateBot: (
    botId: string,
    edit: (bot: Bot) => {
      dingtalk?: BotDingTalk | null
      addMembers?: Bot['members']
    } | null
  ) => Promise<Bot>
  getSeam: () => ExternalConversationSeam | null
  conversationHost: () => ExternalConversationHost
  notifyChanged: () => void
  isFenced: () => boolean
  api?: DingTalkOpenApiClient
  createWebSocket?: (url: string) => WebSocket
  storeAttachment?: (name: string, bytes: Buffer) => Promise<string>
  storeAttachmentWith?: DingTalkAttachmentStoreWith
  now?: () => number
  chunkDelayMs?: number
}

export class DingTalkHostService {
  private readonly credentials: DingTalkCredentialStore
  private readonly api: DingTalkOpenApiClient
  private readonly replyContexts: DingTalkReplyContextStore
  private readonly uploadSlots: DingTalkUploadSlotServer
  private readonly outbound: DingTalkOutboundSender
  private readonly inbound: DingTalkInboundHandler
  private readonly pool: DingTalkConnectionPool
  private readonly config: DingTalkConfigManager
  private readonly now: () => number
  private unwatchSeam: (() => void) | null = null
  private started = false
  private fenced = false

  constructor(private readonly deps: DingTalkHostServiceDeps) {
    this.now = deps.now ?? Date.now
    this.credentials = new DingTalkCredentialStore(deps.userDataPath, {
      requireEncryption: deps.requireEncryption
    })
    this.api = deps.api ?? new DingTalkOpenApiClient({ now: this.now })
    this.replyContexts = new DingTalkReplyContextStore(deps.userDataPath, this.now)
    this.uploadSlots = new DingTalkUploadSlotServer(this.api, this.now)
    this.outbound = new DingTalkOutboundSender({
      api: this.api,
      credentials: this.credentials,
      replyContexts: this.replyContexts,
      uploadSlots: this.uploadSlots,
      listBots: deps.listBots,
      now: this.now,
      chunkDelayMs: deps.chunkDelayMs ?? CHUNK_SEND_DELAY_MS
    })
    this.inbound = new DingTalkInboundHandler({
      api: this.api,
      credentials: this.credentials,
      replyContexts: this.replyContexts,
      botsEnabled: deps.botsEnabled,
      isFenced: () => this.fenced || this.deps.isFenced(),
      listBots: deps.listBots,
      updateBot: deps.updateBot,
      getSeam: deps.getSeam,
      conversationHost: deps.conversationHost,
      ensureSeamWatch: () => this.ensureSeamWatch(),
      sendConversationText: (botId, externalId, turnId, text) =>
        this.outbound.sendConversationText(botId, externalId, turnId, text),
      notifyChanged: deps.notifyChanged,
      storeAttachment: deps.storeAttachment,
      storeAttachmentWith: deps.storeAttachmentWith,
      now: this.now
    })
    this.pool = new DingTalkConnectionPool({
      api: this.api,
      credentials: this.credentials,
      botsEnabled: deps.botsEnabled,
      isFenced: () => this.fenced || this.deps.isFenced(),
      listBots: deps.listBots,
      ensureSeamWatch: () => this.ensureSeamWatch(),
      onCallback: (botId, payload) => this.inbound.handleInboundCallback(botId, payload),
      notifyChanged: deps.notifyChanged,
      ua: deps.ua,
      createWebSocket: deps.createWebSocket,
      now: this.now
    })
    this.config = new DingTalkConfigManager({
      api: this.api,
      credentials: this.credentials,
      pool: this.pool,
      inbound: this.inbound,
      listBots: deps.listBots,
      updateBot: deps.updateBot,
      reconcileIfRunning: async () => {
        if (this.started && !this.fenced) {
          await this.reconcile()
        }
      },
      forgetBot: (botId) => this.forgetBot(botId),
      stateForBot: (botId) => this.stateForBot(botId),
      notifyChanged: deps.notifyChanged,
      now: this.now
    })
  }

  connect(): void {
    if (this.fenced || this.deps.isFenced()) {
      return
    }
    this.started = true
    this.ensureSeamWatch()
    void this.replyContexts.load().then(() => this.reconcile())
  }

  onResume(): void {
    if (this.started && !this.fenced && !this.deps.isFenced()) {
      this.pool.resumeAll()
      void this.reconcile()
    }
  }

  changed(): void {
    if (this.started && !this.fenced && !this.deps.isFenced()) {
      void this.reconcile()
    }
  }

  fence(): void {
    this.fenced = true
    this.pool.stopAll()
    this.uploadSlots.stop()
  }

  stop(): void {
    this.fenced = true
    this.started = false
    this.pool.stopAll()
    this.uploadSlots.stop()
    this.unwatchSeam?.()
    this.unwatchSeam = null
    void this.replyContexts.flush()
  }

  flushRoutes(): Promise<void> {
    return this.replyContexts.flush()
  }

  async forgetBot(botId: string): Promise<void> {
    this.pool.forgetBot(botId)
    this.inbound.forgetBot(botId)
    this.replyContexts.forgetBot(botId)
    await this.credentials.remove(botId)
    this.deps.notifyChanged()
  }

  stateForBot(botId: string): BotDingTalkStateView {
    const bot = this.deps.listBots().find((entry) => entry.id === botId)
    const config = bot?.dingtalk ?? null
    const conn = this.pool.connectionOf(botId)
    const configured = config !== null
    const status: DingTalkConnectionStatus = !configured
      ? 'disconnected'
      : (conn?.client.status ?? 'disconnected')

    return {
      configured,
      ...(config
        ? {
            appName: config.appName,
            clientIdMasked: maskDingTalkClientId(config.clientId),
            ...(config.robotCode ? { robotCode: config.robotCode } : {}),
            ...(config.ownerStaffId ? { ownerStaffId: config.ownerStaffId } : {}),
            accessMode: config.accessMode,
            ...(config.allowedGroupIds ? { allowedGroupIds: [...config.allowedGroupIds] } : {}),
            ...(config.disconnected ? { disconnected: true } : {})
          }
        : {}),
      status,
      storageProtection: this.credentials.storageProtection(configured),
      ...(conn?.client.lastError ? { lastError: conn.client.lastError } : {}),
      ...(conn?.lastConnectedAt ? { lastConnectedAt: conn.lastConnectedAt } : {}),
      recentUnauthorized: this.inbound.recentUnauthorizedForBot(botId),
      knownGroups: this.replyContexts.knownGroupsForBot(botId)
    }
  }

  cliStatusForBot(botId: string): {
    configured: boolean
    connected: boolean
    status: string
    appName?: string
    gap?: string
  } {
    const state = this.stateForBot(botId)
    return {
      configured: state.configured,
      connected: state.status === 'connected',
      status: state.status,
      ...(state.appName ? { appName: state.appName } : {}),
      ...(state.lastError ? { gap: state.lastError } : {})
    }
  }

  knownGroupsForBot(botId: string): DingTalkKnownGroup[] {
    return this.replyContexts.knownGroupsForBot(botId)
  }

  placeLabel(botId: string, openConversationId: string): string | null {
    return this.replyContexts.placeLabel(botId, openConversationId)
  }

  testCredentials(params: BotDingTalkTestParams): Promise<DingTalkTestResult> {
    return this.config.testCredentials(params)
  }

  saveConfig(params: BotDingTalkSaveParams): Promise<BotDingTalkStateView> {
    return this.config.saveConfig(params)
  }

  setDisconnected(botId: string, disconnected: boolean): Promise<BotDingTalkStateView> {
    return this.config.setDisconnected(botId, disconnected)
  }

  removeBotConfig(botId: string): Promise<void> {
    return this.config.removeBotConfig(botId)
  }

  approveSender(params: BotDingTalkApproveSenderParams): Promise<BotDingTalkStateView> {
    return this.config.approveSender(params)
  }

  downloadAskerImages(request: {
    botId: string
    images: readonly DingTalkImageDownload[]
    agent?: string
    signal: AbortSignal
  }): Promise<string[]> {
    return this.inbound.downloadAskerImages(request)
  }

  downloadAskerFiles(request: {
    botId: string
    files: readonly DingTalkFileDownload[]
    signal: AbortSignal
  }): Promise<ConnectorInboundFile[]> {
    return this.inbound.downloadAskerFiles(request)
  }

  reply(input: Parameters<DingTalkOutboundSender['reply']>[0]) {
    return this.outbound.reply(input)
  }

  stageUploadSlot(input: Parameters<DingTalkOutboundSender['stageUploadSlot']>[0]) {
    return this.outbound.stageUploadSlot(input)
  }

  replyWithStagedFiles(input: Parameters<DingTalkOutboundSender['replyWithStagedFiles']>[0]) {
    return this.outbound.replyWithStagedFiles(input)
  }

  postProactive(input: Parameters<DingTalkOutboundSender['postProactive']>[0]) {
    return this.outbound.postProactive(input)
  }

  reconcile(): Promise<void> {
    return this.pool.reconcile()
  }

  private ensureSeamWatch(): void {
    if (this.unwatchSeam) {
      return
    }
    const seam = this.deps.getSeam()
    if (!seam) {
      return
    }
    this.unwatchSeam = seam.watch(
      asLocalBridge(this.deps.conversationHost()),
      (event) => this.inbound.handleSeamEvent(event),
      { scope: 'local' }
    )
  }
}
