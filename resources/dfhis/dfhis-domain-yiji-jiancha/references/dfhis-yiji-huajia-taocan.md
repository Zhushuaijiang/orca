---
name: dfhis-yiji-huajia-taocan
description: DFHIS 医技划价（df-web-yijigl）「套餐」入口与套用链路口径。用于门诊/住院划价增加或排查套餐按钮、套餐弹窗套用后不生效、taoYongHandler 事件、shouFeiTc/护理费用组套、df-web-zhushujugl 跨应用回调、门诊与住院 tab 同时挂载导致事件串台，以及 zhuYuanFeiYongLr/menZhenFeiYongLr 套餐开立能力差异。触发词：医技划价套餐、住院划价套餐按钮、套餐套用、套餐明细落错页、套餐窗口空白、检查划价与医技划价串台、taoYongHandler、taoCanKaiLi、shouFeiTc、护理费用组套、DFHIS-32958。
---

# 医技划价套餐入口与套用链路

来源：DFHIS-32958（2026-10-30，岳西县中医院，住院划价底栏缺套餐按钮）。页面拓扑与门诊链路已在本机代码复验（基线 `df-web-yijigl` `origin/RC_2.16.1_250514` @96ca0bd）。**实现已在本地完成并测试通过**（初版 `c67052f`，协调者两次提交 `ac02fb5`、`8487eff`；最终被测 HEAD 为 `8487eff`），落地形态、验证状态与遗留风险见文末「已交付实现」；不要再按归档阶段的「待决策」理解。已推送 `feature-DFHIS-32958`（tip `8487eff`）；**2026-11-01 主路径端到端已用真实病人验证通过（两轮 PASS），云效已转开发测试（负责人张伟）**，明细见文末。

## 页面与组件拓扑

- 仓库 `df-web-yijigl`，页面 `src/pages/yiJiHuaJia/index.vue`（菜单「医技管理」37）。
- 三个页签：`mzhj` 门诊划价（默认、非 lazy）、`zyhj` 住院划价（`lazy`）、`tjhj` 体检划价（`lazy`，受 `showTiJianTab` 控制）。
- **lazy 只延迟首次挂载，不会在切走时销毁**：用户先开过住院 tab 再切回门诊，两个 tab 的子树同时存活。`window.globalEvent` 上的同名事件会同时送达两边的监听器——这是本类改动最大的坑（见下）。
- 明细组件：门诊 `components/menZhenHuaJia/mzHuaJiaMingXi4ZhiXingXm.vue`；住院 `components/zhuYuanHuaJia/zyHuaJiaMingXi4ZhiXingXm.vue`。
- 费用录入组件：`components/base/menZhenFeiYongLr`、`components/base/zhuYuanFeiYongLr`（各自有 `js/luRuMethod.js`）。

## 门诊套餐链路（现行参照实现）

- 底栏按钮（`mzHuaJiaMingXi4ZhiXingXm.vue:445-452`）：
  `<df-permit-button permit-name="套餐维护" permit-key="套餐维护">套餐</df-permit-button>`。
- 点击 `btnFeiYongZtClick`（同文件约 1294）：
  1. `getCode()` 取授权码；
  2. `globalEvent.emit('closeChildApp')` 关闭当前子应用；
  3. 800ms 后 `globalEvent.emit('loadChildApp', {...})` 以弹窗方式打开 `df-web-zhushujugl` 的 `/feiYongGl/shouFeiTc`，`dialogTitle='护理费用组套'`，query 带 `code / enterPath='1' / keShiId / yaoPinCdJgParamToJson / jiaGeTx`。
- 套餐窗口「套用」后通过全局事件 `taoYongHandler` 回传套餐对象；门诊费用录入在 `menZhenFeiYongLr/js/luRuMethod.js:618` 注册、`:718` 处理：
  - `tableData` 为空直接 return（未选病人 → 无动作）；
  - 以最后一行为模板 `btnAddClick` 造一行，再写 `taoCanId`、`taoCanMc = 名称<套>`，最后 `taoCanKaiLiHandler(taoCanId, row, index)`。

## 住院现状与复用点（DFHIS-32958 前）

- `zyHuaJiaMingXi4ZhiXingXm.vue` 底栏原本**没有**套餐按钮（只有门诊有）；现已补齐。
- `zhuYuanFeiYongLr` 早已具备「套餐开立」能力：
  - `js/luRuMethod.js` 的 `taoCanKaiLi`、`taoCanMxSure`、`TAOCANBZ=1` 分支；
  - 模板 `index.vue` 的 `taoCanMx` 弹窗。
  - 该 mixin 原本不注册 `taoYongHandler`，不会响应套餐窗口回调。
