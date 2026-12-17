---
name: dfhis-frontend-scroll-boundaries
description: >-
  诊断、修改或评审 DFHIS/HIS Vue、qiankun、keep-alive 页面中的嵌套滚动边界、scrollIntoView 祖先联动、鼠标无法回顶、点击锚点才恢复、全局容器选择器串页、表格/列表底部末行或底部分页栏与横向滚动条被裁切（flex 高度链 min-height:auto 抬底、筛选区加条件或折行后 height: calc(100% - Npx) 写死扣减溢出、df-search-bar + df-ptr + df-pagination 高度分配、DevExtreme 表格高度不随容器）、DevExtreme 表格滚动条存在但拖不动/滚轮不滚（Windows 模拟滚动条）、面板右侧常驻空滚动槽、宽窗口 Chrome overlay 滚动条平时不显示（能滚但用户以为滚不动）、CSS Grid 行 minmax(0,1fr) 被子面板 min-height 在窄屏撑出视口等问题时使用。触发词：calc(100% - 70px)、分页栏不可见、滚动条消失、min-height: 0、flex 高度链、筛选区改多行、yiZhuXm.vue。虚拟滚动滚动回弹/弹回顶部、scrollHeight 骤缩、固定 rowHeight 估算、overflow-anchor、编辑浮窗悬空、拖列宽跳行、DFHIS-33478、发版前在真实门户做基线/修复 A/B（只回填子应用静态包）。2026-11-27 已并入原 dfhis-frontend-flex-height-chain，为其唯一正本。
---

# DFHIS 前端滚动边界

用于页面同时存在业务滚动容器与主应用壳滚动容器时，判断真正的滚动所有者，并限制程序化定位的副作用。

## 先确认滚动所有权

- 用路由、微前端注册和组件 import 确认真实页面仓库；壳仓库出现滚动条不等于它拥有业务行为。
- 从目标模块向上检查每个祖先的 `overflow/overflow-y`、`scrollTop`、`scrollHeight/clientHeight`，至少区分业务页容器和 qiankun `.main-view-item`。
- 在 keep-alive、多患者或多 Tab 页面中，不用 `document.querySelector('.container')` 之类全局选择器决定滚动对象；优先使用当前组件 `ref` 或由当前页面根节点限定查询范围。

## 根因规则

`Element.scrollIntoView()` 可能滚动所有可滚动祖先，而不只滚动最近的业务容器。若业务内层已到自己的 `scrollTop=0`，但壳层仍有偏移，鼠标继续向上滚动就可能无法恢复被壳层裁掉的页面顶部；再次点击锚点看似“修好”，通常只是又触发了一次祖先滚动。

事故证据：DFHIS-32164 中，组套导入诊断、检查治疗或处方后统一调用 `scrollIntoView(true)`；门诊病历内层 `.container` 与主应用 `.main-view-item` 都可滚动，造成“套完组套后鼠标滑不到最顶，点右侧导航恢复”。

## 修复原则

- 若证据确认业务页容器是滚动所有者，只修改该容器：

  ```js
  const top = container.scrollTop +
    target.getBoundingClientRect().top -
    container.getBoundingClientRect().top
  container.scrollTop = Math.max(0, top)
  ```

- 保留既有自动定位目标和锚点交互，不用“一律跳回顶部”掩盖问题。
- 不默认清零壳层或所有祖先；只有页面所有权与验收明确要求时才触碰外层状态。
- 动态 DOM 更新仍应沿用当前可信的 `$nextTick`/异步完成点；不要用额外长延时替代滚动边界修复。
- 若页面实际只有单一滚动容器，或问题来自高度、`overflow`、遮罩/锁滚动，则按事实修复，不机械套用容器内定位方案。

## 验证门禁

