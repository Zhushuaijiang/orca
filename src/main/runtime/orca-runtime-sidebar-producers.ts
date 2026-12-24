import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getHostDisplayLabelOverrides } from '../../shared/execution-host/host-setting-overrides'
import { getMainHttpClient } from '../network/http-client'
import { CollapseWriteOrder } from './client/settings/workspace-view-collapse-writes'
import { requireSwitchedOn } from './construction/require-sidebar-inputs-enabled'
import { getRuntimeDesktopSurface } from './construction/runtime-desktop-surface'
import type { RuntimeStore } from './construction/runtime-store-contract'
import { SidebarInputsFeed } from './sidebar-inputs/feed/sidebar-inputs-feed'
import type { sidebarFactsRuntime } from './sidebar-inputs/orca-runtime-sidebar-temporal'
import { RepoIconDataUrls } from './sidebar-inputs/repo-icons/repo-icon-data-urls'
import { sidebarInputsFeedDomains } from './sidebar-inputs/sidebar-inputs-feed-domains'
import { PairedServerRowsProducer } from './sidebar-inputs/workspace-rows/paired-server-rows-producer'
import {
  WorkspaceRowsProducer,
  type WorkspaceRowsSources
} from './sidebar-inputs/workspace-rows/workspace-rows-producer'
import type { WorkspaceLifecycleQueue } from './workspaces/lifecycle/workspace-lifecycle-queue'

export function createRuntimeSidebarProducers(sources: {
  store: () => RuntimeStore | null
  requireStore: () => RuntimeStore
  authoritativeWindowId: () => number | null
  sidebarFacts: () => ReturnType<typeof sidebarFactsRuntime>
  workspaceLifecycle: WorkspaceLifecycleQueue | null
  scan: WorkspaceRowsSources['scan']
  join: WorkspaceRowsSources['join']
  visible: WorkspaceRowsSources['visible']
  onClientEvent: WorkspaceRowsSources['onClientEvent']
  emitClientEvent: ConstructorParameters<typeof SidebarInputsFeed>[1]
  setOwnStoreInstallationId: (id: string) => void
}) {
  let sidebarInputsFeed: SidebarInputsFeed | null = null
  // Idle without relay hosts; refresh only while a window or phone consumes sidebar state.
  const pairedServerRows = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? new PairedServerRowsProducer({
        hasDemand: () => {
          const windowId = sources.authoritativeWindowId()
          return (
            sidebarInputsFeed?.subscribed === true ||
            (windowId !== null &&
              windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
              sources.store()?.getUI?.().sidebarOpen !== false)
          )
        },
        hostLabelOverrides: () => getHostDisplayLabelOverrides(sources.requireStore().getSettings())
      })
    : null
  // The phone's page shell loads no https image, so it draws repo icons from these.
  const repoIconDataUrls = new RepoIconDataUrls({
    repos: () => sources.store()?.getRepos() ?? [],
    fetch: (url, init) => getMainHttpClient().fetch(url, init),
    encoder: () => getRuntimeDesktopSurface().encodeRepoIconPng
  })
  const collapseWriteOrder = ORCA_SIDEBAR_INPUTS_IS_MAIN ? new CollapseWriteOrder() : null
  const workspaceRows = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? new WorkspaceRowsProducer({
        store: sources.store(),
        // Join metadata at read time so writes do not wait on Git scans.
        scan: sources.scan,
        join: sources.join,
        visible: sources.visible,
        lifecycle: sources.workspaceLifecycle,
        onClientEvent: sources.onClientEvent
      })
    : null
  sidebarInputsFeed = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? new SidebarInputsFeed(
        () =>
          sidebarInputsFeedDomains({
            facts: requireSwitchedOn(sources.sidebarFacts()),
            pairedServerRows: requireSwitchedOn(pairedServerRows),
            workspaceLifecycle: requireSwitchedOn(sources.workspaceLifecycle),
            workspaceRows: requireSwitchedOn(workspaceRows),
            repoIcons: repoIconDataUrls,
            store: sources.store,
            onClientEvent: sources.onClientEvent,
            onInstallationIdLoaded: sources.setOwnStoreInstallationId
          }),
        sources.emitClientEvent
      )
    : null
  return {
    pairedServerRows,
    repoIconDataUrls,
    collapseWriteOrder,
    workspaceRows,
    sidebarInputsFeed
  }
}
