---
name: dfhis-consultation-orders
description: 设计、修改或评审 DFHIS 会诊单（门诊/病区医生站）相关功能时使用：指定医生会诊同科室查不到、科室全员可见与接受权限分离（会诊管理_邀请科室查询操作控制默认）、接受/接受并完成时生成医嘱与费用的参数、共享会诊组件（hui-zhen-sq）、护士站右键查看会诊申请单无反应/弹窗不显示（懒挂载 ref、getHuiZhenDialogInstanceAsync）、暂存按钮显隐 zanCunVisible 与会诊书写模式（会诊_多学科会诊模式 1|1/2|1/1|4、首位3指定MDT科室但可不指定医生、按科室收费空医生医嘱项目、重复邀请提示、MDT 分科室完成自动落状态 3 被 refreshData 覆盖 dtoState 吞掉）、暂存后会诊时间未入库（弹窗绑 huizhenjssj≠业务 huizhensj，暂存需双字段双写并查库验收）、会诊单打印自动保存链路（print 前置静默保存、saveHuiZhenDan dtoState=1 只更新不改状态）、门诊患者跨门诊/住院医生站入口、病历夹查看门诊会诊弹「科室已作废/科室没有」（gy_binglijiaxmsz 挂接配置、moni 模拟科室、localStorage('position') 污染且 isMoNi=1 跳过清理、SelectKeshi validateCurrentKeShi、DFHIS-32097 回归载体）、menZhenHuiZhenAction 调用、会诊类型排除和幂等条件、会诊类型字典 10405/会诊方式 10441、紧急程度 jinjicd、会诊列表展示位（门诊管理/ysz/hsz/BUI 病人列表）、病区会诊单编辑保存把 kezhixbz 覆盖成 0 导致会诊列表丢病人（Seata TCC 回滚只删本次新增单、已有单 update 残留）时使用。
---

# DFHIS 门诊会诊医嘱生成

本技能固化 DFHIS-31946 的业务口径和返工教训。需求作用于“门诊患者的会诊单”，不能用当前操作医生所在的门诊/住院工作站替代患者与会诊单身份。

## 业务开关与显示条件

- 参数【会诊医嘱_门诊会诊医嘱生成时机】默认 `0`：`0` 不生成，`1` 在接受时生成。读取参数必须使用主框架下发的当前 `appInfo.yingYongId`，禁止写死应用 `04` 或用可选 URL 参数猜应用身份。
- 参数为 `0` 时，普通、急诊、外院门诊会诊不显示“会诊医嘱”，不校验会诊医嘱项目，不调用生成接口，也不能误报 MDT 参数未维护。
- 参数为 `1` 时，仅在会诊单为申请中、当前动作是接受或接受并完成、且 `hz_huizhendan.yizhuid` 为空时，允许显示并生成 `mz_yizhu`、`mz_yizhufy`，随后回写会诊单 `yizhuid`。已有 `yizhuid` 必须按已生成处理，避免重复计费。
- 多学科会诊和院内大会诊当前不参与门诊计费；无论其他收费参数如何，都不显示或生成本链路医嘱。不要把普通会诊的项目必填校验泄漏到这些类型。

## 会诊类型、紧急程度与会诊列表展示位（DFHIS-32549 口径）

- 会诊类型 `huiZhenLx`：`hui-zhen-sq` 内默认 radio `普通1/急诊2/MDT3/院外4`（院内大会诊 6 已注释停用）；`getByDaiMaLb('10405')` 有字典时**整体覆盖**（daiMaId→value、daiMaMc→label）。改类型取值或新增类型先查字典 10405 是否已配置，不能只看前端硬编码列表。会诊方式是另一个字典类别 10441，两者别混。
- 紧急程度（jinjicd）与会诊类型里的"急诊"是两个独立维度，并存不冲突（DTO 已有 jinJiCd 先例）。加紧急程度类字段不要动会诊类型枚举，也不要复用其校验逻辑。
- 会诊列表展示位至少四处且**不同构**，改动必须逐处核对：门诊会诊管理列表项 `df-web-menzhenysz/.../huiZhenGl/components/OperationSheet.vue`；会诊查询 ysz = df-x-table（key-name 列设置）+ `getListHuiZhenLieBiao`，hsz = df-dx-table（grid-view-name）+ `getListHuiZhenLieBiaoByConditions`（ysz/hsz 两仓页面不同构，不能复制粘贴）；BUI `zhu-yuan-bing-ren-list` 会诊 tab（病人所属=4）用内部 DxTable，列定义在 `column.json` 且受系统参数"住院病人列表_列显示"过滤。
- `hui-zhen-sq` 字段可编辑性由 `editableProps` 多分支赋值（新增 / 特殊情况 / 按 `buttonQxMap`），且表单初始化/重置逻辑有多处副本——新增表单字段必须同步所有 editableProps 分支与全部重置点，否则编辑态不可改或重置后残留旧值。

