---
name: dfhis-devextreme-keepalive-mosaic
description: 诊断或修改 DFHIS/HIS 切换菜单、keep-alive 回来后 DevExtreme 表格正文变成灰块/马赛克/白块，表头仍正常。也覆盖服务端分页表或短维护列表被加成 virtual 后、数据行下方出现骨架灰条。覆盖病区护士站病人列表、df-dx-table、主数据管理、禁止叠加的 DxScrolling 参数。触发词：切换菜单马赛克、表格灰块、虚拟滚动白块、df-web-zhuyuanhsz 病人列表灰条、职工管理马赛克、分页表底部灰条、IP地址马赛克、主数据管理灰条。
---

# DevExtreme keep-alive 表格马赛克

表头文字正常、正文每个单元格是灰色圆角条，多半是 keep-alive 把表格在 0 尺寸下拆掉后，虚拟行或滚动层没有按可见尺寸重画。嵌套滚动、scrollIntoView 归 `dfhis-frontend-scroll-boundaries`，不要混用。

上半截已有 `.dx-data-row`、下半截才是灰条：DevExtreme 在 `mode="virtual"` 且行数填不满视口时用 `.dx-virtual-row` 补骨架。分页条显示「N 条/页」是服务端分页；没有分页条的短维护列表（IP 地址、班次、值域）一样。`recoverDxDataGrids` 见到数据行会跳过。对照插入前模板：原本没有 `<DxScrolling>` 的表默认标准滚动，把子节点改成 `mode="standard"`，不要对这种表做 keep-alive 重画。DFHIS-32624 职工管理 `zhiGongGl.vue`（`getZhiGongByPage`、pageSize 20、`:paging="null"`、高度 `calc(100% - 60px)`）就是这条路径。一次装入上千行的本地大表继续 `mode="virtual"`，只删掉多余滚动参数。

## 先定位实例在哪个包

- 子应用页面里的 `DxDataGrid` 属于子应用自己的 `devextreme`。
- `df-zhu-yuan-bing-ren-list` 来自壳层加载的 `@df_scope/df-bui` UMD。该包构建只把 `vue` 设为 external，表格实例在 bui 包内的 WeakMap 里。
- 子应用里 `import('devextreme/ui/data_grid').getInstance(el)` 找不到病人列表，调用次数会是 0。不要靠它修左侧列表，也不要为此先发一版 bui。

医保后表头丢失、跨表列宽均分或固定列错位先按 [dfhis-devextreme-render-callback-safety](../dfhis-devextreme-render-callback-safety/SKILL.md) 核实回调与调度证据。

## 修复

1. 在子应用根组件的 `$route` 和 `mounted` 上恢复可见表格：`nextTick` 后两帧只重算尺寸，再在 80ms 重算一次。300ms、800ms、1600ms、2800ms 若正文仍是骨架，再重画。离开页面时清掉定时器。
2. 从当前根组件沿 `$children` 走。`DfDxTable` / `df-dx-table` 用它自己的 `getInstance()`；`$_instance.NAME` 为 `dxDataGrid` 或 `dxTreeList` 的用 `$_instance`。宿主宽高都小于 1 的跳过。同一实例只处理一次。
3. 灰条是 `.dx-datagrid-rowsview .dx-virtual-row > td::before` 的骨架底图。行高停在 0 时，`updateDimensions()` 不会把数据行画回来。
4. 可见区域内没有 `.dx-data-row`、但有 `.dx-virtual-row`，并且表格已经有行（`totalCount` 或 `getDataSource().items()`）时才处理。同一实例 1 秒内只处理一次。行高为 0 时先补成 32。
5. 滚动模式还是 `virtual` / `infinite`，或 `rowRenderingMode` 为 `virtual`：把该实例的 `scrolling.mode` 和 `scrolling.rowRenderingMode` 改成 `standard`。22.2 在 `legacyMode: false` 时，只要模式仍是 virtual 就会继续画骨架，只改 rowRenderingMode 不够。已经是标准滚动时，控制器里还有行就 `repaint()`，没有行就 `refresh()`。
6. 已经能看见数据行的表只做 `updateDimensions()`、`getScrollable().update()`，并把 `.dx-scrollable-container` 的 `willChange` 设为 `transform` 再改回。不要对正常表格调用 `refresh()`。
7. `<DxScrolling>` 只保留原来的 `mode`。删掉 `row-rendering-mode`、`column-rendering-mode`、`render-async`、`preload-enabled`。原来没有 `mode` 时写成空的 `<DxScrolling />`，不要补成 `mode="virtual"`：那会把原本的标准滚动改成虚拟滚动。`df-dx-table` 见到插槽里已有 `DxScrolling` 就不会再套自己的默认滚动。
   - `use-native` 不属于灰条成因，不要和上面 4 个渲染参数捆绑删除。若该表此前为"Windows 滚动条拖不动/滚轮不滚"补过 `:use-native="true"`，修灰条时保留它；只有原本没有该属性时才不要新增。判定与修法见 `dfhis-frontend-scroll-boundaries`。DFHIS-32624 的 `7ff4a701` 把 `use-native` 连同渲染参数一起删掉，直接造成护理记录导入页签滚动回归（DFHIS-33154 两次重开）。
