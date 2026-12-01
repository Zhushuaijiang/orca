---
name: dfhis-vte-metrics-embed
description: 修改、评审或排障 df-web-vte 与 qc-ai（qc-web-vue3）VTE 防治指标看板授权单页挂载（/metrics、/metrics/:tab、metrics-single、VteMetricsHost.vue、metrics-embed.mjs、VteMetricsEmbedPage.vue、postMessageChannel.ts）、qiankun 双层路由（his-portal.mjs 外层 VueRouter + app.js 内层 abstract VueRouter）下无患者上下文菜单路由查询参数竞态丢失报 404 或动态段 :tab 被裁剪、Vue 3 嵌入目标页经 window.parent.postMessage 传入 ref/reactive 响应式 Proxy 触发 DataCloneError 回滚 ready 状态且 jsdom/vi.fn() 单测双盲区、BFF 短时效票据 postMessage（QC_SDK_READY/QC_SDK_INIT/VTE_OPEN_WORKBENCH）与通用页面嵌入授权码（embed_key + metricsUrl）双模鉴权、以及 HIS 17 项 VTE 指标菜单权限 SQL（8204 目录 / 82040001~82040017 / vte-metrics 角色）时使用。触发词：VTE 指标看板、vte-metrics、vte-metrics-embed、VteMetricsHost、VteMetricsEmbedPage、postMessageChannel、DataCloneError、structuredClone、Vue reactive Proxy、metrics-single、/metrics/:tab、metricsUrl、qcMetricsUrl、qcMetricsKey、embed_key、metrics/embed-ticket、QC_SDK_READY、QC_SDK_INIT、VTE_OPEN_WORKBENCH、qiankun 挂载路由查询参数竞态丢失、单页 :tab 路径裁剪、8204、vte-metrics 角色。
---

# DFHIS VTE 防治指标授权单页挂载与 qiankun 双层路由防坑

来源：`df-web-vte` 2026-11-28 `vte-metrics` 迭代与返工修复链路（`cadfad8` → `a00a0ea` → `282dac8` → 返工修复 `6406dda` / `release_2.15.3_250515` `8a343df`，均已双分支推送远端），以及 `qc-ai` 同日目标页嵌入返工修复（`fix/embed-postmessage-clone` `9b8fcab5`，2026-11-28 18:46 推送 `gitlab/master`）。

## 坑 1：qiankun 嵌入无患者上下文页面时，先 `controller.navigate` 再 `router.replace` 导致 query 竞态丢失与首帧 404

### 场景

`df-web-vte` 在 HIS 门户下采用双层路由：外层 `src/integrations/his-portal.mjs`（`history`/`abstract` `VueRouter`）接收菜单路由并调用 `createPage`，内层 `src/app.js` `createInstance` 创建独立 `mode: 'abstract'` `VueRouter` 挂载页面组件。`/metrics` 与 `/metrics/:tab` 没有患者上下文（`portalContext()` 返回 `null`），且菜单路由可能携带 `?metricsUrl=...&embed_key=...` 走直连授权码模式。

### 错误做法

- 在 `src/app.js` `createInstance` 中，`context` 为空且 `embedded === true` 时先走 `await controller.navigate({ pageKey })`，指望后面的 `if (route && ... fullPath !== ...) await router.replace(route)` 再补全 query。
- `controller.navigate`（`src/core/controller.mjs:64-73`）调用 `applyPage(pageKey)`（`src/app.js:114-117`），只执行 `router.push(PAGE_PATHS[key])`（纯路径 `/metrics`，不带 `query` 也不带 `:tab`）。首跳即挂载 `VteMetricsHost.vue` 并执行 `mounted() → authorizeAndMount()`，此时 `this.$route.query` 为空，直连判断失败并立刻请求 `POST /api/winbff-binglizk/lc-vte/metrics/embed-ticket`；在未部署换票接口的环境直接返回 **404**，即使随后 `router.replace(route)` 也已产生首帧 404 与竞态。

### 正确做法

