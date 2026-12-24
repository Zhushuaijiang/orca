import type { posix } from 'node:path'
import type {
  SkillDiscoverySource,
  SkillProvider,
  SkillSourceKind
} from '../../../shared/skills/discovery/skills'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import {
  SKILL_INSTALL_PROVIDERS,
  type SkillInstallProviderId
} from '../../../shared/skills/installation/skill-install-providers'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import { isSkillFolderOwnerOthersRead } from '../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { stablePathId } from './skill-discovery-classification'

export type SkillScanRoot = Omit<SkillDiscoverySource, 'exists' | 'skippedReason'>
export type SkillDiscoveryPathApi = Pick<typeof posix, 'basename' | 'join'>

export function createSkillScanRoot(
  id: string,
  label: string,
  path: string,
  sourceKind: SkillSourceKind,
  providers: SkillProvider[],
  owner: AgentType | null
): SkillScanRoot {
  return { id, label, path, sourceKind, providers, owner }
}

// Why: Claude has its own SkillProvider tag; every other agent shares agent-skills.
function skillProvidersFor(id: SkillInstallProviderId): SkillProvider[] {
  return id === 'claude' ? ['claude'] : ['agent-skills']
}

export function providerHomeSources(
  home: string,
  pathApi: SkillDiscoveryPathApi,
  overrides: SkillProviderRootOverrides,
  keepsDefaultHomes: boolean
): SkillScanRoot[] {
  return SKILL_INSTALL_PROVIDERS.flatMap((provider) => {
    if (!provider.globalSegments) {
      return []
    }
    const id = `home-${provider.id}`
    const label = `${provider.displayName} home`
    const providers = skillProvidersFor(provider.id)
    const defaultPath = pathApi.join(home, ...provider.globalSegments)
    const relocated = overrides[provider.id]
    if (!relocated || relocated === defaultPath) {
      return [createSkillScanRoot(id, label, defaultPath, 'home', providers, provider.id)]
    }
    if (!keepsDefaultHomes || !isSkillFolderOwnerOthersRead(provider.id)) {
      return [createSkillScanRoot(id, label, relocated, 'home', providers, provider.id)]
    }
    // Agents that read this owner's folders join them to the user's home, whatever its override says.
    return [
      {
        ...createSkillScanRoot(id, label, relocated, 'home', providers, provider.id),
        readers: 'owner'
      },
      {
        ...createSkillScanRoot(
          `${id}-default`,
          `${label} (default)`,
          defaultPath,
          'home',
          providers,
          provider.id
        ),
        readers: 'borrowers'
      }
    ]
  })
}

export function providerRepoSources(
  repoPath: string,
  repoLabel: string,
  pathApi: SkillDiscoveryPathApi
): SkillScanRoot[] {
  return SKILL_INSTALL_PROVIDERS.flatMap((provider) => {
    const segments = provider.workspaceSegments
    if (!segments) {
      return []
    }
    return [
      createSkillScanRoot(
        `repo-${provider.id}-${stablePathId(repoPath)}`,
        `${repoLabel} ${segments[0]}`,
        pathApi.join(repoPath, ...segments),
        'repo',
        skillProvidersFor(provider.id),
        provider.id
      )
    ]
  })
}

// Same links in both: Claude loads .claude/skills as an added directory, every other agent skills/.
export function linkedSkillsFolderSources(
  folder: string,
  pathApi: SkillDiscoveryPathApi
): SkillScanRoot[] {
  const id = stablePathId(folder)
  return [
    createSkillScanRoot(
      `linked-claude-${id}`,
      'Linked projects',
      pathApi.join(folder, '.claude', 'skills'),
      'repo',
      ['claude'],
      'claude'
    ),
    createSkillScanRoot(
      `linked-agents-${id}`,
      'Linked projects',
      pathApi.join(folder, 'skills'),
      'repo',
      ['codex', 'agent-skills'],
      null
    )
  ]
}
