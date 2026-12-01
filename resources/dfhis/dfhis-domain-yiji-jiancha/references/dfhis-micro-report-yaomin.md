---
name: dfhis-micro-report-yaomin
description: 设计、修改或评审 DFHIS 病历夹检验报告的微生物/药敏（耐药性、方法）展示时使用。覆盖 yj_jianyanbgmx 的 naiyaoxing/FANGFA 字段、weiShengWuBz=1 微生物判定、df-mic-cdr DO_Yj_JianYanBgMx QueryDSL 投影、df-web-cdr TestReport.vue 左右双表格加列、易混的 agg-jianyantmgl 医嘱链路与门诊病历内嵌报告。触发词：微生物、药敏、耐药性、耐药名称、药敏方法、naiYaoXing、fangFa、FANGFA、weiShengWuBz、病历夹检验报告、TestReport。来源 DFHIS-32630（2026-09-28，岳西县中医院）。
---

# 病历夹检验报告 微生物药敏（耐药性/方法）链路

来源：DFHIS-32630 岳西县中医院。诉求：病历夹检验报告中微生物阳性报告要显示药敏敏感性结果（耐药性 + 方法），非微生物报告不显示；字段口径 `SELECT naiyaoxing, FANGFA FROM yj_jianyanbgmx`。

## 链路口径

- 病历夹 = CDR：后端 `df-mic-cdr`，前端 `df-web-cdr` 的 `src/components/TestReport.vue`（左右双表格：左 实验名称/结果/单位，右 实验名称/结果/单位/参考范围）。病区医生站病历夹经 iframe/qiankun 嵌入，归属确认见 `dfhis-cross-app-patient-context`。
- 数据表 `yj_jianyanbgmx`（检验报告明细），药敏两字段：`naiyaoxing`（耐药性/敏感性，R/S/中介 + MIC，多行明细）和 `FANGFA`（方法，如 支原体培养及药敏）。
- 微生物判定：报告行 `weiShengWuBz === 1` 才显示药敏列；非微生物报告这两列整列不出现（不是置空）。
- 明细查询接口：`/getJianYanBg/getJianYanBgGroupByBingRenZyId?bingRenZyId=...&whetherWeiJiZhi=...`（mic-cdr）。

## 改动落点（DFHIS-32630 实证）

- **后端只补投影，不动契约**：`DO_Yj_JianYanBgMx` 实体和仓内 `DTO_Yj_JianYanBgMx`（`backend/lc/df-mic-cdr/mic-cdr-api`）本就有 `fangFa` 列，缺口只在 QueryDSL `Projections.bean(DO_Yj_JianYanBgMx.class, ...)` 字段列表漏了 `jianYanBgMx.fangFa`。补投影即可，**无 df-his-api 契约变更**。注意 `base/df-his-api/mic-cdr-api` 里有同名 DTO 副本——按红线不要只改 df-his-api，生效的是业务仓内投影。
- **前端只加一列**：TestReport.vue 本已有「耐药名称」列（prop `naiYaoXing`，gated `weiShengWuBz===1`，自带 R/S/中介着色 map）。新增「方法」列 prop `fangFa`，**左右两个表格都要加**，同样 gated `weiShengWuBz===1`。
- 药敏值是多行明细（实测一份支原体报告 12 行 R/S+MIC），不是单值，列宽和行高按多行评估。

## 易混链路（改之前先定界）

- `df-agg-jianyan` / `agg-jianyantmgl-api` 也有 `DTO_Yj_JianYanBgMx`（医嘱维度 `getZyJianYanBgByYiZhuId` 等）——是另一条链路。
- 门诊医生站 `df-web-menzhenysz` 病历内嵌检验报告（menZhenBl changYong/jianYanBg）也展示 naiyaoxing——门诊入口，与病历夹 CDR 不是同一组件。需求说"病历夹"时别改到这两处；要改需另行评估。

## 既有缺陷（勿误判）

- `df-web-cdr` App.vue：zhiGongId 免登模式下 `getYongHuXx` 若先于 `getToken` 完成，写 tokenInfo 抛 TypeError，被 catch 吞掉、不阻断页面。本地/容器验证控制台看到此报错与本域改动无关（DFHIS-32630 已记录，可另行立项）。

## 验证基准

- 后端：投影单测 + 152 真实库 IT（取微生物报告记录核对 naiYaoXing/fangFa 非空）。OpenJDK 11 + Gradle。
- 前端：node 接线测试；容器化 UI E2E（client_credentials 直开病历夹）四断言：微生物报告「耐药名称/方法」两列有值、非微生物报告无药敏列、接口返回带 fangFa、无阻断性报错。CDR 本地验证配方见记忆 `dfhis-cdr-local-ui-verify`（代理须 127.0.0.1）。

## 关联技能

- `dfhis-cross-app-patient-context`（病历夹 CDR 跨应用打开归属）
- `dfhis-cdr-external-access-session`（程序外直开病历夹的身份链；App.vue tokenInfo TypeError 的完整后果与修复口径）
- `dfhis-shared-api-contract`（契约归属红线：别只改 df-his-api）
- `dfhis-critical-value-consistency`（危急值 jyjc_weijizhi，同属检验报告域）
