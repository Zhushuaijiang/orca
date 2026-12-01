---
name: devextreme-diagnostics
description: 通用 DevExtreme/devextreme-vue/dxDataGrid/DxDateBox 诊断顺序。遇到表格灰块、虚拟滚动、keep-alive 重绘、右键菜单裁切、DateBox 空值、customizeText/deferRender 回调异常、focused-row 焦点、数据已变但表格不重绘时使用；先锁定真实控件版本、分支、输入和运行时证据，再按正文通用阶段取证与回归，不按症状猜修复。原“专用技能分流”目标多数已缺失，勿按旧分流表继续查找；现存关联入口与恢复条件见正文归档建议（2026-11-30）。
---

> 归档建议（2026-11-30 技能库整理）：本技能的“分流”职能已失效。阶段 1 分流表 8 个专项去向里有 7 个（`dfhis-devextreme-keepalive-mosaic`、`dfhis-devextreme-context-menu-clip`、`dfhis-devextreme-datebox-empty-value`、`dfhis-devextreme-render-callback-safety`、`dfhis-dx-table-focused-operation`、`dfhis-yiji-huajia-scroll-performance`、`dfhis-grid-row-watch-batch-stale-ui`），加上「维护规则」引用的 `dfhis-frontend-scroll-boundaries`，共 8 个技能已不在 `~/.agents/skills`（直接 Read 报文件不存在），范围内其余 28 个技能目录的 SKILL.md 清单也无命中；仍存在的去向只有 `dfhis-menzhenysz-frontend-map`、`dfhis-frontend-async-loading`、`dfhis-e2e-reuse`、`dfhis-ui-test-delivery`、`ui-spec-review`。阶段 0/2/3 的通用诊断顺序仍适用，可继续按「首选证据」列取证；上列缺失技能不必再查找。恢复这些专项技能、或把本技能改写为纯诊断顺序技能（并同步 description 里的“专用技能分流”）后，本提示可撤。未删除文件，未改正文。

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

## 维护规则

专项技能继续保存具体根因、代码位置和修复配方。本技能只维护通用诊断顺序与分流表；新增专项时补一行，不复制全文。若问题离开 DevExtreme，转普通 Vue 异步/滚动技能：`dfhis-frontend-async-loading`、`dfhis-frontend-scroll-boundaries`。
