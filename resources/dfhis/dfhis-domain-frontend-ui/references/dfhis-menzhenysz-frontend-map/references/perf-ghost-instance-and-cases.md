# 弱 CPU 缓存、失活壳幽灵实例与专项缺陷案例

## 兆芯弱 CPU：缓存生命周期与 DTO 快照膨胀（2026-09-26 实证）

来源：DFHIS-32624 既有优化后真机排障；用户授权后已将精确提交正常推送并部署152；最终RC main `69a459f1`、menzhen `2c2d32f6`（含后续分块与编辑器加载器）。Jenkins门户#663、门诊#1229及Kubernetes就绪副本/真实脚本均核对。 完整取证与验收边界见 `<local-workspace>/his-architecture-perf-20260926/REPORT.md`。

- 嵌套 keep-alive 的缓存身份必须同时区分患者和页面。`bingRen.vue` 内层 `router-view :key="currentBingRenKey"` 会让同患者的病历/报告复用错误实例，出现实例仍工作但根 DOM 已脱离文档；恢复页面 fullPath 后，跨页与跨患者缓存回归通过。不得只检查 Vue 实例存在或加载遮罩消失。
- Vue keep-alive 已把非激活页 DOM 从文档移走，再于 `deactivated` 设置内部 `gridsMounted=false` 会销毁编辑器、下次全部重新创建并绑定 DTO；其性能和未保存编辑状态成本不能用 DOM 数下降掩盖。保留缓存实例，真实关闭交给正常销毁；已有弹窗主动拆过网格的情况仍走完整重绑兜底。停止外部 bridge/异步上下文的原生命周期清理必须保留。
- 子组件 activated 早于父组件 activated 回调；父组件自己维护的 `activated` 布尔值可能仍是 false。父级是否缓存失活应使用 Vue 的 `_inactive` 生命周期事实；跨患者切换必须回归，不能只测同一患者页签。
- `entity.originalValues={...entity}` 会把上一代 originalValues 再复制进去；处方→医嘱→处方展示引用可将其放大为巨型对象图。建立独立快照边界，递归排除 **快照内部的 originalValues 元数据**，保留所有业务值、数组顺序、日期以及编辑前基线；不得直接清空实体 originalValues 或删业务行。只读/编辑 DTO 与变更追踪快照不能混为同一对象。
- DevExtreme Vue 22.2.3 的配置子组件 mounted/beforeDestroy 会逐列加入相同集合路径，`$_applyConfigurationChanges` 再逐条全量 option。实机40列表变化曾产生38次 columns 提交、约534ms。共享适配层只合并连续同路径集合通知，保留非集合 reset、不同路径顺序及失败重试语义；不修改全局原型或不分版本盲补丁。
- 验收必须同时记录数据指纹/行数、真实 DOM 可见连接状态、相同操作轮次与点击到数据可见耗时。2026-09-26 修复在兆芯上同患者五次病历/报告切换中位约4.38s→0.34s，初始为源码等价脚本覆盖试验；同日正式部署后已复测指定路径。真实鼠标点击约0.36秒且长任务可达约300ms，不能把程序触发的≤60ms长任务结论套到真实操作；全站冷启动2倍仍未达标。错误缓存键导致的空白快速返回一律算失败；先把对照双方修到正确页面再比较性能。

- 公共资源加载器须区分“已加载”和“正在加载”：并发消费者在全局符号尚不存在时会重复下载/执行大型编辑器。按完整版本URL+资源类型合并**当前微应用实例内的在途Promise**；失败、超时、卸载释放记录以允许重试。不跨qiankun沙箱去重，不永久缓存已成功执行而导致下一沙箱缺全局对象。
- webpack不能无阈值按每个npm包拆首屏：152门户原130个构建入口脚本（128依赖+runtime+app），105个依赖请求不足10KB；初始依赖按框架/网格/公司组件/其他分组后为6个入口脚本，异步路由仍保留。请求数下降不等于整页同比提速，须测实际脚本与冷缓存会话恢复。
- Jenkins SUCCESS和deployment镜像已更新不等于请求已命中新版本：滚动更新期旧pod仍可提供旧HTML。验收等待新副本ready、旧副本退出，再核对HTML/Network app哈希；测试文件名不能代替版本证据。

- **同日完整页面验收纠正**：此前0.287～0.36秒样本后来确认编辑器为空白，只能作为表格/页签指标。公共qiankun原生编辑器规则修复（main RC90e44257）后，须同时断言editor实例、正文长度、可见编辑器DOM与处方/处置表格行。新受控试验两组编辑器均正常，仅比较失活销毁网格与正式保留缓存，真实鼠标+250ms就绪轮询五次中位4.414s→0.660s（约6.7倍）；严格冷缓存恢复14.60秒，未达全站启动2倍。详见dfhis-richedit-qiankun-sandbox及本轮architecture报告。

## 反复开/切/关病人整页假死：失活壳幽灵实例（2026-09-28 修复）

症状：打开病人、切换病人、关闭病人、切门诊病人列表，多轮后整个门户假死点不动。根因是 32624 两个提交叠加的回归：`d3a52443a` 把 `bingRen.vue` 内层 `v-if="activated"` 改 `v-show`（保渲染器），`8ba9136d0` 又把 key 从常量 `currentBingRenKey` 恢复为 `$route.fullPath`（修同患者病历/报告串实例）。**v-show + fullPath key 同时具备幽灵挂载条件**：Vue 2 失活组件的 render watcher 不停，失活患者壳仍响应 `$route` 变化重渲染，内层 router-view 按当前路由把**其他病人**的 MenZhenBl（含完整 RichEdit 编辑器、globalEvent/$bus 监听、Electron 上下文广播）挂进本壳 keep-alive 缓存，只有外壳销毁才释放。每开/切一个病人每个存活壳 +1 幽灵，几十轮后单次切换触发几十个僵尸实例重渲染+事件风暴 → 线性变卡直至假死。menZhenBl/index.vue:4484「mounted under inactive BingRen shell, strip Dx immediately」注释就是此前观察到幽灵的痕迹。

修复口径（RC_2.16.1_250514，已落地，勿回退）：

