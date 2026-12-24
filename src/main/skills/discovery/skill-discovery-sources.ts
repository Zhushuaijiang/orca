import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { SkillProvider } from '../../../shared/skills/discovery/skills'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { UNIVERSAL_AGENT_SKILL_HOME_DIRECTORY } from '../../shared/agent-skill-home-directories'
import { extraAgentHomeSkillSources } from './agent-home-skill-sources'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import { stablePathId } from './skill-discovery-classification'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { resolveXdgAppConfigDirectory } from '../../../shared/agent-launch/environment/xdg-app-config-directory'
import {
  resolveDefaultHermesSkillsRoot,
  resolveEnvironmentHomeSkillsRoot,
  resolveEnvironmentSkillProviderRoots,
  resolveHomeSkillFolderRoot,
  resolveQwenCodeSkillsRoot
} from '../providers/skill-provider-runtime-roots'
import {
  createSkillScanRoot as source,
  linkedSkillsFolderSources,
  providerHomeSources,
  providerRepoSources,
  type SkillDiscoveryPathApi,
  type SkillScanRoot
} from './skill-discovery-provider-sources'

export type { SkillScanRoot }

// Home folders these agents also read; they install into the canonical `~/.agents/skills` root.
const HOME_SKILL_FOLDERS: readonly (readonly [AgentType, string, readonly string[]])[] = [
  ['gemini', 'Gemini CLI home', ['.gemini', 'skills']],
  ['droid', 'Droid home', ['.factory', 'skills']],
  ['pi', 'Pi home', ['.pi', 'agent', 'skills']],
  ['omp', 'OMP home', ['.omp', 'agent', 'skills']],
  ['qoder', 'Qoder home', ['.qoder', 'skills']],
  ['prime-agent', 'Prime Agent home', ['.prime', 'agent', 'skills']],
  ['copilot', 'Copilot home', ['.copilot', 'skills']],
  ['dsh', 'DSH home', ['.dsh', 'skills']]
]

// Project folders these agents also read; they install into the canonical `.agents/skills` root.
const PROJECT_SKILL_FOLDERS: readonly (readonly [AgentType, string, SkillProvider[]])[] = [
  ['codex', '.codex', ['codex']],
  ['cursor', '.cursor', ['agent-skills']],
  ['droid', '.factory', ['agent-skills']],
  ['copilot', '.github', ['agent-skills']],
  ['qoder', '.qoder', ['agent-skills']],
  ['opencode', '.opencode', ['agent-skills']],
  ['prime-agent', '.prime/agent', ['agent-skills']],
  ['omp', '.omp', ['agent-skills']],
  ['dsh', '.dsh', ['agent-skills']],
  ['qwen-code', '.qwen', ['agent-skills']]
]

