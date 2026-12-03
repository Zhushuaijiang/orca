import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const YUNXIAO_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['yunxiao', 'list'],
    summary: 'List Yunxiao work items',
    usage:
      'orca yunxiao list [--query <text>] [--category Req|Task|Bug|all] [--status <id>]... [--sprint <id>] [--assignee <id|self>] [--participant <id|self>] [--page <n>] [--per-page <n>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'query',
      'category',
      'status',
      'sprint',
      'assignee',
      'participant',
      'page',
      'per-page'
    ],
    repeatableFlags: ['status'],
    examples: [
      'orca yunxiao list --query DFHIS-33412 --json',
      'orca yunxiao list --category Req --assignee self --per-page 20'
    ]
  },
  {
    path: ['yunxiao', 'show'],
    summary: 'Show details for a Yunxiao work item',
    usage: 'orca yunxiao show <id-or-url> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    examples: [
      'orca yunxiao show DFHIS-33412',
      'orca yunxiao show https://devops.aliyun.com/projex/req/DFHIS-33412 --json'
    ]
  },
  {
    path: ['yunxiao', 'todo-pool', 'list'],
    summary: 'List items in the Yunxiao todo pool',
    usage: 'orca yunxiao todo-pool list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['orca yunxiao todo-pool list', 'orca yunxiao todo-pool list --json']
  },
  {
    path: ['yunxiao', 'todo-pool', 'add'],
    summary: 'Resolve Yunxiao work items and add them to the todo pool',
    usage: 'orca yunxiao todo-pool add <id-or-url>... [--run] [--automation <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'run', 'automation'],
    positionalArgs: ['id'],
    variadicPositional: true,
    repeatableFlags: ['id'],
    booleanFlags: ['run'],
    notes: [
      'Resolves each work item ID or devops.aliyun.com URL automatically before adding it to the todo pool.',
      'Pass --run to trigger an enabled Yunxiao todo pool automation immediately after adding.'
    ],
    examples: [
      'orca yunxiao todo-pool add DFHIS-33412',
      'orca yunxiao todo-pool add DFHIS-33412 https://devops.aliyun.com/projex/req/DFHIS-33413 --run --json'
    ]
  },
  {
    path: ['yunxiao', 'todo-pool', 'update'],
    summary: 'Update a Yunxiao todo pool item',
    usage:
      'orca yunxiao todo-pool update <id> [--status <status>] [--order <n>] [--notes <text>] [--last-error <text|null>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'status', 'order', 'notes', 'last-error'],
    positionalArgs: ['id'],
    examples: [
      'orca yunxiao todo-pool update DFHIS-33412 --status ready-to-build --order 1',
      'orca yunxiao todo-pool update DFHIS-33412 --notes "Prioritize for today" --json'
    ]
  },
  {
    path: ['yunxiao', 'todo-pool', 'remove'],
    destructive: true,
    aliases: [['yunxiao', 'todo-pool', 'rm']],
    summary: 'Remove an item from the Yunxiao todo pool',
    usage: 'orca yunxiao todo-pool remove <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    examples: [
      'orca yunxiao todo-pool remove DFHIS-33412',
      'orca yunxiao todo-pool rm DFHIS-33412 --json'
    ]
  },
  {
    path: ['yunxiao', 'todo-pool', 'run'],
    summary: 'Run the enabled Yunxiao todo pool automation now',
    usage: 'orca yunxiao todo-pool run [--automation <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'automation'],
    examples: [
      'orca yunxiao todo-pool run',
      'orca yunxiao todo-pool run --automation auto-1 --json'
    ]
  }
]