- **路由键冻结**：内层 router-view 绑 `:key="currentPatientRouteKey"`（不再是 `$route.fullPath`，也不再是常量 patientKey——两者分别有幽灵/串实例两种已知故障）。`$route` watcher 只在 `route.params.bingRenKey === this.currentBingRenKey` 时更新 key，离开到列表或其他患者时保留旧 key，失活壳重渲染退化为无操作。注意：该修复 2026-09-28 由两条线独立落地（远端 224e378f4 的 currentPatientRouteKey 方案与本地 innerRouteKey 方案），rebase 时以远端 currentPatientRouteKey 为准，勿再引入第二种实现。缓存 key 匹配用 `src/components/base/bingRenKeepAliveKey.js` 的 keyBelongsToPatient，回归测试 `tests/base/bingRenKeepAliveKey.test.js`（含"禁止回退 :key=$route.fullPath"源码锚点）。
- **App.handleRemoveCache 必须空值守卫**：`keepAliveInstance` 仅 mounted 重试 10×500ms 一次，失败永不重试；无守卫解构会向 $bus 调用方抛 TypeError → bingRen.routeColse 的 callback/next 不执行 → 主应用关闭链卡死 + 整个病人子树永久泄漏。修复后按需重新获取、拿不到静默返回（外壳 $destroy 会级联销毁内层 keep-alive 全部缓存，App 层才是真正的释放点）。
- **bingRen.handleRemoveCache 不得再 `this.keepAliveInstance = null`**（置空后永不重新获取，后续清理全失效）；缓存 key 匹配用 keyBelongsToPatient 路径段精确匹配，禁止 `new RegExp(key)` 子串匹配（mz_123 误匹配 mz_1234，关一个病人误毁另一个的缓存）。
- **df-web-main tab.js switchPatientTab**：Promise.race 的 1 秒超时定时器不会被取消，正常回调后仍用切换前捕获的陈旧 activeTabIndex 再 REPLACE_TAB+router.push 一次（快速连点写脏 tabsList）。成功/超时必须 settled 单次结算守卫。回归锚点 `df-web-main/tests/switchPatientTabSettleGuard.test.cjs`。
- **mzBingRenLb dxTableMethods.activated** setInterval 前必须 clearInterval：created 的异步初始化可能已 set 过，竞态会泄漏一个杀不掉的轮询（后台持续打 getJiuZhenXx 抢占主线程）。
- **关闭路径禁止遗留 debugger**：df-web-main portal/header/tabs/index.vue handleClickClose 的 next 里曾有 `debugger`（2026-04 测试遗留），DevTools 打开时每次关页签断住，表现为"点不动"。
- 排障取证：复现时跑 `window.__DFHIS_KA_PROBE__()` 看各壳内层 keys 数是否随开/切病人单调增长（幽灵特征），`Object.keys(window.globalEvent.funsList)` 看 RouteClose+mz_* 残留计数。

### 第二轮：遮罩泄漏 + 初始化门控悬挂（2026-09-28 下午，e783d5e6e 已推送）

幽灵修复部署后仍假死，形态变为「病人头/子菜单正常、病历区空白、整页点不动」。两条根因都在 32624 同日提交的初始化链路改造里，验收时不能以"页面曾显示过病历"排除——首开成功、重试成功才触发：

- **全屏锁遮罩泄漏（"点不动"的直接原因）**：`loadingFun` 是 `$loading({lock:true})` 服务实例，挂 document.body，组件销毁也不移除。`initJiuZhenBl`（menZhenInit.js）开遮罩 A，finally 里按布尔 `_loadingClosedByJieZhenPath` 决定跳不跳过关闭；catch→`await refreshNow()` 重试路径里 refreshNow 自开遮罩 B，jieZhenPath（menZhenjiuZhenHelper.js）关 B 却把布尔置 true → 遮罩 A 永不关闭。每经历一次「首开失败→重试成功」永久 +1 层全屏锁遮罩，多轮后整页点不动。修复口径：**标志必须记录被关的遮罩实例而非布尔**，各方 finally 用 `closedFlag !== ownLoading` 判断；老代码靠模块级 debounce 返回 undefined 意外规避，改成 await refreshNow 后暴露。取证：假死时 `document.querySelectorAll('.df-loading-mask.myloding').length` >1 即坐实。
- **waitForInitialView 无限等待（病历区空白的直接原因）**：`src/utils/initialViewReady.js` 只等 `hook:mounted/updated/activated` + beforeDestroy，无超时；predicate 无条件要求 6 个 ref，其中 `curChuangRef` 只在 `chuFangKlMs===1/2` 渲染。任一 ref 不出现 → `initJiuZhenBl` 永不执行。当时的修复是加 30 秒超时，并把 `curChuangRef` 按开立模式条件化。这个条件不够：页面 `chuFangKlMs` 默认就是 2，`showChuFang`/`showChuZhi` 初始仍是 false，检查处置 ref 还被无条件要求。双击预览因此进不了 `initJiuZhenBl`，点接诊却直接走 `jieZhenPath`。完整口径见下面第五轮。
- **回归测试**：`tests/menZhenBl/jieZhenLoadingGuard.test.js`（纯 node：waitForInitialView 行为测试 4 项 + 源码锚点 3 项，锚定"标志必须是实例比较""curChuangRef 必须条件化""必须有超时"）。
- **教训**：同一需求多人同日并行改同一文件时，推送前必 `git pull --rebase` 并通读他人新提交与本次修复的相互作用（本例幽灵修复与初始化门控是同天两条线）；「异步初始化门控」类改造必须自带超时+用户可见失败，无限等待在医院弱网/弱机下必然变现为"假死"。

### 第五轮：延迟挂载的检查处置/处方挡住双击预览（2026-09-29）

症状和第一轮一样：双击已就诊病人停在病历预览，正文、模板「无数据」、合计 0.00，点接诊才出现。`64fb4a3f` 上 `refreshNow` 和编辑器延迟绑定都已经在，版本对了也仍然空白。

`initializeRecordView` 用 `waitForInitialView` 等齐 ref 才调用 `initJiuZhenBl`。检查处置、处方的 ref 在 `showChuZhi`/`showChuFang` 变成 true 之后才出现，而这两个标志要等 `initJiuZhenBl → jieZhenPath → triggerLazyLoad`。门控和挂载互相等待。点接诊走 `btnJieZhen(true)`，不经过这道门。

首屏只等病历、体征，以及 `gridsMounted && !deferGridsForChangYong` 时的诊断。检查处置只在 `showChuZhi` 时等，处方只在 `showChuFang && chuFangKlMs` 为 1 或 2 时等。回归 `tests/unit/menZhenBl/initialRecordLoad.spec.js`。

### 第三轮：keep-alive 墓碑（tombstone）复用已销毁实例（2026-09-28 傍晚，97c990586 已推送部署）

用户必现路径：「打开→关闭→回列表」两轮后第三次打开必卡死；另有「来回切病人已填内容丢失」「切回病人整页空白」。CDP 受控实验（/tmp/dfhis-freeze-repro/controlled3.mjs，直接向 keep-alive 实例要 cache/keys 账簿）证实机制：

