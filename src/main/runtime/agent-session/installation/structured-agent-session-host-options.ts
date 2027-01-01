import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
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
import { readProviderDetachedJobs } from '../../../provider-process/provider-detached-jobs'
import { wslMovedChatCheckpointFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { observePRWatchCommittedRows } from '../lifecycle/pr-watch-runtime'
import type { CatalogOwner } from '../model-catalog/structured-agent-model-catalog-wiring'
import type { StructuredAgentAdapterContext } from './structured-agent-runtime-registration-types'
import {
  createStructuredAgentSessionOwnerProbe,
  createStructuredAgentSessionOwnerProbes
} from '../ownership/structured-agent-session-owner-probe'
import { AgentSessionRecoveryCapsule } from '../records/recovery/agent-session-recovery-capsule'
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
  environment: StructuredAgentAdapterContext['environment']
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
    environment,
    modelCatalog,
    providerNaming,
    isReadOnly,
    getHost,
    getChatFileCleanup
  } = args
  const nameProvider = (record: AgentSessionRecord, inheritance = false): void => {
    if (!isReadOnly(record.sessionId)) {
      void providerNaming.push(record, inheritance)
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
    nameProviderConversation: (record) => nameProvider(record, true),
    agents,
    recoveryCapsule: new AgentSessionRecoveryCapsule(deps.stateDirectory),
    journalDatabase,
    claimKeyId: deps.claimKeyId,
    usageLimitAutoContinue: deps.usageLimitAutoContinue,
    ...(deps.assertQueuedMessageAllowed
      ? { assertQueuedMessageAllowed: deps.assertQueuedMessageAllowed }
      : {}),
    ...(deps.chatPaused ? { chatPaused: deps.chatPaused } : {}),
    ...(deps.restartContinued ? { restartContinued: deps.restartContinued } : {}),
    ...(deps.idleSweep ? { idleSweep: deps.idleSweep } : {}),
    ...(deps.idleCompaction ? { idleCompaction: deps.idleCompaction } : {}),
    probeOwner: createStructuredAgentSessionOwnerProbe(deps.hostId),
    probeOwners: createStructuredAgentSessionOwnerProbes(deps.hostId),
    launchArgsSetEffort: async (agent) => {
      const args = await deps.resolveLaunchArgs(agent)
      const effort = getAgentSessionOptionLaunchCatalog(agent)?.unknownModelOptions?.find(
        (option) => option.id === 'effort'
      )
      return effort?.apply.removeAgentArgs?.(args).length !== args.length
    },
    resolveLaunchEnv: (provider) => environment.resolveAgentEnvironment(provider),
    resolveWorkspacePath: deps.resolveWorkspacePath,
    checkpointFolder: wslMovedChatCheckpointFolder,
    ...(deps.createWorkspacePathResolver
      ? { createWorkspacePathResolver: deps.createWorkspacePathResolver }
      : {}),
    ...(deps.isWorkspaceGone ? { isWorkspaceGone: deps.isWorkspaceGone } : {}),
    openCodeProfileStatus: deps.openCodeProfileStatus,
    ...(deps.resolveSwitchAccountHome
      ? { resolveSwitchAccountHome: deps.resolveSwitchAccountHome }
      : {}),
    ...(deps.canSwitchAntigravityAccount
      ? { canSwitchAntigravityAccount: deps.canSwitchAntigravityAccount }
      : {}),
    logger: deps.logger,
    ...(deps.onRequestFailure ? { onRequestFailure: deps.onRequestFailure } : {}),
    onKeptAgentGone: deps.onKeptAgentGone,
    ...(deps.onIdleProviderDeath ? { onIdleProviderDeath: deps.onIdleProviderDeath } : {}),
    ...(deps.onUserClosedProvider ? { onUserClosedProvider: deps.onUserClosedProvider } : {}),
    ...(deps.onProviderSwitched ? { onProviderSwitched: deps.onProviderSwitched } : {}),
    ...(deps.onContextCleared ? { onContextCleared: deps.onContextCleared } : {}),
    resolveDefaultTargetSelection: deps.resolveDefaultTargetSelection,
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
    onSessionAtRest: deps.onSessionAtRest,
    readDetachedJobs: readProviderDetachedJobs,
    bindWorkerRuntime: deps.bindWorkerRuntime,
    ...(deps.readWorkerDockPresence ? { readWorkerDockPresence: deps.readWorkerDockPresence } : {}),
    sessionMembershipCurrent: deps.sessionMembershipCurrent,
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
