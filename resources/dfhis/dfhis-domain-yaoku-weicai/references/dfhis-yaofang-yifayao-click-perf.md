---
name: dfhis-yaofang-yifayao-click-perf
description: >
  DFHIS 住院草药发药"已发药"列表点击右侧卡顿（df-web-yaofang ZhuYuanFaYao/children/yiFaYao.vue）的根因口径与性能验证配方。
  用于药房工作站（/apps/05，中草药房/住院发药-已发药）行点击卡顿、大数据量 dx 表格渲染性能优化、row-prepared 逐行日志、
  filterValueByKey 字典线性翻译、selectAll 全选重渲、component.repaint 无条件重绘、本地 mock 拦截测 t_render 基线、
  真实链路 MODE=real 拆 t_net/t_total 瓶颈归因（BFF 聚合固定成本 vs 前端渲染）、测量判据假超时、
  药房工作站 E2E 交互链（药房窗口设置弹窗/选定按钮/审核人弹窗/已发药页签）等场景。来源 DFHIS-32974（塔城人民医院，2026-11-01）。
---

# 住院草药发药"已发药"点击卡顿：根因与验证

页面：`df-web-yaofang` 仓 `src/pages/ZhuYuanFaYao/children/yiFaYao.vue`（住院发药页的"已发药"页签，路由 `/apps/05/ZhuYuanFaYao?faYaoBz=1`，qiankun 子应用）。
点击链：左表 `rowClick → initYiZhuLyckd → getListYiZhuLyCkdByCondition`，每次点击全量请求明细。

## 根因：四个放大点（1000 行明细时叠加）

1. **逐行日志**：`tableRowClassName` 里 `console.log(e,'tableRowClassName')` 挂在 row-prepared，1000 行 = 1000 次；`initYiZhuLyckd`/`yiZhuLyCkdDataGroup` 另有点击级日志。
2. **字典线性翻译**：逐行用 `$utils.filterValueByKey`（对字典数组线性扫）翻译供货单位/申请科室等字段，O(行数×字典长度)。
3. **同步全选**：数据回填后同帧内 `selectAll()` 触发 selectionChanged 全量重选 + `handleSelectionChange` 结尾无条件 `component.repaint()` 全表重绘——同帧两次全量布局。
4. **双表 columnAutoWidth** 与 BFF 侧 4 次 Feign 聚合（后两者改动风险大，讨论裁定本期不动）。

## 修复策略：等价优先（终态不变，先摘放大点）

- A1 删逐行/点击级日志（删之前先确认不是审计依赖）。
- A2 字典 Map 化：请求级预建 `Map`（first-win 语义、未命中回原值），与 `filterValueByKey` 逐值全等——用单测证明等价再替换。
- A3 `selectAll()` 挪进 `$nextTick`：调度优化，最终选中键集不变（单测做 1000 行键集 diff 为空）。
- columnAutoWidth 关闭涉及约 90 列视觉回归，除非 A1-A3 实测不达标（目标中位改善 ≥50%），否则不动。

~~首版实测基线（mock 1000 行）中位 ≈90.7s~~ **该数已被证伪，是判据假超时**（详见下节与 `dfhis-e2e-reuse` 四类假阴性第 4 条）：两版判据下基线/after 四轮全部 90s 窗口恒截断，真因是判据永远为假而非渲染慢。判据修正后（业务可见信号 + 全部选择器 `:visible`）的同口径终测：**真实基线 1816ms 中位（stable=true）→ A1-A3 改后 1708ms，仅 5.9% 改善**——本地 mock 基线本就健康，"中位改善 ≥50%"的目标在健康基线上不可能达到，客户瓶颈在本地复现不了。遇到这种"基线健康 + 改善率不达标"的组合，不要继续压前端：转真实链路 t_net/t_total 拆分做归因（见下节 MODE=real 配方），把瓶颈归属（前端渲染 vs 后端聚合）用数据定案后再定交付口径。

## 性能验证配方（共享环境无大数据时）

152 库近 10 天几乎没有住院发药数据（`YF_YIZHULYCKD` 千行级不存在）——**不要为取证去共享环境造数据**；用 Playwright 路由拦截 `getListYiZhuLyCkdByCondition` 响应注入 1000 行 mock，只测前端 t_render。本地三服务栈：主壳（df-web-main devServer，默认 9000）+ 共享 bui（8034，可复用）+ 子应用 worktree（df-web-yaofang，本仓 entry 端口 8021）。同机并行会话抢端口时主壳起冷门端口（如 9016）+ 脚本 `BASE_URL` 环境变量切换（详见 `dfhis-e2e-reuse` 端口节）。

### 真实链路归因（MODE=real，拆 t_net / t_total）

mock 只能测 t_render，回答不了"客户到底卡在哪一段"。真实链路测法（DFHIS-32974 实证）：