- **墓碑诞生**：关闭病人时 App.handleRemoveCache「$destroy + delete cache + splice keys」本身正确，但同一 tick 内子应用因 vuex 状态同步（delTab→SET_KEEP_ALIVE_LIST 等）重渲染，keep-alive 在 cache miss 分支把**已销毁的 vnode 重新写回缓存**（Vue 2.6 keep-alive render 的 `cache[key]=vnode` 不检查 `_isDestroyed`）→ cache/keys 里留下 `destroyed:true` 墓碑，外层（BingRen 壳）和内层（MenZhenBl）都会发生。
- **墓碑引爆**：重开同一病人 cache HIT 命中墓碑 → 复用已销毁实例。**DOM 还在所以页面看着正常，但实例已死：所有交互无响应（假死）**；或伴随新建实例后页签/URL 状态错乱（URL 是病人页、页签栏是列表、病人页签消失）。病历内容"丢失"也是同一机制（墓碑复用/重挂载）。
- **修复口径（勿回退）**：`pruneDestroyedCacheEntries(keepAlive)`（`src/components/base/bingRenKeepAliveKey.js`）——清 cache/keys 中 `componentInstance._isDestroyed` 的条目；在**两个入口**调用：① App.vue `$router.beforeEach`（外层，导航前，含 keepAliveInstance 惰性重取，beforeDestroy 摘除守卫）；② bingRen.vue `$route` watcher 回壳分支（内层，更新 currentPatientRouteKey 前）。要点：**修点选在"复用前清理"而非"消灭竞态"**——先销毁后删缓存的窗口无法从业务侧消除，但墓碑只要在渲染前被清掉就无害。
- **实证对照**：修复前 C1 关→墓碑、C2 开→复用死实例、C3 开→URL/页签错乱卡死；修复后同一脚本三轮全干净（每轮关闭后 outerKeys 回到 `[/mzBingRenLb]`，第三轮打开为全新实例），funsN 全程 38↔43 对称。
- **排障利器**：`document.querySelector('#micro-app').__vue__.keepAliveInstance.{keys,cache}` 直接读外层 keep-alive 账簿；BingRen 壳 `inst.keepAliveInstance` 读内层。`__DFHIS_KA_PROBE__` 在 qiankun 沙箱下从顶层 window 拿不到，用 `.__vue__` 链更可靠。
- **关联**：住院医生站（df-web-zhuyuanysz）`tablist/bingRen.vue setTabOpen` 在门诊菜单切换时 index=-1 对 undefined 赋 isOpen（每轮 5 条 uncaught），已加空值守卫（zhuyuanysz 3323d1ca4）。

### 重开同患者后手动关闭抛 `Cannot read properties of undefined (reading 'on')`（2026-11-16，15.3 / SP20 / 16.1 三线同源）

必现：打开患者 → 完成医嘱自动关闭 → 重新打开同一患者 → 手动关闭报 `Uncaught (in promise) TypeError: Cannot read properties of undefined (reading 'on')`。栈为 `chunk-framework` → `_init` → `new a` → 组件 `$alert`，说明崩在**实例构造期**，不是 RouteClose 回调本身。也别先套上文 keep-alive 墓碑/假死链——那个表现为页面假死无响应；本例是构造期 TypeError，本次修复会话已显式排除墓碑为直接原因。

根因：`src/assets/js/clean.mixin.js` 的 `vueInternalProperties` 白名单漏了 Vue 2.7 的 `_scope`。`destroyed` 后 800ms 延迟清理把它删掉；迟到生命周期 `callHook → setCurrentInstance → vm._scope.on()` 抛错，随后新建的弹窗实例同样失败。自动关闭走 `closeMenZhenBlTab` → 门户 `RouteClose<patientKey>` → `bingRen.routeColse`；门户 `onDelTab` 当前是导航离开、不发 RouteClose，App 保留 BingRen 壳（`_inactive=true` 仍存活，同患者 keep-alive 实例被复用），所以"重开后再手动关闭"才暴露。

**发布面（别当成单线问题）**：2026-11-16 逐分支核对，`release_2.15.3_250515`、`release_2.15.3_SP20_261013`、`RC_2.16.1_250514` 三条的 `src/assets/js/clean.mixin.js` 是同一 blob `11a437b7`，均未保护 `_scope`；`main.js` 均全局 `Vue.mixin(cleanMixin)`、`yarn.lock` 均锁 Vue 2.7.16，关闭链 `bingRen.vue`/`App.vue`/`closeTabBlockerCoordinator.js` blob 也相同——三条都受影响，同一提交可干净 cherry-pick。也不是近期引入：`clean.mixin` 自 `c6c801593` 起就删 `_scope`，Vue 2.7.16 自 2024 年锁进 `yarn.lock`；DFHIS-32624 的 `64fb4a3f5` 只补了 `__v_skip`/`_watchers`，别把本次报错算成新回归。

**SP19 不能照抄同一提交**（同日实证）：`release_2.15.3_SP19_tag_260830` 同样受影响，但它的基线**不含** DFHIS-32624 的 `64fb4a3f5`，白名单里 `_scope` 和 `__v_skip` 都缺。pick 同一条修复后 `patientCloseLifecycle.spec.js` 会挂在 `expect(shell.__v_skip).toBe(true)`（spec:202），6 个 `_scope` 用例全过——这是基线缺前置项，不是修复无效。必须把 `_scope` 与 `__v_skip` 一起补进同一个 cherry-pick 提交并 amend，因此 **SP19 的 `clean.mixin.js` 与另外三条不同（多 `__v_skip`）**，别再按"四线 blob 应一致"去校验。归属口径见 `his-release-merge` §4「第三类归属」。

修法：`_scope` 加进白名单（`$destroy` 已 `stop()` scope，延迟清理照常释放业务数据），不要改成取消延迟清理或全局 markRaw。回归 `tests/unit/patientCloseLifecycle.spec.js`：首次关闭 / 自动关闭后同患者重开再关闭 / 取消保留页面与监听 / 其他患者不受影响 / `_scope` 迟到生命周期受控。机制与受控复现配方见 `dfhis-frontend-unit-test-guide`「Vue 2.7 销毁清理」节。

**交付状态（2026-11-16，勿重复合并）**：修复提交 `0cae70c8` 只含 `src/assets/js/clean.mixin.js`（+3 行：两行注释 + `'_scope'`）与 `tests/unit/patientCloseLifecycle.spec.js`，已同一提交 cherry-pick 推送到三条发布线：15.3 `823361308`、SP20 `9a732e96a`、16.1 `d3d7568cb`，各线定向 Jest 7/7、`git ls-remote` 回读与本地一致。再遇同现象先核目标线是否已含 `'_scope'`；`FIX_RESULT.md`/`MERGE_RESULT.md` 与 `.merge-evidence/` 只留在工作区，未提交。

同屏出现的 `ws://127.0.0.1:17790/ws` 连接失败是容器 WebSocket 噪声，与 `reading 'on'` 无因果，不要顺着它排查。

### 西成药两个页签且表格「无数据」（release_2.15.3 对照 RC_2.16.1，2026-09-29）

正常是一个「西成药」页签、表格一行空白（默认药房、总价 0）。`cmpXiChengCfNewTemp.bindYpXcyDataSource` 必须写 `cfData.duLiFl` / `cfData.chuFangId`。发布线若写成未定义的 `curCfData`，绑定在清空表格之后、补空行之前抛 ReferenceError；`cmpChuFangNew.bindChuFangDataSource` 的 catch 再 `addChuFangTab`，于是两个都叫「西成药」的页签，选中页停在 dx-table「无数据」。RC `7429ad9c8` 用的是 `cfData`，没有这个现象。回归锚点在 `tests/menZhenBl/emptyRowDedupe.test.js`。

### 第四轮：空处方打开出现两行空白行（2026-09-28 晚，7429ad9c8 已推送部署）