1. **内层首跳直达完整 `route`（`src/app.js:150-168`）**：无 `context` 但 `embedded && route` 时直接 `await router.replace(route); state.pageKey = pageKey; state.visible = true`，跳过 `controller.navigate({ pageKey })` 的无参中转；初始化末尾统一按 `state.pageKey = router.currentRoute.name || 'patient-workbench'` 同步。
2. **消费层双源兜底与序号防竞态（`src/views/metrics/VteMetricsHost.vue:107-161`）**：
   - `authorizeAndMount()` 同时从 `this.$route?.query` 与 `window.location.search` 读取 `metricsUrl`/`qcMetricsUrl` 及 `embed_key`/`key`；
   - 使用自增 `mountSeq` 在异步 `await` 返回和 `catch` 后校验 `seq !== this.mountSeq` 丢弃过时结果；
   - 监听 `'$route.fullPath'`，同组件实例切参数时重新执行 `authorizeAndMount()`。

## 坑 2：外层 portal 转发 `createPage` 硬写 `PAGE_PATHS[route.meta.pageKey]` 裁剪动态段 `:tab`

### 场景

`portalRoutes()`（`src/integrations/his-portal.mjs:15-31`）中全量看板 `/metrics`（`name: 'metrics-dashboard'`）与授权单页 `/metrics/:tab`（`name: 'metrics-single'`，`meta: { pageKey: 'metrics-dashboard', singlePage: true }`）共享同一个 `meta.pageKey`（`PAGE_PATHS['metrics-dashboard'] = '/metrics'`，`src/core/protocol.mjs:14`）。

### 错误做法

`his-portal.mjs` 的 `activate()` 调 `createPage` 时一律传 `route: { path: PAGE_PATHS[route.meta.pageKey], query: route.query, hash: route.hash }`。结果 `/metrics/assess` 等动态路径被裁成 `/metrics`，内层 abstract router 命中 `metrics-dashboard` 而非 `metrics-single`，`:tab` 丢失且 `parseSinglePageFlag()` 判成 `false`（退化为全量看板）。

### 正确做法

- 在 `src/integrations/his-portal.mjs:287-294` 针对动态子路由保留参数段并 URL 编码，原样透传 `query` 与 `hash`：
  ```js
  route: {
    path:
      route.name === 'metrics-single' && route.params?.tab
        ? `/metrics/${encodeURIComponent(String(route.params.tab))}`
        : PAGE_PATHS[route.meta.pageKey],
    query: route.query,
    hash: route.hash
  }
  ```
- **通用检查项**：后续在 `df-web-vte` 新增任何「多个路由共享同一 `meta.pageKey`」或带动态参数的 portal 路由时，必须同步检查 `his-portal.mjs:287-294` 的 `route.path` 构造，禁止假定 `PAGE_PATHS[pageKey]` 无损等价于原始路由。

## 坑 3：嵌入目标页（`qc-ai` Vue 3）经 `postMessage` 传 `ref` 响应式 Proxy 触发 `DataCloneError` 与单测双盲区

### 场景

`qc-ai` 的 `qc-web-vue3` 嵌入目标页（`VteMetricsEmbedPage.vue`、`QCPanelEmbedPage.vue`、`StandaloneQCPanel.vue`）均复用 `qc-web-vue3/src/pages/qc-panel/postMessageChannel.ts` 的 `createParentMessageChannel().post(data)` 向 HIS 宿主父窗口发送 `QC_SDK_READY` / `QC_SDK_ERROR` / `VTE_OPEN_WORKBENCH` / `QC_PANEL_PROBLEM_CLICK` 等消息。

### 错误做法

- **直接把 Vue 3 `ref` 深层响应式字段塞进 `channel.post()`**：在 `qc-web-vue3/src/pages/vte-rules/VteMetricsEmbedPage.vue:65,122-132`（`HEAD=73c92ba4` 返工前源码）中，`embedContext` 是 Vue 3 `ref<VteEmbedContextResponse | null>(null)`，赋值 `embedContext.value = await vteMetricsService.getEmbedContext()` 后，`embedContext.value.allowedDepartments` 已被深层包装为响应式 `Proxy(Array)`；随后在同一个 `try/catch` 内直接调用：
  ```ts
  channel.post({
    type: 'QC_SDK_READY',
    scopeLocked: embedContext.value.scopeLocked,
    allowedDepartments: embedContext.value.allowedDepartments,
  })
  ```
