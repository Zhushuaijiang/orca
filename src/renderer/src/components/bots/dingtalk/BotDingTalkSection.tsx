import React, { useState } from 'react'
import { Plug, Settings2, ShieldAlert, TriangleAlert, Unplug, UserCheck, Users } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import {
  approveDingTalkSender,
  saveAndNotifyDingTalk,
  toggleDingTalkConnection
} from '@/lib/bot-dingtalk-state'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotDingTalkStateView } from '../../../../../shared/dingtalk/dingtalk-connector-types'
import { AttentionDot } from '../needs-you/AttentionDot'
import { BotConnectorSection } from '../connectors/bot-connector-people'
import { BotWhoCanAskList, type BotWhoCanAskService } from '../access/BotWhoCanAskList'

export function BotDingTalkSection({
  bot,
  state,
  people,
  onEdit
}: {
  bot: Bot
  state: BotDingTalkStateView | null
  people: BotWhoCanAskService
  onEdit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const config = bot.dingtalk
  const disconnected = state?.status === 'disconnected' || config?.disconnected === true
  const recentUnauthorized = state?.recentUnauthorized ?? []
  const knownGroups = state?.knownGroups ?? []
  const allowedGroupIds = config?.allowedGroupIds ?? []

  const handleToggleConnection = async (): Promise<void> => {
    setBusyKey('toggle')
    const result = await toggleDingTalkConnection(bot, disconnected)
    setBusyKey(null)
    if (!result.ok) {
      toast.error(result.error)
    }
  }

  const handleApprove = async (
    staffId: string,
    name: string | undefined,
    role: 'owner' | 'member'
  ): Promise<void> => {
    setBusyKey(`approve:${role}:${staffId}`)
    const result = await approveDingTalkSender(bot, {
      botId: bot.id,
      staffId,
      ...(name ? { name } : {}),
      role
    })
    setBusyKey(null)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    toast.success(
      role === 'owner'
        ? t('bots.dingtalk.card.ownerSetToast', 'Set {{person}} as DingTalk owner.', {
            person: name || staffId
          })
        : t('bots.dingtalk.card.memberApprovedToast', 'Allowed {{person}} to ask {{name}}.', {
            person: name || staffId,
            name: bot.name
          })
    )
  }

  const handleToggleGroup = async (groupId: string, checked: boolean): Promise<void> => {
    if (!config) {
      return
    }
    const next = checked
      ? [...new Set([...allowedGroupIds, groupId])]
      : allowedGroupIds.filter((id) => id !== groupId)
    setBusyKey(`group:${groupId}`)
    const result = await saveAndNotifyDingTalk(bot, {
      botId: bot.id,
      appName: config.appName,
      clientId: config.clientId,
      ownerStaffId: config.ownerStaffId ?? null,
      accessMode: config.accessMode,
      allowedGroupIds: next,
      disconnected: config.disconnected
    })
    setBusyKey(null)
    if (!result.ok) {
      toast.error(result.error)
    }
  }

  return (
    <div className="space-y-4">
      {state?.storageProtection === 'file_acl_only' ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-status-warning/40 bg-status-warning/10 px-2.5 py-2 text-xs text-foreground"
        >
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-status-warning" aria-hidden />
          <span>
            {t(
              'bots.dingtalk.card.fileAclWarning',
              'OS Keychain encryption is unavailable on this host. Client Secret is stored with owner-only file permissions instead.'
            )}
          </span>
        </div>
      ) : null}

      {state?.lastError && (state.status === 'auth_failed' || state.status === 'error') ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-foreground"
        >
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
          <span className="min-w-0 flex-1 break-words">{state.lastError}</span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={busyKey === 'toggle'}
          onClick={() => void handleToggleConnection()}
        >
          {disconnected ? <Plug /> : <Unplug />}
          {disconnected
            ? t('bots.dingtalk.card.connect', 'Connect')
            : t('bots.dingtalk.card.disconnect', 'Disconnect')}
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={onEdit}>
          <Settings2 />
          {t('bots.dingtalk.card.editConfig', 'Edit settings')}
        </Button>
      </div>

      {recentUnauthorized.length > 0 ? (
        <BotConnectorSection
          title={t('bots.dingtalk.card.recentUnauthorizedHeading', 'Recent unauthorized senders')}
          count={recentUnauthorized.length}
        >
          <p className="mb-2 text-xs text-muted-foreground">
            {t(
              'bots.dingtalk.card.recentUnauthorizedNote',
              'These DingTalk users messaged the bot and were silently ignored. Approve trusted people in one click.'
            )}
          </p>
          <ul className="space-y-1.5">
            {recentUnauthorized.map((attempt) => {
              const displayName = attempt.nick || attempt.staffId
              const approving =
                busyKey === `approve:owner:${attempt.staffId}` ||
                busyKey === `approve:member:${attempt.staffId}`
              return (
                <li
                  key={attempt.staffId}
                  className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-background/60 px-2.5 py-1.5 text-xs"
                >
                  <AttentionDot />
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium text-foreground">{displayName}</span>
                    <span className="ml-1.5 font-mono text-muted-foreground">
                      {attempt.staffId}
                    </span>
                    {attempt.groupTitle ? (
                      <span className="ml-1.5 text-muted-foreground">· {attempt.groupTitle}</span>
                    ) : null}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={approving}
                      onClick={() => void handleApprove(attempt.staffId, attempt.nick, 'owner')}
                    >
                      <UserCheck />
                      {t('bots.dingtalk.card.setAsOwner', 'Set as owner')}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={approving}
                      onClick={() => void handleApprove(attempt.staffId, attempt.nick, 'member')}
                    >
                      {t('bots.dingtalk.card.allowSender', 'Allow')}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        </BotConnectorSection>
      ) : null}

      <BotWhoCanAskList bot={bot} service={people} />

      <BotConnectorSection
        title={t('bots.dingtalk.card.groupAllowlistHeading', 'Allowed groups')}
        count={allowedGroupIds.length > 0 ? allowedGroupIds.length : undefined}
      >
        {knownGroups.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {allowedGroupIds.length > 0
              ? t(
                  'bots.dingtalk.card.groupAllowlistConfiguredCount',
                  'Restricted to {{count}} configured group IDs. Edit settings to change them.',
                  { count: allowedGroupIds.length }
                )
              : t(
                  'bots.dingtalk.card.noKnownGroups',
                  'No DingTalk groups recorded yet. @mention the bot in a group and it will appear here for allowlist filtering.'
                )}
          </p>
        ) : (
          <div className="space-y-1.5">
            <p className="text-xs text-muted-foreground">
              {allowedGroupIds.length === 0
                ? t(
                    'bots.dingtalk.card.allGroupsAllowed',
                    'Currently responding in all groups where @mentioned. Check specific groups to restrict access.'
                  )
                : t(
                    'bots.dingtalk.card.onlyCheckedGroups',
                    'Only responding in checked groups below.'
                  )}
            </p>
            <ul className="space-y-1">
              {knownGroups.map((group) => {
                const checked = allowedGroupIds.includes(group.openConversationId)
                const toggling = busyKey === `group:${group.openConversationId}`
                return (
                  <li
                    key={group.openConversationId}
                    className="flex items-center gap-2 rounded-md border border-border/70 px-2.5 py-1.5 text-xs"
                  >
                    <Checkbox
                      checked={checked}
                      disabled={toggling}
                      onCheckedChange={(value) =>
                        void handleToggleGroup(group.openConversationId, value === true)
                      }
                      aria-label={group.title ?? group.openConversationId}
                    />
                    <Users className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {group.title ?? group.openConversationId}
                    </span>
                    <span className="max-w-36 truncate font-mono text-2xs text-muted-foreground">
                      {group.openConversationId}
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </BotConnectorSection>
    </div>
  )
}
