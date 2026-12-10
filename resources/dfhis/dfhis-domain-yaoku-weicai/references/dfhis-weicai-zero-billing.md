---
name: dfhis-weicai-zero-billing
description: DFHIS 门诊卫材"不计费/0价计费"（计费模式 正常收费/不计费）链路口径。用于卫材按0元开立、输液器等耗材不计费但照常扣库存核销、zeroMs 零收费模式字段、医技携带材料零费用、收费划价0价保护、门诊医生站/村医工作站卫材开立 cmpJianChaCz、卫材计费模式下拉、批次价格置0、DFHIS-25766 零耗费用登记相关需求或排障。来源 DFHIS-32288（2026-09-03）。
---

# DFHIS 卫材不计费（0价计费）口径

## 业务规则（DFHIS-32288，新疆巩留医共体）

- 医生开立卫材（yiZhuLx=14）时可人工选择计费模式：正常收费 / 不计费。系统不做"是否静脉输液"自动判断。
- 不计费 = 患者费用按单价0处理：行金额、费用明细、单据打印（收费导引单 cmpDySfdUc、治疗申请单 cmpDyZlxqd 按 jieSuanJe 显示0）、收费结算全部0元。
- 库存流转不变：单据照常推中心药房、药房照常发料、扣库存、二级库核销。发料/核销按医嘱+物品维度，与金额无关；按0价口径批次价也置0（对齐既有"零费用模式"）。
- 回显推导：卫材行且费用明细结算价全为0 → 显示"不计费"；改回"正常收费"需清 zeroMs 后重新取价。**行级显式 zeroMs='0'（会话内刚改回正常收费）必须短路优先于"全0兜底"**，否则费用控制失败放行（医保未对照等）时 fy.jieSuanJia 残留0会被兜底反转回"不计费"（DFHIS-32288 四轮自查修复，weiCaiJiFeiMs.isWeiCaiBuJiFei）。

## 关键实现锚点（RC_2.16.1 基线）

| 环节 | 位置 | 口径 |
| --- | --- | --- |
| 传输字段→已落库 | `df-his-api/mic-lc-menzhenjz-api DTO_MZ_YiZhuFy.zeroMs`（"判断零收费模式"，String，'1'=零费用）+ `df_lc_menzhen.mz_yizhufy.zeroms` 列（DFHIS-32288 三次重开后补列落库：实体 MZ_YiZhuFy.zeroMs，saveAll/batchUpdate 反射持久化） | DTO_MZ_YiZhu 无此字段，归一逻辑挂在费用行 zeroMs 上；回显推导：行 zeroMs → 费用行落库 zeroms → 金额全0兜底（历史行） |
| 后端先例 | df-bff-lingchuangmz `YiJiFeiYongServiceImpl`（医技携带材料） | zeroMs=1 → piCiKcXx 批次进价/零售价改 0,0（段尾保留^）+ jieSuanJia/biaoZhunJia/jieSuanJe=0 |
| 前端先例 | df-web-yijigl `assets/mixins/mengZhenCommonHelper.js`（费用录入） | 费用控制返回后强制 jieSuanJia/jieSuanJe=0 并透传 zeroMs |
| 收费保护 | df-bff-guahaosf `MenZhenSfServiceImpl.piCiJiaGeChongZhi` | jieSuanJia=0 提前 return，0价不被批次价重置覆盖（"零耗材的批次被改成了0,0,不能取老的"） |
| 保存链路 | mic-lc-menzhenjz `ApplicationServiceImpl.saveMenZhenBl → saveYiZhuTest` | 透传前端费用金额，无服务端重算；医保一致性校验兼容0金额 |
| 卫材开立 | df-web-menzhenysz / df-web-cunyigzz `pages/menZhenBl/components/cmpJianChaCz/`（两站组件已分叉，需分别适配） | 卫材取价/执行科室/二级库/UDI 全在 minxYaoPinMcChange WEICAI 分支与 mengZhenCommonHelper |
| 卫材库房口径 | 行 `kuFangYyId` 必须跟随最终 `zhiXingKs`（有 EJK_KeShiDz 对照取 ejkId，无对照取科室ID）；完成时库存校验（`panDuanYaoPinKc`）、BFF 预占、发料扣库存全消费同一 kuFangYyId，后端材料只查二级库表（df-mic-yaokufang `ChuRuKuGyServiceImpl.panDuanYaoPinKc`） | DFHIS-32712（2026-10-13 康乐）根因：StepOfSetWeiCaiXm 先用开单科室反查二级库再被对照/默认/组套覆盖执行科室，库房停留本科室；修复为覆盖后重查+写回前兜底校正（`pages/menZhenBl/utils/weiCaiKuFang.js`），手动改执行科室（minxHandleWeiCaiKsChange）优先用下拉选项自带 kuFangYyId（getZhiXingKsForKuCun 权威值），caiLiaoMrYy 显式默认材料二级库不校正 |
| 置0收口 | mengZhenCommonHelper `StepYzKlOfFeiYongKz` / `StepOfFeiYongKzBatch` 尾部 | 费用控制会用返回值 KzJg.jieSuanJia 回写价格，置0必须收口在费用控制之后 |
| 参数门控 | 参数【门诊_卫材计费模式】（gy_canshu，默认0） | df-dx-table 列显隐需仿"总量"列 columnConfigDisabledList + 参数 watcher 重建列配置；**参数必须加入两站 menZhenBl/index.vue 初始化 `getCanShuList([...])` 查询清单**，否则 Vuex canShuList 按需缓存永远取不到（DFHIS-32288 重打开根因）；**列必须显式 `allowEditing: true`** 否则单元格不可编辑（DFHIS-32288 二次重开根因；详见 dfhis-reopen-lessons business-lessons） |

