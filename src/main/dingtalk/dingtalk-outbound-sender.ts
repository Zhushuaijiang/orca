import { extname } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { DingTalkCredentialStore, DingTalkCredentials } from './dingtalk-credential-store'
import {
  adaptMarkdownForDingTalk,
  extractDingTalkTitle,
  splitDingTalkMarkdown
} from './dingtalk-markdown-format'
import type { DingTalkOpenApiClient } from './dingtalk-openapi-client'
import type { DingTalkReplyContextStore } from './dingtalk-reply-context-store'
import type { DingTalkUploadSlotServer } from './dingtalk-upload-slot-server'

const MAX_DEDUPE_REPLIES = 500

export type DingTalkOutboundSenderDeps = {
  api: DingTalkOpenApiClient
  credentials: DingTalkCredentialStore
  replyContexts: DingTalkReplyContextStore
  uploadSlots: DingTalkUploadSlotServer
  listBots: () => readonly Bot[]
  now: () => number
  chunkDelayMs: number
}

export class DingTalkOutboundSender {
  private readonly sentReplyIds = new Map<string, number>()

  constructor(private readonly deps: DingTalkOutboundSenderDeps) {}

  /** Outbound mid-turn reply (`orca bot reply --text`). Resolves slot by `(externalId, turnId)`. */
  async reply(input: {
    botId: string
    externalId: string
    turnId: number
    replyId: string
    text: string
    signal?: AbortSignal
  }): Promise<{ status: 'posted'; messageId: string }> {
    if (this.seenReplyId(input.replyId)) {
      return { status: 'posted', messageId: input.replyId }
    }
    await this.sendConversationText(
      input.botId,
      input.externalId,
      input.turnId,
      input.text,
      input.signal
    )
    this.markReplyId(input.replyId)
    return { status: 'posted', messageId: input.replyId }
  }

  /** Stage 1 of two-stage `orca bot reply --file`: returns a localhost one-time upload URL. */
  async stageUploadSlot(input: {
    sessionId: string
    botId: string
    postId: string
    name: string
    size: number
  }): Promise<{ upload: { url: string } }> {
    const credentials = await this.deps.credentials.read(input.botId)
    if (!credentials) {
      throw new Error('DingTalk credentials are not configured for this bot.')
    }
    const slot = await this.deps.uploadSlots.createSlot({
      sessionId: input.sessionId,
      botId: input.botId,
      postId: input.postId,
      name: input.name,
      expectedSize: input.size,
      credentials
    })
    return { upload: slot }
  }

  /** Stage 2 of two-stage `orca bot reply --file`: verifies ownership and sends staged media + optional text. */
  async replyWithStagedFiles(input: {
    sessionId: string
    botId: string
    externalId: string
    turnId: number
    postId: string
    filePostIds: readonly string[]
    text?: string
    signal?: AbortSignal
  }): Promise<{ status: 'posted'; messageId: string }> {
    if (this.seenReplyId(input.postId)) {
      return { status: 'posted', messageId: input.postId }
    }
    const route = this.deps.replyContexts.routeOf(input.externalId)
    if (!route) {
      throw new Error('No DingTalk conversation route found for this chat.')
    }
    const credentials = await this.deps.credentials.read(input.botId)
    if (!credentials) {
      throw new Error('DingTalk credentials are not configured for this bot.')
    }
    const staged = this.deps.uploadSlots.consumeStagedFiles({
      sessionId: input.sessionId,
      botId: input.botId,
      postIds: input.filePostIds
    })
    const slot = this.deps.replyContexts.resolveSlot(input.externalId, input.turnId)
    const staffId = slot?.senderStaffId ?? route.lastSenderStaffId

    if (input.text?.trim()) {
      await this.sendConversationText(
        input.botId,
        input.externalId,
        input.turnId,
        input.text,
        input.signal
      )
    }

    for (const file of staged) {
      const fileType = extname(file.name).replace(/^\./, '').toLowerCase() || 'bin'
      const msgKey = file.mediaType === 'image' ? 'sampleImageMsg' : 'sampleFile'
      const msgParam: Record<string, string> =
        file.mediaType === 'image'
          ? { photoURL: file.mediaId }
          : { mediaId: file.mediaId, fileName: file.name, fileType }

      await (route.conversationType === '2'
        ? this.deps.api.sendGroupMessage(
            credentials,
            {
              openConversationId: route.openConversationId,
              robotCode: route.robotCode,
              msgKey,
              msgParam
            },
            input.signal
          )
        : this.deps.api.sendDirectMessage(
            credentials,
            {
              userIds: [staffId],
              robotCode: route.robotCode,
              msgKey,
              msgParam
            },
            input.signal
          ))
    }

    this.markReplyId(input.postId)
    return { status: 'posted', messageId: input.postId }
  }

