import type React from 'react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import type { AiVaultScope } from '../../../../shared/ai-vault/contracts/ai-vault-types'

export function VaultScopeSwitch({
  scope,
  workspaceAvailable,
  projectAvailable,
  onScopeChange
}: {
  scope: AiVaultScope
  workspaceAvailable: boolean
  projectAvailable: boolean
  onScopeChange: (scope: AiVaultScope) => void
}): React.JSX.Element {
  const t = useTranslate()
  const workspaceLabel = t(
    'auto.components.right.sidebar.AiVaultPanelControls.workspaceScope',
    'Workspace'
  )
  const projectLabel = t(
    'auto.components.right.sidebar.AiVaultPanelControls.projectScope',
    'Project'
  )
  const allLabel = t('auto.components.right.sidebar.AiVaultPanelControls.allScope', 'All')
  const yunxiaoLabel = t(
    'auto.components.right.sidebar.AiVaultPanelControls.yunxiaoScope',
    'Yunxiao'
  )

  return (
    <ToggleGroup
      type="single"
      value={scope}
      onValueChange={(value) => {
        if (
          value === 'workspace' ||
          value === 'project' ||
          value === 'all' ||
          value === 'yunxiao'
        ) {
          onScopeChange(value)
        }
      }}
      variant="segmented-card"
      className="grid-cols-4"
      aria-label={t(
        'auto.components.right.sidebar.AiVaultPanelControls.scopeAriaLabel',
        'Session History scope: {{value0}}',
        {
          value0:
            scope === 'workspace'
              ? t(
                  'auto.components.right.sidebar.AiVaultPanelControls.currentWorkspaceLower',
                  'current workspace'
                )
              : scope === 'project'
                ? t(
                    'auto.components.right.sidebar.AiVaultPanelControls.currentProjectLower',
                    'current project'
                  )
                : scope === 'yunxiao'
                  ? t(
                      'auto.components.right.sidebar.AiVaultPanelControls.yunxiaoSessionsLower',
                      'yunxiao sessions'
                    )
                  : t(
                      'auto.components.right.sidebar.AiVaultPanelControls.allSessionsLower',
                      'all sessions'
                    )
        }
      )}
    >
      <ToggleGroupItem value="workspace" disabled={!workspaceAvailable}>
        {workspaceLabel}
      </ToggleGroupItem>
      <ToggleGroupItem value="project" disabled={!projectAvailable}>
        {projectLabel}
      </ToggleGroupItem>
      <ToggleGroupItem value="all">{allLabel}</ToggleGroupItem>
      <ToggleGroupItem value="yunxiao">{yunxiaoLabel}</ToggleGroupItem>
    </ToggleGroup>
  )
}
