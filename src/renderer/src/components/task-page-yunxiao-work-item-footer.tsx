import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { JSX } from 'react'

import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

type TaskPageYunxiaoWorkItemFooterProps = {
  contextLabel: string
  page: number
  loadedCount: number
  hasMore: boolean
  loading: boolean
  onPreviousPage: () => void
  onNextPage: () => void
}

export function TaskPageYunxiaoWorkItemFooter({
  contextLabel,
  page,
  loadedCount,
  hasMore,
  loading,
  onPreviousPage,
  onNextPage
}: TaskPageYunxiaoWorkItemFooterProps): JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex h-9 flex-none items-center justify-between border-t border-border/50 bg-muted/35 px-3 text-[11px] text-muted-foreground">
      <span>{contextLabel}</span>
      <div className="flex items-center gap-2">
        <span>
          {t('auto.components.TaskPage.yunxiaoPageSummary', 'Page {{value0}}', {
            value0: page
          })}
          {' · '}
          {t('auto.components.TaskPage.yunxiaoLoadedCount', '{{value0}} loaded', {
            value0: loadedCount
          })}
        </span>
        <Button
          variant="outline"
          size="icon-xs"
          className="h-6 w-6"
          disabled={page <= 1 || loading}
          onClick={onPreviousPage}
          aria-label={t('auto.components.TaskPage.6cd6b3ae6a', 'Previous page')}
        >
          <ChevronLeft className="size-3" />
        </Button>
        <Button
          variant="outline"
          size="icon-xs"
          className="h-6 w-6"
          disabled={!hasMore || loading}
          onClick={onNextPage}
          aria-label={t('auto.components.TaskPage.0c8df28045', 'Next page')}
        >
          <ChevronRight className="size-3" />
        </Button>
      </div>
    </div>
  )
}
