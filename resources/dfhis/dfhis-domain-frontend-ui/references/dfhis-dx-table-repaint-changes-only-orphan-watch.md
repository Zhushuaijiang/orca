---
name: dfhis-dx-table-repaint-changes-only-orphan-watch
description: df-dx-table／DevExtreme 开 repaint-changes-only 且设 key-expr 时，同 key 换对象或原地改旧对象会让界面不刷新或卡旧值（换药后「*单位」空白、取消成组无反应）的机理、判据与修法；含同行换药／清空药品保持行对象引用原地 $set（resetTableRowInPlace）、清空分支不 resolve 致调用方 await 挂起、按 key 单行重绘兜底（repaintTableRowByKey／getRowIndexByKey）、onUpdate 逐键 $set 写回、已保存医嘱行（dtoState 为 UnChange）同行换药须保留原 dtoState 流转、费用明细批号效期与辅药医嘱号一并清、直接改表格原行对象的写点（keepPendingPinCi 补丁键）逐键 $set、每个提前返回的分支先单行重绘、换药取药属性抛错后的回滚须原地恢复原药并重绘（不能删行再表尾补行）、真实界面清空药品传入空对象 {} 时按药品价格 ID 判空、合入发布线后用该线合并副本的 dist 挂 199 壳按线实测、取消成组（setUnGrp）须前置整组门禁（查看态、已收费／已发药、退费负行、数据来源、规定病种、非本人禁编、共享处方只读）、取消成组后离院带药按拆组后归属同步防跨组串染、3 行组拆出主药后辅药升主须统一组号、repaintUngroupedRows 的 rAF 取消与销毁守卫、成组／取消成组改动先列组形态矩阵与门禁矩阵、DFHIS-33572 的同处方／独立处方整表深拷贝孤儿化新行与慢加载选药快照＋按 yiZhuId 请求代次防旧请求回写
---

# df-dx-table 开 `repaint-changes-only` 后同 key 换对象：行监听孤儿化与旧快照污染

来源：DFHIS-33521、DFHIS-33522（2026-12-10，199 测试环境门诊医生站西成药处方）。两单同日、同组件（`df-web-menzhenysz` `cmpXiChengCfNewTemp`，表上开了 `:repaint-changes-only="true"` 与 `key-expr="yiZhuId"`），是同一条机理的两种表现。DFHIS-33572（2026-12-14）进一步证实：同处方／独立处方等联动也会经整表深拷贝孤儿化末尾新行，且慢加载共享选药态会叠加竞态。

## 场景

- DFHIS-33521：处方同行换药（含连续换药、清空后重选）后，`*单位`、`*天数`、发药 `单位`、`注射数`、品名／规格空白或滞留上一药；连换到浓氯化钠时模板列也滞留旧药。
- DFHIS-33522：西成药点「取消成组」无任何反应，成组标识不消失、无提示。

## 机理（两单 CONTINUITY 自述，行号按 `release_2.15.3_250515`）

1. `df-dx-table` 对 `dataList` 是**浅监听**，只认数组引用变化。
2. DevExtreme `esm/ui/grid_core/ui.grid_core.rows.js` 的 `_afterRowPrepared`（该线 `:218-233`）只在 `<tr>` 初建时对**当时那个行对象**挂监听。之后换药／清空（`cmpXiChengCfNewTemp.vue:3333-3364`）用 `splice` 换入同 `yiZhuId` 的新对象，DOM 行仍绑在旧对象上 ⇒ 新对象的值改了界面不动（行监听孤儿化）。
3. 虚拟滚动 + `repaint-changes-only` 下，若**先原地改旧对象再深拷贝**，DevExtreme 的旧快照已被一并改掉、差量为空 ⇒ 没有模板插槽的纯文本列（成组／辅药标识）卡在旧值。
4. 叠加项：`keepPendingPinCi`（DFHIS-32784 频次待选保护）提前返回，没走 `displayChengZuBz` 换数组。

## 错误做法

