---
name: dfhis-bingansy-patient-switch-empty-zyid
description: 病区医生站停留在病案首页时从左侧病人列表直接切换病人，病案首页整页空白并弹「请求数据有误: 病人住院id 不能为空」的根因链与修法（DFHIS-33543）。用于排查或修改 df-web-zhuyuanysz 患者页签容器 tablist/bingRen.vue 的 activePatient 生命周期、病案首页（bingAnShouYeNew／bingAnShou）切换病人后空白或串病人、费用组件 feiYongXx 发空住院 ID 请求、左侧切换病人后页签残留，以及同一功能在 15.3／SP19／SP20 线与 16.1 线表现不一致的排查。触发词：病案首页切换病人空白、病人住院id 不能为空、activePatient、computed 还是 mounted 赋值、bingRen.vue、triggerLazyLoad、getBingRenFyByBingRenZyId、openBingRenTabs、REPLACE_TAB、DFHIS-33543、已缓存异步组件 created 早于父组件 mounted、修复没跨线合入。
---

# 病案首页左侧直接切换病人空白并报「病人住院id 不能为空」（DFHIS-33543）

## 状态

已完成 feature 分支与 `RC_2.16.1_250514` 合并推送收口，2.15.3 系发布线待合（2026-12-12 15:58 更新）：`df-web-zhuyuanysz` 分支 `feature-DFHIS-33543`（基线 `origin/release_2.15.3_250515` `1ebc6a497`）在首版 `88675c073` 后于 12-12 00:39–00:46 追加 2 笔加固提交并推送至 `6213eab0b5d4e3ba669bd5620e505b14abb2dce4`（`f49fd112d`、`6213eab0b`）；`RC_2.16.1_250514`（基线 `587938a6b`）已完成 3 笔 cherry-pick（`7e2a78b34`、`ef3beb333`、`c2317682bd8f30b2c52b1943cbe2969dc6cd598c`），重跑 13 个测试文件与生产构建（29.42s），跑通 151 门户最终同源挂载本地构建 E2E（`evidence/e2e-rc16-final/result-fixed.json` `PASS`，`localDistHits: 340`，3 名患者连续切人全通），已快进推送 `RC_2.16.1_250514` 并回读远端（`c2317682b` 已在后续远端 tip `43e4beda4` 祖先链中），已发钉钉群通知（`errcode=0`）、回写云效补充评论 `24994754` 与 `客户端变更`（补列 `RC_2.16.1_250514`）并清理临时克隆。**镇平人民医院所属 `release_2.15.3_250515` / `SP19` / `SP20` 线仍未合入与现场复验**。云效状态保持「开发测试」（`是否AI修改=是`，大白话评论 `24987262`、交付评论 `24991035`、16.1 补评 `24994754`、2 张脱敏截图）。

## 场景

【镇平人民医院】病区医生站：打开一位病人的病案首页后，直接在左侧「病人切换」列表点另一位病人，新病人的病案首页整页空白，并弹后端校验错误「请求数据有误: 病人住院id 不能为空」。首次打开（先进医嘱页签再点病案首页）正常，只有「停留在病案首页直接切」必现。

## 根因链

1. **发布线形态不一致**。`src/components/base/tablist/bingRen.vue`（患者页签容器）的 `activePatient`：
   - 2.15.3 系三条线（`release_2.15.3_250515`、`release_2.15.3_SP19_tag_260830`、`release_2.15.3_SP20_261013`）：`data()` 里 `activePatient: null`，到 `mounted()` 才赋值（源码注释写明是从 `created` 移到 `mounted`，防止后续 `created` 里出现 `await` 导致为空）。评审在 SP20 线工位直读确认。
   - `RC_2.16.1_250514`：已是 `computed`（评审在 16.1 合并副本直读确认；引入提交号与 DFHIS-30179 的对应关系出自工单 PRD，未逐提交核对）。该修复从未合回 2.15.3 线。
