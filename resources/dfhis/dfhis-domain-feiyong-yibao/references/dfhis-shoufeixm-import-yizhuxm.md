---
name: dfhis-shoufeixm-import-yizhuxm
description: DFHIS 主数据「收费项目导入成医嘱项目」（df-web-zhushujugl 医嘱项目管理里的 shouFeiXm 导入，df-mic-jichufw POST /yiZhuXm/importBySfXm）的医嘱分类匹配口径。用于导入成功后 yz_yizhuxm.yizhuflid 或医嘱类型为 NULL、只能在左侧「全部」下找到项目、DFHIS-22167 的 shoufeixmlxid 对照不生效、新增 yz_yizhufl.shoufeixmflid、按左侧选中分类兜底、收费项目左侧分类树对应哪张表、客户名含「医共体」但实为经典 HIS 主数据被路由到 YGT 等需求或排障。触发词：收费项目导入、导入医嘱项目、医嘱项目导入、importBySfXm、createYiZhuXmFromShouFeiXm2、resolveYiZhuFlIdForImport、shoufeixmflid、shoufeixmlxid、mojbz 末级标志、fuleixm、医嘱分类为空、项目分类默认 null、DFHIS-22167。
---

# 收费项目导入成医嘱项目：分类匹配口径

来源：DFHIS-33324（2026-11-26，新疆库尔勒市医共体，经典 HIS 主数据，非 YGT 项目）。

**证据等级**：以下内容来自该单 `PRD_AND_CODE_ANALYSIS.md`、`CONTINUITY.md` 与云效交付评论 `24575850` 的自述；评审只读核验，未读源码 diff、未执行测试、未连库。交付自述：`df-mic-jichufw` `feature-DFHIS-33324` 提交 `a04a7829c`、`df-web-zhushujugl` `0bd88586`（基线均 `RC_2.16.1_250514`），后端 5 项单测与前端生产构建通过。「易错点」中标注 2026-12-09 的内容来自该单补发的大白话评论 `24894864`（自述已做 152 只读实库核验），评审未独立连库、未实跑参考 SQL。

## 业务口径

- 收费项目左侧分类树**没有独立的表**：分类就是 `gy_shoufeixm` 里 `mojbz = 0`（非末级）的父类项目，子项目的父节点字段是 `gy_shoufeixm.fuleixm`。`gy_shoufeixmlx` 是收费项目**类型**，不是左侧分类。
- DFHIS-22167（【永州四院】收费项目立项目后自动创建医嘱，提交 `e57ef5313`）只按 `gy_shoufeixm.shoufeixmlxid` 对照 `yz_yizhufl.shoufeixmlxid`。两者对不上时，导入出的医嘱项目 `yizhuflid` 为 NULL，只能在医嘱项目左侧「全部」下看到。

## 现行匹配顺序（DFHIS-33324 之后）

1. `gy_shoufeixm.fuleixm` → `yz_yizhufl.shoufeixmflid`（新增列 `varchar(50)`，对应 `gy_shoufeixm.mojibz = 0` 的 `shoufeixmid`）。
2. 未命中：`gy_shoufeixm.shoufeixmlxid` → `yz_yizhufl.shoufeixmlxid`（保留旧逻辑）。
3. 仍未命中：页面左侧当前选中的医嘱分类 `yiZhuFlId`；`-1` 代表「全部」，视为未选中。
4. 否则保持 `null`。

医嘱类型 `yizhulxid` 不变，仍按 `yz_yizhulx.shoufeixmlxid = gy_shoufeixm.shoufeixmlxid`，对照数据由现场维护。

## 代码落点

