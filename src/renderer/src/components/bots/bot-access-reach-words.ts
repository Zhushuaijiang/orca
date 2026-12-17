import type React from 'react'
import { GitPullRequest, Laptop, Mail, MessageSquare, ShieldCheck, SquarePen } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import {
  NATIVE_CHAT_PERMISSION_MODE_ICONS,
  nativeChatPermissionModeDescription,
  nativeChatPermissionModeLabel
} from '@/components/native-chat/session/options/controls/native-chat-permission-mode-labels'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_ACCESS_COPY, type BotAccessCopyId } from '../../../../shared/bots/bot-access-copy'
import {
  CONNECTOR_REACH_COPY,
  GOOGLE_REACH_COPY,
  type BotAccessConnector,
  type BotReachLine
} from '../../../../shared/bots/bot-access-reach'
import { finalSentenceStop, joinSentences } from '../../../../shared/text/sentence-joining'
import { botAgentLabel } from './bot-presentation'

export const botAccessCopy = (
  t: Translate,
  id: BotAccessCopyId,
  values: Record<string, unknown> = {}
): string => t(`bots.access.${id}`, BOT_ACCESS_COPY[id], values)

const CONNECTOR_ICON: Record<BotAccessConnector, React.ElementType> = {
  linear: SquarePen,
  slack: MessageSquare,
  dingtalk: MessageSquare,
  github: GitPullRequest
}

function permissionWords(
  t: Translate,
  bot: Bot,
  line: Extract<BotReachLine, { kind: 'permission' }>
): { title: string; detail: string; Icon: React.ElementType } {
  const { mode, fellBackFrom } = line.permission
  const notes = line.notes.map((id) =>
    botAccessCopy(t, id, {
      name: bot.name,
      agent: botAgentLabel(bot.agent),
      mode: fellBackFrom ? nativeChatPermissionModeLabel(fellBackFrom, t) : ''
    })
  )
  if (!mode) {
    return {
      title: botAccessCopy(t, 'reachPermissionUnknown'),
      detail: joinSentences(notes),
      Icon: ShieldCheck
    }
  }
  const description = nativeChatPermissionModeDescription(mode, bot.agent, t)
  return {
    title: botAccessCopy(t, 'reachPermission', { mode: nativeChatPermissionModeLabel(mode, t) }),
    detail: joinSentences([`${description}${finalSentenceStop(description)}`, ...notes]),
    Icon: NATIVE_CHAT_PERMISSION_MODE_ICONS[mode]
  }
}

export function botAccessReachWords(
  t: Translate,
  bot: Bot,
  line: BotReachLine,
  place: { computer: string }
): { title: string; detail?: string; Icon: React.ElementType } {
  switch (line.kind) {
    case 'computer':
      return {
        title: botAccessCopy(t, 'reachComputer', place),
        detail: botAccessCopy(t, 'reachComputerDetail'),
        Icon: Laptop
      }
    case 'permission':
      return permissionWords(t, bot, line)
    case 'connector':
      return {
        title: botAccessCopy(t, CONNECTOR_REACH_COPY[line.connector], { name: bot.name }),
        Icon: CONNECTOR_ICON[line.connector]
      }
    case 'google':
      return { title: botAccessCopy(t, GOOGLE_REACH_COPY[line.area ?? 'unknown']), Icon: Mail }
  }
}
