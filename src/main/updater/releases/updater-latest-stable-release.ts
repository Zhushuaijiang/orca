import {
  DEFAULT_RELEASE_FEED,
  type GithubReleaseFeedConfig
} from '../../updater-release-feed-config'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import {
  compareVersions,
  createPrereleaseFallbackContext,
  isPrereleaseVersion,
  isValidVersion
} from './updater-fallback'
import {
  getPlatformManifestStatus,
  getReleaseDownloadUrl,
  requestReleaseHead,
  type PlatformManifestStatus
} from './updater-release-readiness'
import { ReleaseFeedPreflightError } from '../lifecycle/updater-state'
import { raceWithAbort, toDelayedUpdate } from './updater-release-delay'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'
import { fetchNewerReleaseTagsWithReadiness } from './updater-prerelease-feed'
import { releaseSelectionPolicy } from './updater-release-policy'
import type {
  ResolveDefaultReleaseFeedParams,
  ResolvedDefaultReleaseFeed
} from './resolve-default-release-feed'

const inFlightLatestReleaseTags = new Map<string, Promise<string | null>>()

async function resolveLatestStableTagName(
  releaseFeed: GithubReleaseFeedConfig,
  signal?: AbortSignal
): Promise<string | null> {
  if (signal?.aborted) {
    return null
  }
  const latestUrl = releaseFeed.downloadBaseUrl.replace(
    /\/releases\/download\/?$/,
    '/releases/latest'
  )
  if (latestUrl === releaseFeed.downloadBaseUrl) {
    return null
  }
  const existing = inFlightLatestReleaseTags.get(latestUrl)
  if (existing) {
    return raceWithAbort(existing, signal)
  }
  const load = (async (): Promise<string | null> => {
    try {
      const latestOrigin = new URL(latestUrl).origin
      const tagPrefix = `${new URL(latestUrl).pathname.replace(/\/releases\/latest$/, '')}/releases/tag/`
      // Resolve only the release-page redirect; installer redirects continue on to signed storage URLs.
      const response = await requestReleaseHead(latestUrl, 'manual')
      if (!response?.redirectUrl || response.statusCode < 300 || response.statusCode >= 400) {
        return null
      }
      const target = new URL(response.redirectUrl, latestUrl)
      if (target.origin !== latestOrigin || !target.pathname.startsWith(tagPrefix)) {
        return null
      }
      const tag = decodeURIComponent(target.pathname.slice(tagPrefix.length))
      if (!tag || tag.includes('/')) {
        return null
      }
      const version = normalizeTagToVersion(tag)
      return !isValidVersion(version) || isPrereleaseVersion(version) ? null : tag
    } catch {
      return null
    }
  })()
  inFlightLatestReleaseTags.set(latestUrl, load)
  void load.finally(() => {
    if (inFlightLatestReleaseTags.get(latestUrl) === load) {
      inFlightLatestReleaseTags.delete(latestUrl)
    }
  })
  return raceWithAbort(load, signal)
}

export type LatestStableReleaseTagResult = {
  tag: string | null
  /** The latest stable tag, held because it would downgrade the daemon protocol. */
  daemonProtocolHeldTag?: string
  /** The latest stable tag when it is newer than currentVersion but its asset is not ready. */
  notReadyTag?: string
}

export type FetchLatestStableReleaseTagOptions = {
  probeTagReadiness?: (tag: string, signal?: AbortSignal) => Promise<PlatformManifestStatus>
  skipDaemonProtocolHold?: boolean
  signal?: AbortSignal
  releaseFeed?: GithubReleaseFeedConfig
}

function isGithubReleaseFeedConfig(
  value: FetchLatestStableReleaseTagOptions | GithubReleaseFeedConfig
): value is GithubReleaseFeedConfig {
  return 'mode' in value && value.mode === 'github'
}

