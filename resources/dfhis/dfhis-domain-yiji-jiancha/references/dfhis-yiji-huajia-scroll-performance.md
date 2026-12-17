---
name: dfhis-yiji-huajia-scroll-performance
description: 排查或修复 DFHIS 医技划价（df-web-yijigl）滚动条滚动卡顿、掉帧、需多次滑动、横向滚动条拖动反复回弹（"抽抽"）类性能与交互缺陷。覆盖住院/门诊病人列表与执行项目明细表的 pageSize 999 全量、column-auto-width 逐行测量、DfTippy 挂载即建 tippy 实例、standard+模拟滚动最差配置、df-dx-table action 列绑定 scroll updateDimensions 300ms 反向回写 scrollLeft 与 column-rendering-mode="virtual" 跨列分页回弹双根因及 detachActionScrollUpdateDimensions 解绑模式，视频帧差分定位滚动主区与 scrollLeft setter 抓栈/同页 A/B 排查方法，以及 FPS 改前/改后对比测量配方与 headless/RAF 停帧、dx-datagrid-headers 选择器坑。触发词：滚动卡顿、滚动慢、掉帧、横向滚动抽抽、滚动条回弹、scrollLeft 回写、df-dx-table action 列、updateDimensions、column-rendering-mode="standard"、detachActionScrollUpdateDimensions、虚拟滚动、FPS、性能对比测量、headless、zyHuaJiaBingRenLb、zyHuaJiaMingXi、mzHuaJiaMingXi4ZhiXingXm、zyHuaJiaMingXi4ZhiXingXm、df-patient-info-popover、DfTippy、DFHIS-32925、海宁皮城。
---

# DFHIS 医技划价滚动性能

来源：DFHIS-32925（2026-10-27 首轮，2026-11-27 再次打开：横向滚动抽抽/回弹；海宁皮城康复医院）。首轮代码基线 df-web-yijigl `origin/RC_2.16.1_250514` @718f959（devextreme 22.1.8 / devextreme-vue 22.2.3），首轮卡顿根因未做 FPS/长任务前后实测；2026-11-27 再次打开的横向回弹双根因已在 199 现场运行时抓栈与 A/B 实证，并于 `hotfix-DFHIS-32925`（基线 `release_2.15.3_250515`，提交 `2209a542`）交付。

## 已验证的代码事实（性能负担清单）

1. **住院病人列表** `src/pages/yiJiHuaJia/components/zhuYuanHuaJia/zyHuaJiaBingRenLb.vue`
   - `getQueryParams` 硬编码 `pageSize: 999`，且 `:use-fetch="false"` 手动加载——**绕过 df-bui 列表契约的 pageSize 钳制/告警**（DFHIS-32626/32624 只覆盖 use-fetch 路径）。审查全量加载问题时必须查手动加载路径的硬编码 pageSize，不能只信钳制契约。
   - `DxScrolling mode="virtual"` 未显式 use-native；`:column-auto-width="true"`（每批新行渲染都触发单元格内容宽度测量，虚拟滚动下是持续渲染负担）。
   - 每行 cell 模板渲染 `df-patient-info-popover`。
2. **df-bui 组件库层**（主壳 df-web-main 注入，跨仓）：`df-patient-info-popover` 内部 DfTippy 在 `mounted()` 即创建 tippy 实例、`beforeDestroy` 销毁——虚拟滚动每批行挂载/卸载都批量创建/销毁 tippy（事件绑定 + Popper 初始化），快速滚动 = 每秒几十次创建销毁 → 掉帧。**任何行内用 DfTippy 的虚拟滚动列表都受此影响**。DfDxTable 封装不注入默认 scrolling 配置。
3. **住院执行项目表** `zyHuaJiaMingXi4ZhiXingXm.vue:155-205`：已配 `virtual(row+column)+use-native=true+preload=true`，但 `DxPaging :page-size="9999"`、`:repaint-changes-only="false"`、9 个 cell template；`applyBingLiDaYinStatus` 每次加载额外发 `getDaYinJlByConditions` + 客户端 O(n×m) filter 计数。
4. **门诊明细表** `mzHuaJiaMingXi4ZhiXingXm.vue:190-196`：`DxScrolling mode="standard" :use-native="false"`（模拟滚动 + 全量行渲染，行多时 DevExtreme 最差配置）；门诊病人列表与住院同构（virtual + autoWidth + popover + pageSize 999）。医技划价主页默认 activeName 是门诊 tab。
5. 后端 `getPageZhuYuanYiJiHuaJiaBr` 已支持分页参数；DFHIS-32381 已为检查划价/检验执行建立患者组分页口径（见关联技能），医技划价病人列表是前端未跟进的残留。客户端为 Electron 壳（DF.HIS.Launcher.exe），低性能机器放大以上全部负担。

