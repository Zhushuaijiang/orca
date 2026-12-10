# 子应用按门诊标准接入主壳

来源：2026-11-17 用户纠正 VTE 接入方式；主壳、门诊、VTE 当前源码核对和本地真实 qiankun 浏览器回归。代码与本地行为已证实，不代表线上发布验收。

- 主壳只登记子应用入口、系统ID，复用 registerMicroApps、通用 childDialog 和标准 props。页面名称、路径白名单、pageKey、患者字段转换归子应用；不要在主壳再造 VteHost/VteDialog/vteHostBridge 或按业务应用名分支。
- 去特判要按锚点全清，半拆比不拆更糟：主壳侧 `hostManaged`/`skipRegister`、`VteHost`/`VteDialog`/`vteHostBridge`、`/main/vte` 路由、`preserveVteEntry`/`vteMenuNeedsPatientActivation`；子应用侧标准挂载只认 `props` + `$busMain` + `registerBeforeClose`，外部嵌入协议（`instanceId/context/update`）单独保留，不要合并成一套。
- 宿主能力型 prop 不会因为改成标准注册就自动还在：`documentSigner` 这类能力仍须由主壳在标准 props 里下发。本地 E2E 夹具常常只造患者/菜单/token，不传能力对象，结果是签名按钮 fail-closed 禁用（显示缺失项）而其余场景全绿——验收必须单独断言能力在位，或明确记为「未验」。
- 门诊标准：普通页面 history + `/apps/${应用ID}` base；弹窗 `mode:'abstract'` + `route`；初始患者为完整 `activePatient` 页签，后续通过共享 Vue 的 `$busMain` 事件同步。VTE 使用自己打包的 Vue 时，从宿主 `window.Vue.prototype.$busMain` 订阅并在销毁时解除。挂载完成置 `window['RouterReady'+应用ID]=true`。**2026-11-17 更正**：qiankun speedy/proxy 沙箱下，子应用这句写的是 fake window，宿主页面上下文（含 Playwright `page.evaluate`）读不到——`RouterReady82=false` 不代表没挂载，不能当 E2E 门禁。就绪判据用容器与 DOM：`#apps-<id>` 可见、`#apps-<id> .vte-app` 可见、应用自有 testid 渲染；主壳 `child-view.vue` 走 `microAppRouterReady.mjs` 的挂载协调器，也不读这个 window 标记。
- 标准 `activeYuanQu` 是院区ID，不是机构对象。机构需在 `yuanQuList` 中按院区ID匹配，读取 `jiGouId`；对照主壳 `activeYuanQuXx` getter。测试夹具必须同真实 props 形状。
- 患者主索引与操作人工号也必须走标准 props，不能靠旧宿主专用注入（转换函数/sessionStorage）私传：`bingRenId` 按页签对象的已知层级取，`operator` 取 `gongZuoZhanXx.zhiGongGh`；取不到就不传，子应用不编造，签名/智能评估缺上下文时要报明确错误。改标准注册后要单独回归「props 缺字段 → undefined 且功能 fail-closed」，别让旧宿主注入被删后签名静默失效。
- 嵌入宿主默认空态：演示夹具只允许 demo 构建或 standalone 显式 `?devDebug=1`，嵌入态永不启用 URL 开关；没有业务数据就显示空态，不能回退 mock。启用点有四处，只收一处用户看到的还是演示患者：`__VTE_DEMO__` 构建开关、`isDevDebugEnabled` 的 URL 正则、`app.js` 里 `createDevDebugContext` 的默认注入、`App.vue`/`Workbench.vue`/`History.vue` 的 devDebug 分支。改完按用户截图的那个入口页面验收，不要按自己改过的文件验收。清掉演示数据同时要把种子 SQL 改成只清理、可重复执行。
- 子应用要出现在主壳「版本信息」弹窗，必须在构建时把 branch/commit/date 写进入口的 `public/config.json`（VTE 用 `build/version.js`，与 df-web-menzhenysz 同口径）；主壳 `versionInfo.vue` 逐应用请求 `<entry>/config.json`，显示 commit 前 8 位。改完构建脚本要回读线上 config.json 与入口 chunk 哈希——k8s 滚动有延迟，第一次读不到旧值/无值不等于构建失败（2026-11-17 152 实证，第二次读才带全版本戳）。
- 患者地址只能匹配对应已打开患者页签，不可把全局 activePatient 套给另一个地址。切换保留各患者草稿；关闭/替换页签、卸载应用必须在主壳改变状态前询问可选通用关闭守卫。不能依赖带超时强制继续的 RouteClose 回调保护草稿。
- 通用关闭守卫契约：子应用用 `props.registerBeforeClose(handler)` 注册；handler 收到 `{reason, patientKey?}`，reason 为 `dialog-close`/`app-leave`/`logout`/`view-remove`/`patient-close`/`patient-replace`；返回 `false`、`{allowed:false}` 或抛错都按「阻止」处理（失败也阻止，不静默放行）。路由离开只在应用**确实会卸载**时询问，否则切页签也会被误挡。
- qiankun `update` 抛业务错误会把实例标记 `SKIP_BECAUSE_BROKEN`，随后无法正常卸载。可恢复的未保存拒绝必须通过可选 `onUpdateResult` 回执返回，生命周期正常完成；主壳据回执提示并保持原页面。测试必须包含「拒绝更新后仍可关闭/再用」。
- 通用弹窗同路径不同query也必须真正传递 update；挂载中变化等 mountPromise 后重放，不能靠固定几次100ms轮询。对并发更新和迟到挂载用实例/版本校验，避免旧回执覆盖新路由。
- 验证用真实 qiankun 和 VueRouter，覆盖普通注册、配置首页、患者A/B切换保留草稿、历史页、abstract弹窗更新、拒绝后正常卸载。仅测试映射函数或源码含有某字符串不足以证明接入正确。