- 关掉 `:repaint-changes-only="true"`：会推翻 DFHIS-26006 留观大处方的性能优化，大处方整表卡顿回归；也不要为此去改 `@df_scope/df-bui` / `@df_scope/df-utils` 共享底座（牵动全部微应用发版与依赖升级），也不要只在方法尾部补一次 `repaintRows` 而不保引用（监听仍挂在旧对象上，后续改剂量/单位/天数仍会漏刷新）。
- 丢弃 `displayChengZuBz(multipleSelection)` 返回的新数组、不重新赋 `this.tableData`（33522 旧 `setUnGrp`）；勾选为空时静默跳过、不提示。
- 单行改写时用 `splice(rowIndex, 1)` + `splice(rowIndex, 0, newData)` 换入同 key 的新对象，然后指望表格自动重绘（33521 旧写法）。
- 清空药品分支直接 `return`、不 `resolve`，调用方的 `await` 一直挂着（33521 旧写法）。
- 换药只覆盖新药有的字段，旧药的剂量／单位／批号效期／候选单位留在行上，新药缺项时串用旧值。
- 先改旧对象、后深拷贝。
- 原地重置行时把 `dtoState` 一并冲成新增态，已保存医嘱行（`dtoState=UnChange`）同行换药后状态流转丢失。
- 用 `Object.assign(row, patch)` 往表格原行对象上补新键（如 `keepPendingPinCi` 的 `pinCiPending`、`invalidPinCiId`），新键不是响应式。
- 只清行头上的批号／效期，漏了费用明细 `dtoMzYiZhuFyList` 里的批号／效期。
- 改完行数据又提前返回的分支（无 `jiaGeId` 早退）返回前不重绘。
- 换药改成「原地清空、再取新药属性」之后，异常分支还沿用旧写法：`catch` 里 `tableData.splice(curRowIndex, 1)` 删行，再 `addTableDataRow()` 在表尾补一行。原地重置已经把原药清掉，取药属性或后续步骤一抛错，医生原来那行药就没了、录入位置还跳到表尾（33521 评审条目 P0-1；续修提交 `0370caee` 的工位 `:3852-3883` 仍是这个写法）。
- 单测只用 `null` 这类空值模拟「清空药品」。真实界面清空走 `onVirtualYpMcValueChange('')`，传进来的是**空对象 `{}`**，按对象真值判空会把它当成选了药（33521 评审条目 P1-1；续修前单测的入参由用例标题的改动推断）。
- 只修「不重绘」这一个症状，没把「成组」一侧原有的业务门禁对齐到「取消成组」，也没枚举部分取消后的组形态（33522 首版）。独立评审打回 3 项 P0、6 项 P1，见「正确做法 B」的门禁清单与组形态矩阵。首版单测 13 例全绿仍漏这些，是因为用例只覆盖了「顺利取消」的路径。

## 正确做法（按触发路径分两路，两单都已落地；共同点是都显式按 key 调单行 `repaintRows`）

**A. 单行业务改写（同行换药、清空后重选）：保持行对象引用、原地写键，不要换同 key 的新对象**（33521 落地形态；行号按 `release_2.15.3_250515` + 续修提交 `0370caee`，评审已直读工位源码、未复跑；「抛错后原地恢复」一条只落在 16.1 线，见「证据边界」）

- 封装 `resetTableRowInPlace(rowIndex, nextRow)`：拿 `tableData[rowIndex]` 这个旧对象，先 `$delete` 掉 `nextRow` 里没有的键（保留 `__index`），再逐键 `this.$set(existingRow, prop, nextRow[prop])`，最后补回 `__index`，返回的仍是旧对象（`cmpXiChengCfNewTemp.vue:3887-3918`）。无 `$set`／`$delete` 时降级为直接赋值／`delete`。
- 清空分支改完后必须 `resolve(false)` 再返回（`:3344-3348`）。
- 清空分支按**有没有药品价格 ID** 判空：`!ypMcValue || !ypMcValue.JIAGEID`（`:3333`），空对象 `{}` 与 `null` 都走清空；单测的清空用例两种入参都要有（33521 的 16.1 线实测 T4）。
- 换药前把旧药的 `daYinJl`、`yiCiJl`、`jiLiangDwCombItem` 及剂量单位／剂量／体积／发药数量／发药单位／金额／批号效期等显式清零或置空；新药无候选单位时置空列表（`:3409-3423`）。
- **费用明细里的批号／效期也要清**：`dtoMzYiZhuFyList` 逐条置空（`:3424-3431`）。只清行头时，缺批号的新药会串用旧药费用明细上的批号／效期。
- **原地重置后行上的 `dtoState` 不能信**：原地重置换进去的是新增态的新行（`getNewRowData()`）。已保存医嘱行（`dtoState=UnChange`）同行换药时，换药前先存 `const rowDtoState = row.dtoState`（`:3432`），收尾回写 `row.dtoState = rowDtoState` 再走 `changeRowDtoState`（`:3827-3829`），状态才是 UnChange → Update。
- 单元格编辑回写 `onUpdate` 改为 `this.$set(data, prop, values[prop])` 逐键写（`cmpXiChengCfNewDxTableMixins.js:1763-1783`），Vue 2 新增属性才有响应式。
- **凡是直接改表格原行对象的写点都要逐键 `$set`**：`keepPendingPinCi` 把补丁键写回行上时，须 `Object.keys(pendingPatch).forEach(prop => this.$set(row, prop, pendingPatch[prop]))`，无 `$set` 时才降级 `Object.assign`（`cmpXiChengCfNewTemp.vue:3938-3945`）。
- **取新药属性抛错时要原地恢复**：换药前留下原行快照；`catch` 里按 key 找回同一行，把快照写回原对象（引用不变），再按 key 重绘该行。判据是抛错后该行仍显示换药前的药、行引用不变、接着再换药正常。验收写法：把取药属性的方法临时换成抛错函数（`StepOfGetYaoPinSxXxbyJiaGeId`）再换药，对比抛错前后的行引用、DOM 与表格值（33521 的 16.1 线实测 T5；修法代码评审未直读，按实测结果推断）。