- **只在单点调用方兜底、未加固公共通道**：此前 `qc-web-vue3/src/pages/qc-panel/StandaloneQCPanel.vue:142-144` 已踩过同一坑（注释写明 Vue props/行对象可能是响应式 Proxy，会被浏览器 structured-clone 拒绝）并做了单点 `JSON.parse(JSON.stringify(raw))`，但 `postMessageChannel.ts:45-48` 仍裸调 `targetWindow.parent.postMessage(data, trustedOrigin ?? '*')`，导致新接入的 `VteMetricsEmbedPage.vue` 二次复发（2026-11-28 `fix/embed-postmessage-clone` `9b8fcab5`）。
- **把父窗口通知放进初始化 `try/catch` 放大故障面**：在真实 iframe（`window.parent !== window`）中，`postMessage` 对 Proxy 抛出 `DataCloneError`，被 `activateSession()` 的 `catch (err)` 捕获并直接把 `ready.value = false`、展示全屏红色「VTE 防治指标嵌入初始化失败」且外发 `QC_SDK_ERROR`——即便票据鉴权与 `getEmbedContext()` 早已成功。
- **单测双盲区导致线上才暴露**：
  1. 组件测试（`VteMetricsEmbedPage.spec.ts`）跑在 jsdom 顶层窗口，`window.parent === window`，`postMessageChannel.ts:46` 的 `if (targetWindow.parent !== targetWindow)` 直接短路，根本没执行 `postMessage`；
  2. 通道单测（`postMessageChannel.spec.ts:7,20`）用 `parent = { postMessage: vi.fn() }`，普通 spy 不执行浏览器结构化克隆，传响应式 Proxy 也会假绿通过。

### 正确做法

1. **在共享出站边界统一剥离响应式 / 转为纯可克隆数据**：在 `createParentMessageChannel().post(data)`（`postMessageChannel.ts`）出口统一做深拷贝/去代理（如递归 `toRaw`/普通数组对象拷贝或 `JSON.parse(JSON.stringify(...))` 兜底，非可序列化对象不抛穿通道），同时调用侧避免直接把深层 `ref` 字段引用交给 `postMessage`（如先取原始 `ctx` 或拷贝 `[...(ctx.allowedDepartments ?? [])]`）。
2. **隔离「会话激活成功」与「通知父窗口」异常边界**：`getEmbedContext()` 成功后，不要让辅助通知 `QC_SDK_READY` 的异常反向回滚 `ready.value = false` 破坏已就绪页面。
3. **补齐带真实结构化克隆校验的回归单测**：对 `postMessageChannel` 及 Vue 3 iframe 嵌入页写单测时，必须把 `targetWindow.parent` 设成独立对象（`parent !== targetWindow`）并让 mock `postMessage` 显式调用 `structuredClone(data)`，用真实 Vue `ref`/`reactive` 载荷作为用例输入，确保响应式 Proxy 回归能被本地单测当场拦下。

## 双模授权与 HIS 17 项指标菜单口径

- **路由与抬头**：`/metrics`（`metrics-dashboard`）与 `/metrics/:tab`（`metrics-single`）在 `portalContext()`（`src/integrations/his-portal.mjs:36`）返回 `null`，在 `src/App.vue:63-68` 隐藏患者抬头；合法 `tab` 白名单（18 项，含 `in-hospital`、`monitor-screen`、`overview`、`assess`、`bleed`、`prevent`、`diagnosis`、`treatment`、`outcome`、`perioperative`、`cancer`、`follow-up`、`wells`、`air-wave`、`transfer`、`patients`、`reports`、`sql-reports`）定义于 `src/adapters/metrics-embed.mjs:3-22`。
- **双模鉴权优先级（`src/adapters/metrics-embed.mjs` + `VteMetricsHost.vue`）**：
  1. **通用页面嵌入授权码直连（优先）**：已解析有效 `http/https` 的 `qcMetricsUrl` 且存在 `embedKey` 时，直接构造 `{baseUrl}/vte-metrics-embed?tab=...&singlePage=1&parent_origin=...&embed_key=...` 挂载 iframe，不请求 BFF 换票（目标页兑换后自行 `history.replaceState` 隐藏 `embed_key`）。
  2. **BFF 短时效票据 + postMessage（回退）**：无 `embedKey` 时调 `POST /api/winbff-binglizk/lc-vte/{qcEmbedTicketPath}`（默认 `metrics/embed-ticket`），允许使用回包 `issued.qcMetricsUrl` 兜底补齐地址；**短时效票据绝不拼进 iframe URL**，待 iframe 发送 `QC_SDK_READY` 且通过 `isTrustedMetricsMessage(event, trustedOrigins)` 来源白名单校验后，用 `postMessage` 下发 `{ type: 'QC_SDK_INIT', token, tab, singlePage }`；并处理 `QC_SDK_ERROR` 与 `VTE_OPEN_WORKBENCH`（转发 `vteController.emit('open-workbench', { visitId, patientId })`）。