## 跨工作站入口

- 门诊患者可以申请住院科室会诊，并由住院医生站接受。业务分流首先看患者/会诊单是否属于门诊，再看会诊类型和状态；“在住院医生站操作”不等于“住院患者流程”。
- `df-web-bui` 的共享会诊组件拥有表单、显示条件、接受/完成动作和参数判断；每个实际调用入口都必须显式传递门诊动作契约。住院医生站的会诊查询/接受入口不能只挂共享组件，还要补齐 `menZhenHuiZhenAction` 及对应门诊 BFF 封装。
- 修改共享组件前枚举门诊医生站、住院医生站、会诊查询、右键详情等生产入口。门诊条件必须 opt-in，参数为 `0` 或住院患者时保持既有住院流程、返回值和副作用不变。

## 护士站右键查看会诊申请单无反应（DFHIS-32986/32998）

- 页面归属是 `df-web-zhuyuanysz/src/pages/bingRenTabs/yiZhuKaiLi/index.vue`，护士站通过微前端复用医嘱开立页。`DfHuiZhenSq` 按需挂载时初始 `$refs.huiZhenDialog` 不存在；`handleViewHuiZhen` 若同步执行 `$refs.huiZhenDialog.open()`，首次点击查看会抛 TypeError，并被自身 catch 吞成日志，表现为接口成功但界面无反应。不要按权限或后端取数问题排查。
- 修复口径：三个查看分支均先 `await getHuiZhenDialogInstanceAsync()`，判空后以 `view` 模式打开，保留原查询参数和只读行为；不要为了绕过空 ref 回退 DFHIS-29241 的按需挂载性能优化。回归载体为 `tests/yiZhuKaiLi/yiZhuViewHuiZhenSqdOpenGuard.test.js`，直接执行真实方法并覆盖三个查看分支、实例失败和接口异常。
- 已交付证据：DFHIS-32986 修复提交 `4c9b901a0` 已包含在 `release_2.15.3_SP20_261013`，关联单有护士站真实查看截图且已发布完成；DFHIS-32998 为其重复单。后续遇到同症状先核对目标分支是否包含该修复及最新评论，避免重复实现。

## 病历夹查看门诊会诊弹「科室已作废/科室没有」提示（DFHIS-33000，2026-11-03 已 152 实证，2026-11-08 已交付并流转开发测试）

**根因链（前端提示，非后端）**：`gy_binglijiaxmsz` 病历夹节点 URL 把 `{keShiId}` 替换成**患者当前住院科室** → 门户 `OAuth/login.vue` `handleAuthRenZheng`（L59-91）据此写模拟科室 `{keShiMc:'', positionName:'moni'}` → menzhenysz `main.js:104` 复制进 `currentKeShi` → `SelectKeshi.vue` SP20 分支 `validateCurrentKeShi()`（L260-298）拿它与 `getYiShengMzGhPbKs` 医生门急诊有效科室（menZhenBz/jiZhenBz=1、未作废）匹配，必不中 → 弹「您上次选择的科室【moni】已作废或未勾选门急诊标志」并强制重选（文案【moni】即 positionName 兜底，keShiMc 为空）。152 实测后端接口全部 200、会诊列表照常渲染，弹窗与数据无关。

- **回归载体**：`validateCurrentKeShi` 由 DFHIS-32097（商丘市立，2026-08-21，提交 755957d19/f1f455c1a）引入，15.3 基线与 SP20 均含；升级前构建无此校验，moni 污染无害——白鸟湖升级 SP20 后才开始报错。
- **污染链（正常工作站同页也弹窗的原因）**：门户 `appInfo.js` `SET_POSITION` 把 position 写进 **localStorage('position')**（L96-98）且启动回读（L12），OAuth 链的 moni 位置被持久化，之后任何门诊工作站启动 `windowInfo→currentKeShi` 都是 moni；`CLEAR_MONI_POSITION` 清理仅在 `route.query.isMoNi !== '1'` 时执行（appInfo.js:136），而 OAuth 链 query 恰带 `isMoNi=1`，清理被跳过。
- **测试环境不复现 ≠ 无缺陷**：152 上 OAuth 迷你门户流 subapp `activeYuanQu` 为空 → `getYiShengMzPbKsByZhiGongId` 缺 `yuanQuId` → 400 `[yuanQuId]不可为空` → `pbKsRes=null` → `validateCurrentKeShi` 按 L265-269 整体跳过，只弹接口错误弹窗。复现需注入 yuanQuId 或对齐宁远现网环境。

