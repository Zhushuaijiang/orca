---
name: dfhis-outpatient-quantity-consistency
description: DFHIS 门诊医生站"医嘱数量 vs 费用明细收费数量"不一致类需求的判定口径与供应链路。收费类医嘱（yiZhuLx=91）的费用行在前端创建期一次性从医嘱数量拷贝（空值兜底 1），后端不重算，数量一致性完全依赖前端提交链；先排除"按计价单位计费"的正常换算（救护车转运费(里程)类，医嘱数量=里程，费用恒 1 可能是业务正确）。触发词：医嘱数量、shuliang、收费数量、费用数量、费用明细数量、数量不一致、救护车转运费、StepOfSetShouFeiXm、dtoMzYiZhuFyList、mz_yizhufy、processYiZhuFyNew。
---

# 门诊医嘱数量与收费数量一致性

适用：门诊医生站（df-web-menzhenysz）医嘱表中显示数量与展开费用明细/实际收费数量不一致的需求、缺陷与评审；判断"映射缺陷 vs 正常计价换算"。来源：DFHIS-33076（宁远县人民医院，紧急，2026-11-06 归档分析）。

## 0. 先排除"正常换算"，别急着定罪

- 救护车转运费(里程)这类**按计价单位计费**的项目：医嘱数量列可能填里程数（如 15 公里），而收费数量/单价口径按计价单位计（费用行恒 1 单位）——这可能是业务正确，不是缺陷。
- 判定法：取表结构 `mz_yizhufy` 的数量单位 `shuldw` 与收费项目计价单位对照（`gu_canshuxx`/收费项目表 `shoufeixm` 里计价单位与数量字段，跑库时核对），确认"医嘱数量语义"与"费用数量语义"是否同一维度，再判缺陷。
- DFHIS-33076 的 15 vs 1 正是这种歧义：需求未说明应以哪侧为准 → 合同判 `needs_clarification`，不凭截图猜测计费规则。

## 1. 数量供应链路（已实证的代码锚点）

**前端是唯一的数量写入方。**

- `StepOfSetShouFeiXm(item, yuanQuId, jiaGeTx)` 建/刷新收费类费用行，同名副本三份（同名副本陷阱，先按就诊路径确认真实入口，参照 dfhis-menzhenysz-frontend-map）：
  - `src/assets/mixins/mengZhenCommonHelper.js:4743`
  - 门诊主页面 mixins 副本（`src/pages/<menzhenysz 主页面>/mixins/model.js:1622`，目录名以仓内实际为准）
  - `src/pages/menZhenBl/components/BLListDrawer/BllistDrawerMixins/model.js:1689`
- 建行数量规则（BllistDrawerMixins 副本 :1736 附近，三份可能不一致，改动前逐份核对）：
  - 费行数量 = `item.shuLiang`（医嘱侧数量转小数三位）`|| 1` —— 医嘱数量为空时**兜底 1**；
  - `yuanShuLiang` = 同值（创建期原值快照，取证可用：库中 yuanshuliang 与医嘱侧数量对不齐 ⇒ 费行创建那一刻医嘱数量就是那个值）；
  - 数量单位 `shuLiangDw = sfXm.jiJiaDw`（医嘱与费行都取计价单位，与检验检查"单位链路"记忆口径一致）；
  - 金额 = `danJia × 拷贝来的数量`，直接算进费行。
- 后端 df-mic-lc-menzhen `mic-lc-menzhenjz` `YiZhuFyOpriation.processYiZhuFyNew`（:91）只补创建时间/批次并 `saveAll`，**不重算数量**；update 路径 `processYiZhuFyUpdate` 同样透传。
- ⇒ 检查/检验等走 `StepOfSetWeiCaiXm`/其他生成链路不在本口径内；本技能只覆盖收费类（91）收费项目医嘱。

## 2. 头号嫌疑面（按此顺序取证，均为待证实假设）

1. **修改数量保存未级联**：费行在开立时已绑定旧数量，改医嘱数量保存时若前端未重建/未更新 `item.dtoMzYiZhuFyList`，后端会照单保存 → 医嘱侧新数量、费行旧数量。
2. **建行时医嘱数量为空 → `|| 1`**，随后数量才改为 N：库中费行 `yuanshuliang/数量=1` 且医嘱侧=N 时符合该模式。
3. 取证 SQL：`mz_yizhufy`（费行 yuanshuliang/数量/单位）join `mz_yizhu`（医嘱数量）按 `yizhuid` 对比；再配脱敏 `yizhuid` 找保存报文回放。

## 3. 已知案例与复用入口

- DFHIS-33076：归档+代码定位完成，合同 `needs_clarification`，三条阻断问题（期望数量口径与换算公式 / 复现路径：新开立·修改数量保存·套用历史·重新加载，并能给脱敏 yizhuid / 历史数据是否要修）。合同见 `~/workspace/yunxiao/DFHIS-33076/PRD_AND_CODE_ANALYSIS.md`，复跑该单先读合同，勿重归档。
- 候选仓库结论：`df-web-menzhenysz`（数量绑定）、`df-mic-lc-menzhen`(保存透传)，出费方 `df-bff-lingchuangmz` 仅转发。
- 交叉引用：his-fact-index INP-201「门诊接诊医嘱剂量与收费数量转换链」（药品剂量→数量换算，his MCP 检索）；记忆 dfhis-jianyan-jiancha-danwei-kou-jing（门诊数量单位=jiJiaDw 相互印证）。

## 4. 硬边界

- 需求未确认期望口径前**不改代码**、不建 worktree、不回写云效完成字段（needs_clarification 本来就不写回，防误流转开发测试）。
- 数量换算/单位口径必须用表结构+实证数据验证，禁止拿截图单侧数字定缺陷。
