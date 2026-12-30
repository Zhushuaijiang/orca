import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { BotDingTalkView } from '@/lib/bot-dingtalk-state'
import type { BotDingTalk } from '../../../../../shared/bot-types'
import { maskDingTalkClientId } from '../../../../../shared/dingtalk/dingtalk-connector-types'
import type { BotConnectorStatus } from '../connectors/bot-connector-row-parts'

export type DingTalkCardNextAction = 'retry' | 'reconnect' | 'update' | 'connect' | null

export type DingTalkCardFace = {
  description: string
  status: BotConnectorStatus | null
  checking: boolean
  next: DingTalkCardNextAction
  needsOwner: boolean
  storageWarning: boolean
}

function subtitleFor(appName: string, clientIdMasked: string, t: Translate): string {
  return t('bots.dingtalk.card.subtitle', '{{appName}} · Client ID: {{clientId}} · Local Stream', {
    appName,
    clientId: clientIdMasked
  })
}

export function dingTalkCardFace(
  config: BotDingTalk | null | undefined,
  view: BotDingTalkView,
  t: Translate = translate
): DingTalkCardFace {
  const fallbackApp = config?.appName ?? t('bots.dingtalk.name', 'DingTalk')
  const fallbackMasked = config ? maskDingTalkClientId(config.clientId) : '****'

  if (view.status === 'loading') {
    return {
      description: subtitleFor(fallbackApp, fallbackMasked, t),
      status: {
        label: t('bots.dingtalk.status.connecting', 'Connecting…'),
        tone: 'warning'
      },
      checking: true,
      next: null,
      needsOwner: false,
      storageWarning: false
    }
  }

  if (view.status === 'failed') {
    return {
      description: view.error,
      status: {
        label: t('bots.dingtalk.status.unavailable', 'Unavailable'),
        tone: 'neutral'
      },
      checking: false,
      next: 'retry',
      needsOwner: false,
      storageWarning: false
    }
  }

  const state = view.dingtalk
  const appName = state.appName ?? fallbackApp
  const clientIdMasked = state.clientIdMasked ?? fallbackMasked
  const description = subtitleFor(appName, clientIdMasked, t)
  const storageWarning = state.storageProtection === 'file_acl_only'
  const hasUnauthorized = state.recentUnauthorized.length > 0

  switch (state.status) {
    case 'connected':
      return {
        description,
        status: {
          label: t('bots.dingtalk.status.connected', 'Connected'),
          tone: 'connected'
        },
        checking: false,
        next: null,
        needsOwner: hasUnauthorized,
        storageWarning
      }
    case 'connecting':
    case 'reconnecting':
      return {
        description,
        status: {
          label:
            state.status === 'reconnecting'
              ? t('bots.dingtalk.status.reconnecting', 'Reconnecting…')
              : t('bots.dingtalk.status.connecting', 'Connecting…'),
          tone: 'warning'
        },
        checking: true,
        next: null,
        needsOwner: hasUnauthorized,
        storageWarning
      }
    case 'auth_failed':
      return {
        description: state.lastError || description,
        status: {
          label: t('bots.dingtalk.status.authFailed', 'Auth failed'),
          tone: 'attention'
        },
        checking: false,
        next: 'update',
        needsOwner: true,
        storageWarning
      }
    case 'error':
      return {
        description: state.lastError || description,
        status: {
          label: t('bots.dingtalk.status.error', 'Connection error'),
          tone: 'attention'
        },
        checking: false,
        next: 'reconnect',
        needsOwner: true,
        storageWarning
      }
    case 'disconnected':
      return {
        description,
        status: {
          label: t('bots.dingtalk.status.disconnected', 'Disconnected'),
          tone: 'neutral'
        },
        checking: false,
        next: 'connect',
        needsOwner: hasUnauthorized,
        storageWarning
      }
  }
}
