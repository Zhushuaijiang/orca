---
name: devextreme-diagnostics
description: 通用 DevExtreme/devextreme-vue/dxDataGrid/DxDateBox 诊断顺序。遇到表格灰块、虚拟滚动、keep-alive 重绘、右键菜单裁切、DateBox 空值、customizeText/deferRender 回调异常、focused-row 焦点、数据已变但表格不重绘时使用；先锁定真实控件版本、分支、输入和运行时证据，再按正文通用阶段取证与回归，不按症状猜修复。阶段 1 分流表的 8 个专项去向已不再作为顶层技能存在，2026-12-08 核对为已被领域母技能收编到 references/ 下（具体路径见正文归档建议），按症状定位时改查 `dfhis-domain-frontend-ui` / `dfhis-domain-yiji-jiancha` 索引，不要按旧技能名直接 Read 顶层路径。
---

> 归档建议（2026-11-30 首次标注，2026-12-08 复核更正）：本技能的”分流”职能已失效——阶段 1 分流表与「维护规则」引用的 8 个专项去向都已不再是 `~/.agents/skills` 下的顶层技能。**2026-11-30 的原标注写的是”已不在 ~/.agents/skills，不必再查找”，该结论现已过时**：P2 领域母技能收编后，这 8 个专项全部以 `references/` 文档形式保留，按症状定位时应改查下列母技能索引，而不是按旧技能名直接 Read 顶层路径：
>
> | 分流表 / 维护规则里的旧技能名 | 现存位置（2026-12-08 核对） |
> | --- | --- |
> | `dfhis-devextreme-keepalive-mosaic` | `dfhis-domain-frontend-ui/references/dfhis-devextreme-keepalive-mosaic.md` |
> | `dfhis-devextreme-context-menu-clip` | `dfhis-domain-frontend-ui/references/dfhis-devextreme-context-menu-clip.md` |
> | `dfhis-devextreme-datebox-empty-value` | `dfhis-domain-frontend-ui/references/dfhis-devextreme-datebox-empty-value.md` |
> | `dfhis-devextreme-render-callback-safety` | `dfhis-domain-frontend-ui/references/dfhis-devextreme-render-callback-safety/SKILL.md` |
> | `dfhis-dx-table-focused-operation` | `dfhis-domain-frontend-ui/references/dfhis-dx-table-focused-operation.md` |
> | `dfhis-grid-row-watch-batch-stale-ui` | `dfhis-domain-frontend-ui/references/dfhis-grid-row-watch-batch-stale-ui.md` |
> | `dfhis-frontend-scroll-boundaries` | `dfhis-domain-frontend-ui/references/dfhis-frontend-scroll-boundaries/SKILL.md` |
> | `dfhis-yiji-huajia-scroll-performance` | `dfhis-domain-yiji-jiancha/references/dfhis-yiji-huajia-scroll-performance.md` |
>
> 仍作为顶层技能存在的去向只有 `dfhis-e2e-reuse`、`dfhis-ui-test-delivery`、`ui-spec-review`。`dfhis-menzhenysz-frontend-map` 与 `dfhis-frontend-async-loading` 仅保留在 `dfhis-domain-frontend-ui/references/` 下，不再作为顶层技能存在（2026-12-09 更正原归档说明中的误述）。阶段 0/2/3 的通用诊断顺序仍适用，可继续按「首选证据」列取证。把本技能改写为纯诊断顺序技能（并同步 description 与分流表里的旧技能名）后，本提示可撤。未删除文件，除本提示与 description 外未改正文。

# DevExtreme 通用诊断与分流

本技能提供跨页面可复用的诊断顺序，不重复保存各专项修复代码。DFHIS 的 `df-dx-table`、BUI 和业务组件仍需先证明真实归属，但方法适用于其他 Vue/DevExtreme 页面。

## 阶段 0：确认对象

1. 记录页面、路由、组件和实际 npm 包版本；DevExtreme 与 devextreme-vue 版本不能靠经验写死。
2. 确认是原生 DevExtreme 控件、`df-dx-table`、其他封装表格还是普通 DOM 样式问题。
3. 读取触发分支条件和控件 options，不只读分支正文或搜索命中片段。
4. 保存第一个控制台异常、相关 options、数据源快照和真实输入对象；不要把后续异常当根因。

## 阶段 1：按症状选择证据

| 症状 | 首选证据 | 专项技能 |
| --- | --- | --- |
| keep-alive 返回灰块、虚拟滚动骨架、表头正常正文异常 | 滚动模式、挂载/重挂载、重绘调用、同条件 A/B 截图 | `dfhis-devextreme-keepalive-mosaic` |
| 右键菜单超出窗口、看不到/点不到末项 | 弹层矩形、视口矩形、滚动容器、overflow 计算样式 | `dfhis-devextreme-context-menu-clip` |
| DateBox 为空时选不上、日历不回填 | 绑定值实际类型、value-changed、控制台异常 | `dfhis-devextreme-datebox-empty-value` |
| customizeText/deferRender 后跨表串坏、固定列错位 | 回调实参契约、第一异常、执行顺序、同数据旧新对照 | `dfhis-devextreme-render-callback-safety` |
| 焦点行与详情不联动、新增行输入框未聚焦 | focused-row 事件、activeElement、固定列 DOM、异步挂载时序 | `dfhis-dx-table-focused-operation` |
| 横向滚动条拖动反复回弹/"抽抽"（`df-dx-table` action 列 + 列虚拟分页） | `scrollLeft` setter 抓栈、`scroll` 监听清单、列模式与解绑同页 A/B 对照 | `dfhis-yiji-huajia-scroll-performance` |
| 数据已更新但表格仍显示旧值、必须 F5 | 行对象身份、数据源重建、repaintRows/repaint、请求缓存对照 | `dfhis-grid-row-watch-batch-stale-ui` |
| 点击列头排序乱序（按 Unicode 码点）、`handleCellClick` 手工重排被覆盖或自定义排序需读取整行辅助字段（如拼音码 `shuRuMa1`） | 列配置 `calculateSortValue` / `sortingMethod`、`cellClick` 冲突分支与自动刷新保序状态 | `dfhis-menzhenysz-frontend-map`（「门诊/病区医生站病人列表姓名拼音码排序与 df-dx-table 列排序口径」节） |