- 聚焦单测覆盖：向下定位、已有滚动量、回顶归零、空目标安全退出、外层滚动值不被修改。
- 在真实壳 + 目标本地子应用中记录内外层数值：定位到下部后内层应变化、外层保持预期；鼠标滚轮回顶后业务顶部可见。
- 对组套、保存、收费等写场景，只有获得明确授权的测试患者和清理方案后才执行；否则记录安全跳过，并用统一调用链和单测补足代码证据，交由 QA 在专用患者上补验。
- 使用 `dfhis-ui-test-delivery` 生成隔离浏览器、截图、JUnit 和网络证据；构建与仓库运行时门禁由 `his-workflow-harness` 执行。

## 虚拟滚动按固定行高估算 + 单元格换行撑高 → scrollHeight 骤缩回弹（DFHIS-33478，2026-12-09）

场景：自研虚拟滚动表格按固定 `rowHeight`（如 30px）估算总高、起始行与占位行，而单元格允许换行（`white-space: pre-wrap` 等）把单行撑到数百像素。

错误做法：继续用固定行高算 `getVisibleData` / 底部占位高 / `scrollToRow` 偏移；只调 buffer 或加 `overflow-y: scroll`；回退上游「整格换行」样式。

症状链：滚到中段时提前卸载已撑高的行并换成固定高度占位行 → 容器 `scrollHeight` 瞬间缩水数百像素 → 浏览器把 `scrollTop` 钳回较小值并再次触发 `scroll` → 重挂首行，表现为「滚不动、反复弹回顶部、大幅跳行」；每页行数少（15/20 条）时整表高度接近视口，最易卡死。

正确做法：

- 用稀疏实测行高缓存（只存测量过的行）替代固定行高；总行数不超过可视窗口时全量渲染不裁剪。
- 由同一个 `visibleRange` 原子派生 `visibleData` / `offsetY` / 底部占位高 / 总高，避免各算各的；卸载行前先批量只读测量真实 DOM 行高。
- 容器加 `overflow-anchor: none`；占位行 `td` 用 `line-height: 0; font-size: 0; min-height: 0`，消除浏览器滚动锚点与占位行高度误差。
- 缓存失效要分场景：窗口**只有宽度变化**才清缓存，纯改高度只刷新可见行数；列宽拖拽进行中不逐帧清缓存，`stopResize` 时统一结算并按 `offsetY` 差值补偿 `scrollTop`；仅当前行编辑（总行数不变）时只重测可见行、保留离屏缓存，防止编辑后跳动。
- 回归判据：修复前后对比 `scrollHeight` 是否恒定、`scrollTop` 是否被钳回（合成数据 15 / 20 / 200 条每页各一组）；合成数据只覆盖纯滚动，联动场景与发版前真实门户 A/B 见下方「发版前在真实门户做基线/修复 A/B」。

### 独立评审返工点（DFHIS-33478 首版 2 P1 + 3 P2，追补提交 `092df3ccd` 后终审 PASS）

首版只验证了「纯滚动不抖」，漏了与虚拟窗口联动的其他交互。以后改这类自研虚拟滚动，交付前逐项自查。证据等级：行为描述取自工单 `delivery-comment-r2.txt` 自述，下列标识符已在工单工位源码 `NursingRecordTable.vue` 中核对，运行时效果未由评审复验。

- **浮动编辑器跟随/关闭（P1）**：错误做法是用「起始行是否变化」（`startChanged`）门控 `handleScroll` 里的编辑器定位——小页数免裁剪、或在超高行内部滚动时起始行不变，浮窗悬空错位也不关闭。正确做法：编辑器打开态下每次 `scroll` 都经节流（`updatePositionRAF`）同步 `rect` 或越界关闭；对 `height >= viewportHeight` 的超高单元格按局部重叠判出界，防微滚误关。
- **中部操作跳行与逐帧双次重排（P1）**：末尾 `push` 新增/复制、中部增删子行不能整表清行高缓存。用 `reconcileVirtualRowHeights` 按前缀快照增量清理，保留未变前缀的离屏缓存；同长度整页换源仍全清旧缓存。
- **顶部回滚锚点补偿条件（P2）**：用 `startIndex > 0` 而不是 `visibleRange.start > 0` 判定可补偿（首行未测超高时会闪跳）；`measureRenderedRows` 发现容器宽度变化时不再累加 `aboveDelta`（防双重偏移）；清缓存时同步复位 `_pendingMeasureAnchor`。
- **`scrollToRow` / `focusAndEdit` 对齐阈值（P2/P3）**：与 `handleScroll` 用同一超高行阈值 `>= viewportHeight`，并按目标行高动态收窄 `effectiveBottomMargin`，否则出现「底边露头却不滚」的夹缝；推进虚拟窗口后单次 `$nextTick` 二次对齐，同时检查 `offsetTop` 与目标行自身高度变化，并用序号（`_scrollToRowSeq`）丢弃过期回调。
- **贴底延迟写（P3）**：`offsetDelta > 0` 且贴近底部时直接写 `scrollTop` 会被旧的 `maxScrollTop` 钳制；改经 `pendingScrollTop`（`Number.isFinite` 守卫）在 DOM patch 后补写。