export function buildSkillDiscoverySources(
  args: {
    homeDir?: string
    cwd?: string
    repos?: Repo[]
    includeCwd?: boolean
    pathApi?: SkillDiscoveryPathApi
    providerRootOverrides?: SkillProviderRootOverrides
    /** A bot home's linked-project skills folder, which every chat of that bot loads. */
    linkedSkillsFolder?: string
  } = {}
): SkillScanRoot[] {
  const pathApi = args.pathApi ?? { basename, join }
  const home = args.homeDir ?? homedir()
  const cwd = args.cwd ?? process.cwd()
  const providerRootOverrides =
    args.providerRootOverrides ?? (args.pathApi ? {} : resolveEnvironmentSkillProviderRoots())
  // Read host env overrides only on this process's host; a custom path adapter describes another host with POSIX defaults.
  const hermesSkillsRoot = args.pathApi
    ? pathApi.join(home, '.hermes', 'skills')
    : (resolveEnvironmentHomeSkillsRoot('HERMES_HOME') ??
      resolveDefaultHermesSkillsRoot({ homeDir: home }))
  const qwenCodeSkillsRoot = args.pathApi
    ? pathApi.join(home, '.qwen', 'skills')
    : resolveQwenCodeSkillsRoot(home)
  const openCodeSkillsRoot = args.pathApi
    ? pathApi.join(home, '.config', 'opencode', 'skills')
    : join(
        resolveOpenCodeConfigDirectory({ XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }, home),
        'skills'
      )
  const museSkillsRoot = args.pathApi
    ? pathApi.join(home, '.config', 'muse', 'skills')
    : join(
        resolveXdgAppConfigDirectory(
          { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME },
          home,
          'muse'
        ),
        'skills'
      )
  const roots: SkillScanRoot[] = [
    // Why: Codex reads `.agents/skills` today; this legacy home still holds older installs.
    source(
      'home-codex',
      'Codex home',
      pathApi.join(home, '.codex', 'skills'),
      'home',
      ['codex'],
      'codex'
    ),
    source(
      'home-agents',
      'Agent skills home',
      pathApi.join(home, ...UNIVERSAL_AGENT_SKILL_HOME_DIRECTORY),
      'home',
      ['agent-skills'],
      null
    ),
    source(
      'codex-plugin-cache',
      'Codex plugin cache',
      pathApi.join(home, '.codex', 'plugins', 'cache'),
      'plugin',
      ['codex', 'agent-skills'],
      'codex'
    ),
    // Provider home roots also receive global npx installs; canonical roots alone miss them.
    // WSL walks each root in the guest, where a relocated home linked to the default one cannot be
    // folded into one scan, so it keeps the relocated root alone.
    ...providerHomeSources(home, pathApi, providerRootOverrides, !args.pathApi),
    ...HOME_SKILL_FOLDERS.map(([owner, label, segments]) =>
      source(
        `home-${owner}`,
        label,
        args.pathApi
          ? pathApi.join(home, ...segments)
          : resolveHomeSkillFolderRoot(owner, home, segments),
        'home',
        ['agent-skills'],
        owner
      )
    ),
    source(
      'home-qwen-code',
      'Qwen Code home',
      qwenCodeSkillsRoot,
      'home',
      ['agent-skills'],
      'qwen-code'
    ),
    source('home-muse', 'Muse home', museSkillsRoot, 'home', ['agent-skills'], 'muse'),
    source(
      'home-opencode',
      'OpenCode home',
      openCodeSkillsRoot,
      'home',
      ['agent-skills'],
      'opencode'
    ),
    source('home-hermes', 'Hermes home', hermesSkillsRoot, 'home', ['agent-skills'], 'hermes'),
    // Cursor writes its own built-in skills here; they cannot be deleted like a user's.
    source(
      'home-cursor-builtin',
      'Cursor',
      pathApi.join(home, '.cursor', 'skills-cursor'),
      'bundled',
      ['agent-skills'],
      'cursor'
    ),
    // Why: Antigravity also reads its CLI's skill folder beside the `config/skills` install root.
    source(
      'home-antigravity-cli',
      'Antigravity CLI home',
      pathApi.join(home, '.gemini', 'antigravity-cli', 'skills'),
      'home',
      ['agent-skills'],
      'antigravity'
    )
  ]
  const seenRootIds = new Set(roots.map((root) => root.id))
  for (const extraRoot of extraAgentHomeSkillSources(home, pathApi, hermesSkillsRoot)) {
    if (!seenRootIds.has(extraRoot.id)) {
      seenRootIds.add(extraRoot.id)
      roots.push(extraRoot)
    }
  }

  const projectPaths = new Set<string>()
  for (const repo of args.repos ?? []) {
    // Why: runtime-owned repos can have no legacy connectionId while their
    // paths are meaningful only on a remote host.
    if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    projectPaths.add(repo.path)
  }
  if (args.includeCwd !== false) {
    projectPaths.add(cwd)
  }

  for (const repoPath of projectPaths) {
    const label = `Repo ${pathApi.basename(repoPath)}`
    roots.push(
      source(
        `repo-agents-${stablePathId(repoPath)}`,
        `${label} .agents`,
        pathApi.join(repoPath, '.agents', 'skills'),
        'repo',
        ['agent-skills'],
        null
      ),
      ...providerRepoSources(repoPath, label, pathApi),
      ...PROJECT_SKILL_FOLDERS.map(([owner, folder, providers]) =>
        source(
          `repo-${owner}-${stablePathId(repoPath)}`,
          `${label} ${folder}`,
          pathApi.join(repoPath, folder, 'skills'),
          'repo',
          providers,
          owner
        )
      )
    )
  }
  if (args.linkedSkillsFolder) {
    roots.push(...linkedSkillsFolderSources(args.linkedSkillsFolder, pathApi))
  }

  return roots
}