## 排查方法（附件是视频时）

- 视频帧差分（如 8 帧抽样、每 2.6s 一帧）定位像素变化集中区，区分左列表/右表格哪个是滚动主区（DFHIS-32925 实测右侧变化约为左侧 2 倍）。
- OCR 布局文案（tab 名、查询占位符、列头）归属到具体 .vue 组件，避免猜错页面；截图/视频先确认在住院还是门诊 tab（两者配置不同）。
- 代码结论必须落到运行时证据：真实门户 E2E（152 壳）+ 滚动性能前后对比（FPS/长任务），不能只靠代码阅读（DFHIS-32925 会话未做到此步，接手须补）。

## 横向滚动条拖动回弹（"抽抽"）双根因与修复口径（DFHIS-32925 再次打开，2026-11-27）

**场景**：医技划价执行项目表（住院 `zyHuaJiaMingXi4ZhiXingXm.vue`、门诊 `mzHuaJiaMingXi4ZhiXingXm.vue`，约 20 列含右侧固定 `操作` 列）及任何采用 `df-dx-table` + `dataField === 'action'` 列 + 横向滚动的 DevExtreme 表格，连续横向拖动滚动条时反复反向跳回（客户 2026-11-27 评论 `24607265` 录屏称"抽抽"）。

**错误做法**：
- 只把 `column-rendering-mode` 改为 `"standard"` 或盲调 CSS / `use-native`：199 现场 A/B 实测仅改列模式，连续拖动期间 `scrollLeft` 仍被反向写回 **4 次**。
- 只解绑 `df-dx-table` 的滚动重算监听却保留 ~20 列上的 `column-rendering-mode="virtual"`：199 现场 A/B 实测仍残余 **1 次 `+156px` 回弹**。
- 首轮修门诊卡顿时把门诊表照搬住院配成 `column-rendering-mode="virtual"`，未对横向连续拖动做运行期检测，导致住院/门诊两张表同时带回弹。

**正确做法（双根因协同修复，业务仓零改壳止血）**：
1. **主因（占 3/4 次回弹，每 300ms 触发）**：主壳 `df-web-main` 注入的 `df-dx-table`（`@df_scope/df-bui`）在首次 `contentReady` 的 `setTimeout` 中检测到含 `dataField === 'action'` 操作列后，绑定了 `scroll.on('scroll', this.updateDimensions)`（节流 300ms）。横向拖动期间每 300ms 调用 `dxDataGrid.updateDimensions()` → `rowsView._resizeCore()` → `_updateScrollable()` → `_updateHorizontalScrollPosition()` → `e.scrollTo({ x: this._scrollLeft })`，用滞后的 `_scrollLeft` 强制把 DOM `scrollLeft` 拉回（199 实测 `+126px ~ +298px`）。
   - **业务仓止血模式**（参考 `df-web-yijigl` `src/pages/yiJiHuaJia/utils/detachActionScrollUpdateDimensions.js`，`hotfix-DFHIS-32925` 提交 `2209a542`）：在 `@initialized="gridInitialized"` 中调用 `bindDetachActionScrollUpdateDimensions(e.component, () => this.$refs.<tableRef>)`——挂接 `gridInstance.on('contentReady', ...)`，于 `setTimeout(..., 0)`（排在 `df-dx-table` 首次 `contentReady` 的 `setTimeout` 绑定之后）执行 `scroll.off('scroll', tableRef.updateDimensions)`（**只精确解绑 `updateDimensions`，保留其余 scroll 监听**）；在 `beforeDestroy` 以及 `gridInitialized` 重建表格时调用返回的清理函数，移除 `contentReady` 监听并清空未触发 timer。
2. **次因（残余 1/4 次 `+156px` 回弹）**：仅约 20 列却启用 `column-rendering-mode="virtual"`（默认列分页 `columnPageSize: 5`），跨虚拟列页边界时触发 DevExtreme 列重算并回写 `scrollLeft`。
   - 住院 `zyHuaJiaMingXi4ZhiXingXm.vue` 与门诊 `mzHuaJiaMingXi4ZhiXingXm.vue` 同步将 `<DxScrolling>` 改为 `column-rendering-mode="standard"`，同时**保留纵向虚拟滚动**（住院 `:mode="scrollMode"`/`:row-rendering-mode="scrollMode"`、门诊 `mode="virtual"`/`:row-rendering-mode="'virtual'"`、`:use-native="true"`、`:preload-enabled="true"`）与右侧固定 `操作` 列。
