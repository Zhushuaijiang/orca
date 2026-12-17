---
name: dfhis-grid-row-watch-batch-stale-ui
description: 诊断 DFHIS/HIS Vue 列表“数据已更新但界面不刷新、必须 F5 整页刷新才正常”的缺陷，尤其是提交医嘱/保存/执行后状态列仍显示旧值、全量重建数据源后表格停在上一次渲染。覆盖 DFHIS-32624 性能底座 @df_scope/df-utils 的 gridRowWatchBatch 行对象身份批处理、repaintRows 丢重绘、raf 多帧整表重绘修复，以及与请求缓存/loading 的区分。触发词：提交后状态不刷新、界面没更新但数据已变、F5 才正常、刷新页面才显示已提交、表格不重绘、gridRowWatchBatch、grid-row-watch-batch、DFHIS-32624、性能底座回归。
---

# gridRowWatchBatch 行重绘丢失：数据已变、界面不刷新

## 现象与判别

住院医生站提交医嘱成功、待提交弹窗已为空，但医嘱开立主列表的状态列仍显示“未提交”，按 F5 整页刷新后才变成“已提交”。同类表现：保存、执行、取消执行后列表某些单元格/状态不跟随，页面其他部分正常，且只有整页刷新能恢复。

**先分清是数据层还是渲染层：**

1. 看接口响应：刷新接口返回的 `yiZhuTjBz` 是否已是新值。
2. 在页面里直接读组件内存（`filteredTableData` / `yiZhuList`），确认组件数据是否已是新值。
3. 对比表格 DOM 的可见文本/行数。

接口新、组件数据新、DOM 仍旧 = 重绘层被丢弃，不是后端、不是请求缓存、不是 loading。此时不要再查 SQL、BFF 或服务端缓存。

## 根因（DFHIS-32624 性能底座）

2026-09-28 的提交 `29735c9ac`（DFHIS-32624《前端表格/Tab 性能底座》）引入 `@df_scope/df-utils` 的 `gridRowWatchBatch`。它把 DevExtreme 的行重绘按 **行对象身份** 批处理到 Vue 当前 scheduler flush：

```js
let pending = new Map()          // key = row 对象
function flush () {
  const current = controller.getVisibleRows()
  const positions = new Map()
  current.forEach((row, i) => positions.set(row, i))
  for (const [row, changesOnly] of pending) {
    const index = positions.get(row)
    if (index === undefined) continue   // 行对象已换 → 该行重绘永久丢弃
    ...
  }
}
```

列表全量重建时（`this.tableData = this.yiZhuList.map(...)`）行对象全部替换，而 flush 时 `pending` 里挂的仍是旧对象，`positions.get(row)` 取不到下标，重绘被静默跳过。**数据已经更新，界面停在上一次渲染**；F5 会重新初始化表格，所以看起来“刷新就好了”。

触发条件：该 watch 必须带 `deep: true` 和 `skipImmediate: true`（底座只拦截这种 watch），并且重绘请求发生在同一次数据重建的同一 flush 内。一次单行更新（`filterTableData`）不经过全量重建，通常不受影响。

## 常见错误做法

- 看到“刷新就好”先怀疑后端没落库或请求缓存，反复查 SQL/BFF/Redis；用组件内存探针一步就能排除。
- 只在 `$nextTick`、`setTimeout(0)` 或 `option('dataSource')` 重绑里重绘——控件数据源尚未更新完，重绘仍作用在旧行。
- 直接改 `@df_scope/df-utils` 共享底座，影响所有应用并牵动发布链路；优先在业务页面收口。

## 修复口径

在页面自己的全量数据装配完成后补一次**跨帧整表重绘**，不要改共享底座：

```js
formatTableData (row, isLastRow, isFetch) {
  this.tableData = this.yiZhuList.map(item => this.formatTableRow(item))
  this.filterTableData(row, isLastRow, isFetch)
  this.repaintGridAfterDataChange()
  return
},
repaintGridAfterDataChange () {
  const grid = this.gridComponent
  if (!grid || typeof grid.repaint !== 'function') return
  let frames = 0
  const repaint = () => {
    if (this._isDestroyed) return
    grid.repaint()
    if (++frames < 3) requestAnimationFrame(repaint)
  }
  requestAnimationFrame(repaint)
}
```

