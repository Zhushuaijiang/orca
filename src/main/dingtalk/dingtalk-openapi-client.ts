import type { DingTalkCredentials } from './dingtalk-credential-store'
import { redactDingTalkSecrets } from './dingtalk-markdown-format'
import type { DingTalkTestResult } from '../../shared/dingtalk/dingtalk-connector-types'
import {
  DINGTALK_API_BASE,
  DINGTALK_BOT_CALLBACK_TOPIC,
  DINGTALK_OAPI_BASE,
  DingTalkApiError,
  downloadDingTalkFileStream,
  requestDingTalkJson,
  uploadDingTalkMedia,
  validateDingTalkWebhookUrl
} from './dingtalk-openapi-http'

export {
  DINGTALK_API_BASE,
  DINGTALK_BOT_CALLBACK_TOPIC,
  DINGTALK_OAPI_BASE,
  DingTalkApiError,
  dingtalkMediaTypeForFile,
  validateDingTalkWebhookUrl
} from './dingtalk-openapi-http'

const TOKEN_REFRESH_MARGIN_MS = 300_000

export type DingTalkStreamEndpoint = {
  endpoint: string
  ticket: string
}

type TokenCacheEntry = {
  token: string
  expiresAt: number
}

export class DingTalkOpenApiClient {
  private readonly apiBase: string
  private readonly oapiBase: string
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly tokenCache = new Map<string, TokenCacheEntry>()
  private readonly tokenInFlight = new Map<string, Promise<string>>()

  constructor(
    options: {
      apiBase?: string
      oapiBase?: string
      fetch?: typeof fetch
      now?: () => number
    } = {}
  ) {
    this.apiBase = (options.apiBase ?? DINGTALK_API_BASE).replace(/\/+$/, '')
    this.oapiBase = (options.oapiBase ?? DINGTALK_OAPI_BASE).replace(/\/+$/, '')
    this.fetchImpl = options.fetch ?? fetch
    this.now = options.now ?? Date.now
  }

  clearTokenCache(clientId?: string): void {
    if (clientId) {
      this.tokenCache.delete(clientId)
      this.tokenInFlight.delete(clientId)
    } else {
      this.tokenCache.clear()
      this.tokenInFlight.clear()
    }
  }

