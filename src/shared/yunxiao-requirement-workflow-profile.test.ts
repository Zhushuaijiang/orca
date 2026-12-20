import { describe, expect, it } from 'vitest'
import type { YunxiaoWorkItem } from './yunxiao-types'
import {
  buildYgtManualPromptInstruction,
  buildYgtWorkflowProfileInstruction,
  isYgtRequirementText,
  resolveYunxiaoRequirementWorkflowProfile
} from './yunxiao-requirement-workflow-profile'

function makeItem(
  overrides: Partial<YunxiaoWorkItem> & { notes?: string | null } = {}
): YunxiaoWorkItem & { notes?: string | null } {
  return {
    id: 'item-1',
    serialNumber: 'DFHIS-33598',
    title: '【新疆巩留医共体】村医无法开立草药处方',
    category: 'Req',
    typeName: '产品类需求',
    statusId: 'todo',
    statusName: '待开发',
    customer: '新疆巩留医共体',
    system: null,
    spaceName: '云HIS项目',
    priority: '中',
    assignee: { id: 'u1', name: '竺帅江' },
    participants: [],
    sprint: null,
    updatedAt: null,
    url: 'https://devops.aliyun.com/projex/req/DFHIS-33598',
    notes: null,
    ...overrides
  }
}

describe('Yunxiao requirement workflow profile routing', () => {
  it('protects YGT exclusive domain, repo anchor, and pure platform brackets in cold state (no system)', () => {
    const positiveTitles = [
      '【患者360】列表导出报错',
      '【双向转诊】审核弹窗卡顿',
      '【医共体数据质控】规则维护异常',
      '【医共体主索引】合并策略',
      '【EMPI】合并规则',
      '【YGT主索引】接口报错',
      '【医共体指标中心】大屏口径不对',
      '【医共体交互申请】审批流异常',
      '【医共体职工管理】列表筛选',
      '【数据元管理】字典编码异常',
      '【医共体】公告管理页面优化',
      '【医共体平台】门户登录优化',
      '【YGT】公共布局规范',
      '【YGT平台】任务同步报错',
      '[df-ygt-main] 构建脚本报错',
      '[df-web-base] 布局组件样式异常',
      '【新疆巩留医共体】【患者360】列表导出报错',
      '【云his】【医共体】基础配置体验优化'
    ]
    for (const title of positiveTitles) {
      expect(
        resolveYunxiaoRequirementWorkflowProfile(makeItem({ title, customer: null, system: null })),
        title
      ).toBe('ygt')
      expect(isYgtRequirementText(title), title).toBe(true)
    }
  })

  it('strips arbitrary county/hospital tenant prefix brackets without false YGT routing', () => {
    const negativeTitles = [
      '【XX县医共体】报表导出异常',
      '【塔城医共体】字典导出报错',
      '【新疆巩留医共体】报表导出异常',
      '【新疆霍城医共体】列表分页慢',
      '【新疆库尔勒市医共体】统计导出失败',
      '【新疆察县医共体】打印预览空白',
      '[岳西中医院] 收费异常',
      '【新疆巩留医共体】【云his】导出字段缺失'
    ]
    for (const title of negativeTitles) {
      expect(
        resolveYunxiaoRequirementWorkflowProfile(
          makeItem({ title, customer: '新疆巩留医共体', system: null })
        ),
        title
      ).toBe('dfhis')
      expect(isYgtRequirementText(title), title).toBe(false)
    }
  })

  it('routes historical Gongliu/Huocheng/Chaxian/Kuerle classic HIS work items to dfhis', () => {
    const cases: (Partial<YunxiaoWorkItem> & { notes?: string | null })[] = [
      {
        serialNumber: 'DFHIS-33598',
        title: '【新疆巩留医共体】村医无法开立草药处方',
        customer: '新疆巩留医共体',
        system: '村医系统'
      },
      {
        serialNumber: 'DFHIS-33670',
        title: '【新疆巩留医共体】传染病报卡新增AFP附卡',
        customer: '新疆巩留医共体',
        system: '疾病报卡'
      },
      {
        serialNumber: 'DFHIS-33444',
        title: '【巩留医共体】VTE评估——增加控制功能',
        customer: '新疆巩留医共体',
        system: '病区医生站'
      },
      {
        serialNumber: 'DFHIS-33464',
        title: '【新疆巩留医共体】医生站打开VTE加载慢',
        customer: '新疆巩留医共体',
        system: '其他',
        notes: 'Project=云HIS项目（非YGT）'
      },
      {
        serialNumber: 'DFHIS-33420',
        title: '【巩留医共体】医嘱开立——复制临时医嘱linshiksybz丢失',
        customer: '新疆巩留医共体',
        system: '病区医生站'
      },
      {
        serialNumber: 'DFHIS-33422',
        title: '【巩留医共体】药品请领——临时开长期频次未发药',
        customer: '新疆巩留医共体',
        system: '病区护士站'
      },
      {
        serialNumber: 'DFHIS-33443',
        title: '【新疆霍城医共体】住院医生站医嘱打印-草药医嘱无法续打',
        customer: '新疆霍城医共体',
        system: '病区医生站'
      },
      {
        serialNumber: 'DFHIS-33617',
        title: '【巩留人民医院】会诊完成——自动生成病历',
        customer: '新疆巩留医共体',
        system: null
      }
    ]
    for (const sample of cases) {
      const item = makeItem(sample)
      expect(resolveYunxiaoRequirementWorkflowProfile(item), item.serialNumber ?? item.title).toBe(
        'dfhis'
      )
      expect(buildYgtWorkflowProfileInstruction([item]), item.serialNumber ?? item.title).toBeNull()
    }
  })

  it('intercepts misfiled 系统=医共体 classic HIS clinical work items via Tier 5 guard', () => {
    const misfiledClassicHis = [
      {
        serialNumber: 'DFHIS-33587',
        title: '【巩留医共体】门诊医生站——dayinjl和yicijl出现不一致',
        system: '医共体'
      },
      {
        serialNumber: 'DFHIS-33324',
        title: '收费项目导入医嘱项目报错',
        system: '医共体'
      },
      {
        serialNumber: 'DFHIS-33250',
        title: '门诊医保部分退费异常',
        system: '医共体'
      },
      {
        serialNumber: 'DFHIS-33174',
        title: '条形码管理追溯码扫不出来',
        system: '医共体'
      },
      {
        serialNumber: 'DFHIS-32973',
        title: '处方签医师签名不显示',
        system: '医共体'
      },
      {
        serialNumber: 'DFHIS-33999',
        title: '【门诊医生站】打印按钮报错',
        system: '医共体'
      }
    ]
    for (const sample of misfiledClassicHis) {
      expect(resolveYunxiaoRequirementWorkflowProfile(makeItem(sample)), sample.serialNumber).toBe(
        'dfhis'
      )
    }
  })

  it('respects explicit YGT negation phrases even when YGT tokens appear', () => {
    expect(isYgtRequirementText('DFHIS-33464 Project=云HIS项目（非YGT）')).toBe(false)
    expect(isYgtRequirementText('这是经典HIS需求，不是医共体平台，不走YGT')).toBe(false)
    expect(
      resolveYunxiaoRequirementWorkflowProfile(
        makeItem({
          title: '【医共体】导出优化',
          system: '医共体',
          notes: '已核实非YGT，不要走YGT'
        })
      )
    ).toBe('dfhis')
  })

  it('does not misroute broad frontend governance terms without YGT system or anchor', () => {
    const genericUiTitles = [
      '主数据维护-职工管理',
      '公告管理页面体验优化',
      '查询栏与表格操作列弹窗体验优化',
      '菜单管理映射配置与合并规则统一验收',
      '公共布局规范基线调整'
    ]
    for (const title of genericUiTitles) {
      expect(
        resolveYunxiaoRequirementWorkflowProfile(
          makeItem({ title, customer: '东昉', system: null })
        ),
        title
      ).toBe('dfhis')
    }
  })

  it('routes real YGT platform items accurately across all positive signal tiers', () => {
    const realYgtItems: (Partial<YunxiaoWorkItem> & { notes?: string | null })[] = [
      {
        serialNumber: 'DFHIS-31864',
        title: '【巩留医共体】患者360视图展示优化',
        customer: '新疆巩留医共体',
        system: null
      },
      {
        serialNumber: 'DFHIS-31890',
        title: '[巩留医共体]主索引管理',
        customer: '新疆巩留医共体',
        system: null
      },
      {
        serialNumber: 'DFHIS-31991',
        title: '【医共体】EMPI主索引规则配置',
        customer: '新疆巩留医共体',
        system: '医共体'
      },
      {
        serialNumber: 'DFHIS-31993',
        title: '双向转诊审核列表优化',
        customer: '新疆巩留医共体',
        system: '医共体'
      },
      {
        serialNumber: 'DFHIS-33235',
        title: '医共体数据质控指标计算异常',
        customer: null,
        system: '医共体'
      },
      {
        serialNumber: 'DFHIS-32877',
        title: '预约挂号、预约住院功能',
        customer: '东昉',
        system: '医共体'
      },
      {
        serialNumber: 'DFHIS-31812',
        title: '公告管理页面体验优化',
        customer: '东昉',
        system: '医共体'
      },
      {
        serialNumber: 'DFHIS-31999',
        title: '基础能力改造',
        customer: '东昉',
        system: '其他',
        notes: '涉及仓库 df-ygt-biz-base'
      },
      {
        serialNumber: 'DFHIS-32000',
        title: '运行 /ygt 校验',
        customer: null,
        system: null
      }
    ]
    for (const sample of realYgtItems) {
      expect(
        resolveYunxiaoRequirementWorkflowProfile(makeItem(sample)),
        sample.serialNumber ?? sample.title
      ).toBe('ygt')
    }
  })

  it('extracts serialNumber, collapses multiline manual prompts to <=160 chars, and keeps archive-first fallback wording', () => {
    const longPrompt = [
      'https://devops.aliyun.com/projex/req/DFHIS-31812',
      '请先分析下面的详细背景说明：'.repeat(12),
      '最终目标仓库为 df-ygt-biz-base'
    ].join('\n')

    const instruction = buildYgtManualPromptInstruction(longPrompt)
    expect(instruction).not.toBeNull()
    expect(instruction).toContain('Orca YGT workflow harness gate')
    expect(instruction).toContain('- DFHIS-31812: node scripts/harness/ygt-workflow.mjs /ygt')
    expect(instruction).toContain('先归档并核实需求正文/附件对应的真实目标仓库')
    expect(instruction).toContain('立即切回 $yunxiao-requirement-archiver 经典 HIS 四步收尾流程')
    expect(instruction).not.toContain(
      '不允许绕过 df-ygt-main/scripts/harness/ygt-workflow.mjs 直接按普通 DFHIS/HIS 需求处理'
    )

    const commandLine = instruction?.split('\n').find((line) => line.startsWith('- DFHIS-31812:'))
    expect(commandLine).toBeDefined()
    expect(commandLine).not.toContain('\n')
    expect(commandLine!.length).toBeLessThan(320)
  })
})