**发布状态（2026-12-09）**：`feature-DFHIS-33478` 两条提交已压成 1 条 `9b28355d6` 合入 `RC_2.16.1_250514`（目标线 Jest 12 套件 281/281、构建通过）；客户现场线 `release_2.15.3_SP20_261013`（广丰区人民医院）与 `release_2.15.3_250515` **未合**（`merge-tree` 预检 0 冲突，等医院排期决定）。152 线上部署的是 16.1 线合并前的包（`03e0b97a5`），含修复的包尚未经 Jenkins 发布；**发版前的真实门户 A/B 已完成**（见下节），仍待办的是发版后的线上包回归——真实保存链路，以及与该表共用 `NursingRecordTable` 的批量页 `piLiang.vue`、底部历史 tab。

### 发版前在真实门户做基线/修复 A/B（DFHIS-33478，152 门户，2026-12-09）

场景：线上包还是旧版，需要「线上现状确实复现 + 修复包确实生效」两侧证据，又不能等发版、不能写库。

错误做法：

- 只用合成数据跑单测或本地 Chrome 对比就报修复完成——合成数据只证明了「纯滚动不抖」，真实门户的真实模板（35 列）和长病情一上来才暴露联动场景。
- 回填了本地包却不证明它被加载：壳有缓存或回填路径没命中时，测的仍是线上旧包，结论是假通过。
- 靠「测试时小心不点保存」保证零写库。

正确做法（同一脚本两个模式、同一套用例各跑一遍）：

- **基线模式**不换任何资源，直接测线上包，并读线上 `config.json` 的分支与提交号给基线定版本；**修复模式**只用 `context.route` 把目标子应用的入口和静态资源（本例 `/apps/12` 下 `js/css/img/images/fonts`、`config.json`、`favicon.ico`）按本地目标线 `dist` 同源回填，登录、壳、全部 `/api` 仍走真实门户。
- **先证明修复包已加载**：记录被回填的本地资源名，断言入口 `js/app.*` 与含修复的 chunk 都在其中，否则直接抛错结束。chunk 文件名带内容哈希，换一次构建就变，复用脚本时按当次 `dist` 的实际文件名更新。
- **零写库靠路由兜底**：非 GET 且路径名命中保存/作废/删除/签名类接口的请求一律 `abort` 并记入清单，报告里清单长度必须为 0。
- **长文本数据用受控夹具**：只拦截列表查询接口（`getProcessedHuLiJlNew`，POST 查询）返回脱敏的合成长文本，并按请求的 `pageSize` / `pageIndex` / `showLastPage` 切片，让分页和虚拟滚动走真实路径；夹具只在合成数据用例期间打开，最后用线上真实数据、零拦截做只读冒烟。
- 用例表和自测结果评论：实测写在「备注」列，基线与修复两组现象并列；评论按 `df-testcase-template` 的 700px HTML 表＋附件永久地址内嵌截图发（本例评论 `24908510`，5 张实景图）。

结果：基线 9 项只过 3 项——`15/页` 回弹 5 次、表格高度 2934px 塌到 661px 后卡死；`20/页` 回弹 6 次且整表空白；`200/页` 第 0 行被提前卸载、`scrollToRow(199)` 脱靶、到不了底部；容器 `overflow-anchor` 为 `auto`。修复组 9/9 通过，`overflow-anchor: none`，零页面异常、零写库。