**152 配置实况与门诊链错键（运行证实）**：`gy_binglijiaxmsz` id=333 住院链已配置（参数名是 `menZhenZyBz=2` 不是 isLinks；panduansql 按 `hz_huizhendan.bingrenzyid` 判显隐）；id=3333 门诊链 152 未配置。3333 示例 SQL 把 `{JIUZHENID}` 填进 `bingRenZyId`，而会诊页门诊分支读 `query.jiuZhenId` → 列表请求不发生（空列表）；参数名改 `jiuZhenId` 后 `getListByBingRenZyId` 200、6 条会诊全部加载——错配只在参数键名，修复走宁远数据变更单，不改前端。

**落地判据（2026-11-08 交付实现，取代 11-03 的 moni+isLinks 两信号草案）**：`SelectKeshi.validateCurrentKeShi` 对**三信号合取**直接返回——`currentKeShi.positionName==='moni'` **且** `query.isMoNi==='1'` **且** 路由无患者页签 key（无 `mz_/zy_` 前缀，即 `/apps/04/huiZhenGl` 类裸路径只读入口）；纯函数在 `src/utils/moNiReadonlyEntry.js`（`isMoNiReadonlyRoute`/`isMoNiReadonlyEntry`）。合取设计是 fail-closed 关键：moni 位置会被 localStorage 残留污染到正常工作站（仅 moni+无患者key 会误放行残留会话），单靠 moni+isLinks 会在「残留 moni + 正常菜单入口」场景 fail-open，补上 `isMoNi`（只有 OAuth 模拟打开才带）后残留会话仍弹窗。**qiankun 挂载时序坑**：子应用 created 时壳子尚未写入 `$route`/`currentKeShi`（探针实测 initData 时三信号不成立、校验时成立），`initData` 的提前豁免必须读 `window.location`（壳子 URL 同源），否则会多发一次排班请求，152 迷你门户下表现为 `[yuanQuId]不可为空` 噪声。

- **错误做法**：一见病历夹弹窗就整页跳过 SelectKeshi，或仅凭 `isMoNi`/`redirect_uri`/`isLinks` 单标志豁免选科；测试环境复现不了就否定现场缺陷（152 因 yuanQuId 缺参跳过校验）；凭静态配置错配直接改客户 SQL 或在前端抢修错键。
- **正确做法**：按合取判据限定豁免（只对只读展示页生效；申请/编辑入口本就被 isLinks 隐藏，服务端权限不变）；门诊链错键走数据变更单；验收覆盖有/无会诊、正确患者、无提示、无变更能力、正常门诊失效科室仍被拦，测试环境用 yuanQuId 注入 E2E（152 配方已实证，见交付记录）。
- **交付记录（2026-11-08）**：`df-web-menzhenysz` 分支 hotfix-DFHIS-33000 提交 `84279d8d5`（基于 `origin/release_2.15.3_SP20_261013`，已推送，已流转开发测试，评论 24130294）；改动仅前端——`SelectKeshi.vue` 三信号豁免 + 新增 `src/utils/moNiReadonlyEntry.js` + `tests/unit/moNiReadonlyEntry.spec.js`（Jest 10/10），无后端/契约改动，未放宽服务端权限。152 before/after E2E 配方已实证可行：before 对排班接口 route 补 `yuanQuId=1`（迷你门户 activeYuanQu 为空）并从响应 `dtoGyYiShengMzKs` 剔除勾了门诊标志的测试科室，弹「科室【moni】已作废」与现场一致；after 用 `sessionStorage.devDebug='test'` + `df-web-menzhenysz=//localhost:8022/apps/04/` 灰度挂本地 `build --mode test` 产物（静态服务同源反代 /api 到 152），无弹窗、23 条会诊单、排班接口 0 次调用。门诊链错键（`{JIUZHENID}` 写进 `bingRenZyId`）随单交付数据变更 SQL（执行前备份原 URL、按 `bingRenZyId={JIUZHENID}` 精确匹配），未在现网执行。病历夹程序外直开身份问题另见 `dfhis-cdr-external-access-session`。
- **已知限制（二阶段）**：门户 `df-web-main` 的 moni 位置 localStorage 残留治理未改；被残留污染且无 isMoNi 入口信号的会话仍会弹窗（fail-closed，属预期）。

## 会诊单打印链路与自动保存（DFHIS-32939，病区医生站）

