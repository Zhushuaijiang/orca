import type { Bot, BotDingTalk } from '../../shared/bot-types'
import type {
  BotDingTalkStateView,
  DingTalkTestResult
} from '../../shared/dingtalk/dingtalk-connector-types'
import type {
  BotDingTalkApproveSenderParams,
  BotDingTalkSaveParams,
  BotDingTalkTestParams
} from '../../shared/rpc-contract/bots-dingtalk-params'
import type { DingTalkConnectionPool } from './dingtalk-connection-pool'
import type { DingTalkCredentialStore } from './dingtalk-credential-store'
import type { DingTalkInboundHandler } from './dingtalk-inbound-handler'
import type { DingTalkOpenApiClient } from './dingtalk-openapi-client'

export type DingTalkConfigManagerDeps = {
  api: DingTalkOpenApiClient
  credentials: DingTalkCredentialStore
  pool: DingTalkConnectionPool
  inbound: DingTalkInboundHandler
  listBots: () => readonly Bot[]
  updateBot: (
    botId: string,
    edit: (bot: Bot) => { dingtalk?: BotDingTalk | null; addMembers?: Bot['members'] } | null
  ) => Promise<Bot>
  reconcileIfRunning: () => Promise<void>
  forgetBot: (botId: string) => Promise<void>
  stateForBot: (botId: string) => BotDingTalkStateView
  notifyChanged: () => void
  now: () => number
}

export class DingTalkConfigManager {
  constructor(private readonly deps: DingTalkConfigManagerDeps) {}

  async testCredentials(params: BotDingTalkTestParams): Promise<DingTalkTestResult> {
    const clientId = params.clientId.trim()
    let clientSecret = params.clientSecret?.trim()
    if (!clientSecret && params.useSavedSecret && params.botId) {
      const saved = await this.deps.credentials.read(params.botId)
      if (!saved || saved.clientId !== clientId) {
        return {
          ok: false,
          code: 'credential_missing',
          message: 'No saved Client Secret found for this Client ID. Please enter Client Secret.'
        }
      }
      clientSecret = saved.clientSecret
    }
    if (!clientId || !clientSecret) {
      return {
        ok: false,
        code: 'invalid_input',
        message: 'Client ID and Client Secret are required.'
      }
    }
    return await this.deps.api.testConnection({ clientId, clientSecret })
  }

  async saveConfig(params: BotDingTalkSaveParams): Promise<BotDingTalkStateView> {
    const bots = this.deps.listBots()
    const target = bots.find((entry) => entry.id === params.botId)
    if (!target) {
      throw new Error('bot_not_found')
    }
    const clientId = params.clientId.trim()
    const conflicting = bots.find(
      (entry) => entry.id !== params.botId && entry.dingtalk?.clientId === clientId
    )
    if (conflicting) {
      throw new Error(
        `This DingTalk Client ID is already bound to bot "${conflicting.name}". Each bot must use its own DingTalk robot app.`
      )
    }

    const existingSaved = await this.deps.credentials.read(params.botId).catch(() => null)
    const submittedSecret = params.clientSecret?.trim() ?? ''
    const clientIdChanged = target.dingtalk?.clientId !== clientId
    // Only rewrite keychain/clear tokens/reconnect Stream when credentials actually changed.
    const credentialsChanged =
      !existingSaved ||
      existingSaved.clientId !== clientId ||
      clientIdChanged ||
      (submittedSecret.length > 0 && submittedSecret !== existingSaved.clientSecret)

    if (credentialsChanged) {
      const secretToSave =
        submittedSecret ||
        (existingSaved && existingSaved.clientId === clientId ? existingSaved.clientSecret : '')
      if (!secretToSave) {
        throw new Error('Client Secret is required when configuring a new Client ID.')
      }
      await this.deps.credentials.save(params.botId, { clientId, clientSecret: secretToSave })
      this.deps.api.clearTokenCache(clientId)
      if (target.dingtalk?.clientId && target.dingtalk.clientId !== clientId) {
        this.deps.api.clearTokenCache(target.dingtalk.clientId)
      }
      this.deps.pool.bumpCredentialRevision(params.botId)
    }

    const ownerStaffId =
      params.ownerStaffId === null
        ? undefined
        : params.ownerStaffId !== undefined
          ? params.ownerStaffId.trim() || undefined
          : target.dingtalk?.ownerStaffId

    const nextConfig: BotDingTalk = {
      clientId,
      appName: params.appName.trim(),
      ...(target.dingtalk?.robotCode && target.dingtalk.clientId === clientId
        ? { robotCode: target.dingtalk.robotCode }
        : {}),
      ...(ownerStaffId ? { ownerStaffId } : {}),
      accessMode: params.accessMode ?? target.dingtalk?.accessMode ?? 'allowlist',
      ...(params.allowedGroupIds !== undefined
        ? { allowedGroupIds: params.allowedGroupIds }
        : target.dingtalk?.allowedGroupIds
          ? { allowedGroupIds: target.dingtalk.allowedGroupIds }
          : {}),
      ...(params.disconnected ? { disconnected: true } : {}),
      connectedAt: target.dingtalk?.connectedAt ?? this.deps.now()
    }

    await this.deps.updateBot(params.botId, () => ({ dingtalk: nextConfig }))
    await this.deps.reconcileIfRunning()
    this.deps.notifyChanged()
    return this.deps.stateForBot(params.botId)
  }

  async setDisconnected(botId: string, disconnected: boolean): Promise<BotDingTalkStateView> {
    const target = this.deps.listBots().find((entry) => entry.id === botId)
    if (!target || !target.dingtalk) {
      throw new Error('dingtalk_not_configured')
    }
    await this.deps.updateBot(botId, (bot) =>
      bot.dingtalk
        ? {
            dingtalk: {
              ...bot.dingtalk,
              ...(disconnected ? { disconnected: true } : { disconnected: undefined })
            }
          }
        : null
    )
    if (disconnected) {
      this.deps.pool.disconnect(botId)
    } else {
      await this.deps.reconcileIfRunning()
    }
    this.deps.notifyChanged()
    return this.deps.stateForBot(botId)
  }

  async removeBotConfig(botId: string): Promise<void> {
    const target = this.deps.listBots().find((entry) => entry.id === botId)
    if (target) {
      await this.deps.updateBot(botId, () => ({ dingtalk: null }))
    }
    await this.deps.forgetBot(botId)
  }

  async approveSender(params: BotDingTalkApproveSenderParams): Promise<BotDingTalkStateView> {
    const target = this.deps.listBots().find((entry) => entry.id === params.botId)
    if (!target?.dingtalk) {
      throw new Error('dingtalk_not_configured')
    }
    const staffId = params.staffId.trim()
    const clientId = target.dingtalk.clientId
    const displayName = params.name?.trim() || staffId
    await this.deps.updateBot(params.botId, (bot) => {
      if (!bot.dingtalk) {
        return null
      }
      if (params.role === 'owner') {
        return { dingtalk: { ...bot.dingtalk, ownerStaffId: staffId } }
      }
      return {
        addMembers: [{ id: staffId, name: displayName, source: 'dingtalk', workspaceId: clientId }]
      }
    })
    this.deps.inbound.removeUnauthorizedSender(params.botId, staffId)
    this.deps.notifyChanged()
    return this.deps.stateForBot(params.botId)
  }
}