真实门户才补出来的联动场景（以后改这类自研虚拟滚动，自测用例至少带上）：

1. 全新加载大页数（中间的高行从未被测量）后**直接跳到底部，再慢速向上滚**穿过未测量的高行：锚点补偿平稳，不出空白帧、不来回跳。
2. 滚到中部后**缩放视口，并真实拖拽列宽分隔条**（`.column-resizer`）让行高重排，再继续滚动：行高随列宽重测，不抖不空白。
3. 点行内「新增」生成**内存草稿行（不保存）**，在浮动编辑器里输入多行使行高增长；把编辑器滚出容器时它要自动关闭、不悬空——即使起始行序号没变；随后 `scrollToRow` 远/中/近三档都要落进视口。
4. 开启多行病情滚到中部后取消勾选：表格不空白，滚动位置合法。
5. 样式与占位核对：容器 `overflow-anchor` 为 `none`，占位高度与 `offsetY` 一致。

证据边界：通过数（基线 3/9、修复组 9/9）与 `overflowAnchor` 取值由技能评审在工单 `evidence/portal-16.1-verify/{baseline,fixed}/result.json` 的 `pass` 字段逐条数出，路由兜底与加载断言在 `e2e/verify-16.1-portal.cjs` 核过源码；各用例内部的滚动数值取自工单 `testcases/testcases.md` 与 CONTINUITY 自述，评审未重跑。发版后的线上包回归、SP20／15.3 合并未做。

## flex 高度链：表格组件 min-height:auto 抬底裁切

表格组件（df-fast-table / df-dx-table 等）作为 `flex-direction:column` 容器的直接子项占剩余空间（`flex:1` 或弹性高度）但没有显式 `min-height:0` 时，表格会被抬高到容器全高以上：底部（末行 + 横向滚动条）超出可视区被裁切，内部滚动条滚到底仍看不到末行。症状表现为「列表最后一行显示不出来」，与数据、分页无关。

机制：flex 子项 `min-height` 默认 `auto`，下限取内容高度与 specified size 建议的较大者；组件库包级 CSS（如 `.df-fast-table { height:100% }`）给出指定高度时，建议 = 包含块全高，`flex-shrink` 失效，表格被抬到容器全高。即使业务模板没写 height，包默认值也足以触发。

三个已证实的陷阱：

- 只加 `flex:1` 不加 `min-height:0` 是不完整修复。同页先例：DFHIS-31431（2026-07）给病区护士站条码打印「已打印」页补过 flex:1，DFHIS-33034（2026-11-04，海宁皮城康复医院）同页仍裁切（末行下溢 38px），须再补 `min-height:0`（commit da1ee6dc）。
- 死选择器会静默移除高度约束：业务 CSS 写 `.lists .block .inner .table` 而模板实为 `.lists > .inner > .table`（无 `.block`），规则永不匹配，表格高度全由包默认 `height:100%` 决定，同样触发（退单重打/病理条码打印页实据）。改样式前先在 DevTools 逐条确认业务高度规则真实命中。
- 空数据不复现：无行时 flex 子项不超界，测量看似完全正常（152 已部署版空表时表格根高恰好等于剩余空间）。必须造 30+ 行数据、滚动到底，验证末行底边 + 横向滚动条完整可见；并加测低分辨率（1366×768）——筛选区换行变高使剩余空间变小，缺陷更易暴露。

修复口径：给表格元素本身（或其直接包裹层）补 `min-height:0`；确认不受影响的兄弟子页不动。修复前后度量并留档：表格根 bounding box、scrollTop 上限、末行底边与视口比较。

### 列表页写死 `calc(100% - Npx)` 扣减导致分页与滚动条被挤出（DFHIS-33340，2026-11-27 并入原 `dfhis-frontend-flex-height-chain`）

