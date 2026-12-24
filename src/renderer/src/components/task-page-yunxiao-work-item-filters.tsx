import { ChevronDown } from 'lucide-react'
import type { JSX } from 'react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type {
  YunxiaoTodoPoolStatus,
  YunxiaoWorkItemCategory,
  YunxiaoWorkItemFacet
} from '../../../shared/types'
import {
  getDefaultYunxiaoStatusNames,
  resolveDefaultYunxiaoStatusIds,
  statusSelectionLabel,
  todoPoolStatusSelectionLabel,
  todoPoolStatusLabel,
  YUNXIAO_TODO_POOL_STATUSES,
  type YunxiaoRelationFilter
} from './task-page-yunxiao-work-item-model'

type YunxiaoWorkItemToolbarFilterProps = {
  category: YunxiaoWorkItemCategory | 'all'
  relation: YunxiaoRelationFilter
  sprintId: string
  statusIds: string[]
  todoPoolStatus: YunxiaoTodoPoolStatus[]
  sprints: readonly YunxiaoWorkItemFacet[]
  statuses: readonly YunxiaoWorkItemFacet[]
  onCategoryChange: (category: YunxiaoWorkItemCategory | 'all') => void
  onRelationChange: (relation: YunxiaoRelationFilter) => void
  onSprintChange: (sprintId: string) => void
  onStatusIdsChange: (statusIds: string[]) => void
  onTodoPoolStatusChange: (statuses: YunxiaoTodoPoolStatus[]) => void
}

