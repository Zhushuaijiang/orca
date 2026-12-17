import type { JSX } from 'react'

import { useTranslate } from '@/i18n/use-translate'

export function WorkItemsEmptyState(): JSX.Element {
  const t = useTranslate()
  return (
    <div className="px-4 py-12 text-center">
      <p className="text-sm font-medium text-foreground">
        {t('auto.components.TaskPage.yunxiaoEmptyTitle', 'No Yunxiao work items')}
      </p>
      <p className="mt-2 text-sm text-muted-foreground">
        {t(
          'auto.components.TaskPage.yunxiaoEmptyDescription',
          'Adjust filters or refresh the Yunxiao source.'
        )}
      </p>
    </div>
  )
}

export function TodoPoolEmptyState(): JSX.Element {
  const t = useTranslate()
  return (
    <div className="px-4 py-12 text-center">
      <p className="text-sm font-medium text-foreground">
        {t('auto.components.TaskPage.yunxiaoTodoPoolEmptyTitle', 'No todo pool items')}
      </p>
      <p className="mt-2 text-sm text-muted-foreground">
        {t(
          'auto.components.TaskPage.yunxiaoTodoPoolEmptyDescription',
          'Add Yunxiao work items from the list.'
        )}
      </p>
    </div>
  )
}
