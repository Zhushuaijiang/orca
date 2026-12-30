// `dingtalk.*`: local DingTalk bot CLI actions (`orca dingtalk status|groups|post`).
import {
  DingTalkBotCaller,
  DingTalkPostParams
} from '../../../../shared/rpc-contract/bots-dingtalk-params'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../../../bots/bot-look-around-policy'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import type { DingTalkHostService } from '../../../dingtalk/dingtalk-host-service'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, InvalidArgumentError } from '../core'

function resolveBotAndService(
  runtime: OrcaRuntimeService,
  callerSessionId: string,
  pairedDeviceId: string | undefined
): { botId: string; botName: string; service: DingTalkHostService } {
  runtime.parts.bots.records.assertEnabled()
  const bot =
    pairedDeviceId === undefined ? botOfSession(runtime.parts.bots.records, callerSessionId) : null
  if (!bot) {
    throw new InvalidArgumentError("Run this from a bot's chat.")
  }
  const service = runtime.getDingTalk()
  if (!service) {
    throw new InvalidArgumentError('DingTalk connector is unavailable on this host.')
  }
  return { botId: bot.id, botName: bot.name, service }
}

export const DINGTALK_METHODS = [
  defineMethod({
    name: 'dingtalk.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DingTalkBotCaller,
    handler: async ({ callerSessionId }, { runtime, pairedDeviceId }) => {
      const { botId, botName, service } = resolveBotAndService(
        runtime,
        callerSessionId,
        pairedDeviceId
      )
      return {
        bot: botName,
        ...service.cliStatusForBot(botId)
      }
    }
  }),
  defineMethod({
    name: 'dingtalk.groups',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DingTalkBotCaller,
    handler: async ({ callerSessionId }, { runtime, pairedDeviceId }) => {
      const { botId, botName, service } = resolveBotAndService(
        runtime,
        callerSessionId,
        pairedDeviceId
      )
      return {
        bot: botName,
        groups: service.knownGroupsForBot(botId).map((group) => ({
          ref: `dingtalk:group:${group.openConversationId}`,
          openConversationId: group.openConversationId,
          title: group.title ?? group.openConversationId,
          updatedAt: group.updatedAt
        }))
      }
    }
  }),
  defineMethod({
    name: 'dingtalk.post',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DingTalkPostParams,
    handler: async ({ callerSessionId, to, text, postId }, { runtime, pairedDeviceId, signal }) => {
      if (runtime.parts.bots.lookAround.botOfTidyUp(callerSessionId)) {
        throw new InvalidArgumentError(REPLY_ONLY_REFUSAL)
      }
      if (runtime.parts.bots.lookAround.botOfLook(callerSessionId)) {
        throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
      }
      const { botId, service } = resolveBotAndService(runtime, callerSessionId, pairedDeviceId)
      return await service.postProactive({
        botId,
        to,
        text,
        ...(postId ? { postId } : {}),
        ...(signal ? { signal } : {})
      })
    }
  })
]