8. 删掉 activated 里「先 standard、1 秒后再 virtual」的来回切换。数据量决定 `scrollMode` 的逻辑留在加载数据处。

## 病人列表要在注册时改成标准滚动

`df-web-bui` 的 `df-dx-table` 自动滚动（`resolveScrollingMode`）：显式 `scrollingMode` 优先；分页表 `standard`；不分页表 ≤100 行 `standard`，>100 行 `virtual`。住院病人列表常超过 100 行，仍可能是 virtual。虚拟行骨架在 keep-alive 回来后不会自己消失，只改 `updateDimensions()` 不够；运行中把 `scrolling.mode` 改成 `standard` 也会被下一次渲染写回 `virtual`。

护士站在 `window.DFBuiUtils.install()` 之后包一层 `df-zhu-yuan-bing-ren-list`，让 `finalDxTableConfig` 带上 `scrollingMode: 'standard'`。调用方已经传了 `scrollingMode` 时不覆盖。不要为此发 `@df_scope/df-bui`。

199 壳 `192.168.199.101:8015` 实际使用的应用表会把入口改成 `/apps/{xiTongId}/`。病区护士站是 `/apps/12/`，bui 是 `/apps/00/`。这和 `sessionStorage` 按源站隔离：在 152 上设过 `devDebug=test`、`df-web-zhuyuanhsz=//localhost:8016`，打开 199 不会带上。看版本弹窗里的入口，不是地址栏的 `/apps/12/yiZhuFuHe`。

## 证据

2026-09-29，病区护士站医嘱复核 `192.168.1.152:8015/apps/12/yiZhuFuHe`，子应用入口 `//localhost:8016`。只做 `updateDimensions()` 后左侧在院病人列表仍是灰条，右侧待复核正常。灰条对应 DevExtreme `.dx-virtual-row` 骨架。16.1 与 15.3 都有。药品请领同类问题的口径在 bui `dx-table/README.md`（DFHIS-30535）：多余滚动参数才是滚动中马赛克来源，修复是删掉它们。

同日 `192.168.199.101:8015/apps/12/yiZhuFuHe` 加载的是已发布包 `/apps/12/js/app.e7202966.js`，里面没有恢复函数。同期 bui `/apps/00/js/app.0da7640d.js` 含 `effectiveScrollingMode`，本地不分页表为 `virtual`。

2026-09-30，199 基础设置职工管理 `/apps/19/yongHuQx/zhiGongGl?onlyRenShiKs=0`：泄漏修好后 virtual 子节点真正生效，20 条/页、共 1152 条，底部骨架灰条。15.3 `c8972f11`、16.1 `ec6695a4` 把该表改成 `mode="standard"`。

2026-10-07，199 基础设置 IP 地址维护 `/apps/19/jiChuShuJu/ipDiZhi`：没有分页条，本地 `getList` 大约十几行，高度 `calc(100% - 60px)`，`<DxScrolling mode="virtual" />` 把下半屏画成灰条。原生 DxDataGrid 手写 virtual 不受 `df-dx-table` 默认约束，仍要按页改 `mode="standard"`。

同日平台默认改为按行数自动：`df-web-bui` `resolveScrollingMode`，分页表和 ≤100 行本地表 `standard`，>100 行 `virtual`。16.1 `597e0f1`、15.3 `22f3faa`、特性 `23134f1`。走 `df-dx-table` 且插槽里没有 DxScrolling 的短表/分页表吃到这层；已手写 `<DxScrolling mode="virtual" />` 的原生表仍是第二波。199 `/apps/00/` 要等组件库发布。源码检出若落后远端或工作区不干净，改动放隔离工作区，不要直接改检出。

## 关联技能

- `dfhis-frontend-scroll-boundaries`：滚动容器归属和 scrollIntoView，不是这层灰块。
- `dfhis-zhenjian-payment-shake`：诊间支付弹窗上下晃，走费用明细高度和血压红字。
- `dfhis-dx-table-focused-operation`：同 `df-dx-table` 视觉缺陷族——选中/悬停遮罩 `mix-blend-mode` 盖住固定列操作按钮，走 CSS 层叠。
- `dfhis-frontend-unit-test-guide`：恢复函数放 `src/utils`，用 `tests/unit/*.spec.js` 测可见性、隐藏表格不重算、壳层表格取得到实例。

## 通用诊断入口

先按 `devextreme-diagnostics` 锁定控件、版本、输入和运行时证据；本技能只维护该专项根因与修复，不复制通用诊断流程。
