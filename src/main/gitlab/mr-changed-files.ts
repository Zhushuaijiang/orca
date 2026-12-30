import type { GitLabMRFile } from '../../shared/gitlab/gitlab-types'
import { encodedProject } from './projects/project-path-encoding'
import { countDiffLines } from './merge-requests/mr-file-diffs'
import { glabHostnameArgs, glabRepoExecOptions } from './projects/gitlab-project-ref-resolution'
import { glabExecFileAsync } from '../git/command-runner/hosted-cli/glab-exec-file'
import type { LocalGitExecOptions } from './projects/gitlab-known-host-probe'
import type { ProjectRef } from './projects/project-ref-parser'

export type GitLabMRFilesResult = {
  files: GitLabMRFile[]
  filesUnavailable?: boolean
}

// Why: unlike mr-file-diffs (modern `/diffs` only), this fork keeps the
// deprecated `/changes` endpoint as a fallback for older self-managed GitLab.

type GitLabRawMRFile = {
  new_path?: string
  old_path?: string
  diff?: string
  new_file?: boolean
  deleted_file?: boolean
  renamed_file?: boolean
  binary?: boolean
  too_large?: boolean
}

function mapMRFile(raw: GitLabRawMRFile): GitLabMRFile {
  const diff = raw.diff ?? ''
  const counts = countDiffLines(diff)
  const status = raw.new_file
    ? 'added'
    : raw.deleted_file
      ? 'removed'
      : raw.renamed_file
        ? 'renamed'
        : 'modified'
  return {
    path: raw.new_path ?? raw.old_path ?? '',
    ...(raw.old_path && raw.old_path !== raw.new_path ? { oldPath: raw.old_path } : {}),
    status,
    additions: counts.additions,
    deletions: counts.deletions,
    isBinary: Boolean(raw.binary || raw.too_large || !diff),
    ...(diff ? { diff } : {})
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toRawMRFile(value: unknown): GitLabRawMRFile | null {
  if (!isRecord(value)) {
    return null
  }
  return {
    new_path: typeof value.new_path === 'string' ? value.new_path : undefined,
    old_path: typeof value.old_path === 'string' ? value.old_path : undefined,
    diff: typeof value.diff === 'string' ? value.diff : undefined,
    new_file: typeof value.new_file === 'boolean' ? value.new_file : undefined,
    deleted_file: typeof value.deleted_file === 'boolean' ? value.deleted_file : undefined,
    renamed_file: typeof value.renamed_file === 'boolean' ? value.renamed_file : undefined,
    binary: typeof value.binary === 'boolean' ? value.binary : undefined,
    too_large: typeof value.too_large === 'boolean' ? value.too_large : undefined
  }
}

function mapRawMRFiles(items: unknown[]): GitLabMRFile[] {
  const files: GitLabMRFile[] = []
  for (const item of items) {
    const raw = toRawMRFile(item)
    if (!raw) {
      continue
    }
    const mapped = mapMRFile(raw)
    if (mapped.path) {
      files.push(mapped)
    }
  }
  return files
}

function hasKnownChangedFiles(changesCount?: string | null): boolean {
  const value = changesCount?.trim()
  return Boolean(value && value !== '0')
}

async function fetchMRDiffFiles(
  repoPath: string,
  projectRef: ProjectRef,
  iid: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabMRFile[]> {
  const { stdout } = await glabExecFileAsync(
    [
      'api',
      ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
      // Why: GitLab deprecated the all-in-one `changes` endpoint in favor of
      // the paginated diffs endpoint; cap the file snapshot at one visible page.
      `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}/diffs?per_page=100`
    ],
    glabRepoExecOptions(repoPath, connectionId, localGitOptions)
  )
  const data: unknown = JSON.parse(stdout)
  if (!Array.isArray(data)) {
    throw new Error('Unexpected GitLab MR diffs response')
  }
  return mapRawMRFiles(data)
}

async function fetchMRLegacyChangeFiles(
  repoPath: string,
  projectRef: ProjectRef,
  iid: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabMRFile[]> {
  const { stdout } = await glabExecFileAsync(
    [
      'api',
      ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
      // Why: older self-managed GitLab can lack `/diffs`; keep the deprecated
      // endpoint as a compatibility fallback until GitLab API v5 removes it.
      `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}/changes`
    ],
    glabRepoExecOptions(repoPath, connectionId, localGitOptions)
  )
  const data: unknown = JSON.parse(stdout)
  const changes = isRecord(data) && Array.isArray(data.changes) ? data.changes : []
  return mapRawMRFiles(changes)
}

export async function fetchMRFiles(
  repoPath: string,
  projectRef: ProjectRef,
  iid: number,
  changesCount?: string | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabMRFilesResult> {
  try {
    const files = await fetchMRDiffFiles(repoPath, projectRef, iid, connectionId, localGitOptions)
    if (files.length > 0 || !hasKnownChangedFiles(changesCount)) {
      return { files }
    }
  } catch {
    // Fall through to the legacy endpoint below.
  }
  try {
    const files = await fetchMRLegacyChangeFiles(
      repoPath,
      projectRef,
      iid,
      connectionId,
      localGitOptions
    )
    return { files }
  } catch {
    return { files: [], filesUnavailable: true }
  }
}