3. **跨页可复用的运行时抓栈与 A/B 取证法**（`DFHIS-32925/trace_scroll_writes.js`）：
   - 劫持目标表格 `.dx-datagrid-rowsview .dx-scrollable-container` 的 `scrollLeft` 属性（`Object.defineProperty` 包装 `Element.prototype` 原生 descriptor，用 `ownDriver` 布尔标志区分自身驱动与外部 JS 写回），非自身写回时记录 `diff` 与 `new Error().stack`；从 `maxScroll` 连续步进向左拖动，统计 `nonZeroJsWrites`（`|diff| > 2`）与 `twitchJumps`（向左拖却正向跳变 `> 2px`）。
   - 同页按四组 A/B 拆解叠加根因（199 实测）：改前 `nonZeroCount=4` → 仅改 `standard` 仍 `4` → 仅解绑 `updateDimensions` 残余 `1`（`+156px`）→ 两项同时修复 `totalJsWrites=0, nonZeroCount=0`，且 `fixedActionVisible=true`。

**测试与证据边界**：
- 单测 `tests/unit/detachActionScrollUpdateDimensions.test.js`（已接入 `package.json` `test:unit`）：验证仅解除 `updateDimensions` 不误删其他监听、缺参安全返回 `false`、模拟 `df-dx-table` 异步 `contentReady`+`setTimeout` 绑定后的解绑时序、`dispose` 清理，以及住院/门诊两份模板同时保留纵向虚拟滚动 + `column-rendering-mode="standard"` + 接入解绑与销毁清理。
- 证据等级：源码（`detachActionScrollUpdateDimensions.js`、两份 `.vue`、`detachActionScrollUpdateDimensions.test.js`、`package.json`、`trace_scroll_writes.js`）与 `hotfix-DFHIS-32925` reflog `2209a542` 已直接核读；单测通过（Node 18 LTS）、生产构建与 199 路由拦截加载 21 个 `/apps/37/` 本地产物实测（门诊/住院 `nonZeroCount=0`、`scrollHandlers=0`、`udCalls=0`、`fixedActionVisible=true`）引自 `DFHIS-32925/{CONTINUITY,yunxiao_reopen_comment}.md`，待发版 199/测试环境后由开发测试线上复测。

## 固定列下主从表明细不随横向滚动（DFHIS-33496，新疆佳音医院，2026-12-09 已交付开发测试；首版经独立复审补 4 项加固）

事实来自该单 `delivery-comment.md` 与 `review-supplement-comment.md`（会话自述，评审没有读工位源码，也没有复跑）。

**场景**：门诊医技划价「执行项目」表（`#yijiHjMzTable`）同时开了右侧固定列「操作」（`fixed: true`）和展开药品明细的模板（`DxMasterDetail`，`#laiYuanYzMingXi`）。横向拖动滚动条时费用行左右移动，下面展开的药品文字原地不动。

**根因**：DevExtreme 22.1.9 在固定列模式下，把明细行内容只渲染在固定覆层 `.dx-datagrid-content-fixed` 里，这个覆层只同步纵向 `scrollTop`，不参与横向滚动；可滚动表里对应的位置只留占位。

**修法**（分支 `feature-DFHIS-33496`，首版提交 `f0e36bf2`、复审加固提交 `ad715508`，只改 `df-web-yijigl` 三个文件）：
- 新增 `src/pages/yiJiHuaJia/utils/syncMasterDetailHorizontalScroll.js`：在 `gridInitialized` 里随 `contentReady` 重绑，给 `.dx-datagrid-rowsview .dx-scrollable-container` 挂原生 `{ passive: true }` 的 `scroll` 监听，把 `scrollLeft` 写成 `.dx-datagrid-content-fixed` 上的 CSS 变量 `--yiji-detail-scroll-x`。只在值或容器变化时写；没有固定列时不写（否则二次位移）；纯纵向滚动不写；`beforeDestroy` 与表格重绘时解绑并复位。
- 明细模板外面包一层裁剪容器和一条轨道，轨道用 `transform: translate3d(var(--yiji-detail-scroll-x, 0px), 0, 0)` 跟随；条目加 `position: relative`，内容 `white-space: nowrap; flex-shrink: 0`。纵向虚拟滚动新渲染出来的明细行靠 CSS 变量即时继承当前偏移。
- 不向 DevExtreme 的 `dxScrollable` 注册 `updateDimensions`，也不回写 `scrollLeft`，保留上文 DFHIS-32925 的防回弹修复和右侧固定「操作」列。

**错误做法**：给固定覆层里的明细去注册滚动回调或回写 `scrollLeft`，会重新引入 DFHIS-32925 的回弹。