- **不要重写**套餐弹窗/套餐明细回填：补按钮 + 在住院费用录入补一个 `taoYongHandler`（见下）。
- **回调路径里不要调用 `taoCanKaiLi`**（与归档阶段的建议相反，实现时已实测）：它先校验 `row.kaiDanRen/kaiDanKs`（套用新建的空行没有值，直接报「请选择开单医生」），再校验 `手术管理_费用录入药品收费项目权限控制`；且 `getTaoCanJgMx().then` 内执行 `this.luRuLoading.close()`，而 `luRuLoading` 在本路径是 `false`（`luRuMethod.js` data 初值），会抛 `close is not a function`。正确做法是直接 `getTaoCanJgMx` + `$refs.taoCanMx.loadingData(...)`，确认落行仍复用 `taoCanMxSure`。同理，**明细接口失败的错误路径也不要复用 `refreshTableData`**：它末尾同样执行 `this.luRuLoading.close()`，该路径并未创建 loading（默认 `false`），会抛 `close is not a function` 并留下占位行；失败时只提示并清空该行 `taoCanId/taoCanMc`。
- 门诊与住院套餐参数口径不同：门诊 `toNursingSetPara` 已是 JSON 字符串；住院 `yaoPinCdJgParameter` 是 data 空对象（配 `watch`，不是 computed），入口经 `getYaoPinCdJgParamToJson()` 序列化，**空对象通常返回空串 `''`**，但 `yaoPinCdJgParameter` 异步未就绪时仍可能序列化成 `'{}'`（评审发现，空串兜底不生效）——两种都视为无效过滤条件，不要据此排查。`jiaGeTx` 住院侧写 `this.bingRenXxHelper?.jiaGeTx || ''`：`undefined` 会被 `JSON.stringify` 丢键，空串不会，判读见 `dfhis-e2e-reuse` 的「判 FAIL 前先排除三类假阴性」。`this.currentYkfForYy` 全仓无定义（仅 6 处调用），两端都沿用 `undefined`，不是本次引入。

## 页签串台（关键坑）

DFHIS-32958 已采用「模块级来源标记 + 页面路由/激活守卫」组合（下面方案 1 的变体，未使用 `activeName` 单一来源），落地细节见「已交付实现」。

- **错误做法**：照抄门诊，在 `zhuYuanFeiYongLr` 直接 `window.globalEvent.on('taoYongHandler', ...)`。一旦门诊 tab 先挂载过，两个监听器共存，一次「套用」会同时命中两套费用录入，可能给门诊患者错误加行，或在住院未选病人时静默失败。
- **跨页面还有第二组监听器**：同一个 `zhuYuanFeiYongLr` 组件被医技划价（`zyHuaJiaMingXi4ZhiXingXm.vue`，住院 tab 为 lazy）和检查划价（`pages/jianChaHuaJia/components/zhuYuanHuaJia.vue`，其 `df-tabs` **未加 lazy**，两 pane 随页面挂载）各实例化一次；`App.vue` 的 keep-alive 让两页同时存活。只挡同页两个 tab 不够，必须再用 `$route.path` 区分页面（`/yiJiHuaJia` vs `/jianChaHuaJia`），否则套餐明细会落进检查划价或在无病人时提示「请先选择病人」。
- **正确做法**：事件处理前先校验当前活动页签。按侵入性从小到大：
  1. 页签切换时把 `activeName` 写入单一来源（模块级导出或 `window` 约定字段），两个 handler 各自核对；
  2. 可见性守卫（`df-tab-pane` 若是 `display:none`，可用 `this.$el.offsetParent === null` 判定），先用运行时确认渲染方式；
  3. 在激活/失活时成对 `on/off` 监听（需先确认页签是否 keep-alive）。
- **来源标记必须由打开窗口的按钮在 emit `loadChildApp` 之前 `set`**，不能放进 `taoYongHandler`：`window.globalEvent` 会同步分发给所有监听器，handler 内再标记已经晚于其它实例的判断，防不住串用（DFHIS-32958 讨论阶段两种提案的技术冲突即按此裁决）。
- **不要**凭 `this.$route` 或 `menZhenZyBz` 判门诊/住院页签：两个 tab 共用同一路由，query 不区分。`$route.path` 只能用来判「是否在本页面」（页签之间不行，页面与检查划价/费用补录之间可以）。
- `df-ui` / `df-tab-pane` **不在 `df-web-yijigl` 的依赖里**，由壳 `df-web-bui` 全局提供，子应用 `node_modules` 查不到实现；确认渲染/销毁行为要去壳仓或做运行时验证。