- **HIS 菜单与权限脚本（`docs/sql/17-vte-metrics-menus-permissions.sql`）**：199 环境已占用 `8203`（首页），故统一用 `8204` 作为「VTE防治指标统计」目录、`82040001~82040017` 作为 17 个指标入口（1 全量 `/metrics` + 16 单页 `/metrics/<tab>`），装配至应用 `820102`，新增独立只读角色 `vte-metrics` 并同时授权给 `vte-metrics` 与 `vte-configuration`（普通幂等 PG DML，不改已有 `8202*`/`8203`）。

## 已知观察边界（动到时先核实）

1. **`runtime-config.json` 的 `qcMetricsKey` 尚未透传**：截至 `6406dda`，`src/adapters/metrics-embed.mjs:67` 已读 `vteConfig?.qcMetricsKey`，但 `src/core/config.mjs:1-49` 的 `readConfig()` 仅解析并返回 `qcMetricsUrl`、`qcEmbedTicketPath`、`qcTrustedOrigins`，**未透传 `qcMetricsKey`**。若后续要在 `runtime-config.json` 中集中配置 `qcMetricsKey`（而非写在菜单路由 query），必须先补 `readConfig()` 透传与对应单测。
2. **单测覆盖缺口**：`tests/unit/metrics-embed.test.mjs` 与 `tests/unit/his-portal.test.mjs` 尚未覆盖 `createPortalInstance → createPage` 保留 `/metrics/:tab` 与 `query`、以及 `createInstance({ embedded: true, route })` 直跳免 404 的回归断言，后续再改双层路由应补齐。
3. **证据等级**：
   - `df-web-vte` 侧（坑 1、坑 2 与双模鉴权/菜单 SQL）：直接核读 `df-web-vte` `6406dda` 源码与 git reflog；尚未在本次评审中执行测试、构建或核验 `17-vte-metrics-menus-permissions.sql` 与 152/199 真机页面验收日志。
   - `qc-ai` 侧（坑 3）：直接核读主仓 `HEAD=73c92ba4` 返工前源码（`VteMetricsEmbedPage.vue:65,122-132`、`postMessageChannel.ts:45-48`、`StandaloneQCPanel.vue:142-144`、`VteMetricsEmbedPage.spec.ts`、`postMessageChannel.spec.ts`）与 `fix/embed-postmessage-clone` reflog（`9b8fcab5`，已推 `gitlab/master`）；因只读评审无 shell 权限，未执行 `git show 9b8fcab5` 核对其具体落点（在 `postMessageChannel.ts`、`VteMetricsEmbedPage.vue` 或双处修补）及单测运行结果，后续合并至主工作区后再按实代码复核。

## 关联技能

- `dfhis-cross-app-patient-context`（qiankun 跨子应用挂载顺序、路由竞态与患者上下文）
- `dfhis-menu-iframeview-blank`（HIS 菜单挂接 `/main/iframeView` 与三方 iframe URL 占位符口径）
- `dfhis-vte-workbench-score-authority`（VTE 评估工作台评分、签名与切回刷新口径）
- `qc-ai-vte-rules`（qc-ai 平台 VTE 规则/指标执行栈、SQL 报表与跨仓分工口径）
