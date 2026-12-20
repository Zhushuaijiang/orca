import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callOfficialYunxiaoTool } from './client'
import { YUNXIAO_SYSTEM_FIELD_ID } from './requirement-defaults'
import { compactYunxiaoWorkItem, listYunxiaoWorkItems } from './work-item-list'

vi.mock('./client', () => ({
  callOfficialYunxiaoTool: vi.fn()
}))

describe('Yunxiao work item list parsing', () => {
  beforeEach(() => {
    vi.mocked(callOfficialYunxiaoTool).mockReset()
  })

  it('uses the work item detail URL instead of attachment download URLs', () => {
    const item = compactYunxiaoWorkItem({
      id: '4169017b3c9bfb61486b741a5e',
      serialNumber: 'DFHIS-31704',
      subject: '折扣套餐，医嘱名称变更后，同步变更',
      category: 'Req',
      space: { id: 'space-1', name: '云HIS项目' },
      customFieldValues: [
        { fieldName: '客户', values: [{ displayValue: '新疆巩留医共体' }] },
        { fieldName: '系统', values: [{ displayValue: '病区医生站' }] }
      ],
      attachments: [
        {
          url: 'https://devops.aliyun.com/projex/api/workitem/file/url?fileIdentifier=e4823ff57ba33b531f48951667'
        }
      ]
    })

    expect(item?.url).toBe('https://devops.aliyun.com/projex/req/DFHIS-31704')
    expect(item?.system).toBe('病区医生站')
    expect(item?.spaceName).toBe('云HIS项目')
    expect(item?.customer).toBe('新疆巩留医共体')
  })

  it('extracts system using YUNXIAO_SYSTEM_FIELD_ID fallback when fieldName is absent', () => {
    const item = compactYunxiaoWorkItem({
      id: 'id-fallback-system',
      serialNumber: 'DFHIS-31812',
      subject: '公告管理页面体验优化',
      category: 'Req',
      customFieldValues: [
        { fieldId: YUNXIAO_SYSTEM_FIELD_ID, values: [{ displayValue: '医共体' }] }
      ]
    })

    expect(item?.system).toBe('医共体')
  })

  it('queries all work item categories as requirements plus bugs', async () => {
    vi.mocked(callOfficialYunxiaoTool).mockImplementation(async (name) => {
      if (name === 'get_current_organization_info') {
        return { text: '{"organizationId":"org-1"}' }
      }
      return { text: '{"data":[]}' }
    })

    await listYunxiaoWorkItems({
      filters: { category: 'all', statusIds: ['新', '待开发', '待修复'] }
    })

    const searchCall = vi
      .mocked(callOfficialYunxiaoTool)
      .mock.calls.find(([name]) => name === 'search_workitems')
    expect(searchCall?.[1]).toMatchObject({
      category: 'Req,Bug',
      status: '新,待开发,待修复'
    })
  })

  it('resolves assigned-to-me filters to the current Yunxiao user id', async () => {
    vi.mocked(callOfficialYunxiaoTool).mockImplementation(async (name) => {
      if (name === 'get_current_organization_info') {
        return { text: '{"organizationId":"org-1","userId":"user-1"}' }
      }
      return { text: '{"data":[]}' }
    })

    await listYunxiaoWorkItems({
      filters: { assigneeId: 'self' }
    })

    const searchCall = vi
      .mocked(callOfficialYunxiaoTool)
      .mock.calls.find(([name]) => name === 'search_workitems')
    expect(searchCall?.[1]).toMatchObject({
      assignedTo: 'user-1'
    })
  })
})