  /** Proactive CLI send (`orca dingtalk post --to <group|staff ref> --text "..."`). */
  async postProactive(input: {
    botId: string
    to: string
    text: string
    postId?: string
    signal?: AbortSignal
  }): Promise<{ status: 'posted'; target: string }> {
    const bot = this.deps.listBots().find((entry) => entry.id === input.botId)
    if (!bot?.dingtalk) {
      throw new Error('DingTalk is not configured for this bot.')
    }
    if (input.postId && this.seenReplyId(input.postId)) {
      return { status: 'posted', target: input.to }
    }
    const credentials = await this.deps.credentials.read(input.botId)
    if (!credentials) {
      throw new Error('DingTalk credentials are missing for this bot.')
    }
    const robotCode = bot.dingtalk.robotCode ?? bot.dingtalk.clientId
    const target = input.to.trim()
    const isDm = target.startsWith('dingtalk:dm:') || target.startsWith('staff:')
    const id = target
      .replace(/^dingtalk:(?:group|dm):/, '')
      .replace(/^(?:group|staff):/, '')
      .trim()
    if (!id) {
      throw new Error('Invalid DingTalk target ref.')
    }
    const adapted = adaptMarkdownForDingTalk(input.text, { group: !isDm })
    const chunks = splitDingTalkMarkdown(adapted)
    for (const [index, chunk] of chunks.entries()) {
      if (index > 0 && this.deps.chunkDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.deps.chunkDelayMs))
      }
      const title = extractDingTalkTitle(chunk)
      await (isDm
        ? this.deps.api.sendDirectMessage(
            credentials,
            {
              userIds: [id],
              robotCode,
              msgKey: 'sampleMarkdown',
              msgParam: { title, text: chunk }
            },
            input.signal
          )
        : this.deps.api.sendGroupMessage(
            credentials,
            {
              openConversationId: id,
              robotCode,
              msgKey: 'sampleMarkdown',
              msgParam: { title, text: chunk }
            },
            input.signal
          ))
    }
    if (input.postId) {
      this.markReplyId(input.postId)
    }
    return { status: 'posted', target }
  }

  async sendConversationText(
    botId: string,
    externalId: string,
    turnId: number | null,
    rawText: string,
    signal?: AbortSignal
  ): Promise<void> {
    const route = this.deps.replyContexts.routeOf(externalId)
    if (!route) {
      throw new Error('No DingTalk conversation route found.')
    }
    const slot = this.deps.replyContexts.resolveSlot(externalId, turnId)
    const isGroup = route.conversationType === '2'
    const adapted = adaptMarkdownForDingTalk(rawText, { group: isGroup })
    const chunks = splitDingTalkMarkdown(adapted)
    if (chunks.length === 0) {
      return
    }

    const webhook = this.deps.replyContexts.usableWebhook(slot)
    const staffId = slot?.senderStaffId ?? route.lastSenderStaffId
    let useOpenApiFallback = webhook === null
    let credentials: DingTalkCredentials | null = null

    const ensureCredentials = async (): Promise<DingTalkCredentials> => {
      if (!credentials) {
        credentials = await this.deps.credentials.read(botId)
      }
      if (!credentials) {
        throw new Error('DingTalk credentials are missing for OpenAPI fallback.')
      }
      return credentials
    }

    for (const [index, chunk] of chunks.entries()) {
      if (index > 0 && this.deps.chunkDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.deps.chunkDelayMs))
      }
      const title = extractDingTalkTitle(chunk)

      if (!useOpenApiFallback && webhook) {
        try {
          // Only sessionWebhook supports structured `at.atUserIds`; prepend `@staffId` there only.
          const webhookText = isGroup && index === 0 ? `@${staffId}\n${chunk}` : chunk
          await this.deps.api.sendSessionWebhook(
            webhook,
            {
              msgtype: 'markdown',
              markdown: { title, text: webhookText },
              ...(isGroup && index === 0 ? { at: { atUserIds: [staffId] } } : {})
            },
            signal
          )
          continue
        } catch {
          useOpenApiFallback = true
        }
      }

      const creds = await ensureCredentials()
      // OpenAPI groupMessages/send does not render `atUserIds`: send clean chunk without raw `@staffId`.
      await (isGroup
        ? this.deps.api.sendGroupMessage(
            creds,
            {
              openConversationId: route.openConversationId,
              robotCode: route.robotCode,
              msgKey: 'sampleMarkdown',
              msgParam: { title, text: chunk }
            },
            signal
          )
        : this.deps.api.sendDirectMessage(
            creds,
            {
              userIds: [staffId],
              robotCode: route.robotCode,
              msgKey: 'sampleMarkdown',
              msgParam: { title, text: chunk }
            },
            signal
          ))
    }
  }

  private seenReplyId(id: string): boolean {
    return this.sentReplyIds.has(id)
  }

  private markReplyId(id: string): void {
    this.sentReplyIds.delete(id)
    this.sentReplyIds.set(id, this.deps.now())
    while (this.sentReplyIds.size > MAX_DEDUPE_REPLIES) {
      const oldest = this.sentReplyIds.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.sentReplyIds.delete(oldest)
    }
  }
}
