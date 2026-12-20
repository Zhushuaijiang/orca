---
name: dfhis-kangfuzl-quyu-therapist-add
description: 康复治疗系统（df-web-kangfuzl）治疗区域管理「维护治疗师」点新增没反应的根因与修法。用于康复治疗区域/治疗师/治疗项目维护弹窗改动或排障、df-dx-table 可编辑明细连续新增只加出一行或多行串行、key-expr 用库主键致未保存新行共享空键、空白行守卫误判主键把新增静默拦截、可清空下拉清空抛 TypeError 或判重误报自身；含该仓基线与构建（私服旧版 @df_scope 下架走仓外副本）、node --test 红绿测试、152 门户 /apps/36 route 挂本地 dist 加保存 dry-run 的 A/B 取证配方。来源 DFHIS-33493（2026-12-09，黄岩三院）。
---

# 康复治疗系统治疗区域「维护治疗师」连续新增（DFHIS-33493）

## 适用场景

- 治疗区域管理编辑弹窗里「治疗师」明细点「新增」：第一次能加，选好治疗师后再点没反应、不出第二行。
- 同类 df-dx-table 可编辑明细（新增行落库前主键为空串）出现串行、下拉改错行、清空报错、判重误报。
- df-web-kangfuzl 仓的构建、单测、152 挂本地包取证。

## 链路事实（评审读修复后源码与证据所得）

- 仓库 `df-his-frontend/ylgl/df-web-kangfuzl`；基线 `release_2.15.3_250515`（`54d35969`，会话自述与 `release_2.15.3_SP20_261013`、`release_261119_ls_SP20` 同提交）。页面在 152 门户的地址是 `/apps/36/zhiliaoweihu/zhiliaoquyu`。
- 弹窗组件 `src/pages/zhiLiaoWeiHu/quYu/components/EditForm.vue`，两张可编辑明细：治疗项目 `zhiLiaoQyXmDyList`、治疗师 `zhiLiaoQyZlsDyList`。
- 行状态 `dtoState`：`0` 新增、`1` 更新、`2` 删除；有效行一律按 `dtoState !== 2` 过滤。回显的老行在保存载荷里是字符串 `"UnChange"`，所以不能写 `=== 0` 或 `=== 1` 判有效。
- 行身份：前端 `uuid`（`this.$utils.uuid()`），回显 map 与新增 push 时都赋值；空表占位行 `zhiLiaoQyZlsDyId: "_empty_1"`、`uuid: "_empty_1"`、`isPlaceholder: true`。
- 保存是整表提交：`zhiLiaoQyZlsDyList` 带全部行，新行主键为空串、`dtoState: 0`。后端 `df-mic-jichufw` 的 `ZhiLiaoQyServiceImpl.saveZhiLiaoQy` 与 `ZhiLiaoQyZlsDyServiceIpml.saveZhiLiaoQyZlsDy` 原生支持一次多条新增（会话读码所得，评审未复核），本单后端零改动。

## 根因与修法（对错对照）

