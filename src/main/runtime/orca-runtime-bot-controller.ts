import { join } from 'node:path'
import { deleteAutomationsOfBot } from '../bots/bot-automations-removal'
import { syncBotAutomationAgents, type BotAutomationSync } from '../bots/bot-automation-agent-sync'
import { BotController } from '../bots/bot-controller'
import { botsRootFolder, localBotHomeFilesystem } from '../bots/bot-home'
import { hostSalvageStore } from '../bots/bot-memory-salvage-store'
import type { BotSharePicksStore } from '../bots/sharing/bot-share-picks-store'
import type { InstalledTelegramHost, TelegramHostService } from '../telegram/telegram-host-install'
import type { LarkHostService } from '../lark/lark-host-install'
import type { DingTalkHostService } from '../dingtalk/dingtalk-host-service'
import { profileAccountUserId } from '../orca-profiles/profile-account-user-id'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { RuntimeStore } from './construction/runtime-store-contract'
import type { runtimeBotItems } from '../bots/runtime-bot-items'

type BotControllerDeps = ConstructorParameters<typeof BotController>[0]

export type RuntimeBotControllerHost = {
  getStore: () => RuntimeStore | null
  notifyBotsWritten: (catalogChanged: boolean) => void
  createFolderWorkspace: BotControllerDeps['createFolderWorkspace']
  deleteFolderWorkspace: BotControllerDeps['deleteFolderWorkspace']
  deleteAutomation: (id: string) => Promise<{ removed: boolean; id: string }>
  updateAutomations: (entries: BotAutomationSync['entries']) => BotAutomationSync['results']
  leaveBotGroups: (botId: string) => Promise<void>
  getServedOrcaProfileId: () => string | null
  botSharePicks: () => Promise<BotSharePicksStore>
  forgetLookAround: (botId: string) => void
  forgetUnsettledBotSession: (botId: string) => void
  forgetBotWork: (botId: string) => Promise<unknown>
  forgetBotItems: (botId: string) => Promise<void>
  forgetSharedBot: (botId: string) => Promise<void>
  getTelegramHost: () => TelegramHostService | null
  getTelegramHostLifecycle: () => Omit<InstalledTelegramHost, 'stop'> | null
  getLarkHost: () => LarkHostService | null
  getDingTalk: () => DingTalkHostService | null
}

export function createRuntimeBotController(host: RuntimeBotControllerHost): BotController {
  const controller: BotController = new BotController({
    getStore: host.getStore,
    notifyBotsWritten: host.notifyBotsWritten,
    createFolderWorkspace: host.createFolderWorkspace,
    deleteFolderWorkspace: host.deleteFolderWorkspace,
    deleteBotAutomations: (botId) =>
      deleteAutomationsOfBot(host.getStore()?.listAutomations?.() ?? [], botId, (id) =>
        host.deleteAutomation(id)
      ),
    botAgentChanged: (bot) =>
      void syncBotAutomationAgents(host.getStore()?.listAutomations?.() ?? [], bot, (entries) =>
        host.updateAutomations(entries)
      ).catch((error: unknown) => {
        console.warn("[bots] could not move the bot's automations to its new agent", error)
      }),
    leaveBotGroups: host.leaveBotGroups,
    botsRoot: () => botsRootFolder(),
    slackIconsRoot: () => join(getProfileUserDataPath(), 'bot-slack-icons'),
    filesystem: localBotHomeFilesystem,
    accountUserId: () => {
      const profileId = host.getServedOrcaProfileId()
      return profileId ? profileAccountUserId(profileId, getProfileUserDataPath()) : null
    },
    forgetBot: async (botId) => {
      const pendingPicks = host.botSharePicks()
      void pendingPicks.then((picks) => picks.forget(botId)).catch(() => undefined)
      host.forgetLookAround(botId)
      host.forgetUnsettledBotSession(botId)
      void host.forgetBotWork(botId)
      await host.forgetBotItems(botId)
      controller.memory.removed(botId)
      const salvage = hostSalvageStore()
      void salvage.forget(botId).catch(() => undefined)
      await host.forgetSharedBot(botId)
      const telegramHost = host.getTelegramHost()
      void (
        telegramHost
          ? telegramHost.forgetBot(botId)
          : host
              .getTelegramHostLifecycle()
              ?.startIfConfigured()
              .then((h) => h?.forgetBot(botId))
      )?.catch(() => undefined)
      void host
        .getLarkHost()
        ?.forgetBot(botId)
        .catch(() => undefined)
      void controller.slackIcons.forget(botId).catch(() => undefined)
      void host
        .getDingTalk()
        ?.forgetBot(botId)
        .catch(() => undefined)
    }
  })
  return controller
}

export function createBotItemDispatchHolds(botItems: ReturnType<typeof runtimeBotItems>) {
  return {
    writeRevision: () => botItems.itemWrites.value,
    readHeldDispatches: async (dispatchIds: readonly string[]) => {
      try {
        const store = await botItems.existingStore(false)
        if (!store) {
          return new Set<string>()
        }
        const holds = await store.activeCleanupHolds({
          dispatches: dispatchIds,
          prs: [],
          automations: []
        })
        return holds.verified ? new Set(holds.dispatches) : ('unverified' as const)
      } catch {
        return 'unverified' as const
      }
    }
  }
}