## 已交付实现（DFHIS-32958，2026-10-30）

已定口径：权限名复用「套餐维护」；打开窗口只传 `keShiId`、不传 `bingQuId`；套餐列表不区分门诊/住院；套用展开复用本仓 `taoCanMxSure`（不移植 `df-web-shoumagl`）；跨页签用模块级来源标记隔离；未选病人不打开窗口。

上线/验收提醒：住院按钮是 `df-permit-button permit-name="套餐维护"`，**授权项是 permit-name 的值「套餐维护」，不是按钮文案「套餐」**。客户角色未授该按钮权限时按钮根本不渲染，现场报「没有套餐按钮」先查角色按钮权限，再查代码。

改动文件（`feature-DFHIS-32958`，行号按评审时工作区文件复核；该 worktree ref 指向 `8487eff`，未核工作区是否干净，与 HEAD 有差时以文件为准。初版 `c67052f`，协调者补丁 `ac02fb5`、`8487eff`；测试报告最终口径为 `8487eff`）：

1. `src/assets/utils/taoYongSource.js`（新增）：模块级 `source` + `setTaoYongSource/getTaoYongSource/clearTaoYongSource`；`clear(v)` 只清匹配值，`clear()` 清空。
2. `mzHuaJiaMingXi4ZhiXingXm.vue` `btnFeiYongZtClick()`（约 1296）：`closeChildApp` 之前 `setTaoYongSource('mz')`。
3. `src/pages/menZhenFeiYongBl/index.vue` `btnFeiYongZtClick()`（约 1032）：同样 `setTaoYongSource('mz')`。**这是第三个打开 `shouFeiTc` 的入口**，与门诊划价共用 `menZhenFeiYongLr` 的 handler；加守卫时漏掉它会让门诊费用补录的套餐套用静默失效。
4. `menZhenFeiYongLr/js/luRuMethod.js` `taoYongHandler`（约 719-735）：先 `getTaoYongSource() !== 'mz'` return，再 `this._inactive` return，再要求 `$route.path` 为 `/yiJiHuaJia` 或 `/menZhenFeiYongBl`；**不清来源标记**（见遗留风险）。`$route.path` 是 VueRouter 剥离子应用 base 后的值：本应用 base 为 `/apps/37`，比较值就是 `/yiJiHuaJia`，不是 `/apps/37/yiJiHuaJia`。
5. `zyHuaJiaMingXi4ZhiXingXm.vue`（约 367、2616）：底栏「患者360」后、「手工报告」前加 `<df-permit-button permit-name="套餐维护" permit-key="套餐维护">`，`:disabled` 绑定缺 `bingRenZyId`。`btnFeiYongZtClick()` 先校验 `patientControlInfo.zyBingRenXx.bingRenZyId`（否则提示「请先选择病人」）；**若 `bingRenXxHelper` 尚未初始化，先 `await this.getBingRenHelperData(...)` 补齐**——用户未聚焦医嘱行时价格体系 `jiaGeTx` 还没加载，直接开窗会传空；补齐失败要提示并 return，不能继续开窗（否则 `jiaGeTx` 为空，套用时才由 handler 报「请先选择病人」）；然后再 `setTaoYongSource('zy')` → `getCode` → `closeChildApp` → 800ms → `loadChildApp('/feiYongGl/shouFeiTc')`。query 为 `code / enterPath='1' / keShiId / yaoPinCdJgParamToJson: getYaoPinCdJgParamToJson() / jiaGeTx: this.bingRenXxHelper?.jiaGeTx || ''`，不传 `bingQuId`。
6. `zhuYuanFeiYongLr/js/luRuMethod.js`（约 450、491、3738-3787）：`created` 注册 `window.globalEvent.on('taoYongHandler', this.taoYongHandler)`，`beforeDestroy` 里成对 `off`。`taoYongHandler(taoCanMsg)` 顺序：来源 `'zy'` → `$route.path === '/yiJiHuaJia'` 且非 `_inactive`（检查划价页复用同一组件且 keep-alive，防止落错页）→ `clearTaoYongSource('zy')` → `taoCanId`/病人校验 → 空列表 `addRow(undefined, jianChaSqd)`，末行有项目 `addRow(末行)`。**`addRow` 会因 `addEnd=false` 或序列号接口失败静默早退**：以 `beforeCount` 比对，长度未变且末行已有项目时提示「新增费用行失败，请重试」并 return，绝不能覆盖已有末行；`addRow` 抛错同样提示并 return。随后写 `taoCanId` / `taoCanMc = 名称<套>`，直接 `getTaoCanJgMx(id, '0', jiaGeTx, currentYkfForYy)`，`$nextTick` 里 `$refs.taoCanMx.loadingData(...)`；catch 时清掉 `taoCanId/taoCanMc`。

