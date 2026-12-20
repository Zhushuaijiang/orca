---
name: dfhis-tiwendan-chuliang-lishi-fengye
description: DFHIS 病区护士站护理表单与体温单三项优化的口径：批量录入（体温批量录入、护理记录单批量录入）回车或方向键切行后行高亮不跟随（df-fast-table 的 nextEdit 只改 editState 不改 currentData）；护理表单「历史病历」弹窗不分页且受 999 条上限（后端固定升序、无排序入参，前端全量拉取后全局排序再分页，普通版与表格版双入口）；体温单出量栏只显示数值（默认格式「（出量项目）数值」，数据项 1015 / VS1015）。含二轮审查落地的 Element Table 选中行清理、共享弹窗跨患者防残留、数据刷新后 editState 恢复/越界清理、rowRealIndex 勾选清理与出量动态样式/文本单位边界。用于键盘切行高亮、看串行、历史病历分页、体温单出量显示、表格视图同步相关需求或排障。触发词：批量录入高亮、nextEdit、editState、currentData、liShiBingLi、历史病历 999 条、df-pagination、测量时间排序、setCurrentRow、rowRealIndex、additionalDataSource、getLabelText、layoutAutoText、renderItem、出量项目、VS1015、formatOutputDisplay。来源 DFHIS-33374（2026-12-01，海宁皮城康复医院，两轮均已交付开发测试、待合并后在线回归；排序口径承接 DFHIS-33293）。
---

# 护理表单 / 体温单三项优化（DFHIS-33374）

三项都只改 `df-web-zhuyuanhsz`（/apps/12）前端，不动后端契约、XML 模板与数据。

## 1. 批量录入切行后高亮不跟随

- **现象**：鼠标点过的行蓝底高亮；回车或方向键把编辑格移到别的行后，高亮还停在旧行，护士容易看串行录错患者。
- **根因**（df-ui `src/packages/fast-table/src/index.js`）：`tableClick` 同时更新 `currentData` 与 `editState`；`nextEdit` 只更新 `editState`。`.hover` 的渲染条件读的是 `currentData.rowIndex`。
- **正确做法**：页面侧 `$watch('editState', handler, { deep: true })`，把有效的 `editState.row` 同步到 `table.currentData`（复用原生 `.hover`，固定列同样生效），切行时清掉旧行残留的 `checked`；不改 df-ui 版本。
- **兄弟入口**（必须一起改）：体温批量录入 `src/pages/pi-liang-lu-ru/children/bing-ren-lie-biao.vue`；护理记录单批量录入 `src/pages/hui-li-ji-lu-dan-pi-liang/components/loadTable.vue`（已有 `onEditStateChange`，往里加一步同步即可，保持既有 `huiLiJiLuDanPiLiangHistroyFollow.spec.js` 通过）。
- **错误做法**：去改 df-ui 的 `nextEdit`（要发包），或只改体温批量录入一个入口。

## 2. 护理表单「历史病历」分页

- 双入口同名弹窗，内容完全相同，必须同步改：`src/pages/hu-li-ji-lu-dan/dialog/liShiBingLi.vue`、`src/pages/hu-li-ji-lu-dan-table/dialog/liShiBingLi.vue`。
- 后端 `HuLiJlDslRepositoryImpl.getHuLiJlByConditions` 固定按测量时间升序，请求没有排序入参。不改契约的做法：
  - 按每页 999 循环拉全量（加请求序号防并发覆盖，空列表兜底），前端全局排序后按页切片；
  - `df-table` 绑切片数据；测量时间列 `sortable="custom"` + `@sort-change`，默认降序（承接 DFHIS-33293 的全局降序与自定义排序，见 `dfhis-e2e-reuse` 的排序脚本与既有 `liShiBingLiSorting` 测试）；
  - 序号列 `:index` 按 `(页码 - 1) * 页容 + index + 1`，跨页连续；`df-pagination` 页容 20 / 50 / 100 / 200，默认 20。
- **易漏**：翻页、改页容、改排序、重开弹窗都要清空当前选中行，否则「导入」会带入上一页残留；`handleCurrentChange(row)` 要防空行。

## 3. 体温单出量显示「（出量项目）数值」

- **数据**：体征录入保存（`Chart/components/editTiZheng/index.vue` 保存段）把出量下拉选中的项目名称与数值写进 `HL_HuLiSj` 同一行的两个字段（数值在 `shuZhi1`，项目名字段以该保存代码为准）；数据项 ID `1015`，XML `dataSource="VS1015"`。
- **根因**：`Chart/components/vitalSignChart/chart/Item.js` 的 `getLabelText` 只取数值，不拼项目名。
- **口径**：同时满足「是出量项、模板未显式配置 XML `format` / `<Case>`、项目名非空」才显示 `（项目名）数值`（数值 `0` 同样合法）；项目名为空只显示数值；模板显式配置时以配置为准。所以**不需要改各医院体温单 XML 模板，也不需要数据变更 SQL**（152 库 `df_bingli.gy_hulidjpz` 的模板节点现状是 `<List ... width="96" height="20" dataSource="VS1015"/>`，无 `format`）。
- **防溢出**：`chart/List.js` 的 `drawItem` 对出量项启用 `layoutAutoText` 自适应字号/换行（单元格 96×20px）；表格视图 `renderItem.vue` 的 `1015` 列同步同一格式。
- 查模板用 `df_bingli` 账号查 `df_bingli.gy_hulidjpz`。