| # | 错误做法（旧代码） | 后果 | 正确做法（提交 `2a60a86d` -> 二审补强 `cabd7559`） |
| --- | --- | --- | --- |
| 1 | `xinZengZlsClick()` 用 `!item.zhiLiaoQyZlsDyId`（库主键）判「还有空白行」 | 新行保存前主键恒为空串：加第 2 位并选好治疗师后，再点新增被当成「有空白行」静默 return，按钮像没反应 | 按有效行是否已选治疗师判：`item.dtoState !== 2 && item.dtoState !== "Delete" && !item.zhiLiaoShiId`；命中时提示「请先选择当前空白行的治疗师」，不再静默 |
| 2 | 治疗师表 `key-expr="zhiLiaoQyZlsDyId"` | 多条未保存新行共享空串键，表格行身份错乱、渲染串行 | `key-expr="uuid"`，占位行也补唯一 `uuid: "_empty_1"` |
| 3 | `handleZlsChange()` 无清空分支；判重不排除自身；原地修改对象 | 点清空抛 `TypeError`；重选自己误报「已存在」；历史停用职工重选自身误清姓名 | 清空分支同步清源行（不可变对象 `splice`）；重选自身早退保护历史姓名与原 `dtoState`；判重加 `item.uuid !== rowData.uuid`；重复时提示并还原原值 |
| 4 | 修通 `clearable` 清空后，`handleSave()` 仍直接 `.filter(e => e.zhiLiaoShiId)` 且未拦已落库被清空行；`result.zhiLiaoQyId` 无空安全 | 已落库治疗师清空后「点删除再保存」时 `dtoState=2` 记录被滤掉导致原记录复活（删后重选同人更会在库里产生重复行）；已落库行清空直接保存也会静默复活；新建保存若接口返回空值会抛 `TypeError` 误报失败 | 保存前拦截「已落库且被清空未删除」的有效行并提示重新选择或删除；过滤提交列表时对 `dtoState === 2 \|\| "Delete"` 按主键 `zhiLiaoQyZlsDyId` 无条件保留；保存回调使用 `result?.zhiLiaoQyId`；`loadEditData` 对缺失 `dtoState` 的已落库行回退 `"UnChange"` 而非 `0(New)` |

排障口径：先看「新增」处理函数有没有不带提示的 return，再看 `key-expr` 是不是未保存行为空的库主键，最后看下拉 change 回调拿到的 `rowData` 是否就是源数组里那一行。

## 验证配方

- **红绿单测**：`node --test tests/quYuEditForm.therapist.spec.mjs`（Node 18.20.8；本仓用 `node --test`，不是 Jest）。二审补强后扩至 9 条状态机用例，红测 5/9 失败、修复后 9/9 通过（见 `evidence/red-test-r2.txt`、`green-test-r2.txt`），覆盖连续新增、唯一行键、空白行提示、空白行重复回空、已落库行清空直接保存拦截、清空后再删保留 `dtoState=2`、修改已落库行、历史停用保护及新建保存返回 `null` 空安全。
- **构建**：`yarn build:new`（`rsbuild build`）。锁文件里的 `@df_scope/df-bui@1.2.976-test2`、`df-ui@1.7.580`、`df-utils@0.8.42`、`df-web-biaodanbjq@0.2.26` 在私服已 404：在仓外临时副本对齐现存邻近版（`df-bui@1.2.1064`、`df-ui@1.7.653-perf.6`、`df-utils@0.8.56`、`df-web-biaodanbjq@0.3.20`）后 `yarn install --ignore-engines` 再构建，仓内 `package.json`、`yarn.lock` 零改动（Corepack 会改写 `package.json`，提交前 `git checkout -- package.json` 还原）。同类先例见 Claude 项目记忆 `dfweb-hnxx-build-fail-unpublished-scope-deps`。
- **152 真实门户 A/B**（脚本 `DFHIS-33493/e2e/verify-therapist-add-152.cjs`，在工单目录内；门户 `http://192.168.1.152:8015`）：
  - `baseline` 模式直接跑线上旧包复现（`REPRODUCED_BUG`）；`fixed` 模式本地起静态服务托管 `dist/`，再 `context.route('<门户>/apps/36**')`：入口与静态资源（`/apps/36`、`/index.html`、`/static/`、`/js/`、`/css/`、带扩展名的路径）`route.fetch` 本地服务后 `fulfill`，壳的 SPA 路由路径 `continue()` 放行。
  - **以 `localJsHits > 0` 作为挂载证据**：为 0 说明仍在测线上旧包，结果作废。
  - **真实清除图标类名陷阱**：`@df_scope/df-ui` `df-select` 的清除图标是 **`.df-icon-clear`**（不是 `.df-input__clear` / `.el-input__clear`），hover `.df-select .df-input` 后必须 `waitFor({ state: 'visible' })` 真点并用严格 `=== true` 断言，禁止 `if (isVisible)` 静默跳过或 `!== false` 假绿。
  - **真实保存响应契约**：后端 `KangFuController.saveZhiLiaoQy` 返回 `{ returnCode: 1, returnMessage: "请求成功", returnData: "1" }`（不是 `data: { zhiLiaoQyId }`）；dry-run 拦截必须按真实契约返回，152 共享库不落数据。
  - 页面报错分两段记：挂载前的壳噪声（`ws://127.0.0.1:17790/ws` 拒连、「请用专用浏览器打开」、「不存在名称为…的事件监听」）不算，只看挂载后的 `afterMountPageErrors`。
  - 通过判据：6 大场景 25 项严格断言全通过（连续新增至 3 行、空白行提示、空白行误选重复回空、已有行重复还原、真点 `.df-icon-clear` 清空、已落库行清空直接保存拦截及删后保存保留 `dtoState: 2`、新建治疗区从空占位行连加 2 人保存成功、挂载后 `pageErrors` 为空）。