- 后端 `df-mic-jichufw/mic-gy-jichufw/src/main/java/com/df/cbhis/jichufw/yizhuzd/`：`YZ_YiZhuFl.shouFeiXmFlId`、`YzYiZhuFlRepository.findFirstByShouFeiXmFlId`、`YiZhuXmController` 的 `POST /yiZhuXm/importBySfXm` 新增可选参数 `yiZhuFlId`、`YiZhuXmServiceImpl.resolveYiZhuFlIdForImport`；单测 `YiZhuXmServiceImplImportTest`。
- 前端 `df-web-zhushujugl`：`src/apis/yizhuzidian/yizhuxm.js` 的 `importBySfXm(data, params)`；`src/pages/yiZhuZiDian/yiZhuXm.vue` 透传 `:default-yi-zhu-fl-id` 并监听 `@import-success="yiZhuXmDataLoad"`；`src/pages/feiYongGl/shouFeiXm/shouFeiXm.vue` 是公共收费项目选择组件，新增 `yiZhuFlId` prop，导入成功后 `$emit('import-success')` 让列表刷新。
- `df-his-api` 契约未改（自述）。
- 数据变更：`alter table df_zhushuju.yz_yizhufl add column if not exists shoufeixmflid varchar(50) null;` 加列注释，可重复执行。

## 易错点

- **错误做法**：把「收费项目分类」当成 `gy_shoufeixmlx` 去对照，或加列后不维护 `yz_yizhufl.shoufeixmflid` 映射就去验收。第 1 级永远不命中，只会落到后两级。**正确做法**：发版后先执行 DDL，再按医院实际分类维护 `yz_yizhufl.shoufeixmflid`，然后用「左侧选中分类 + 导入」做联机验收。
- **需求里的参考 UPDATE 列名写错**：工单描述让 `yz_yizhufl` 新增 `shoufeixmflid`，但给的示例语句是 `update yz_yizhufl A set shoufeixmlxid = (select shoufeixmid from gy_shoufeixm b where b.mojibz = 0 and b.shoufeixmmc = a.yizhuflmc)`，把分类 ID 写进了类型对照列。照抄会污染第 2 级匹配，应写 `shoufeixmflid`。工单同时写明该同步语句由实施执行、开发不管。2026-12-09 补发的大白话评论 `24894864` 另指出：该示例语句没有 `WHERE EXISTS` 与作废过滤，按语句形态推断（未实跑）未匹配到的医嘱分类会被刷成 `NULL`、同名分类会让子查询返回多行报错；实施执行前须改成「只更新已匹配的有效记录」。同一评论核正的原文笔误：1.1 表名写成不存在的 `gy_yizhufl`（实为 `df_zhushuju.yz_yizhufl`）、1.4 把「左侧」写成「右侧」，均以截图与已交付代码为准。
- **验收防误判：医嘱类型为空 ≠ 未修好**：本次只改「项目分类」（`yizhuflid`），医嘱类型仍靠现场维护 `yz_yizhulx.shoufeixmlxid`。2026-12-09 补发的大白话评论 `24894864` 自述：152 实库 `yz_yizhufl` 189 条、`yz_yizhulx` 21 条的 `shoufeixmlxid` 全为空（评审未独立连库）。**错误做法**：发版后直接做联机验收，看到「项目分类有值、医嘱类型仍为空」就判未修好。**正确做法**：验收前先让实施补齐 `yz_yizhulx.shoufeixmlxid` 与 `yz_yizhufl.shoufeixmflid` 对照，再按「左侧选中分类 + 导入」验收；未补对照时医嘱类型为空属预期。
- **路由**：客户名含「医共体」不等于 YGT 项目，本单实际在经典 HIS 的「基础设置管理系统 → 医嘱项目管理」。按 `ygt` 技能的 gate 口径，先用截图、路由（`df-web-zhushujugl/src/router/yiZhuZiDian/index.js`）和历史提交核实归属，不要先去找 `df-ygt-main`。
- 与「主数据统一导入模板」（`dfhis-zhushujugl-daoru-moban`，`GY_DAORUZDGL`）是两条链路：本条是在收费项目选择组件里勾选后导入为医嘱项目，不走统一导入模板。

## 待验证

发版后在测试/现场环境执行 SQL、核对 `yz_yizhufl.shoufeixmflid` / `yz_yizhulx.shoufeixmlxid` 映射并做联机 UI 导入验收。此前只有单测与构建证据。
