import { app } from 'electron'
import {
  DEFAULT_RELEASE_FEED,
  type GithubReleaseFeedConfig
} from '../../updater-release-feed-config'
import { resolveCustomGithubReleaseFeed } from './updater-latest-stable-release'
import { holdForDaemonProtocol } from './updater-daemon-protocol-hold'
import { getReleaseDownloadUrl } from './updater-release-readiness'
import { isMissingUpdateManifestFailure } from './updater-fallback'
import { resolveDefaultReleaseFeed } from './resolve-default-release-feed'
import type { CheckFailureSource } from '../lifecycle/updater-state'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import { UpdaterInstallExecution } from '../lifecycle/updater-install-execution'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'

function isCustomGithubReleaseFeed(feed: GithubReleaseFeedConfig): boolean {
  return (
    feed.atomUrl !== DEFAULT_RELEASE_FEED.atomUrl ||
    feed.downloadBaseUrl !== DEFAULT_RELEASE_FEED.downloadBaseUrl ||
    feed.latestDownloadUrl !== DEFAULT_RELEASE_FEED.latestDownloadUrl
  )
}

export abstract class UpdaterReleaseFeed extends UpdaterInstallExecution {
  protected clearPrereleaseFallbackContextIfSettled(): void {
    if (
      this.pendingPrereleaseFallback?.fallbackResultHandled &&
      !this.pendingPrereleaseFallback.suppressedPrimaryPromiseFailureKey &&
      !this.pendingPrereleaseFallback.suppressedPrimaryEventFailure &&
      !this.pendingPrereleaseFallback.suppressedFallbackPromiseFailureKey &&
      !this.pendingPrereleaseFallback.suppressedFallbackEventFailureKey
    ) {
      this.clearPrereleaseFallbackContext()
    }
  }

  protected getMissingManifestPrereleaseFallbackUserInitiated(): boolean | null {
    if (
      !this.pendingPrereleaseFallback?.retryLaunched ||
      this.pendingPrereleaseFallback.fallbackResultHandled
    ) {
      return null
    }
    return this.pendingPrereleaseFallback.userInitiated
  }

  protected markMissingManifestPrereleaseFallbackChecking(): void {
    if (
      !this.pendingPrereleaseFallback?.retryLaunched ||
      this.pendingPrereleaseFallback.fallbackResultHandled
    ) {
      return
    }
    this.pendingPrereleaseFallback.fallbackCheckingForUpdateSeen = true
  }

  protected consumeMissingManifestPrereleaseFallbackResult(): { userInitiated: boolean } | null {
    if (
      !this.pendingPrereleaseFallback?.retryLaunched ||
      this.pendingPrereleaseFallback.fallbackResultHandled
    ) {
      return null
    }
    const result = { userInitiated: this.pendingPrereleaseFallback.userInitiated }
    this.pendingPrereleaseFallback.fallbackResultHandled = true
    this.clearPrereleaseFallbackContextIfSettled()
    return result
  }

  protected suppressMissingManifestPrereleaseFallbackPromiseFailure(message: string): void {
    if (
      !this.pendingPrereleaseFallback?.retryLaunched ||
      this.pendingPrereleaseFallback.fallbackResultHandled
    ) {
      return
    }
    this.pendingPrereleaseFallback.suppressedFallbackPromiseFailureKey = this.getCheckFailureKey(
      message,
      this.pendingPrereleaseFallback.userInitiated
    )
  }

  protected shouldSuppressMissingManifestPrereleaseFallbackEvent(
    message: string,
    error: unknown
  ): boolean {
    if (!this.pendingPrereleaseFallback?.retryLaunched) {
      return false
    }
    const failureKey = this.getCheckFailureKey(
      message,
      this.pendingPrereleaseFallback.userInitiated
    )
    const primaryEventSuppression = this.pendingPrereleaseFallback.suppressedPrimaryEventFailure
    if (primaryEventSuppression?.failureKey === failureKey) {
      const isPrimaryPromisePair = primaryEventSuppression.error === error
      // After fallback starts, identical messages may be its own errors; message matching alone is unsafe.
      if (isPrimaryPromisePair || !this.pendingPrereleaseFallback.fallbackCheckingForUpdateSeen) {
        this.pendingPrereleaseFallback.suppressedPrimaryEventFailure = null
        this.clearPrereleaseFallbackContextIfSettled()
        return true
      }
    }
    if (this.pendingPrereleaseFallback.suppressedFallbackEventFailureKey === failureKey) {
      this.pendingPrereleaseFallback.suppressedFallbackEventFailureKey = null
      this.clearPrereleaseFallbackContextIfSettled()
      return true
    }
    return false
  }

  protected markMissingManifestPrereleaseFallbackPromiseHandled(message: string): void {
    if (
      !this.pendingPrereleaseFallback?.retryLaunched ||
      this.pendingPrereleaseFallback.fallbackResultHandled
    ) {
      return
    }
    this.pendingPrereleaseFallback.suppressedFallbackEventFailureKey = this.getCheckFailureKey(
      message,
      this.pendingPrereleaseFallback.userInitiated
    )
  }

