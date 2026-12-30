import React, { useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { DingTalkIcon } from '@/components/icons/DingTalkIcon'
import { useTranslate } from '@/i18n/use-translate'
import {
  refreshBotDingTalk,
  removeDingTalkConfig,
  toggleDingTalkConnection,
  useBotDingTalk
} from '@/lib/bot-dingtalk-state'
import type { Bot } from '../../../../../shared/bot-types'
import { BotConnectorRow, type BotConnectorFix } from '../connectors/BotConnectorRow'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { dingTalkCardFace, type DingTalkCardNextAction } from './bot-dingtalk-card-face'
import { BotDingTalkSection } from './BotDingTalkSection'
import { BotDingTalkSetupDialog } from './BotDingTalkSetupDialog'
import { useDingTalkWhoCanAsk } from './use-dingtalk-who-can-ask'

export function BotDingTalkCard({
  bot,
  title,
  defaultOpen
}: {
  bot: Bot
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const view = useBotDingTalk(bot, Boolean(bot.dingtalk))
  const people = useDingTalkWhoCanAsk(bot)
  const [setupOpen, setSetupOpen] = useState(false)
  const [removing, setRemoving] = useState(false)

  const state = view.status === 'ready' ? view.dingtalk : null
  const face = dingTalkCardFace(bot.dingtalk, view, t)
  const appName = state?.appName ?? bot.dingtalk?.appName ?? t('bots.dingtalk.name', 'DingTalk')
  const disconnected = state?.status === 'disconnected' || bot.dingtalk?.disconnected === true

  const handleConnect = async (): Promise<void> => {
    const result = await toggleDingTalkConnection(bot, true)
    if (!result.ok) {
      toast.error(result.error)
    }
  }

  const handleRemove = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('bots.dingtalk.card.removeTitle', 'Remove DingTalk from {{name}}?', {
        name: bot.name
      }),
      description: t(
        'bots.dingtalk.card.removeDescription',
        'This disconnects the local Stream client and deletes the saved Client Secret from this computer. The app in DingTalk Open Platform is not deleted.'
      ),
      confirmLabel: t('bots.dingtalk.card.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    setRemoving(true)
    const result = await removeDingTalkConfig(bot)
    setRemoving(false)
    if (!result.ok) {
      toast.error(result.error)
    }
  }

  const fixes: Record<Exclude<DingTalkCardNextAction, null>, BotConnectorFix> = {
    retry: {
      label: t('bots.dingtalk.card.retry', 'Try again'),
      onClick: () => void refreshBotDingTalk(bot)
    },
    reconnect: {
      label: t('bots.dingtalk.card.retry', 'Try again'),
      onClick: () => void handleConnect()
    },
    update: {
      label: t('bots.dingtalk.card.updateCredentials', 'Update credentials'),
      onClick: () => setSetupOpen(true)
    },
    connect: {
      label: t('bots.dingtalk.card.connect', 'Connect'),
      onClick: () => void handleConnect()
    }
  }

  return (
    <BotConnectorRow
      bot={bot}
      connector={{ id: 'dingtalk', Icon: DingTalkIcon }}
      name={title ?? appName}
      description={face.description}
      status={face.status}
      checking={face.checking}
      fix={face.next ? fixes[face.next] : null}
      howToAsk={t(
        'bots.dingtalk.card.howToAsk',
        'Mention <code>@{{name}}</code> in a DingTalk group, or send it a direct message.',
        { name: appName }
      )}
      people={people}
      body={
        <BotDingTalkSection
          bot={bot}
          state={state}
          people={people}
          onEdit={() => setSetupOpen(true)}
        />
      }
      defaultOpen={defaultOpen}
      update={{
        label: t('bots.dingtalk.card.editConfig', 'Edit settings'),
        onClick: () => setSetupOpen(true)
      }}
      remove={{
        label: t('bots.dingtalk.card.removeConfirm', 'Remove'),
        onSelect: () => void handleRemove(),
        disabled: removing
      }}
      add={
        disconnected
          ? {
              label: t('bots.dingtalk.card.connect', 'Connect'),
              onClick: () => void handleConnect()
            }
          : null
      }
    >
      {setupOpen ? (
        <BotDingTalkSetupDialog
          bot={bot}
          open={setupOpen}
          onOpenChange={setSetupOpen}
          onSaved={() => void refreshBotDingTalk(bot)}
        />
      ) : null}
    </BotConnectorRow>
  )
}
