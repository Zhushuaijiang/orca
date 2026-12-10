---
name: dfhis-patient-header-zy-merge
description: 诊断 DFHIS 患者导航栏（患者头）住院字段空白、某入口打开患者后住院医生等字段不显示时使用。覆盖行快照空值覆盖接口权威值的根因链、mergeZyBingRenXx 合并口径、参数【床位排显示主治医生或住院医生】按应用隔离、组件库 _ZY_BINGREN_TITLE 覆盖、本地三服务 Playwright A/B 验证配方。来源 DFHIS-32659（2026-09-30 新安县）。触发词：患者导航栏 住院医生 空、手术室 打开患者 不显示住院医师、mergeZyBingRenXx、zhuYuanYsXm null、行数据覆盖接口权威值。
---

# 患者头住院字段合并与空值覆盖

## 根因链（DFHIS-32659 实证）

手术室管理（手术安排/术后登记）双击打开患者，患者头「住院医生」空白：`df-web-shoumagl` shouShuAnPaiDj 双击 openPatientTab 写行数据（getListShouShuXx 的 graphqlFields 显式点名 zhuYuanYsId/zhuYuanYsXm，但 df-mic-shengqingdan 实体/仓储**从不填充，恒 null**）→ df-web-main `patient-info.vue` 旧合并 `{...接口zyBingRenXx, ...行bingRenZyXx}` 中**行内 null 覆盖 getBasicsBingRenXx 的权威值**。病区医生站行自带值故正常。

修复 = `patient-info-merge.mjs` `mergeZyBingRenXx`：行非空值保持覆盖（零回归），仅行空值（null/undefined/''）不覆盖接口非空值。

**任何"某入口打开患者、患者头某字段空白而病区医生站正常"的缺陷先查这条链路**（同型风险：其他模块行 DTO 声明未填字段）。

## 排障顺序

1. 行 DTO/graphql 是否选了后端不填的字段；
2. `mergeZyBingRenXx` 合并结果（页面 `vm.patientInfo.zyBingRenXx`）；
3. 「主治医生/住院医生」二选一由参数【床位排显示主治医生或住院医生】**按应用**隔离（无值用初始'2'），组件库 `_ZY_BINGREN_TITLE`（gy-biaodan biaoDanZjk/getPage）可整份替换患者头字段集——现场仍不显示先查这两层配置再动代码。

## UI 验证配方

本地三服务渲染栈（df-web-main:9000 含修复 + df-web-shoumagl:8024 + df-web-bui:8034）+ 152 后端，Playwright 路由 mock `_ZY_BINGREN_TITLE` 可视化断言，`git stash` A/B 复现缺陷。菜单路由 `/apps/18/ShouShuAnPaiDj`（大写S敏感），`chaXunTs` 放宽时间窗、`diaoYongCs=4` 免科室过滤。

已知边界：手术安排列表 zhuYuanYsXm 列后端从不填充属历史现状，需另开需求。

## 关联技能

- 跨子应用带患者打开页面的上下文链路：`dfhis-cross-app-patient-context`。
- 患者头字段集配置化机制：`dfhis-bui-form-setting`。