- **场景**：列表页为「筛选栏 `df-search-bar` + 列表 `.df-ptr`（内含 `<dx-data-grid>`）+ 分页 `.df-pagination`」，筛选区增行或中小屏折行后，原写死的 `:style="height:calc(100% - 70px)"` 合计超 `100%`，将横向滚动条与分页栏挤出视口（实例：`df-web-zhushujugl` `src/pages/yiZhuZiDian/yiZhuXm.vue`，DFHIS-33340，`hotfix-DFHIS-33340` 基于 `origin/RC_2.16.1_250514`；注：为工单 `PRD_AND_CODE_ANALYSIS.md` 自述，199 发版后复验未回传）。
- **错误做法**：把 `70px` 改成 `130px`（换分辨率或再加条件仍溢出）；或仅用 `querySelector('.df-pagination')` 非空/`yarn build` 通过判定分页正常（DOM 存在不等于在视口内可见）。
- **正确做法**：整条纵向链改 flex 拿剩余高度——外层容器 `display:flex; flex-direction:column; overflow:hidden` → 内容区与 `.df-ptr` 逐层 `flex:1; min-height:0; display:flex; flex-direction:column; overflow:hidden`（移除写死的 `calc(100% - Npx)`）→ 用 `flex:1; min-height:0; overflow:hidden` 包裹层包住 `<dx-data-grid height="100%">` 使其拿到精确剩余高度并渲染纵/横滚动条 → 分页栏、详情面板、底部导入栏设 `flex-shrink:0`（顺带将非标准 `<row>` 改为 `<df-row>`）。
- **验证与评审**：模板静态单测（如 `tests/yiZhuZiDian/yiZhuXmLayout.test.js`）断言无写死扣减高度且关键容器带 flex + `min-height:0`；真实页面在标准与中小分辨率各量一次几何（`.df-pagination` `bottom <= viewportHeight` 且 `dx-data-grid` 存在可滚动容器）。评审 diff 出现新增筛选条件或 `calc(100% - Npx)` 时同步核查列表容器高度来源。

## DevExtreme 表格滚动条"在但没效果"（Windows 模拟滚动条）

现象：表格有滚动条外观，但滑块拖不动、鼠标滚轮也不滚内容。根因是 DevExtreme 22.2.15 的 `scrolling.useNative` 默认 `"auto"`，Windows 桌面端判定 `support.nativeScrolling=false`，走自绘模拟滚动条（`dx-scrollable-simulated`）；虚拟滚动下桌面端 `scrollByContent=support.touch=false`，滚轮同样不驱动内容。

修法：页签模板的 `<DxScrolling>` 补 `:use-native="true"`，得到 `dx-scrollable-native`。只补这一个属性：曾经为修"切换菜单灰条"一并删掉的 `render-async`/`row-rendering-mode`/`column-rendering-mode`/`preload-enabled` 不要加回（灰条修复见 `dfhis-devextreme-keepalive-mosaic`）。

**回归修复要按提交影响面全量枚举，不能只修截图里那一处。** DFHIS-29516 曾在一个页签补过 `use-native`；DFHIS-32624（`7ff4a701`）为修灰条把这 5 个属性从 6 个导入页签整体删除，形成批量回归。首次交付只按客户截图修了检验/检查两页签，客户重开时补一句"医嘱滚动条也不能使用"——同一提交波及的其余页签（医嘱、护理记录、体征记录、输血记录）必须一起修。做法：`git show <回归提交> --stat` + 逐文件确认后，把同机制站点一次补齐，再在单测里对全部站点断言。

