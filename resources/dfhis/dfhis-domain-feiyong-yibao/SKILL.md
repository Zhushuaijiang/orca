---
name: dfhis-domain-feiyong-yibao
description: 东昉 HIS 住院日费用清单（日期/打印/汇总）、费用控制（非药品重取价/适用项目匹配显式选择）、担保退药结算、退费申请单计费标志、住院退费诊疗医嘱未执行数量限制（提示与禁止模式）、出院结算范围、生育门诊医嘱目录及收费项目除外内容/导入医嘱项目的业务口径与排障索引（医保目录对照见顶层技能 dfhis-yibao-dmdz）。涉及计费、退费、日清单、担保或生育门诊需求/Bug 时触发，先查本索引再按需读取对应 references 文档。
---

# DFHIS 收费、计费控制与医保结算领域知识库

本技能为 P2 领域母技能，按渐进式披露原则收编了原 **9** 个 `feiyong-yibao` 相关专项技能（原全文与脚本均无损保留在 `references/` 下）。

## 使用方式

1. 先在下表按业务主题/症状定位具体专题文件，只读取命中的 1–2 个 `references/` 文档，避免把无关案例灌入上下文。
2. 涉及参数切换、数据库/Redis 缓存、单测、E2E 或发布门禁时，联动顶层底座技能 `dfhis-company-environment`、`his-workflow-harness`、`dfhis-data-change-sql`、`dfhis-reopen-lessons`。

## 收编专题索引

| 原技能名 / 专题 | 适用场景与触发口径 | 详细文档 |
| --- | --- | --- |
| `dfhis-daily-fee-statement` | 设计、修改或评审 DFHIS 病区护士站/住院日费用清单（feiYongQd/feiYongQdOpt）的费用日期、记账日期、打印明细、合计金额、累计金额、打印预览，以及汇总口径、分组键、小计与合计一致性时使用；覆盖 jiFeiRqBz、faShengRq/j... | [dfhis-daily-fee-statement](references/dfhis-daily-fee-statement.md) |
| `dfhis-danbao-tuiyao-jiesuan` | DFHIS 门诊收费结算前医嘱校验与担保退药±行账本模型。用于"待结算列表存在数量已变更的医嘱"误拦/漏拦、checkMenZhenYiZhuBeforeJieSuan 数量校验、担保病人退药负行净额等价、yizhufybh 同号负兄弟冲减、shouFeiBz... | [dfhis-danbao-tuiyao-jiesuan](references/dfhis-danbao-tuiyao-jiesuan.md) |
| `dfhis-discharge-settlement-scope` | 设计、修改或评审 DFHIS 病区护士站“出院病人管理”的结算方式查询范围、菜单路由参数 chaXunJieSuanFs、取消结算与重制收据操作边界及其 PostgreSQL 菜单配置脚本时使用。 | [dfhis-discharge-settlement-scope](references/dfhis-discharge-settlement-scope/SKILL.md) |
| `dfhis-feiyongkz-non-drug-reprice` | DFHIS 门诊/住院医生站"开单价格与保存后、收费处价格不一致"（检查、诊疗等非药品项目结算价被改写，如 CT 平扫 163 变 168）的口径与排障路径。用于费用控制对非药品项目按发生日期重取价并覆盖结算价/单价、生成侧只读价格表不查调价记录、批量取价接口... | [dfhis-feiyongkz-non-drug-reprice](references/dfhis-feiyongkz-non-drug-reprice.md) |
| `dfhis-feiyongkz-shiyongxmpp-explicit-select` | DFHIS 病区医生站费用控制"适用医疗项目匹配"弹窗（df-web-bui feiYongKz/WGYShiYongXmPp）显式选择口径与自动预选缺陷模式。用于匹配弹窗自动选中首行、未选记录也能确定、确定/自费使用语义混淆、切页签残留旧匹配、current... | [dfhis-feiyongkz-shiyongxmpp-explicit-select](references/dfhis-feiyongkz-shiyongxmpp-explicit-select.md) |
| `dfhis-shengyu-menzhen-yizhu-mulu` | DFHIS 门诊“生育保险支付：医疗类别+病种+年龄对应项目目录”链路口径。用于修改/评审/复验医疗类别对应医嘱配置主数据、门诊开单目录判定（guidingbzbz 置普通）、组套与历史处方批量判定、BFF 附加费目录判定、生育医保信息（孕周数+天/胎次/胎儿... | [dfhis-shengyu-menzhen-yizhu-mulu](references/dfhis-shengyu-menzhen-yizhu-mulu.md) |
| `dfhis-shoufeixm-chuwainr` | DFHIS 收费项目维护（主数据 df-web-zhushujugl + df-mic-jichufw/mic-gy-jichufw）"除外内容"字段链路口径与通用部分更新陷阱。用于收费项目增加/修改字段、除外内容、ziFu18/zifu18、shouFeiX... | [dfhis-shoufeixm-chuwainr](references/dfhis-shoufeixm-chuwainr.md) |
| `dfhis-shoufeixm-import-yizhuxm` | DFHIS 主数据「收费项目导入成医嘱项目」（df-web-zhushujugl 医嘱项目管理里的 shouFeiXm 导入，df-mic-jichufw POST /yiZhuXm/importBySfXm）的医嘱分类匹配口径。用于导入成功后 yz_yizh... | [dfhis-shoufeixm-import-yizhuxm](references/dfhis-shoufeixm-import-yizhuxm.md) |
| `dfhis-tuifei-shenqingdan-jifeibz` | 诊断、修改或评审 DFHIS 门诊退费消息投影与申请单中心回清链路。覆盖 OMP_Z03 全量投影 vs 负明细过滤、checkTuiFei 按医嘱正负配平、yj_jianyansqd jifeibz/kezhixbz 滞留导致退诊被阻、16.1 revert... | [dfhis-tuifei-shenqingdan-jifeibz](references/dfhis-tuifei-shenqingdan-jifeibz.md) |
| `dfhis-zhuyuan-tuifei-zhenliao-yzx` | 诊断或修改 DFHIS 住院退费时「诊疗医嘱在医技工作站执行后，护士站日费用清单仍可退费」类问题。覆盖退费弹窗唯一归属 `df-web-yewugymk` 的 `zhuYuanTuiFeiWithTypes`（5 个前端仓共用）、后端 `JiFeiDanServiceImpl#zhuYuanTuiFei` 只校验检查与检验不校验诊疗、`yz_bingrenyz` 无 `shuliang` 列、费用与执行记录按 `yizhuid + jifeiid` 关联、按天计费的未执行数量、部分退费扣减顺序漏洞、参数【住院退费_限制已执行不能退费的收费方式】（JSON 数组、提示与禁止两种模式、改后须清 Redis 与 IndexedDB 两层缓存）、未执行数量四类规则、新接口 `getWeiZhiXingSlByFeiYongIdList`、独立评审 6 项 Major 返工点。触发词：住院退费、已执行退费、未执行数量、诊疗医嘱退费、退费限额弹窗。DFHIS-33460 2026-12-09 三仓已合入 16.1 线 `RC_2.16.1_250514`（`ac81eb1a`／`58b55d24`／`8f29eacb`；feature 分支终版 `913fc1d1`／`d41f5a52`／`b19c10cb`）并转开发测试，已合未部署、实机未验 | [dfhis-zhuyuan-tuifei-zhenliao-yzx](references/dfhis-zhuyuan-tuifei-zhenliao-yzx.md) |
