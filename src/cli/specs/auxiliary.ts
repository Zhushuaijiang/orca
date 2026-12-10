import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const AUXILIARY_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['auxiliary', 'discuss'],
    summary:
      'Discuss requirement evidence with the configured research, architecture, review and decomposition models',
    usage:
      'orca auxiliary discuss --prompt-file <evidence> [--worktree <selector>] [--primary-agent <agent>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'prompt', 'prompt-file', 'worktree', 'primary-agent'],
    notes: [
      'Read-only discussion; a blocked or unclear decision returns a non-zero exit code. Each stage reports its actual agent and model.'
    ]
  },
  ...(['route', 'auto'] as const).map((action) => ({
    path: ['auxiliary', action],
    summary:
      action === 'auto'
        ? 'Classify a task and execute its configured auxiliary route'
        : 'Classify a task and inspect its configured route',
    usage: `orca auxiliary ${action} --prompt <text> [--worktree <selector>] [--primary-agent <agent>] [--json]`,
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'prompt',
      'prompt-file',
      'worktree',
      'primary-agent',
      'image',
      'from',
      'run',
      'retry-request'
    ],
    repeatableFlags: ['image'],
    identityFlagRoles: { from: 'caller' as const },
    notes: [
      'Routing must be enabled in Auxiliary models. Uncertain classifications remain with the primary agent.',
      'Pass --image <path> for each supplied image; images route to the vision task and its configured agent and model.',
      'Auto starts supervised workers for file-changing tasks; inspect and settle the returned Dispatch before retrying.'
    ]
  })),
  {
    path: ['auxiliary', 'history'],
    summary: 'Read automatic routing decisions for a workspace',
    usage: 'orca auxiliary history [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['auxiliary', 'run'],
    summary: 'Run a task with its configured auxiliary agent and model',
    usage: 'orca auxiliary run <task> --prompt <text> [--worktree <selector>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'task',
      'prompt',
      'prompt-file',
      'worktree',
      'image',
      'primary-agent',
      'from',
      'run',
      'retry-request'
    ],
    positionalArgs: ['task'],
    repeatableFlags: ['image'],
    identityFlagRoles: { from: 'caller' },
    notes: [
      'Use --prompt-file to read a UTF-8 prompt from a local file.',
      'The selected workspace host executes the task. Older hosts must be updated to support auxiliary.generate.',
      'Git repair tasks and guarded skill maintenance use their existing workflows.',
      'Implementation and testing start supervised workers using their task-specific model and effort. The caller must supervise settlement.'
    ],
    examples: [
      'orca auxiliary run decomposition --prompt "Plan the migration"',
      'orca auxiliary run review --prompt-file changes.txt --worktree active --json',
      'orca auxiliary run vision --image /workspace/screen.png --prompt "Describe this screen"'
    ]
  }
]