测试与验证（最终被测 HEAD `8487eff`，Node v22.23.3；HEAD 每前移一次就在新 HEAD 上全量复跑单测/构建/E2E）：

- `tests/unit/taoYongSourceIssue.test.cjs` 6/6 子测试（来源隔离、非 zy 不落行、无病人不开窗、补录入口不被拦、非医技划价页不消费、mz 路由守卫、addRow 静默/抛错兜底、taoCanMc 缺省），已追加进 `package.json` 的 `test:unit`；`npm run test:unit` EXIT=0（11 个测试文件），`npm run build` EXIT=0，构建回写的 `public/config.json` 已还原。
- E2E `dfhis-e2e-reuse/scripts/DFHIS-32958/e2e/verify-DFHIS-32958.js`，9/9 PASS：按钮位置、未选病人置灰、选病人可用、真实点击捕获 `loadChildApp`（`enterPath=1`、`keShiId`、`jiaGeTx="2"`、无 `bingQuId`）；keepers 已收录该行（含可见按钮、并发重编译、合成病人三个陷阱）。
- 测试报告 `DFHIS-32958/WORKER_TESTING_REPORT.md`；attempt1 FAIL 是脚本误抓隐藏门诊按钮（假阴性），attempt2 ERROR 是并发修改触发 devServer 重编译（`LOADING_SOURCE_CODE: Failed to fetch`），attempt3 PASS @`ac02fb5`，attempt4 在 `8487eff` 上 9/9 PASS（最终口径）。
- **报告一度只覆盖 `ac02fb5`**（含评审修复：mz 页路由/`_inactive` 守卫、addRow 兜底、refreshTableData 崩溃等）；HEAD 前移到 `8487eff` 后已重跑单测/构建/E2E 并把报告改成 `8487eff` 口径（单测 6/6、9/9 PASS）。对外引用「测试通过」仍必须同时给被测 SHA：旧 HEAD 的结论不能直接套到新提交，接手先 diff `ac02fb5..8487eff` 再决定是否复测。

本地端到端验证配方（DFHIS-32958 实测，2026-10-30）：

- 套餐窗口是独立子应用 `df-web-zhushujugl`，端口以门户 `df-web-main/src/config/apps/apps.dev.js` 的 `df-web-zhushujugl.entry` 为准（本次为 `//localhost:8033`；测试报告里写的 8028 不要当配置值沿用）。不启动时弹窗只有标题和空框，且不一定报错。
- 本仓没有 `node_modules` 时，借用任意已装依赖的 `df-web-zhushujugl` worktree（如 `DFHIS-32809/code/df-web-zhushujugl`），用其 `node_modules/.bin/vue-cli-service serve --port 8033`（Node 18 + `NODE_OPTIONS=--openssl-legacy-provider`），只读不改对方代码。
- `df_zhushuju.gy_taocan` 按科室/病区配置：登录科室「二院检验科」keShiId=7732 为 0 条；keShiId=7664 有套餐，可用 `loadChildApp` 传该科室先验证窗口渲染。
- **主路径已跑通（2026-11-01，取代 2026-10-30「跑不通」结论）**：此前 `[keShiId]不可为空` 有两个根因——(1) Vuex 注入科室必须**整对象替换** `store.state.config = {...store.state.config, currentKeShi, currentKeShiList:{}, currentKeShiBingQu:{}}`，只赋 `currentKeShi` 不触发 mapState 重算；(2) 套用前必须先聚焦一条真实执行项目行（`handleYiZhuZxXmRowClick4vxe`），否则空行的开单科室为空，`addRow` 内 `getErJiKuDuiYin` 报 `[keShiId]不可为空`。配套两步：病人列表与执行项目两处日期各放宽到 365 天（默认 7 天查 0 行；绑定病人后执行项目要单独重查一次）；他人 dev server（本例 8028 病区医生站）的 entry 执行会抛 qiankun `Cannot redefine property: $router`，使**下一个**挂载的子应用（医技划价）渲染 404，E2E route 把该端口 `route.abort()` 即稳定。科室 7664（呼吸内镜室）有真实住院病人（在院：测试质控20之子1/A00000008，15床/综合外一病区）+ 2 个真实套餐：套用「全麻气管镜」7 条明细入收费列表（1 行变 8 行，总费用 204.00）、「普通局麻气管镜」4 条（1 行变 5 行），两轮 PASS。保存被既有卫材库存门禁拦（152 综合外一病区二级库该批耗材库存 0，弹「库存不足提示」后静默返回、`zy_jifeidan` 无新行），属环境数据条件非代码缺陷。脚本 `e2e/verify-mainpath-DFHIS-32958.js`（四栈：门户 9010 + bui 8034 + 本仓 8022 + zhushujugl 8033，`UI_BASE_URL` 与 `MAINPATH_KE_SHI_ID/TAO_CAN` 环境变量注入；已归档进 `dfhis-e2e-reuse/scripts/DFHIS-32958/e2e/`）。

