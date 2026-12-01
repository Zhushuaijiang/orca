---
name: dfhis-lujing-shenhe-chain
description: DFHIS 临床路径（病种维护 bingZhongWh / 路径维护 luJingWh）审核链口径。用于临床路径药师审核/路径审核的单行与批量审核、取消审核、病种定义页多选与批量按钮、CP_LuJing 审核字段（yaoShiShBz/luJingShBz/tiJiaoBz）与 CP_BingZhong 无审核字段的归属判断、批量预检跳过语义、权限【临床路径_药师审核权限】/【临床路径_路径审核权限】；也用于 df-mic-lc-zhuyuan 与 df-web-zhuyuanysz 两仓的本地定向测试/构建（worktree 下 generateGitProperties 必坏、Vue 版本 pin loader 拦截）。来源 DFHIS-33284（2026-11-20，南阳南石）。
---

# 临床路径审核链（单行 / 批量）

## 仓库与页面归属

- 前端：`df-web-zhuyuanysz`，页面 `src/pages/bingZhongWh/`（菜单「病种维护」，路由 `src/router/module/xiTongRoute.js`）
  - `components/bingZhongDy.vue` = 「病种定义」页签（本次客户红框标注位置，列结构见 `mixins/index.js` 的 `tableColumnsForBz`）
  - `components/luJingWh.vue` = 「路径维护」全屏弹窗（单行审核入口）；`components/bingZhongTransfer.vue` = 病种转归
  - `mixins/index.js` 提供工具栏按钮数组 `bingZhongBtns`；`dialog/BatchReplace.vue` 是本页多选 + 弹窗的先例
  - API：`src/apis/lc_zhuyuan/luJing.js`
- 后端：`df-mic-lc-zhuyuan`，`controller/LuJingController.java`、`lujing/service/impl/LuJingServiceImpl.java`、`lujing/repository/`（JPA + QueryDSL 双份，改动要同步 Dsl 实现）

## 审核字段归属（最易判错）

- **审核字段只在 `CP_LuJing`**：`yaoShiShBz`（药师审核）、`luJingShBz`（路径审核）、`tiJiaoBz`（提交标志）。
- `CP_BingZhong`（病种）**没有任何审核字段**。所以「按病种批量审核」的真实语义是：选中病种 → 展开为该病种下**未作废的路径**逐条审核，不是给病种打审核标记。评审/实现时先确认这一层，否则会去病种表加字段。
- 作废口径与路径列表一致：作废标志为 0 或 NULL（`findByBingZhongIdIn` 按同一条件过滤）。

## 单行审核（既有链路，勿改口径）

- 前端：路径维护弹窗内「药师审批 / 路径审批」→ `luJing.js` 的单行审核接口 → `LuJingController`（约 L266-312）→ `LuJingServiceImpl`。
- 后端强校验：路径不存在抛业务异常；`tiJiaoBz != 1`（未提交）抛异常。
- 前端额外校验：入径/出径标准是否齐全；路径**启用中**时审批按钮禁用。
- 审核标志参数：**0 = 审核，1 = 取消审核**。
- 权限：两个三级权限按钮 `【临床路径_药师审核权限】`、`【临床路径_路径审核权限】`，批量必须沿用同一套，不要新造权限码。

## 批量审核口径（DFHIS-33284 落地）

- 接口（`LuJingController` 新增）：
  - `POST /luJing/yaoShiShenHeList`、`POST /luJing/shenHeList`
  - `@RequestBody List<String> bingZhongIdList` + query 参数（审核人工号、审核人姓名、审核标志 0/1）
  - 返回 `ResponseMessage<DO_LuJingPiLiangShenHeJg>`，结果对象放**服务模块 domain 包**，不进 api 模块契约
- 结果对象：`chengGongShu` + `tiaoGuoList[]{luJingId, 病种名, 路径名, tiaoGuoYy}`
- 失败语义（关键）：**逐路径预检，不合格的跳过并回填原因，不抛错**；合格的整体 `@Transactional` 提交。先例 `zuoFeiLuJingXmList`（`@RequestBody List` + query 参数）。
- 预检跳过条件：未提交（`tiJiaoBz != 1`）、已启用、已审核（目标 `ShBz` 已为 1）、缺入径/出径标准、未审核却要取消。
- 前端：`bingZhongDy.vue` 的 `df-x-table` 加 `has-selection` + `@selection-change`；`mixins/index.js` 加两个按钮（初始 disabled）+ 权限门控方法；新增 `dialog/BatchShenHe.vue` 选「审核/取消审核」并展示成功数 + 跳过明细；`index.vue` 接事件、成功后 `getLuJingList()` 刷新。
- `df-x-table` 支持 `has-selection`（`@df_scope/df-ui` `src/x-table.vue`），会透传 `@selection-change`。

## 本地验证栈（两仓都是坑）

后端 `df-mic-lc-zhuyuan`（JDK11 + gradle）：

```bash
JAVA_HOME=<jdk11> gradle :mic-lc-zhuyuan:test --tests <TestClass> \
  -x :mic-lc-zhuyuan:generateGitProperties
```

- **worktree 下 `generateGitProperties` 必坏**：JGit 抛 `RepositoryNotFoundException: .../.git/worktrees/<name>`，必须 `-x` 排除。
- 编译会再生 `src/main/generated` 的 Q 类，属构建产物，`git checkout -- src/main/generated` 还原后再提交。
- 只改 DTO/服务时优先定向 `--tests`，别跑整仓。

前端 `df-web-zhuyuanysz`：

- 原仓 `node_modules` 可能来自**另一条发布线**（Vue 2.7.14），而 RC 线 lockfile 锁 Vue 2.6.12。`build/vue-native-prop-types-loader.cjs` 对 `vue.runtime.esm.js` 做 hash pin，版本不符直接 `throw new Error('Revalidate the native prop type adaptation before changing the pinned Vue version')`。
- 解法：在 worktree 里真装一次依赖 `yarn install --frozen-lockfile --offline`（缓存命中约 12s）→ 得到 2.6.12；**不要**靠符号链接复用原仓 node_modules。
- 构建：`node build/version.js && node --max_old_space_size=4096 node_modules/@vue/cli-service/bin/vue-cli-service.js build`（不带 `--report`）。
- `build/version.js` 会回写 `public/config.json`，提交前必须还原。

## 验收与交付边界

- 必测分支矩阵：药师/路径 × 审核/取消 × （正常、未提交、已审核、启用中、缺入径出径标准、已作废）。
- 本次（DFHIS-33284）后端 JUnit 6/6、前端 jest 9/9 通过；152 门户 + devDebug 灰度 dist 的 E2E 卡在「页面未挂载」，未定位根因 —— 后续接手先读 `e2e/result.json`、`evidence/screenshots/<工单>-error.png` 与本地静态服务日志，不要假设是应用缺陷。
