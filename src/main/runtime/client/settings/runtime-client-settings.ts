import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../shared/orca-profiles/orca-cloud-team-policy'
import { SharingUnavailableOnHostError } from '../../../../shared/remote-runtime/host-status/sharing-unavailable-on-host'
import { isTeamFeatureBlocked } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import { applyPRBotAuthorOverride } from '../../../../shared/source-control/review-comments/pr-bot-author-overrides'
import {
  applyTerminalQuickCommandMutation,
  type TerminalQuickCommandMutation
} from '../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { haveSameDisabledTuiAgents } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { applyNativeChatSessionOptionSettingsMutation } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { NativeChatSessionOptionSettingsMutation } from '../../../../shared/native-chat/input/native-chat-session-options'
import type { TerminalQuickCommand } from '../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { hermesLaunchNeedsPlugin } from '../../../hermes/hermes-arguments-profile'
import {
  agentLaunchSettingsMutationUpdates,
  projectAgentLaunchSettings,
  type AgentLaunchSettings,
  type AgentLaunchSettingsMutation
} from '../../../../shared/agent-launch/choices/agent-launch-settings'
import { agentLaunchSettingsRollbackUpdates } from '../../terminal/launch/agent-launch-settings-rollback'
import {
  buildRuntimeClientSettingsPatch,
  projectRuntimeClientSettingsUpdateReply,
  runtimeClientSettingsUpdateMovesWorktreeRoots,
  type RuntimeClientSettings,
  type RuntimeClientSettingsUpdate
} from './runtime-client-settings-shape'
import * as hookReconcile from './runtime-client-settings-hook-reconcile'
import { trackAutomaticAccountSwitchingSettingUpdate } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  projectRuntimeClientSettings,
  type RuntimeSharingServicePresence
} from './runtime-client-settings-projection'

export type { RuntimeSharingServicePresence } from './runtime-client-settings-projection'

