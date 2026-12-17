---
name: dfhis-dx-table-fixed-col-group-summary
description: 诊断或修复 DFHIS 服务端分页 df-dx-table（DevExtreme 22.1.8）按状态分组人数只统计当前页（如 50 条/页总计 109/133 人却只显示 50 人）及切换每页条数（50->200）或刷新后左侧固定列分组标题卡死旧数字的缺陷。覆盖 DevExtreme 22.1.8 _correctColumnIndicesForFixedColumns 在 repaintChangesOnly=true 且有固定列时漏刷 .dx-datagrid-content-fixed 分组行机理、复用 DTO_PageData.businessData 零契约零 BFF 改动透传未分页分组计数、BingRenXxServiceImpl 重建 DTO_PageData 漏拷贝 businessData、QueryDSL 规避含参 CASE WHEN 进 GROUP BY 报错改用标准 GROUP BY + countDistinct 去重与已接诊独立显示拆分 0/4、前端 DxSummary calculate-custom-summary 兼容旧后端回退、以及 H2 PostgreSQL 模式与 199 实时壳双表（mainGroups/fixedGroups/elementFromPoint）A/B 验证配方。来源 DFHIS-33559（2026-12-12 息县人民）。触发词：病人列表分组人数不对、状态分组人数只算当前页、切 200 条每页人数不刷新、固定列分组标题卡死、dx-datagrid-content-fixed、_correctColumnIndicesForFixedColumns、repaint-changes-only 分组头、DTO_PageData businessData、jiuZhenZtCounts、calculate-custom-summary、DFHIS-33559。
---

# df-dx-table 服务端分页分组计数与固定列局部重绘漏刷

来源：`DFHIS-33559`（2026-12-12，河南息县人民医院，父诉求 `ORIGIN-11961`，「门诊医生站病人列表状态分组人数显示错误」）。

## 场景

- 门诊医生站「病人列表」（`df-web-menzhenysz` `src/pages/mzBingRenLb/index.vue`）开启服务端分页（默认 50 条/页）并按就诊状态分组（未就诊 / 已接诊 / 保留中 / 检查中 / 已完成），每组标题括号内显示人数：
  1. 总人数超过 50（如 133 人或 109 人）时，第 1 页各组人数之和永远被截断为 50（例如保留中 2 人 + 已完成 48 人，实际已完成 107 人）。
  2. 将每页条数从 50 切到 200（109 人全部加载到第 1 页）后，底层主表分组头已更新为「已完成（107人）」，但盖在左侧可见区的固定列表格 `.dx-datagrid-content-fixed` 仍卡在「已完成（48人）」。

## 双根因机理

1. **客户端汇总只统计当前页**：原 `<DxGroupItem column="xingMing" summary-type="count" display-format="{0}人" />` 仅对当前页绑定的 `jiuZhenXxs` 计数，不含未分页的其余页数据。
2. **DevExtreme 22.1.8 固定列 + `repaint-changes-only` 漏刷分组行**（与 `dfhis-dx-table-repaint-changes-only-orphan-watch` 的「同 key 换对象行监听孤儿化」不是同一机理）：DevExtreme 22.1.8 `ui.grid_core.column_fixing.js:86-105` 的 `_correctColumnIndicesForFixedColumns` 在 `repaintChangesOnly=true` 且表格存在固定列时，将分组行单元格索引 `[1]` 误过滤为 `[]`，导致 `.dx-datagrid-content:not(.dx-datagrid-content-fixed)` 主表已刷新、而覆盖在左侧可见区的 `.dx-datagrid-content-fixed` 永远跳过分组头重绘。

## 错误做法

