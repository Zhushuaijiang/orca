import { describe, expect, it } from 'vitest'

import {
  facetLabel,
  getDefaultYunxiaoStatusNames,
  mergeYunxiaoFacetCatalog,
  resolveDefaultYunxiaoStatusIds,
  statusSelectionLabel
} from './task-page-yunxiao-work-item-model'

describe('task-page-yunxiao-work-item-model', () => {
  it('defaults requirements to new and waiting-for-development statuses', () => {
    expect(getDefaultYunxiaoStatusNames('Req')).toEqual(['新', '待开发'])
  })

  it('defaults bugs to waiting-for-fix status', () => {
    expect(getDefaultYunxiaoStatusNames('Bug')).toEqual(['待修复'])
  })

  it('defaults all work items to requirements plus bugs statuses', () => {
    expect(getDefaultYunxiaoStatusNames('all')).toEqual(['新', '待开发', '待修复'])
  })

  it('maps default status names to loaded facet ids when available', () => {
    expect(
      resolveDefaultYunxiaoStatusIds(
        [
          { id: 'status-new', name: '新', count: 2 },
          { id: 'status-dev', name: '待开发', count: 5 },
          { id: 'status-fix', name: '待修复', count: 1 }
        ],
        'all'
      )
    ).toEqual(['status-new', 'status-dev', 'status-fix'])
  })

  it('keeps default names before facets are loaded', () => {
    expect(resolveDefaultYunxiaoStatusIds([], 'all')).toEqual(['新', '待开发', '待修复'])
  })

  it('labels multiple selected statuses by count', () => {
    expect(statusSelectionLabel([], ['新', '待开发', '待修复'])).toBe('3 statuses')
  })

  it('labels facets by id or status name', () => {
    const statuses = [{ id: 'status-dev', name: '待开发', count: 5 }]
    expect(facetLabel(statuses, 'status-dev')).toBe('待开发')
    expect(facetLabel(statuses, '待开发')).toBe('待开发')
  })

  it('keeps previously known options and order when a filtered response narrows facets', () => {
    const previous = [
      { id: 'status-done', name: '已完成', count: 56 },
      { id: 'status-closed', name: '已关闭', count: 27 },
      { id: 'status-dev', name: '待开发', count: 3 },
      { id: 'status-new', name: '新', count: 1 }
    ]
    const merged = mergeYunxiaoFacetCatalog(
      previous,
      [
        { id: 'status-dev', name: '待开发', count: 4 },
        { id: 'status-extra', name: '待验收', count: 2 }
      ],
      { filtered: true, selectedIds: ['status-dev', 'status-new'] }
    )
    expect(merged).toEqual([
      { id: 'status-done', name: '已完成', count: 56 },
      { id: 'status-closed', name: '已关闭', count: 27 },
      { id: 'status-dev', name: '待开发', count: 4 },
      { id: 'status-new', name: '新', count: 0 },
      { id: 'status-extra', name: '待验收', count: 2 }
    ])
  })

  it('replaces the catalog cleanly on unfiltered responses', () => {
    const previous = [{ id: 'status-old', name: '旧状态', count: 9 }]
    const incoming = [{ id: 'status-dev', name: '待开发', count: 3 }]
    expect(mergeYunxiaoFacetCatalog(previous, incoming, { filtered: false })).toEqual(incoming)
  })
})
