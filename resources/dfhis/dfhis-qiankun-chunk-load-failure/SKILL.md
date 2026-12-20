---
name: dfhis-qiankun-chunk-load-failure
description: 云HIS 子应用按需异步组件 chunk 加载失败（门诊医生站「检查分类」点了没反应、「组套」白屏抽屉，切患者或反复点击都不恢复、必须整页刷新；控制台有 chunk-*.js/.css 404、load failed with status 404、jianYanJcRef 加载超时）的根因链与修法。用于 qiankun 动态 script、import-html-entry scriptCache、Vue 2 异步组件工厂失败锁死、发版后旧会话 chunk 404、df-web-main child-view 自定义 fetch、lazyComponent 重试与工厂复位相关需求或排障。触发词：chunk 404、ChunkLoadError、白屏抽屉、组套白屏、检查分类打不开、scriptCache、factory.owners、import-html-entry、queBaoRefByShow、ensureAsyncRef、waitAsyncRef、cancelAsyncRefWait、153分钟、切患者后旧任务误关抽屉、超时重挂不重试、404 事件误熔断、关闭重开后旧请求迟到 404、挂载任务代次隔离、零全局任务。来源 DFHIS-33364（2026-12-01，新疆佳音医院；含多次评审后形成的 v34 零全局任务方案）。
---

# 云HIS 子应用异步 chunk 加载失败：按钮静默 / 白屏抽屉

## 适用场景

- 门诊医生站偶现「检查分类」点击无反应、「组套」弹出整片白屏抽屉；同会话内切患者、反复点击都无法恢复，只能刷新（有丢失未保存病历草稿的风险）。
- 凡经门户 `df-web-main` 的 qiankun 承载、在 `/apps/<id>` 下裸写 `() => import(...)` 的按需组件（弹窗、抽屉），加载失败后都是同一类表现。

## 错误做法

- 把「点了没反应」当权限或接口问题排查，先去查 `checkQuanXianByYiZhuLxInMzBl` / 接口报文；真正特征在控制台的 chunk 404。
- 失败后用自动 `location.reload()` 兜底——会丢掉医生未保存的病历草稿。
- 只改子应用或只加 `<script>` 的 `onerror`：失败 Promise 已经进了 `import-html-entry` 的 `scriptCache`，同会话里不会再发请求。
- 去改 `df-web-menzhenysz/src/components/cmpJianChaCz.vue`：那是废弃副本，真页面是 `src/pages/menZhenBl/components/cmpJianChaCz/cmpJianChaCz.vue`。

## 根因链（`release_2.15.3_250515` 实读，四层叠加）

1. **门户层**：`df-web-main/src/components/layout/BasicLayout/portal/view/child-view.vue` 的 `qiankun start({...})` 没有配置自定义 `fetch`。
2. **加载层**：`qiankun@2.10.16` `dynamicAppend/common.js` 拦截动态 `<script>`，改走 `import-html-entry` 的 `execScripts(null, [src], proxy, { fetch, success, error })`：
   - `esm/index.js:135` 的 `scriptCache[scriptUrl]` 永久缓存失败的 Promise；
   - JS 脚本失败被过滤后，既不调 `success` 也不调 `error`（`:217-225`、`:316-332`）→ webpack 要等 120s 才抛 `ChunkLoadError`，表现为长时间静默；
   - CSS 404 则立刻 reject。
3. **框架层**：Vue 2.7 `resolveAsyncComponent`（`vue.runtime.common.dev.js:2656-2757`）加载失败后把 `factory.owners` / 失败状态锁死；异步组件工厂是 `components` 级单例，同会话永不重试。
4. **业务层残留**：
   - `cmpJianChaCz.vue` 的 `queBaoRefByShow` 3000ms 轮询拿不到 ref 即 `console.warn` 后返回 `null`，`ref?.open()` 被静默跳过，`showJianYanJc` 停在 `true`；
   - `menZhenBl/index.vue` 的 `ctrZuTao` 只置 `drawerZuTao = true` → 空白抽屉；
   - `mixins/asyncComponentInstance.js` 的 `getAsyncComponentInstance` 失败时未复位 `config.visible`，下次点击不会重挂。

## 判别口径

