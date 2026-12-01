---
name: dfhis-cross-app-patient-context
description: >-
  DFHIS 微前端跨子应用带患者打开页面的链路口径。用于入院准备中心(ruyuanzbzx)/护士站等非医生站工作站要打开医生站患者级页面（检验检查报告 /JianYanAndJianChaBg、病历文书等）、loadChildApp 弹窗子应用缺 activePatient、props.activePatient 空壳、bingRenBase provide/inject 透传、预入院患者 ruYuanRq 为空兜底、跨工作站打开 CDR 病历夹 openIframe、病历夹病案首页与病区医生站数据不一致（iframe 不重取数/_refreshTs+refreshBingLiJiaBingAnSy 刷新口径）相关需求或排障。也适用于挂载顺序/router-ready/fullPath key 改动后切回患者列表报 getMenZhenBlInitData bingRenId 不可为空、患者镜像晚于路由到达的初始化竞态。也适用于「查看病历」类患者页签按钮点击无反应、控制台 reading 'xiTongId'、主壳 addPatientTab openTabs 空菜单回退与病历质控等非医生站应用的病人菜单现场配置口径（DFHIS-31043）。来源 DFHIS-32326（2026-09-05）、DFHIS-32409（2026-09-08）、DFHIS-32624 回归（2026-09-28）、DFHIS-32858（2026-10-22，程序外病历夹 URL 型节点裸 OAuth/login，细则见 dfhis-cdr-external-access-session）、DFHIS-33065（2026-11-05，患者页签空菜单「无反应」缺陷模式与回退）、DFHIS-DFHIS-33084（2026-11-06，门诊病历夹/病历调阅偶发串患者：有 ID≠当前路由 ID）。另含 VTE 打开评估单/同意书类入口的「弹窗重复挂载医生站报 Cannot redefine property: $router 卡加载中→复用病历文书页签、页签保活二次请求须重新定位」（2026-11-20）。
---

# DFHIS 跨子应用患者上下文（loadChildApp / openIframe）

## 机制事实（已证实，df-web-main + zhuyuanysz 当前代码）