遗留 / 回归风险：

- **mz handler 不清来源标记**（zy 侧会 clear）：门诊划价与门诊费用补录两页 keep-alive 并存时，一次 mz 套用可能被两个实例重复消费。`ac02fb5` 报告时 mz 连页路由守卫都没有；`8487eff` 已补路由与 `_inactive`，但清源仍缺，后续改动应收口。
- **`addEnd` 卡死会连带套餐套用写错行**：`addRow` 在 `zhuYuanFeiYongLr/js/luRuMethod.js` 约 `:1454` 置 `addEnd=false`，只有约 `:1797`/`:4124` 才恢复。套餐 handler 里 `await addRow(...)` 若抛错且未 try/catch，会留下长期 `addEnd=false` 的实例；之后再套用，`addRow` 静默早退、`rowIndex` 仍指向旧末行。必须 try/catch + 新增前后比对 `tableData.length`，两者缺一都会把 `taoCanId/taoCanMc` 写到已有收费项目上。
- **真实病人路径已验（2026-11-01）**：科室 7664 有真实在院病人（测试质控20之子1），主路径「聚焦执行项目→点套餐→套用→明细入列表」真实数据两轮 PASS；此前 152 检验科(7732) 365 天病人为 0 时的 VM 合成上下文只是过渡手段，复测优先换科室找真实数据再考虑合成。`getBingRenHelperData` 兜底与真实非空 `yaoPinCdJgParameter` 的序列化仍未被 E2E 覆盖。
- **跨应用回调契约未在本仓验证**：`taoYongHandler` 由 `df-web-zhushujugl` 发出，payload 字段（`taoCanId`/`taoCanMc`/明细）是否与本仓假设一致只能在联调时抓真实 emit；不要只按门诊 handler 的字段推断。
- **空占位行能否保存未验证**：`taoCanMxSure` 展开后住院侧保存（费用、数量、执行科室校验）未在真实病人上跑过；真机联调必须补这一步，不能只证明「明细入列表」。
- 来源标记是模块级单值：点了「套餐」但未套用就关窗会残留，下次打开另一页签套餐会覆盖。若出现「A 页签套用串到 B 页签」，先查这个残留与监听注销。评审建议在关窗、`getCode` 失败、路由不符时统一 `clear`，可作为后续收口（当前靠「每次开窗前覆盖」兜底）。
- 任何新增打开 `shouFeiTc` 的入口都必须在打开前设置来源，否则会被对应 handler 静默丢弃。改动前先 `grep -rn "feiYongGl/shouFeiTc" src` 找全入口（当前 3 个）。
- 测试 worker 的报告口径是「未 commit/push 测试改动」；主 agent 已把实现+评审修复 amend 后推送到 gitlab 新分支 `feature-DFHIS-32958`（2026-10-30 04:19 推送成功，`git status -sb` 与远端同步）；云效字段/评论回写在会话内未见，接手先核远端 tip 与工作项，勿假定已完成。

## 关联技能

- 同页滚动性能与页签/组件定位：`dfhis-yiji-huajia-scroll-performance`。
- 补费列与执行人默认值（同组件 `menZhenFeiYongLr`）：`dfhis-yiji-huajia-bufei-lie`。
- 补录费用默认开单人/科室：`dfhis-yiji-huajia-bulufei-moren`。
- 卫材数量三源口径：`dfhis-yiji-huajia-weicai-shuliang-sanyuan`。
