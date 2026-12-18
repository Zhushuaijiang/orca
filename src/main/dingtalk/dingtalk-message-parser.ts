import { dingtalkMembersOf, type Bot, type BotDingTalk } from '../../shared/bot-types'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { DingTalkUnauthorizedAttempt } from '../../shared/dingtalk/dingtalk-connector-types'
import { isAgentInlineImagePath } from '../../shared/native-chat/input/composer/agent-inline-image-types'
import { MAX_ASKER_IMAGES } from '../external-conversations/connector-asker-images'
import type {
  ConversationKey,
  DingTalkFileDownload,
  DingTalkImageDownload
} from '../external-conversations/external-conversation-types'
import type {
  DingTalkDeliveryReplySlot,
  DingTalkPersistedRoute
} from './dingtalk-reply-context-store'

const MAX_DISPLAY_NAME_CHARS = 64
const MAX_PARSED_DINGTALK_FILES = 20

type RawRichTextItem = {
  text?: unknown
  downloadCode?: unknown
  fileName?: unknown
  type?: unknown
}

type RawDingTalkCallback = {
  msgId?: unknown
  msgtype?: unknown
  conversationType?: unknown
  conversationId?: unknown
  conversationTitle?: unknown
  senderStaffId?: unknown
  senderNick?: unknown
  robotCode?: unknown
  sessionWebhook?: unknown
  sessionWebhookExpiredTime?: unknown
  createAt?: unknown
  text?: { content?: unknown; isReplyMsg?: unknown }
  content?: {
    richText?: unknown
    downloadCode?: unknown
    fileName?: unknown
    recognition?: unknown
  }
}

function cleanDisplayText(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const cleaned = value
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DISPLAY_NAME_CHARS)
    .trim()
  return cleaned || undefined
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export type ParsedDingTalkInbound =
  | { kind: 'ignored'; reason: 'malformed' | 'missing_staff_id' }
  | {
      kind: 'unauthorized'
      reason: 'group_not_allowed' | 'member_not_allowed'
      attempt: DingTalkUnauthorizedAttempt
    }
  | {
      kind: 'accepted'
      deliveryId: string
      conversation: ConversationKey
      route: DingTalkPersistedRoute
      slot: DingTalkDeliveryReplySlot
      asker: ConnectorAsker
      bareMention: boolean
      prompt: string
      images: DingTalkImageDownload[]
      files: DingTalkFileDownload[]
    }

