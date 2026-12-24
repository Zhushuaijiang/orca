import { initDfhisUpdater } from '../../dfhis-updater'
import {
  resolveAppReleaseFeedConfig,
  resolveAppReleaseFeedConfigSync
} from '../../updater-release-feed-config'
import { app } from 'electron'
import type { BrowserWindow } from 'electron'
import type { ReleaseBuild, ReleaseChannel } from '../../../shared/updater/release-channel'
import type { ReleaseBuildListOptions } from '../releases/updater-release-build-cache'
import { requiredMinimumVersion } from '../releases/updater-release-policy'
import type {
  LinuxPackageInstallInstructions,
  QuitAndInstallAdmission,
  UpdateCheckOptions,
  UpdateStatus
} from '../../../shared/updater/update-status-types'
import type {
  RemoteServerUpdateInstallOptions,
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { registerAutoUpdaterHandlers } from '../updater-events'
import { UpdaterDownloadInstall } from './updater-download-install'
import { handleElectronUpdaterProxyLogin } from './electron-updater-proxy-session'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  type UpdateInstallMode,
  type UpdateInstallTrigger
} from './updater-state'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'
import {
  configureNativeAutoUpdater,
  reportServeUpdateHandoffFailure,
  subscribeTeamPolicyUpdateChanges,
  type UpdaterSetupOptions
} from './updater-setup-configuration'

export type { UpdaterSetupOptions }

export class UpdaterSetup extends UpdaterDownloadInstall {
  checkForUpdates(): void {
    this.checkForUpdatesInBackground()
  }

  checkForUpdatesFromMenu(options?: UpdateCheckOptions): void {
    super.checkForUpdatesFromMenu(options)
  }

  downloadUpdate(automatic = false): void {
    super.downloadUpdate(automatic)
  }

  applyAutomaticUpdatesSetting(): void {
    if (!this.areBackgroundUpdateChecksEnabled()) {
      this.clearAutomaticUpdateTimers()
      this.cancelInFlightBackgroundUpdateCheck()
      return
    }
    if (this.autoUpdaterInitialized) {
      this.armAutomaticUpdateSchedules()
    }
    if (!this.isAutomaticDownloadAndInstallEnabled()) {
      return
    }
    if (this.currentStatus.state === 'downloaded' && !this.currentStatus.installing) {
      this.publishDownloadStatus(this.currentStatus)
    } else {
      this.downloadAvailableUpdateAutomatically()
    }
  }

  override quitAndInstall(
    trigger: UpdateInstallTrigger,
    isCurrentTeamRestart?: () => boolean
  ): QuitAndInstallAdmission {
    return super.quitAndInstall(trigger, isCurrentTeamRestart)
  }

  isQuittingForUpdate(): boolean {
    return super.isQuittingForUpdate()
  }

  getUpdateStatus(): UpdateStatus {
    return super.getUpdateStatus()
  }

  getRemoteServerUpdateSupport(): RemoteServerUpdateSupport {
    return super.getRemoteServerUpdateSupport()
  }

  getRemoteServerUpdaterSnapshot(runtimeId: string): RemoteServerUpdaterSnapshot {
    return super.getRemoteServerUpdaterSnapshot(runtimeId)
  }

  checkForRemoteServerUpdate(
    runtimeId: string,
    options?: UpdateCheckOptions
  ): RemoteServerUpdaterSnapshot {
    return super.checkForRemoteServerUpdate(runtimeId, options)
  }

  downloadRemoteServerUpdate(runtimeId: string): RemoteServerUpdaterSnapshot {
    return super.downloadRemoteServerUpdate(runtimeId)
  }

  installRemoteServerUpdate(
    runtimeId: string,
    options?: RemoteServerUpdateInstallOptions
  ): RemoteServerUpdateInstallResult {
    return super.installRemoteServerUpdate(runtimeId, options)
  }

  resolveUpdateInstallMode(isServeMode: boolean): UpdateInstallMode {
    return super.resolveUpdateInstallMode(isServeMode)
  }

  async getLinuxPackageInstallInstructions(): Promise<LinuxPackageInstallInstructions> {
    return super.getLinuxPackageInstallInstructions()
  }

  async showLinuxPackage(): Promise<void> {
    return super.showLinuxPackage()
  }

  async listAvailableReleaseBuilds(
    channel: ReleaseChannel,
    options?: ReleaseBuildListOptions
  ): Promise<ReleaseBuild[]> {
    return super.listAvailableReleaseBuilds(channel, options)
  }

