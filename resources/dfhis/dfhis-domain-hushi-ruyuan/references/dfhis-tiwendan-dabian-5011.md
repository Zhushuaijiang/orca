---
name: dfhis-tiwendan-dabian-5011
description: 修改、排障或评审 DFHIS 体温单大便项目（shuJuXmId=5011 / XML VS5011）录入、保存校验与展示格式时使用。覆盖左侧测量方式自定义字符（如 ※/失禁）与大便/灌肠分流、允许空次数保存（getDaBianSaveFlags）、默认格式化（formatOtherDaBianText）与新体温单 XML Case 可配置覆盖（findMatchedCaseOpts）、全量 6 类录入与 4 处展示入口清单。来源 DFHIS-33323（2026-11-27，df-web-zhuyuanhsz 提交 d3c6ee023）。触发词：体温单大便、大便失禁、失禁次数、5011、VS5011、※×、灌肠格式、左侧测量方式、findMatchedCaseOpts、getDaBianSaveFlags、formatOtherDaBianText、体温单 XML Case。
---

# 体温单大便项目（5011 / VS5011）多入口录入与可配置渲染口径

## 核心场景与常见误区

- **场景**：医院在「基础设置 -> 体征维护 -> 单据数据项目 -> 大便(5011)」的**左侧选项**（测量方式 `ceLiangFs`）维护了 `'大便'`、`'灌肠'` 以外的字符（如 `※`、`失禁`），希望录入时支持输入或留空次数，并在体温单图表、表格、列表与旧版体温单一致展示（如 `※×1` / `※×2` / 留空 `※`），且支持按医院定制格式。
- **错误做法**：
  1. 只改新体温单弹窗（`Chart/dialog/lu-ru.vue`）或只改图表 `List.js`，漏掉右侧快捷录入、整点录入、批量体征录入、旧版体温单与批量护理记录单；
  2. 只放开输入框渲染，未放开保存校验（历史代码默认非 `'大便'`/`'灌肠'` 落入判空或 `shuZhi2` 分支，导致空次数记录被当成 `noValue = true` 丢弃）；
  3. 绕过 XML `<Case>` 硬编码覆盖 `List.js` 输出，导致医院自定义 `<Case>` 失效；或只改 `List.js` 的常规 `matchedVitalSignList` 分支而漏改自定义项 `matchedCustomVitalSign` 分支；
  4. 误以为需要改后端拦截或库表结构。
- **正确做法**：
  1. 确认字段与后端边界：`df-mic-bingliku` 的 `HuLiDjServiceImpl.java` 仅在测量方式为空时兜底 `'大便'`，对 `5011` 非空测量方式无保存拦截，纯前端 `df-web-zhuyuanhsz` 即可闭环；
  2. 复用 `src/assets/js/common.js` 的统一纯函数（`isOtherDaBianCeLiangFs`、`formatOtherDaBianText`、`getDaBianSaveFlags`），同步覆盖下方全部录入与渲染入口；
  3. 图表渲染坚持 **XML `<Case>` 优先，未命中时再走默认格式化回落**。

## 1. 数据模型与保存标志口径

大便项目 `shuJuXmId === '5011'`（`$store.state.shuJuXmId.daBian`）的两类配置与字段映射：

| 测量方式（左侧 `ceLiangFs`） | 次数/值字段 | 保存判空（`noValue`）与字符值（`haveZiFuZhi`） | 默认显示语义 |
| --- | --- | --- | --- |
| `'大便'` | 数值次数 `shuZhi1`；右侧字符选项（`失禁`/`人工肛门`/`造瘘口`）存 `ziFuZhi1` | 需填写 `shuZhi1`（数值或右侧选项），为空时 `noValue = true` | 数字（注意 `0` 次有意义，判空须用 `!= null && !== ''` 不用 `||`）；右侧选项映射 `※`/`☆`/`★` |
| `'灌肠'` | 灌肠次数 `shuZhi2`，辅字段 `shuZhi3`/`shuZhi4` 与对应字符值 | 须填写 `shuZhi2`，为空时 `noValue = true` | 走 `getGuanChangFormat` / `formatGuanChangDisplay` / `formatGuanChangRichText` |
| 其他自定义字符（`isOtherDaBianCeLiangFs`：非空且非 `'大便'`/`'灌肠'`） | 数字次数存 `shuZhi1`，右侧选项或非数字存 `ziFuZhi1` | **允许留空保存（`noValue = false`）**；`haveZiFuZhi` 按是否命中 `optionsRight` 或非数字判定 | 有次数 `${symbol}×${val}`，留空 `${symbol}`（其中 `'失禁'` 默认映射 `'※'`，其余原样取字符；`ziFuZhi1 === symbol` 时不重复拼接） |

> 统一纯函数位于 `df-web-zhuyuanhsz/src/assets/js/common.js`：`isOtherDaBianCeLiangFs`、`formatOtherDaBianText`、`getDaBianSaveFlags`。改动大便口径时只改此处并确认所有调用方不保留手写旧分支。