2. **父子的初始化顺序**。切病人时新患者页签容器的 `created()` 立即把病案首页页签置为打开；病案首页是上一位病人已加载过的异步组件（模块已缓存），Vue 2 会在父组件 `mounted()` **之前**先跑子组件的 `created()`／`mounted()`。子组件此时读 `activePatient` 得到 `null`，住院 ID 解析成空串并滞留。
3. **子组件没有兜底**（15.3 与 16.1 共存）：新版、旧版病案首页及各自 `layout.vue` 的 `patient()` 只读页签容器的 `activePatient`；主数据加载失败进 `catch` 后仍无条件调 `triggerLazyLoad()`，500ms 后挂出费用组件；两版 `feiYongXx` 的 `getBingRenFy()` 无空值拦截，直接请求 `getBingRenFyByBingRenZyId('')`，后端必填校验抛错弹窗。
4. **附带隐患**：`tablist/index.vue` 的 `tabList` 监听只在页签数变少时清理 `openBingRenTabs`，`REPLACE_TAB` 替换病人（数量不变）时残留旧病人的键。

主应用 `df-web-main` 无责（工单 PRD 记载）：切换病人时先拉完整病人信息，再依次广播换病人、换页签、换菜单。

## 错误做法与正确做法

- **错误做法**：见到后端报「病人住院id 不能为空」就去放开后端校验，或只给费用组件加判空。后端必填是对的；只加判空只是不弹窗，页面仍然空白。
- **正确做法**：
  - 父容器提供的「当前病人」必须是 `computed`（按当前页签的 `patientKey` 在页签列表里找，找不到再退到 `currentView` 自带的病人信息），保证子组件 `created()` 时已就绪。**把父容器的赋值从 `created` 挪到 `mounted` 前，先想「子组件会不会先于父组件 `mounted` 运行」。**
  - 子组件解析病人要按当前页签严格匹配，不得回退读全局的「当前激活病人」（多病人页签同开时会串病人）。
  - 缺住院 ID 时不触发费用懒加载；费用组件自身对空住院 ID 直接短路返回，不发请求。
  - 页签列表变化时按「旧有、现在没有」的差集清理，不看数量增减。
- **排查线索**：同一功能在 16.1 正常、在 15.3／SP19／SP20 异常（或相反）时，先比这几条线同一文件的形态，再查是哪次修复没有跨线合入。

## 修法（首版 `88675c073` 10 文件 +591/-57；追补加固至 `6213eab0b`）

- `src/components/base/tablist/bingRen.vue`：`activePatient` 改为 `computed`，移除 `data()` 初始 `null` 与 `mounted()` 重复赋值，与 16.1 同形。
- `src/components/base/tablist/index.vue`：`tabList` 监听改为先算出被移除的病人键差集再清理，覆盖 `REPLACE_TAB` 替换场景；追补两条边界——① 当前 `activeKey` 先于首次 `tabList` 填充（`oldVal=[]`）到达时不得误删 `activeKey`；② 连续快切 `A -> B -> C`（`tabList` 直接从 `[A]` 跳变到 `[C]`）时一并清理未进入 `oldVal` 的历史孤儿 key `B`。
- 新增纯业务解析模块 `src/pages/bingRenTabs/bingAnShouYeNew/utils/patientContext.js`（`resolveBingAnPatient` / `resolveBingAnPatientIds`），新旧两版病案首页（`bingAnShouYeNew` / `bingAnShouYe`）与各自 `layout.vue` 统一接入，缺住院 ID 时阻断无意义费用懒加载。
- 新旧两版 `children/feiYongXx/index.vue`：`getBingRenFy(住院ID)` 优先取入参再取组件值、过滤空白与非原始入参（防误传 `MouseEvent` 等事件对象当 ID 发出）、为空直接短路返回；用 `lastRequestedBingRenZyId` 做同 ID 去重（父组件显式拉取后随后的 prop `watch` 不重复发第二次请求；住院 ID 置空时清零标识，切回原患者可重拉）。
- 新增回归测试 `tests/bingAnShouYeNew/bingAnShouYePatientSwitch.test.js`（首版 405 行，追补扩至 565 行）。