- 现象：打开空处方病人，西成药表格两行空白行（连续序列号 yiZhuId）。CDP options.methods 打点实证：`editableTabsValue` watcher（cmpChuFangNew.vue:2207，xcy 分支无 in-flight 守卫）与 `bindChuFangDataSource` catch 路径（:1200 的 $nextTick handleTabsClick）**同 tick 各触发一次 handleTabsClick→bindYpXcyDataSource**；空数据分支的 `addTableDataRow` 内部要等序列号接口（异步推 row），两个并发调用各推一行。bind 开头的 `tableData.splice(0)` 防不住——行是在两个 bind 同步阶段之后才推入的。
- 修复口径：空数据分支用 `runOnceInFlight(this, '_addEmptyRowInFlight', () => this.addTableDataRow())`（`src/pages/menZhenBl/utils/emptyRowDedupe.js`，实例级在途 Promise 去重，结算后释放）。测试 `tests/menZhenBl/emptyRowDedupe.test.js`（行为 3 项 + 源码锚点）。
- **调试教训**：Vue 2 组件 methods 在 initMethods 时 **bind 到实例自有属性**，包 `Object.getPrototypeOf(inst)` 拦截不到——CDP 打点必须包 `inst.constructor.options.methods.xxx`。
- 152 验证：修复前 mz_159281 tdLen=2（连续 yzId），修复后 mz_159280 tdLen=1。
- 另注：F5 会话恢复（vuex-persistedstate 还原页签）后若手动改 URL 到列表，会造成 activeCaiDan=病人页签但路由在列表的错位状态，此时双击行打开会报「服务端错误」（业务级，BFF 返回）——属测试环境污染+业务锁残留，非本轮引入，复现前先关干净页签。

## 草药嘱托下拉宽度与已知缺陷（DFHIS-32503）

- cmpCaoYaoCf.vue 草药嘱托下拉：df-autocomplete 弹层宽度被 df-ui 内联固定宽度钉死 → 挂独立 popper-class（cy-zhutuo-suggestion）+ 页面级非 scoped 样式 `width:auto!important;min-width:130px;max-width:560px` 覆盖，不改共享组件；悬浮全文用默认插槽 `:title="item.value"`。
- 存量缺陷（未修，待另提单）：常用语名称为空时 querySearchAsync1 过滤抛 `Cannot read properties of null (reading 'includes')`。

## 生命体征行模板解析同源（DFHIS-32905，2026-10-27）

症状：门诊病历生命体征行只显示内置默认 8 项（体温/血压/血糖/脉搏/血氧/身高/体重/BMI，无呼吸），保存却报「请填写生命体征信息：呼吸」；刷新后呼吸出现。

- 显示项来自 `gy_binglimbmx` 的 `teshubz=2` 明细，`tiZhenModel.js` 的兜底默认列表**不含 huXi**；保存校验 `mengZhenCommonHelper.StepOfTiZhenValidate` 独立按模板 `shiFouBt` 必填。两侧模板来源不一致就会出现「看不见却必填」。
- 正确口径：模板定位键 `(chuZhenBz, jiuZhenKsId, yuanQuId)` 一律取本次就诊 `curJiuZhenBl.dtoZjJiuZhenXx`。仓内参照实现：`bingLiCom.vue:342-361`、`cmpPingGu.vue:2223-2249`、`bingLiChaXun/tiZhengXx.vue:126-147` 都直接 `bingLiComCache.getBingLiMb(...)`。
- 反例（已修）：`cmpTiZhen.vue setBingLiMbDataSource` 曾丢弃入参改调 `this.getBingLiMb()`，而该 mixin 用组件本地 `activePatient` 快照（`menZhenPatientInit` created 时 cloneDeep）取三键，快照早于就诊补全时向后端漏传 chuZhenBz；后端 `BingLiMbDslRepositoryImpl.getBingLiMb` 在 chuZhenBz 为空时**不加条件且 fetchFirst() 无排序**，会命中任意模板。
- 修复模式：纯函数 `utils/tiZhenTemplateParams.js` 解析入参（急诊 mengJiZhuBz='0' 仍固定 2；非急诊缺 chuZhenBz 返回 null）；组件缺参时不发请求保留现列表，异常只记日志不写错模板。回归 `tests/menZhenBl/tiZhenTemplateParams.test.js`（plain node）。
- 注意：`chuZhenBz` 语义是 1 初诊 / 0 复诊 / 2 急诊（`bingLiCom.vue:177`），写用例与注释别写反。
- 急诊口径与保存校验仍非严格同源（校验用就诊原值），属存量；村医 `df-web-cunyigzz` 同构副本未修（另立项）。

## AI 实时处方删除态（2026-10-28，SP20/15.3/16.1）

`dfaiElectronAgentTools.js` 的 `prescription.list` 读取 `curChuangRef.dtoMzChuFangList` 实时开立区内存态，未保存的导入/删除也会反映在这里。`isRemovedRow` 必须同时排除 `2`、`'2'`、`'Delete'` 与 `zuoFeiBz=1`；只判断 `'Delete'` 会把已删除药品继续当作当前处方，导致模型以“不得重复”为由拒绝再次推荐。回归必须直接调用 `extractPrescriptions`，覆盖数字删除态和字符串删除态，不能只测目录匹配。

## 病历模板数据绑定 getShuJuBdSjs 缺键 eq(null) 报错（DFHIS-33029，2026-11-03）

新疆佳音「门诊医生站诊间挂号偶发性报错」。症状：诊间挂号完成后自动跳接诊页，弹「数据库异常（如 eq(null)查询、主键重复定义等）」；部分医生完成接诊后医生站卡死需刷新。

- **异常回执即可定位**：云效错误回执 `java.lang.IllegalArgumentException: eq(null) is not allowed. Use isNull() instead`、`exceptionPosition: /moBanGl/getShuJuBdSjs`，businessStackTraces 逐行指后端类与行号。排障第一步核请求体有无模板键 `moBanDm/moBanLx`，再对行号读源码。
- **根因链（竞态型"偶发"）**：跳挂号后进入接诊页时 `bingLiCom` 在病历模板信息 `moBanXx` 异步未就绪时就发起患者数据绑定（`bingLiCom.vue:1264/1274` 与 `moBan.js` 内绑定入口，共三处调 `getBingRenData`）→ POST `/winbff-linchuanggy/moBanGl/getShuJuBdSjs` 请求体缺模板键（`undefined` 被 JSON 序列化省略）→ BFF `df-bff-lingchuanggy MoBanGlController.getShuJuBdSjs` 透传（入口校验 `checkShuJuBd` 被注释，不起防线）→ df-mic-mobanku `mic-gy-mobanku .../moban/repository/dsl/impl/ShuJuBdDslRepositoryImpl.java:35/42/45` 对 null 执行 QueryDSL `eq()` 抛异常 → 全局拦截器弹"数据库异常"，接诊链路全屏 loading 不收敛（伴随 P2 卡死感）。
- **错误做法**：用 `isNull()` 替 `eq()` 或缺键时**跳过 eq 条件**——跳过即不过滤该列，会命中任意模板的数据，破坏"按指定模板绑定"的查询语义；恢复 BFF 被注释的 `checkShuJuBd` 校验（合法调用方会被误伤）；只改前端时序（无效请求仍在，后端对空入参仍无确定行为）。
- **正确口径（已交付 feature-DFHIS-33029，基线 origin/release_2.15.3_SP20_261013，前端 2bae930ee / 后端 3ed5696）**：双端。后端 `ShuJuBdDslRepositoryImpl` 加 `hasRequiredTemplateKey`——模板键任一缺失直接返回**空列表**（不碰 eq，语义收敛），另补空入参 null 安全；前端抽共享 `src/utils/moBanTemplateKey.js`（`hasMoBanTemplateKey`），`bingLiComCache.js`/`moBan.js` 三个绑定入口缺键**不发请求**、返回 `[]`，从源头消除竞态。P2「完成接诊卡死」不新增修复：SP20 基线已含全屏遮罩实例判等收敛（见上方"第二轮：遮罩泄漏"节）。
- **回归锚点**：后端 `ShuJuBdDslRepositoryImplTest`（JUnit4+Mockito null 矩阵 12 例）；前端 `tests/menZhenBl/moBanTemplateKeyGuard.test.js`（29 断言）。该 SP20 基线前端存量 jest 失败 523/526（唯一套件 `bingLiComReadiness` 3 例，基线既有）。
- **UI 零请求不能判通过（DFHIS-33073，2026-11-05 代码与只读运行实证）**：`bingLiCom.vue bindBingLiData` 只在 `jiuZhenZt===0` 时调用 `getBingRen`；保留中（1）不会触发目标接口。验证本缺陷须选未就诊（0）的可控合成患者，并断言目标请求数大于 0 且模板键齐全；保留中患者零请求或其他科室无数据只能记 blocked，不得写成 UI 主路径已通过。默认“本人”范围无数据时可切“全院”定位合成患者，再从行内就诊科室识别归属并切换当前科室后打开；不要点击跨科室“继续就诊”确认来凑主路径。