1. **loadChildApp 弹窗**：子应用 emit `window.globalEvent.emit('loadChildApp', {childDialogConfig:{fullscreen:true}, dialogTitle, appName, routeTo:{path, query}})`；df-web-main `App.vue` → `childDialog.vue` 以 qiankun abstract 装载目标子应用并 push routeTo（query 会透传到目标页 `$route.query`）。同 path 弹窗去重复用，关闭后重开才换参。
2. **患者上下文来源**：弹窗子应用 props.activePatient = df-web-main 主 store 的 activePatient getter = **当前激活的患者页签**；在医生站以外的应用（如入院准备中心 xiTongId 15）它是空壳 `{openMenuList:[],tabsList:[]}`，`?.bingRenXx` 为 undefined。医生站页面（如 bingRenTabs/jianChaBg）created 里直接读 `activePatient.zyBingRenXx.ruYuanRq`，空患者会 TypeError 白屏。
3. **带患者打开的正确做法**：目标页在"无外部 bingRenBase provider 且路由 query 含 bingRenZyId/bingRenId"时，用 `getBasicsBingRenXx({bingRenZyId, menZhenZyBz:'2'})`（winbff-linchuanggy/basic，返回 {bingRenXx, zyBingRenXx, dtoZjJiuZhenXx}）拉患者，provide 自己作为 bingRenBase，并用 v-if 等患者就绪再渲染子页。参照 df-web-zhuyuanysz `pages/bingRenTabs/jianYanAndJianChaBg/index.vue`（DFHIS-32326）与 `pages/checkYongXue/index.vue`。
4. **provide 必须透传**：该页面同时作为医生站患者页签组件使用（bingRen.vue tablist 是 bingRenBase 的原 provider）。页面级 provide 若无条件提供自己会覆盖页签 provider，多患者页签 keep-alive 时串患者。写法：inject 外部 provider，`provide(){ return { bingRenBase: isQueryContext ? this : (outer || {}) } }`。query 判定：空对象 `{}` 不是有效 provider（`Object.keys(outer).length === 0` 视为无 provider）；只有非空外部实例才走页签模式。
5. **预入院患者兜底**：zy 记录存在但 ruYuanRq 为空（未正式入院）→ 子页住院分支 `moment(zyBingRenXx.ruYuanRq)` 得 Invalid Date。由调用方 query 传开始日期（申请日期/预住院日期），目标页缺省回退 now-7 天，zaiYuanZt 缺省按 0（在院）。同时补齐 `bingRenXx.bingRenId`：jianChaBg 存在 `this.activePatient.bingRenXx.bingRenId` 直读，缺 `bingRenXx` 会 TypeError。接口已有 ruYuanRq/zaiYuanZt 时不得覆盖。
6. **报告查询后端语义**：`winbff-linchuanggy/shenQingDan/getJianCha|JianYanSqdAndBgList` 报告按 bingRenId(+时间窗) 查，menZhenZyBz 只影响申请单分支（门诊需 jiuZhenIdList、住院需 bingRenZyIdList，缺省只返回报告不报错）。同 path 弹窗若复用实例，目标页必须 watch `$route.query` 的患者键并卸载子页后重拉，不能只在 created 拉一次。
7. **CDR 病历夹跨站打开**：`gy-jichufw/diZhiPz/getList` queryString '病历夹' 取 URL。必须按 `diZhiMc === '病历夹'` 精确匹配，禁止直接 `list[0]`（模糊检索可能命中「电子病历夹」等）。缺省 http://cdr.his.com/app。UrlParamList 用**具体 bingRenId**（`{{病人ID}}` 占位符依赖主应用患者页签，非医生站上下文解析不到），住院场景同时带 **具体 bingRenZyId**，再加 `{{内部token}}`（getCode 解析，随处可用）。ID 为空/空白/`undefined` 字面量：提示，禁止 emit。建议带 `patientKey: bingRenId` 供主应用抽屉区分患者。身份 URL 的门诊/住院选择见 `dfhis-reopen-lessons`「病历夹/身份 URL：menZhenZyBz 缺失不得默认门诊」。
8. **病历夹内「病案首页」iframe 链路与刷新口径（DFHIS-32409，2026-09-08/09）**：病历夹（df-web-cdr）左侧树「病案首页」节点（`TreeView.vue` BING_AN_SHOU_YE 分支）→ route `HomePage`（`views/home/HomePage/index.vue`，iframe 壳，`Home.vue` 用 `v-show` 保活）→ iframe 加载 zhuyuanysz 入口（route query `zhuyuanyszEntry` > sessionStorage > `window.__ZHUYUANYSZ_ENTRY__` > 地址配置「web地址」+`/apps/10`）→ zhuyuanysz `tablist/index.vue` 的 `BingLiJiaBingAnSy` → `pages/bingRenTabs/bingLiJiaBingAnSy/index.vue` **复用病区医生站同一组件 BingAnShouYeNew**，取数同为 `POST /jj-zhuyuan/bingRenXx/getBingAnBingRenXxById` → `zy_bingrenxx`。**凡"病历夹与医生站病案首页数据不一致"先怀疑前端不重取数，而非取数口径**。`el-tree` 的 `current-change` 只在当前节点切换时触发，已选中的「病案首页」再点一次不会进 handler；病案首页必须同时绑 `@node-click`。query 加 `_refreshTs: Date.now()`；HomePage watch `_refreshTs` → iframe 已挂载且同一 bingRenZyId 时 `postMessage({type:'refreshBingLiJiaBingAnSy'})`，未挂载则记 `pendingRefresh` 在 mounted 后补发；zhuyuanysz `main.js` runIndepent 该 type → `$bus` 广播 → BingLiJiaBingAnSy 重跑 `initData()`（重叠请求用 requestId 丢弃过期响应）。iframe 内跨域调试注意：`loadWebBui()` 会加载 `iframe origin + /apps/00/`，本地 dev server 需代理该路径到已部署主应用，否则永久卡「加载中」。152 病历夹地址在 `gy_dizhipz.dizhimc='病历夹'`（当前 `http://192.168.1.152:8007`），不在门户 `/apps/{数字}` 下。