**B. 整表重建（成组／取消成组返回新数组、外部 `cloneDeep` 后重新赋 `tableData`）：先深拷贝、再改新对象、换数组引用**（33522 落地形态；行号按 15.3 合并副本＝Review 补强提交 `8de662a7`，评审已直读、未复跑）

- 见机理 3：先改旧对象，DevExtreme 手里的旧快照被一并改掉，差量为空。公共方法 `setUnGrp`（`mengZhenCommonHelper.js:9704` 起）先 `cloneDeep(this.tableData)` 得 `workingTable`，只改副本，最后 `this.tableData = this.displayChengZuBz(workingTable)` 换引用；组件同名方法（`cmpXiChengCfNewTemp.vue:4080-4163`）调它拿到新数组后，**按 `yiZhuId` 重新映射到替换后的新行引用**再做后续同步与重绘，不能继续拿勾选时的旧对象。
- **取消成组的门禁要按「整组」判，不能只按「勾选行」判**。公共方法里的顺序：
  1. 查看态（`isChaKan`）直接拦，返回 `false`。
  2. 空勾选提示「请先勾选要取消成组的医嘱！」；勾选行全是未成组行提示「所选医嘱未成组，无需取消成组！」。
  3. 勾选行里已有已收费／已发药（`faYaoBz` 为 1 的数值或字符串形态，收费标志同）⇒ 拦截。
  4. **前置整组校验**：把被选中成组行所属的**全部同组成员**并入校验范围，其中任一行已收费／已发药，或属于受限行（数量为负的退费负行、`shuJuLy` 非空且不在 11／12／13／15 的非允许数据来源、`isNoSameGuiDingBz` 判定的不同规定病种、`isFeiBenRenYiZhuEditForbidden` 判定的非本人禁编）⇒ 整组拦截。只按勾选行判时，3 行组里辅药已收费、医生只勾主药点取消，会留下没有主药的残组（P0-2）。
  5. 16.1 线另有共享处方只读门禁（`isGongXiangYiZhu`）：拦截返回 `false`，且不清空勾选。
  6. 所有拦截都返回 `false`；调用方（操作列按钮、`cmpChuFangNew`）只在返回值不是 `false` 时清空勾选。操作列按钮的 `disabled` 与点击口径要对齐，拦截时不许顺手清勾选。
- **离院带药约束按拆组后的真实归属同步**（P0-1）：组件方法把受影响行按拆组后的组号分组，剩余多行的组整组调 `syncLiYuanDyForGroup`，已成独立行的只对自身 `liYuanDyBz` 为 1 的行单独同步。对全部受影响行无差别同步，会把混选的普通成组、无关独立行串染成离院带药。
- **组形态矩阵**（每个格子一个用例，33522 补强后单测 17 例）：
  - 2 行组：全选整组；仅勾辅药（从整表找回原主药，恢复给药方式并清主药残留括号）。
  - 3 行组：仅勾主药（剩余辅药升主，**升主行的 `yiZhuId` 作组号**，其余辅药同步注射数与 `dtoState`，P1-3）；仅勾中间辅药（它独立，主药＋另一辅药保持 2 行成组）；勾全部辅药（各自恢复给药方式，原主药清孤立括号）。
  - 混选：离院带药成组＋普通成组＋无关独立行（后两者不得被串染、不被误刷）；全选里夹着未成组行（只改成组行）；多个西成药页签只有一个有勾选（不误弹空勾选警告，全空只提示 1 次，P1-1）。