export async function fetchLatestStableReleaseTag(
  currentVersion: string,
  runningDaemonProtocolVersion: number = PROTOCOL_VERSION,
  optionsOrFeed: FetchLatestStableReleaseTagOptions | GithubReleaseFeedConfig = {}
): Promise<LatestStableReleaseTagResult> {
  const options: FetchLatestStableReleaseTagOptions = isGithubReleaseFeedConfig(optionsOrFeed)
    ? { releaseFeed: optionsOrFeed }
    : optionsOrFeed
  if (options.signal?.aborted) {
    return { tag: null }
  }
  try {
    const releaseFeed = options.releaseFeed ?? DEFAULT_RELEASE_FEED
    const tag = await resolveLatestStableTagName(releaseFeed, options.signal)
    if (!tag) {
      return { tag: null }
    }
    const version = normalizeTagToVersion(tag)
    const probe =
      options.probeTagReadiness ??
      ((candidateTag: string, sig?: AbortSignal) =>
        getPlatformManifestStatus(candidateTag, sig, releaseFeed))
    const manifest = await probe(tag, options.signal)
    if (manifest.readiness !== 'ready') {
      return manifest.readiness === 'not-ready' && compareVersions(version, currentVersion) > 0
        ? { tag: null, notReadyTag: tag }
        : { tag: null }
    }
    return !options.skipDaemonProtocolHold &&
      isHeldForDaemonProtocol(currentVersion, runningDaemonProtocolVersion, version, manifest)
      ? { tag: null, daemonProtocolHeldTag: tag }
      : { tag }
  } catch {
    return { tag: null }
  }
}

export function resolveStableFallbackFeed(
  stableTag: string | null,
  releaseFeed: GithubReleaseFeedConfig,
  currentVersion: string,
  includePrerelease: boolean
): { url: string; tags: readonly string[] } {
  if (stableTag) {
    const url = getReleaseDownloadUrl(stableTag, releaseFeed)
    console.info(`[updater] stable fallback feed pinned: current=${currentVersion} → ${url}`)
    return { url, tags: [stableTag] }
  }
  if (releaseFeed.atomUrl === DEFAULT_RELEASE_FEED.atomUrl) {
    throw new ReleaseFeedPreflightError(
      'manifest-unavailable',
      'default',
      'Unable to resolve a ready stable release on GitHub'
    )
  }
  // A custom feed may not expose GitHub's /releases/latest redirect; keep its pinned download URL.
  const url = releaseFeed.latestDownloadUrl
  console.info(
    `[updater] release feed fallback: current=${currentVersion} includePrerelease=${includePrerelease} → ${url}`
  )
  return { url, tags: [] }
}