注意区分两种"边上的滚动条"：
- 表格滚动条 → 上面的 `use-native`。
- 侧栏/面板容器自身 `overflow-y:scroll` 造成的常驻空滚动槽（内容不溢出也显示一条）→ 改 `overflow-y:auto` + `scrollbar-width:none` + `-ms-overflow-style:none` + `::-webkit-scrollbar{display:none}`；滚动能力保留，视觉槽消除。
- 这条隐藏规则**必须写进 scoped 块**（DFHIS-33154，2026-11-23 合入三线前自审抓出）：df-his 前端不少 SFC 同时有 `<style scoped>` 和第二个不带 scoped 的 `<style>`，写在后者里的 class 规则是全局的。`hu-li-ji-lu-dan/dialog/xinZeng.vue` 非 scoped 块的 `.left-panel{…}` 加上隐藏声明后，会连带隐藏 `hu-li-ji-lu-dan-table/dialog/xinZeng.vue`（表格式护理记录单弹窗）等同名 class 的滚动条。做法：加声明前 `git grep -n 'class="left-panel"'` 查全仓使用方；只作用于本组件的声明放 scoped 块；单测按 `compiler.parseComponent(source).styles.filter(s => s.scoped)` 取块，并加「非 scoped 块不得含该声明」的守卫；运行期用「同文档先后打开两个弹窗」场景验证，Chrome 加 `--disable-features=OverlayScrollbar` 让滚动条占位有判别力（约 10px，隐藏为 0）。

## 取证：macOS 上没有 Windows 模拟滚动条时

- 对照组：以 `useNative=false` 挂载表格（等价 Windows 的 auto 判定），确认 DOM 出现 `dx-scrollable-simulated` 且滚轮后 `scrollTop` 恒为 0、首行不变；修复组 `useNative=true` 应出现 `dx-scrollable-native` 且 `scrollTop` 变化。
- **同一实例上运行期 A/B 是可行的，且比"两次挂载"更省事（2026-11-19 DFHIS-33154 重开实证，纠正旧结论）**：早期记的"运行期改 `useNative` 不会重建模拟滚动条、必须挂载时决定"只对**点路径**写法成立。整对象更新会重建滚动策略：

  ```js
  // grid 祖先链上找 vm.$_instance（持有 getDataSource 的那个 DevExtreme 实例）
  vm.$_instance.option('scrolling', { mode: 'virtual', useNative: false }) // -> dx-scrollable-simulated
  vm.$_instance.option('scrolling', { mode: 'virtual', useNative: true })  // -> dx-scrollable-native
  ```

  实测同一张医嘱表：切 false 后 `simulated:true`、滚轮 4×600 后 `scrollTop` 仍 0、首行不变；切回 true 后 `simulated:false`、`scrollTop=2400`、首行改变。**必须整对象传 `scrolling`（带上 `mode`）**，只写 `option('scrolling.useNative', …)` 不足以触发重建。这样 macOS 一台机器就能在同一页面同时取到"复现客户现象"和"修复生效"两侧证据，不必造两个挂载分支。
- 条数少的页签要先制造真实溢出（运行期把 `.dx-datagrid` 高度压到 150px 之类）再滚，否则 `clientHeight==scrollHeight`，测不出效果。强制溢出只是取证手段，不是代码改动。
- 面板边槽用 `getComputedStyle(panel).overflowY/'scrollbar-width'` + `offsetWidth-clientWidth`（原生槽宽）判定。
- DevExtreme 复选框选择列：点 `.dx-data-row` 不会选中，须对 `.dx-command-select .dx-checkbox` 派发 click；弹层内按钮 `locator.click` 常报 not visible，用 `dispatchEvent('click')` 兜底。挂载在 iframe/子应用里的组件若不在面板祖先链上，沿 `parentElement` 找不到 Vue 实例，改为全文档扫描 `el.__vue__` 按特征字段定位。

## 关联技能

- `dfhis-ui-test-delivery`：真实壳与本地子应用的只读 UI 证据。
- `his-workflow-harness`：Node/Yarn 选择、测试与构建。
- `ui-spec-review`：静态 UI 规范扫描；它不能替代滚动运行时证据。
- `dfhis-devextreme-keepalive-mosaic`：切换菜单后表格正文灰块/马赛克。那是 DevExtreme 虚拟行骨架没重画，不是滚动容器归属。
- `dfhis-yiji-huajia-scroll-performance`：`df-dx-table` 含 `action` 操作列叠加 `column-rendering-mode="virtual"` 导致的横向滚动条拖动反复回弹（"抽抽"）双根因、解绑模式与 `scrollLeft` setter 抓栈法。