- **升主／独立时连带字段**：给药方式对象（`geiYaoFsValue` 里的 `GEIYAOFSID`／`GEIYAOFSMC`／`GEIYAOFSLX`）、滴速单位 `diSuDw`、执行科室 `geiYaoFsZxKsId`／`geiYaoFsZxKsMc`／`geiYaoFsZxKsValue` 要从原主药带回（P1-2）；给药方式类型为 15 的强制皮试药不得被清零，原主药手工改过的给药方式要保留（P1-4）。
- **`yiZhuId` 归一成字符串再比**：数字与字符串混型、空 `yiZhuId`（新行）按引用下标匹配，别用全等；`chengZuBz`、`geiYaoFsLx`、`dtoState` 的数值与字符串形态都要认（P1-5）。
- **`dtoState`**：新建态（数值与 `'New'` 字符串）和删除态（数值与 `'Delete'`）取消成组后不改成 Update，只有其余状态才标 Update。
- **重绘调度 `repaintUngroupedRows`**（`cmpXiChengCfNewTemp.vue:4034-4076`，P1-6）：先取消上一次还没执行的 `requestAnimationFrame`、用递增序号让旧回调失效；执行前判 `_isDestroyed`／`_inactive`；拿得到 `getRowIndexByKey` 时只 `repaintRows(可见行号)`，视口外的行不追加整表 `refresh`（虚拟滚动滚到时按最新 `tableData` 渲染）；拿不到才降级 `refresh(true)`；`beforeDestroy` 清掉挂起的帧。重绘键只传**本次实际受影响**的行（勾选的成组行＋其同组成员），不要把无关独立行带进去。

**方法：改成组／取消成组这类组结构操作前，先列两张矩阵**——组形态矩阵（见上）与门禁矩阵（查看态、已收费／已发药、退费负行、数据来源、规定病种、非本人禁编、共享处方只读），逐格对用例；「成组」一侧已有的门禁，取消一侧要逐条对齐。

**两路都要的兜底：按 key 显式重绘该行**（`repaintTableRowByKey`，`cmpXiChengCfNewTemp.vue:3920-3930`）

- 取实例（`dxTableRefInstance` 或 `$refs.dxTableRef.getInstance()`），`getRowIndexByKey(yiZhuId)` 得到可见行号且 ≥ 0 才 `repaintRows([行号])`；两个方法不存在就静默返回。
- 33521 的四个调用点：清空后（`:3346`）、无 `jiaGeId` 早退前（`:3559`）、频次待选分支聚焦剂量前（`:3836`）、正常路径 `onUpdate` 之后聚焦下一格前（`:3843`）。规律是**每个改过行数据又提前返回的分支，返回前都重绘一次**。33522 是在 `$nextTick` + `requestAnimationFrame` 里调（`repaintUngroupedRows`）；33521 探针 T2b 手动 `grid.repaintRows([rowIdx])` 后全列立即恢复。
- A、B 方向相反但不矛盾：A 坏在「`<tr>` 监听的是旧对象，新对象改了没人管」，B 坏在「新旧两份对象被改成一样，差量为空」。判断口诀：只动一行且拿得到旧对象走 A，整表换新数组走 B。
- 兜底不能省的原因（评审按机理推断，非实测）：行对象被外部 `cloneDeep` 整体换过之后，原地写的是新数组里的对象，旧 `<tr>` 监听的仍是更早那份，只能靠按 key 重绘。33521 交付说明把这条写成「兼顾外部 `cloneDeep` 重建 `tableData` 后的兜底刷新」，单测「外部 `cloneDeep` 重建 `tableData` 后再换药」覆盖该分支。
- 33522 已合 16.1 时保留了 16.1 独有的 `isGongXiangYiZhu` 守卫（该线 S5 实测拦截后不清勾选）。同单发现 16.1 的成组方法 `setGrpYz`（约 `:9981`）在性能优化提交后同样去掉了 `cloneDeep` 与 `tableData` 回赋，即「成组」方向可能有同类不刷新问题；该单只写了「合线时一并评估」，是否已修无记录，未核。
- 往 `release_2.15.3_SP20_261013` 移植时，两单都要按各自的线内提交清单带齐（见「证据边界」的移植提示），不要只挑首版。

