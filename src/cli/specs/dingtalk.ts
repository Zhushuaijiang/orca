import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { TEXT_FILE } from './slack'

export const DINGTALK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['dingtalk', 'status'],
    summary: "Show this bot's local DingTalk Stream connection status",
    usage: 'orca dingtalk status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      "Run from a bot's chat. DingTalk connects directly from this host via Stream mode without Orca Cloud."
    ]
  },
  {
    path: ['dingtalk', 'groups'],
    summary: 'List DingTalk groups this bot has interacted with (as refs for `orca dingtalk post`)',
    usage: 'orca dingtalk groups [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Each row prints `dingtalk:group:<openConversationId>` followed by the group title.']
  },
  {
    path: ['dingtalk', 'post'],
    summary: 'Post a Markdown message to a DingTalk group or user as this bot',
    usage: 'orca dingtalk post --to <ref> (--text <text> | --text-file <path|->) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'to', 'text', 'text-file'],
    notes: [
      'Pass a group ref from `orca dingtalk groups` (`dingtalk:group:<openConversationId>`) or a user ref (`dingtalk:dm:<staffId>`).',
      'To reply in the DingTalk conversation that woke this run, use `orca bot reply` instead.',
      TEXT_FILE
    ]
  }
]