## 2. 必须同步核对的全量代码入口（`df-web-zhuyuanhsz`）

### 录入、聚焦与保存判定（6 类入口 / 8 个文件）
1. **新体温单体征录入弹窗**：`src/pages/Chart/dialog/lu-ru.vue`（常规 + 自定义次数框渲染条件改为非空且 `!== '灌肠'`、左侧列表 `formatDisplayValue`、保存 flags、回车聚焦）
2. **新体温单右侧快捷录入**：`src/pages/Chart/components/editTiZheng/index.vue`（次数框、列表展示、保存 flags、回车聚焦）
3. **新体温单整点录入弹窗**：`src/pages/Chart/dialog/zheng-dian-lu-ru.vue`（编辑态次数框、非编辑态展示、保存 flags）
4. **批量体征录入**：`src/pages/pi-liang-lu-ru/components/daBian.vue`（`df-super-select` 渲染条件）、`src/pages/pi-liang-lu-ru/children/bing-ren-lie-biao.vue`（保存 flags）
5. **旧版体温单录入与刻点修改**：`src/pages/lu-ru/dialog/lu-ru.vue`、`src/pages/lu-ru/dialog/change-point.vue`
6. **批量护理记录单**：`src/pages/hui-li-ji-lu-dan-pi-liang/components/loadTable.vue`

### 展示与渲染（4 处）
1. **新体温单图表列表**：`src/pages/Chart/components/vitalSignChart/chart/List.js` — 必须同时检查 `VS5011` 常规 `matchedVitalSignList` 与自定义项 `matchedCustomVitalSign` **两处分支**。
2. **新体温单表格视图**：`src/pages/Chart/components/vitalSignChart/renderItem.vue`（`column.field === '5011'` 分支）。
3. **旧版体温单表格/汇总**：`src/assets/js/common.js`、`src/assets/js/tiWenDan/tiWenDanBase.js`。

## 3. 新体温单 XML `<Case>` 可配置渲染机制

- 解析入口：`src/pages/Chart/utils/index.js` `findMatchedCaseOpts(opts, bizData)`。
- 支持条件属性：`when`、`equal`、`notEqual`、`like`、`less`、`greater`、`isNotEmpty`、`isEmpty`（多条件按逻辑与聚合）。
- 占位符映射：`N1`–`N4` → `shuZhi1`–`shuZhi4`、`S1` → `ziFuZhi1`、`S2` → `ziFuZhi2`、`ET` → `elementType`、`EA` → `ceLiangFs`、`USER` → `jiLuRenMc`。
- 医院自定义大便格式示例（配置在 `<List dataSource="VS5011">` 内）：
  ```xml
  <Case when="※" isNotEmpty="N1" format="EA×N1" />
  <Case when="※" isEmpty="N1" format="EA" />
  ```
- 渲染优先级：`List.js` 中 `formattedText != null`（命中 XML `<Case>`）优先；未命中时才对 `isOtherDaBianCeLiangFs` 回落 `formatOtherDaBianText(matchedVitalSign)`。
- **源码边界提醒（核读 `Chart/utils/index.js:460-554` 实证）**：
  - `isEmpty` switch 的 `case 'N4'` 现网写成 `!== ''`（判反，勿依赖 `isEmpty="N4"`）；
  - `formattedText.replace(k, v)` 为单次替换而非全局正则，同一模板里重复写同一个占位符仅替换首次出现。

## 4. 单元测试与验证口径

- **图表渲染端到端单测配方**（`tests/unit/daBianOtherDisplay.spec.js` 实证）：在 Jest（jsdom）中用 `new DOMParser().parseFromString(xmlStr, 'application/xml').documentElement` 实例化 `new List({ node, data })`，注入 `horizontalAxis` / `horizontalStep` 与收集 `opts.text` 的 mock `painter.drawRect`，调用 `listItem.buildHorizontalList(painter)` 同时验证默认回落与 XML `<Case>` 覆盖。
- **运行命令**（Node `v18.20.8` + `NODE_OPTIONS=--openssl-legacy-provider`）：
  `./node_modules/.bin/jest tests/unit/daBianOtherDisplay.spec.js tests/unit/chartPointCharColor.spec.js tests/unit/vitalSignChartPainter.spec.js`
- **证据等级边界**：本技能口径来源于 `DFHIS-33323`（韩城矿物医院，`df-web-zhuyuanhsz` 分支 `feature-DFHIS-33323` 提交 `d3c6ee023`），已完成单测（3 suites / 24 tests）与生产构建；截至 2026-11-27 09:30 **尚待测试环境发布后走真实页面验收**，若现场复测出现异常须同步修订本技能。

## 关联技能

- 体温单图表点样式（`Painter.js` `pointStyle`/`CircleCross2`）：`dfhis-tiwendan-chart-pointstyle`
- 前端单测与交付门禁：`dfhis-frontend-unit-test-guide`