- 共享组件 `hui-zhen-sq`（df-web-bui）的 `print()` 只做打印预览、无任何保存调用；会诊意见历史上仅在接受/接受并完成动作时落库。“点打印要自动保存”类需求 = 打印预览前静默保存整单，保存失败提示并中止本次打印，不能只改打印按钮事件。
- 后端复用 `saveHuiZhenDan`（`lc-shenqingdanzx/huiZhenDan/saveHuiZhenDan`）传 `dtoState=1`：只更新单据内容、申请单状态保持原值、记编辑日志——任何“改内容不动状态”的会诊单更新都可复用它，无需新增后端接口。
- 自动保存触发边界必须显式排除，否则误伤其他入口：纯打印模式、新建草稿（未落库单据走既有保存链）、会诊意见只读态、MDT 分科室编辑器、门诊 `pringFn` 外部传入打印——门诊入口行为必须零变化。
- 实施模式：保存判定抽成纯函数（仿仓库既有 `huiZhenDaoDaSj` 纯函数测试先例，如 `huiZhenPrintAutoSave.js`），边界矩阵逐条单测。
- 已知存量测试失败（勿误判回归，计数随基线漂移）：2026-10-29 干净基线 `a3003f1`（`RC_2.16.1_250514`）上 `hui-zhen-yj-import-btns-overlay` 2 例 SCSS 断言即失败；2026-11-01 `feature-DFHIS-32962`（同 RC 线）全量漂移为 397 用例 4 failed/393 passed、3 个失败套件（含 `permit-button-auto-register`、`dxTableBaoBiao`，均非 huiZhen 套件）。判据：huiZhen 定向 3 套件 25 用例全绿 + 全量失败数与工单基线一致即非回归。

## 暂存按钮显隐与会诊书写模式（DFHIS-32962）

- 参数【会诊_多学科会诊模式】是复合串"会诊模式|书写模式"（如 `1|1`、`2|1`、`1|4`）；`hui-zhen-sq` 的 index.vue 拆分：`keShiMs=split('|')[0]`（1:全院科室已由一人填写；2:指定 MDT 科室及医生；3:指定 MDT 科室、医生可空，2026-11-05 152 真实页面已验收）、`shuXieMs=split('|')[1]`，空值均回落 `'1'`。书写模式语义：`1` 一人书写（最初模式）、`2` 一人书写但记录所有邀请医生、`3` 各医生分别书写+一人汇总、`4` 不适用病历模版、会诊中多格式分别书写——`4` 只在参数描述出现，组件注释未列，查枚举语义不能只看代码注释。本地预发库现值 `1|4`。
- 暂存显隐口径：MDT(huiZhenLx=3)/院内大会诊(6) 仅在 `shuXieMs==='1'`（统一书写，如 1|1、2|1；新增首位 3 时 3|1 亦属同一条件）时与完成按钮同显暂存；`2/3/4` 均为分别书写不显示；普通(1)/急诊(2)/外院(4) 无论书写模式一律显示。判定在纯函数 `hui-zhen-sq/src/zanCunVisible.js` 的 `isZanCunVisible(huiZhenLx, shuXieMs)`，组件已把 `x|y` 拆分后才调用，纯函数只收拆分后的书写模式（`'2|1'` 整串不会传入）。
- 返工教训（黑名单→白名单，2026-11-01 修正 commit 2a1c92e）：首轮实现（ee1f105）把规则写成"排除已知不显示值 {2,3}"的黑名单，而需求原文是"参数=1|1 或 2|1 时才显示"的白名单；参数描述补充枚举 `4` 后黑名单漏网，MDT 1|4 下暂存误显示。枚举驱动的显隐门控必须按需求原文白名单化（写明哪些值显示），参数枚举会扩展且不通知前端。
- 暂存「会诊时间」未入库返工（2026-11-08 测试重打开，同一需求二轮返工）：弹窗"会诊时间"输入框 v-model 绑的是 `huiZhenForm.huiZhenJsSj`（落 `hz_huizhendan.huizhenjssj`，列语义是会诊结束时间），而申请单业务口径的"会诊时间"是明细字段 `huiZhenSj`（`huizhensj`）。暂存只回传前者时请求 200、表单回显正常，但 DB `huizhensj` 仍为 NULL，测试按 `huizhensj` 列写 SQL 验收直接打回（普通/急诊 1|1 与院内大会诊 2|1 均复现）。**错误做法**：只断言请求 payload 里时间字段有值、或弹窗回显正常就判通过；或先按"后端没保存"排查后端（后端忠实落库了它收到的字段，缺陷在前端少传一个键）。**正确做法**：暂存提交前用纯函数 `buildZanCunTimePatch(huiZhenJsSj, formatTime)`（`hui-zhen-sq/src/zanCunPayload.js`，空值返回 `{}` 不加键）同时产出 `huiZhenJsSj`+`huiZhenSj` 双键 patch 合入表单再 `saveHuiZhenDan`；完成链路保持历史行为不改。验收必须只读 SQL 查 `hz_huizhendan` 的 `huizhenjssj` 与 `huizhensj` 两列同值（E2E 配方：151 真实壳 + 本地 dist 路由拦截，保存后直接查库比对前后差分），不能只看请求体。

## 指定 MDT 科室但可不指定医生（2026-11-05 152 真实页面已验收）

