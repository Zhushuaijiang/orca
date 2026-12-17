// `orca dingtalk status|groups|post`: local DingTalk Stream bot commands (no Orca Cloud required).
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readMessageText } from '../slack/slack-action-args'
import { newPostId } from '../slack/slack-action-files'

const DINGTALK_TIMEOUT_MS = 60_000

function requireBotSession(): string {
  const sessionId = readInjectedAgentSessionId()
  if (!sessionId) {
    throw new RuntimeClientError(
      'invalid_argument',
      "This isn't a bot's chat. `orca dingtalk` acts as a bot: run it from a bot's chat or one of its automation runs."
    )
  }
  return sessionId
}

type DingTalkStatusResult = {
  bot: string
  configured: boolean
  connected: boolean
  status: string
  appName?: string
  gap?: string
}

type DingTalkGroupsResult = {
  bot: string
  groups: { ref: string; openConversationId: string; title: string; updatedAt: number }[]
}

export const DINGTALK_HANDLERS: Record<string, CommandHandler> = {
  'dingtalk status': async ({ client, json }) => {
    const callerSessionId = requireBotSession()
    const result = await client.call<DingTalkStatusResult>(
      'dingtalk.status',
      { callerSessionId },
      { timeoutMs: DINGTALK_TIMEOUT_MS }
    )
    printResult(result, json, (value) => {
      if (!value.configured) {
        return `${value.bot}: DingTalk is not configured. Run \`orca bot connectors --offer dingtalk\`.`
      }
      const state = value.connected ? 'Connected' : `Not connected (${value.status})`
      const label = value.appName ? ` (${value.appName})` : ''
      const gap = value.gap ? ` — ${value.gap}` : ''
      return `${value.bot}${label}: ${state}${gap}`
    })
  },
  'dingtalk groups': async ({ client, json }) => {
    const callerSessionId = requireBotSession()
    const result = await client.call<DingTalkGroupsResult>(
      'dingtalk.groups',
      { callerSessionId },
      { timeoutMs: DINGTALK_TIMEOUT_MS }
    )
    printResult(result, json, (value) => {
      if (value.groups.length === 0) {
        return `No DingTalk groups recorded yet for ${value.bot}. Mention the bot in a DingTalk group first.`
      }
      return value.groups.map((group) => `${group.ref}  ${group.title}`).join('\n')
    })
  },
  'dingtalk post': async ({ flags, client, json, cwd }) => {
    const callerSessionId = requireBotSession()
    const to = getRequiredStringFlag(flags, 'to')
    const text = await readMessageText(flags, cwd, true)
    const result = await client.call<{ status: 'posted'; target: string }>(
      'dingtalk.post',
      { callerSessionId, to, text, postId: newPostId() },
      { timeoutMs: DINGTALK_TIMEOUT_MS }
    )
    printResult(result, json, (value) => `Posted to DingTalk (${value.target}).`)
  }
}