export class RuntimeClientSettingsController {
  private reconciliationGeneration = 0
  private reconciliationTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly store: hookReconcile.SettingsStore | null,
    private readonly notifyReposChanged: (() => void) | undefined = undefined,
    private readonly sharingServices: RuntimeSharingServicePresence | undefined = undefined,
    private readonly isHeadless: () => boolean = () => false
  ) {}

  get(): RuntimeClientSettings {
    if (!this.store?.getSettings) {
      throw new Error('runtime_unavailable')
    }
    return projectRuntimeClientSettings(
      this.store.getSettings(),
      this.sharingServices,
      this.isHeadless()
    )
  }

  async update(updates: RuntimeClientSettingsUpdate) {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    if (
      updates.agentSkillSharingEnabled !== undefined &&
      this.sharingServices?.skills() === false
    ) {
      throw new SharingUnavailableOnHostError('skills')
    }
    if (updates.artifactSharingEnabled !== undefined) {
      if (this.sharingServices?.artifacts() === false) {
        throw new SharingUnavailableOnHostError('artifacts')
      }
      if (isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)) {
        throw new Error('Artifact sharing is turned off by your team.')
      }
    }
    const heldProof = hookReconcile.pendingBirthProof()
    const pending = hookReconcile.loadAgentHookEdit(this.store, updates, heldProof)
    const hooks = pending ? await pending : null
    let beforeSettings = this.store.getSettings()
    const patch = buildRuntimeClientSettingsPatch(beforeSettings, updates, process.platform)
    if (hooks) {
      const saved = await hooks.saveAgentHookEdit(this.store, patch)
      beforeSettings = saved.before
      if (!hookReconcile.isModeOnlyHookEdit(updates)) {
        await saved.hookResult
      }
    } else {
      this.store.updateSettings(patch, { notifyListeners: true })
    }
    const settings = this.store.getSettings()
    trackAutomaticAccountSwitchingSettingUpdate(beforeSettings, settings, updates)
    await hookReconcile.reconcileAgentView(beforeSettings, settings, updates, this.store, heldProof)
    // Nesting or workspaceDir changes move the worktree roots the base-directory watcher follows.
    if (runtimeClientSettingsUpdateMovesWorktreeRoots(updates)) {
      this.notifyReposChanged?.()
    }
    const reconcile = hookReconcile.settingsUpdateHookReconcile(beforeSettings, settings, updates)
    if (reconcile) {
      await this.reconcileManagedAgentHooks({ hermesOnly: reconcile === 'hermes', heldProof })
    }
    return projectRuntimeClientSettingsUpdateReply(this.get(), updates)
  }

  getTerminalQuickCommands(): TerminalQuickCommand[] {
    if (!this.store?.getSettings) {
      throw new Error('runtime_unavailable')
    }
    return this.store.getSettings().terminalQuickCommands ?? []
  }

  getAgentLaunch(): AgentLaunchSettings {
    if (!this.store?.getSettings) {
      throw new Error('runtime_unavailable')
    }
    return projectAgentLaunchSettings(this.store.getSettings(), process.platform)
  }

  async mutateAgentLaunch(mutation: AgentLaunchSettingsMutation): Promise<AgentLaunchSettings> {
    const store = this.store
    if (!store?.getSettings || !store.updateSettings || !store.runDurableMutation) {
      throw new Error('runtime_unavailable')
    }
    const applySettings = store.updateSettings.bind(store)
    const heldProof = hookReconcile.pendingBirthProof()
    const committed = await store.runDurableMutation(() => {
      const before = store.getSettings()
      const updates = agentLaunchSettingsMutationUpdates(before, mutation, process.platform)
      applySettings(updates, { notifyListeners: true })
      const applied = store.getSettings()
      return {
        value: {
          settings: projectAgentLaunchSettings(applied, process.platform),
          reconcileHooks:
            updates.disabledTuiAgents !== undefined &&
            !haveSameDisabledTuiAgents(before.disabledTuiAgents, applied.disabledTuiAgents),
          reconcileHermesHooks: hermesLaunchNeedsPlugin(before, applied)
        },
        writtenHostIds: [],
        rollback: () => {
          const rollback = agentLaunchSettingsRollbackUpdates(
            before,
            applied,
            store.getSettings(),
            updates
          )
          if (Object.keys(rollback).length > 0) {
            applySettings(rollback, { notifyListeners: true })
          }
        }
      }
    })
    if (committed.reconcileHooks || committed.reconcileHermesHooks) {
      void this.reconcileManagedAgentHooks({
        hermesOnly: !committed.reconcileHooks,
        heldProof: heldProof ?? hookReconcile.pendingBirthProof()
      }).catch((error) => {
        console.error(
          '[agent-hooks] Failed to reconcile managed hooks after saving launch settings:',
          error
        )
      })
    }
    return committed.settings
  }

  updateTerminalQuickCommands(mutation: TerminalQuickCommandMutation): TerminalQuickCommand[] {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    const current = this.getTerminalQuickCommands()
    const next = applyTerminalQuickCommandMutation(current, mutation)
    this.store.updateSettings({ terminalQuickCommands: next }, { notifyListeners: true })
    return this.getTerminalQuickCommands()
  }

  updatePRBotAuthorOverride(args: { author: string; isBot: boolean }): RuntimeClientSettings {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    const current = this.store.getSettings().prBotAuthorOverrides
    this.store.updateSettings(
      { prBotAuthorOverrides: applyPRBotAuthorOverride(current, args.author, args.isBot) },
      { notifyListeners: true }
    )
    return this.get()
  }

  updateNativeChatSessionOptions(mutation: NativeChatSessionOptionSettingsMutation): void {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    const next = applyNativeChatSessionOptionSettingsMutation(
      this.store.getSettings().nativeChatSessionOptions,
      mutation
    )
    if (next) {
      this.store.updateSettings({ nativeChatSessionOptions: next }, { notifyListeners: true })
    }
  }

  /** `hermesOnly` leaves other agents alone; a full reconcile queued after it covers Hermes too. */
  private reconcileManagedAgentHooks({
    hermesOnly = false,
    heldProof = hookReconcile.pendingBirthProof()
  }: { hermesOnly?: boolean; heldProof?: Promise<void> | null } = {}): Promise<void> {
    const generation = hermesOnly ? this.reconciliationGeneration : ++this.reconciliationGeneration
    const run = () =>
      hookReconcile.runManagedHookReconcile({
        owner: this,
        store: this.store,
        hermesOnly,
        heldProof,
        isCurrent: () => generation === this.reconciliationGeneration
      })
    const reconciliation = this.reconciliationTail.then(() =>
      heldProof ? heldProof.then(run) : run()
    )
    this.reconciliationTail = reconciliation.catch(() => {})
    return reconciliation
  }
}
