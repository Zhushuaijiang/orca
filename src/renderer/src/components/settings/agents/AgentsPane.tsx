import { translate } from '@/i18n/i18n'
import { SkillReviewSetting } from '../SkillReviewSetting'
import { useAppStore } from '@/store/index'
import {
  getClaudeSubagentNavigationTitle,
  getClaudeSubagentNavigationDescription
} from './behavior/claude-subagent-navigation-copy'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translateLocalExecutionHostLabel } from '../../../runtime/hosts/display/execution-host-label'
import { AgentAwakeSetting } from './behavior/AgentAwakeSetting'
import { AgentCacheTimerSection } from './behavior/AgentCacheTimerSection'
import { AgentRuntimeSetting } from './runtime/AgentRuntimeSetting'
import { CodexTerminalServerIsolationSetting } from './runtime/CodexTerminalServerIsolationSetting'
import { CodexHistorySharingSetting } from './behavior/CodexHistorySharingSetting'
import { DeleteAgentHistoryWithWorkspaceSetting } from './behavior/DeleteAgentHistoryWithWorkspaceSetting'
import {
  getAgentGeneratedTabTitlesDescription,
  getAgentGeneratedTabTitlesTitle
} from './behavior/agent-generated-tab-title-copy'
import {
  getAgentStatusHooksDescription,
  getAgentStatusHooksTitle
} from './behavior/agent-status-hooks-copy'
import {
  getAgentCliUpdateCheckDescription,
  getAgentCliUpdateCheckTitle
} from './behavior/agent-cli-update-check-copy'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { AgentLaunchSettingsSection } from './launch/AgentLaunchSettingsSection'
import {
  AgentPermissionsSetting,
  type AgentPermissionsSettingProps
} from './permissions/AgentPermissionsSetting'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useTranslate } from '@/i18n/use-translate'
import { AgentWorkspaceTrustSetting } from './behavior/AgentWorkspaceTrustSetting'

type AgentSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

type AgentsPaneProps = AgentSettingProps & {
  /** Host whose agent launch settings and detected agents the pane shows. */
  hostScope: SettingsHostScope
  /** Settings > Agents only; the New Workspace composer's Agents dialog leaves out this destructive switch. */
  showDeleteAgentHistory?: boolean
  wslSupportedPlatform?: boolean
  wslAvailable?: boolean
  wslDistros?: string[]
  wslCapabilitiesLoading?: boolean
}

export function AgentsPane({
  settings,
  updateSettings,
  hostScope,
  showDeleteAgentHistory = false,
  wslSupportedPlatform,
  wslAvailable,
  wslDistros,
  wslCapabilitiesLoading
}: AgentsPaneProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-8">
      <AgentLaunchSettingsSection
        settings={settings}
        updateSettings={updateSettings}
        hostScope={hostScope}
        renderPermissions={renderAgentPermissions}
      />
      <SettingsGroup>
        <CodexHistorySharingSetting
          settings={settings}
          updateSettings={updateSettings}
          hostScope={hostScope}
        />
        {showDeleteAgentHistory && !isPairedWebClientWindow() ? (
          <DeleteAgentHistoryWithWorkspaceSetting settings={settings} hostScope={hostScope} />
        ) : null}
      </SettingsGroup>
      <SettingsGroup title={translateLocalExecutionHostLabel()}>
        <AgentRuntimeSetting
          settings={settings}
          updateSettings={updateSettings}
          refresh={() =>
            useAppStore
              .getState()
              .refreshDetectedAgents(undefined, { wakeWslDistro: true, userInitiated: true })
          }
          wslSupportedPlatform={wslSupportedPlatform}
          wslAvailable={wslAvailable}
          wslDistros={wslDistros}
          wslCapabilitiesLoading={wslCapabilitiesLoading}
        />
        <AgentStatusHooksSetting settings={settings} updateSettings={updateSettings} />
        <YunxiaoRequirementPromptGateSetting settings={settings} updateSettings={updateSettings} />
        <SkillReviewSetting settings={settings} updateSettings={updateSettings} />
        <AgentCliUpdateCheckSetting settings={settings} updateSettings={updateSettings} />
        <SettingsSwitchRow
          label={getClaudeSubagentNavigationTitle(t)}
          description={getClaudeSubagentNavigationDescription(t)}
          checked={settings.claudeSubagentNavigationEnabled !== false}
          onChange={() =>
            updateSettings({
              claudeSubagentNavigationEnabled: settings.claudeSubagentNavigationEnabled === false
            })
          }
          ariaLabel={getClaudeSubagentNavigationTitle(t)}
        />
        {!isPairedWebClientWindow() ? (
          <>
            <AgentWorkspaceTrustSetting settings={settings} updateSettings={updateSettings} />
            <CodexTerminalServerIsolationSetting
              settings={settings}
              updateSettings={updateSettings}
            />
          </>
        ) : null}
        <AgentGeneratedTabTitlesSetting settings={settings} updateSettings={updateSettings} />
        {!isPairedWebClientWindow() ? (
          <AgentAwakeSetting settings={settings} updateSettings={updateSettings} />
        ) : null}
      </SettingsGroup>
      <AgentCacheTimerSection settings={settings} updateSettings={updateSettings} />
    </div>
  )
}