- **为返回分组汇总去改 `df-his-api` 响应 DTO 并同步重编 BFF（`df-bff-lingchuangmz`）**：`DTO_PageData`（`utility-2.0.0-SNAPSHOT.jar`）原生自带 `businessData` 字段，且 BFF 的 `ConverterUtil.pageDataConverter` 已原生透传 `businessData`（同仓 `YuJianFenZServiceImpl:1213` 已有先例），无须破坏共享契约。
- **只在 Repository 写 `pageData.setBusinessData(...)`，不检查 Service 层是否重建了 `DTO_PageData`**：`BingRenXxServiceImpl#getJiuZhenXxByConditions` 重建了 `new DTO_PageData<>()` 且原代码漏掉 `result.setBusinessData(jiuZhenXxData.getBusinessData())`，会导致 BFF 与前端始终拿到 `null`。
- **把含参 `CASE WHEN ...` 同时放进 QueryDSL 的 `SELECT` 与 `GROUP BY` 试图一步拆出未就诊 `0` 和虚拟状态 `4`**：Hibernate 5.x + PostgreSQL 对 `SELECT` 与 `GROUP BY` 中重复出现的含参 `CASE` 会生成不同的位置参数占位符，运行期报 `GROUP BY` 语法错误。
- **本人模式 `LEFT JOIN zj_kanzhenxx` 直接用 `count()` 聚合**：一条就诊对应多条看诊记录会被重复计人，必须用 `jzxx.jiuZhenId.countDistinct()` 去重。
- **不对分组聚合设触发门禁**：`getJiuZhenXxByConditions` 也被单条查详情、读卡等非分页路径复用，不加门禁会平白放大额外 SQL。
- **保留 `:repaint-changes-only="true"` 再外部补 `grid.repaint()`**：既造成二次全表重绘与异步闪动，又留竞态窗口；服务端分页列表每页仅 20–200 行，直接改 `:repaint-changes-only="false"` 最干净（大处方等未分页高频编辑表不同，仍须遵守 `dfhis-dx-table-repaint-changes-only-orphan-watch` 保留 `repaint-changes-only="true"`）。
- **浏览器验收只断言主表或第一个 `.dx-group-row`**：固定列覆盖在主表之上，不分别核对 `mainGroups`、`fixedGroups` 与 `document.elementFromPoint` 顶层可见文字，会漏检「主表已变、肉眼看到的固定列仍卡旧数」的故障。

## 正确做法

### 1. 后端零契约透传（`df-mic-lc-menzhen`）

- **`ZjJiuZhenXxDslRepositoryImpl#getJiuZhenXxByConditions`**：
  - 严格门禁 `shouldPopulateJiuZhenZtCounts(req)`：仅在 `benRenBkBz != null && pageIndex > 0 && pageSize > 0 && readCard != 1 && totalRows > 0` 时执行聚合。
  - 复用与主分页查询完全一致的 `booleanExpression` 与 `skipKanZhenJoin`（本人模式挂 `leftJoin(kzxx)`），执行标准 `select(jzxx.jiuZhenZt, jzxx.jiuZhenId.countDistinct()).groupBy(jzxx.jiuZhenZt)`。
  - 读参数【`门诊病人列表_已接诊患者显示配置`】首位是否为 `'1'`（与前端 `yiJieZhenDuLi` 同口径）；仅在开启且状态 `0` 原始人数 > 0 时追加 1 次标量 `countDistinct`（`booleanExpression.and(YI_JIE_ZHEN_WEI_WAN_CHENG)`，即 `jiuZhenZt=0 && jieZhenSj IS NOT NULL`），将状态 `0` 拆分为 `"0"`（未就诊）与虚拟键 `"4"`（已接诊），保证两项之和恒等于状态 `0` 原去重人数。
  - 写入 `pageData.setBusinessData(Collections.singletonMap("jiuZhenZtCounts", counts))`。
- **`BingRenXxServiceImpl#getJiuZhenXxByConditions`**：补齐 `result.setBusinessData(jiuZhenXxData.getBusinessData())`；不改 `df-his-api` 与 `df-bff-lingchuangmz`。

### 2. 前端自定义分组汇总与固定列重绘修复（`df-web-menzhenysz`）

- **`mzBingRenLb/index.vue`**：
  - 服务端分页表设 `:repaint-changes-only="false"`。
  - 将 `<DxSummary>` 改为 `:calculate-custom-summary="calculateJiuZhenZtGroupSummary"` + `<DxGroupItem name="jiuZhenZtGroupCount" column="jiuZhenZtFz" summary-type="custom" display-format="{0}人" :skip-empty-values="false" />`。
- **纯函数模块 `src/pages/mzBingRenLb/utils/jiuZhenZtGroupCount.js`**：
  - 封装 `extractJiuZhenZtCounts`、`resolveJiuZhenZtGroupCount`、`applyJiuZhenZtGroupSummary`。
  - DevExtreme 22.1.8 会先做一次无 `summaryProcess` 的初始化探测调用，处理器按 `start` / `calculate` / `finalize` 分支严格守卫。
  - 优先按字符串化分组键读 `jiuZhenZtCounts[key]`；后端尚未升级（`businessData` 为空）或缺失对应键时平滑回退当前页 `localCount`，保障前后端独立灰度升级无报错。
- **`mzBingRenLb/mixins/model.js` 与 `index.vue`**：
  - `data()` 增加 `jiuZhenZtCounts: null`（兼容复用该 mixin 的 `yuJianFzJs/index.vue`）；拉数响应后先写 `this.jiuZhenZtCounts` 再赋 `this.jiuZhenXxs`，空列表与 `refreshDataBingRenLb` 重置为 `null`。

### 3. 兄弟入口与排障判据