**场景与证据等级**：【会诊_多学科会诊模式】首位 `3` 适用于 MDT（会诊类型 3）与院内大会诊（类型 6）。2026-11-03 隔离仓已用生产组件方法、去重规则、住院医嘱费用生成函数验证（定向 Jest BUI 20/20、住院 8/8、两仓构建通过）；2026-11-05 在 152 用参数 `3|4` + 合成患者补齐真实页面全链：病区医生站→医嘱开立→F8 会诊仅显示 MDT 科室，仅选“综合内一病区”、邀请医生留空可保存（状态 1、类型 3、`yaoqingksid=43`、`yaoqingysid` 空、MDT 医嘱已生成）；被邀科室医生在会诊查询“接收”列表命中，右键“详情”→接受（状态 2，会诊医生自动回填为接诊医生）→填写本科室意见→完成会诊（状态 3，意见/医生/时间落库）。验收后参数恢复 `1|4` 并刷新缓存，测试数据按精确 ID 清理。**错误做法**：把构建资源加载当作模式 `3` 的业务页面验收；或验收后不恢复参数、不清理测试单据。**正确做法**：模式 `3` 的验收必须走有科室上下文的真实入口并回读 `hz_huizhendan.shenqingdanzt` 1→2→3；构建资源加载只算前置证据。类型 6 与类型 3 共用同一共享组件，本次未单独造页面单据，仍由同一组件逻辑+单测覆盖。

- **错误做法**：仅放开邀请医生必填，就认为模式 3 已完整；或只核批量选人、不核单选；或将原始诉求里遗漏第二位 `4` 的新参数说明直接覆盖存量说明。旧 RC 共享组件首位 `2` 同时控制 MDT 科室筛选与医生必填，批选覆盖类型 3/6，单选漏掉类型 6；住院会诊查询入口未传实际模式。
- **正确做法**：首位 `3` 继承首位 `2` 的 MDT 科室范围、具名医生资质规则，仅取消医生必填；单选和批选统一覆盖类型 3/6，并修正首位 `2` 的类型 6 单选漏筛。类型 3 保留同科室多医生、空医生与具名医生并存，去掉同科室重复空行及完全相同行；类型 6 继续按科室去重。住院查询入口传实际模式，核对住院 MDT 医嘱命名是否覆盖首位 `3`。参数 SQL 只补应用 00/租户 0 的说明，不改参数值、保留第二位 `4`。空医生邀请、被邀科室查询及实际受理已于 2026-11-05 在 152 安全测试患者与部署包上验证（见本节首段）；客户现场部署包仍建议复验一次。
- **重复邀请提示（测试先红后绿）**：模式 `3` 的类型 3 同科室可有不同具名医生，也可有一条空医生科室邀请；若空医生科室行重复，生产去重函数原本返回“已邀请该医生”，把科室级邀请说成具名医生邀请。**错误做法**：只测试是否拦截、不核提示对象，或为改文案放宽去重条件。**正确做法**：去重结果携带“科室级/医生级”类别；重复空医生行及类型 6 科室重复提示“科室已经存在”，重复具名医生才提示“已邀请该医生”，保留原去重边界。红例 13/14、修复后定向通过。
- **按科室收费的空医生项目（测试先红后绿）**：模式 `3` 的类型 3/6 批量回填原先沿用旧模式把空医生行的会诊医嘱项目 ID 写成单个空格；非空校验被绕过，后续费用查询拿不到有效项目。**错误做法**：以医生可空或项目字段非空为提交成功依据。**正确做法**：仅模式 `3` 科室级邀请用参数配置的有效默认医嘱项目；无可用项目时阻止提交，旧模式空医生回填保持原行为。用真实批量回填→提交数据→住院医嘱生成函数，断言费用查询收到有效项目 ID 和科室费用明细；红例 14/16（期望 `order-1`、实际空格），修复后定向通过。

## MDT 分科室完成自动落状态 3 被 dtoState 覆盖（DFHIS-33012，2026-11-05 152 实证）