## 追补加固与 16.1 合线防坑（`f49fd112d`、`6213eab0b` 源码直读）

1. **`watch` 与异步恢复分支不得在 `isInitialized === false` 前抢跑 `triggerLazyLoad()`**：场景——给新版病案首页加 `watch` 监听住院 ID 异步恢复后补调 `triggerLazyLoad()`。错误做法——只要新住院 ID 非空就调用 `triggerLazyLoad()`，不判 `this.isInitialized`，首屏初始化未结束前抢跑会导致附加页（如 `showFuJiaYeForm`）漏挂或状态错乱。正确做法——`watch` 与 `getBingAnBingRenXx` 补触发分支均同时守卫 `this.isInitialized && !this.lazyLoadTriggered`，仅首屏置 `isInitialized = true` 后才允许补触发一次；`created()` 末尾仅在具备 `externalData` 或有效住院 ID 时才调用 `triggerLazyLoad()`。
2. **患者页签与独立路由的严格隔离边界**：在患者页签内（`currentView.tabType === 'patient'`）若 `patientKey` 为空或非 `zy_` 前缀（如 `mz_`），严禁越权回退读取共享 `$route` 或全局 `tabActivePatient`（多页签并开必串患者）；独立路由带 `?住院ID=...` 与全局 `tabActivePatient` 不一致时同样不得串患者，数组形态 query 取首项并兼容 `bingRenZyXx` 结构。
3. **空 `patient={}` 防崩溃守卫**：新旧两版 `layout.vue`（`guiDangabled`、`chaKanBingAnShClick`、`DIPfenzuYCClick`）与新旧两版首页 `getQianMingXx` 在 `patient` 为空对象时必须安全短路不抛 `TypeError`；`getQianMingXx` 优先使用兜底恢复后的住院 ID，无 ID 不调签名接口。
4. **跨 15.3 / 16.1 共用源码单测须空白不敏感**：两条发布线同一文件存在缩进/换行差异，断言源码接线的正则若写死空格会在另一条线假红，统一改用空白不敏感正则（提交 `6213eab0b`）即可双线复用。

## 证据边界

