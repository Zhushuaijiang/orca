// Local host-side messaging connectors (DingTalk, iMessage, Telegram, Lark) wired onto a runtime.
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { DingTalkHostService } from '../dingtalk/dingtalk-host-service'
import { runtimeConversationHost } from '../external-conversations/external-conversation-runtime-host'
import { imessageConnectorOn } from '../imessage/imessage-switch'
import { installLarkHost } from '../lark/lark-host-install'
import { installLocalThreadMute } from '../local-connectors/admission'
import type { Store } from '../persistence/loading-store/store'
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
    botsEnabled: () => runtime.bots.enabled(),
    listBots: () => store.getBots(),
    updateBot: (botId, edit) => runtime.bots.update(botId, edit),
    getSeam: () => runtime.getExternalConversationSeam(),
    conversationHost: () => runtimeConversationHost(runtime),
    notifyChanged: () => runtime.notifyBotsChanged({ kinds: ['settings'] }),
    isFenced
  })
  runtime.setDingTalk(dingtalk)
  runtime.onBotsWritten(() => dingtalk.changed())
  stops.push(
    store.onSettingsChanged((updates) => {
      if (updates.botsEnabled !== undefined) {
        dingtalk.changed()
      }
    }),
    () => {
      dingtalk.stop()
      runtime.setDingTalk(null)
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
          runtime.imessageHost = installIMessageHost({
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
      runtime.imessageHost?.stop()
      runtime.imessageHost = null
    })
  }
  for (const source of ['telegram', 'lark'] as const) {
    installLocalThreadMute(source, localLinkThreadMute(store, source))
  }
  stops.push(() => {
    installLocalThreadMute('telegram', null)
    installLocalThreadMute('lark', null)
  })
  const telegramInstall = installTelegramHost({
    deps: {
      userDataPath,
      getBots: () => store.getBots(),
      seam: () => runtime.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      updateBot: (id, updater) => runtime.bots.update(id, updater),
      onStateChanged: () => runtime.notifyBotsChanged({ kinds: ['settings'] })
    },
    onInstance: (service) => {
      runtime.telegramHost = service
    }
  })
  runtime.telegramHostLifecycle = telegramInstall
  stops.push(() => {
    runtime.telegramHostLifecycle = null
    telegramInstall.stop()
  })
  const larkInstall = installLarkHost({
    deps: {
      userDataPath,
      getBots: () => store.getBots(),
      seam: () => runtime.getExternalConversationSeam(),
      host: () => runtimeConversationHost(runtime),
      onStateChanged: () => runtime.notifyBotsChanged({ kinds: ['settings'] }),
      onOwnerPaired: async (botId, appId, ownerOpenId, metadata) => {
        await runtime.bots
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
      runtime.larkHost = service
    }
  })
  runtime.larkHostLifecycle = larkInstall
  stops.push(() => {
    runtime.larkHostLifecycle = null
    larkInstall.stop()
  })
}
