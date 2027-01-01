import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { createRuntimeLocalManagedWorktree } from './runtime-local-worktree-create'
import type {
  buildRuntimeSetupReceipt,
  prepareRuntimeLocalWorktreeSetup
} from './runtime-local-worktree-setup'
import type { startRuntimeLocalWorktreeTerminals } from '../startup/runtime-local-worktree-terminal-startup'

export function buildCreatedManagedWorktreeResult<
  TMetadata extends Pick<CreateWorktreeResult, 'lineage' | 'workspaceLineage'>
>(args: {
  localCreate: Awaited<ReturnType<typeof createRuntimeLocalManagedWorktree<TMetadata>>>
  preparedSetup: Awaited<ReturnType<typeof prepareRuntimeLocalWorktreeSetup>>
  terminalResult: Awaited<ReturnType<typeof startRuntimeLocalWorktreeTerminals>>
  awaitTerminalProvisioning: boolean | undefined
  hasLineageInput: boolean
  buildSetupReceipt: typeof buildRuntimeSetupReceipt
}): CreateWorktreeResult {
  const {
    localCreate,
    preparedSetup,
    terminalResult,
    awaitTerminalProvisioning,
    hasLineageInput,
    buildSetupReceipt
  } = args
  const { worktree, created, addResult, metadataResult } = localCreate
  const { lineage, workspaceLineage } = metadataResult
  const { defaultTabs, setupTrustMismatch } = preparedSetup
  const {
    returnedSetup,
    didSpawnSetup,
    didSpawnStartup,
    setupTerminalHandle,
    startupTerminalHandle,
    startupTerminalTabId,
    startupTerminalPaneKey,
    startupTerminalPtyId
  } = terminalResult
  // Last, because a phone cuts a long text at its end.
  const warning = [terminalResult.warning, localCreate.companionSetupWarning]
    .filter(Boolean)
    .join(' ')

  return {
    worktree: {
      ...worktree,
      parentWorktreeId: lineage?.parentWorktreeId ?? null,
      childWorktreeIds: [],
      lineage,
      workspaceLineage,
      git: created
    },
    ...(hasLineageInput ? metadataResult : {}),
    ...(returnedSetup ? { setup: returnedSetup } : {}),
    ...(awaitTerminalProvisioning
      ? {
          setupReceipt: buildSetupReceipt(preparedSetup, didSpawnSetup, setupTerminalHandle)
        }
      : {}),
    ...(defaultTabs ? { defaultTabs } : {}),
    ...(setupTrustMismatch ? { setupTrustMismatch } : {}),
    ...(warning ? { warning } : {}),
    ...(localCreate.staleBase ? { staleBase: localCreate.staleBase } : {}),
    ...(localCreate.baseFallback ? { baseFallback: localCreate.baseFallback } : {}),
    ...(addResult.localBaseRefRefresh
      ? { localBaseRefRefresh: addResult.localBaseRefRefresh }
      : {}),
    ...(addResult.localBaseRefUpdateSuggestion
      ? { localBaseRefUpdateSuggestion: addResult.localBaseRefUpdateSuggestion }
      : {}),
    ...(didSpawnStartup && startupTerminalHandle
      ? {
          startupTerminal: {
            spawned: true,
            handle: startupTerminalHandle,
            ...(startupTerminalTabId ? { tabId: startupTerminalTabId } : {}),
            ...(startupTerminalPaneKey ? { paneKey: startupTerminalPaneKey } : {}),
            ...(startupTerminalPtyId ? { ptyId: startupTerminalPtyId } : {}),
            surface: 'background' as const
          }
        }
      : {})
  }
}
