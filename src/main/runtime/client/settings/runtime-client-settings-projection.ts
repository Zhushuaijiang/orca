import {
  DEFAULT_TASK_SOURCE,
  DEFAULT_VISIBLE_TASK_PROVIDERS
} from '../../../../shared/work-items/task-providers'
import { publishedLegacyChatPermissionMode } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../shared/orca-profiles/orca-cloud-team-policy'
import { isTeamFeatureBlocked } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import { normalizeSourceControlGroupOrder } from '../../../../shared/source-control/listing/source-control-group-order'
import { getHostDisplayLabelOverrides } from '../../../../shared/execution-host/host-setting-overrides'
import { getSettingsFocusedExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '../../../../shared/execution-host/default-worktree-host'
import { getDefaultWorkspaceCleanupRules } from '../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { projectChatPreferences } from '../../agent-session/launch/runtime-native-chat-preference-events'
import { normalizeDesktopTerminalScrollbackRows } from '../../../../shared/terminal/replay/terminal-scrollback-policy'
import { TERMINAL_DEFAULT_WORD_SEPARATOR } from '../../../../shared/terminal/input/terminal-word-separator'
import { normalizePRAutoRefreshCadence } from '../../../../shared/source-control/hosted-review/review-refresh-policy'
import { composeAgentLaunchProfile } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  projectHostNotificationSettings,
  projectRuntimeClientSettingsDefaults,
  type RuntimeClientSettings,
  type RuntimeHostDisplayLabelOverrides
} from './runtime-client-settings-shape'
import { normalizeNewTabMenuLayout } from '../../../../shared/new-tab-menu/new-tab-menu-layout'
import { projectSourceControlLaunchRecipes } from './runtime-client-source-control-ai-projection'
import { projectHostOwnedSettings } from '../../../../shared/settings/host-owned-settings'
import type { SettingsStore } from './runtime-client-settings-hook-reconcile'

/** Which Orca cloud services this host registered; hosts that predate them register none. */
export type RuntimeSharingServicePresence = {
  artifacts(): boolean
  skills(): boolean
}