## 交付自查清单

- 切回"正常收费"必须同时清除费用行 zeroMs，否则 BFF 保存归一会把重取的价格再归0。
- **切回"正常收费"分支必须调 changeRowDtoState + onUpdate**：changeWeiCaiXmShuLiang 内部不置 dtoState，已保存行不置 Update 时 mic YiZhuFyOpriation 按 GetUpdates 闸口整行跳过，改回不落库、回显仍"不计费"、页面合计不刷新（DFHIS-32288 四轮自查根因；mixinsEditTable 所有同类 change 处理器都是这个固定收尾模式）。
- **改回正常收费后 fy.jieSuanJia 需兜底恢复**：changeWeiCaiXmShuLiang 只重算 jieSuanJe/biaoZhunJe/biaoZhunJia，jieSuanJia 仅由费用控制成功分支回写；失败放行时用 curYaoPinSx.danJia 兜底，否则收费按 jieSuanJia=0 计 0 元漏费。
- 单元格只读文本与编辑态下拉必须用同一判定函数（resolveJiFeiMsValue），否则 zeroMs='0' 显式正常收费行两种显示矛盾。
- 已收费/已发料行（shouFeiBz1≠0）、查看模式禁改计费模式（对齐自费状态列口径）。
- 参数关闭时无列、无行为变化；打印读已存金额，0元自动正确显示。
- **0,0 批次串必须过药房调价补登守卫**：BFF 归一把批次串进价/零售价置 0,0 后，df-mic-yaokufang 发药/退药末尾无条件 `tiaoJiaBd` 会判定"批次串价≠库存批次价"生成伪调价单（chuRuKuFs=21）+差价明细账（每条不计费卫材每次发/退药一张）；`tiaoJiaBd`/`tiaoJiaBdV2` 已对显式 0,0 价格段跳过比对（DFHIS-32288 五轮审计修复，df-mic-yaokufang @bf91d75cf）。注意：DTO_MZ_YiZhu_FaTuiYao 无 zeroMs 字段，该链路只能靠批次串价格段识别，不能靠 zeroMs 透传。
- 全链路 0 元兼容性已审计（DFHIS-32288 五轮）：待收费/结算回写/OMP_Z02/药房待发发料/二级库核销/退费/打印均无金额过滤；唯二现场依赖：非边诊疗边付费模式下 0 元行需随整单结算才进待核销列表；医保上传滤 0 元行（整单全 0 的接口表现现场实测）。
- **保存置0后必须防预占回写恢复（重打开根因）**：`MenZhenBIngLiServiceImpl.saveMenZhenBl` 内 normalize 置0（:722）之后还有耗材预占回写 `updateYuZhanKuCunHaoCaiYiZhuXxNew`（:730→:2393），它会用预占返回的真实价批次串覆盖置0串并按零售价×数量把金额算回；必须对 zeroMs='1' 行保持 0,0 价格段+0 金额（DFHIS-32288 六轮修复，df-bff-lingchuangmz @26ba18f3，先例是 YiJiFeiYongServiceImpl 同名方法的 zeroMs 分支）。凡"保存时置0"类需求，都要排查 normalize 之后同请求内的所有回写点。
- **收费结算域（df-bff-guahaosf）对 zeroMs 必须显式适配**：清单组装 `ShouFeiServiceImpl.createDaiShouFeiFeiyong1` 按落库价出清单、预结算 `MenZhenSfServiceImpl.getKuCunJeByFeiyongLx` 对未发药卫材按批次串零售价整体重算且 `piCiJiaGeChongZhi` 按批次库存实时价重置批次串——落库金额/批次串置0都会被算回，仅靠 BFF 置0不够；已修为 zeroMs='1' 行清单按0出、预结算强制0并跳过重算/重置（DFHIS-32288 六轮，df-bff-guahaosf @22e5dd81，基 origin/RC_2.16.1_250514；七轮前旧提交 ee72251f 基于僵尸 dev 已废弃）。前置依赖：mic 侧待收费投影要带出 fy.zeroMs（MzYiZhuFYDslRepositoryImpl.yiZhuBean）。
- **分支基线差（DFHIS-32642，2026-09-29）**：32288 全链路只进了 SP18 线（release_2.15.3_SP18_tag_260727）；RC_2.16.1_250514 长期"BFF 有修复、mic 无字段"——mic 侧 6 文件（实体 zeroms/投影 fy.zeroMs/DO/本地 api DTO/DDL）曾整体缺失导致 RC 部署下 BFF `getZeroMs()` 恒 null、清单与预结算置0全部失活（现场表现=读卡清单显示实际单价、预结算才变0）。DFHIS-32642 已把 SP18 mic 提交 7e0998d24 移植为 RC 线 feature-DFHIS-32642 @6556c4318（含 DO→DTO、DTO→实体传输链单测 WeiCaiBuJiFeiZeroMsTransportTest）。RC 线保存侧前端置0与 bff-lingchuangmz normalize 仍属 32288 范畴未移植；mic 仓 settings.gradle 注释掉 api 模块、主模块消费已发布 SNAPSHOT jar（jar 先于源码含 zeroMs，源码对齐即"补齐源码"动作）。排查此类"修复存在但不生效"先对 SP18/RC 两线分别 `git grep zeroMs` 数 marker。
- **api jar 与源码可能分叉**：已发布 mic-lc-menzhenjz-api 3.0.0-SNAPSHOT jar 早已含 DTO zeroMs 字段（医技零费用先例），但 df-mic-lc-menzhen api 模块源码（含 origin/dev）长期没有；BFF 编译通过≠mic 序列化会输出该字段，跨服务字段透传必须以"提供方源码+jar"双侧都确认（DFHIS-32288 六轮补齐源码）。
- 医保0金额上传各地产物未统一保护，需现场按地区验证。

## 关联

- 开立单价与核销一致（动态方案价 vs 属性接口字典价，门诊/住院/费用录入三端覆盖）：`dfhis-yizhu-kaili`「开立单价与物品核销一致（卫材/药品，DFHIS-32856）」
- 卫材发药/嘱托/基数链路：`dfhis-special-medication-dispensing`
- 门诊费用一致性：`dfhis-outpatient-amount-consistency`
- 构建环境坑（npm 源旧版本下架、jgit worktree）：`his-workflow-harness` references/runtime-toolchain.md
- 重打开自查（保存置0后回写恢复、参数未进 getCanShuList、feature 误基 origin/dev）：`dfhis-reopen-lessons`