**首版漏掉、复审补上的 4 项（提交 `ad715508`，先红后绿）**：
1. **固定列穿模**：明细轨道跟随横向滚动后，药品文字会滑进左侧固定复选框列和右侧固定「操作」列下面。首版只断言了「位移 0px 误差」，没看固定列边界。加固：动态测量中间可滚动占位区（`.dx-pointer-events-none`）与首个可见明细单元格（跳过 `.no-lai-yuan-yz` 隐藏行）的边界，把左右裁剪量写成 `.dx-datagrid-content-fixed` 上的 CSS 变量 `--yiji-detail-clip-left` / `--yiji-detail-clip-right`；视口 `.lai-yuan-yz-ming-xi-viewport` 加左右内边距裁剪，轨道 `.lai-yuan-yz-ming-xi-scroll-track` 用负 `margin-left` 抵消偏移。Less 里写 `calc(0px - var(...))` 要用 `~'calc(...)'` 逃逸，构建后核对 CSS 里原样保留。199 实测裁剪视口为 `[360, 1229]`。
2. **DevExtreme 刷新会清空内联样式**：外部重置 `.dx-datagrid-content-fixed` 的 `style.cssText` 后偏移变量丢失。加固：`contentReady` 与尺寸变化触发同步时核对 DOM 实际值，被清空立即补回；原生 `scroll` 回调仍保持纯纵向滚动零写入。
3. **尺寸变化与卸载**：折叠左侧病人列表后可滚动宽度变了（`maxScroll 1285 → 985`），首版不会重算。加固：补 `ResizeObserver`（`window.resize` 兜底）；`gridInstance.on('disposing', cleanup)` 在 `changeShowTable()` 卸载时幂等释放全部监听与观察器；`gridInitialized` 补 `e.element` 兜底。
4. **边界实测清单**（199 本地构建产物 10 类全过，接手同类改动照此跑）：横向 `0/200/400/450/1285/0`、首行为隐藏行、清空样式后 `repaint()` 自愈、门诊与住院页签互切、折叠左栏、`changeShowTable()` 重建、125% 高 DPI、DFHIS-32925 的 60 步防回弹。

**兄弟入口**：住院划价 `zyHuaJiaMingXi4ZhiXingXm.vue` 没有 `DxMasterDetail`，历史病历 `jianChaZl.vue` 没有固定列，都没有这个问题；治疗系统共用同一组件，一起受益。三条发布线对应代码同源，15.3 和 SP20 只多一个 `:title`。

**证据边界**：单测、`eslint`、构建通过；全量 `yarn test:unit` 有一个基线既有失败 `menZhenJiZhangRenColumnConfig.test.cjs`（`this.ensureBuFeiColumn is not a function`），与本次改动无关。运行态在 199 用路由拦截换成本地构建产物实测，`scrollLeft` 六个点位上明细与费用行位移 0px 误差，纵向虚拟滚动加横向组合、60 步连续拖动（`scrollHandlers=0`、`updateDimensionsCalls=0`、`nonZeroJsWrites=0`）都通过。199 测试账号没有配置医技执行科室，页面数据是注入的脱敏示例；线上产物验收待发版后做。

## 接手状态与待决策

- DFHIS-33496（2026-12-09，明细不随横向滚动）：已推送 `df-web-yijigl` `feature-DFHIS-33496`（`f0e36bf2` 加复审加固 `ad715508`）并流转「开发测试」，只切自 `RC_2.16.1_250514`，未合 15.3／SP20，线上产物待发版后验收；固定列边界处的裁剪效果只见自述截图，未在真实门户复核。
- DFHIS-32925 2026-11-27 再次打开（横向滚动抽抽）：已推送 `df-web-yijigl` `hotfix-DFHIS-32925`（`2209a542`）并流转「开发测试」待发版复测。2026-10-27 首轮遗留的病人列表 `pageSize: 999` 真实分页、popover 单例化等深层性能议题仍待按需决策（见 `<yunxiao-workspace>/DFHIS-32925/`）。
- 修复约束：默认只改业务仓 df-web-yijigl；df-bui/df-web-main 组件库变更（如 `df-dx-table` `action` 列滚动重算改造或 `DfTippy` 懒实例化）需单列发布计划，非首选。不改变划价/执行业务语义与患者组身份保真口径。

## 关联技能

- DevExtreme 通用诊断与症状分流：`devextreme-diagnostics`。
- 前端嵌套滚动边界与 Windows 模拟滚动条口径：`dfhis-frontend-scroll-boundaries`。
- 医技划价「套餐」入口/套用与门诊住院页签串台：`dfhis-yiji-huajia-taocan`。
- 患者组分页契约与「禁止 999/9999 伪装全量」口径：`dfhis-yiji-patient-group-pagination`。
- df-dx-table 选中行操作按钮消失（不同主题）：`dfhis-dx-table-focused-operation`。
- keep-alive 切换后表格灰块（虚拟行骨架未重画，非性能）：`dfhis-devextreme-keepalive-mosaic`。
