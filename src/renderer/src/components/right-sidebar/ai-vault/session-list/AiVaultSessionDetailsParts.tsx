import React from 'react'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { translate } from '@/i18n/i18n'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function WorktreePathHint({
  compactPath,
  fullPath
}: {
  compactPath: string
  fullPath: string
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="min-w-0 truncate font-mono text-[11px] leading-4 text-muted-foreground">
          {compactPath}
        </div>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="max-w-sm break-all font-mono text-xs">
        {fullPath}
      </TooltipContent>
    </Tooltip>
  )
}

export function SessionDetailEmptyState({ message }: { message: string }): React.JSX.Element {
  return (
    <div className="rounded-md border border-dashed border-sidebar-border/80 px-2.5 py-2 text-[11px] leading-4 text-muted-foreground">
      {message}
    </div>
  )
}

export function conversationRoleLabel(
  role: AiVaultSession['previewMessages'][number]['role'],
  t: typeof translate = translate
): string {
  switch (role) {
    case 'user':
      return t('auto.components.right.sidebar.AiVaultSessionDetails.userRole', 'You')
    case 'assistant':
      return t('auto.components.right.sidebar.AiVaultSessionDetails.agentRole', 'Agent')
    case 'tool':
      return t('auto.components.right.sidebar.AiVaultSessionDetails.toolRole', 'Tool')
    case 'system':
      return t('auto.components.right.sidebar.AiVaultSessionDetails.systemRole', 'System')
    case 'unknown':
      return t('auto.components.right.sidebar.AiVaultSessionDetails.sessionRole', 'Session')
  }
}