## 阶段 2：最小复现与修复边界

- 先让同一脱敏输入在正常入口重现，再比较修复前后；静态源码命中和孤立公式测试不算运行时证据。
- 展示/判定异常先证明控件实际收到的值，再改字段、格式化或回调，禁止连续猜字段。
- 区分数据未更新、Vue 未重渲、DevExtreme 未重绘和 CSS 遮挡；它们需要不同验证。
- 修改 options 时核对封装层是否覆盖或重复注入，避免同时叠加互斥滚动/渲染配置。
- 样式问题用 DOM 几何判据，性能问题用帧率/耗时对照，事件问题用真实事件序列和焦点对象验收。

## 阶段 3：回归

至少覆盖原症状、同页兄弟控件、菜单切换/keep-alive、空数据与长数据、窄视口或模拟滚动条等相关条件。业务页面 E2E 和 UI 规范分别复用 `dfhis-e2e-reuse`、`dfhis-ui-test-delivery`、`ui-spec-review`，不要在本技能复制登录和截图脚本。

## 已知坑：筛选/收缩数据源后「全选」残留（标准 key 选择）

场景：`df-dx-table`/DxDataGrid 用标准 key 选择（`:deferred="false"`、`selectAllMode=allPages`），业务代码在筛选把 40 行收缩到 1 行后调 `await $table.selectAll()` 再读 `getSelectedRowsData()` 向外 emit 选中 ID（DFHIS-33419，`df-web-bui` 的住院病人列表组件；DevExtreme 22.1.8 真实 DataGrid 实测）。

- **错误做法**：在一个 `$nextTick` 里直接 `selectAll()` 并信任 `getSelectedRowsData()`；`onSelectionChanged` 里先 `emit('change')` 后 `emit('input')`；父组件回传的默认选中列表（`defaultBingRenList`）原样赋给 `selectedRowKeys`。
- **为什么会错（实测时序）**：数据源收缩时 DataController 异步重载，并在 `.always()` 里调 `selection.refresh()` 裁剪已移除的 key。`selectAll()` 落在重载完成前（实测 delay 0–28ms）→ 在旧 40 行上全选并返回全部 40 行；落在 `selection.refresh()` 的 `_lastLoadDeferred` pending 窗口（实测 30–60ms）→ 标准选择策略判定与上次请求合并并 `reject()` 该 deferred，**裁剪被永久中止**，`onSelectionChanged` 再不触发（added/removed 均为空），选中态永久停在 40 行。
- **正确做法**：不要靠 `selectAll()`/`getSelectedRowsData()` 实现「只保留可见行」；自己按当前可见数据（`filterTable`）裁剪 `selectedRowKeys`、表格勾选态、`checked` 与对外数据后再 emit，刷新、切换分组、恢复全量、连续快速筛选每条路径都裁剪；空结果时清空全部选中态并 emit 空数组；父组件回传的默认选中列表与可见行取交集，命中项不是第 0 项时不要把 `undefined` 传给会做 `Object.keys(row)` 的方法。
- **错误的替代修法**：把 `selectAll()` 换成 `selectRows(allVisibleKeys, false)` 仍不安全。清空筛选恢复 40 行、但数据源尚未重载完成时，实测它只选中 1 行。优先用 `$table.option('selectedRowKeys', keys)` 直接写入已按可见行裁剪的 key 集；空选择先 `clearSelection()`，再写空数组。该写法在收缩、空结果、恢复全量及 `delay=0..100ms` 的实测中均无失败。
- **事件顺序**：`onSelectionChanged` 必须**先 `input` 后 `change`**——父组件 `@change` 读的是 v-model 更新后的值，先发 `change` 会让它读到旧值（例如把空选择误判后转成 `['']`）。DevExtreme 不保证封装层的 emit 顺序，按父组件读取时机定。
- **验证**：用真实 DataGrid（40 条、`paging.enabled=false`）在「重载未完成」与「refresh pending」两类窗口各跑一次，并覆盖空结果及恢复全量；断言控件 key、组件 key、对外 emit 的 ID 集合均严格等于可见行。源码命中、纯函数测试或 mock 表格不算运行时证据。

证据等级：DFHIS-33419 修复前红测与修复后真实 DevExtreme 22.1.8 DataGrid 回归均已执行；部署后的页面验收仍需单独确认。

## 维护规则

专项技能继续保存具体根因、代码位置和修复配方。本技能只维护通用诊断顺序与分流表；新增专项时补一行，不复制全文。若问题离开 DevExtreme，转普通 Vue 异步/滚动技能：`dfhis-frontend-async-loading`、`dfhis-frontend-scroll-boundaries`。