- 兄弟入口 `df-web-menzhenysz/BLListDrawer` 与 `df-web-main/mzBingRenListDrawer` 均未分页（全量拉取），无截断问题。
- **排障判据**：在页面控制台分别查 `.dx-datagrid-rowsview .dx-datagrid-content:not(.dx-datagrid-content-fixed) tr.dx-group-row` 与 `.dx-datagrid-content-fixed tr.dx-group-row`——若两者分组人数不一致且组件 `repaintChangesOnly === true`，即可坐实本缺陷。

### 4. 验证配方

- **后端**：使用独立 Hibernate + H2（`MODE=PostgreSQL`）直接执行生产 `ZjJiuZhenXxDslRepositoryImpl`（不启 Spring、不连业务库），覆盖跨页一致、本人模式多条看诊记录 `countDistinct` 去重、`已接诊独立显示` 拆分 `0`/`4`、按科室/姓名筛选子集、非分页调用跳过；Service 单测同时断言 `ConverterUtil.pageDataConverter` 原样保留 `businessData`。若 `df-mic-lc-menzhen` 存量 3 个坏测试（`GongXiangYfQxGlTest`、`GongXiangYfTfSqJcServiceTest`、`FaTuiYaoAppServiceImplHerbalRefundTest`）阻塞 `compileTestJava`，用仓外 `-I focused-tests.init.gradle` 排除，严禁改动仓内 `build.gradle`。
- **前端与 E2E**：Jest 单测覆验初始化探测调用、50 条/页跨页分组人数、已接诊拆分、旧后端回退与 SFC 接线契约；真实门户挂本地 `dist` A/B 验收须同时断言 `mainGroups`、`fixedGroups`、`visibleTopGroups`（`elementFromPoint`），并覆盖「有 `businessData`」与「无 `businessData` 旧后端回退切 200 条/页」双态。

## 证据边界（DFHIS-33559，2026-12-12 息县人民）

- 双仓 `feature-DFHIS-33559`（基线 `RC_2.16.1_250514`）已提交并推送远端：`df-mic-lc-menzhen` `585663dff`、`df-web-menzhenysz` `35540ee30`；已过独立只读代码评审 `PASS`，并完成云效回写与转交`开发测试`（评论：大白话 `25001900` / 交付 `25000842` / 自测结果 `25003166` + 3 张脱敏截图）。
- 已通过：后端定向单测 16/16（含 H2 PostgreSQL 模式集成测试 6/6 + Service 单测 2/2 + 同仓回归 8/8）、前端 Jest 4 套件 25/25 + ESLint 0 报错 + `ui-spec-review` 0 新增违规 + 生产构建、199 实时壳 A/B 运行态对照（`base` 复现 50->200 时 `mainGroups=107人` vs `fixedGroups=48人`；`fixed` 本地 `dist` 验证 `page1_50` / `page2_50` / `page1_200` 均 `mainGroups === fixedGroups === 2人/107人`，且无 `businessData` 回退态切 200 条/页同步刷新为 `107人`）。
- **已合发布线（2026-12-12 补记）**：`16.1`（`RC_2.16.1_250514`）与 `SP20`（`release_2.15.3_SP20_261013`）双线双仓均已 `cherry-pick -x` 推送并 `ls-remote` 回读（`df-mic-lc-menzhen` `7b9074c52`／`ca12a540f`，`df-web-menzhenysz` `c5e1c63d9`／`3275dfd1d`；`-U0` patch-id 与 feature 提交一致、0 冲突），钉钉群合并通知已发。SP20 后端跑 H2 PostgreSQL 模式集成测试时仓内缺 h2 依赖，用仓外 `-I sp20-h2.init.gradle` 补 `h2:1.4.200`，不改 `build.gradle`。后端另有医院后缀分支 `release_2.15.3_SP20_261013_xxrmyy`（前端无同名分支），现场若独立使用须另行补合。
- **未证实边界**：199 实测中的 `getJiuZhenHzWeb` 响应由脚本按脱敏合成 109 名患者注入，验证的是前端本地 `dist` 渲染与回退链；后端聚合 SQL 由独立 H2 PostgreSQL 模式集成测试验证，**尚未在真实 PostgreSQL 测试环境部署联调，也未在息县生产现场复验**。

## 关联技能

- `dfhis-dx-table-repaint-changes-only-orphan-watch`（同为 `repaint-changes-only` 坑，但机理不同：大处方表同 key 换对象监听孤儿化，不能关 `repaint-changes-only`）
- `dfhis-java-unit-test-guide`（H2 PostgreSQL 模式集成测试与仓外 `init.gradle` 排除存量坏测试配方）
- `dfhis-domain-menzhen`（门诊医生站病人列表与门诊业务总入口）