| 现象 | 结论 | 处置 |
| --- | --- | --- |
| chunk 404，且会话登录时间早于最近一次前端包部署 | 发版覆盖了旧 chunk（旧页面还在引用已被替换的 hash） | 重试无效；提示「资源已更新，请保存后刷新」，不自动刷新 |
| 5xx / 408 / 429 / 网络抖动 | 临时失败 | 退避重试后可自愈 |
| 长时间无反应后才报 `ChunkLoadError` | JS chunk 失败被 `import-html-entry` 吞掉，等 120s 超时 | 快速熔断 + 明确提示 |

- 判断是否发版所致：看 `/apps/<id>/config.json` 的 `branch` 与 `js/` 目录的 Last-Modified，再对齐截图里 token 的过期时间（签发时间早于部署即命中）。
- 工单标题里的「153分钟」指 `release_2.15.3` 分支（同理 151 = 2.15.1、161 = 2.16.1）；预发 `192.168.199.101:8015/apps/04` 是门诊医生站。
- 与「切患者后整页空白 / 页归属竞态」区分：本缺陷的判据是控制台 chunk 404，那类问题见 `dfhis-cross-app-patient-context`、`dfhis-menzhenysz-frontend-map`。

## 修法（v34 候选源码实读；R1 已过，尚未最终交付）

1. **门户**：`start({ fetch: createQiankunResilientFetch() })`。只匹配 GET 且路径为 `/apps/<id>/(js|css)/chunk-*.(js|css)` 的请求；网络错误（不含 AbortError）、408、429、5xx 最多额外退避重试 2 次，在进 `scriptCache` 之前化解。404 不重试，调用 `onStaleChunk` 并派发 `dfhis:subapp-chunk-load-error`；非 chunk 请求原样透传。
2. **子应用不再维护全局挂载任务表，也不用全局 404 事件主动熔断任务**：
   - `lazyComponent()` 包装 `() => import(...)`。每次工厂执行递增 `factory._loadGen`；只有当前代次才能 `resolve/reject`、写 `_failedGen/_lastError` 并调度工厂复位，旧代次迟到成功或失败都直接丢弃。`importWithRetry` 对 404 不重试，其他失败最多额外重试 2 次。
   - `resetAsyncComponentFactory()` 只在 `factory.resolved === undefined` 时清理 `owners/loading/error/errorComp/loadingComp`，已成功缓存的组件绝不清。
   - `waitAsyncRef()` 替换 `queBaoRefByShow`：按「Vue 实例 + key」维护单调 `_asyncRefSeq`，每次等待都检查 `!vm._isDestroyed && !vm._inactive && seq 匹配`。`autoOpen=true` 用于点击打开，开关已为 true 却无 ref 时先复位并 false → nextTick → true；`autoOpen=false` 用于 watcher 已打开的抽屉，只等待，绝不主动把开关置回 true。
   - 最终仍在有效代次且没有 ref 时才复位工厂、关闭当前界面并提示。404 或近期 chunk 404 提示「页面资源已更新，请刷新页面后重试」，其他错误提示可重试；旧等待失效后不得复位工厂、关闭新界面或弹旧错误。
   - 关闭时 `cancelAsyncRefWait()` 递增对应 seq，并只复位未 resolved 的工厂。全局事件与 `unhandledrejection` 只记录最近 404 时间戳，供任务自身失败/超时后的文案判断，不参与任务路由。
3. **接入点**：检查分类与病历页的 `components` 经 `wrapLazyComponents` 包装；组套/历史病历 watcher 的 true 分支用 `waitAsyncRef(autoOpen:false)`，false 分支取消等待；`asyncComponentInstance` 失败时复位对应工厂、恢复 `config.visible=false` 并区分 404 提示。
4. **不做**：不改 `node_modules` / `package.json` / 锁文件；不自动 `location.reload()`；不碰非 chunk 的业务接口请求。

## 流水线评审打回清单（写同类修复前先逐条设计）

`his-deliver` 对 DFHIS-33364 前四版候选连续四次给 `fix`（dispatch 7 / 10 / 13 / 18），理由是同一件事：**懒加载挂载任务没有按「归属 + 代次」隔离，测试用理想化事件跑绿但没覆盖真实时序**。下面每条都要有对应反例用例，否则评审还会打回。