- **症状**：书写模式 `4`（如 `3|4`）下，被邀科室最后一个完成“完成会诊”时，页面提示“所有科室已完成会诊，会诊流程自动完成”，但 `hz_huizhendan.shenqingdanzt` 停在 2（已接收），刷新后仍是已接收。
- **根因**：`hui-zhen-sq/src/components/mdt-opinion-editor.vue` 的 `handleCompleteDeptOpinion` 先调 `handleSaveDeptOpinion`；后者保存后执行 `refreshData()`，用服务端数据 `Object.assign` 覆盖 `huiZhenForm`，把会诊单及明细的 `dtoState` 重置为 `UnChange`。随后自动完成分支只改 `shenQingDanZt=3` 就调用 `saveHuiZhenDan`，后端按 `UnChange` 忽略整单更新，状态不落库。
- **错误做法**：只在自动完成分支设置 `shenQingDanZt=3` 就提交；或按“后端没收到请求/权限不足”排查（实际保存请求已发出、HTTP 200，只是被 `dtoState` 语义忽略）。
- **正确做法**：任何在 `refreshData()` 之后对会诊单做内存修改再保存的逻辑，保存前必须把会诊单及 `huiZhenDanMxList` 明细重新置 `dtoState=1`；本例在自动完成前 `this.huiZhenForm.dtoState = 1` 并遍历明细置 1，修复后实测状态 2→3。注意与打印自动保存节不矛盾：`saveHuiZhenDan` 的 `dtoState=1` 会提交当前 `shenQingDanZt`，打印链路不修改状态字段所以状态不变，自动完成链路设置了 `shenQingDanZt=3` 所以能落 3。这不是会诊独有：共享组件里凡“保存→refreshData→再改→再保存”的链路都要防同类覆盖。
- **回归载体**：`df-web-bui/tests/unit/hui-zhen-invitation-mode.spec.js` 模拟 `handleSaveDeptOpinion` 将 `dtoState` 置 `UnChange`，断言自动完成提交前会诊单与全部明细 `dtoState===1`；修复提交 `3e6ac28`（hotfix 线），定向 Jest 21/21。

## 病区会诊单 kezhixbz 被页面旧值覆盖致会诊列表丢病人（2026-11-16 宁远县人民医院，df-mic-shengqingdan + df-bff-lingchuangzy）

- **字段语义**：`hz_huizhendan.kezhixbz`（Java `KeZhiXBz`）是可执行标志。新建单为 `0`；会诊医嘱展开后由 `updateKeZhiXBzByYiZhuId`（`HuiZhenDanController` -> `HuiZhenDanDslRepositoryImpl`）置 `1`；会诊查询/列表用 `ne(kezhixbz, 0)` 过滤，`0`/`null` 的病人在会诊列表不可见；`HuiZhenWeiWanChengJy` 出院校验也读该字段，误置 `0` 会同时漏掉出院未完成会诊拦截。
- **缺陷链（日志 + 库值实证）**：医生打开会诊单时页面持有 `dtoState=Update` 的旧值 `0`；同一次 `/bingRenYz/saveBingRenYzXx` 中，BFF `HuiZhenYiZhuStrategy.process` 先调 `/huiZhenDan/saveHuiZhenDan` 保存会诊单，再 `postProcess` 保存医嘱；医嘱命中 `BingRenYzServiceImpl` 的 `医嘱[%s(%s)]状态已变更暂时无法修改...`（库中已停止）抛异常，Seata `@GlobalTransactional` 标记回滚。`HuiZhenService` 是 `@LocalTCC`，`rollbackHuiZhenDan` 只删除 `businessId=xid` 的**本次新增**会诊单，对已有会诊单的 update 没有补偿，`saveAll` 已把 `kezhixbz` 从 `1` 覆盖成 `0` 的编辑残留。
- **错误做法**：把“莫名其妙变 0”当归档/脏数据直接改库；以为 Seata 全局回滚会撤销本事务内所有写（TCC 只补偿本服务声明的新增行）；只靠调整保存顺序、加 TCC 快照补偿或前端兜底解决这类字段覆盖——顺序调整会改变失败时的单据落库语义，TCC 补偿改动面大。
- **正确做法（两处最小改动）**：
  1. `HuiZhenServiceImpl.saveHuiZhenDan`：`checkHuiZhenDanNotZuoFei` 已返回库中会诊单行（原先只用它做校验、返回值被丢弃）。更新时先按 `huiZhenDanId` 收集库值 `kezhixbz`，在 `ConverterUtil.listConverter` 之后、`saveAll` 之前回填 `model.setKeZhiXBz(dbValue)`（含 `null`），新建（`New`）仍按请求值。这样页面旧值永远不能覆盖医嘱展开写入的标志。
  2. `df-bff-lingchuangzy` 的 `HuiZhenYiZhuStrategy.process`：在 `huiZhenDanApi.saveHuiZhenDan(...)` 之前调用 `assertUpdateYiZhuZtUnchanged(huiZhenDanYiZhuList)`（辅助方法放 `AbstractYiZhuStrategy`），用 `AbstractYiZhuStrategy` 已注入的住院医嘱 API 调 `getByIdList(ids)` 批量取库值，校验 `DTOState.Update` 医嘱存在且 `yiZhuZt` 未变化；文案与 `BingRenYzServiceImpl` 一致（`医嘱[%s(%s)]不存在...` / `状态已变更暂时无法修改(当前状态为'%s')...`）。下游状态冲突在写上游单据前就失败，不再产生残留。
