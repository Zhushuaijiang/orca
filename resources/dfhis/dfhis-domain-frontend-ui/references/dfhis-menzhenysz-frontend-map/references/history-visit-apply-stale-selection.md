# 套用历史病历串套：切换历史就诊未清子组件选中态

> 状态：已交付（DFHIS-33584，2026-12-14，【息县人民】门诊医生站套用历史病历——选中历史就诊记录会套用未选中的历史就诊记录的检查检验项目）。`df-web-menzhenysz` `feature-DFHIS-33584` 提交 `97347382`，已合 16.1（`RC_2.16.1_250514` `47638ed7`）与 15.3（`release_2.15.3_250515` `c19fe5a9`），三轮独立评审 PASS，199 真壳 E2E 通过；医院现场生产验证待发布。纯前端，无后端、SQL、参数变更。证据：`<yunxiao-workspace>/DFHIS-33584/CONTINUITY.md`、`PRD_AND_CODE_ANALYSIS.md` §5.3。

## 场景

门诊医生站「历史病历」（`src/pages/bingLiChaXun/`）在左侧切换历史就诊记录后点「套用」：选中的是 B（没有检查治疗记录），却把上一次选中的 A 的 5 项检验开立到了当前就诊。凡是「父组件切换数据源、子组件自己持有勾选态和定时器、再由父组件取子组件选中项去提交」的页面都是同一类问题。

## 根因（首次分歧点）

1. `jianChaZl.bindJianChaZlDataSource([])` 只置 `tableData = []`，不清 `selectedRowKeysXy`/`curSelectedDataList`；`selectAll()` 见 `tableData.length === 0` 直接 `return`（`jianChaZl.vue:568-663`、`index.vue:670-716`）。界面显示「无数据」，内存里仍是 A 的明细。
2. `getSelectedList(sourceList)` 忽略入参，直接返回残留的 `curSelectedDataList` 并覆写当前就诊的医嘱列表（`jianChaZl.vue:691-693`、`index.vue:882-911`）；西成药 `xiChengYao.getSelectedXyList` 同病。
3. `search()` 的 400ms 默认选首行定时器不保存也不清理，用户手动点行后可能被覆写回首行（`index.vue:566-578`）。
4. `handleCurrentChange` 不 `await` 病历和处方绑定、无代次守卫；`loading` 期间「套用」未禁用；诊断/体征空值不清旧值。

错误做法：只在 `taoYong()` 里加判空。残留选中态还在，换一种切换顺序照样串套。

## 修法（四道防线）

先行红测 `tests/unit/bingLiChaXunHistoryIsolation.spec.js`（针对真实生产方法）。

- **源头清空＋代次隔离**：切就诊即递增 `_visitLoadSeq`、取消默认选行定时器；各子组件递增 `_bindSeq`、取消挂起的 `selectAll` 轮询定时器、立即清空旧勾选态与旧展示。
- **加载门禁**：`handleCurrentChange` / `handleCurrentChangeMoRen` 在 `try/finally` 里按最新代次等病历、检查治疗、处方绑定完成后再关 `loading`；`loading` 期间禁用「套用」并在 `taoYong()` 入口拦截。
- **就绪判定与选中同步**：`selectAll` 校验 `dataSource.items()` 已切到当前批次的医嘱 ID——旧数据源行数不少于新行数时，按行数判就绪会误判；在 `isInternalUpdate` 保护下同步选中或清空，避免 `handleSelectChange` 把全选误判成取消全选。
- **取数二次归属校验**：`getSelectedList(sourceList)`、`getSelectedXyList(sourceList)`、`getSelectedXcCfList(sourceCfList)` 与 `taoYong()` 都按当前就诊明细的 `yiZhuId` 取交集。

## 评审返工点

- 一轮 M-1~M-4：`bingLi.vue` 补 `_bindSeq`/`_templateOpenRequest`；`index.vue` 缺字段/空行重置；绑定调度改 `Promise.resolve().then` 加 `bingLiBindScheduled`；`isTableDataReady` 的空 `items` 与 `handleSelectChange` 的 `_internalUpdateDepth`。
- 二轮 R2-M1（199 真壳 E2E 抓到）：表格未就绪（`!isTableDataReady`）时提前写 `selectedRowKeys`，会在下一帧触发 `@selection-changed` 把这次写入判成「取消全选」而自取消；`jianChaZl.vue` 与 `xiChengYao.vue` 都中招，改为就绪后再写并补回归测试。
- 单测全绿但真壳才暴露：勾选类修复除单测外必须在真实壳里点一遍「有记录 → 无记录 → 套用」。

## 合线

15.3 的 `index.vue` 有上下文冲突：按原 diff 解决，不带入 16.1 独有的 `$nextTick`、`negativeYzList`、「开始时间」血统；9 个文件新增行 100% 命中、冲突标记 0。16.1 跑 6 个 Jest 加 3 个 Node 用例，15.3 跑存量 4 套 61/61，两线均过 ESLint 与 Node 18 `yarn build`。
