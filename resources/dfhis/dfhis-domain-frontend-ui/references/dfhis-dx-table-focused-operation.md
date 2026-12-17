---
name: dfhis-dx-table-focused-operation
description: 诊断或修改 DFHIS df-dx-table/DevExtreme 表格焦点问题：键盘上下键只移动高亮而右侧详情不联动、选中行操作按钮被遮罩，或手术费用新增行后收费项目真实输入框未获焦点。触发词：focused-row-changed、焦点行键盘导航、新增行焦点、收费项目输入焦点、手术费用录入、addEnd、document.activeElement、固定列更多菜单。
---

# df-dx-table 焦点行：键盘导航不联动与操作按钮不显示

来源：DFHIS-32588。主数据检查项目、检验项目选中行后，左侧固定列里的「⋮」菜单消失。

## 口径

- 页面在 `df-web-zhushujugl`（`/yiZhuZiDian/jianChaXm`、`/yiZhuZiDian/jianYanXm`），操作列是 `df-dx-table` 的 `fixed: true` + `df-button-list`。
- 绘制样式在 `df-web-bui` 的 `src/styles/bui/dx-table.scss`，由基础设置壳引入。不要只改两个页面。
- 根因：选中/悬停单元格的 `::after` 使用 `mix-blend-mode: multiply` 且 `z-index: 1`，盖住固定列里 `transform: rotate(90deg)` 的操作图标。现场描述的首行、奇数行是选中行；偶数聚焦行同样受影响。
- 修复：遮罩去掉混合模式，`z-index: 0`；`.dx-template-wrapper`、`.df-button-list`、`.df-button`、图标保持 `z-index: 1`。

## 验收

选中第 1 行、偶数行、奇数行和斑马纹行，操作菜单都保持可见，颜色仍是按钮蓝，不被选中高亮改写。样式随 `df-web-bui` 发布进壳后才在主数据页面生效。

## 键盘上下键只移动高亮，右侧详情不联动（DFHIS-32969）

来源：DFHIS-32969【新疆佳音】检验检查结果浏览，页面在 `df-web-zhuyuanysz` `src/pages/jianYanJianChaJieGuoLiuLang/`（左表 `components/JianYanTable.vue`＝DxTreeList、`JianChaTable.vue`＝df-dx-table 封装 DxDataGrid，右侧 Detail 组件随 `currentRow` 响应）。注意云效「所属系统」字段误写成门急诊医生站，实为病区医生站——归属用路由源码裁决（`xiTongRoute.js` 的 `/jianYanJianChaJieGuoLiuLang` 只在 zhuyuanysz）。

- 症状：鼠标点击左列表行，右侧详情正常跟随；键盘 ↑/↓ 只移动高亮行，右侧不动。
- 根因：`focusedRowEnabled=true` 的 DxDataGrid/DxTreeList，键盘导航只触发 `focused-row-changed`，**不触发 `row-click`**；页面只挂 `@row-click` → 父组件 `currentRow` 不更新。
- 修法：列表组件内加 `@focused-row-changed` 处理，`e.row?.data` 存在时 `this.$emit('row-click', e.row.data)`——复用既有联动链、父组件零改动；鼠标点击时两事件都发但幂等。判定逻辑抽纯函数（如 `resolveFocusedRowData`）配 jest 单测。终版提交 `fb66e4867`（feature-DFHIS-32969，基线 RC_2.16.1_250514）。
- `df-dx-table`（`@df_scope/df-ui`）内部 `v-on="gridListeners"` 把 listeners 透传给 DxDataGrid，模板直接写 `@focused-row-changed` 即可达；zhuyuanysz 仓内既有先例十余处（`yiZhuList`、`FuHeDialog`、`liCiBaDlg` 等）。同类"左表+右详情"键盘不联动，先 grep `focused-row-changed` 找同仓先例再动手，不要发明新事件链。

## 手术费用新增行：编辑单元格激活不等于输入框获焦

来源：2026-11-03 `df-web-shoumagl` 手术费用录入，归档 `evidence/testing-report.md` 与 `evidence/final-acceptance.md`。前两轮 Jest 及构建虽通过，151 主壳加载分支资产后真实焦点仍落在 DIV；最终用前后版本浏览器焦点事件对照确认：input 曾获焦，编辑器根 DIV 随后延迟夺焦。修订后 151 主壳点击底部“新增”，200ms 和 2200ms 后焦点均在真实 input 且可直接键入；模拟未保存行的物理回车也能新增并聚焦第二行。最终 Jest 36/36、生产构建通过，特性分支已推送；真实收费项目选择、完整业务校验和发布后资产仍待验。迟到夺焦的取证、修复和验证口径以 [Safe UI execution](../dfhis-ui-test-delivery/references/ui-execution.md#devextreme-新增行编辑器的迟到夺焦) 为准。

1. **场景**：底部“新增”、上一行回车、行尾“新增”应让新行“收费项目”的内部输入框立即可输入。**错误做法**：只断言 `addRow`、`grid.editCell`、编辑器 `focus()` 被调用，或只见新行与输入框挂载，就宣布焦点通过；首次 input 获焦也可能被稍后的根 DIV 夺走。**正确做法**：在真实主壳挂载本分支资产，检查 `document.activeElement` 在短暂和稳定等待后均为新行内部 input，直接键入并核对搜索请求；分别覆盖三个新增入口，未实测的入口和真实项目选择单列待验。组件桩单测和构建只作补充。
2. **场景**：新增请求在等待异步取时钟期间切换患者并重新执行 `initData`，旧任务应失效，新上下文仍可新增。**错误做法**：只递增 `newRowFocusToken` 使旧聚焦失效，却保留旧请求设下的 `addEnd = false`；旧请求迟到返回后，新患者点击“新增”也无行。**正确做法**：在 `initData` 重置上下文时同时恢复新增资格（本案为 `addEnd = true`），测试悬置旧请求→切换并调用真实 `initData`→放行旧请求→再次新增，断言只产生新上下文的一行。该回归曾 12/13 通过、修复后 13/13 通过；页面跨患者竞态未实测，勿将单测结果表述为页面已验收。
3. **场景**：初次编辑器聚焦后，真实页面的编辑器根 DIV 在一帧检查之后再次聚焦，夺走 input 焦点。**错误做法**：桩把编辑器 `$el` 直接设为 input，或只模拟 `grid.editCell` 下一帧 `cell.focus()`，据此宣布修好。**正确做法**：记录原生 `focus()` 与捕获阶段 `focusin` 的顺序，区分单元格和编辑器根节点；按实际组件结构模拟延迟夺焦，并在真实主壳复测稳定焦点与键入。修订只在当前行、患者和手术上下文仍有效且用户未离开编辑器时恢复 input 焦点；详见上方 Safe UI execution 指针。

## 通用诊断入口

先按 `devextreme-diagnostics` 锁定控件、版本、输入和运行时证据；本技能只维护该专项根因与修复，不复制通用诊断流程。
