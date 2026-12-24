import { prepareAutomaticRoutingMessage } from '../../../../shared/automatic-routing-instructions'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ChatFileCleanup } from '../../../native-chat/chat-files/chat-file-cleanup'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionAdapterRouter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import type { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import {
  withProviderNaming,
  type createStructuredAgentSessionProviderNaming
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-provider-naming'
import { createHostSidecarPromptSuggestions } from '../../../native-chat/prompt-suggestions/structured-prompt-suggestion-host-factory'
import { observePRWatchCommittedRows } from '../lifecycle/pr-watch-runtime'
import type { CatalogOwner } from '../model-catalog/structured-agent-model-catalog-wiring'
import {
  createStructuredAgentSessionOwnerProbe,
  createStructuredAgentSessionOwnerProbes
} from '../ownership/structured-agent-session-owner-probe'
import { AgentSessionRecoveryCapsule } from '../records/agent-session-recovery-capsule'
import type { OpenedAgentSessionRecordStore } from '../records/agent-session-record-store-slot'
import { structuredQuestionStatusObserver } from './structured-agent-session-question-status-observer'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'

type ProviderNaming = ReturnType<typeof createStructuredAgentSessionProviderNaming>

export function buildStructuredAgentSessionHostOptions(args: {
  deps: StructuredAgentSessionRuntimeDeps
  store: OpenedAgentSessionRecordStore['store']
  journalDatabase: OpenedAgentSessionRecordStore['journalDatabase']
  adapter: StructuredAgentSessionAdapterRouter
  agents: StructuredAgentRegistry
  modelCatalog: CatalogOwner['modelCatalog']
  providerNaming: ProviderNaming
  isReadOnly: (sessionId: string) => boolean
  getHost: () => StructuredAgentSessionHost | null
  getChatFileCleanup: () => ChatFileCleanup | null
}): ConstructorParameters<typeof StructuredAgentSessionHost>[0] {
  const {
    deps,
    store,
    journalDatabase,
    adapter,
    agents,
    modelCatalog,
    providerNaming,
    isReadOnly,
    getHost,
    getChatFileCleanup
  } = args
  const nameProvider = (record: AgentSessionRecord): void => {
    if (!isReadOnly(record.sessionId)) {
      void providerNaming.push(record)
    }
  }
  return {
    prepareUserMessage: (record, body) =>
      prepareAutomaticRoutingMessage(
        body,
        deps.resolveAutomaticRoutingSettings?.(),
        record.provider,
        deps.hasOpenDispatch?.(record)
      ),
    store,
    adapter,
    sidecarPromptSuggestions: createHostSidecarPromptSuggestions(deps, store, adapter, getHost),
    nameProviderConversation: (record) => {
      if (!isReadOnly(record.sessionId)) {
        void providerNaming.push(record, true)
      }
    },
    agents,
    recoveryCapsule: new AgentSessionRecoveryCapsule(deps.stateDirectory),
    journalDatabase,
    claimKeyId: deps.claimKeyId,
    usageLimitAutoContinue: deps.usageLimitAutoContinue,
    ...(deps.assertQueuedMessageAllowed
      ? { assertQueuedMessageAllowed: deps.assertQueuedMessageAllowed }
      : {}),
    ...(deps.restartContinued ? { restartContinued: deps.restartContinued } : {}),
    ...(deps.idleSweep ? { idleSweep: deps.idleSweep } : {}),
    ...(deps.idleCompaction ? { idleCompaction: deps.idleCompaction } : {}),
    probeOwner: createStructuredAgentSessionOwnerProbe(deps.hostId),
    probeOwners: createStructuredAgentSessionOwnerProbes(deps.hostId),
    resolveWorkspacePath: deps.resolveWorkspacePath,
    ...(deps.createWorkspacePathResolver
      ? { createWorkspacePathResolver: deps.createWorkspacePathResolver }
      : {}),
    ...(deps.isWorkspaceGone ? { isWorkspaceGone: deps.isWorkspaceGone } : {}),
    ...(deps.resolveSwitchAccountHome
      ? { resolveSwitchAccountHome: deps.resolveSwitchAccountHome }
      : {}),
    ...(deps.canSwitchAntigravityAccount
      ? { canSwitchAntigravityAccount: deps.canSwitchAntigravityAccount }
      : {}),
    logger: deps.logger,
    ...(deps.onRequestFailure ? { onRequestFailure: deps.onRequestFailure } : {}),
    ...(deps.onIdleProviderDeath ? { onIdleProviderDeath: deps.onIdleProviderDeath } : {}),
    ...(deps.onUserClosedProvider ? { onUserClosedProvider: deps.onUserClosedProvider } : {}),
    ...(deps.onProviderSwitched ? { onProviderSwitched: deps.onProviderSwitched } : {}),
    ...(deps.onContextCleared ? { onContextCleared: deps.onContextCleared } : {}),
    ...(deps.resolveDefaultTargetSelection
      ? { resolveDefaultTargetSelection: deps.resolveDefaultTargetSelection }
      : {}),
    ...(deps.configuredPermissionMode
      ? { configuredPermissionMode: deps.configuredPermissionMode }
      : {}),
    onChildEnded: (sessionId) => {
      const record = store.getRecord(sessionId)
      const chatFileCleanup = getChatFileCleanup()
      return record && chatFileCleanup ? chatFileCleanup.chatAgentEnded(record) : Promise.resolve()
    },
    observeCommittedRows: observePRWatchCommittedRows,
    onSessionStatusChanged: structuredQuestionStatusObserver(deps, store),
    bindWorkerRuntime: deps.bindWorkerRuntime,
    ...(deps.readWorkerDockPresence ? { readWorkerDockPresence: deps.readWorkerDockPresence } : {}),
    ...(deps.sessionMembershipCurrent
      ? { sessionMembershipCurrent: deps.sessionMembershipCurrent }
      : {}),
    ...(deps.statusSink ? { statusSink: deps.statusSink } : {}),
    ...(deps.conversationNaming
      ? { conversationNaming: withProviderNaming(deps.conversationNaming, nameProvider) }
      : {}),
    ...(deps.turnContext ? { turnContext: deps.turnContext } : {}),
    ...(deps.hasOpenDispatch ? { hasOpenDispatch: deps.hasOpenDispatch } : {}),
    ...(deps.autoVersionFallback ? { autoVersionFallback: deps.autoVersionFallback } : {}),
    ...(deps.quietTurnEnd ? { quietTurnEnd: deps.quietTurnEnd } : {}),
    ...(deps.isBotHome ? { isBotHome: deps.isBotHome } : {}),
    ...(deps.teammateListsChat ? { teammateListsChat: deps.teammateListsChat } : {}),
    ...(deps.queuedAgentMessageOwed ? { queuedAgentMessageOwed: deps.queuedAgentMessageOwed } : {}),
    ...(deps.startupLimits ? { startupLimits: deps.startupLimits } : {}),
    ...(deps.onSessionTabHidden ? { onSessionTabHidden: deps.onSessionTabHidden } : {}),
    ...(deps.onMessageAdmitted ? { onMessageAdmitted: deps.onMessageAdmitted } : {}),
    ...(deps.onPermissionPicked ? { onPermissionPicked: deps.onPermissionPicked } : {}),
    ...(deps.launchAccountHome ? { launchAccountHome: deps.launchAccountHome } : {}),
    ...(deps.launchTools ? { launchTools: deps.launchTools } : {}),
    isReadOnlySession: isReadOnly,
    ephemeralSession: isReadOnly,
    ...(deps.assertNoTerminalWriter ? { assertNoTerminalWriter: deps.assertNoTerminalWriter } : {}),
    ...(modelCatalog ? { modelCatalog } : {})
  }
}