## 宿主侧可复用陷阱（2026-11-17 旧 VteHost 快照评审实证）

- **`/home` / `appHome` 后缀会被门户当首页整壳隐藏**：`portal/view/index.vue` 的 `showHome` 在 `$route.path` 命中 `/(home|appHome)$/`（或 `isHomeDashboardTab(activeCaiDan)`）时为 true，模板 `v-show="!showHome"` 隐藏整个业务壳并渲染门户 `<home>`。任何子应用入口/菜单地址以 `/home` 或 `/appHome` 结尾（如 `/apps/82/zy_<住院ID>/home`）都会显示成门户首页。**错误做法**：把 `/home` 当工作台兼容别名；**正确做法**：入口用真实页面路径（VTE 用 `/apps/82/config`），确需兼容时在提交路由前归一化，或在该判断里显式排除子应用路由；验收断言 `#apps-<id>` 可见，不能只看 URL。规则在 2026-11-18 当前工作树仍在（`portal/view/index.vue:186-189`、`:8`/`:86`）；真实医院菜单配置未核，属条件项。
- **宿主自管 qiankun 实例名必须稳定有界**：qiankun 2.10.16 `es/apis.js` 用 `appConfigPromiseGetterMap` 按 `name`（无 name 时按容器 XPath）缓存 `loadApp` 返回的 promise，卸载/取消注册路径**没有 delete/clear**（全包检索只有 get/set）；缓存对象保留 `props` 回调，回调引用宿主 Vue 实例。把 Vue `_uid` 之类每次挂载都变化的值拼进 `name`，重复进入或重开弹窗会持续新增条目；标准 `registerMicroApps` 的稳定 name 会命中复用。**正确做法**：并发实例隔离用固定、可回收、数量有界的实例槽位名，不用永久递增 id。证据：qiankun 2.10.16 源码 + 旧 `VteHost.vue:73`；未做堆快照/内存量化。
- **旧全局 `closeChildApp` 无参调用不要扩成「关闭全部新实例」**：旧子应用里无参 `closeChildApp()` 的语义是「关自己的弹窗」；若同时接到新子应用的全量关闭，普通弹窗关闭会误关或误提示无关实例。新增子应用关闭一律带显式实例标识（`instanceKey`），「关闭全部」做成独立动作。

评审快照与结论去留见 `dfhis-vte-system`「16.1 分支 VTE 宿主接入只读评审」。