## 诊间挂号弹窗 E2E 自动化障碍（2026-11-03，主路径未走通，环境/自动化限制）

151 门户 + 本地 worktree（devDebug 挂载）验证「诊间挂号→接诊病历页→完成接诊」主路径时，testing worker 实验被四点障碍+一处结果挡死，属环境/自动化限制、非产品回归：

1. Playwright trusted click 不触发挂号弹窗内 Vue handler，需 `evaluate` 原生 `click()`；
2. 诊间挂号弹窗**不在 `.df-dialog__wrapper` 内**，按 CSS 容器判别失效，需按几何位置圈容器（从标题元素向上找容器、容器内找输入框）；
3. 弹窗内未选科室时【挂号】按钮 disabled，须先选科室；
4. CDP/Playwright 填就诊卡号后组件 v-model 不保持（值没挂进数据绑定）；
5. 即便提交挂号，其后 120s 未进入病历页。

结论记录为 blocked、不写「UI 已验证」；诊断截图（guahao-stuck 等探针产物）不上传真实工作项。复验要点：无 eq(null) 弹窗、挂号跳转后完成接诊按钮可点、模板绑定正常或安全降级；正向旁证=登录→病人列表→录就诊卡号期间 dbErrorSamples 为空、无缺模板键请求。壳/键盘类通用坑见 `dfhis-e2e-reuse` 与记忆 `yunxiao-e2e-151-shell-keyboard-traps`。

## 病历查询页 bingLiChaXun 连续点击卡死（DFHIS-DFHIS-33048，2026-11-05）

`pages/bingLiChaXun/index.vue` 的行点击 `handleCurrentChange` 与默认行 `handleCurrentChangeMoRen` 共用详情加载链；请求代次、就诊身份令牌、loading 收敛和 `search()` 400ms 默认行定时器竞态的具体修法见 `dfhis-frontend-async-loading`（单一来源）。本页特有的两条约束：`openJiuZhenRecord` 复用默认加载入口，加代次守卫时不能把它拦掉；AI 助手用 `requestedJiuZhenId` 指定就诊时，定时器只允许该行成为当前行，不能回落到第一行。

## 病历查询页未选病人自动请求（DFHIS-33272，2026-11-20）

- **场景与根因**：首次进入或清空病人后，`bingRenIds` 可能是 `null/undefined`，旧 `search()` 只用 `!== ''` 排除空串，表格首屏自动取数仍会执行；JSON 序列化又会丢掉值为 `undefined` 的键。df-bff-lingchuangzy 的就医记录 V2 链继续以空 `bingRenId` 调 df-mic-bingrenzsy 的必填 `@RequestParam`，最终报「请求数据有误: [bingRenId]不可为空」。该红字是下游必填参数异常，不要先归为现场包版本不一致。
- **错误做法**：只守按钮 `search()`，漏掉表格 `fetch-api` 自动入口；空参早退返回 `undefined/null`，让原 `res.list.length` 再抛错；或只改前端，留下直接调 BFF 仍报错的服务端入口。
- **正确做法**：`search()` 改为真值守卫；`getBingRenJyJl` 在无病人时直接返回与表格契约一致的空分页 `{list: [], total: 0}`；df-bff-lingchuangzy V2 service 同样对空 `bingRenId` 返回空分页、不触达下游。非空查询、就诊详情加载和 `requestedJiuZhenId` 默认行逻辑保持不变。
- **回归与实证**：前端 `tests/unit/bingLiChaXunNoPatientGuard.spec.js` 覆盖空串、`null/undefined`、正常 ID 与自动取数；本次修复 4/4，基线 3 例失败，后端定向测试 3/3 且基线失败。151 灰度 A/B 实测：修复包未选病人 0 次 V2 请求且无红字，基线包 1 次无参请求并报错。RC_2.16.1_250514 交付锚点：前端 `53d3c0b91`、BFF `17db82ff`；回迁其他发布线时按当前源码重新核对空分页结构。

## 诊断录入后页面跳回病历/光标被拉走：诊断变更链的隐式编辑器读取（DFHIS-33148，2026-11-16）

199 测试反馈「填写西医诊断后页面自动跳回病历内容区，光标被拉到处理意见，无法连续录入诊断」。按 199 部署线 `origin/release_2.15.3_250515`（@00a3e0be0）当前包插桩**不复现**（反馈 11-09，前端包 11-13 08:31、内核 11-13 06:37，旧内核已不提供），一度记 blocked；用户明确否决：「你去复现后修复，找到缺陷根本问题，说明原因。」**「当前构建不可复现」不是终态**：继续沿代码找隐式副作用，根因不在任何滚动/聚焦 API，而在诊断变更链无条件读病历编辑器。