## 4. 二轮代码审查边界与落地（`59aa0bafb` 已修复）

2026-12-01 全链路代码审查识别出以下四类边界，并已在二轮增量提交 `59aa0bafb` 落地验证：

1. **选中行要同时清业务值和表格视觉态**
   - **错误做法**：改页容或同页切换排序只清 `currentNr`。浅拷贝排序复用行引用时，Element Table 会保留 `.current-row` 蓝底，再次点击同一行还可能不触发 `@current-change`。
   - **正确做法**：翻页、改页容、排序、重开和关闭时，同时清 `currentNr` 并调用表格 `setCurrentRow(null)`；测量时间列加 `:sort-orders="['descending', 'ascending']"` 防第 3 次点击进入 `null` 未排序态；弹窗内表格高度设为 `460px`、`df-pagination` 加 `margin-top: 8px` 防小屏/嵌套 iframe 遮挡分页条。
2. **共享弹窗打开时先清旧患者数据，关闭时使在途请求失效**
   - **错误做法**：批量录入全病区共享的历史病历弹窗在 `open()` 里直接发起新查询，保留上一患者的 `tableData/total`；慢网或请求失败时会显示旧患者病历。
   - **正确做法**：`open()` 一开始清空 `tableData=[]`、`total=0`、`pageNum=1` 与选中态，`close()` 递增 `reqSeq` 并清 loading。
3. **数据刷新要同时校正 `editState/currentData`**
   - **错误做法**：只监听键盘 `nextEdit`。`df-fast-table` 的 `watch.data -> initData()` 会把 `currentData=null` 并重建行数据，却不清 `editState`，导致刷新后高亮丢失，行数减少后编辑态越界。
   - **正确做法**：监听 `$refs.table.$watch('tableData', ...)`，通过 `resyncFastTableOnDataRefresh` 校验编辑行：有效则从 `editState` 恢复 `currentData`，越界则调用 `closeEdit()`。`selection` 列若配置 `rowKey: 'rowRealIndex'`，第 2 页起 `setChecked` 必须优先传 `rowRealIndex`（缺省回退页内下标）。
4. **出量判断与表格文本渲染保留原有动态样式**
   - **错误做法**：`dataSource='VS1015'` 优先于显式 `shuJuXmId`，会把 `additionalDataSource` 混配的非 1015 项误当出量；`List.js` 自适应字号忽略 `_opts`；表格视图给所有兜底文本拼 `ml`，并丢掉 `getClass/renderIcon` 的预警样式。
   - **正确做法**：`vitalSign.shuJuXmId` 明确非空时按 `String(shuJuXmId)==='1015'` 判定；`List.js` 出量自适应布局优先继承 `_opts` 动态样式；`renderItem.vue` 仅在 `shuZhi1` 有数值（含 `0`）时拼单位，字符原因值不拼，并保留上下限颜色与图标。

## 5. 本地跑测

`df-web-zhuyuanhsz` 用 Node 18 + `NODE_OPTIONS=--openssl-legacy-provider` 跑 `vue-cli-service test:unit`，详见 `dfhis-frontend-unit-test-guide`。

## 证据与边界

- 来源：`DFHIS-33374/PRD_AND_CODE_ANALYSIS.md` 与 `CONTINUITY.md`（2026-12-01）。
- **首轮已交付（2026-12-01）**：`df-web-zhuyuanhsz` 分支 `feature-DFHIS-33374` 提交 `dfc2405a`（基于 `origin/RC_2.16.1_250514`），评论 `24676354`。
- **二轮审查修复已交付（2026-12-01 17:12）**：在 `dfc2405a` 基础上推送增量提交 `59aa0bafb3bd5f26a1e963178a5eee15c6fcb695`（本地与远端一致）；`his-deliver` `stage=ready`（`magpie/135-glm/glm-5.4` 编码 + 沙箱三套件 109 例通过 + `magpie/kimi-code-cn/k3.1-pro` R1/R2 独立评审均 `pass`，报告 `his-deliver/evidence/2890fede8b4517f57de5a54fe01ce6e2e3d243ef83e0d6e3930afcc8816649e4/delivery.json`）；Gemini 全仓业务终审通过；隔离 worktree `test:unit` **50/50 套件、608/608 用例**通过，本轮改动文件 `lint --no-fix` **0 errors**，`build` 通过；云效补充评论 `24689737` 已回读确认（状态仍为「开发测试」，负责人/唯一参与者杨国栋）。
- **仍未验证**：目标环境合并发布后的在线界面回归——批量录入光标行高亮（两个入口及数据刷新/分页）、历史病历分页与排序（含选中态和跨患者）、体温单出量格式（含文本原因值与预警样式）。被退回重开时先对这些项，再回填本节。
- 已证（转录自任务记录）：df-fast-table 源码行为、双入口文件内容相同、后端固定升序、152 模板 XML 现状及第 4 节各审查发现。推断：表格视图同步渲染 `1015` 列。

关联技能：`dfhis-hulijiludan-piliang-import`（同仓护理记录单三套实现与 `loadTable.vue`）、`dfhis-wenshu-tree-bottom-clip`（同一批工单的病历文书页归属）、`dfhis-e2e-reuse`（DFHIS-33293 历史病历排序脚本）。