  protected async pinDefaultReleaseFeed(
    variant: UpdateCheckVariant = 'default'
  ): Promise<'ready' | 'not-available'> {
    if (this.isReleaseFeedDisabled()) {
      this.clearPrereleaseFallbackContext()
      this.clearPublishingWindowLastGoodCheck()
      return 'not-available'
    }
    const attemptId = this.activeUpdateCheckAttemptId
    // Pin the concrete tag because latest/download can move between check and download; stable checks exclude prereleases.
    const currentVersion = app.getVersion()
    const team = this.getTeamUpdatePolicy?.()
    const releaseFeed = this.getGithubReleaseFeed()
    const resolveParams = {
      currentVersion,
      team,
      variant,
      includePrerelease: this.includePrereleaseActive,
      memberChannel: this.getReleaseChannelOverride?.() ?? null,
      ignoreDelay: this.ignoreUpdateDelayOnce,
      getUpdateDelayDays: this.getUpdateDelayDays,
      isStillActive: () => attemptId !== null && this.isActiveUpdateCheckAttempt(attemptId),
      onPolicyResolved: ({ includePrerelease }: { includePrerelease: boolean }) => {
        this.configureTeamReleaseChannel(team, includePrerelease)
        this.ignoreUpdateDelayOnce = false
      },
      onDelayResolved: (delayedUpdate: typeof this.delayedUpdate) => {
        this.delayedUpdate = delayedUpdate
      }
    }
    let resolved
    try {
      resolved = isCustomGithubReleaseFeed(releaseFeed)
        ? await resolveCustomGithubReleaseFeed(resolveParams, releaseFeed)
        : await resolveDefaultReleaseFeed(resolveParams)
    } catch (error) {
      this.clearPrereleaseFallbackContext()
      this.clearPublishingWindowLastGoodCheck()
      throw error
    }
    if (resolved.kind === 'cancelled') {
      return 'not-available'
    }
    if (resolved.kind === 'not-available') {
      this.clearPrereleaseFallbackContext()
      this.clearPublishingWindowLastGoodCheck()
      return resolved.daemonProtocolHeldTag
        ? holdForDaemonProtocol(resolved.daemonProtocolHeldTag, currentVersion)
        : 'not-available'
    }
    this.pendingPrereleaseFallback = resolved.prereleaseFallback
    if (resolved.lastGoodTag) {
      // While the newest tag publishes, a verified last-good feed lets electron-updater emit a real result.
      this.publishingWindowLastGoodCheck = { lastGoodTag: resolved.lastGoodTag }
      console.info(
        `[updater] release feed pinned to last-good: current=${currentVersion} includePrerelease=${resolved.includePrerelease} → ${resolved.url}`
      )
    } else {
      this.clearPublishingWindowLastGoodCheck()
      const label =
        resolved.source === 'stable-fallback'
          ? `stable fallback feed pinned: current=${currentVersion}`
          : `release feed pinned: current=${currentVersion} includePrerelease=${resolved.includePrerelease}`
      console.info(`[updater] ${label} → ${resolved.url}`)
    }
    this.pinTeamApprovedReleaseFeed(resolved.url, team, resolved.tags)
    return 'ready'
  }

  protected retryPrereleaseFallbackAfterMissingManifest(
    message: string,
    userInitiated: boolean | undefined,
    source: CheckFailureSource,
    failureKey: string,
    sourceError?: unknown
  ): boolean {
    if (
      !this.pendingPrereleaseFallback ||
      this.pendingPrereleaseFallback.retryLaunched ||
      !isMissingUpdateManifestFailure(message)
    ) {
      return false
    }
    const attemptId = this.activeUpdateCheckAttemptId
    if (attemptId === null) {
      return false
    }
    // A published tag may lack its manifest briefly; retry once on the previous feed for normal not-available handling.
    this.pendingPrereleaseFallback.retryLaunched = true
    this.pendingPrereleaseFallback.userInitiated = Boolean(userInitiated)
    this.pendingPrereleaseFallback.suppressedPrimaryPromiseFailureKey =
      source === 'event' ? failureKey : null
    this.pendingPrereleaseFallback.suppressedPrimaryEventFailure =
      source === 'promise' ? { failureKey, error: sourceError } : null
    this.pendingPrereleaseFallback.fallbackCheckingForUpdateSeen = false
    const { primaryTag, fallbackTag } = this.pendingPrereleaseFallback
    const url = getReleaseDownloadUrl(fallbackTag, this.getGithubReleaseFeed())
    console.info(
      `[updater] prerelease manifest missing for ${primaryTag}; retrying once against ${url}`
    )
    const autoUpdater = this.getAutoUpdater()
    autoUpdater.setFeedURL(getGenericUpdateFeedOptions(url))
    this.userInitiatedCheck = Boolean(userInitiated)
    this.backgroundCheckLaunchPending = !userInitiated
    this.armUpdateCheckStallTimer(attemptId)
    void this.launchUpdateCheck(attemptId)
      .then(() => this.handleSettledUpdateCheckPromise(attemptId))
      .catch((err) => {
        if (!this.isActiveUpdateCheckAttempt(attemptId)) {
          return
        }
        const fallbackMessage = String(err?.message ?? err)
        if (userInitiated) {
          this.userInitiatedCheck = false
        } else {
          this.backgroundCheckLaunchPending = false
        }
        this.markMissingManifestPrereleaseFallbackPromiseHandled(fallbackMessage)
        this.consumeMissingManifestPrereleaseFallbackResult()
        void this.sendCheckFailureStatus(fallbackMessage, userInitiated, 'fallback-promise', err)
      })
    return true
  }
}