## DFHIS-33572 增补：同处方联动与慢加载选药

**场景**：成组输液后，或执行设置同处方／独立处方／取消同处方后，在末尾空行选药、改剂量，Vue 内存值正确而纯文本列为空；弱网下新增行、清空共享选药值或同一行快速重叠选药，还会出现行被清空、旧请求覆盖新药、Promise 不结算。

**错误做法**：
- 只改少数字段却 `cloneDeep(this.tableData)` 重建全表；被换的不只是勾选行，末尾空行的对象身份也被替换，后续编辑仍拿着旧行。
- `handleYpMcChange` 跨多个 `await` 反复读共享 `this.ypMcValue`，且没有同一代次判定；旧请求返回后照常回写、切焦点，异常时还可能回滚较新的选择。
- 只修选药主路径，漏掉 `onUpdate` 下 `keepPendingPinCi` 等提前返回路径；参数 Promise 缺 `catch(reject)` 或业务提前返回漏 `resolve(false)`。

**正确做法**：
- `setIndependentPrescription`、`setCancelSamePrescription`、`setSamePrescription` 这类只改处方标记的路径直接更新现有行，再执行既有分组展示归一；按本次受影响的 `yiZhuId` 集合调 `repaintTableRowsByKeys`。不要为「保险」无差别深拷贝整表；`setUnGrp` 这类确需旧快照隔离的整表重建仍按正确做法 B 保留。
- `onUpdate` 在逐键 `$set` 后统一按 key 单行重绘，并保留 `options.repaint === false` 的调用方去重出口，覆盖所有编辑提前返回路径。
- 在选药入口把当次药品值立即深拷贝为局部快照，虚拟下拉、字典选择、批量字典选择都显式传入；旧三参调用保留共享值回退。后续全部使用局部快照，禁止跨 `await` 再读共享选药态。
- 同行按 `yiZhuId` 维护递增请求代次；每次异步恢复及 `catch` 都先确认仍是当前代次，过期请求不得改行、单位下拉、焦点或回滚新选择。异步后重新按 `yiZhuId` 找当前行下标，不能长期缓存旧下标。
- 所有提前退出都明确 `resolve(false)`；参数加载 Promise 补 `catch(reject)`。同行换药还要同步清空旧药给药科室的 ID／名称／值对象，避免新药残留旧科室。

**独立复审续修（`2b8e3edd`，取代只看首版的验收口径）**：

- `getLiveRowIndex()` 用 `findIndex` 按 `yiZhuId` 重找原行，原行已被删除或数据源重绑时会返回 `-1`。`isCurrentRequest()` 必须同时检查未销毁、全局 epoch、同行请求序号以及「原来在表内的行现在仍存在」；删除、聚焦、异常回滚前都要再核。错误做法是只按缓存下标 `splice`——`-1` 会误删当前末行，也就是相邻医嘱。嵌套的 `handleGeiYaoFsMcChange` 也要接收同一个 `isCurrentRequest` 并在自身 `await` 后复查，不能只在最外层挡旧响应。
- `StepOfJiLiangFsCl` 及同类 `new Promise(async ...)` 不能只给某个参数请求补 `.catch`。按 `dfhis-frontend-async-loading` 的通用口径，把 executor 整段包进 `try/catch -> reject(err)`，外层才能进入恢复快照并 `resolve(false)` 的收尾；本单回归用 `getCanShuList` 拒绝证明内层正常 reject、外层不悬挂，而不是把 async executor 反模式当成已消除。
- 单位获取顺序为空时先取有效转换单位，再回退有效剂量单位，并同步最小单位；同处方受影响行在 `$nextTick` 后按 key 集合重绘，`null` 下标与销毁态直接跳过。复审测试专门覆盖慢加载期原行被删、给药方式异步期发生新选药、参数失败恢复原行，不能用首版“同行连续换药通过”替代这些反例。

## 排障判据

