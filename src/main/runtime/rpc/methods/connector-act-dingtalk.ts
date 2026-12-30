import type { Bot } from '../../../../shared/bot-types'
import type { ConnectorActionArgs } from '../../../../shared/connector-action-contract'
import { botReplyRefusal } from '../../../external-conversations/external-conversation-bots'
import type { ExternalConversationSeam } from '../../../external-conversations/external-conversation-seam'
import { connectorPostAttempts } from '../../../external-conversations/connector-post-attempts'
import type { RpcContext } from '../core'
import { ConnectorActError } from './connectors/connector-act-error'

type ReplyTarget = NonNullable<ReturnType<ExternalConversationSeam['replyTarget']>>

export async function actDingTalkReply(input: {
  sessionId: string
  paneKey: string
  bot: Bot
  target: ReplyTarget
  args: ConnectorActionArgs
  context: RpcContext
}): Promise<{ ok: true; result: Record<string, unknown> }> {
  const { sessionId, paneKey, bot, target, args, context } = input
  const { runtime } = context
  const botRefusal = botReplyRefusal(
    target,
    runtime.parts.bots.records.enabled() ? runtime.parts.bots.records.list() : []
  )
  if (botRefusal) {
    throw new ConnectorActError('connector_refused', botRefusal)
  }
  if (args.choices) {
    throw new ConnectorActError(
      'connector_refused',
      'DingTalk does not support --choice buttons yet; list the options in --text instead.'
    )
  }
  const dingtalk = runtime.getDingTalk()
  if (!dingtalk) {
    throw new ConnectorActError(
      'connector_not_connected',
      'DingTalk connector is unavailable on this host.'
    )
  }
  if (args.upload && args.stage) {
    if (context.pairedDeviceId !== undefined) {
      throw new ConnectorActError(
        'connector_refused',
        'DingTalk --file uploads are only supported from the local host running this bot.'
      )
    }
    const postId = args.postId ?? `${sessionId}:${Date.now()}`
    try {
      const slot = await dingtalk.stageUploadSlot({
        sessionId,
        botId: bot.id,
        postId,
        name: args.upload.name,
        size: args.upload.size
      })
      return { ok: true as const, result: { ...slot, place: target.place } }
    } catch (error) {
      throw new ConnectorActError(
        'connector_invalid_request',
        error instanceof Error ? error.message : 'Could not stage DingTalk upload.'
      )
    }
  }
  if (args.files) {
    if (target.turnId === null) {
      throw new ConnectorActError('connector_refused', 'No active turn for this DingTalk reply.')
    }
    const postId = args.postId ?? `${sessionId}:${Date.now()}`
    const refused = connectorPostAttempts.attempted(paneKey, postId, target.key.externalId)
    try {
      const posted = await dingtalk.replyWithStagedFiles({
        sessionId,
        botId: bot.id,
        externalId: target.key.externalId,
        turnId: target.turnId,
        postId,
        filePostIds: args.files,
        ...(args.text ? { text: args.text } : {}),
        ...(context.signal ? { signal: context.signal } : {})
      })
      return { ok: true as const, result: { ...posted, place: target.place } }
    } catch (error) {
      refused()
      throw new ConnectorActError(
        'connector_refused',
        error instanceof Error ? error.message : 'Could not send DingTalk file reply.'
      )
    }
  }
  throw new ConnectorActError(
    'connector_invalid_request',
    'Unsupported DingTalk reply action. Use --text or --file.'
  )
}