- **不要走日期填充查询路线**：药房窗口设置弹窗会二次弹出（时序漂移：清理循环跑时它还没出、点菜单时才弹），多轮修补仍被挡死，止损放弃。
- 正解：**左表 mock 单行、明细接口放行真实请求**——明细查询只按 `faYaoXh`（与日期无关），从 152 历史数据取真实单号（如 `fayaoXh=191840`）注入左表，`getListYiZhuLyCkdByCondition` 放行真实 BFF 链，其余交互复用已验证流程。
- 实测结论（本单口径）：t_total 中位 1184ms（≤1.5s 达标）；**t_net 中位 ~763ms 占 64%，且 3 行过滤后明细仍要 763ms——与数据量弱相关，是 BFF 聚合（4 次 Feign + 全量排序）的固定成本**。客户卡顿主因在后端段：前端确定性优化照常交付，后端聚合优化（A6）凭此证据另立工单，不在前端单里硬凑改善率。

## 药房工作站 E2E 交互链要点

- 登录后默认弹**药房窗口设置**：按钮是 取消/新增/保存/**选定**（没有"确定"）；选行 → 点"选定"。选定后页面只触发 `updatatable` **重绘不重查**，脚本要主动点"查询"。**bui 重启后窗口选定缓存丢失，此弹窗必复弹**——diag/采样脚本都要带处理。
- 进页面还有**发药审核人弹窗**：查询按钮 disabled 直到选了审核人；用 placeholder 精确定位审核人输入框（别点成旁边禁用的"复核发药人"）。
- 壳会把未注册 tab 的直达 goto 重定向回 appHome——走"菜单"面板导航进 ZhuYuanFaYao；**先处理弹窗再点菜单**（弹窗遮挡下 Playwright 重试点击到 30s 超时）。`initKeShiBq` 尾部**不自动查询**，等待链：等骨架 → 切"已发药"页签 → 等筛选区 → 点"查询" → 等左表行。
- 左右表同驻多页签 DOM：`.first()` 会命中"待发药"隐藏 panel 的同名元素，交互定位一律加 `:visible` 约束；就绪信号用 dx 表格容器出现，比 panel 激活类名可靠。
- **残留弹窗清理兜底**：`.df-dialog__wrapper` 拦截 pointer events 会挡住后续一切点击；通用清理循环（最多 5 轮，优先 确定/选定 按钮，否则点 headerbtn X）比按弹窗标题逐个处理稳。
- **弹窗时序漂移**：弹窗可能在清理循环跑完之后才弹出（点菜单时才出现）——关键点击（菜单/页签/查询）要包"失败→清弹窗→重试"（4 次级），只做一轮前置清理不够。

## 交付状态（2026-11-01 收口）

`df-web-yaofang` `feature-DFHIS-32974` @ `9e8f34fb` 已推送（基线 RC_2.16.1_250514），唯一改动 `yiFaYao.vue`（+28/-8）+ 新增 `tests/yiFaYaoPerf.test.js`；lint/生产构建绿、config.json 未污染；云效已回写（状态=开发测试，负责人/参与者=陈体云，评论 23975781 + 2 附件，回读核验）。**开放项**：客户环境复测（真实数据规模/网络未测）；BFF 聚合优化（A6，4 次 Feign+全量排序）另立后端工单——复测仍卡时先查后端段，不要回头继续压前端渲染。

## 测量判据：稳定条件假超时（90.7s 假基线教训）

判据等 DxSummary「总计N条」文案——该文案可能根本不渲染；判据选择器缺 `:visible` 时读到的是隐藏页签的同名 `.dx-datagrid`，稳定条件永远为假 → 90s 窗口恒截断，冒充"渲染极慢"。**改前改后测得几乎无差是判据失效的强信号**：OCR 终态截图对照（页面已渲染完而判据未触发=判据 bug）→ 写 15s 诊断脚本 dump 判据各信号真实值（locator 计数/文本/多采样点 DOM 长度）→ 判据改业务可见信号（「选中金额」出现）+ DOM 连续采样稳定，先在已知快的版本上验证判据能触发，再回头重测基线。通用方法论见 `dfhis-e2e-reuse`「判 FAIL 前先排除四类假阴性」第 4 条。

## 仓内测试惯例与既有失败

- df-web-yaofang 测试是 `node tests/xxx.test.js` 直跑页面真实方法（vm 沙箱），新增性能等价单测照此风格。
- `tests/accountBalance.test.js` 是**既有失败**（测门诊发药 chuFang 链路，DFHIS-32363 引入后未随 df-utils mock 更新）；判既有失败用 `git diff --stat` 证明改动面零交集，勿误判回归。

## 关联技能

- 端口抢占与 E2E 假阴性：`dfhis-e2e-reuse`
- 运行时解锁（Orca 辅助通道事故处置）：`yunxiao-requirement-archiver` 的 access-and-runtime-unblocking