- **根因链（按代码链推断）**：`cmpZhenDuanNew` 的 `tableData` deep watcher → `zhenDuanUpdated` → 无条件 `getShuJuBdArr()`（即使没有待同步申请单）→ `getMenZhenBingLiDataList()` → 编辑器序列化 `getSimpleText/getEditorRtf/getHtml/getXml`。新内核这些调用不动选区，旧内核的异步序列化可能恢复编辑器选区 → 页面滚回病历区、光标落进处理意见。反馈时段的旧内核已不可得，无法逐字 A/B，只能按代码链定根因。
- **修复**：`src/pages/menZhenBl/utils/zhenDuanSync.js` 新增 `getPendingJianChaCzList(tableData, newState)`（兼容 `New` 与 `'New'`）；`zhenDuanUpdated` 只在存在待同步（New）检查/检验申请单时才 `getShuJuBdArr()` 并回填诊断/病情概要，否则完全不碰编辑器。不要把回填逻辑删掉——有 New 申请单时仍需同步。
- **单测**：`tests/unit/menZhenBl/zhenDuanSync.spec.js`（Jest 只发现 `tests/unit/**/*.spec.[jt]s?(x)`；放 `tests/menZhenBl/*.test.js` 会 0 用例）。worktree 缺依赖时把主检出 `node_modules` 软链进来，不改 `package.json`/`yarn.lock`。构建会自动改 `public/config.json`，Node 22 还会重排 `index.vue`（约 318 行格式 diff），提交前必须还原，只留业务修复+测试。
- **本地 199 修复构建验证**：`dist` 用 `python3 -m http.server 8022 --bind 127.0.0.1` 起静态服务，Playwright 在真实 199 门户上 `context.route('http://192.168.199.101:8015/apps/04**')` → `route.fetch({url:'http://127.0.0.1:8022/<path>'})` → `route.fulfill({response})`，登录/接口/CDN 全走 199。场景必须凑齐：先在编辑器真实键入一次打开 firstEdit 校验面板、制造必填「诊疗意见」、再走真实诊断下拉 `@change` 链新增诊断并失焦。判据=容器 `scrollTop` 前后稳定（本次 686）、诊断落 疣/B07.x04、下一空行可继续录、校验面板仍高亮诊疗意见、`focus/selection.setSelection/scrollIntoView` 调用全 0、无保存/完成校验。
- **病历内核口径（199 CDN `df.richedit.min.js?v=1.0.1`，2026-11-13 06:37，内部 3.0.1113）**：唯一自动聚焦入口是 `validateDocument({showPanel, focusFirst})`，只有 `focusFirst && issues.length` 才走 `focusValidationIssue(issues[0])`（内部 `focus()` + `selection.setSelection`）；`validateAllEMRFields()` 只初始化/失效校验态、不聚焦；`_focusInvalidField` 只绑定校验问题面板条目点击；新版内核 `exportToBase64/getHtml/getXml/flushPendingChanges` 不移动选区。**本地仓 `df-web-signature-service/public/emr-editor/df.richedit.min.js` 与线上 CDN 不是同一版本**（线上 6,000,922B、本地约 6.7–7.0MB，API 家族都不同），比对前必须下载线上包按大小/md5 确认。
- **校验面板默认不显示**：`_setupValidationActivation` 初始 `setValidationDisplayEnabled(false)`，默认 `validationActivationMode='firstEdit'`，必须先在编辑器里真实键入一次才 setTimeout(0) 打开（只读态例外）。复现脚本没先键入时 `emptyFields=''`、`invalidFields=[]`、`panelVisible=false`，会误判「不复现」；`_adjustLayout` 只给 pagesContainer/ruler 加 `paddingRight:308px`，不聚焦。
- **应用侧链路**：诊断链本身没有显式滚动/聚焦——`focusRowCell` 只在诊断网格内 `instance.focus(cell)`；能滚到病历的只有 `handlePositionClick('menzhenbl')`（15.3 走 `scrollToModuleWithinContainer`，调用方=保存/完成校验失败 `StepOfBingLiNrValidate` 的 200ms 延时与打开病人初始化）。所以排查要往「读编辑器」这类隐式副作用上找，不能只 grep `scrollIntoView`/`focus`。`git log -S` 全分支对 `validateDocument|focusValidationIssue|focusFirst` 0 命中，部署 `/apps/04` chunk 同样 0 命中。
- **取证配方**：以 `dfhis-e2e-reuse/scripts/DFHIS-33172/e2e/drug-enter-scroll.js` 为骨架（addInitScript 包 `scrollIntoView`、Vue `handlePositionClick`、容器 scroll 采样并记调用栈），再补 `HTMLElement.prototype.focus`、编辑器 `selection.setSelection`、`validateDocument` 包裹，轮询把 `window.Df.RichEdit.create` 实例存 `window.__editor`；Vue 实例按方法存在性挑（`typeof vm.minxZhenDuanMcChange === 'function'`），别按脱敏组件名或 `gridViewName`（`mz-zd-xiyi` 真机取不到）；单元格编辑走 `vm.gridComponent.getCellElement(rowIndex, dataField)`。判据=三类 API 调用全 0 + scrollTop 稳定 + activeElement 仍在诊断输入。
- **证据边界**：交付分支 `hotfix-DFHIS-33148`（`00bb97475bbab7f7bcef0c348df4889f608aa0b1`，基于 `origin/release_2.15.3_250515`），单测 2/2、Node 18.20.8 构建通过、199 本地挂载修复构建回归通过；但旧内核不可得，未做「旧包必现/新包不现」的 A/B 现场证明，正式 199 发布后验收仍归开发测试。反馈会话 2026-11-09 与当前包/内核时间线不同，别把当前不复现当成「缺陷不存在」，也别拿它直接关缺陷。

## 草药处方新增头字段：computed 代理与容器 getDataSource 手工拷贝陷阱（DFHIS-33139，2026-11-16 重开轮）

门诊草药处方头新增字段（如中医脉案/包装量）有两处必踩坑，交付前必须同时修：

1. **不要用 computed 代理 `originalChuFangData` 的新键做 `v-model`**。后端缺省时处方头不带该键，Vue2 computed 访问缺失键不建立依赖，后续 `$set` 补键也不触发回显——表现为组件状态有值、输入框始终为空。改用与 `chuFangTs` 相同的 **data 属性**绑定，并在 `bindYpCyDataSource`、回显赋值、`getDataSource` 三处同步 data 与处方头。
2. **处方容器 `cmpChuFangNew.vue` / `cmpChufang.vue` 的 `getDataSource` 是逐字段手工拷贝处方头**，新增字段必须显式补拷贝；新版容器还把 `dtoState` 同步注释掉了，需按子组件 Update 状态回写。新建处方 `tableData` 未回写处方ID时 `cfData` 匹配不到，整个处方头被跳过——加 `else` 回退取子组件 `getDataSource()`（仅草药且明细非空）。
3. 打印变体赋值语句必须落在 `export default` 函数体内的行循环中；落到函数闭合 `}` 之后会模块级 `ReferenceError`，整张单据打印失败。用 VM 动态执行单测守住。
4. 152 门诊测试包可能被其他需求 feature 分支覆盖（`/apps/04/config.json` 的 branch/commit 先核对）；验证本需求用组合分支或 devDebug，别把「包被覆盖」误判成代码缺陷。

证据与完整台账见 `~/workspace/yunxiao/DFHIS-33139/PRD_AND_CODE_ANALYSIS.md#14` 与 `reopen-evidence.json`。

## 开立证明 kaiLiZm 只读矩阵与打印口径（DFHIS-33201，2026-11-17）

门诊医生站「开立证明」（诊断证明书/诊疗证明）＝`src/pages/kaiLiZm/index.vue` + `components/zmsPrintPreview.vue`（`Df.RichEdit`／DevExpress RichEdit），三级权限判定独立在 `src/pages/kaiLiZm/kaiLiZmQx.js`。凡「证明书能不能改 / 该不该只读 / 打印带出未保存内容」类问题先按本节定位。

