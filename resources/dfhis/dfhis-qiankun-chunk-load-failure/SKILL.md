---
name: dfhis-qiankun-chunk-load-failure
description: 云HIS 子应用按需异步组件 chunk 加载失败（门诊医生站「检查分类」点了没反应、「组套」白屏抽屉，切患者或反复点击都不恢复、必须整页刷新；控制台有 chunk-*.js/.css 404、load failed with status 404、jianYanJcRef 加载超时）的根因链与修法。用于 qiankun 动态 script、import-html-entry scriptCache、Vue 2 异步组件工厂失败锁死、发版后旧会话 chunk 404、df-web-main child-view 自定义 fetch、lazyComponent 重试与工厂复位相关需求或排障。触发词：chunk 404、ChunkLoadError、白屏抽屉、组套白屏、检查分类打不开、scriptCache、factory.owners、import-html-entry、queBaoRefByShow、ensureAsyncRef、153分钟、切患者后旧任务误关抽屉、超时重挂不重试、404 事件误熔断、关闭重开后旧请求迟到 404、挂载任务代次隔离。来源 DFHIS-33364（2026-12-01，新疆佳音医院；修复在流水线评审中）。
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

## 修法（计划口径，`ready_to_build`）

1. **门户**：`start({ fetch: createQiankunResilientFetch() })`。只对 `/apps/<id>/(js|css)/chunk-*` 的临时错误做最多 2 次退避重试（在进 `scriptCache` 之前化解）；404 不重试，派发 `dfhis:subapp-chunk-load-error` 事件。
2. **子应用**：
   - `lazyComponent()` 包装 `() => import(...)`：失败时 `resetAsyncComponentFactory` 复位工厂，再由 `importWithRetry` 重拉；
   - `ensureAsyncRef` 替换 `queBaoRefByShow`：首轮等待 + 404 快速熔断 + 卸载后重挂重试；
   - `watchSubAppChunkError` 同时监听门户自定义事件与 `unhandledrejection`，保证子应用单独运行时也生效；
   - 抽屉（`drawerZuTao` / `drawerLiShiBingli`）在最终失败时关闭并提示，不留白屏。
3. **不做**：不改 `node_modules` / `package.json` / 锁文件；不自动 `location.reload()`；不碰非 chunk 的业务接口请求。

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

**候选里已出现的机制（转录自流水线 dispatch 14 / 16 的编辑清单，未读源码、未验证）**：

- `attempt` 轮次：超时卸载重挂时递增，旧轮次迟到的 404 / 失败不熔断新一轮（第 5 条证明它单独不够）；
- `setVisible` 回调里置 `task.internalRemount`：`ensureAsyncRef` 超时重挂会短暂 false→true，抽屉 watcher 不能当成用户关闭去作废正在重试的任务；
- watcher 的关闭分支调 `cancelDrawerMountTask(refName)`：用户关闭才作废并移除任务，重开必开新任务；
- 工厂执行代次 `execSeq`：旧一轮失败后的 `resetAsyncComponentFactory` 只在执行代次未变时才复位，不清除新一轮在途状态。

## 验证

- 单测：用真实 Vue 2.7 `resolveAsyncComponent` 走一遍「失败 → 复位 → 恢复」；Node 侧测 fetch 重试与 404 通知。
- 现场：DevTools Network 把某次 `chunk-*.js` / `chunk-*.css` 拦成 502（应自愈打开）与 404（应关抽屉、明确提示刷新、不白屏）。

## 证据与边界

- 来源：`DFHIS-33364/PRD_AND_CODE_ANALYSIS.md`（2026-12-01 12:08，Antigravity 分析，状态 `ready_to_build`）。修复尚未落地，端到端效果未验证。
- 评审轮未重读 `qiankun` / `import-html-entry` / Vue 源码；行号对应 `release_2.15.3_250515`（`df-web-main` `f6c72d01`、`df-web-menzhenysz` `73834c4f`），其他版本线可能不同。
- **流水线状态（2026-12-01 14 点后第三次核）**：修复仍在 `his-deliver` 评审中，没有 `delivery.json`，也没有 `his-deliver-status-ready.json`。dispatch 2 报错、4 / 8 / 11 / 14 / 16 是修订、6 是风险分析、7 / 10 / 13 / 18 是评审 `fix`；20 与 22 都不是评审结论，`result.json` 只有 `engineer CLI 调用超时（900s）`，即回应第 4 次打回的编码模型调用连续两次超时（处置见 `his-deliver`「`blocked` 的两类常见原因与恢复」：先按报错用 `ranges` 缩上下文，单轮确实重再把 `HIS_DELIVER_MODEL_TIMEOUT` 调到 1800；本轮未核该单是否已调）；24 已启动未出结果。上一轮核对的候选带 `ownerKey`、`isCurrent`、`task.invalidated`、在途加载记录 `{ name, ownerKey }` 与 `chunkNames`；dispatch 14 / 16 又加了上面「候选里已出现的机制」（只读了编辑清单，未读候选源码）；dispatch 18 的结论是打回清单第 5 条，回应它的新候选未出。上面「打回清单」转录自四次评审结论，最终形态与端到端效果都还没有证据，到 `stage=ready` 后回填本节与「修法」。
- 原分析实测：预发当期 `app.*.js` 引用的 98 个 JS chunk 全部 200，排除了「路径拼错」这一解释；截图 1 的时间戳（11-30 11:38）早于 12-01 的部署，与截图 2 的 chunk 404 吻合。
