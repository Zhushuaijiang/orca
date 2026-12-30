// `bots.dingtalk.*`: local DingTalk Stream connector setup and status (zero Orca Cloud dependency).
import {
  BotDingTalkApproveSender,
  BotDingTalkBot,
  BotDingTalkSave,
  BotDingTalkTest
} from '../../../../shared/rpc-contract/bots-dingtalk-params'
import type { DingTalkHostService } from '../../../dingtalk/dingtalk-host-service'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, InvalidArgumentError } from '../core'

function requireDingTalk(runtime: OrcaRuntimeService): DingTalkHostService {
  runtime.parts.bots.records.assertEnabled()
  const service = runtime.getDingTalk()
  if (!service) {
    throw new InvalidArgumentError('DingTalk connector is unavailable on this host.')
  }
  return service
}

// `accounts-admin`: holds integration credentials (Client Secret encrypted on disk).
export const BOT_DINGTALK_METHODS = [
  defineMethod({
    name: 'bots.dingtalk.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotDingTalkBot,
    handler: async ({ botId }, { runtime }) => requireDingTalk(runtime).stateForBot(botId)
  }),
  defineMethod({
    name: 'bots.dingtalk.test',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotDingTalkTest,
    handler: async (params, { runtime }) => await requireDingTalk(runtime).testCredentials(params)
  }),
  defineMethod({
    name: 'bots.dingtalk.save',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotDingTalkSave,
    handler: async (params, { runtime }) => await requireDingTalk(runtime).saveConfig(params)
  }),
  defineMethod({
    name: 'bots.dingtalk.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotDingTalkBot,
    handler: async ({ botId }, { runtime }) =>
      await requireDingTalk(runtime).setDisconnected(botId, false)
  }),
  defineMethod({
    name: 'bots.dingtalk.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotDingTalkBot,
    handler: async ({ botId }, { runtime }) =>
      await requireDingTalk(runtime).setDisconnected(botId, true)
  }),
  defineMethod({
    name: 'bots.dingtalk.remove',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotDingTalkBot,
    handler: async ({ botId }, { runtime }) => {
      await requireDingTalk(runtime).removeBotConfig(botId)
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'bots.dingtalk.approveSender',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotDingTalkApproveSender,
    handler: async (params, { runtime }) => await requireDingTalk(runtime).approveSender(params)
  })
]