  dismissNudge(): void {
    super.dismissNudge()
  }

  dismissAvailableUpdate(): void {
    super.dismissAvailableUpdate()
  }

  setupAutoUpdater(mainWindow: BrowserWindow | null, opts?: UpdaterSetupOptions): void {
    // Resolve packaged feed metadata synchronously: awaiting here left a window
    // where `disabled` builds fell back to the GitHub feed and offered upstream
    // releases that would overwrite DFHIS customizations.
    this.releaseFeedConfig = resolveAppReleaseFeedConfigSync(() => app.getAppPath())
    void resolveAppReleaseFeedConfig(() => app.getAppPath()).then((config) => {
      this.releaseFeedConfig = config
      if (app.isPackaged && this.activeUpdateSource === 'release' && config.mode === 'github') {
        this.getAutoUpdater().setFeedURL(getGenericUpdateFeedOptions(config.latestDownloadUrl))
      }
    })
    // Keep direct-window callers compatible; desktop composition supplies the lifecycle getter.
    this.getMainWindow = opts?.getMainWindow ?? (mainWindow ? () => mainWindow : this.getMainWindow)
    initDfhisUpdater((status) => this.sendStatus(status))
    this.onBeforeQuitCleanup = opts?.onBeforeQuit ?? null
    this.onBeforeQuitFailure = opts?.onBeforeQuitFailure ?? 'continue'
    this.persistLastUpdateCheckAt = opts?.setLastUpdateCheckAt ?? null
    this._getLastUpdateCheckAt = opts?.getLastUpdateCheckAt ?? null
    this._getPendingUpdateNudgeId = opts?.getPendingUpdateNudgeId ?? null
    this._getDismissedUpdateNudgeId = opts?.getDismissedUpdateNudgeId ?? null
    this._setPendingUpdateNudgeId = opts?.setPendingUpdateNudgeId ?? null
    this._setDismissedUpdateNudgeId = opts?.setDismissedUpdateNudgeId ?? null
    this.getReleaseChannelOverride = opts?.getReleaseChannelOverride ?? null
    this.getTeamUpdatePolicy = opts?.getTeamUpdatePolicy ?? null
    this.teamRestartOptions = opts?.teamRestart
    this.getUpdateDelayDays = opts?.getUpdateDelayDays ?? null
    this.getAutomaticUpdateMode = opts?.getAutomaticUpdateMode ?? null
    this.getAutomaticUpdates = opts?.getAutomaticUpdates ?? null
    this.updateInstallMode = opts?.installMode ?? 'interactive'
    this.lastInstallDeferralVersion = { download: null, install: null }

    reportServeUpdateHandoffFailure((status) => this.sendStatus(status))

    if (!app.isPackaged) {
      return
    }

    const autoUpdater = this.getAutoUpdater()
    configureNativeAutoUpdater({
      autoUpdater,
      activeUpdateSource: this.activeUpdateSource,
      updateInstallMode: this.updateInstallMode,
      releaseFeedConfig: this.releaseFeedConfig,
      onImplicitInstallOnQuitResolved: (implicitInstallOnQuit) => {
        this.implicitInstallOnQuit = implicitInstallOnQuit
      },
      applyTeamPolicyBeforeQuit: () => this.applyTeamPolicyBeforeQuit()
    })
    if (this.autoUpdaterInitialized) {
      return
    }
    this.autoUpdaterInitialized = true
    autoUpdater.on('login', handleElectronUpdaterProxyLogin)

    const getLatestTeamPolicy = subscribeTeamPolicyUpdateChanges({
      onTeamUpdatePolicyChanged: opts?.onTeamUpdatePolicyChanged,
      getTeamUpdatePolicy: () => this.getTeamUpdatePolicy?.(),
      getTeamRestartScope: () => this.teamRestartOptions?.scope(),
      invalidateTeamRestart: () => this.invalidateTeamRestart(),
      applyTeamPolicyUpdateChange: (next) => this.applyTeamPolicyUpdateChange(next)
    })

    registerAutoUpdaterHandlers({
      autoUpdater,
      clearBackgroundCheckLaunchPending: () => this.clearBackgroundCheckLaunchPending(),
      clearAvailableUpdateContext: () => this.clearAvailableUpdateContext(),
      consumeMissingManifestPrereleaseFallbackResult: () =>
        this.consumeMissingManifestPrereleaseFallbackResult(),
      getPublishingWindowLastGoodCheck: () => this.getPublishingWindowLastGoodCheck(),
      getMissingManifestPrereleaseFallbackUserInitiated: () =>
        this.getMissingManifestPrereleaseFallbackUserInitiated(),
      getCurrentStatus: () => this.currentStatus,
      getActiveUpdateCheckEventAttemptId: () => this.getActiveUpdateCheckEventAttemptId(),
      getKnownReleaseUrl: () => this.getKnownReleaseUrl(),
      getPendingInstallVersion: () => this.getPendingInstallVersion(),
      getUserInitiatedCheck: () => this.userInitiatedCheck,
      handleQuitAndInstallFailure: (error) => this.handleQuitAndInstallFailure(error),
      isQuitAndInstallHandoffActive: () => this.isQuitAndInstallHandoffActive(),
      hasInstallableDownloadedVersion: () => this.hasInstallableDownloadedVersion(),
      isLocalBuildCheck: () => this.activeUpdateSource === 'local',
      // Explicit pinned jumps may target versions older than the running build.
      isPinnedBuildCheck: () => this.isPinnedBuildActive,
      shouldHandleUpdaterErrorEvent: () => this.shouldHandleUpdaterErrorEvent(),
      clearUpdateAvailableEventPending: (attemptId) =>
        this.clearUpdateAvailableEventPending(attemptId),
      isActiveUpdateCheckAttempt: (attemptId) => this.isActiveUpdateCheckAttempt(attemptId),
      markUpdateCheckEventAttempt: () => this.markUpdateCheckEventAttempt(),
      markUpdateAvailableEventPending: (attemptId) =>
        this.markUpdateAvailableEventPending(attemptId),
      markMissingManifestPrereleaseFallbackChecking: () =>
        this.markMissingManifestPrereleaseFallbackChecking(),
      performQuitAndInstall: () => this.performRecordedInstall('manual'),
      commitStagedMacInstall: () => this.commitStagedMacInstall(),
      finishMacStaging: () => this.finishMacStaging(),
      failMacStaging: (error) => {
        this.finishMacStaging()
        this.failMacStaging(error)
      },
      isAwaitingMacStaging: () => this.isAwaitingMacStaging(),
      isMacStagingDeferredToInstall: () => this.isMacStagingDeferredToInstall(),
      shouldAcceptDownloadedUpdate: (version, obsolete) =>
        this.shouldAcceptDownloadedUpdate(version, obsolete),
      watchMacStaging: (version) => this.watchMacStaging(version),
      shouldDeferMacQuitForInstall: () => this.updateInstallMode === 'interactive',
      recordCompletedUpdateCheck: () => this.recordCompletedUpdateCheck(),
      restoreReleaseUpdateSource: () => this.restoreReleaseUpdateSource(),
      sendCheckFailureStatus: (message, userInitiated, source, sourceError) =>
        this.sendCheckFailureStatus(message, userInitiated, source, sourceError),
      sendErrorStatus: (message, userInitiated) => this.sendErrorStatus(message, userInitiated),
      sendStatus: (status) => this.publishDownloadStatus(status),
      publishUpdateOffer: (status, options) => this.publishUpdateOffer(status, options),
      scheduleAutomaticUpdateCheck: (delayMs) => this.scheduleAutomaticUpdateCheck(delayMs),
      shouldSuppressMissingManifestPrereleaseFallbackEvent: (message, error) =>
        this.shouldSuppressMissingManifestPrereleaseFallbackEvent(message, error),
      suppressMissingManifestPrereleaseFallbackPromiseFailure: (message) =>
        this.suppressMissingManifestPrereleaseFallbackPromiseFailure(message),
      setAvailableReleaseUrl: (releaseUrl) => {
        this.availableReleaseUrl = releaseUrl
      },
      setAvailableVersion: (version) => {
        this.availableVersion = version
      },
      setUserInitiatedCheck: (value) => {
        this.userInitiatedCheck = value
      }
    })

    if (this.isReleaseFeedDisabled()) {
      // DFHIS builds poll their own download server instead of the GitHub feed.
      this.runBackgroundUpdateCheck()
      this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
      return
    }

    const latestPolicy = getLatestTeamPolicy()
    this.startAutomaticUpdateMonitors({
      lastUpdateCheckAt: opts?.getLastUpdateCheckAt?.() ?? null,
      forceImmediate: Boolean(
        latestPolicy?.forceUpdates || requiredMinimumVersion(latestPolicy, app.getVersion())
      )
    })
  }
}
