import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentLaunchPreferences } from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { automationTerminalLaunchInputs } from '../../../shared/automations/launch/automation-launch-setup'
import { hostQualifiedRepoSelector } from '../../runtime/workspaces/catalog/runtime-repo-selector'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { buildAutomationWorkspaceProvenance } from '../../../shared/automations/ownership/automation-workspace-provenance'
import type { Repo } from '../../../shared/repository/repo-types'
import { tokenizeStartupCommand } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import {
  readCodexTopLevelModel,
  readCodexTopLevelModelProvider
} from '../../codex/structured/launch/codex-model-provider-config'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

type HeadlessAutomationRunForWorkspace = Pick<AutomationRun, 'id' | 'title' | 'scheduledFor'>
type RuntimeCreateManagedWorktreeArgs = Parameters<OrcaRuntimeService['createManagedWorktree']>[0]

export const YUNXIAO_OPENAI_SOL_LAUNCH_PREFERENCES = {
  model: 'gpt-5.6-terra',
  effort: 'medium'
} as const satisfies AgentLaunchPreferences

export function resolveHeadlessAutomationLaunchPreferences(
  automation: Pick<Automation, 'agentId' | 'yunxiaoTodoPool'>,
  codex?: { agentArgs?: string | null; config?: string | null }
): AgentLaunchPreferences | undefined {
  if (automation.agentId !== 'codex' || automation.yunxiaoTodoPool?.kind !== 'yunxiao-todo-pool') {
    return undefined
  }

  const tokens = codex?.agentArgs?.trim()
    ? tokenizeStartupCommand(codex.agentArgs.trim(), 'posix')
    : null
  if (tokens && !tokens.ok) {
    return undefined
  }
  const argv = tokens?.tokens ?? []
  const config = codex?.config ?? ''
  const model = readCodexArgValue(argv, ['-m', '--model']) ?? readCodexTopLevelModel(config)
  const provider =
    readCodexConfigOverride(argv, 'model_provider') ??
    readCodexTopLevelModelProvider(config) ??
    'openai'

  // Why: Kimi, GLM and other OpenAI-compatible providers may accept Codex's
  // transport but not its model_reasoning_effort setting. Only downgrade a
  // model/provider pair whose semantics Orca knows; preserve everything else.
  return provider.toLowerCase() === 'openai' && model?.toLowerCase() === 'gpt-5.6-sol'
    ? YUNXIAO_OPENAI_SOL_LAUNCH_PREFERENCES
    : undefined
}

function readCodexArgValue(tokens: readonly string[], aliases: readonly string[]): string | null {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      break
    }
    if (aliases.includes(token)) {
      return tokens[index + 1] ?? null
    }
    for (const alias of aliases) {
      if (token.startsWith(`${alias}=`)) {
        return token.slice(alias.length + 1)
      }
      if (alias.length === 2 && token.startsWith(alias) && token.length > alias.length) {
        return token.slice(alias.length)
      }
    }
  }
  return null
}

function readCodexConfigOverride(tokens: readonly string[], key: string): string | null {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      break
    }
    const value =
      token === '-c' || token === '--config'
        ? tokens[index + 1]
        : token.startsWith('-c=')
          ? token.slice(3)
          : token.startsWith('-c')
            ? token.slice(2)
            : token.startsWith('--config=')
              ? token.slice('--config='.length)
              : undefined
    if (value?.startsWith(`${key}=`)) {
      return value.slice(key.length + 1).replace(/^['"]|['"]$/g, '')
    }
    if (token === '-c' || token === '--config') {
      index += 1
    }
  }
  return null
}

export function buildHeadlessAutomationWorkspaceName(
  runTitle: string,
  scheduledFor: number
): string {
  // Bound names for branch/path displays while retaining a deterministic run timestamp.
  const slug = runTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
  const stamp = new Date(scheduledFor).toISOString().replace(/[-:]/g, '').slice(0, 13)
  return `auto-${slug || 'run'}-${stamp}`
}

export function buildAutomationWorktreeCreateArgs({
  automation,
  run,
  repo,
  launchPreferences,
  createdAt = Date.now()
}: {
  automation: Automation
  run: HeadlessAutomationRunForWorkspace
  repo: Repo
  launchPreferences?: AgentLaunchPreferences
  createdAt?: number
}): RuntimeCreateManagedWorktreeArgs {
  const setup = automationTerminalLaunchInputs(automation)
  return {
    repoSelector: hostQualifiedRepoSelector(`id:${repo.id}`, getRepoExecutionHostId(repo)),
    name: buildHeadlessAutomationWorkspaceName(run.title, run.scheduledFor),
    baseBranch: automation.baseBranch ?? undefined,
    setupDecision: automation.setupDecision ?? 'skip',
    // Only the approved content runs; a branch that changed it skips setup.
    ...(automation.setupTrustHash ? { approvedSetupHash: automation.setupTrustHash } : {}),
    activate: false,
    createdWithAgent: automation.agentId,
    startupAgent: automation.agentId,
    startupPrompt: automation.prompt,
    startupLaunchPreferences: launchPreferences,
    startupSuppressUpdatePrompt: true,
    startupTitle: run.title,
    ...(setup.extraAgentArgs ? { startupExtraAgentArgs: setup.extraAgentArgs } : {}),
    ...(setup.agentArgs !== undefined ? { startupAgentArgs: setup.agentArgs } : {}),
    ...(setup.sessionOptions ? { startupSessionOptions: setup.sessionOptions } : {}),
    telemetrySource: 'unknown',
    automationProvenance: buildAutomationWorkspaceProvenance(automation, run, repo, createdAt)
  }
}

export async function resolveForkAutomationLaunchPreferences(
  store: Pick<Store, 'getSettings'>,
  automation: Pick<Automation, 'agentId' | 'yunxiaoTodoPool'>
): Promise<AgentLaunchPreferences | undefined> {
  let codexConfig: string | null = null
  if (automation.agentId === 'codex' && automation.yunxiaoTodoPool?.kind === 'yunxiao-todo-pool') {
    try {
      codexConfig = await readFile(join(getSystemCodexHomePath(), 'config.toml'), 'utf8')
    } catch {
      // Missing/unreadable config is fail-open: keep the configured launch.
    }
  }
  return resolveHeadlessAutomationLaunchPreferences(automation, {
    agentArgs: store.getSettings().agentDefaultArgs?.codex,
    config: codexConfig
  })
}