1. **切患者**：患者 A 的旧任务超时或失败，不得关闭患者 B 已打开的抽屉、弹窗，不得弹 A 的错误。调用点（抽屉 watcher、`queBaoRefByShow`、`getAsyncComponentInstance`）不能只看 `this[drawerKey]` 为真就置 false。
2. **关闭再打开**：关闭要作废在途任务；重开算新的一次打开；旧任务迟到的失败不得关掉新一次打开的界面。只按 `refName` 缓存 Promise、失败时只判「当前是否打开」是不够的。
3. **超时重挂**：首轮 import 一直 pending，超时卸载重挂后必须真的再执行一次工厂。评审结论（未对 Vue 源码复核）：只切 `visible` 不复位工厂时，Vue 2 卸载旧 owner 后留下空的 `owners` 数组，重挂不会再跑工厂，第二轮只是再等一次超时；复位只在 reject 后触发的话，pending 场景永远到不了。重挂后首轮旧请求迟到的 404，不能把第二轮判成 stale。
4. **全局 404 事件**：门户广播与 `unhandledrejection` 派发的事件只有 `url` / `status` / `stale`，没有组件名和患者归属。不能让任意一个 404 事件把所有正在等 ref 的任务都置 stale；无归属事件的路由规则要显式设计（按在途加载记录推断），不能是「没推出组件名就接受任何名字」。
5. **同患者关闭后立刻重开（第 4 次打回，dispatch 18）**：把事件归属键做成「组件名 + `ownerKey` + `attempt` 轮次」仍然不够。旧首轮（`attempt=0`）还 pending 时用户关闭并立刻重开抽屉，新任务这三项与旧任务完全相同，旧请求迟到的 404 照样被新任务接收、判 stale、关掉新抽屉并弹刷新提示。**规则**：归属键必须带每次打开唯一的代次或任务标识（关闭即作废、重开必换新值），不能用会复位的计数器拼；只作废 ensure 任务（`cancelDrawerMountTask`）不够，事件和新任务要带同一个代次。

**测试写法（四版被打回的共同点）**：

- **错误做法**：给事件手工补上 `name` / `ownerKey` 再断言「无关事件不误熔断」；给「无关组件不误伤」用例显式传 `chunkNames`，绕开生产的默认推导路径；用很快 reject 的 loader 去测「超时后重试」；「关闭再打开」用例让旧请求永远 pending、只断言旧任务最终 aborted（第 4 次打回：测不到旧请求迟到 404 被新任务接收）；测试里直接 `h(factory)` 渲染懒组件，而页面经 `components` 注册，ref 名推导组件名、复位工厂的路径与生产不同。
- **正确做法**：事件用生产方真实派发的形态；超时分支才用永不 settle 的 loader，「旧任务迟到失败」用例必须让旧请求在新任务在途时真的 reject（404）；每个调用点至少一条「旧任务迟到失败 + 新任务在途」的用例；单 Vue 实例的恢复测试不算跨患者时序的覆盖；测试像页面一样经 `components` 注册懒组件（`wrapLazyComponents` 语义），任务管理逻辑照抄调用点（同一次打开内复用在途任务）。

**方案转折（v34）**：前四版的 `activeMountTasks`、事件总线路由、`ownerKey + attempt` 等机制不再继续叠加修补。全局事件没有天然组件/患者归属，靠不断丰富路由键仍会漏掉「同患者、同组件、同 attempt 的关闭重开」。v34 改为两个局部代次——工厂 `_loadGen` 隔离每次异步加载，Vue 实例 `_asyncRefSeq[key]` 隔离每次界面等待；全局 404 只留时间戳用于错误文案，不再决定任何任务生死。R1 对关闭重开旧 404、切患者、已 resolved 工厂保护及三处接线均判 pass，但最终交付与端到端验证仍未完成。

## 验证

- 单测：用真实 Vue 2.7 `resolveAsyncComponent` 走一遍「失败 → 复位 → 恢复」；Node 侧测 fetch 重试与 404 通知。
- 现场：DevTools Network 把某次 `chunk-*.js` / `chunk-*.css` 拦成 502（应自愈打开）与 404（应关抽屉、明确提示刷新、不白屏）。

## 证据与边界