9. **程序外病历夹 URL 型节点裸链接（DFHIS-32858，2026-10-22）**：外部系统按 `cdr.his.com/?client_id&client_secret&zhiGongId&bingRenZyId#/app` 打开病历夹，点「一般护理记录单」只显示主应用欢迎页。根因链：程序外会话职工身份未可靠写入 → 树接口请求头 `DangQianYhId` 缺失/为空 → `df-mic-cdr` 的 `BingLiJiaSupport.buildThirdTree` 因 `zhiGongDa` 为空跳过 fuwucs 拼接，只回配置里的裸 `OAuth/login` → 主应用 `OAuth/login.vue` 无 `redirect_uri` 落 `/apps/{id}/home`。**判据：地址栏 `#/app/iframe?link=` 双重编码后连 `?` 都没有，即可排除 `&` 截断。** 关键代码：`df-web-cdr/src/apis/index.js` requestPipe（`requestHeaders` 非空但缺 `dangQianYhId` 时旧代码写 undefined，绕过 `userInfo` 兜底）、`App.vue` 程序外分支（`tokenInfo` 为 null 时 `tokenInfo.requestHeaders = ...` 抛 TypeError 被吞）、`apis/authorization/index.js`（`getById` 按职工ID查，查不到返回 `success(null)` 不抛错，需 `getByZhiGongGh` 回退）。修复口径（用户确认）：本地已登录身份优先，外部 `zhiGongId` 仅补缺绝不覆盖；能解析就正常打开，解析不到或缺 `redirect_uri`/`code` 给明确提示且提示仅对程序外会话生效；工号只写 `zhiGongGh`，不写 `dangQianYhId`。历史同类：DFHIS-26679（阜南三方调用内容缺失）、DFHIS-30006（汤阴三方打开报错）、DFHIS-27636（永州入院证打不开）。

## 架构性能改造回归：路由已到不代表患者已就绪（DFHIS-32624，2026-09-28）