export function projectRuntimeClientSettings(
  settings: ReturnType<NonNullable<SettingsStore['getSettings']>>,
  sharingServices: RuntimeSharingServicePresence | undefined,
  isHeadless: boolean
): RuntimeClientSettings {
  // Older clients read permission from composed argument text, before a stored choice existed.
  const launchProfile = composeAgentLaunchProfile(settings, process.platform)
  return {
    ...(settings.auxiliaryModels ? { auxiliaryModels: settings.auxiliaryModels } : {}),
    // Withheld without a service: clients treat absence as "ask the host", which names the real cause.
    ...projectHostOwnedSettings(settings, [
      ...(sharingServices?.artifacts() === false ? (['artifactSharingEnabled'] as const) : []),
      ...(sharingServices?.skills() === false ? (['agentSkillSharingEnabled'] as const) : [])
    ]),
    defaultTuiAgent: settings.defaultTuiAgent ?? null,
    defaultWorktreeHostId: normalizeDefaultWorktreeHostId(settings.defaultWorktreeHostId),
    newWorkspaceSetupOnly: false,
    disabledTuiAgents: settings.disabledTuiAgents ?? [],
    agentCmdOverrides: settings.agentCmdOverrides ?? {},
    agentDefaultArgs: launchProfile.agentDefaultArgs,
    agentDefaultEnv: launchProfile.agentDefaultEnv,
    agentStatusHooksEnabled: settings.agentStatusHooksEnabled !== false,
    claudeSubagentNavigationEnabled: settings.claudeSubagentNavigationEnabled !== false,
    // Mobile honors this Copy option; absence from older hosts means on (#19770).
    terminalCopyTrimsGutter: settings.terminalCopyTrimsGutter !== false,
    // Mobile honors Scroll to Bottom on Input; absence from older hosts means on.
    terminalScrollOnUserInput: settings.terminalScrollOnUserInput !== false,
    // Phones size their terminal scrollback and word selection the way this desktop's terminals do.
    terminalScrollbackRows: normalizeDesktopTerminalScrollbackRows(settings.terminalScrollbackRows),
    terminalWordSeparator: settings.terminalWordSeparator ?? TERMINAL_DEFAULT_WORD_SEPARATOR,
    defaultTaskSource: settings.defaultTaskSource ?? DEFAULT_TASK_SOURCE,
    defaultTaskViewPreset: settings.defaultTaskViewPreset ?? 'issues',
    visibleTaskProviders: settings.visibleTaskProviders ?? [...DEFAULT_VISIBLE_TASK_PROVIDERS],
    defaultRepoSelection: settings.defaultRepoSelection ?? null,
    // Persisted settings can violate the paired client's string-array contract.
    defaultLinearTeamSelection: Array.isArray(settings.defaultLinearTeamSelection)
      ? settings.defaultLinearTeamSelection.filter((id): id is string => typeof id === 'string')
      : null,
    githubProjects: settings.githubProjects,
    experimentalNewWorktreeCardStyle: settings.experimentalNewWorktreeCardStyle === true,
    experimentalWorktreeCardV2: settings.experimentalWorktreeCardV2 === true,
    skillsPageAvailable: settings.skillsPageAvailable === true,
    worktreeCardStyleInSettings: settings.worktreeCardStyleInSettings === true,
    worktreeCardDetailsRow: settings.worktreeCardDetailsRow !== false,
    compactWorktreeCards: settings.compactWorktreeCards === true,
    showPinnedWorktreesInGroups: settings.showPinnedWorktreesInGroups === true,
    minimaxGroupId: settings.minimaxGroupId ?? '',
    minimaxUsageModels: settings.minimaxUsageModels ?? 'general',
    minimaxEndpoint: settings.minimaxEndpoint ?? 'overseas',
    zcodePlanSite: settings.zcodePlanSite ?? 'zai',
    prBotAuthorOverrides: settings.prBotAuthorOverrides ?? [],
    // Paired clients order their Source Control lists the way this desktop does.
    sourceControlGroupOrder: normalizeSourceControlGroupOrder(settings.sourceControlGroupOrder),
    sourceControlCompareAgainstUpstream: settings.sourceControlCompareAgainstUpstream === true,
    prAutoRefresh: normalizePRAutoRefreshCadence(settings.prAutoRefresh),
    diffShowWhitespace: settings.diffShowWhitespace === true,
    // Paired clients render the same + menu customization they can edit.
    newTabMenuLayout: normalizeNewTabMenuLayout(settings.newTabMenuLayout),
    floatingTerminalNewTabMenuLayout: normalizeNewTabMenuLayout(
      settings.floatingTerminalNewTabMenuLayout
    ),
    ...(sharingServices?.artifacts() === false
      ? {}
      : {
          artifactSharingBlockedByTeam: isTeamFeatureBlocked(
            ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing
          )
        }),
    worktreeVisibilityDefaults: settings.worktreeVisibilityDefaults ?? { external: 'hide' },
    workspaceCleanupPolicy: settings.workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules(),
    machineName: settings.machineName ?? '',
    // A paired browser dictates through this host, which refuses unless these allow it.
    voice: {
      enabled: settings.voice?.enabled === true,
      sttModel: settings.voice?.sttModel ?? ''
    },
    nativeChatPermissionMode: publishedLegacyChatPermissionMode(settings),
    ...projectChatPreferences(settings),
    hostNotifications: projectHostNotificationSettings(settings.notifications),
    trackerAccountHost: getSettingsFocusedExecutionHostId(settings),
    // Why projected: a paired client's AI buttons start these actions' agents, and must honour
    // the agent saved for each one as the desktop does. Absent on older hosts.
    sourceControlAi: projectSourceControlLaunchRecipes(settings),
    ...projectRuntimeClientSettingsDefaults(settings, isHeadless),
    hostSettingOverrides: Object.fromEntries(
      [
        ...getHostDisplayLabelOverrides({ hostSettingOverrides: settings.hostSettingOverrides })
      ].map(([hostId, displayLabel]) => [hostId, { displayLabel }])
    ) as RuntimeHostDisplayLabelOverrides
  }
}