## 证据边界与本单现状（2026-12-09 二审闭环，18:24 已合四条发布线）

- 最终代码提交：`feature-DFHIS-33493`（`2a60a86d` -> 二审补强 `cabd755946a3db51f2ce23fa74c644a18a0eb557`），独立评审两轮闭环并二审 Approved，远端 `ls-remote` 回读一致。
- 云效回读：`开发测试`，负责人与唯一参与人为麻利旺（`675fff813f05113b851b2136`），`客户端变更=df-web-kangfuzl：feature-DFHIS-33493`（合线后同字段追加四条发布线名），5 张无 PHI 真机截图附件与 4 条评论（`24913015` / `24915860` / `24915181` / `24915985`）及合并回执评论 `24920179` 均已只读回读核验。
- **发布状态（2026-12-09 18:24，评审回读该单 `evidence/release-merge-push-readback.txt`、`CONTINUITY.md`）**：已合入并推送本仓四条发布线，tip 全部为 `cabd7559`——`release_2.15.3_250515`、`release_2.15.3_SP20_261013`、`release_261119_ls_SP20` 均为 `54d35969..cabd7559`（更新）；`RC_2.16.1_250514` 是**远端新建分支**（`* [new branch]`，基线即 15.3 的 `54d35969`——此前本仓远端没有 16.1 线）。隔离合并副本上单测 9/9 通过、零冲突、零上下文 patch-id 100% 匹配（会话自述）；钉钉群通知 `errcode=0`。
- **本仓合线先 `ls-remote` 看目标线在不在**：四条线里三条同基线已由推送回读证实（此前「同提交」只是会话自述）；16.1 线是本单首建，是否作为本仓长期 16.1 线未经发布负责人确认——下次在本仓合 16.1 前先核对远端是否已有 `RC_2.16.1_250514`、它与 15.3 的基线关系，不要默认四线同基线后直接新建。
- 未做：真库保存与刷新回显（保存接口在 152 为真实协议 dry-run 拦截）。合线已完成，待 Jenkins 构建部署后，在测试环境与黄岩三院现场复核。
- 存量未改项：同页治疗项目表（`xmTable` 仍是 `key-expr="zhiLiaoQyXmDyId"` 且 `handleXmChange` 用 `usingList.map` 覆盖列表可能丢失已删项目）以及切至无治疗区新科室再点新增未刷新下拉选项，均严守最小边界留档待另单评估。

## 交叉引用

- df-dx-table 最小契约与行锚点：`dfhis-domain-frontend-ui/references/dfhis-df-ui-component-reuse.md`。
- 医嘱明细 `dtoState` 状态机与重复计费防护：`dfhis-yizhu-kaili`。
- 同源 dist 灰度挂载与只读数据前提门禁：`dfhis-ui-test-delivery`；E2E 脚本归档：`dfhis-e2e-reuse`。
- 发布线合并：`his-release-merge`。