- **前端零改动依据**：会诊查询页的保存处理器会显式写 `kezhixbz = 1`；本次缺陷链路的保存来自医嘱开立侧会诊编辑（BFF 保存住院医嘱请求里带会诊单列表），页面持有的是打开时的旧值 0。列表只展示 `kezhixbz != 0` 的单，可编辑单在库中必为 1；服务端更新保留库值后两条链路都保持 1，`New` 仍按请求值。不要因为“页面传了 0”去改前端。
- **验证与边界**：两仓定向单测（`HuiZhenServiceImplKeZhiXBzTest` 5/0/0 + 既有 `HuiZhenServiceImplZuoFeiTest` 21/0/0；`HuiZhenYiZhuStrategyTest` 5/0/0）+ 两仓 `assemble`/bootJar 成功（JDK8 + Gradle 6.8.3，worktree 加 `-x generateGitProperties`）。环境主路径未执行（152/199 覆盖式发布需单独授权），交付时明确写 `runtime_ui: not_verified` 并由开发测试复测。提交 shengqingdan `002371a5`、BFF `5f00d90b`，分支基线 `origin/RC_2.16.1_250514`。
- **复测配方**：造一张会诊医嘱已展开、库中 `kezhixbz = 1` 的会诊单 -> 打开编辑页后把该会诊医嘱停止 -> 在编辑页保存 -> 期望提示“状态已变更暂时无法修改”，且 `select kezhixbz from hz_huizhendan where ...` 仍为 `1`、会诊查询仍能看到该病人。只验接口 200 或页面回显不算通过。
- **通用规律**：`@GlobalTransactional` + TCC 场景里“先写上游申请单、后写下游医嘱/流水”时，凡依赖下游写成功才能确定的字段（标志位、状态、金额）都不能信任页面回传；服务端更新应以库值为准，或在写上游前先校验下游。凡“本事务内 update 已有行”，都要单独评估失败后的残留（TCC 默认只补偿新增）。

## 科室级普通/急诊会诊医嘱（DFHIS-33292，2026-11-23 已交付）

- **权威 ID 与数据源**：组织扩展属性类别 `daimalb=10177` 下，`1017748=普通会诊`、`1017749=急诊会诊`，读取 `gy_zuzhidy_plus.plusValue` 中以 `|` 分隔的医嘱项目 ID。主单正文与截图冲突时，以目标环境字典和原始截图交叉核验，不能猜。DFHIS-33292 正文两处 ID 写反，附件与 152 实库一致证明上述映射。
- **来源与回退**：普通/急诊均先取当前首个邀请科室的属性；未维护、空串或仅分隔符时，回退原【会诊医嘱_急诊会诊医嘱对应医嘱项目】【会诊医嘱_会诊医嘱对应医嘱项目】。门诊生成时机=1 的接受链路复用同一来源，其他类型、参数=0 和既有 `yizhuid` 防重逻辑不变。目标“住院诊查费（临床药学）”应由科室配置提供，不写死项目名称或药学部名称/ID。
- **锁定口径（用户明确裁决）**：命中有效科室配置后，系统仍按既有医生职称匹配或首项自动选中，但下拉禁止手改；空配置回退全局参数时保持原可编辑行为。该规则适用于所有科室，不能只给药学部硬编码一条分支。
- **最小实现位置**：SP20 `df-web-bui` 的 `hui-zhen-sq/src/index.vue#setyiZhuXmSelect` 统一负责住院申请与门诊接受。复用现有 `getZuZhiPlusByConditions`，无需后端或共享契约。普通/急诊 `handleKsSelect` 后必须刷新；请求需防旧响应覆盖新科室/类型。普通/急诊切换会按既有行为清空邀请科室，E2E 必须重选，不能误判为来源失效。
- **验证**：`tests/unit/hui-zhen-dept-yi-zhu.spec.js` 直接执行生产 SFC 方法，覆盖普通/急诊、空值回退、职称默认、门诊接受、锁定、MDT 不变和 stale response；基线 5/9 红，最终与既有选择规则共 26/26 绿。151 真壳 + 最终 dist 的远端 Docker Chromium 7/7 实证属性 API、项目顺序、默认首项和锁定。临时 PostgreSQL 16 两遍执行字典 SQL，首轮插入 2 行、第二轮 0 行、最终 2 行。交付提交 `c8c63cc`，基线 `release_2.15.3_SP20_261013`，E2E 配方另见 `dfhis-e2e-reuse/scripts/DFHIS-33292`。

## 指定医生会诊的科室可见与接受权限（DFHIS-33614，2026-12-16）

**场景**：指定邀请医生后，同邀请科室其他医生在「会诊查询-接收」和「病人列表-会诊」完全看不到该单。医院要的是“科室全员可查看台账，但只有合规医生可接受”，不是把查看权与接受权一起放开。

### 参数与业务口径