- **取数链**：`getListYiLiaoZmsByConditions` 列表 → 选中行 `handleCurrentChange` → `zmsPrintPreview.getOpenTemplate(cur, feiBenRenLocked)` → `getById(zhengMingShuBh)` → `newDocument()` + `openDocument(zhenDuanNr, Rtf)`。打印走 `editor.printDocument()` / `getPreviewHtmlAsync(editor)`，打的是**当前编辑器内容**；每次打开都从 `getById` 重新装载已保存 RTF，现有打印通道也供 Launcher 复用。只读只约束后续输入，撤权或切行时编辑器里仍可能留有草稿或上一份证明。
- **权限刷新与打印时序（DFHIS-33201 重开，2026-11-23）**：预先把权限缓存设成预期值，会漏掉“缓存允许、本次接口拒绝”。首次打开和切回页签都应等待当前权限请求完成，忽略晚到的旧响应。查询失败时锁住他人证明。撤权时重新装载该行已保存的正文；快速从 A 切到 B 时，直到 B 的文档导入完成才允许打印，A 的迟到回调不能解除限制。
- **复验**：用同一份已保存证明制造缓存与响应相反的两个样例，实际键入标记，同时检查编辑器正文和打印预览 HTML。本地 Chrome + RichEdit 实测：缓存允许、本次拒绝时两处均无标记；缓存拒绝、本次允许且未审签时两处均有标记；已审签时仍为只读。原始结果见工单目录 `e2e/reopen-browser-result.txt`。152 环境受限账号未经权限注入的现场复验仍待完成。
- **只读唯一落点**：`getOpenTemplate` 装载回调里的 `isReadOnlyLocked = !menZhenZyBz || shenHeBz ∈ [1,'1'] || Boolean(shenQianRen) || feiBenRenLocked`。`shenHeBz` 字典=0 未审核 / 1 审核通过 / 2 已拒绝（`mixins/zmsModel.js`）；`index.vue` 里 `isCurrentRowShenHePassed`(1) 与 `isCurrentRowShenHeRejected`(2) 是两个 computed，别看错。
- **缺陷模式（DFHIS-32077 → 33201）**：32077 的 `isFeiBenRenKaiLiLocked`（他人开立 + 三级权限【诊断证明_允许修改其他人开立的证明】启用且当前医生无权限；权限停用/有权限=宽松放行）只禁「完成/删除」按钮并在 `saveValid` 拦截，**没同步到编辑器**：按钮灰但模板仍可输入，点打印把未保存补充内容印出去（院方合规风险）。凡新增「按钮禁用」类锁定，必须同时核编辑器可编辑性，两者用同一套判定。
- **按行传值，不要用异步 prop**：`handleCurrentChange` 先 `this.currentRow = {...cur}` 再读 computed `isCurrentRowFeiBenRenLocked` 作为第二参数（顺序不能反）。组件自带 `isReadOnly` prop 但 `index.vue` 从未传，异步 prop 在新增/切行时会滞后，把新证明书误锁成只读。
- **空内容锁定行也要设 readOnly**：原实现只在 `openDocument` 的 import 回调里设置，`list.zhenDuanNr` 为空时整段跳过；修复后 `else` 分支同样落地只读，否则空白模板可继续输入。
- **只读旁路检查**：①右键「导入医嘱/检验/检查/常用语」由 `setRightMenuDisable` 的 `selection.isEditable()` 守卫（`isReadOnly` prop 未接线，别指望它）；②`setMoBanXx` 会把 `editor.readOnly` 重置回 `!menZhenZyBz`，当前靠模板下拉 `:disabled="isEdit"` 挡住，若以后放开切模板/换模板入口，锁定即被绕过。
- **回归锚点**：`tests/DFHIS-33201/kaiLiZmReadOnly.test.js`（源码抽方法体直跑，9 例只读矩阵：无权限/有权限/已审核数字与字符串/已审签/非门诊/锁定空内容/可编辑空内容/切行传参）+ 既有 `tests/kaiLiZmFeiBenRenQx.test.js`。E2E 配方（151 壳 + devDebug 8020、权限接口 route 两阶段、RichEdit 只读判据）见 `dfhis-e2e-reuse` keepers 的 DFHIS-33201 行与记忆 `richedit-readonly-e2e-verify`。
- **发版线**：客户洛宁线为 `release_2.15.3_SP16_261009_hnln`（HEAD 即 32077 提交 f5e8b8898），feature 按惯例从 `RC_2.16.1_250514` 拉，需 cherry-pick 回合客户线，RC 交付≠现场已生效。

## 历史病历诊断套用超时、规则引擎与锚点 4 降级口径（DFHIS-33347，2026-11-27）

**场景**：门诊医生站历史病历抽屉勾选「诊断」套用时，30s 后报错「诊断套用超时未完成，请稍后重试」并中断后续检查治疗与处方套用；取消勾选诊断则正常。外层步骤超时守卫 `withApplyStepTimeout`（`src/pages/menZhenBl/utils/taoYongLoadingGuard.js`，`TAO_YONG_STEP_TIMEOUT_MS = 30000`，DFHIS-33261 引入）把原本隐性挂起显性化。

- **双挂起点与错误做法**：
  1. **规则引擎 `DfGuiZeYq.open` 永久 pending**：`menZhenjiuZhenHelper.js` 的 `taoYongpPathOfZhenDuan` 仅传 `this.patientInfo.jiuZhenXx`（缺回退），而 `df-web-bui` 侧 `gui-ze-yq` 的 `open()` 无 `try/catch`、请求无 `.catch()`（据工单 PRD §1.3），入参缺失或接口异常即永不结算。错误做法：裸 `await this.$refs.guiZeYq?.open(...)`，或在外部仅靠固定 30s 超时兜底（既拖死套用链，又会在规则弹窗正常弹出等待医生确认时误杀）。
  2. **锚点 4 插件超时大于外层步骤超时**：`cmpZhenDuanNew.vue` 调 `this.$yewugymk.executeAnchorPluginAction(params)` 无局部超时与异常兜底，而 `df-web-yewugymk` 默认插件超时为 60s（旧版无超时，据工单 PRD §1.3），大于外层 30s；且第一轮修复直接把调用表达式传给超时包装函数，导致同步抛错在入参求值阶段直接外溢漏捕获。
  3. **同源组件漏同步**：诊断组件存在两个同源副本——`src/pages/menZhenBl/components/cmpZhenDuanNew/cmpZhenDuanNew.vue` 与 `src/pages/menZhenShouYe/cmpZhenDuanNew/cmpZhenDuanNew.vue`；只改 `menZhenBl` 副本会漏掉门诊首页入口。