要点：

- **必须等控件内部数据源更新完成再重绘**。DevExtreme 数据源更新是异步的，`$nextTick`、`setTimeout(0)` 或重绑 `option('dataSource')` 仍会作用在旧行上，实测无效。
- 有效方案：`setTimeout(50)`、`requestAnimationFrame` 连续 3 帧、或轮询到可见行与目标数据一致。选 rAF 是因为弱 CPU 机型帧间隔更长、覆盖更充分。
- rAF 在后台标签页会暂停，但本场景用户正在当前页操作；仍要加 `_isDestroyed` 防止组件销毁后重绘。
- 修复落在业务页面（DFHIS-32860 为 `df-web-zhuyuanysz/src/pages/bingRenTabs/yiZhuKaiLi/components/kaiZhu-list/yiZhuList.vue`），不动后端、构建和共享契约。改 `@df_scope/df-utils` 会影响所有应用并牵动发布链路，除非确认要修底座。

## 验证

- 单测：`tests/unit/yiZhuKaiLi/yiZhuTiJiaoRepaint.spec.js` 4 项通过；**修复前其中 2 项失败**，这是测试确实覆盖缺陷的负向证据。
- 浏览器复现：先把可见行 `yiZhuTjBz` 置 0 并重建（必要时补一次 50ms 重绘让“未提交”真正渲染出来），再调用真实 `getListByBingRenZyId()`；断言接口返回全为 1、组件内存为 1，而 DOM 的“未提交”行数仍大于 0。修复后再跑同样流程，DOM 应变为 0。
- 不能只凭“接口返回正确”判定修复；必须同时看 DOM。
- 151 环境（`192.168.1.151:8015`）含该性能底座，可复现。可用脚本见 `dfhis-e2e-reuse/scripts/DFHIS-32860/e2e/repro-clean.cjs` 与 `verify-patched.cjs`。
- **验证边界**：DFHIS-32860 在 151 的对照验证是向已部署页面**注入等价补丁**，不是部署修复后的构建；复现路径是“构造未提交行 + 调用真实刷新接口”，不是完整的“开立新医嘱 → 点提交”UI 链路（151 的提交弹窗被 CA/插件链路阻塞）。不要把这条复现当成完整入口验收；部署修复构建后仍需走一次完整提交链路。

## 排除项：不要先怀疑请求缓存

`@df_scope/df-utils` 的 request 确有基于 URL pattern 的响应缓存（`sessionStorage.cacheSettings` 驱动，内存 + IndexedDB，`cacheKey = method_url_xiTongId?params&data`，`forceUpdate` 可绕过，名单来自 `gy_peizhixx` 的 `yingYongId=10 / fenZuId=API_CACHE / peiZhiId=ZHUYUANYSZ_10`）。但 152 默认名单不含医嘱列表接口；DFHIS-32860 最终根因是上面的重绘丢弃。遇到“刷新就好”先用组件内存探针区分，别直接把锅扣在缓存上。

## 关联

- `dfhis-yiji-jin-xian-xianshi`：另一条 DFHIS-32624 回归——`df-dx-table` 的 `repaintChangesOnly` 只看 `dataField`，状态格文案不是该字段时同样不刷新；那是单元格重绘比较口径问题，本技能是行对象身份批处理丢重绘。
- `dfhis-e2e-reuse`：DFHIS-32860 的复现/验证脚本与 frames[2]、双击姓名行坐标等入口口径。
- `dfhis-frontend-unit-test-guide`：rAF/定时器类前端单测的写法和基线。
- `dfhis-company-environment`：151/152 环境与 Jenkins 资料。

来源：DFHIS-32860（2026-10-22，岳西中医院病区医生站）。修复提交 `d0927ae23`（`hotfix-DFHIS-32860`）。

## 通用诊断入口

先按 `devextreme-diagnostics` 锁定控件、版本、输入和运行时证据；本技能只维护该专项根因与修复，不复制通用诊断流程。
