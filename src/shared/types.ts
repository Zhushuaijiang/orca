// Thin re-export facade over upstream's per-domain shared modules.
// Keeps the fork's historic shared barrel imports working.
export { PET_SIZE_DEFAULT, PET_SIZE_MAX, PET_SIZE_MIN } from './pets/pet-types'
export type * from './types-provider-contracts'
export type { TuiAgent } from './agent-launch/catalog/tui-agent'
export type {
  BrowserCertificateFailure,
  BrowserCertificateProceedFailureReason,
  BrowserCertificateProceedResult,
  BrowserCookieImportResult,
  BrowserCookieImportSummary,
  BrowserHistoryEntry,
  BrowserLoadError,
  BrowserPage,
  BrowserSessionProfile,
  BrowserSessionProfileCreateOptions,
  BrowserSessionProfileScope,
  BrowserSessionProfileSource,
  BrowserSessionUserAgentMode,
  BrowserViewportOverride,
  BrowserViewportPresetId,
  BrowserWorkspace,
  BrowserWorkspace as BrowserTab
} from './browser/workspaces/browser-workspace-types'
export type { ClassifiedError } from './errors/classified-error'
export type {
  DiffComment,
  DiffCommentSource,
  DiffReviewScope,
  MobileDiffReviewFileState,
  MobileDiffReviewState
} from './file-review/diff-comment-types'
export type { FilesystemPathFlavor } from './file-access/filesystem-path-flavor'
export type { DirEntry } from './file-listing/directory-entry'
export type { MarkdownDocument } from './file-listing/file-document'
export type {
  SearchFileResult,
  SearchMatch,
  SearchOptions,
  SearchResult
} from './file-search/code-search-types'
export type { FsChangeEvent, FsChangedPayload } from './file-watch/filesystem-change-event'
export type { FolderWorkspace } from './folder-workspaces/folder-workspace-types'
export type {
  GitBranchChangeEntry,
  GitBranchCompareResult,
  GitBranchCompareSummary,
  GitCommitCompareResult,
  GitCommitCompareSummary,
  GitDiffBinaryResult,
  GitDiffResult,
  GitDiffTextResult
} from './git/diff/git-diff-compare-types'
export type {
  ForkSyncMode,
  GitForkSyncExpectedUpstream,
  GitForkSyncResult
} from './git/remotes/git-fork-sync'
export type {
  GitBranchChangeStatus,
  GitConflictKind,
  GitConflictOperation,
  GitConflictResolutionStatus,
  GitConflictStatusSource,
  GitFileStatus,
  GitStagingArea,
  GitStatusEntry,
  GitStatusResult,
  GitSubmoduleStatus,
  GitUncommittedEntry,
  GitUpstreamStatus
} from './git/status/git-status-types'
export type { GlobalSettings } from './settings/global-settings-types'
export type { OrcaWorkspaceLayout } from './worktree/paths/orca-workspace-layout'
export type { TerminalConfigImportPreview as GhosttyImportPreview } from './terminal/appearance/terminal-config-import-preview'
export type { HostSettingOverrides } from './execution-host/host-setting-overrides'
export type {
  ClaudeManagedAccount,
  ClaudeManagedAccountRuntimeSelection,
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState,
  CodexManagedAccount,
  CodexManagedAccountRuntimeSelection,
  CodexManagedAccountSummary,
  CodexRateLimitAccountsState,
  CodexSystemDefaultIdentity
} from './agent-accounts/managed-account-types'
export type {
  NotificationDeliveryProbeResult,
  NotificationDismissResult,
  NotificationDispatchRequest,
  NotificationDispatchResult,
  NotificationEventSource,
  NotificationPermissionStatusResult,
  NotificationSettings,
  NotificationSoundDataResult,
  NotificationSoundPathResult,
  NotificationSoundResult
} from './notifications/notification-settings-types'
export type {
  DiscoveryStatusEmitted,
  OnboardingChecklistState,
  OnboardingOutcome,
  OnboardingState
} from './onboarding/onboarding-state-types'
export type {
  HookCommandSourcePolicy,
  OrcaDefaultTabTemplate,
  OrcaHooks,
  OrcaVmRecipe,
  OrcaVmRecipeDiagnostic,
  OrcaWorktreeDefaults,
  PersistedTrustedOrcaHookEntry,
  PersistedTrustedOrcaHookRepo,
  PersistedTrustedOrcaHooks,
  RepoHookSettings,
  SetupAgentStartupPolicy,
  SetupRunPolicy
} from './workspace-setup/orca-yaml-hook-types'
export type {
  LegacyPaneKeyAliasEntry,
  PersistedMobileClientTabSelection,
  PersistedMobileClientTabSelections,
  PersistedState
} from './orca-profiles/persisted-state-types'
export type { PersistedUIState } from './orca-profiles/persisted-ui-state-types'
export type { CustomPet, SpriteAnimation } from './pets/pet-types'
export type {
  AppMemory,
  HostAvailableMemorySource,
  HostMemory,
  MemorySnapshot,
  ProcessMemoryMetric,
  SessionMemory,
  StatsSummary,
  UsageValues,
  WorktreeMemory
} from './diagnostics/process-stats-types'
export type {
  NestedRepoCandidate,
  NestedRepoScanOptions,
  NestedRepoScanResult,
  ProjectGroup,
  ProjectGroupCreatedFrom,
  ProjectGroupImportMode,
  ProjectGroupImportProjectResult,
  ProjectGroupImportResult
} from './project/groups/project-group-types'
export type {
  Project,
  ProjectHostSetup,
  ProjectHostSetupCloneArgs,
  ProjectHostSetupCreateArgs,
  ProjectHostSetupCreateResult,
  ProjectHostSetupDeleteArgs,
  ProjectHostSetupDeleteResult,
  ProjectHostSetupExistingFolderArgs,
  ProjectHostSetupMethod,
  ProjectHostSetupResult,
  ProjectHostSetupState,
  ProjectHostSetupUpdateArgs,
  ProjectHostSetupUpdateResult,
  ProjectProviderIdentity,
  ProjectUpdateArgs,
  RepoProjectHostSetupMethod
} from './project/project-types'
export type {
  BaseRefDefaultResult,
  BaseRefSearchResult,
  ExternalWorktreeVisibility,
  IssueSourcePreference,
  Repo,
  RepoKind
} from './repository/repo-types'
import type { z } from 'zod'
import type { FolderWorkspaceLinkedTask as FolderWorkspaceLinkedTaskSchema } from './rpc-contract/workspaces/folder-workspace-params'
export type FolderWorkspaceLinkedTask = z.infer<typeof FolderWorkspaceLinkedTaskSchema>
export type {
  PathSource,
  ShellHydrationFailureReason
} from './shell/launch/shell-path-hydration-types'
export type {
  CommitMessageAiModelCapability,
  CommitMessageAiSettings
} from './source-control/ai/generation/commit-message-ai-types'
export type {
  CtrlTabOrderMode,
  Tab,
  TabContentType,
  TabGroup,
  TabGroupLayoutNode,
  TabGroupSplitDirection,
  WorkspaceVisibleTabType
} from './workspace-layout/tab-groups/tab-types'
export type { TerminalColorOverrides } from './terminal-themes/terminal-color-overrides'
export type {
  TerminalAgentQuickCommand,
  TerminalCommandQuickCommand,
  TerminalQuickCommand,
  TerminalQuickCommandAction,
  TerminalQuickCommandBase,
  TerminalQuickCommandScope
} from './terminal/quick-commands/terminal-quick-command-types'
export type {
  ActiveRightSidebarTab,
  AgentActivityDisplayMode,
  AgentDashboardMode,
  BranchPrefixStrategy,
  FloatingTerminalCwdRequest,
  FloatingTerminalTriggerLocation,
  LeftSidebarAppearanceMode,
  ManualRepoOrderEntry,
  OpenInApplication,
  ProjectOrderBy,
  RightSidebarExplorerView,
  RightSidebarTab,
  SourceControlGroupOrder,
  SourceControlViewMode,
  StatusBarItem,
  TaskResumeState,
  TaskViewPresetId,
  TopLevelView,
  VisibleWorkspaceHostIds,
  WorkspaceHostOrder,
  WorkspaceHostScope,
  WorktreeCardMode,
  WorktreeCardProperty
} from './ui-chrome/ui-chrome-types'
export type {
  ChangelogData,
  ChangelogRelease,
  LinuxPackageCommandUnavailableReason,
  LinuxPackageInstallFailureReason,
  LinuxPackageInstallInstructions,
  LinuxPackageInstallRecovery,
  LinuxRootPackageType,
  ReleaseBuildListResult,
  UpdateCheckOptions,
  UpdateSource,
  UpdateStatus
} from './updater/update-status-types'
export type { TaskProvider } from './work-items/task-providers'
export type {
  TerminalLayoutSnapshot,
  TerminalPaneLayoutNode,
  TerminalPaneSplitDirection,
  TerminalTab
} from './workspace-layout/terminal-tab-types'
export type { WorkspaceKey, WorkspaceScope } from './workspace/identity/workspace-scope'
export type {
  PersistedOpenFile,
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from './workspace-session/workspace-session-state-types'
export type { WorkspaceSource as WorkspaceCreateTelemetrySource } from './workspace/creation/workspace-source'