- **事故与责任**：用户指出，本任务 Codex 的主应用挂载/路由重建改动引入回归：打开病人后切回门诊日志或病人列表，稍后弹出 `getMenZhenBlInitData [bingRenId]不可为空`。不能以“冷启动打开成功”覆盖退出路径回归，也不能以性能优化为由忽略。
- **已核对证据**：交接文档 `D:/MacRestore/workspace/dsh-DFHIS-32624-bline/B-LINE-PLAN.md` 第10节；独立修复提交 `88c59e244e18e6974789b5ea7db1f3fefae98a96` 已存在于门诊远端 `RC_2.16.1_250514`。改动 `src/pages/menZhenBl/mixins/menZhenInit.js` 和 `menZhenBlInitPatientGuard.spec.js`。交接报告归因 main `2ceb29f7` 挂载策略、`e365ada7` router-ready、门诊 `8ba9136d0` 内层 fullPath key 创造“路由先到、患者镜像后到”的重建窗口；该主应用因果链仍须本任务独立实机验证，不能把交接诊断冒充已完成根因修复。
- **错误做法**：`created` 在空患者快照上直接启动长异步初始化链；链末读取空 bingRenId，错误在用户离开页面后才出现。单靠 router.isReady、路由匹配、loading=false 或固定延时都不能证明患者上下文有效。
- **正确约束**：患者级请求前使用与请求取值同源的身份就绪判据；镜像晚到时重新获取快照；等待/异步续体期间退出或销毁应取消失效工作；跨患者切换须校验请求所属患者，禁止把旧结果回填新患者。保持已就绪路径的时序契约。页面防御层不能替代主壳挂载/key/状态同步根因整改。
- **独立防护版本必须核对**：初版 `88c59e244` 在5秒超时后仍走旧行为；2026-09-28 09:58 后续 `83a80cc35a5b1a3c8a4a223f5941c2ba9e9fcf10` 已改为超时告警后继续等待患者，禁止以空患者发初始化请求，已就绪同步路径不变。不要按初版描述判断新版。交接测试/构建报告与本任务复跑、Jenkins发布、浏览器实际产物验收分别记录，推送不等于上线。
- **进一步复现的根因**：使用真实 `bingRen.vue` 模板与 Vue2.7.14/Router3.5.1，患者A→列表时，失活容器的 `$route.fullPath` key仍变化，RouterView以旧缓存组件类型创建新病历；可在空或其他患者上下文中执行created。患者容器应只按自己的bingRenKey更新内层完整路由key，离开时冻结最后归属key，保留同患者页面/query缓存与跨患者隔离。本任务新增真实模板回归已证实旧版失败、新版通过；国产机旧版也复现隐藏病历创建与额外请求，但该次未出现空ID，必须区分机制复现和特定报错复现。
- **二次反馈与验收漏洞**：同日用户反馈接口错误消失但列表永久“数据加载中，请稍候...”；仅检查请求/正文/普通dialog不足。必须检查`.myloding/.df-loading-mask`实际可见性，并用界面页签真实点击验证返回列表可操作。先区分用户页实际加载的入口/懒chunk与服务当前版本：该次旧用户页app.5136bacd尚未加载route-key修复，换为已发布app.f13217af/患者chunk622f765a后，原页3次真实往返无遮挡。不能把直接router.push结果替代UI流程，不能让旧活动页的结果与新部署证据混用。
- **第三次反馈：左侧切换需再点接诊才加载正文**（2026-09-28）：患者就绪守卫不等于页面就绪。门诊 mounted 固定200ms会与字典/initDTO、异步子组件refs、病历组件自己的模板参数竞跑；初始化应返回并等待完整依赖Promise与实际生命周期。模块级 `debounce(function(){...})` 被所有患者Vue实例共享，会让B取消A的待执行刷新；防抖必须按实例持有/销毁取消。`await debounce()`不会等待本次工作，需完成语义的预览/校验失败分支应调用非防抖async方法。改变等待顺序后复核所有nextTick/setTimeout最终状态，尤其归档禁用不能被后续timer覆盖。`new Promise(async executor)` 的await拒绝可能使外层永久pending，要让请求错误正常结算并关闭自己loading。该轮国产机暖缓存旧版最终也能加载，但录得init完成时正文1/模板0；候选初始化结束时正文783/模板3、有效只读true，禁止宣称旧版持续空白已复现。
- **交付门禁**：修改微应用挂载/MRU/keep-alive/内外层 router-view key 后，至少验证患者→日志/列表、列表→患者、A→B、快速切换、慢镜像、等待期销毁/失活与冷启动恢复；关联每次初始化的路由、实例、患者身份和请求开始时点，确认无空ID、旧实例续跑或串患者。性能通过不能抵消这些失败。
- **协作保护**：后续门诊发布必须先 fetch 并确认上述修复已包含；不要从旧 feature 覆盖 RC。B线 rebase 与该文件 created 调用相邻，逐段核对冲突，保留守卫与测试。根因修复后再重新测性能，不使用掩盖错误/吞异常来通过验收。
- **主应用侧根治：镜像先于路由**（2026-09-28 补）：竞态的平台级根因在 `df-web-main`：所有切换点（`store/modules/tab.js` 的 addPatientTab/switchPatientTab/openPatientMenuFromReport/toRouteSwitch 及 `tab-item.vue` tabsClick）都是 `commit(SET_ACTIVE_CAI_DAN)` 后**同步** `router.push`，而 `activePatient` 镜像靠 App.vue 深度 watcher（nextTick 才 flush）经 `$busMain.emit('changePatient')` 广播——子应用路由激活可先于镜像到达。修复模式：push 前统一 `await flushPatientMirror()`（即 `Vue.nextTick()`，commit 时已入队的 watcher 先于 resolve 执行，镜像同步送达）；契约测试 `tests/patientMirrorBeforeRoute.test.mjs` 守护 tab.js 每个 `router.push` 前 6 行必须有 flush 调用。给子应用加守卫是防御层，动主壳切换点时此顺序契约不可破坏。

