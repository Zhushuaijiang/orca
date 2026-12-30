import React, { useState } from 'react'
import { DingTalkIcon } from '@/components/icons/DingTalkIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotDingTalk, useBotDingTalk } from '@/lib/bot-dingtalk-state'
import type { Bot } from '../../../../shared/bot-types'
import { BotAppBrandLogo } from '../bots/apps/BotAppBrandLogo'
import { connectorDescription } from '../bots/connectors/bot-connector-descriptions'
import { BotDingTalkSetupDialog } from '../bots/dingtalk/BotDingTalkSetupDialog'
import {
  NativeChatCardActions,
  NativeChatCardFrame,
  NativeChatCardStatus
} from './NativeChatCardFrame'
import { NativeChatOfferActions, useNativeChatOffer } from './NativeChatOfferActions'

export function NativeChatDingTalkOfferCard({
  bot,
  messageId
}: {
  bot: Bot
  messageId: string
}): React.JSX.Element {
  const t = useTranslate()
  const answering = useNativeChatOffer(bot.id, messageId)
  const [setupOpen, setSetupOpen] = useState(false)
  const config = bot.dingtalk ?? null
  const view = useBotDingTalk(bot, config !== null)
  const connected = config !== null
  const label = t('bots.dingtalk.name', 'DingTalk')
  const appName = (view.status === 'ready' ? view.dingtalk.appName : undefined) ?? config?.appName
  const streamStatus = view.status === 'ready' ? view.dingtalk.status : null

  const statusNode = connected ? (
    streamStatus === 'auth_failed' ? (
      <NativeChatCardStatus tone="warning">
        {t('bots.dingtalk.status.authFailed', 'Auth failed')}
      </NativeChatCardStatus>
    ) : (
      <NativeChatCardStatus tone="success">
        {t('components.native-chat.connectorOffer.connected', 'Connected')}
      </NativeChatCardStatus>
    )
  ) : null

  const footer = connected ? (
    <NativeChatCardActions>
      <Button type="button" variant="outline" size="sm" onClick={() => setSetupOpen(true)}>
        {t('bots.dingtalk.card.editConfig', 'Edit settings')}
      </Button>
    </NativeChatCardActions>
  ) : (
    <NativeChatOfferActions offer={answering}>
      <Button type="button" size="sm" onClick={() => setSetupOpen(true)}>
        {t('components.native-chat.connectorOffer.connectService', 'Connect {{service}}', {
          service: label
        })}
      </Button>
    </NativeChatOfferActions>
  )

  return (
    <NativeChatCardFrame
      avatar={
        <span className="mt-0.5">
          <BotAppBrandLogo app={{ id: 'dingtalk', Icon: DingTalkIcon }} />
        </span>
      }
      heading={t('components.native-chat.connectorOffer.heading', 'Connect a service')}
      status={statusNode}
      title={connected && appName ? `${label} · ${appName}` : label}
      footer={footer}
    >
      {connected ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.dingtalk.offer.connectedDetail',
            'Connected via local DingTalk Stream (no Orca Cloud sign-in needed).'
          )}
        </p>
      ) : (
        <p className="mt-0.5">{connectorDescription('dingtalk')}</p>
      )}
      {setupOpen ? (
        <BotDingTalkSetupDialog
          bot={bot}
          open={setupOpen}
          onOpenChange={setSetupOpen}
          onSaved={() => void refreshBotDingTalk(bot)}
        />
      ) : null}
    </NativeChatCardFrame>
  )
}