  private async fetchFreshAccessToken(
    credentials: DingTalkCredentials,
    signal?: AbortSignal
  ): Promise<{ accessToken: string; ttlMs: number }> {
    const data = await requestDingTalkJson<{ accessToken?: string; expireIn?: number }>(
      this.fetchImpl,
      `${this.apiBase}/v1.0/oauth2/accessToken`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          appKey: credentials.clientId,
          appSecret: credentials.clientSecret
        })
      },
      [credentials.clientSecret],
      signal
    )
    if (!data.accessToken) {
      throw new DingTalkApiError('auth_failed', 401, 'DingTalk did not return an accessToken')
    }
    return { accessToken: data.accessToken, ttlMs: Math.max(60, data.expireIn ?? 7200) * 1000 }
  }

  async openStreamConnection(
    credentials: DingTalkCredentials,
    options: { ua?: string; signal?: AbortSignal } = {}
  ): Promise<DingTalkStreamEndpoint> {
    const data = await requestDingTalkJson<{ endpoint?: string; ticket?: string }>(
      this.fetchImpl,
      `${this.apiBase}/v1.0/gateway/connections/open`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          clientId: credentials.clientId,
          clientSecret: credentials.clientSecret,
          subscriptions: [{ type: 'CALLBACK', topic: DINGTALK_BOT_CALLBACK_TOPIC }],
          ua: options.ua ?? 'orca-desktop',
          localIp: '127.0.0.1'
        })
      },
      [credentials.clientSecret],
      options.signal
    )
    if (!data.endpoint || !data.ticket) {
      throw new DingTalkApiError(
        'stream_not_enabled',
        200,
        'DingTalk gateway returned no endpoint/ticket. Verify Stream mode is enabled for the robot.'
      )
    }
    return { endpoint: data.endpoint, ticket: data.ticket }
  }

  async getAccessToken(credentials: DingTalkCredentials, signal?: AbortSignal): Promise<string> {
    const cached = this.tokenCache.get(credentials.clientId)
    if (cached && this.now() < cached.expiresAt - TOKEN_REFRESH_MARGIN_MS) {
      return cached.token
    }
    const pending = this.tokenInFlight.get(credentials.clientId)
    if (pending) {
      return pending
    }
    const fetching = (async () => {
      const { accessToken, ttlMs } = await this.fetchFreshAccessToken(credentials, signal)
      this.tokenCache.set(credentials.clientId, {
        token: accessToken,
        expiresAt: this.now() + ttlMs
      })
      return accessToken
    })().finally(() => {
      this.tokenInFlight.delete(credentials.clientId)
    })
    this.tokenInFlight.set(credentials.clientId, fetching)
    return fetching
  }

  /** Tests candidate credentials directly without reading or polluting tokenCache. */
  async testConnection(
    credentials: DingTalkCredentials,
    signal?: AbortSignal
  ): Promise<DingTalkTestResult> {
    try {
      await this.fetchFreshAccessToken(credentials, signal)
      await this.openStreamConnection(credentials, { signal })
      return { ok: true }
    } catch (error) {
      if (error instanceof DingTalkApiError) {
        const code =
          error.code === 'auth_failed'
            ? 'auth_failed'
            : error.code === 'stream_not_enabled'
              ? 'stream_not_enabled'
              : 'network_error'
        return { ok: false, code, message: error.message }
      }
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        code: 'network_error',
        message: redactDingTalkSecrets(message, [credentials.clientSecret])
      }
    }
  }

  async sendSessionWebhook(
    webhookUrl: string,
    payload: {
      msgtype: 'markdown' | 'text'
      markdown?: { title: string; text: string }
      text?: { content: string }
      at?: { atUserIds?: string[]; isAtAll?: boolean }
    },
    signal?: AbortSignal
  ): Promise<void> {
    validateDingTalkWebhookUrl(webhookUrl)
    const data = await requestDingTalkJson<{ errcode?: number; errmsg?: string }>(
      this.fetchImpl,
      webhookUrl,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      },
      [webhookUrl],
      signal
    )
    if (typeof data.errcode === 'number' && data.errcode !== 0) {
      throw new DingTalkApiError(
        'http_error',
        200,
        redactDingTalkSecrets(`sessionWebhook error ${data.errcode}: ${data.errmsg ?? 'failed'}`, [
          webhookUrl
        ])
      )
    }
  }

  private async sendRobotMessage(
    credentials: DingTalkCredentials,
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ processQueryKey?: string }> {
    const token = await this.getAccessToken(credentials, signal)
    return await requestDingTalkJson<{ processQueryKey?: string }>(
      this.fetchImpl,
      `${this.apiBase}${path}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-acs-dingtalk-access-token': token },
        body: JSON.stringify(body)
      },
      [credentials.clientSecret, token],
      signal
    )
  }

  async sendGroupMessage(
    credentials: DingTalkCredentials,
    input: {
      openConversationId: string
      robotCode: string
      msgKey: 'sampleMarkdown' | 'sampleImageMsg' | 'sampleFile'
      msgParam: Record<string, string>
    },
    signal?: AbortSignal
  ): Promise<{ processQueryKey?: string }> {
    return await this.sendRobotMessage(
      credentials,
      '/v1.0/robot/groupMessages/send',
      {
        robotCode: input.robotCode,
        openConversationId: input.openConversationId,
        msgKey: input.msgKey,
        msgParam: JSON.stringify(input.msgParam)
      },
      signal
    )
  }

  async sendDirectMessage(
    credentials: DingTalkCredentials,
    input: {
      userIds: readonly string[]
      robotCode: string
      msgKey: 'sampleMarkdown' | 'sampleImageMsg' | 'sampleFile'
      msgParam: Record<string, string>
    },
    signal?: AbortSignal
  ): Promise<{ processQueryKey?: string }> {
    return await this.sendRobotMessage(
      credentials,
      '/v1.0/robot/oToMessages/batchSend',
      {
        robotCode: input.robotCode,
        userIds: input.userIds,
        msgKey: input.msgKey,
        msgParam: JSON.stringify(input.msgParam)
      },
      signal
    )
  }

  async uploadMedia(
    credentials: DingTalkCredentials,
    input: { name: string; bytes: Uint8Array; type: 'image' | 'file' },
    signal?: AbortSignal
  ): Promise<string> {
    const token = await this.getAccessToken(credentials, signal)
    return await uploadDingTalkMedia(
      this.fetchImpl,
      this.oapiBase,
      token,
      credentials.clientSecret,
      input,
      signal
    )
  }

  async downloadMessageFile(
    credentials: DingTalkCredentials,
    input: { downloadCode: string; robotCode: string; maxBytes: number; signal?: AbortSignal }
  ): Promise<Buffer | null> {
    const token = await this.getAccessToken(credentials, input.signal)
    const data = await requestDingTalkJson<{ downloadUrl?: string }>(
      this.fetchImpl,
      `${this.apiBase}/v1.0/robot/messageFiles/download`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-acs-dingtalk-access-token': token },
        body: JSON.stringify({ downloadCode: input.downloadCode, robotCode: input.robotCode })
      },
      [credentials.clientSecret, token],
      input.signal
    )
    if (!data.downloadUrl) {
      return null
    }
    return await downloadDingTalkFileStream(
      this.fetchImpl,
      data.downloadUrl,
      input.maxBytes,
      [credentials.clientSecret, token, data.downloadUrl],
      input.signal
    )
  }
}
