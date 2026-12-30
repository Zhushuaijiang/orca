import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import { getProjectIdentityKey } from '../project/host-setup/project-host-setup-projection'
import { isRepoHidden } from '../project/catalog/hidden-projects'
import type { Repo } from '../repository/repo-types'

/** The repo fields task-source selection reads; desktop and phone both pass their repo rows. */
export type TaskRepo = Pick<Repo, 'id'> &
  Partial<
    Pick<
      Repo,
      | 'kind'
      | 'upstream'
      | 'repoIcon'
      | 'gitRemoteIdentity'
      | 'connectionId'
      | 'executionHostId'
      | 'addedAt'
      | 'hiddenAt'
    >
  >

export type TaskProjectPickerGroup<T extends TaskRepo = Repo> = {
  projectKey: string
  repo: T
  sources: T[]
}

function normalizeComparablePath(value: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[a-z]:/i.test(normalized) ? normalized.toLowerCase() : normalized
}

function isDescendantPath(parentPath: string, candidatePath: string): boolean {
  const parent = normalizeComparablePath(parentPath)
  const candidate = normalizeComparablePath(candidatePath)
  return candidate.length > parent.length && candidate.startsWith(`${parent}/`)
}

function sameTaskRepoHost(a: Repo, b: Repo): boolean {
  return getRepoExecutionHostId(a) === getRepoExecutionHostId(b)
}

function hasTaskSourceRemote(repo: Repo): boolean {
  return Boolean(repo.gitRemoteIdentity?.canonicalKey || repo.gitRemoteIdentity?.remoteUrl)
}

function compareAncestorSpecificity(a: Repo, b: Repo): number {
  return normalizeComparablePath(b.path).length - normalizeComparablePath(a.path).length
}

export function expandSelectedTaskSourceRepos(
  repos: readonly Repo[],
  selection: ReadonlySet<string>
): Repo[] {
  const selectedIds = new Set(selection)
  const expandedIds = new Set<string>()
  for (const selected of repos) {
    if (!selectedIds.has(selected.id)) {
      continue
    }
    const nestedSources = repos.filter(
      (candidate) =>
        candidate.id !== selected.id &&
        sameTaskRepoHost(candidate, selected) &&
        hasTaskSourceRemote(candidate) &&
        isDescendantPath(selected.path, candidate.path)
    )
    if (nestedSources.length > 0 && !hasTaskSourceRemote(selected)) {
      for (const source of nestedSources) {
        expandedIds.add(source.id)
      }
      continue
    }
    expandedIds.add(selected.id)
  }
  return repos.filter((repo) => expandedIds.has(repo.id))
}

export function getTaskWorkspaceRepoForSourceRepo(
  sourceRepoId: string,
  repos: readonly Repo[],
  selection: ReadonlySet<string>
): Repo | null {
  const source = repos.find((repo) => repo.id === sourceRepoId)
  if (!source) {
    return null
  }
  const selectedIds = new Set(selection)
  const ancestors = repos
    .filter(
      (candidate) =>
        selectedIds.has(candidate.id) &&
        candidate.id !== source.id &&
        sameTaskRepoHost(candidate, source) &&
        isDescendantPath(candidate.path, source.path)
    )
    .sort(compareAncestorSpecificity)
  return ancestors[0] ?? source
}

// Why: show all projects from the left sidebar in the task project picker
// dropdown, including folder workspaces and local repos without remotes.
export function getTaskEligibleRepos<T extends TaskRepo>(repos: readonly T[]): T[] {
  return [...repos]
}

function getDefaultTaskRepoSelection(repos: readonly TaskRepo[]): Set<string> {
  const selectedByProject = new Map<string, TaskRepo>()
  for (const repo of repos) {
    const projectKey = getTaskRepoProjectKey(repo)
    const current = selectedByProject.get(projectKey)
    if (!current || compareDefaultTaskRepoCandidate(repo, current) < 0) {
      selectedByProject.set(projectKey, repo)
    }
  }
  return new Set([...selectedByProject.values()].map((repo) => repo.id))
}

/** The selection Tasks opens on. An explicit preselection beats saved defaults so repo-scoped entry points stay single-repo. */
export function getInitialTaskRepoSelection(
  eligibleRepos: readonly TaskRepo[],
  preselectedRepoId: string | undefined,
  persistedSelection: readonly string[] | null | undefined
): Set<string> {
  if (preselectedRepoId && eligibleRepos.some((repo) => repo.id === preselectedRepoId)) {
    return new Set([preselectedRepoId])
  }
  if (Array.isArray(persistedSelection)) {
    return normalizeTaskRepoSelection(eligibleRepos, new Set(persistedSelection))
  }
  return getDefaultTaskRepoSelection(eligibleRepos)
}

export function getTaskProjectPickerGroups<T extends TaskRepo>(
  repos: readonly T[],
  preferredSelection: ReadonlySet<string> = new Set()
): TaskProjectPickerGroup<T>[] {
  const groupsByProject = new Map<string, TaskProjectPickerGroup<T>>()
  for (const repo of repos) {
    const projectKey = getTaskRepoProjectKey(repo)
    const current = groupsByProject.get(projectKey)
    if (!current) {
      groupsByProject.set(projectKey, { projectKey, repo, sources: [repo] })
      continue
    }
    current.sources.push(repo)
    if (compareTaskProjectPickerCandidate(repo, current.repo, preferredSelection) < 0) {
      current.repo = repo
    }
  }
  return [...groupsByProject.values()].map((group) => ({
    ...group,
    sources: [...group.sources].sort(compareDefaultTaskRepoCandidate)
  }))
}

export function normalizeTaskRepoSelection(
  repos: readonly TaskRepo[],
  selection: ReadonlySet<string>
): Set<string> {
  const selectedByProject = new Map<string, TaskRepo>()
  const selectedIds = new Set(selection)
  for (const repo of repos) {
    if (!selectedIds.has(repo.id)) {
      continue
    }
    const projectKey = getTaskRepoProjectKey(repo)
    const current = selectedByProject.get(projectKey)
    if (!current || compareDefaultTaskRepoCandidate(repo, current) < 0) {
      selectedByProject.set(projectKey, repo)
    }
  }
  if (selectedByProject.size === 0) {
    return getDefaultTaskRepoSelection(repos)
  }
  return new Set([...selectedByProject.values()].map((repo) => repo.id))
}

export function getTaskRepoProjectKey(repo: TaskRepo): string {
  return getProjectIdentityKey(repo)
}

export function compareTaskProjectPickerCandidate(
  a: TaskRepo,
  b: TaskRepo,
  preferredSelection: ReadonlySet<string>
): number {
  const aPreferred = preferredSelection.has(a.id)
  const bPreferred = preferredSelection.has(b.id)
  if (aPreferred !== bPreferred) {
    return aPreferred ? -1 : 1
  }
  return compareDefaultTaskRepoCandidate(a, b)
}

function compareDefaultTaskRepoCandidate(a: TaskRepo, b: TaskRepo): number {
  // Prefer local checkout among host twins to avoid unexpected remote auth/network work on first load.
  const aLocal = getRepoExecutionHostId(a) === LOCAL_EXECUTION_HOST_ID
  const bLocal = getRepoExecutionHostId(b) === LOCAL_EXECUTION_HOST_ID
  if (aLocal !== bLocal) {
    return aLocal ? -1 : 1
  }
  if (isRepoHidden(a) !== isRepoHidden(b)) {
    return isRepoHidden(a) ? 1 : -1
  }
  return (a.addedAt ?? 0) - (b.addedAt ?? 0) || a.id.localeCompare(b.id)
}