## 门诊病历夹/病历调阅偶发串患者：镜像匹配守卫 + 调阅快照（DFHIS-DFHIS-33084，2026-11-06）

宁远人医「接诊患者后点开病历夹，里面显示其他患者名字」，偶发、现场无稳定复现。32624 的 currentPatientRouteKey/墓碑清理只隔离了**缓存实例**，没隔离**全局患者镜像**；32627（mf-map）的处方生成快照也不覆盖初始化与调阅链。本条是患者镜像竞态家族的两个成员级实锤：

- **窗口一（初始化窗口）**：`df-web-main` 镜像经门诊子应用 `main.js` 的 `config/SET_ACTIVE_PATIENT` 异步广播；患者页 created 在 `menZhenInit.js` 复制 `activePatientData` 并启动 `initDictWhenPatientReady`。旧判据 `hasActiveBingRenId` 只判**有无** `bingRenId`，不判**是否当前路由就诊**——路由已 `/:bingRenKey` 指向患者 A、镜像仍属患者 B 时，B 的快照照样初始化 A 的病历页。**"判晚到"不够，必须判"晚到且对号"**：镜像就诊 ID ≠ 路由 `mz_` 后就诊 ID 就不算就绪。
- **窗口二（病历调阅窗口）**：`src/pages/menZhenBl/index.vue openBingLiViewEvent`（:3016，右键病历调阅）在 await 取住院号（`getBingRenZhuYuanJlByBingRenId`）和 await 加密（`aesEncode`）之后才拼 iframe URL，期间若读 `this.activePatient` 可写成另一患者的住院号/身份证号——mf-map 32627 规则「await 之后读 activePatient」的又一实证。
- **错误做法**：给调阅按钮加防抖/加锁（挡不住镜像先到竞态）；清空 Vuex activePatient（影响其他子页且拦不住在途旧结果）；把 32624 的"等患者"守卫当成已解决本类问题（等的是非空，不是对号）。
- **正确做法（已落地 `feature-DFHIS-33084`，commit `330a5b585`，基线 RC_2.16.1_250514@6ef682a22）**：①新增 `src/pages/menZhenBl/utils/patientPageOwnership.js`——`getPatientPageVisitId`（归一化 `mz_` 前缀后**路由 params.bingRenKey 优先**，无路由键的独立页回落 `vm.bingRenKey`/镜像就诊 ID，menZhenShouYe 等兼容）、`isCurrentPatientPage`（还查父链 `_inactive` 与 `_isDestroyed`——keep-alive 失活壳不算页面归属者）、`canApplyPatientVisitUpdate`（DTO jiuZhenId 全对号才放行）；②`menZhenInit.js` `hasActiveBingRenId` 改为镜像就诊 ID 与路由就诊 ID 一致才就绪，`waitForActiveBingRenId(5000)` watch+timer 双通道只收敛一次，超时 console.warn 后**继续等待**（`waitForActiveBingRenId(null)`），就绪后重新 `cloneDeep` 快照再 `initDict`，判据与 `getInitData` 取 bingRenId 同源；③`index.vue` created 页面 key 改用路由身份；`openBingLiViewEvent` 入口 `isCurrentPatientPage` + `cloneDeep(activePatient)` 固定快照（住院号/身份证号全取快照），每个 await 边界后重查 `isCurrentPatientPage(this, pageVisitId)`，页面已易主直接丢弃结果不弹框。
- **回归锚点**：`tests/unit/menZhenBl/menZhenBlInitPatientGuard.spec.js`（扩展 mirror=B→路由 A 场景）+ `tests/unit/DFHIS-33084/openBingLiViewEvent.spec.js`（正常运行/切换期间旧结果丢弃）+ `tests/unit/menZhenBl/patientPageOwnership.spec.js` + `tests/base/bingRenKeepAliveKey.test.js`（keep-alive 不回退）。定向 Jest 10/10、并行/归属回归 32/32、纯 Node keep-alive 7/7；Node 18.20.8 生产构建通过（`public/config.json`/`packageManager` 构建戳已还原）。医院环境未复现验证，云效已注明边界；复测敏感路径：接诊后立即病历调阅、A/B 快速切换、keep-alive 往返。
- **同族另一缺口（别与本节混用）**：SP20 门诊病历整页空、点「接诊」即恢复，是「`bingRenId` 到了但 `dtoJiuZhenXx` 未到」的就诊就绪缺口，不涉及镜像串患者；链路、判据与修法见 `dfhis-menzhenysz-frontend-map`「点『接诊』立刻恢复」节。