export function TodoPoolFilters({
  onTodoPoolStatusChange,
  todoPoolStatuses
}: Pick<YunxiaoWorkItemToolbarFilterProps, 'onTodoPoolStatusChange'> & {
  todoPoolStatuses: YunxiaoTodoPoolStatus[]
}): JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="h-8 w-[142px] justify-between">
          <span className="min-w-0 truncate">{todoPoolStatusSelectionLabel(todoPoolStatuses)}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52">
        <DropdownMenuCheckboxItem
          checked={todoPoolStatuses.length === 0}
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={() => onTodoPoolStatusChange([])}
        >
          {t('auto.components.TaskPage.yunxiaoOpenPoolStatuses', 'Open pool states')}
        </DropdownMenuCheckboxItem>
        {YUNXIAO_TODO_POOL_STATUSES.map((status) => (
          <DropdownMenuCheckboxItem
            key={status}
            checked={todoPoolStatuses.includes(status)}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) =>
              onTodoPoolStatusChange(
                checked
                  ? [...todoPoolStatuses, status]
                  : todoPoolStatuses.filter((entry) => entry !== status)
              )
            }
          >
            {todoPoolStatusLabel(status)}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function isStatusSelected(statusIds: readonly string[], status: YunxiaoWorkItemFacet): boolean {
  return statusIds.includes(status.id) || statusIds.includes(status.name)
}

function toggleStatusSelection(
  statusIds: readonly string[],
  status: YunxiaoWorkItemFacet,
  checked: boolean
): string[] {
  const withoutStatus = statusIds.filter((id) => id !== status.id && id !== status.name)
  return checked ? [...withoutStatus, status.id] : withoutStatus
}

export function WorkItemFilters({
  category,
  onCategoryChange,
  onRelationChange,
  onSprintChange,
  onStatusIdsChange,
  relation,
  sprintId,
  sprints,
  statusIds,
  statuses
}: Pick<
  YunxiaoWorkItemToolbarFilterProps,
  | 'category'
  | 'relation'
  | 'sprintId'
  | 'statusIds'
  | 'sprints'
  | 'statuses'
  | 'onCategoryChange'
  | 'onRelationChange'
  | 'onSprintChange'
  | 'onStatusIdsChange'
>): JSX.Element {
  const t = useTranslate()
  const defaultStatusNames = getDefaultYunxiaoStatusNames(category)
  const resolvedDefaultStatusIds = resolveDefaultYunxiaoStatusIds(statuses, category).filter((id) =>
    statuses.some((facet) => facet.id === id)
  )
  return (
    <>
      <Select
        value={category}
        onValueChange={(value) => {
          if (value === 'Req' || value === 'Task' || value === 'Bug' || value === 'all') {
            onCategoryChange(value)
          }
        }}
      >
        <SelectTrigger size="sm" className="w-[112px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="Req">
            {t('auto.components.TaskPage.yunxiaoRequirements', 'Requirements')}
          </SelectItem>
          <SelectItem value="Task">
            {t('auto.components.TaskPage.yunxiaoTasks', 'Tasks')}
          </SelectItem>
          <SelectItem value="Bug">{t('auto.components.TaskPage.yunxiaoBugs', 'Bugs')}</SelectItem>
          <SelectItem value="all">{t('auto.components.TaskPage.c2268a9982', 'All')}</SelectItem>
        </SelectContent>
      </Select>
      <Select
        value={relation}
        onValueChange={(value) => {
          if (value === 'assigned-self' || value === 'participant-self' || value === 'all') {
            onRelationChange(value)
          }
        }}
      >
        <SelectTrigger size="sm" className="w-[118px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="assigned-self">
            {t('auto.components.TaskPage.yunxiaoAssignedToMe', 'Assigned to me')}
          </SelectItem>
          <SelectItem value="participant-self">
            {t('auto.components.TaskPage.yunxiaoParticipating', 'Participating')}
          </SelectItem>
          <SelectItem value="all">{t('auto.components.TaskPage.c2268a9982', 'All')}</SelectItem>
        </SelectContent>
      </Select>
      <Select value={sprintId} onValueChange={onSprintChange}>
        <SelectTrigger size="sm" className="w-[154px]">
          <SelectValue placeholder={t('auto.components.TaskPage.yunxiaoSprint', 'Sprint')} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">
            {t('auto.components.TaskPage.yunxiaoAllSprints', 'All sprints')}
          </SelectItem>
          {sprints.map((sprint) => (
            <SelectItem key={sprint.id} value={sprint.id}>
              {sprint.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className="h-8 w-[142px] justify-between">
            <span className="min-w-0 truncate">{statusSelectionLabel(statuses, statusIds)}</span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52">
          {defaultStatusNames.length > 0 ? (
            resolvedDefaultStatusIds.length > 0 ? (
              <DropdownMenuItem
                inset
                onSelect={(event) => {
                  event.preventDefault()
                  onStatusIdsChange(resolvedDefaultStatusIds)
                }}
              >
                <span className="block truncate text-muted-foreground">
                  {t('auto.components.TaskPage.yunxiaoDefaultStatuses', 'Default: {{value0}}', {
                    value0: defaultStatusNames.join(', ')
                  })}
                </span>
              </DropdownMenuItem>
            ) : (
              <DropdownMenuLabel inset>
                <span className="block truncate">
                  {t('auto.components.TaskPage.yunxiaoDefaultStatuses', 'Default: {{value0}}', {
                    value0: defaultStatusNames.join(', ')
                  })}
                </span>
              </DropdownMenuLabel>
            )
          ) : null}
          <DropdownMenuCheckboxItem
            checked={statusIds.length === 0}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={() => onStatusIdsChange([])}
          >
            {t('auto.components.TaskPage.yunxiaoAllStatuses', 'All statuses')}
          </DropdownMenuCheckboxItem>
          {statuses.length > 0 ? <DropdownMenuSeparator /> : null}
          {statuses.map((status) => (
            <DropdownMenuCheckboxItem
              key={status.id}
              checked={isStatusSelected(statusIds, status)}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) =>
                onStatusIdsChange(toggleStatusSelection(statusIds, status, checked === true))
              }
            >
              <span className="min-w-0 flex-1 truncate">{status.name}</span>
              <span className="text-[11px] text-muted-foreground">{status.count}</span>
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