- **Vue 内存值对、DOM 不对**，且只出现在同行换药／同 key 替换之后 ⇒ 先怀疑本条；在控制台对实例调 `repaintRows([行号])`，一调即好即可坐实。
- 录屏里带模板的列（药房／品名／规格）和聚焦中的剂量输入浮层正常、纯数据列全空 ⇒ 同上。
- 空行首次选药正常、同行换药才坏 ⇒ 不是字典缺 `jiLiangDw`、不是规格双单位解析失败（33521 已用 199 实测 T1／T3 证伪）。
- 已保存医嘱行同行换药后状态不对 ⇒ 对照新测断言：行引用不变、`dtoState` 由 UnChange 变 Update、单行重绘被调用（只有单测覆盖，现场症状未见实证）。
- 换药时接口报错后，原来那行药消失、光标跳到表尾最后一行 ⇒ `catch` 还在删行补行，对照「正确做法 A」的「抛错后原地恢复」。
- 取消成组后某组只剩辅药（成组括号里给药方式是「辅药」却没有主药）⇒ 门禁只按勾选行判了，没做前置整组校验（33522 评审条目 P0-2）。
- 取消成组后没被勾选的普通医嘱也变成了离院带药（或无关行被刷新）⇒ 离院带药同步对全部受影响行无差别执行，对照「正确做法 B」的按拆组后归属同步（P0-1）。
- 3 行组只取消主药后，剩余两行仍挂着已不存在的主药医嘱号 ⇒ 升主时没用升主行的 `yiZhuId` 统一组号（P1-3）。
- 16.1 线上共享处方点取消成组，提示了只读但勾选被清空、或控制台报行聚焦事件错误 ⇒ 拦截分支没有 `return false` 就走了清空勾选（P0-3）。
- 连续快速点两次取消成组，后一次的整表刷新把前一次的单行重绘冲掉，或页签切走后仍报已销毁实例 ⇒ 对照 `repaintUngroupedRows` 的帧取消与销毁守卫（P1-6）。

## 合线后按目标线实测（33521 先例）

- 目标线还没部署到 199（199 跑的是 `release_2.15.3_250515`）时，把**该线隔离合并副本**构建出的 `dist` 按相对路径回源到 199 真壳的 `/apps/04/**`，只读跑同一组换药实验；环境地址用环境变量切换（脚本默认 152，本单设 199）。
- 结果 JSON 里的 `localAssetHits` 必须大于 0（本单 72，含 46 个 JS），为 0 说明跑的还是线上旧包。本地文件路径要限制在 `dist` 目录内，按扩展名给 `Content-Type`。
- 这只证明该线前端包在 199 后端上的交互；199 后端不是 16.1，不算 16.1 整栈验证。
- 结果里的页面报错 `不存在名称为'AppActivated'的事件监听` 由门户壳的 `app.*.js` 抛出，不是子应用报错。

## 199 只读探针的两个坑（33521）

- 全院病人列表常只取到 1 条，且打开后是查看态（`isChaKan: true`、虚拟单元格里没有输入框），键入不会发生；只能在内存里直接调组件方法做换药实验。
- 监听药品属性响应时，正则要按实际报文路径写（`/api/ykf-jichuyw/yaoKuFangYwCx/getListYaoPinSxXxbyJiaGeId`）；写成 `/getYaoPinSxXx/i` 会恒空。

## 证据边界