- 根因来源：`DFHIS-33364/PRD_AND_CODE_ANALYSIS.md`（2026-12-01 12:08）。本轮另直接核读 v34 `his-deliver-plan.json`、候选 `lazyComponent.js` 全文与 dispatch 48 的 R1 pass 回执；评审轮未重跑测试、未做端到端验证。
- 评审轮未重读 `qiankun` / `import-html-entry` / Vue 源码；根因行号对应 `release_2.15.3_250515`（`df-web-main` `f6c72d01`、`df-web-menzhenysz` `73834c4f`），其他版本线可能不同。
- **流水线状态（2026-12-01 16:17 后核）**：dispatch 7 / 10 / 13 / 18 是仅有的四次评审 `fix`，20 / 22 / 24 为编码调用 900 秒超时；v34 改为上述零全局任务方案后，dispatch 48 R1 pass，回执明确覆盖迟到失败、关闭重开、切患者、已 resolved 工厂保护与三处接线。17 点后复核：dispatch 49 R2 pass，其后 52 / 54 无评审结论、55 / 56 均 pass，`his-deliver` 到达 `stage=ready`（`version=58`；编码 `kimi-code-cn/k3.1-pro`，风险与两轮评审由异构 `135-glm/glm-5.4` 承担，均 pass；报告 `his-deliver/evidence/3805ba96…/delivery.json`）。
  - **已交付（双仓，基线 `origin/release_2.15.3_250515`；转录自 `DFHIS-33364/CONTINUITY.md` 与 `delivery_comment.md`）**：
    - `df-web-main` `hotfix-DFHIS-33364` @ `08eefeda`。门户壳 `child-view.vue` 的 `qiankun start({...})` 原先没有注入自定义 `fetch`，`import-html-entry` 会把失败的动态 chunk 永久缓存成失败 Promise（`scriptCache[url]`）并吞错、不触发 `script.onerror`，所以网络波动或发版 404 之后同一会话一直挂起。新增 `src/utils/qiankunChunkFetch.mjs` 并注入 `fetch: createQiankunResilientFetch()`：只对 GET `/apps/<id>/(js|css)/chunk-*.(js|css)` 的 408 / 429 / 5xx 与网络异常退避重试（最多 2 次）；404 不重试，改派发 `dfhis:subapp-chunk-load-error` 事件；其余请求原样透传。
    - `df-web-menzhenysz` `hotfix-DFHIS-33364` @ `ed6f4d4`。`src/utils/lazyComponent.js` 落了 v34 方案（零全局任务队列，工厂 `_loadGen` / `_failedGen` + 单调代次 `_asyncRefSeq`；`importWithRetry`、`resetAsyncComponentFactory`、`wrapLazyComponents`、`waitAsyncRef`、`cancelAsyncRefWait`；不自动强刷页面，404 提示「页面资源已更新，请刷新页面后重试」）；`cmpJianChaCz.vue` 真身经 `components` 接入 `wrapLazyComponents`，`queBaoRefByShow` 委托 `waitAsyncRef` 并映射 8 个真实 `refName`；`menZhenBl/index.vue` 守护两个抽屉挂载、关闭时 `cancelAsyncRefWait`；`mixins/asyncComponentInstance.js` 补全 8 个弹窗 `componentKey`，失败时复位工厂并关闭 `config.visible`。
    - 验证：`df-web-main` 单测 12/12（Node 22），`df-web-menzhenysz` 单测 24/24（Node 18），两仓 `vue-cli-service build --mode test` 通过；全仓业务终审首轮发现 3 处局部映射 / 微任务竞态遗漏，回走 `his-deliver` 修正后复核通过。云效评论 `24689416`，状态「开发测试」。
    - **边界**：状态是「已推分支、待合入发布后实机验证」。两仓机制转录自任务记录，评审轮未读 diff，也没有在真实门户做过 502 / 404 拦截；复验步骤见任务目录 `delivery_comment.md` 第 4 节（502 放行后应自愈，404 应关抽屉并提示刷新，快速切患者与开关抽屉不串、不留白屏）。
- 原分析实测：预发当期 `app.*.js` 引用的 98 个 JS chunk 全部 200，排除了「路径拼错」这一解释；截图 1 的时间戳（11-30 11:38）早于 12-01 的部署，与截图 2 的 chunk 404 吻合。
