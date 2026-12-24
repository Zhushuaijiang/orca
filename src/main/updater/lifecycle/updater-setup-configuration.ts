import type { BrowserWindow } from 'electron'
import type { ReleaseFeedConfig } from '../../updater-release-feed-config'
import type { ReleaseChannel } from '../../../shared/updater/release-channel'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import {
  managesUpdates,
  sameTeamUpdatePolicy,
  type TeamUpdatePolicy
} from '../releases/updater-release-policy'
import type { UpdateSource, UpdateStatus } from '../../../shared/updater/update-status-types'
import type { ElectronAutoUpdater } from '../electron-updater-loader'
import { getLinuxPackageType } from '../linux-package/linux-update-package-type'
import { createUpdaterDiagnosticLogger } from '../linux-package/linux-package-install-diagnostic'
import { getServeUpdateHandoffFailure } from '../serve-update-handoff'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import type { TeamRestartOptions } from './updater-required-restart'
import { sameTeamUpdateRestartScope } from './team-update-restart-record'
import { configureMacShipItScheduling } from '../mac-install/macos-shipit-scheduling'
import { resolveWindowsUpdateInstallDirectory } from './windows-update-install-directory'
import type { PreQuitCleanupFailureMode, UpdateInstallMode } from './updater-state'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'

export type UpdaterSetupOptions = {
  getMainWindow?: () => BrowserWindow | null
  getLastUpdateCheckAt?: () => number | null
  onBeforeQuit?: () => void | Promise<void>
  setLastUpdateCheckAt?: (timestamp: number) => void
  getPendingUpdateNudgeId?: () => string | null
  getDismissedUpdateNudgeId?: () => string | null
  setPendingUpdateNudgeId?: (id: string | null) => void
  setDismissedUpdateNudgeId?: (id: string | null) => void
  getReleaseChannelOverride?: () => ReleaseChannel | null
  getTeamUpdatePolicy?: () => TeamUpdatePolicy | undefined
  onTeamUpdatePolicyChanged?: (listener: () => void) => void
  teamRestart?: TeamRestartOptions
  getUpdateDelayDays?: () => number
  getAutomaticUpdateMode?: () => AutomaticUpdateMode
  getAutomaticUpdates?: () => boolean
  installMode?: UpdateInstallMode
  onBeforeQuitFailure?: PreQuitCleanupFailureMode
}

export function reportServeUpdateHandoffFailure(sendStatus: (status: UpdateStatus) => void): void {
  const serveHandoffFailure = getServeUpdateHandoffFailure()
  if (!serveHandoffFailure) {
    return
  }
  recordUpdaterLifecycle(
    'headless_serve_handoff_failed',
    { reason: serveHandoffFailure.reason },
    { level: 'warn', message: 'Supervised serve update did not complete' }
  )
  sendStatus({
    state: 'error',
    ...updaterCodedMessage('serveUpdateIncomplete', { reason: serveHandoffFailure.reason }),
    failurePhase: 'install',
    version: serveHandoffFailure.targetVersion,
    userInitiated: true
  })
}

export function configureNativeAutoUpdater(args: {
  autoUpdater: ElectronAutoUpdater
  activeUpdateSource: 'release' | UpdateSource
  updateInstallMode: UpdateInstallMode
  releaseFeedConfig: ReleaseFeedConfig
  onImplicitInstallOnQuitResolved: (implicitInstallOnQuit: boolean) => void
  applyTeamPolicyBeforeQuit: () => void
}): void {
  const {
    autoUpdater,
    activeUpdateSource,
    updateInstallMode,
    releaseFeedConfig,
    onImplicitInstallOnQuitResolved,
    applyTeamPolicyBeforeQuit
  } = args

  configureMacShipItScheduling()
  // Start automatic downloads after Orca publishes the offer and finishes release checks.
  autoUpdater.autoDownload = false
  if (activeUpdateSource === 'release') {
    autoUpdater.allowDowngrade = false
    autoUpdater.disableDifferentialDownload = false
  }
  // Implicit quit install requires interactive mode and an explicit non-root/AppImage marker; serve requires handoff.
  onImplicitInstallOnQuitResolved(
    updateInstallMode === 'interactive' && getLinuxPackageType() === 'non-root'
  )
  autoUpdater.autoInstallOnAppQuit = false
  applyTeamPolicyBeforeQuit()
  // MacUpdater ignores quitAndInstall arguments; only the surviving CLI supervisor may relaunch serve.
  autoUpdater.autoRunAppAfterInstall = updateInstallMode === 'interactive'
  // Keep native updater diagnostics visible through local logging.
  autoUpdater.logger = createUpdaterDiagnosticLogger() as never
  const installDirectory = resolveWindowsUpdateInstallDirectory(process.platform, process.execPath)
  if (installDirectory) {
    // NsisUpdater reads installDirectory, which the cross-platform AppUpdater type omits.
    Object.assign(autoUpdater, { installDirectory })
  }

  // Security: never re-add a verifyUpdateCodeSignature override — a no-op disables electron-updater's built-in Authenticode check and accepts any installer.
  if (activeUpdateSource === 'release' && releaseFeedConfig.mode === 'github') {
    autoUpdater.setFeedURL(getGenericUpdateFeedOptions(releaseFeedConfig.latestDownloadUrl))
  }
}

export function subscribeTeamPolicyUpdateChanges(args: {
  onTeamUpdatePolicyChanged?: (listener: () => void) => void
  getTeamUpdatePolicy: () => TeamUpdatePolicy | undefined
  getTeamRestartScope: () => ReturnType<TeamRestartOptions['scope']> | undefined
  invalidateTeamRestart: () => boolean
  applyTeamPolicyUpdateChange: (next: TeamUpdatePolicy | undefined) => void
}): () => TeamUpdatePolicy | undefined {
  let previousPolicy = args.getTeamUpdatePolicy()
  let previousScope = args.getTeamRestartScope()
  args.onTeamUpdatePolicyChanged?.(() => {
    const next = args.getTeamUpdatePolicy()
    const nextScope = args.getTeamRestartScope()
    const checkNeeded =
      (managesUpdates(previousPolicy) || managesUpdates(next)) &&
      (!sameTeamUpdatePolicy(previousPolicy, next) ||
        !sameTeamUpdateRestartScope(previousScope, nextScope))
    previousPolicy = next
    previousScope = nextScope
    if (!checkNeeded || args.invalidateTeamRestart()) {
      return
    }
    args.applyTeamPolicyUpdateChange(next)
  })
  return () => previousPolicy
}