- 33522 已交付并合入 16.1 与 15.3（2026-12-10）：`feature-DFHIS-33522` 首版 `7848906a`（工位 reflog 第 3 行，本地 15:08）＋独立评审补强 `8de662a7`（第 4 行，本地 15:42；3 项 P0＝离院带药跨组串染、同组部分已收费／已发药前置整组拦截、查看态／退费负行／非允许来源／不同规定病种／非本人禁编／16.1 共享处方只读门禁，6 项 P1＝多页签提示、连带字段同步、3 行组升主统一组号、强制皮试药与手工给药方式保留、`yiZhuId` 混型、重绘调度的取消与销毁守卫）。16.1（`RC_2.16.1_250514`）`0a22b9454..e715ffe81`，15.3（`release_2.15.3_250515`）`711d2cf67..2e9cb16b8`，各 2 条 `cherry-pick -x`，钉钉已发；评审与合线评论 `24945116`、15.3 合线评论 `24946038`；`客户端变更` 三个分支均已登记。首版该单自述：新测先红（0/11）后绿 13/13，连同相邻套件 51/51，199 真门户＋本地 dist 回源 A/B 7/7；15.3 线回归 55/55（新测 17/17）；16.1 线 105/105（新测 17/17，含 `gongXiangYuanWei` 与 33521 的 `xcyDrugReplaceUnitSync`）。`release_2.15.3_SP20_261013` 未合。真实处方保存落库与重开患者回显复测仍待部署后做。红绿数字、构建、`ls-remote` 回读均为该单自述，评审未复跑。
- 33522 的 16.1 运行态验证是该单自述：`e2e/verify-151-16.1-ab.cjs` 产出 `evidence/ab-16.1-runtime-result.json`（`localAssetHits=59`），S1 空选提示、S2 仅勾辅药、S3 全选整组即时重绘、S4 混选离院带药零串染、S5 共享处方只读拦截不清勾选（`selectedCount=2`）通过。评审只读到该结果件的 `environment`（199 门户）与 `branch`（`RC_2.16.1_250514`）两个键——脚本文件名带 151、结果件环境是 199，是否按环境变量切换未核；16.1 的真壳在 151（`192.168.1.151:8015/apps/04/config.json` 报 `RC_2.16.1_250514` @ `960ac1ab`，该单自述）。
- 33522 记录刷新不完整：`delivery-comment.md` 仍是首版（单提交 `7848906a`、13/13＋16/16＋22/22＝51/51），仍写「后续若同步合入 16.1 请注意保留守卫」；PRD §8.1 标题也仍写「基于最终提交 `7848906a`」，只有 §8.3 与 `CONTINUITY.md` 更新到补强提交与两条发布线。复核评论 `24945116` 原文未归档到工单目录，9 项评审条目取自 `CONTINUITY.md:42` 的一句话列举与补强后单测的用例标题（P0-1／P0-2／P0-3／P1-1／P1-3／P1-4／P1-5／P1-6 共 8 个带编号，P1-2 未在标题里编号、按用例 1 的断言文字「同步 geiYaoFsValue/diSuDw/执行科室」认定）。
- 33522 15.3 合并副本未清理，仍在工单目录 `DFHIS-33522/his-release-merge/15.3/web/df-web-menzhenysz`：`.git/logs/HEAD` 记 clone 与两条 `cherry-pick`（本地 16:13:58～59，集成分支 `merge/20261210-153/df-web-menzhenysz`）。16.1 合并副本是否还在未核。
- 33521 已交付（2026-12-10）：`feature-DFHIS-33521` 首版提交 `0027193ee`（工位 reflog 第 3 行，本地 15:21），续修提交 `0370caee`（工位 reflog 第 4 行，本地 15:38）；基线 `release_2.15.3_250515` `2b03300a9`；原仓 `origin/feature-DFHIS-33521` 跟踪引用＝`0370caee`（评审读本地引用所得，未 `ls-remote`）。交付评论 `24944567`，状态「开发测试」，交接 userId `665ffde22067c6f595f49ef1`。首版该单自述：新测 7 项先红（7/7 失败）后绿，连同 5 个处方回归套件共 103/103；`yarn build` 与 `yarn build:new` 通过；199 真壳挂本地 `dist` 的可编辑态 A/B（基线 `rowRefKept=false`，修复后 `=true`，连续换药、清空重选、`*单位` 下拉手选均同步）。未做处方落库保存。
- 33521 已合 16.1（`RC_2.16.1_250514`）：`f4645b9c3..0a22b9454`，共 3 条提交 `a294b38b1`、`3cbcfe609`、`0a22b9454`；评审与合并评论 `24945182`，钉钉已发——均按该单 `CONTINUITY.md` 头部自述。合并副本已清理，本机原仓的 `origin/RC_2.16.1_250514` 跟踪引用仍是 `b0a722dd`，16.1 远端 tip 与三条提交的内容评审未能独立核实。`release_2.15.3_SP20_261013` 未合。
- 33521 按线实测：`evidence/verify-161-live.json`（`startedAt 07:45:08Z`，199 壳，只读）——T1 空行选药、T2 同行换药、T2 下拉手选、T3 连续换药、T4（P1-1 界面清空传 `{}` 后重选）、T5（P0-1 取药属性抛错后回滚、再换药）全部 `rowRefKept=true`，DOM 与表格值同步；做法见「合线后按目标线实测」。
- 33521 记录刷新不完整：PRD（头仍 `14:52`）与 `delivery-comment.md` 仍写首版 `0027193ee`、新测 7 项、103/103，并仍写「建议 cherry-pick 到 16.1 与 SP20」；`CONTINUITY.md` 只更新了头部的评论行与「Delivered Code」，「Delivery Status」段仍写单提交。续修后新测为 9 个用例（新增「`keepPendingPinCi` 逐键 `$set`」「已保存医嘱行 UnChange 同行换药保留原 `dtoState` 流转」两例，另两例标题补了「真实 UI 传空对象 `{}` 与 `null`」「含费用明细」）；续修后的单测通过数、构建仍无记录，评审未复跑。
- 33521 移植提示（16.1 线 3 条提交，feature 分支只有 2 条，往其他线合以 16.1 为准）：`release_2.15.3_SP20_261013` 仍有同源 `splice` 写法（该单自述，评审未核远端分支）。合并时先用 `git log f4645b9c3..0a22b9454` 取 16.1 的 3 条提交，不要只挑 feature 的 `0027193ee` 与 `0370caee`；只带首版会漏续修（`dtoState` 保留、费用明细批号效期清理、`keepPendingPinCi` 的 `$set`、无 `jiaGeId` 早退重绘）。多出的那条提交内容未核：feature 续修的 `catch` 块（工位 `:3852-3883`）仍是删行＋表尾补行，而 16.1 实测 T5 抛错后行引用不变、原药恢复，评审据此推断「抛错后原地恢复」只落在 16.1 线（未逐提交核 diff）。`*单位` 下拉手选能力与 DFHIS-32784 频次待选保护不得回退。
- DFHIS-33572 最终交付（2026-12-14）：`df-web-menzhenysz` `feature-DFHIS-33572` 首版 `462a3385`，独立复审续修 `2b8e3edd`；两条均已合 16.1（`RC_2.16.1_250514` `579bf668`＋`fa74a48f`）。本轮直读工位 reflog、续修后的 `getLiveRowIndex`／epoch 守卫、嵌套给药方式接线和复审测试标题，以及 `evidence/verify-199-fixed-post-review.json`：72 份本地资产、页面错误 0，T1／T2／T3／T4a／T4b 的 Vue／dxVal／DOM 与慢请求 settled 结果齐全。工单记录聚焦与关联回归 128/128、构建和远端回读通过，本评审未复跑或独立回读远端。仍未做真实处方保存与医院生产复验；15.3／SP20 未合，后续须连同本专题首个来源单的同行换药完整修复，不能只带本单首版。
- 33521 根因证据：199 只读 5 组探针（T2／T4／T5 失败、T2b 调 `repaintRows` 后恢复）。
- 评审直读范围（未复跑任何测试／构建）：33521 工位 `cmpXiChengCfNewTemp.vue` 的 `handleYpMcChange` 清空分支（`:3333-3348`）、换药分支清旧值段（`:3363-3432`）、无 `jiaGeId` 早退（`:3557-3562`）、换药收尾与重绘调用点（`:3804-3851`）、`resetTableRowInPlace`（`:3887-3918`）、`repaintTableRowByKey`（`:3920-3930`）、`keepPendingPinCi`（`:3932-3948`）；`cmpXiChengCfNewDxTableMixins.js:1763-1783` 的 `onUpdate`；新测 `xcyDrugReplaceUnitSync.spec.js` 的 9 个用例标题（`:410-625`）与其中三例正文（`:470-545`、`:606-645`）。合线后补读：`handleYpMcChange` 入口与换药分支头（`:3322-3371`）、收尾与 `catch` 块（`:3828-3885`）、`e2e/verify-161-live.cjs` 头 90 行与关键行、`evidence/verify-161-live.json` 全文、`CONTINUITY.md` 全文；未读 `verify-161-live.stdout.json`。
- 续修增量的判定方式：评审无 git，按上一轮记下的行号做偏移对照——`resetTableRowInPlace` 等函数整体后移 11 行，与 `handleYpMcChange` 换药分支内净增的 11 行吻合（费用明细清理 8 行 `:3424-3431`、`rowDtoState` 存取 2 行 `:3432`／`:3827`、无 `jiaGeId` 早退重绘 1 行 `:3559`），`keepPendingPinCi` 的逐键 `$set` 与两例新测由新增用例标题坐实。未逐行核 diff，其余段落的逐行差异未核。
- 未直读：DevExtreme 源码行号（`ui.grid_core.rows.js:218-233`）与旧 `splice` 段行号均为两单自述；33521 工位没有 `node_modules`，评审读不到 DevExtreme 源码。33522 旧写法的源码行号同样未直读；合线后补读了 15.3 合并副本（见上）。33521 在 16.1 线三条提交的 diff 未读（合并副本已清理）。33522 15.3 合并副本里 `mengZhenCommonHelper.js` 的 `setUnGrp` 只读到 `:9889`（升主与收口段未读），`cmpChuFangNew.vue`、操作列按钮改动、单测正文未读，只读了 17 个用例标题。
