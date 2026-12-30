import {
  buildYunxiaoFolderTerminalEnv,
  stripInheritedAgentHookRuntimeEnv
} from './yunxiao-folder-terminal-env'
import { firstSizeFor, type FirstSizePane, type FirstSize } from '../../../pty/pane/pty-first-size'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { AttachedWindowPublishers } from '../../session-graph/attached-window-publishers'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

export type TerminalSpawnInputsHost = {
  getWorkspaceSession(worktreeId: string): WorkspaceSessionState | null
  getAuthoritativeWindowId(): number | null
  getGroupGridSizes(): Parameters<typeof firstSizeFor>[2]['byGroupId']
  getSingleGroupGridSize(): Parameters<typeof firstSizeFor>[2]['singleGroup']
  readAgentHookEnv(): Record<string, string> | undefined
  readHostAccountEnv(): Record<string, string>
  getRepos(): readonly Repo[]
}

/** What a terminal main starts is given: its first grid and its workspace's environment. */
export class TerminalSpawnInputs {
  constructor(
    private readonly host: TerminalSpawnInputsHost,
    private readonly windowPublishers: AttachedWindowPublishers
  ) {}

  /** The first grid of a terminal this process starts in `pane`, from what its windows last measured. */
  firstPaneSize(pane: FirstSizePane): FirstSize {
    return firstSizeFor(this.host.getWorkspaceSession(pane.workspaceId), pane, {
      byGroupId: this.windowPublishers.grids.byGroupId ?? this.host.getGroupGridSizes(),
      singleGroup:
        this.windowPublishers.grids.singleGroupFor(
          this.windowPublishers.views.windowIdFor(pane.workspaceId),
          this.host.getAuthoritativeWindowId()
        ) ?? this.host.getSingleGroupGridSize()
    })
  }

  async workspaceEnv(
    scope: TerminalWorkspaceLaunchScope,
    baseEnv: Record<string, string>,
    agentTeamsEnv?: Record<string, string>
  ): Promise<Record<string, string>> {
    // Spawn stamps pane ids and jcode dir; match the window's ORCA_WORKSPACE_ID for every workspace kind.
    const env = {
      ...stripInheritedAgentHookRuntimeEnv(baseEnv),
      ...agentTeamsEnv,
      ...this.host.readAgentHookEnv(),
      ORCA_WORKSPACE_ID: scope.id
    }
    if (!scope.folderWorkspace) {
      return env
    }
    return buildYunxiaoFolderTerminalEnv({
      folderWorkspace: scope.folderWorkspace,
      scopeId: scope.id,
      scopePath: scope.path,
      env,
      repos: this.host.getRepos()
    })
  }

  /** A split is a plain shell: it takes the host's account pointer, as every create does. */
  splitEnv(
    workspace: TerminalWorkspaceLaunchScope,
    env: Record<string, string> | undefined
  ): Promise<Record<string, string>> {
    return this.workspaceEnv(workspace, {
      ...(workspace.connectionId ? {} : this.host.readHostAccountEnv()),
      ...env
    })
  }
}
