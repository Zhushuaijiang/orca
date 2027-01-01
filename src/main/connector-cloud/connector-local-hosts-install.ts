// Local host-side messaging connectors (DingTalk, iMessage, Telegram, Lark) wired onto a runtime.
import { LOCAL_GROUP_CHAT_SOURCES } from '#shared/connectors/external-conversation-link'
import { PLUGIN_CHAT_APPS_ENABLED } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { installRuntimeLocalItemCards } from '../bots/items/bot-item-local-cards-runtime'
import { DingTalkHostService } from '../dingtalk/dingtalk-host-service'
import { runtimeConversationHost } from '../external-conversations/external-conversation-runtime-host'
import { imessageConnectorOn } from '../imessage/imessage-switch'
import { installLarkHost } from '../lark/lark-host-install'
import { installLocalThreadMute } from '../local-connectors/admission'
import type { LocalMessageTriggers } from '../local-connectors/message-triggers'
import type { Store } from '../persistence/loading-store/store'
import { onSystemResume } from '../power/system-power-lifecycle'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { installTelegramHost } from '../telegram/telegram-host-install'
import type { ConnectorRuntimeKind } from './connector-machine'
import { localLinkThreadMute } from './connector-thread-mute-saves'

export type LocalConnectorHostsInput = {
  runtime: OrcaRuntimeService
  store: Store
  userDataPath: string
  kind: ConnectorRuntimeKind
  isFenced: () => boolean
  stops: (() => void)[]
}

export type DingTalkHostControls = {
  connectDingTalk: () => void
  onDingTalkResume: () => void
  fenceDingTalk: () => void
}

/** Local DingTalk Stream connector runs independently of Orca Cloud (zero electron imports). */
export function installDingTalkConnectorHost({
  runtime,
  store,
  userDataPath,
  kind,
  isFenced,
  stops
}: LocalConnectorHostsInput): DingTalkHostControls {
  const dingtalk = new DingTalkHostService({
    userDataPath,
    requireEncryption: kind === 'desktop',
    ua: `orca-${kind}/${getAppEnvironment().getVersion()}`,
    botsEnabled: () => runtime.parts.bots.records.enabled(),
    listBots: () => store.getBots(),
    updateBot: (botId, edit) => runtime.parts.bots.records.update(botId, edit),
    getSeam: () => runtime.parts.bots.getExternalConversationSeam(),
    conversationHost: () => runtimeConversationHost(runtime),
    notifyChanged: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] }),
    isFenced
  })
  runtime.parts.bots.setDingTalk(dingtalk)
  runtime.parts.bots.onBotsWritten(() => dingtalk.changed())
  stops.push(
    onSystemResume(() => dingtalk.onResume()),
    store.onSettingsChanged((updates) => {
      if (updates.botsEnabled !== undefined) {
        dingtalk.changed()
      }
    }),
    () => {
      dingtalk.stop()
      runtime.parts.bots.setDingTalk(null)
    }
  )
  return {
    connectDingTalk: () => dingtalk.connect(),
    onDingTalkResume: () => dingtalk.onResume(),
    fenceDingTalk: () => dingtalk.fence()
  }
}

/** Installs local iMessage, thread mute, Telegram, and Lark hosts on this runtime. */
export function installLocalMessagingHosts({
  runtime,
  store,
  userDataPath,
  kind,
  isFenced,
  stops
}: LocalConnectorHostsInput): void {
  if (imessageConnectorOn()) {
    let stopped = false
    void import('../imessage/imessage-host')
      .then(({ installIMessageHost }) => {
        if (!stopped && !isFenced() && imessageConnectorOn()) {
          runtime.parts.bots.imessageHost = installIMessageHost({
            runtime,
            store,
            userDataPath,
            isFenced,
            kind
          })
        }
      })
      .catch(() => {})
    stops.push(() => {
      stopped = true
      runtime.parts.bots.imessageHost?.stop()
      runtime.parts.bots.imessageHost = null
    })
  }
  const muted = LOCAL_GROUP_CHAT_SOURCES.filter(
    (source) => source !== 'plugin' || PLUGIN_CHAT_APPS_ENABLED
  )
  for (const source of muted) {
    installLocalThreadMute(source, localLinkThreadMute(store, source))
  }
  stops.push(() => muted.forEach((source) => installLocalThreadMute(source, null)))
  stops.push(installRuntimeLocalItemCards(runtime))
  const messageTriggers: LocalMessageTriggers = {
    automations: () => store.listAutomations(),
    run: (automationId, event, gate) =>
      runtime.parts.commands.automations.runForEvent(automationId, event, gate)
  }
  const telegramInstall = installTelegramHost({
    deps: {
      userDataPath,
      getBots: () => store.getBots(),
      seam: () => runtime.parts.bots.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      updateBot: (id, updater) => runtime.parts.bots.records.update(id, updater),
      messageTriggers,
      onStateChanged: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] })
    },
    onInstance: (service) => {
      runtime.parts.bots.telegramHost = service
    }
  })
  runtime.parts.bots.telegramHostLifecycle = telegramInstall
  stops.push(() => {
    runtime.parts.bots.telegramHostLifecycle = null
    telegramInstall.stop()
  })
  const larkInstall = installLarkHost({
    deps: {
      userDataPath,
      getBots: () => store.getBots(),
      seam: () => runtime.parts.bots.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      messageTriggers,
      onStateChanged: () => runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] }),
      onOwnerPaired: async (botId, appId, ownerOpenId, metadata) => {
        await runtime.parts.bots.records
          .update(botId, (saved) => ({
            larkApps: (saved.larkApps ?? []).map((entry) =>
              entry.appId === appId
                ? {
                    ...entry,
                    ownerOpenId,
                    ...(metadata?.botName ? { botName: metadata.botName } : {})
                  }
                : entry
            )
          }))
          .catch(() => undefined)
      }
    },
    onInstance: (service) => {
      runtime.parts.bots.larkHost = service
    }
  })
  runtime.parts.bots.larkHostLifecycle = larkInstall
  stops.push(() => {
    runtime.parts.bots.larkHostLifecycle = null
    larkInstall.stop()
  })
}