## 患者页签空菜单链路：openTabs 为空的「无反应」缺陷模式与回退（DFHIS-33065，2026-11-05）

- **入口链**：非医生站应用里的「查看病历」类按钮（如 df-web-binglizk `menZhenQxGdSh.vue:391` handleViewMenZhenBl）→ `window.globalEvent.emit('openPatientTab', {患者对象})` → df-web-main `portal/view/index.vue` → `$store.dispatch('addPatientTab')`。网络取数正常 ≠ 按钮正常：缺陷全在主壳开页签环节。
- **决定性配置**：`openTabs` 来自 `src/store/modules/menu.js` getter `bingRenMenu`，仅含**当前应用**（activeAppId）下「默认打开标志moRenDkBz=1、门诊/住院使用标志匹配 menZhenZyBz、功能点类别∈{2,3}(成人)内联谓词」的病人菜单。应用未配病人菜单 → openTabs 空。质控等非医生站应用全依赖此配置（DFHIS-31043 口径）。
- **行为史 / 缺陷模式**：openTabs 空时——①旧版直接 `createTabObj(undefined)` → `createTabObj`（`src/utils/index.js:46`）读 `menu.xiTongId` 抛 `Cannot read properties of undefined (reading 'xiTongId')`，外层 catch 吞掉只关 loading = 「点击无反应」；②DFHIS-32591（2026-09-22 合 15.3 线）守卫后改静默 return，仍「无反应」；③已打开过该患者二次点击走 findTab 分支，`patientActiveMenu.patientKey=...` 在 tabsList 空时仍抛 `Cannot set properties of undefined`——逐分支补守卫才能根治。定位口诀：控制台 reading 'xiTongId' = createTabObj 收到 undefined = openTabs 空 = 该应用没配可用病人菜单。
- **修复口径（33065 方案 B，守卫全在调用方）**：①新患者分支 openTabs 空→用与 openTabs 同一条内联谓词（病人菜单+门诊/成人）过滤 `getters.bingRenMenu.menuList` 回退取[0]，走既有链路（push 前 `await flushPatientMirror()` 契约不变）；②双空(openTabs 与过滤后 menuList 均无)→统一 `Message.warning('当前应用未配置可打开的患者菜单，请联系管理员在菜单维护中配置默认打开的病人菜单后重试')` 并终止，不建页签不报错不静默；③findTab 分支 patientActiveMenu 使用前判空同口径（修二次点击复抛）；④switchPatientTab 同构两处同步。菜单选择抽成 `tab.js` 内导出纯函数（`filterPatientMenusByVisit` / `pickDefaultPatientMenu`），`tests/*.test.mjs` node 直跑（df-web-main 无 jest 运行器）。createTabObj 本体不动。
- **配置收口（DFHIS-31043，不可脚本化）**：各院质控应用 ID 不同，病人菜单必须现场菜单维护为该应用新增一条：功能点类别=病人功能、门诊使用=是、住院使用=否、默认打开=是、功能动态库=df-web-menzhenysz（门诊医生站，createTabObj 按 name 匹配解析 xiTongId=04）、入口地址=menZhenBl。「代码修复后仍打不开」先查该应用的病人菜单配置，再查主壳版本是否含守卫/回退。
- **落地校准（2026-11-05 实施会话，接手先读）**：方案 B 已落地 `feature-DFHIS-33065`（提交 2ceb788a，`node --test` 7+10 全绿，未推送）。上条"守卫全在调用方"不够准：`SET_ACTIVE_CAI_DAN` mutation 本体也须带 `index===-1`／`tIndex!==-1` 守卫（tab.js:279/286，注释【DFHIS-33065】）——tabsList 为空的页签走"提示后 commit"路径时，不判下标会在 mutation 内部抛 `Cannot set property 'open' of undefined`。同类守卫别只覆盖调用方，commit 到 mutation 的二次投递也要判空。**已知残留缺陷（未修）**：switchPatientTab else 分支 `activeTab = state.tabsList[activeTabIndex]` 未判 -1，`state.activeCaiDan.patientKey` 不在 tabsList 时 `['04','16'].includes(activeTab.xiTongId)` 抛 TypeError（同变量在 :647 与 :747 两处复用，属既有缺陷非本次回归）——再遇"切患者页签报 reading 'xiTongId'"先对照这里，别当新缺陷排查。回归锚点 `tests/patientTabMenuFallback.test.mjs`（.mjs 是 ESM，node:test 须 `import`，`require` 直接 ReferenceError）+ `tests/menuProjection.test.cjs`（10 pass）。

