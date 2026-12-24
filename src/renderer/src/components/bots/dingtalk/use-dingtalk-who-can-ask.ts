import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useBotDingTalk } from '@/lib/bot-dingtalk-state'
import {
  BOT_MAX_MEMBERS,
  botMembersFrom,
  dingtalkMembersOf,
  type Bot,
  type BotMember
} from '../../../../../shared/bot-types'
import type { DingTalkUnauthorizedAttempt } from '../../../../../shared/dingtalk/dingtalk-connector-types'
import type { BotPeopleFound } from '../../../../../shared/bots/bot-people-found'
import type { BotWhoCanAskService } from '../BotWhoCanAskList'

/** Parses manual input like `"012345 张三"`, `"012345, 张三"`, or `"012345"` into a member candidate. */
export function parseDingTalkMemberQuery(
  rawQuery: string
): { id: string; name: string; handle: string } | null {
  const trimmed = rawQuery.trim()
  if (!trimmed) {
    return null
  }
  const parts = trimmed.split(/[\s,，]+/).filter(Boolean)
  const id = parts[0]?.trim() ?? ''
  if (!id || id.length > 128) {
    return null
  }
  const name = parts.slice(1).join(' ').trim() || id
  return { id, name, handle: id }
}

function buildSearchMatches(
  query: string,
  recentUnauthorized: readonly DingTalkUnauthorizedAttempt[]
): BotPeopleFound {
  const needle = query.trim().toLowerCase()
  const members: BotPeopleFound['members'] = []
  const seen = new Set<string>()

  for (const attempt of recentUnauthorized) {
    const label = attempt.nick || attempt.staffId
    if (
      !needle ||
      attempt.staffId.toLowerCase().includes(needle) ||
      label.toLowerCase().includes(needle)
    ) {
      if (!seen.has(attempt.staffId)) {
        seen.add(attempt.staffId)
        members.push({
          id: attempt.staffId,
          name: label,
          handle: attempt.staffId
        })
      }
    }
  }

  const manual = parseDingTalkMemberQuery(query)
  if (manual && !seen.has(manual.id)) {
    members.push(manual)
  }

  return { members, complete: false }
}

const EMPTY_UNAUTHORIZED: readonly DingTalkUnauthorizedAttempt[] = []

/** Who can ask the bot on DingTalk: recent arrivals + direct `staffId [name]` entry. */
export function useDingTalkWhoCanAsk(bot: Bot): BotWhoCanAskService {
  const t = useTranslate()
  const config = bot.dingtalk ?? null
  const view = useBotDingTalk(bot, config !== null)
  const clientId = config?.clientId ?? null
  const appName = config?.appName ?? null
  const ownerId = config?.ownerStaffId ?? null
  const recentUnauthorized =
    view.status === 'ready' ? view.dingtalk.recentUnauthorized : EMPTY_UNAUTHORIZED

  return useMemo(
    (): BotWhoCanAskService => ({
      listed: (members: readonly BotMember[]) =>
        clientId === null
          ? botMembersFrom(members, 'dingtalk')
          : dingtalkMembersOf(members, clientId),
      stamp:
        clientId === null ? { source: 'dingtalk' } : { source: 'dingtalk', workspaceId: clientId },
      max: BOT_MAX_MEMBERS,
      search: async (query: string) => ({
        ok: true,
        value: buildSearchMatches(query, recentUnauthorized)
      }),
      errorMessage: (code: string) => code,
      searchPlaceholder: t(
        'bots.dingtalk.whoCanAsk.searchPlaceholder',
        'Enter staffId or "staffId Name"'
      ),
      peopleHeading: t('bots.dingtalk.whoCanAsk.peopleHeading', 'DingTalk members'),
      noMatch: (query: string) => ({
        title: t('bots.dingtalk.whoCanAsk.noMatchTitle', 'No matching member for “{{query}}”', {
          query
        }),
        detail: t(
          'bots.dingtalk.whoCanAsk.noMatchDetail',
          'Type a DingTalk staffId (optionally followed by a name) to add them directly.'
        )
      }),
      idleHint: {
        title: t('bots.dingtalk.whoCanAsk.idleTitle', 'Add by DingTalk staffId'),
        detail: t(
          'bots.dingtalk.whoCanAsk.idleDetail',
          'Type a staffId or "staffId Name" (for example: 012345 Alice), or approve recent senders on the card.'
        )
      },
      ownerId,
      ownerName: ownerId,
      kind: 'dingtalk',
      connector: t('bots.dingtalk.name', 'DingTalk'),
      workspace: appName,
      outsiders:
        config === null
          ? null
          : config.accessMode === 'any_member'
            ? t(
                'bots.dingtalk.whoCanAsk.outsidersAnyMember',
                'Anyone in your DingTalk organization can message this bot.'
              )
            : t(
                'bots.dingtalk.whoCanAsk.outsidersAllowlist',
                'Unauthorized DingTalk users are silently ignored and recorded below for one-click approval.'
              ),
      notYet: t(
        'bots.dingtalk.whoCanAsk.notYet',
        'Connect DingTalk first to manage authorized members.'
      ),
      accessRequests: null
    }),
    [clientId, appName, ownerId, config, recentUnauthorized, t]
  )
}