function renderAgentPermissions(props: AgentPermissionsSettingProps): React.ReactNode {
  return <AgentPermissionsSetting {...props} />
}

function AgentStatusHooksSetting({ settings, updateSettings }: AgentSettingProps) {
  const t = useTranslate()
  const enabled = settings.agentStatusHooksEnabled !== false
  return (
    <SettingsSwitchRow
      label={getAgentStatusHooksTitle(t)}
      description={getAgentStatusHooksDescription(t)}
      checked={enabled}
      onChange={() => updateSettings({ agentStatusHooksEnabled: !enabled })}
      ariaLabel={getAgentStatusHooksTitle(t)}
    />
  )
}

function YunxiaoRequirementPromptGateSetting({
  settings,
  updateSettings
}: AgentSettingProps): React.JSX.Element {
  const enabled = settings.yunxiaoRequirementPromptGateEnabled === true
  return (
    <SettingsSwitchRow
      label={translate(
        'auto.components.settings.AgentsPane.yunxiaoRequirementPromptGateTitle',
        '需求流程提示词注入'
      )}
      description={translate(
        'auto.components.settings.AgentsPane.yunxiaoRequirementPromptGateDescription',
        '粘贴/发送含 DFHIS 或云效需求链接的提示词时，自动追加受控需求流程指令。关闭则只发送原始内容。'
      )}
      checked={enabled}
      onChange={() =>
        updateSettings({
          yunxiaoRequirementPromptGateEnabled: !enabled
        })
      }
      ariaLabel={translate(
        'auto.components.settings.AgentsPane.yunxiaoRequirementPromptGateTitle',
        '需求流程提示词注入'
      )}
    />
  )
}

function AgentCliUpdateCheckSetting({ settings, updateSettings }: AgentSettingProps) {
  const t = useTranslate()
  const enabled = settings.checkAgentCliUpdates !== false
  return (
    <SettingsSwitchRow
      label={getAgentCliUpdateCheckTitle(t)}
      description={getAgentCliUpdateCheckDescription(t)}
      checked={enabled}
      onChange={() => {
        const next = !enabled
        if (!next) {
          useAppStore.getState().clearAgentCliUpdates()
        }
        void updateSettings({ checkAgentCliUpdates: next })
      }}
      ariaLabel={getAgentCliUpdateCheckTitle(t)}
    />
  )
}

function AgentGeneratedTabTitlesSetting({ settings, updateSettings }: AgentSettingProps) {
  const t = useTranslate()
  const enabled = settings.tabAutoGenerateTitle === true
  return (
    <SettingsSwitchRow
      label={getAgentGeneratedTabTitlesTitle(t)}
      description={getAgentGeneratedTabTitlesDescription(t)}
      checked={enabled}
      onChange={() => updateSettings({ tabAutoGenerateTitle: !enabled })}
      ariaLabel={getAgentGeneratedTabTitlesTitle(t)}
    />
  )
}
