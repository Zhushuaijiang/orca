import {
  DEFAULT_RELEASE_FEED,
  type GithubReleaseFeedConfig
} from '../../updater-release-feed-config'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import { isPrereleaseVersion, isValidVersion } from './updater-fallback'
import {
  getPlatformManifestStatus,
  getReleaseDownloadUrl,
  requestReleaseHead
} from './updater-release-readiness'
import { ReleaseFeedPreflightError } from '../lifecycle/updater-state'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'

export type LatestStableReleaseTagResult = {
  tag: string | null
  /** The latest stable tag, held because it would downgrade the daemon protocol. */
  daemonProtocolHeldTag?: string
}

export async function fetchLatestStableReleaseTag(
  currentVersion: string,
  runningDaemonProtocolVersion: number = PROTOCOL_VERSION,
  releaseFeed: GithubReleaseFeedConfig = DEFAULT_RELEASE_FEED
): Promise<LatestStableReleaseTagResult> {
  try {
    // Resolve only the release-page redirect; installer redirects continue on to signed storage URLs.
    const latestUrl = releaseFeed.downloadBaseUrl.replace(
      /\/releases\/download\/?$/,
      '/releases/latest'
    )
    if (latestUrl === releaseFeed.downloadBaseUrl) {
      return { tag: null }
    }
    const latestOrigin = new URL(latestUrl).origin
    const tagPrefix = `${new URL(latestUrl).pathname.replace(/\/releases\/latest$/, '')}/releases/tag/`
    const response = await requestReleaseHead(latestUrl)
    if (!response?.redirectUrl || response.statusCode < 300 || response.statusCode >= 400) {
      return { tag: null }
    }
    const target = new URL(response.redirectUrl, latestUrl)
    if (target.origin !== latestOrigin || !target.pathname.startsWith(tagPrefix)) {
      return { tag: null }
    }
    const tag = decodeURIComponent(target.pathname.slice(tagPrefix.length))
    if (!tag || tag.includes('/')) {
      return { tag: null }
    }
    const version = normalizeTagToVersion(tag)
    if (!isValidVersion(version) || isPrereleaseVersion(version)) {
      return { tag: null }
    }
    const manifest = await getPlatformManifestStatus(tag, releaseFeed)
    if (manifest.readiness !== 'ready') {
      return { tag: null }
    }
    return isHeldForDaemonProtocol(currentVersion, runningDaemonProtocolVersion, version, manifest)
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