## 弹窗重复挂载医生站报 $router 重定义：VTE 打开评估单/同意书须复用「病历文书」页签（2026-11-19/20，VTE 会话 `01a1ee05`）

场景：VTE 工作台「打开评估单/同意书」入口原实现经宿主弹窗再次挂载 `df-web-zhuyuanysz`，浏览器报 `Cannot redefine property: $router`，正文接口尚未发出，页面一直「加载中」。

- **错误做法**：跨子应用打开医生站患者级页面时，用 loadChildApp/弹窗把同一医生站应用再挂一个实例——全局 `$router` 重定义直接把页面卡死。
- **正确做法**：复用当前患者已打开的原生「病历文书」页签（`/bingLiWenShu`），每次按用户点选的文书定位到对应原件。
- **页签实例是保活的，二次请求不会重新初始化**：医生站保留文书页签实例，第一次打开成功后，后续打开请求不会重走初始化——复用页签的入口必须主动处理「本次请求定位这次点选的原件」，不能假设页签会自动响应。
- 验证：152 连续打开 3 份评估单、预防/溶栓两类同意书，5 份均读到正文（会话 `01a1ee05` 末段 20620–21659 行）。

## 环境事实

- `df-web-ruyuanzbzx`（入院准备中心，xiTongId 15，端口 8030）在 GitLab `df-his-frontend/lc/` 分组，但**不在** dongfang/his/code 的 clone-all-repos.sh 清单里，本地默认未克隆需手动 clone（分支 RC_2.16.1_250514）。预入院页 `src/pages/home/yuruyuan/index.vue`，行数据含 bingRenId/bingRenZyId/yuYueBrId/shouZhiSj/yuYueRq。

## 关联技能

- `yunxiao-requirement-archiver`（交付流程）
- `dfhis-menzhenysz-frontend-map`（门诊医生站地图）
- `dfhis-reopen-lessons`（病历夹身份 URL / menZhenZyBz）
- `dfhis-cdr-external-access-session`（程序外/第三方 client_credentials 直开病历夹时的身份缺失与裸 OAuth/login 链路）
- `dfhis-micro-report-yaomin`（病历夹检验报告微生物药敏列，df-web-cdr TestReport.vue / df-mic-cdr）
- `dfhis-consultation-orders`（病历夹挂接会诊申请链 gy_binglijiaxmsz：moni 模拟科室经 OAuth/localStorage('position') 污染与 SelectKeshi 校验豁免判据，DFHIS-33000 152 实证）
- `dfhis-vte-workbench-score-authority`（VTE 嵌入工作台切回/重激活患者时事件提醒四通道轻刷新：`reused`/`changeActiveCaiDan`/`IntersectionObserver`/`activated`，`d0f3aaa`）
- `dfhis-vte-metrics-embed`（VTE 防治指标单页挂载的 qiankun 双层路由 query 竞态丢失 404 与 `:tab` 路径裁剪防坑，`6406dda`）
- `qc-ai-evidence-locator`（qc-ai Electron 桥上的质控定位：患者代际/槽位校验、患者级桥路由，跨产品同类患者上下文问题）
