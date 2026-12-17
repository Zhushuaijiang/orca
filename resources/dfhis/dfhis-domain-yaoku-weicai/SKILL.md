---
name: dfhis-domain-yaoku-weicai
description: 东昉 HIS 特殊药品发药、草药处方剂量一致性、请领草药独立分类、病区退药→请领链、药房已发药点击卡顿优化、卫材 0 价计费/发料自动执行/划价数量三源、UDI 规范化一致性及病区护士站耗材库存提示的业务口径与排障索引。涉及药房发药、草药、退药请领、卫材耗材或 UDI 需求/Bug 时触发，先查本索引再按需读取对应 references 文档。
---

# DFHIS 药房、药库与卫材耗材领域知识库

本技能为 P2 领域母技能，按渐进式披露原则收编了原 **10** 个 `yaoku-weicai` 相关专项技能（原全文与脚本均无损保留在 `references/` 下）。

## 使用方式

1. 先在下表按业务主题/症状定位具体专题文件，只读取命中的 1–2 个 `references/` 文档，避免把无关案例灌入上下文。
2. 涉及参数切换、数据库/Redis 缓存、单测、E2E 或发布门禁时，联动顶层底座技能 `dfhis-company-environment`、`his-workflow-harness`、`dfhis-data-change-sql`、`dfhis-reopen-lessons`。

## 收编专题索引

| 原技能名 / 专题 | 适用场景与触发口径 | 详细文档 |
| --- | --- | --- |
| `dfhis-herbal-prescription-dose-consistency` | 诊断、修改或评审 DFHIS 门诊草药处方贴数在费用主记录、费用明细、诊间结算、退费展示、退费/退药量纲和药房退药之间不一致时使用；覆盖 MZ_FEIYONG1/MZ_FEIYONG2.CHUFANGTS、先 1 贴后改 7 贴、申请退费显示旧贴数、药房“当前... | [dfhis-herbal-prescription-dose-consistency](references/dfhis-herbal-prescription-dose-consistency.md) |
| `dfhis-qingling-caoyao-dulifl` | 诊断或修改 DFHIS 病区护士站药品请领勾选草药时同组毒性中药被拆开请领。覆盖 yaoPinQingLingConditions typeList=13、simple() 的 duLiFl 普通限制、caoYao() 不过滤独立分类。触发词：请领草药、同组药... | [dfhis-qingling-caoyao-dulifl](references/dfhis-qingling-caoyao-dulifl.md) |
| `dfhis-special-medication-dispensing` | 诊断、修改或评审 DFHIS 药房医嘱发药中嘱托、自备、基数、外配药的自动发药、待发列表过滤、动态发药配置、科室病区统计及 RDS_Z01 消息链路时使用。 | [dfhis-special-medication-dispensing](references/dfhis-special-medication-dispensing/SKILL.md) |
| `dfhis-tuiyao-qingling-chain` | DFHIS 病区护士站退药单（逐日累计退药）保存链路口径与"病区医嘱请领单列表不能为空"缺陷模式。用于病区退药保存报错、退药单/请领单生成、saveZhuRiLjTy、shengChengQingLingByLinYaoDh、bingQuYiZhuQl、领药单号、zy 退药分摊、待请领列表卡顿、请领弹窗竞态、打开不自动查询、可退数量不足/为0 误报、停嘱自动退药上游（shouldAutoReturnDrug）及取消退药可退数量翻倍（ketuisl 幂等回补）类需求或排障；也用于药品请领截止时间构成（1017714 病区默认请领时间点）与「只允许改日期、时间锁定」（DFHIS-33486，方案阶段）。 | [dfhis-tuiyao-qingling-chain](references/dfhis-tuiyao-qingling-chain.md) |
| `dfhis-udi-normalization-consistency` | 诊断、修改或评审 DFHIS 一物一码、UDI 扫码绑定、材料库入库/审核/第三方新增/库存修改中，全角半角圆括号或混合括号导致“未找到 UDI”、历史码无法查询、新数据格式继续分叉的问题时使用。 | [dfhis-udi-normalization-consistency](references/dfhis-udi-normalization-consistency/SKILL.md) |
| `dfhis-weicai-faliao-auto-execute` | 设计、修改或排查 DFHIS 卫材（卫生材料）自动发料/二级库核销联动时使用。覆盖参数【卫材_发料自动执行】两位语义、门诊 RDS_Z13 链路（MzChuFangSupport → LcMenZhenMessagePublisher → MenZhenCai... | [dfhis-weicai-faliao-auto-execute](references/dfhis-weicai-faliao-auto-execute.md) |
| `dfhis-weicai-zero-billing` | DFHIS 门诊卫材"不计费/0价计费"（计费模式 正常收费/不计费）链路口径。用于卫材按0元开立、输液器等耗材不计费但照常扣库存核销、zeroMs 零收费模式字段、医技携带材料零费用、收费划价0价保护、门诊医生站/村医工作站卫材开立 cmpJianChaCz... | [dfhis-weicai-zero-billing](references/dfhis-weicai-zero-billing.md) |
| `dfhis-yaofang-yifayao-click-perf` | DFHIS 住院草药发药"已发药"列表点击右侧卡顿（df-web-yaofang ZhuYuanFaYao/children/yiFaYao.vue）的根因口径与性能验证配方。 用于药房工作站（/apps/05，中草药房/住院发药-已发药）行点击卡顿、大数据量... | [dfhis-yaofang-yifayao-click-perf](references/dfhis-yaofang-yifayao-click-perf.md) |
| `dfhis-yiji-huajia-weicai-shuliang-sanyuan` | 诊断 DFHIS 医技管理住院划价"医嘱执行数量与收费项目列表卫材数量不一致"类缺陷时使用。覆盖三源数量口径（yiciyl/fy.shuLiang/收费库净额）、saveYiZhuFy 费用行并发守卫、医嘱复核链路绕过 31315 守卫、秒级 xiuGaiSj... | [dfhis-yiji-huajia-weicai-shuliang-sanyuan](references/dfhis-yiji-huajia-weicai-shuliang-sanyuan.md) |
| `dfhis-zhuyuanhsz-haocai-kucun-tishi` | DFHIS 住院护士站「医嘱处理」开立耗材保存时误弹「库存不足」或提示库房名不对的链路口径。用于 df-web-zhuyuanhsz 的 YiZhuChuLi/YiZhuGuanLiVxe、GuanLiTable buildYiZhu 解析 kuCunYyId... | [dfhis-zhuyuanhsz-haocai-kucun-tishi](references/dfhis-zhuyuanhsz-haocai-kucun-tishi.md) |

## 关联指针

- 药库房新增免校验药品属性查询接口 `POST /ykf-jichuyw/yaoKuFangYwCx/getYaoPinSxXxNoCheckByJiaGeId`（供病区医生站编辑已开立在用医嘱 `yiZhuZt != 1` 豁免住院权限/黑白名单/停用/作废/库存异常，含 `YaoPinZdServiceImpl#getYaoPinMcGgListByGuiGeIdList` 作废规格 `ignoreZuoFei` 重载与空库房/产地/`daGuiGeBzl` 降级，DFHIS-33557）：正文见 `dfhis-domain-zhuyuan-yizhu/references/dfhis-yizhu-kaili/SKILL.md`。