- 根因两头的源码形态（SP20 线 `data`＋`mounted` 赋值、16.1 线 `computed`）为评审直读；15.3、SP19 两条线的形态据工单 PRD。
- 交付与合线边界：`feature-DFHIS-33543` 首版 `88675c073c63382a0369ec05170603748c470b6c` 已完成云效「开发测试」交接（`evidence/final-delivery-readback.json`），随后于 2026-12-12 00:39–00:46 追加 2 笔加固提交并推送至 `6213eab0b5d4e3ba669bd5620e505b14abb2dce4`；`RC_2.16.1_250514`（基线 `587938a6b`）已于 2026-12-12 15:58 完成 3 笔 cherry-pick（`7e2a78b34`、`ef3beb333`、`c2317682bd8f30b2c52b1943cbe2969dc6cd598c`）、13 个测试文件与生产构建（29.42s）、151 门户最终同源挂载本地构建 E2E（`evidence/e2e-rc16-final/result-fixed.json` `PASS`，`localDistHits: 340`、`app.b3e0f38c1ceccc87b93f.js`，3 名患者 6 次接口全部 HTTP 200 `returnCode: 1`，0 空住院 ID、0 弹窗报错）、快进推送与远端祖先链校验（`ANCESTOR_VERIFIED=true`，远端后续演进至 `43e4beda4`）、钉钉群通知（`errcode=0`）、云效补充评论 `24994754` 与临时克隆清理；**镇平人民医院所属 2.15.3／SP19／SP20 仍未合入**（需合入全量提交，16.1 线主根因已不存在、仅同步第 3、4 条纵深防护文件与单测）。
- 单测与构建：`bingAnShouYePatientSwitch.test.js` 改前红（复现 `activePatient === null` 及费用请求传空住院 ID 报「请求数据有误: 病人住院id 不能为空」），改后绿；Node `18.x` 跑通 `tests/bingAnShouYeNew/*.test.js` 11/11 与 `tests/hisQc/bingAnShouYeCancelArchiveQc.test.js` 2/2（`evidence/green-tests.txt`）；`yarn build` 0 errors（44.40s，构建后还原 `build/version.js` 自动改写的 `package.json`/`public/config.json`）。
- 门户实测（2026-12-11 晚修订探针后重跑 PASS）：脚本 `verify-binganshouye-switch.cjs` 在 151 真实门户把 `/apps/10/` 的 JS／CSS 回源到工位本地构建（`localDistHits: 237`，`app.*.js` 命中本地 `app.1076fab15da508cc732b.js`；`index.html` 仍用线上件，资源按「文件名去哈希」匹配），依次完成首开患者 1 → 左侧「病人列表」抽屉双击切到患者 2（`drawer_dbClick`）→ 向下快切按钮（`.bing-ren-list-control-down`）切到患者 3（`control_down_nextBingRen`）。最新 `evidence/e2e/result-fixed.json`（`15:38:43Z`–`15:38:58Z`）为 **`verdict: PASS`**，5 项断言全真（`distOk`／`allDialogsClean`／`switched2Ok`／`switched3Ok`／`noEmptyCalls`）：三步均检出 `componentName: "bingAnShouYeNew"`、`homeCount: 1`、`hasComputedActivePatient: true`、`hasSyncPatientIdentifiers: true`、`bingRenZyIdPresent/MatchData/MatchBase` 全真、`feiYongReady: true`、`pageLoading: false`；病案主数据、费用两个接口各 3 次请求全部带非空住院 ID、HTTP 200、`returnCode: 1`，传空住院 ID 请求与报错响应均为空，三步零报错弹窗。
- **探针修订与复用要点（取代此前 FAIL 与「多半在 iframe」的推测）**：首轮 `result-fixed.json`（`10:22Z`）报 `verdict: FAIL` 仅因 `frameState` 三步全空，此前曾推测子应用在独立 iframe；修订版 `inspectHomeState` 改为遍历 `page.frames()`（跳过 `about:blank`/`chrome-error://` 并配 4s `Promise.race` 防挂起），在每个 frame 内扫描全部 DOM 的 `el.__vue__` 并递归 `$children`（兼容 qiankun 独立 Vue 根实例与子 iframe 两种挂载，优先取可见实例），实测命中的 `frameUrl` 与顶层 `topHeader.url` 一致（`/apps/10/zy_<id>/bingAnShouYe`），说明 151 无 `devDebug` 时组件挂在同页 qiankun 微应用根下（只扫 `#app.__vue__` 会漏）。另：直接断言运行期组件特征（`bingRenVm.$options.computed.activePatient` 与 `typeof homeVm.syncPatientIdentifiers === 'function'`）可同时证明本地修复构建确已接管运行态。
- 可复用的两处脚本做法：本地构建回源只拦 `.js`／`.css`——`/apps/10/` 下的按本地文件名匹配（先精确、再去哈希），根路径 `/js/`、`/css/` 只在文件名连哈希完全一致时才替换，其余请求放行；切病人读 `.bing-ren-list` 的 `__vue__` 取在院列表，对 `.bing-ren-list-inner` 里的可见行双击，取不到行再点向下切换按钮。当前仅跑了 `MODE=fixed`，未留 151 基线复现对照件（`result-base.json`）；该脚本含本机绝对路径与多字段 PHI 脱敏采集，待带 shell 会话去除个人路径、补配套 README 并过 `node --check` 后再收录进 `dfhis-e2e-reuse`（无 shell 环境禁止手抄含脱敏字段脚本）。

## 关联技能

- `dfhis-yizhu-kaili`：医嘱开立页，同属患者页签容器的使用方。
- `his-release-merge`：修复跨 15.3／SP19／SP20 合入；16.1 只需纵深防护。
- `dfhis-company-environment`：客户所在发布线对照。