export async function resolveCustomGithubReleaseFeed(
  params: ResolveDefaultReleaseFeedParams,
  releaseFeed: GithubReleaseFeedConfig
): Promise<ResolvedDefaultReleaseFeed> {
  const variant = params.variant ?? 'default'
  const policy = releaseSelectionPolicy({
    team: params.team,
    variant,
    version: params.currentVersion,
    includePrerelease: params.includePrerelease,
    memberChannel: params.memberChannel,
    ignoreDelay: params.ignoreDelay,
    getUpdateDelayDays: params.getUpdateDelayDays
  })
  params.onPolicyResolved?.(policy)
  const { isPerfCheck, includePrerelease, delayDays, minimumVersion } = policy
  const isCancelled = (): boolean =>
    Boolean(params.signal?.aborted) || (params.isStillActive ? !params.isStillActive() : false)
  if (isCancelled()) {
    return { kind: 'cancelled' }
  }
  const releaseTagsResult = await fetchNewerReleaseTagsWithReadiness(
    params.currentVersion,
    includePrerelease ? 2 : 1,
    {
      includePrerelease,
      releaseFeed,
      ...(isPerfCheck ? { releaseFilter: 'perf' as const } : {}),
      ...(minimumVersion ? { minimumVersion } : {}),
      ...(delayDays > 0
        ? { minReleaseAgeMs: updateDelayDaysToMs(delayDays), now: Date.now() }
        : {}),
      ...(params.signal ? { signal: params.signal } : {})
    }
  )
  if (isCancelled()) {
    return { kind: 'cancelled' }
  }
  const releaseDelay = releaseTagsResult.releaseDelay
  const delayedUpdate = toDelayedUpdate(releaseDelay?.heldRelease, delayDays)
  params.onDelayResolved?.(delayedUpdate)
  if (delayDays > 0 && !releaseDelay) {
    throw new ReleaseFeedPreflightError('manifest-unavailable', variant, 'Unknown release age')
  }
  const newerTag = releaseTagsResult.tags[0] ?? null
  const fallbackTag = includePrerelease ? (releaseTagsResult.tags[1] ?? null) : null
  const prereleaseFallback =
    includePrerelease && newerTag && fallbackTag
      ? createPrereleaseFallbackContext(newerTag, fallbackTag)
      : null
  if (newerTag) {
    return {
      kind: 'ready',
      url: getReleaseDownloadUrl(newerTag, releaseFeed),
      tags: releaseTagsResult.tags,
      includePrerelease,
      delayedUpdate,
      prereleaseFallback,
      lastGoodTag: null,
      source: 'newer'
    }
  }
  if (releaseTagsResult.state === 'not-ready') {
    if (releaseTagsResult.lastGoodTag) {
      return {
        kind: 'ready',
        url: getReleaseDownloadUrl(releaseTagsResult.lastGoodTag, releaseFeed),
        tags: [releaseTagsResult.lastGoodTag],
        includePrerelease,
        delayedUpdate,
        prereleaseFallback: null,
        lastGoodTag: releaseTagsResult.lastGoodTag,
        source: 'last-good'
      }
    }
    throw new ReleaseFeedPreflightError(
      'release-not-ready',
      isPerfCheck ? 'perf' : includePrerelease ? 'prerelease' : 'default',
      'Latest release artifacts are not ready'
    )
  }
  if (releaseTagsResult.state === 'no-newer' && releaseTagsResult.daemonProtocolHeldTag) {
    return {
      kind: 'not-available',
      delayedUpdate,
      daemonProtocolHeldTag: releaseTagsResult.daemonProtocolHeldTag
    }
  }
  if (
    releaseTagsResult.state === 'unavailable' &&
    releaseTagsResult.unavailableReason === 'manifest' &&
    !includePrerelease
  ) {
    throw new ReleaseFeedPreflightError(
      'manifest-unavailable',
      'default',
      'Unable to find latest version on GitHub'
    )
  }
  if (isPerfCheck || minimumVersion) {
    if (releaseTagsResult.state === 'no-newer') {
      return { kind: 'not-available', delayedUpdate }
    }
    throw new Error(
      isPerfCheck
        ? 'Could not resolve perf update feed'
        : 'Could not resolve the required update feed'
    )
  }
  if (releaseDelay?.heldRelease) {
    return { kind: 'not-available', delayedUpdate }
  }
  const { tag: stableTag, daemonProtocolHeldTag } = await fetchLatestStableReleaseTag(
    params.currentVersion,
    undefined,
    { releaseFeed, ...(params.signal ? { signal: params.signal } : {}) }
  )
  if (isCancelled()) {
    return { kind: 'cancelled' }
  }
  if (daemonProtocolHeldTag) {
    return { kind: 'not-available', delayedUpdate, daemonProtocolHeldTag }
  }
  if (stableTag && releaseDelay && !releaseDelay.isTagOldEnough(stableTag)) {
    return { kind: 'not-available', delayedUpdate }
  }
  const fallback = resolveStableFallbackFeed(
    stableTag,
    releaseFeed,
    params.currentVersion,
    includePrerelease
  )
  return {
    kind: 'ready',
    url: fallback.url,
    tags: [...fallback.tags],
    includePrerelease,
    delayedUpdate,
    prereleaseFallback: null,
    lastGoodTag: null,
    source: 'stable-fallback'
  }
}