export function parseAndAuthorizeDingTalkCallback(
  raw: unknown,
  bot: Pick<Bot, 'id' | 'members'> & { dingtalk: BotDingTalk },
  now: () => number = Date.now
): ParsedDingTalkInbound {
  if (!raw || typeof raw !== 'object') {
    return { kind: 'ignored', reason: 'malformed' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: all fields on RawDingTalkCallback are typed unknown and narrowed with runtime checks.
  const payload = raw as RawDingTalkCallback
  const msgId = nonEmptyString(payload.msgId)
  const conversationType =
    payload.conversationType === '1' || payload.conversationType === '2'
      ? payload.conversationType
      : undefined
  const openConversationId = nonEmptyString(payload.conversationId)
  if (!msgId || !conversationType || !openConversationId) {
    return { kind: 'ignored', reason: 'malformed' }
  }

  // P0-3 Fail-Closed: missing or blank senderStaffId MUST be rejected before any auth/key construction.
  const staffId = nonEmptyString(payload.senderStaffId)
  if (!staffId) {
    return { kind: 'ignored', reason: 'missing_staff_id' }
  }

  const nick = cleanDisplayText(payload.senderNick)
  const groupTitle =
    conversationType === '2' ? cleanDisplayText(payload.conversationTitle) : undefined
  const config = bot.dingtalk

  if (
    conversationType === '2' &&
    config.allowedGroupIds &&
    config.allowedGroupIds.length > 0 &&
    !config.allowedGroupIds.includes(openConversationId)
  ) {
    return {
      kind: 'unauthorized',
      reason: 'group_not_allowed',
      attempt: {
        staffId,
        ...(nick ? { nick } : {}),
        groupId: openConversationId,
        ...(groupTitle ? { groupTitle } : {}),
        at: now()
      }
    }
  }

  // P0-3 Fail-Closed: explicit non-empty ownerStaffId guard (never `undefined === undefined`).
  const isOwner = Boolean(config.ownerStaffId && staffId === config.ownerStaffId)
  const inAllowlist =
    isOwner ||
    dingtalkMembersOf(bot.members, config.clientId).some((member) => member.id === staffId)
  if (config.accessMode !== 'any_member' && !inAllowlist) {
    return {
      kind: 'unauthorized',
      reason: 'member_not_allowed',
      attempt: {
        staffId,
        ...(nick ? { nick } : {}),
        ...(conversationType === '2' ? { groupId: openConversationId } : {}),
        ...(groupTitle ? { groupTitle } : {}),
        at: now()
      }
    }
  }

  const robotCode = nonEmptyString(payload.robotCode) ?? config.robotCode ?? config.clientId
  const externalId =
    conversationType === '2'
      ? `dt:${config.clientId}:group:${openConversationId}`
      : `dt:${config.clientId}:dm:${staffId}`

  const images: DingTalkImageDownload[] = []
  const files: DingTalkFileDownload[] = []
  const textParts: string[] = []
  const msgtype = nonEmptyString(payload.msgtype) ?? 'text'

  const pushFile = (downloadCode: string | undefined, rawFileName: string | undefined): void => {
    if (files.length >= MAX_PARSED_DINGTALK_FILES) {
      return
    }
    files.push({
      ...(downloadCode ? { downloadCode } : {}),
      ...(robotCode ? { robotCode } : {}),
      ...(rawFileName ? { fileName: rawFileName } : {})
    })
  }

  if (msgtype === 'text') {
    const content = typeof payload.text?.content === 'string' ? payload.text.content.trim() : ''
    if (content) {
      textParts.push(content)
    }
  } else if (msgtype === 'richText' && Array.isArray(payload.content?.richText)) {
    for (const rawEntry of payload.content.richText) {
      if (!rawEntry || typeof rawEntry !== 'object') {
        continue
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RawRichTextItem fields are all unknown and validated below.
      const entry = rawEntry as RawRichTextItem
      if (typeof entry?.text === 'string' && entry.text.trim()) {
        textParts.push(entry.text.trim())
      }
      const entryType = nonEmptyString(entry?.type)?.toLowerCase()
      const code = nonEmptyString(entry?.downloadCode)
      const rawFileName = nonEmptyString(entry?.fileName)
      if (entryType === 'file') {
        pushFile(code, rawFileName)
      } else if (entryType === 'picture' || entryType === 'image') {
        if (code && images.length < MAX_ASKER_IMAGES) {
          images.push({ downloadCode: code, robotCode })
        }
      } else if (code) {
        if (rawFileName && !isAgentInlineImagePath(rawFileName)) {
          pushFile(code, rawFileName)
        } else if (images.length < MAX_ASKER_IMAGES) {
          images.push({ downloadCode: code, robotCode })
        }
      }
    }
  } else if (msgtype === 'picture') {
    const code = nonEmptyString(payload.content?.downloadCode)
    if (code) {
      images.push({ downloadCode: code, robotCode })
    }
    textParts.push('[发送了一张图片]')
  } else if (msgtype === 'audio') {
    const recognition = nonEmptyString(payload.content?.recognition)
    textParts.push(recognition ?? '[发送了一段语音消息]')
  } else if (msgtype === 'file') {
    // Untrusted filename goes strictly inside fenced asker.text (NEVER asker.note).
    const rawFileName = nonEmptyString(payload.content?.fileName)
    const displayName = cleanDisplayText(payload.content?.fileName) ?? '未命名文件'
    textParts.push(`[发送了文件：${displayName}]`)
    pushFile(nonEmptyString(payload.content?.downloadCode), rawFileName)
  } else {
    const fallback = typeof payload.text?.content === 'string' ? payload.text.content.trim() : ''
    textParts.push(fallback || `[发送了 ${msgtype} 类型消息]`)
  }

  const combinedText = textParts.join('\n').trim()
  const bareMention = combinedText.length === 0 && images.length === 0 && files.length === 0
  const firstFileDisplayName =
    files.length > 0 ? (cleanDisplayText(files[0]?.fileName) ?? '未命名文件') : '未命名文件'
  const filePlaceholder =
    files.length === 1
      ? `[发送了文件：${firstFileDisplayName}]`
      : `[发送了 ${files.length} 个文件：${firstFileDisplayName} 等]`
  const promptText = bareMention
    ? '(@mention)'
    : combinedText || (images.length > 0 ? '[发送了图片]' : filePlaceholder)

  const sessionWebhook = nonEmptyString(payload.sessionWebhook)
  const expiredRaw =
    typeof payload.sessionWebhookExpiredTime === 'number' &&
    Number.isFinite(payload.sessionWebhookExpiredTime)
      ? payload.sessionWebhookExpiredTime
      : undefined
  const receivedAt = now()

  // P0-3 strict: all untrusted text stays inside `asker.text` (fenced by connectorAskerPrompt); `note` is never populated here.
  const asker: ConnectorAsker = {
    userId: staffId,
    ...(nick ? { name: nick } : {}),
    role: isOwner ? 'owner' : 'member',
    place: {
      kind: conversationType === '2' ? 'group_message' : 'direct_message',
      id: openConversationId
    },
    text: promptText,
    context: []
  }

  const route: DingTalkPersistedRoute = {
    externalId,
    botId: bot.id,
    clientId: config.clientId,
    robotCode,
    conversationType,
    openConversationId,
    ...(groupTitle ? { conversationTitle: groupTitle } : {}),
    lastSenderStaffId: staffId,
    ...(nick ? { lastSenderNick: nick } : {}),
    updatedAt: receivedAt
  }

  const slot: DingTalkDeliveryReplySlot = {
    deliveryId: `dingtalk:${msgId}`,
    senderStaffId: staffId,
    ...(nick ? { senderNick: nick } : {}),
    ...(sessionWebhook ? { sessionWebhook } : {}),
    ...(expiredRaw !== undefined ? { sessionWebhookExpiredTime: expiredRaw } : {}),
    receivedAt
  }

  return {
    kind: 'accepted',
    deliveryId: slot.deliveryId,
    conversation: { source: 'dingtalk', externalId },
    route,
    slot,
    asker,
    bareMention,
    prompt: promptText,
    images,
    files
  }
}
