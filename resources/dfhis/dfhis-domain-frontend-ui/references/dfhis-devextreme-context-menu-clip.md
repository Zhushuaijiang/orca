---
name: dfhis-devextreme-context-menu-clip
description: 诊断或修复 DevExtreme（df-dx-table / dxDataGrid）右键菜单项过多时内容显示不全、被窗口底部裁切、没有滚动条的问题。触发词：右键菜单显示不全、右键菜单没有滚动条、菜单项看不到点不到、弹层被裁切、菜单超出窗口、dx-context-menu、dx-menu-items-container、context menu 无滚动、复制为出院带药/AI医嘱分析 看不到。含根因链、全局样式修法、隐藏空菜单组件陷阱与 E2E 几何判据。
---

# DevExtreme 右键菜单被窗口裁切（无滚动条）

来源：DFHIS-33209（2026-11-18，199 环境，df-web-zhuyuanysz 病区医生站医嘱列表）。菜单项随医嘱类型、权限与锚点插件增长到 20 项后，底部「复制为出院带药」「AI医嘱分析」落到弹层背景之外，看不到也点不到，且没有滚动条。

## 根因链（已按代码核实）

1. `yiZhuList.vue` 用 `<df-dx-table :generate-row-menu="generateRowMenu">`；`mixins/yiZhuDxTableColumnConfig.js` 的 `generateRowMenu(e)` 动态拼菜单项。
2. `df-dx-table`（web-bui/qiankun 注册）把 items 接到 DevExtreme DataGrid 的 `context-menu-preparing`，由 DevExtreme ContextMenu 渲染。
3. DevExtreme 22.1.9：`ui.context_menu.js` 的 overlay 选项只有 `height: "auto"` 与 `position.collision: "flipfit"`，`ui.overlay.js` 默认 `maxHeight: null`；`.dx-menu-items-container` 的 overflow 仍是 `visible`。
4. 结果：弹层矩形被 flipfit 压进视口（`menuRect.bottom < innerHeight`），但菜单项画到弹层背景外，被窗口底边裁掉；`scrollHeight > clientHeight` 却 `scrollTop` 恒为 0。

## 两个 DOM 陷阱（会浪费大量排查时间）

- `document.querySelector('.dx-context-menu')` 命中的是 grid 内部隐藏的空 context-menu 组件：class 仅 `dx-context-menu dx-has-context-menu dx-widget ...`，`itemCount=0`、高度 0、且在 `#micro-app` 内。真正显示的弹层 class 含 `dx-overlay-content dx-inner-overlay dx-context-menu dx-datagrid dx-menu-base`，父链是 `div.dx-overlay-wrapper` → `body`。
- 弹层挂在 **body 下，不在 `#micro-app` 内**；`devextreme-reset.less` 里既有的 `#micro-app .dx-context-menu ...` 前缀规则对它不生效，必须写无前缀的全局规则。

选取真正可见的弹层：

```js
const cands = [...document.querySelectorAll('.dx-context-menu, .dx-overlay-content')]
  .filter(el => el.querySelectorAll('.dx-menu-item').length > 0)
const el = cands.sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0]
```

## 修法（业务仓全局样式，单文件）

在 `src/assets/style/devextreme-reset.less` 顶层、`#micro-app` 块之外新增：

```less
/* 右键菜单弹层由 DevExtreme 挂到 body 下（不在 #micro-app 内），菜单项多时内容被弹层高度裁掉且无法滚动 */
.dx-context-menu .dx-menu-items-container {
  max-height: calc(100vh - 60px);
  overflow-y: auto;
}
```

- 不要改 node_modules，也不要升级 df-bui 版本：等于动构建/锁文件，属仓库红线。
- `100vh` 预留 60px，让 flipfit 有空间把弹层放进视口；菜单项少时 `max-height` 不生效，视觉与交互不变。
- 同一缺陷存在于 16.1 RC / SP20 / hnxx 三条发布线，按发布线分别同步。199 主发版线是 `release_2.15.3_250515`（见 `dfhis-company-environment` 的「本地15.3预发布环境」）。

## 验证判据（同一病人、同一行，修复前/后各一轮）

- 菜单项容器 `overflow-y`：`visible` → `auto`。
- 置底后 `scrollTop > 0`，最后一项 `getBoundingClientRect().bottom <= innerHeight`。
- 修复前签名：`menuRect.bottom < innerHeight` 而 `lastItem.bottom > innerHeight`，且 `scrollTop` 置底后仍为 0。
- 横向 `scrollWidth == clientWidth`，不引入横向滚动条。
- headless Chrome 使用覆盖式滚动条、不绘制轨道，不能作为「滚动条外观」证据；外观要在 Windows 客户端/真实浏览器确认，报告写明该未覆盖项。

## 199 复现栈（探针已归档）

- 门户 `http://192.168.199.101:8015`，`devDebug` 挂本地子应用：sessionStorage 写 `devDebug=test`、`df-web-zhuyuanysz=//127.0.0.1:8039`（入口一律写 `127.0.0.1`，不写 localhost）。
- `vue.config.js` 的 proxy 写死 `http://192.168.199.101:9000`（199 网关）；挂 152 会空数据。
- 系统「病区医生站」，科室「测试住院科室」，合成病人「测某某1」（72 条医嘱）；药品类医嘱行右键有 20 项菜单。视口用 1600x847，与缺陷截图一致。
- 探针：归档 `DFHIS-33209/e2e/probe-ctx-menu.cjs`（登录/选病区/开病人/右键/采集几何与滚动，结果写 result.json）。

## 关联技能

- E2E 登录、灰度挂载与判假阴性：`dfhis-e2e-reuse`
- 病区医生站医嘱列表业务链：`dfhis-yizhu-kaili`
- 199 环境与发布线：`dfhis-company-environment`
- 相关但不同根因：下拉/浮层被**祖先** `overflow:hidden` 裁剪（裁剪者是祖先进而影响绝对定位浮层），见 `dfhis-vte-system` 的时机下拉节；本例裁剪者是弹层自身高度与窗口底边。

## 通用诊断入口

先按 `devextreme-diagnostics` 锁定控件、版本、输入和运行时证据；本技能只维护该专项根因与修复，不复制通用诊断流程。