- **正确做法**：
  1. **串行总时限预算 < 外层步骤超时**：`GUI_ZE_YQ_REQUEST_TIMEOUT_MS = 8000`（`taoYongLoadingGuard.js`）+ 西医锚点 4 `ZHEN_DUAN_ANCHOR_TIMEOUT_MS = 8000`（`zhenDuanAnchorHelper.js`）+ 中医锚点 4 `8000ms` = 最坏 `24000ms < 30000ms`；中西医诊断保持串行绑定，避免并发覆写公共模块锚点单例入参，且仅非空列表触发锚点 4。
  2. **规则校验请求限时与人工弹窗解耦**：入参兜底 `this.patientInfo?.jiuZhenXx || this.activePatient?.dtoZjJiuZhenXx || dtojiuZhenXx`，经 `runGuiZeYqCheckSafely` 执行；仅对未弹出确认框前的请求阶段限 8s 降级返回 `0`。一旦轮询检测到 `guiZeYqRef.dialogTableVisible === true`，立即通过 `onDialogVisible` 关闭外层 `resLoading`（记 `_taoYongApplyLoadingClosed`）防遮罩挡窗，外层 `withApplyStepTimeout` 传 `{ shouldSuspendTimeout: () => Boolean(this.$refs.guiZeYq?.dialogTableVisible) }` 暂停 30s 倒计时，保留正常规则拦截语义（通用模式见 `dfhis-frontend-async-loading`）。
  3. **锚点 4 包装传 thunk 统一兜底**：`executeZhenDuanAnchorWithTimeout(() => this.$yewugymk.executeAnchorPluginAction(params), ...)` 以函数入参捕获同步抛错与异步 reject，超时/异常降级返回 `null` 并清理定时器，正常返回完整透传（保留 `responseEntity.isDelete` 拦截）。
  4. **辅助查询与边界空值防护并双副本同步**：`getByIds` / `getJiBingById` 异常降级不阻断诊断绑定；合并去重过滤空元素、延迟回调判空 `lastRow`，且 `menZhenBl` 与 `menZhenShouYe` 两份 `cmpZhenDuanNew.vue` 同步修改。
- **证据与回归锚点**：分支 `hotfix-DFHIS-33347`（基线 `origin/RC_2.16.1_250514`），首轮 `62dc105c` → Code Review 二次加固 `8588a2fe`；回归 `tests/unit/menZhenBl/zhenDuanAnchorApply.spec.js` 与 `tests/unit/menZhenBl/templateApplyCompletion.spec.js`。已直接核读 `taoYongLoadingGuard.js`、`zhenDuanAnchorHelper.js`、`menZhenjiuZhenHelper.js` HEAD 源码与 reflog；单测 34/34、ESLint、构建及双 `.vue` 副本/跨仓超时基线引自工单 PRD §1.3/8.4/8.5；岳西现场实机 UI 回归待发版验证。

## 门诊/病区医生站病人列表姓名拼音码排序与 df-dx-table 列排序口径（DFHIS-33354，2026-11-27）

**场景**：门诊医生站病人列表（`df-web-menzhenysz` `src/pages/mzBingRenLb/`）与病区医生站/护士站在院病人列表（宿主仍在 `df-web-zhuyuanhsz` `src/components/ChuangWeiPai/children/ZaiYuanBrTable.vue`，路由 `/bingRenLieBiao?configForm=ysz`）点击「姓名」列头后，按汉字 Unicode 码点乱序排列而非按病人姓名拼音码（`shuRuMa1`）升/降序排列。两处均为切换 `df-dx-table` 后的列排序遗留回归（门诊基线 `ec0483f17`、病区基线 `7771b60b7`，据工单 PRD §1.3）。

- **错误做法**：
  1. **门诊侧继续在 `handleCellClick` 手工重排数据源**：旧 `mzBingRenLb/mixins/dxTableMethods.js#handleCellClick` 在 `rowType === 'header'` 时对 `xingMing` 走 `orderBy(this.jiuZhenXxs, ['shuRuMa1'], ...)`；在 `df-dx-table` 下点击表头会触发 DevExtreme 原生列排序（按 `dataField` Unicode 码点），直接覆盖手工重排并产生冲突，且与轮询刷新保序（`captureGridSortState` / `applyGridSortState` 调 `gridComponent.columnOption(key, 'sortOrder', ...)`）脱节。
  2. **只配 `sortingMethod` 不配 `calculateSortValue`**：DevExtreme `sortingMethod(value1, value2)` 只能拿到列值或 `calculateSortValue(rowData)` 的返回值，拿不到整行 `rowData.shuRuMa1`。
  3. **病区侧只改主表或直接挂遗留 `pingYingPaiXu`**：`ZaiYuanBrTable.vue` 同时含主表 `zaiYuanBrCloumnWithSorting` 与展开子表 `zaiYuanBrChildRenColumnWithSorting` 两处列计算属性，切 `df-dx-table` 后仅挂了科室/病区顺序号排序；虽组件内留有 `pingYingPaiXu`（其余页签 `ChuYuanBrTable`/`ShouQuanBrTable`/`ZhuanKeBrTable` 现挂此方法），但其调用的 `src/utils/common.js#compareNames` 已注释 `pinyin` 首字母代码、实际只做 `localeCompare(name2, 'zh')` 且未读取 `shuRuMa1`。另不得破坏住院收费模式（`isZysf`）的 `<DxSorting :mode="isZysf ? 'none' : 'multiple'" />` + `cellClickAndSortConvert` 服务端排序。
- **正确做法**：
  1. **`calculateSortValue` 打包整行排序键 + `sortingMethod` 双层比较**：抽纯函数工具（门诊 `src/pages/mzBingRenLb/utils/bingRenXmSort.js`、病区 `src/components/ChuangWeiPai/utils/bingRenXmSort.js`）导出 `getBingRenXmSortValue(rowData)`（返回 `${normalizePinyinCode(shuRuMa1)}\u0000${normalizeText(xingMing)}`）与 `compareBingRenXmPinyin(value1, value2)`——双方均有 `shuRuMa1`（去前后空格转大写）时先按拼音码字典序比较；同拼音码或任一方缺失 `shuRuMa1` 时回退 `localeCompare(..., 'zh-Hans-CN-u-co-pinyin', { sensitivity: 'base' })` → `'zh-CN'`。
  2. **门诊侧接线并拆冲突分支**：在 `src/pages/mzBingRenLb/mixins/columnConfig.js` 为 `xingMing` 列绑定 `calculateSortValue: getBingRenXmSortValue` 与 `sortingMethod: compareBingRenXmPinyin`（`customizeColumns` 仅覆写宽度/可见性/对齐/allowSorting 等，不覆盖排序函数）；在 `dxTableMethods.js#handleCellClick` 移除 `xingMing` 分支，保留 `jiuZhenRq` 既有未就诊/已就诊分段排序。
  3. **病区侧主/子表同步接线**：在 `ZaiYuanBrTable.vue` 的 `zaiYuanBrCloumnWithSorting` 与 `zaiYuanBrChildRenColumnWithSorting` 两处均为 `item.dataField === 'xingMing'` 绑定 `calculateSortValue` 与 `sortingMethod`，不动 `isZysf` 服务端排序；若后续需求也要求出院/转科/授权页签按 `shuRuMa1` 拼音码排序，需核对对应 DTO 是否含 `shuRuMa1` 并一并替换 `pingYingPaiXu`。
- **证据与回归锚点**：双仓均基于 `origin/RC_2.16.1_250514` 交付 `feature-DFHIS-33354`——`df-web-menzhenysz` 提交 `bb2668f6f`（单测 `tests/unit/mzBingRenXmPinyinSort.spec.js`）、`df-web-zhuyuanhsz` 提交 `527a41ee4`（单测 `tests/unit/zaiYuanBrXmPinyinSort.spec.js`）。已直接核读双仓 worktree reflog、排序工具/列接线/单测及 `dxTableMethods.js`/`ZaiYuanBrTable.vue`/`common.js` 源码；ESLint 0 error、单测 5/5 与 4/4、Node 18 LTS 生产构建通过引自工单交付记录，当前终态 `code_pushed_pending_release_validation`（发版后真实界面点击列头升/降序与自动刷新保序尚待回归确认）。


