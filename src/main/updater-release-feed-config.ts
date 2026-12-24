import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export type GithubReleaseFeedConfig = {
  mode: 'github'
  atomUrl: string
  downloadBaseUrl: string
  latestDownloadUrl: string
}

export type DisabledReleaseFeedConfig = {
  mode: 'disabled'
}

export type ReleaseFeedConfig = GithubReleaseFeedConfig | DisabledReleaseFeedConfig

const DEFAULT_GITHUB_FEED: GithubReleaseFeedConfig = {
  mode: 'github',
  atomUrl: 'https://github.com/stablyai/orca/releases.atom',
  downloadBaseUrl: 'https://github.com/stablyai/orca/releases/download',
  latestDownloadUrl: 'https://github.com/stablyai/orca/releases/latest/download'
}

/** Feed used when no packaged/env override resolves; exported for updater plumbing defaults. */
export const DEFAULT_RELEASE_FEED: GithubReleaseFeedConfig = DEFAULT_GITHUB_FEED

type PackagedReleaseFeedConfig = {
  mode?: unknown
  atomUrl?: unknown
  downloadBaseUrl?: unknown
  latestDownloadUrl?: unknown
}

function parsePackagedReleaseFeedConfig(raw: string): PackagedReleaseFeedConfig {
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object') {
    return {}
  }
  const orca = 'orca' in parsed ? parsed.orca : undefined
  if (!orca || typeof orca !== 'object' || !('releaseFeed' in orca)) {
    return {}
  }
  const feed = orca.releaseFeed
  if (!feed || typeof feed !== 'object') {
    return {}
  }
  return {
    mode: 'mode' in feed ? feed.mode : undefined,
    atomUrl: 'atomUrl' in feed ? feed.atomUrl : undefined,
    downloadBaseUrl: 'downloadBaseUrl' in feed ? feed.downloadBaseUrl : undefined,
    latestDownloadUrl: 'latestDownloadUrl' in feed ? feed.latestDownloadUrl : undefined
  }
}

async function readPackagedReleaseFeedConfig(
  packageJsonPath: string | undefined
): Promise<PackagedReleaseFeedConfig> {
  if (!packageJsonPath) {
    return {}
  }
  try {
    return parsePackagedReleaseFeedConfig(await readFile(packageJsonPath, 'utf8'))
  } catch {
    return {}
  }
}

/**
 * Synchronous counterpart of {@link readPackagedReleaseFeedConfig}.
 *
 * Why: updater setup resolves the feed before any await point, so an async-only
 * read left a window where packaged `releaseFeed.mode: 'disabled'` was invisible
 * and the GitHub default leaked through. DFHIS builds must never check GitHub.
 */
function readPackagedReleaseFeedConfigSync(
  packageJsonPath: string | undefined
): PackagedReleaseFeedConfig {
  if (!packageJsonPath) {
    return {}
  }
  try {
    return parsePackagedReleaseFeedConfig(readFileSync(packageJsonPath, 'utf8'))
  } catch {
    return {}
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function resolveReleaseFeedConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  packaged: PackagedReleaseFeedConfig = {}
): ReleaseFeedConfig {
  const mode = optionalString(env.ORCA_RELEASE_FEED_MODE) ?? optionalString(packaged.mode)
  if (mode === 'disabled') {
    return { mode: 'disabled' }
  }

  return {
    mode: 'github',
    atomUrl:
      optionalString(env.ORCA_RELEASE_ATOM_URL) ??
      optionalString(packaged.atomUrl) ??
      DEFAULT_GITHUB_FEED.atomUrl,
    downloadBaseUrl:
      optionalString(env.ORCA_RELEASE_DOWNLOAD_BASE_URL) ??
      optionalString(packaged.downloadBaseUrl) ??
      DEFAULT_GITHUB_FEED.downloadBaseUrl,
    latestDownloadUrl:
      optionalString(env.ORCA_RELEASE_LATEST_DOWNLOAD_URL) ??
      optionalString(packaged.latestDownloadUrl) ??
      DEFAULT_GITHUB_FEED.latestDownloadUrl
  }
}

export async function resolveReleaseFeedConfig(
  packageJsonPath?: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<ReleaseFeedConfig> {
  const packaged = await readPackagedReleaseFeedConfig(packageJsonPath)
  return resolveReleaseFeedConfigFromEnv(env, packaged)
}

export async function resolveAppReleaseFeedConfig(
  getAppPath: () => string,
  env: NodeJS.ProcessEnv = process.env
): Promise<ReleaseFeedConfig> {
  let packageJsonPath: string | undefined
  try {
    packageJsonPath = join(getAppPath(), 'package.json')
  } catch {
    packageJsonPath = undefined
  }
  return resolveReleaseFeedConfig(packageJsonPath, env)
}

/**
 * Synchronous variant used by updater setup, which must not await before the
 * first feed-dependent decision. Without this, packaged `disabled` builds fell
 * back to the GitHub feed for the duration of the async read.
 */
export function resolveAppReleaseFeedConfigSync(
  getAppPath: () => string,
  env: NodeJS.ProcessEnv = process.env
): ReleaseFeedConfig {
  let packageJsonPath: string | undefined
  try {
    packageJsonPath = join(getAppPath(), 'package.json')
  } catch {
    packageJsonPath = undefined
  }
  return resolveReleaseFeedConfigFromEnv(env, readPackagedReleaseFeedConfigSync(packageJsonPath))
}