- 参数名严格按需求正文三处一致的【会诊管理_邀请科室查询操作控制默认】落地；末字虽疑为“模式”的笔误，不得自行改成另一个 `canshuid`。应用 `00`、默认 `1`。
- 参数 `1` 或缺省：查询、按钮和接受行为全部保持原样，且不应新增权限 RPC/HTTP。
- 参数 `2`：接收查询条件由“同邀请科室且未指定医生，或指定当前医生”改为“同邀请科室，或指定当前医生”，因此同科室可查到指定给他人的单。
- 接受控制只新增于普通 `1`、急诊 `2`：指定医生时仅本人可接受；未指定医生时，当前医生必须具有邀请科室权限。MDT `3`、院内大会诊 `6`、院外 `4` 不套用本次新限制，抗菌药物审批链也不扩大处理。

### 错误做法与正确做法

| 错误做法 | 正确做法 |
| --- | --- |
| 只放宽后端查询，认为需求已完成 | 共享弹窗必须增加“被邀可操作 / 发起方 / 只读查看者”三态。旧 `initButtons()` 是二态，查询放开后会把同科室非指定医生误判为发起方，误显提交、关闭会诊等按钮 |
| 只在前端隐藏接受按钮 | `df-mic-shengqingdan` 对所有申请中到已接收/已完成的写入口统一做服务端硬校验；权限上下文或权限接口异常时 fail-closed |
| 用顶部当前登录科室等同于医生拥有邀请科室权限 | 以 `gy_zhigongks` 的职工科室权限为准，复用 `ZhiGongGlApi.getZhiGongKsByZhiGongId`；覆盖“顶部登录他科、在会诊查询切换到有权限科室”的样例 |
| 把普通/急诊的新接受限制套到所有会诊类型 | MDT、院内大会诊、院外保持原逻辑；发起方在发起列表的提交、关闭权限也保持不变 |

### 入口与改动归属

- 列表权威过滤在 `df-mic-shengqingdan`：`HuiZhenDanDslRepositoryImpl` 的 `getListHuiZhenLieBiaoByConditions` 与 `getListHuiZhenLieBiao` 都要切换，前者覆盖公共会诊查询及 BUI `zhu-yuan-bing-ren-list`，后者覆盖旧医生站列表/消息入口。
- 接受硬校验在 `HuiZhenServiceImpl`；前端三态和点击二次拦截在 `df-web-bui` 的 `hui-zhen-sq`。`df-web-zhuyuanhsz` 的公共会诊查询页与 `df-bff-lingchuangzy` 透传层无需为这次规则另改。
- 参数值变更后，验收前同时清 `GONGYONG:CANSHUXX` 对应 Redis 键与前端参数缓存；只改库或只刷新页面会把旧模式误判为修复未生效。缓存细节联动 `dfhis-canshu-getlist-cache`、`dfhis-company-environment`。

### 已验证与待复验

- 已推 `feature-DFHIS-33614`：后端 `cd6b3a8662`、前端 `1bc2f73558`，基线均为 `RC_2.16.1_250514`。
- 工单记录：后端先红后绿，四个会诊套件 26/26、后端 assemble 通过；前端先红后绿，六个会诊套件 71/71、生产构建通过；SQL 文件与云效字段双门禁通过。
- 证据边界：以上是本地单测/构建和只读回读，`runtime_ui: not_verified`。部署并执行参数 SQL 后，仍须用真实页面复验默认 `1` 零变化、指定医生本人/他人、空医生有/无科室权限、发起方及 MDT 豁免。

## 契约与事务边界

- 门诊入口提供患者上下文，BUI 负责交互编排，门诊 BFF/mic 负责医嘱与费用，申请单服务负责会诊单。跨服务调用不能被单个本地事务伪装成原子操作；失败补偿、重试与 `yizhuid` 幂等必须在合同中说明。
- 新增共享 DTO/Feign 契约只改权威 `df-his-api`，先发布契约制品再编译调用方。业务仓的同名本地 API 副本不是权威来源。
- 业务仓 feature 分支必须从需求指定的 `RC_2.16.1_250514` 建立并验证祖先关系；共享 API 若有不同基线，逐仓记录。通用基线规则见 `dfhis-reopen-lessons`。

## 最低验证矩阵

至少交叉覆盖以下维度，并验证 UI、参数查询、接口调用和数据库结果一致：

- 参数：`0` / `1`。
- 患者：门诊 / 住院。
- 操作入口：门诊医生站 / 住院医生站接受门诊会诊。
- 会诊类型：普通、急诊、外院 / MDT、院内大会诊。
- 状态与幂等：申请中且无 `yizhuid` / 已有 `yizhuid` / 非接受状态。
- 动作：接受 / 接受并完成 / 仅查看。

参数 `0` 的成功证据必须同时证明“不显示、不校验、不调用、不报错”；参数 `1` 的成功证据必须证明真实入口传入门诊动作、生成医嘱和费用并回写 `yizhuid`。共享组件单测、门诊与住院入口集成测试、接受/完成后端测试和部署后的真实入口 E2E 叠加适用。
