import type { posix } from 'node:path'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import type { SkillProvider, SkillSourceKind } from '../../../shared/skills/discovery/skills'
import { AGENT_SKILL_HOME_DIRECTORIES } from '../../shared/agent-skill-home-directories'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../shared/agent-launch/catalog/tui-agent-display-names'
import { SKILL_INSTALL_PROVIDERS } from '../../../shared/skills/installation/skill-install-providers'
import type { SkillScanRoot } from './skill-discovery-sources'

type SkillDiscoveryPathApi = Pick<typeof posix, 'basename' | 'join'>

function homeSource(
  id: string,
  label: string,
  path: string,
  sourceKind: SkillSourceKind,
  providers: SkillProvider[],
  owner: AgentType | null
): SkillScanRoot {
  return { id, label, path, sourceKind, providers, owner }
}

export function extraAgentHomeSkillSources(
  home: string,
  pathApi: SkillDiscoveryPathApi,
  hermesSkillsRoot: string
): SkillScanRoot[] {
  return [
    homeSource(
      'home-pi',
      'Pi home',
      pathApi.join(home, '.pi', 'agent', 'skills'),
      'home',
      ['agent-skills'],
      'pi'
    ),
    homeSource(
      'home-omp',
      'OMP home',
      pathApi.join(home, '.omp', 'agent', 'skills'),
      'home',
      ['agent-skills'],
      'omp'
    ),
    homeSource(
      'home-qoder',
      'Qoder home',
      pathApi.join(home, '.qoder', 'skills'),
      'home',
      ['agent-skills'],
      'qoder'
    ),
    homeSource('home-hermes', 'Hermes home', hermesSkillsRoot, 'home', ['agent-skills'], 'hermes'),
    // Codex/Claude keep dedicated providers and scan order; grok and hermes keep env-aware roots.
    ...Object.entries(AGENT_SKILL_HOME_DIRECTORIES).flatMap(([agent, relativeDirectory]) => {
      if (
        !isTuiAgent(agent) ||
        !relativeDirectory ||
        agent === 'codex' ||
        agent === 'hermes' ||
        agent === 'opencode' ||
        agent === 'pi' ||
        agent === 'omp' ||
        SKILL_INSTALL_PROVIDERS.some(
          (provider) => provider.id === agent && provider.globalSegments !== null
        )
      ) {
        return []
      }
      return [
        homeSource(
          `home-${agent}`,
          `${TUI_AGENT_DISPLAY_NAMES[agent]} home`,
          pathApi.join(home, ...relativeDirectory),
          'home',
          ['agent-skills'],
          agent
        )
      ]
    }),
    homeSource(
      'home-prime-agent',
      'Prime Agent home',
      pathApi.join(home, '.prime', 'agent', 'skills'),
      'home',
      ['agent-skills'],
      'prime-agent'
    ),
    homeSource(
      'home-muse',
      'Muse home',
      pathApi.join(home, '.config', 'muse', 'skills'),
      'home',
      ['agent-skills'],
      'muse'
    ),
    homeSource(
      'home-copilot',
      'Copilot home',
      pathApi.join(home, '.copilot', 'skills'),
      'home',
      ['agent-skills'],
      'copilot'
    ),
    homeSource(
      'home-cursor-builtin',
      'Cursor',
      pathApi.join(home, '.cursor', 'skills-cursor'),
      'bundled',
      ['agent-skills'],
      'cursor'
    ),
    homeSource(
      'home-gemini',
      'Antigravity home',
      pathApi.join(home, '.gemini', 'skills'),
      'home',
      ['agent-skills'],
      'antigravity'
    ),
    homeSource(
      'home-antigravity-cli',
      'Antigravity CLI home',
      pathApi.join(home, '.gemini', 'antigravity-cli', 'skills'),
      'home',
      ['agent-skills'],
      'antigravity'
    )
  ]
}
