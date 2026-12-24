// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { TaskPageYunxiaoWorkItemList } from './task-page-yunxiao-work-item-list'
import { recordYunxiaoWorkItemListSession } from './task-page-yunxiao-work-item-model'

const listWorkItems = vi.fn()
const listTodoPool = vi.fn()

vi.mock('./task-page-yunxiao-work-item-table', () => ({
  TaskPageYunxiaoWorkItemTable: () => <div data-testid="yunxiao-table" />
}))

vi.mock('./task-page-yunxiao-requirement-decision-dialog', () => ({
  TaskPageYunxiaoRequirementDecisionDialog: () => null
}))

vi.mock('./use-yunxiao-requirement-decision-answer', () => ({
  useYunxiaoRequirementDecisionAnswer: () => vi.fn()
}))

vi.mock('./use-yunxiao-todo-pool-order', () => ({
  useYunxiaoTodoPoolOrder: () => vi.fn()
}))

vi.mock('./yunxiao-todo-pool-automation', () => ({
  useYunxiaoTodoPoolAutomation: () => ({
    configureTodoPoolAutomation: vi.fn(),
    configuringTodoPoolAutomation: false,
    reviewHandoff: { enabled: true, agentId: 'grok' },
    runNextTodoPoolAutomation: vi.fn(),
    runningTodoPoolAutomation: false,
    updateReviewHandoff: vi.fn()
  })
}))

beforeEach(() => {
  recordYunxiaoWorkItemListSession(null)
  listWorkItems.mockResolvedValue({
    ok: true,
    items: [],
    people: [],
    sprints: [],
    statuses: [
      { id: 'status-new', name: '新', count: 1 },
      { id: 'status-dev', name: '待开发', count: 5 },
      { id: 'status-fix', name: '待修复', count: 2 },
      { id: 'status-closed', name: '已关闭', count: 31 }
    ],
    page: 1,
    perPage: 100,
    hasMore: false
  })
  listTodoPool.mockResolvedValue([])
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      yunxiao: {
        addTodoPoolItems: vi.fn(),
        archiveRequirement: vi.fn(),
        listTodoPool,
        listWorkItems,
        removeTodoPoolItem: vi.fn(),
        updateTodoPoolItem: vi.fn()
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('TaskPageYunxiaoWorkItemList', () => {
  it('resolves default status names to facet ids before filtering work items', async () => {
    render(<TaskPageYunxiaoWorkItemList onStartWorkspace={vi.fn()} />)

    await waitFor(() => expect(listWorkItems).toHaveBeenCalledTimes(2))

    expect(listWorkItems.mock.calls[0][0].filters.statusIds).toBeUndefined()
    expect(listWorkItems.mock.calls[1][0].filters.statusIds).toEqual([
      'status-new',
      'status-dev',
      'status-fix'
    ])
  })

  it('preserves all known status options while selecting and switching statuses', async () => {
    listWorkItems.mockImplementation(async ({ filters }) => {
      const selected = filters?.statusIds as string[] | undefined
      if (!selected || selected.length === 0) {
        return {
          ok: true,
          items: [],
          people: [],
          sprints: [],
          statuses: [
            { id: 'status-done', name: '已完成', count: 56 },
            { id: 'status-dev', name: '待开发', count: 3 },
            { id: 'status-new', name: '新', count: 1 }
          ],
          page: 1,
          perPage: 100,
          hasMore: false
        }
      }
      return {
        ok: true,
        items: [],
        people: [],
        sprints: [],
        statuses: selected
          .filter((id) => id === 'status-dev' || id === 'status-done' || id === 'status-new')
          .map((id) => ({
            id,
            name: id === 'status-dev' ? '待开发' : id === 'status-done' ? '已完成' : '新',
            count: id === 'status-dev' ? 4 : 1
          })),
        page: 1,
        perPage: 100,
        hasMore: false
      }
    })

    render(<TaskPageYunxiaoWorkItemList onStartWorkspace={vi.fn()} />)
    await waitFor(() => expect(listWorkItems).toHaveBeenCalledTimes(2))

    // Open status dropdown after default statuses narrowed the response: unselected 已完成 must remain visible.
    fireEvent.pointerDown(screen.getByRole('button', { name: /2 statuses/i }))
    const doneOption = await screen.findByRole('menuitemcheckbox', { name: /已完成/ })
    expect(doneOption).toBeTruthy()

    // Select 已完成 without closing the menu or needing to switch to All statuses first.
    fireEvent.click(doneOption)
    await waitFor(() => expect(listWorkItems).toHaveBeenCalledTimes(3))
    expect(listWorkItems.mock.calls[2][0].filters.statusIds).toEqual([
      'status-new',
      'status-dev',
      'status-done'
    ])

    // Menu remains open and still shows all statuses for continued multi-selection.
    expect(screen.getByRole('menuitemcheckbox', { name: /待开发/ })).toBeTruthy()
    expect(screen.getByRole('menuitemcheckbox', { name: /新/ })).toBeTruthy()
  })
})
