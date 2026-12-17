---
name: dfhis-frontend-async-loading
description: 诊断、修改或评审 DFHIS/HIS Vue 页面中全屏 loading、保存中遮罩与异步交互弹窗（open/confirm/cancel Promise）互相覆盖、页面一直转圈、弹窗不可操作、取消后不收敛或重复提交时使用；也用于列表-明细联动、连续点击/快速切换时旧响应覆盖新选中项、loading 不复位导致页面卡死（如病区医生站医嘱套餐/组套左侧切换右侧明细不刷新、门诊病历查询连续点击卡死）、df-page-dynamic 网格搜索列选中药品后回车偶发误报「医嘱名称不能为空」的校验竞态（DFHIS-33062，回车校验让位给异步回填）的异步回填竞态排查；也用于病区护士站药品请领/待复核列表同一查询被 created 与病区/病人 watcher 重复并发发起、把后端慢查询顶满前端 30s 超时（DFHIS-33087，df-web-zhuyuanhsz `src/utils/requestCoordinator.js` 在途合并 + `isLatest` 丢旧响应）；也用于门诊病历完成/保存卡在「病历组装中」、病历内核 exportToBase64 插件回调不结算、超时降级后迟到回调把旧 RTF 写回共享病历实体、异步 Promise executor 内 return false 永不结算（DFHIS-33283：df-web-menzhenysz `src/utils/richEditExport.js` 统一收口 + assembleBlSnapshot 深拷贝快照/一次性 Object.assign 回写）；也用于 VTE 评估工作台自动 SQL 提取建议跨量表/跨草稿晚回串写答案、或建议结果整包覆盖已确认答案与年龄自动勾选（df-web-vte `cab15c9`：按量表双层代际 epoch+seqByScale、回调快照守卫、仅 RULE_HIT 确定命中逐项增量合并）、配置保存发布的版本冲突（CONFIG_STALE_REVISION）、重复智能评估误标未保存、已发布配置保存后停在草稿态（保存即发布，saveAndPublish）、HIS 病历模板下拉只显示模板码不显示名称、补查失败连带丢名称、下拉混入无关模板或迟到结果写错表单（b344e7f；ensureSelectedHisTemplates）；也用于外层步骤超时守卫（如 withApplyStepTimeout）内嵌「先发请求、后可能弹人工交互框」或插件默认超时大于外层步骤超时、超时包装未接 thunk 漏捕获同步抛错的场景（DFHIS-33347）。
---

# DFHIS 前端异步 loading 边界

这类缺陷通常不是接口“慢”，而是自动处理阶段与人工交互阶段共用了同一个阻塞遮罩。先确认 loading 的创建者、交互弹窗的 Promise 契约和保存防重状态，再改最小责任边界。

## 核心口径

- 全屏 loading 可以覆盖自动校验和无需人工参与的网络阶段。
- 调用需要用户填写、确认或取消的交互弹窗前，必须先关闭调用方持有的全屏阻塞 loading；弹窗内部自行管理按钮 loading。
- 若弹窗确认后还有网络保存，可重新创建阶段性 loading，但每个实例都要有明确的成功、失败、取消和异常收敛点。
- 不要用固定超时替代生命周期修复。人工填写时间不可预测，超时会制造新的误失败。
- loading 关闭不等于允许重复提交。继续保留页面既有的 `saveEnd`、disabled、请求锁或幂等条件。

## 定位与修改

1. 从截图文字（如“保存中...”）反查 `$loading` 创建点，确认遮罩属于页面、弹窗还是请求封装。
2. 沿保存入口定位到 `await dialog.open(...)`、`confirm()` 或等价 Promise；检查 open 是否要等待人工操作，以及 confirm/cancel/close 是否都结算 Promise。
3. 在同文件或同业务域检索相同弹窗调用，优先复用已经验证的 loading 边界，不改共享弹窗契约扩大影响。
4. 在进入人工交互前关闭父级 loading；保留既有 catch、失败处理和防重复提交状态。
5. 如果 Promise 存在真正不结算的路径，修复其 confirm/cancel/close 契约；不要仅在调用方叠加遮罩或轮询。

## 验证门禁

- 聚焦回归至少证明：父级 `loading.close()` 发生在交互弹窗 open 之前；取消/reject 后仍进入失败收敛；防重复提交状态仍生效。
- UI 验证同时观察弹窗可交互和父级全屏遮罩消失，不能只断言弹窗 DOM 已出现。
- 涉及真实保存、医保登记、收费等写操作时，遵循 `dfhis-ui-test-delivery` 的具名测试对象与清理门禁；缺少条件就记录阻断，不用生产数据凑验证。
- 构建通过不能替代上述顺序和取消路径回归。

## 事故证据

DFHIS-32369（2026-09-08）护士站查询时序补充：在途查询合并和跨病区隔离时，要区分“结果仍属于当前上下文”和“仍是最新请求代次”。结果回写须两者同时成立；finally 释放本页等待只需仍是最新代次且组件存活。否则用户改了筛选但未再查询时，旧结果正确失效，loading 却可能永不关闭；反过来无条件 finally 又会让 A 关闭 B 的遮罩。测试同时覆盖 A→B/A 晚回、筛选改变但未重新查询、接口 reject 与失活，不用固定延时关闭等待。本项使用真实组件方法及合成 API 替身验证，不代表生产性能实测。

DFHIS-32168（2026-08-25）：入院准备中心预入院保存先创建父级“保存中...”全屏遮罩，随后在 `bingAnZyXxSave` 中直接等待医保信息弹窗 `yiBaoBa.open()`。弹窗虽然打开，但父遮罩仍覆盖页面，表现为一直转圈。错误做法是怀疑共享医保弹窗或给人工交互增加固定超时；正确做法是在 open 前关闭调用方 loading，并保留既有失败处理与 `saveEnd` 防重逻辑。聚焦回归、生产构建和隔离容器空患者路由挂载通过；真实医保写链路因无授权测试患者而留给发布验证。

DFHIS-32310（2026-09-06）：住院医生站草药医嘱右键另存为组套"正在保存套餐···"永久转圈。根因是 setLoading 之后构建/保存链路（输入码、序列、保存接口）无 try/catch/finally，任一 reject 使 clearLoading 永不执行；此前 DFHIS-31328 只修了"明细为空 return undefined"路径。正确做法见 `dfhis-yizhu-kaili` 草药明细链路铁律三（整段 try/catch/finally 收口 + 用户可见错误提示）。

DFHIS-32671（2026-09-30，佳音医院）检查检验开单弹「确认」按钮永久禁用（需关闭开单弹窗重开）两条挂起链：① 规则引擎校验弹窗 `DfGuiZeYq`（运行时组件在 `base/df-web-bui/src/packages/components/gui-ze-yq`，经 qiankun `window.DFBuiUtils.install()` 全局注册；`base/df-bui` 是 npm 库源码副本，改它不发版无运行时效果）的 `getTableData` 里 `yiZhuRules/easyRulesCommon().then()` 无 `.catch`，CDSS 接口业务失败被 df-utils 请求拦截器弹红错并 reject 后 Promise 永不落定，上游 `submitYiZhuList`（submitting/submitLoading 卡 true）的 finally 永不执行。修复按「放弃使用」同构落定 `{type:3, data:[]}`——形状是硬约束：门诊/住院所有消费方都是 `hasNoPass?.constructor === Object ? .type : hasNoPass` + `hasNoPass.data?.reduce`，落定裸数字 3 会让 `.data` 为 undefined、后续 `.forEach` 在 async executor 里抛 TypeError 造成新挂起。② `df-web-menzhenysz` `pages/jianYanJianCha/components/jianChaJianYanYz.vue` `validateBeforeSave` 的「必填未填」「数量为0」分支只弹消息不 resolve（住院仓同函数已正确 resolve(false)，双仓同名函数曾修一头），提示后同样卡死按钮。三入口汇聚一处：门诊病历 cmpJianChaCz、住院医生站 bingRenTabs/yiZhuKaiLi、入院证（预约住院）`yuYueZhuYuan/components/jianChaCz.vue`（`:is-zhu-yuan-dan="true"`）都打开同一个 `pages/jianYanJianCha/index.vue`。测试口径：从 .vue 源码提取方法体 + new Function 注入假 this/假 API，用 Promise.race 断言「300ms 未落定即挂起」，并做修复前 stash 负向验证。现场再现同类「确定」按钮永久禁用时，先按本单已知修复核对客户发布线：`git merge-base --is-ancestor 0ba67ffde origin/<发布线>`，并回读目标树 `jianChaJianYanYz.vue` 的 `validateBeforeSave` 两处 `resolve(false)`；未包含则按 `his-release-merge` 正向合入该线，不要从头重查（2026-11-05 用户直接指到本单并要求合 SP19）。

DFHIS-32719/32743（2026-10-13/15，巩留人民，同根因双单）：费用录入录入医保未对照项目，弹「费用控制错误信息」（未对照,请确认）后「正在查询费用信息，请等待...」永久转圈。根因：df-web-bui `packages/utils/feiYongKz/compoments/WGYFeiYongKzErrorList.vue` 把 df-dialog 的 `beforeClose`（prop，@df_scope/df-ui dialog 从不 emit before-close 事件）误写成 `@before-close="handleClose"`，点右上角 X/ESC/遮罩关闭时 `config.resolve` 永不调用，`showWGYFeiYongKzErrorList` 的 Promise 永不落定，调用方 `getFeiYongKz` 的 await 挂起、luRuLoading 永不关闭；仅底部「关闭」按钮路径正常。修复（32719 commit 00198cd，32743 cherry-pick 为 e2ad49b 到 RC_2.16.1_250514）：改 `:before-close` prop 绑定 + 弹窗实例挂 document.body（防全屏录入遮罩压层级）+ 3 个 jest 用例。入口判定口径：费用录入页面多副本（df-web-zhuyuansf pages/feiYongCl/feiYongLr=病区护士站、df-web-shoumagl/df-web-yijigl zhuYuanFeiYongLr）都经 `window.DFBuiUtils.feiYongKz` 代理到 df-web-bui 同一弹窗，改 df-web-bui 一处覆盖全部入口；同客户同症状不同入口复报时先查是否修复未合入目标 RC 线，cherry-pick 即可，勿重复造实现。

DFHIS-32907（2026-10-27，商丘市立医院）病区医生站「医嘱套餐」左侧切换组套右侧明细不刷新：`df-web-zhuyuanysz` `pages/zyYiZhuTaoCan/components/yiZhuTaoCanMain.vue` 的 `handleTaoCanShowDetail` 每次点击都 `await getListEjkKsDz()` 后取明细，再调子组件 `bindYiZhuTcMxData`（未 await）。子组件 `bindYiZhuTcMxData` 是「先 resetPageData、再串行 await 多个接口、最后一次性写 tableData」，两条并发链互相覆盖，先点击组套的慢响应晚到即覆盖新选中组套；辅助接口异常被 `catch` 静默吞掉，右侧保留旧内容。判据：网络面板同一明细接口以多个 zuTaoId 反复 200，说明请求没问题、坏在回填。修法：主组件 `_seq` 序号（每个 await 后校验、过期 return）+ `_bindChain` promise 链串行 bind 且 await + 辅助接口 try/catch 降级为按原始明细回填。测试从 .vue 抽取方法体 + new Function 注入假 this，用固定基线提交（不是 HEAD）做修复前负向对照。分组标题行点击不 emit 属产品交互口径，别顺手改。

DFHIS-33062（2026-11-05）同组件族姊妹竞态：`pages/zyYiZhuTaoCan/components/yiZhuTaoCanMxPuTong.vue`（医嘱套餐明细网格）搜索列选中药品后回车偶发误报「医嘱名称不能为空！」。两条链对同一行并发：回车链 `@enterKeyDown` → `handleEnterKeyDown`（setTimeout 100ms）→ `checkCellData`；选中链 `@change` → `handleYiZhuMcChange`（置 `yiZhuMcLoading=true`）→ `setRowData4YaoPin` 内 `await checkYaoPinSxxx(...)` 之后才写 yiZhuXmMc → 完成后再自行 `handleEnterKeyDown` 推进。接口 >100ms 时校验先到，看到空名称即误报。错误做法：加长 setTimeout（只是放大窗口且重放不确定）、去掉/放宽空名称校验、改 df-page-dynamic 共享组件。正确做法：`checkCellData` 空名称分支加**校验让位守卫**——`this.yiZhuMcLoading` 为 true 时静默 `return false`（不弹警告、阻断本次回车导航），名称异步回填完成后由选中链统一 `handleEnterKeyDown` 推进，导航不丢失；无 loading 的真空行仍弹警告。定式是「让位 + 完成方推进」，与 32907 的「请求代次 + 链串行」侧重不同：单链竞态（校验 vs 事后回填）用让位，多链互覆盖才要代次。回归 `tests/zyYiZhuTaoCan/yiZhuXmMcEnterRace.test.js`（真实 SFC 抽 `checkCellData`/`handleEnterKeyDown` 方法体 + setTimeout 竞态窗口 harness，含修复前基线误报复现 2 条负向对照，7 passed）。该文件 lint 属基线债务：验收时对父提交同文件副本跑 lint 差分（条数全同即 0 新增）+ 只看改动行区间 findings，不要以全仓退出码 0 为标准。

关联技能：真实浏览器验证使用 `dfhis-ui-test-delivery`；一般 HIS 前端构建与工具链证据使用 `his-workflow-harness`；医嘱开立草药链路口径见 `dfhis-yizhu-kaili`；门诊医生站组件地图（cmpJianChaCz/jianYanJianCha 三入口）见 `dfhis-menzhenysz-frontend-map`；住院药品请领弹窗的截止时间初始化、重复查询和旧响应竞态见 `dfhis-tuiyao-qingling-chain`。

### 草药复制被拦后的灰色模态层（DFHIS-32927，2026-11-02）

不能把“inLoading=false”当作“遮罩已清”。草药复制先以 visible=true/show=false 挂载隐藏 df-dialog；插件拒绝返回空数组，经 submitCaoYaoCopy 直接 await 父页 handleCaoYaoSubmit。当【中药饮片单方是否强制控制自费】=1，空列表 every=true，后续访问 caoYaoYiZhus[0].dtoState 抛错，复制链跳过 afterCopy，留下灰色模态层。199测试环境真实组件条件回放证实：inLoading=false 而 visible=true，与用户截图形态一致。

修法：无新增/删除的空结果只清理等待、不执行业务回填；当前/历史医嘱复制都用 finally 执行关闭，afterCopy 同时清等待。回归要覆盖参数=1、空结果、异常、成功，并分别断言 loading 与弹窗 visible；不能只在子组件正则断言返回空对象。该轮源码/组件回放通过，发布后正常按钮全链路验收仍独立。

### 门诊病历查询连续点击卡死：默认行定时器 + 详情绑定竞态（DFHIS-DFHIS-33048，2026-11-05）

`df-web-menzhenysz` `pages/bingLiChaXun/index.vue` 的行点击 `handleCurrentChange` 与默认行加载 `handleCurrentChangeMoRen` 都拉就诊详情，再串行绑定病历、体征、诊断、检查治疗（await 后还会 `selectAll`）和处方。连续点击卡死有三个叠加根因，缺一不可：

1. 原代码无请求代次，A 晚回的详情会覆盖后点的 B；`loading` 只在成功分支复位，空响应、接口 reject 或任一子组件绑定抛错都会让它永真。
2. `search()` 用 400ms `setTimeout` 选中 `requestedJiuZhenId` 命中行（否则第一行）再走 `handleCurrentChangeMoRen`；用户在刷新窗口内已手动点过就诊时，定时器仍会把默认行盖回去。
3. 空行/取消选择分支直接 `return`，既不作废在途请求也不复位 `loading`。

修法：页面级 `_jiuZhenBlRequestSeq` + 请求令牌（记录 `bingRenId` 与就诊 ID）；每个 `await` 后校验「仍是最新代次」且响应回带的就诊身份与令牌一致，才允许写详情/当前行/五个子组件；`finally` 只在令牌仍是当前时清 `loading`，旧请求不得清掉新请求的 loading；空行分支 `invalidate` 在途请求并复位 loading；`search()` 在 `refreshPage` 前捕获代次，定时器回调发现代次已变就放弃默认行。病历绑定在 `$nextTick` 内要 `try/catch` 且对返回 Promise 补 `.catch`，检查治疗 `await` 之后必须再校验一次令牌才 `selectAll`。`openJiuZhenRecord` 复用默认加载入口，修复不得拦它。

验证口径：worktree 未装 `node_modules` 时不能拿「没跑单测」结案，用 `node --check` + 假 this/假 API 行为用例覆盖 A/B 乱序晚回、空响应、reject、绑定抛错、身份不一致、取消选择、搜索默认行竞态（本轮 11/11），完整单测按分工交测试 worker。

### 门诊病历完成卡在「病历组装中」：导出回调不结算 + 迟到写污染（DFHIS-33283，2026-11-20，宁远 SP20）

df-web-menzhenysz `menZhenBl` 保存链组装病历 RTF 时，病历内核 `exportToBase64` 是插件回调式 API：编辑器缺失、插件抛错或回调永不触发时 Promise 永不落定，外层「正在组装病历」遮罩卡死。两轮交付（`359c7bcc9` 收敛 + `3289f8971` 评审加固）沉淀四个定式：

1. **导出统一收口**：`src/utils/richEditExport.js`（raw 用 `exportEditorBase64`，RTF 用 `exportRtfWithTimeout`，format 支持 thunk 与值）。口径：缺编辑器即 reject、15s 限时、settled 只结算一次、同步抛错/解码异常显式 reject。全站 6 处调用点已收敛，新导出调用点一律走它，不要再手写 `new Promise` 包 `exportToBase64`。异步 executor 内 `return false`（jianChaSqdCom 短模板分支）也是永不结算形态，改 `resolve('')` 让既有 5 次重试循环生效。
2. **竞速超时防迟到写**：`Promise.race` 只结束等待，挡不住底层任务迟到后写共享实体（A 超时降级、B 进行中，A 的迟到回调把旧 RTF 写进 B 的实体）。修法 `assembleBlSnapshot`：组装写深拷贝快照，成功后 `Object.assign` 一次性回写共享实体——保持引用身份、不动 provide/reactivity。该「快照+一次性回写」模式适用于一切「超时兜底但底层仍会写共享态」的场景。
3. **丢弃 `promise.finally(clear)` 的返回值会产生孤儿未处理 rejection**；用 `promise.then(clear, clear)`。
4. **「读不出内容」≠「合法空正文」**：缺编辑器分支降级返回空内容会让错误路径经确认流直达保存（P1）；必须 reject/抛错终止保存并给用户可见原因。

评审口径：已推送+流转开发测试≠评审通过。本轮评审用真实方法探针（`review-359c7bcc9-probe.cjs` 支持 WORKTREE 伪 ref 对比 git ref，三方=基线/缺陷提交/工作区）证明空正文抵保存、共享 RTF B→A 污染、双冒错三个缺陷均复现于 359c、修复轮全消除，比只读代码 diff 强。验证：51 套件 548 用例 + 新增 `richEditExport.spec.js` 13 用例、eslint 0 新增、`build:new` 通过。遗留：现场触发器未确认，宁远 SP20 发布后复测；`getZuTaoBingLiDataList` 的 forEach 竞态属既有问题未动。

最终 Jest 回归（2026-11-06 testing worker，`feature-DFHIS-33048` 基线 `origin/RC_2.16.1_250514`）：`tests/unit/dfhis33048BingLiChaXun.spec.js` 22/22 通过（复跑 3 次稳定）。页面模板 vue-jest(buble) 编不过时按 `dfhis-frontend-unit-test-guide` 的整脚本提取路线执行真实 `<script>`（jest.mock 五个明细子组件与 API）；覆盖正常绑定、A/B 乱序不回写不复活 loading、空响应两路径、绑定同步抛错与 Promise reject（含默认入口向上传播）、旧 finally 不清新请求 loading、`search()` 400ms 默认行及其用户点击抑制、`openJiuZhenRecord` 缺参拒绝/列表内定位/超时回落三元组、保护条件 helper 断言链；超时回落用例按防抖规范同时受控 `Date.now`。全量 `yarn test:unit --runInBand` 906/969，移出新 spec 复跑同 63 失败证明存量（`tests/unit/menZhenYiShengZhuTai` 等 4 套件，基线自带）。已知边界：`isJiuZhenBlResponseMatched(null, 带明细响应)` 会抛 TypeError——两个生产入口都持有非空当前 token，用户路径不可触发，spec 注释记录、不加防御性断言。

### VTE 工作台自动提取建议：按量表双层代际 + 回调快照守卫 + 只合并确定命中（df-web-vte `cab15c9`，2026-11-22）

df-web-vte `src/views/workbench/AssessmentTabs.vue` 的 auto-sql 自动提取（按 HIS 数据自动预勾量表条目）是异步回填，与「切量表页签、重开新草稿、切评估时机、手动智能评估、浏览/编辑切换」并发。出错形态：旧建议晚回写进别的量表或上一代草稿；或建议结果整包覆盖 `answersByScale`，冲掉年龄自动勾选、已确认建议等既有自动/人工结论。

修法定式（`runAutoSqlSuggest`/`cancelAutoSqlSuggest`）：

1. **代际双层隔离**：`_autoSuggestEpoch`（全局，患者/上下文级失效，空参 cancel 时 +1 作废全部量表）＋ `_autoSuggestSeqByScale[scaleCode]`（单量表取消只作废自己）；AbortController 同样按 scaleCode 收敛。与 32907 的单 `_seq` 不同：多量表页签并存时，离开某量表只作废该量表的在途建议，不牵连其他量表。
2. **回调落地前快照全等才写**：发起前快照 epoch/seq/`newDraftGeneration`（草稿代）/`timingInstanceId`/`assessmentContextKey`（患者上下文）/`activeScaleCode`/草稿模式与只读态，响应回来逐项比对，任一不等或组件已销毁即静默丢弃（`return false`，不置错误状态）。「结果属于当前上下文」与「仍是最新代次」必须同时成立（同 32369 口径）。手动智能评估发起前先按当前量表取消自动提取；自动提取不反向取消手动（手动有自己的 `_suggestSequence` 代次守卫）。
3. **增量合并是产品口径，勿当 bug 改坏**：自动提取只预勾 `source==='RULE_HIT' && answerState==='HIT'` 的确定命中项，不把未命中项批量写成人工/自动阴性；逐项增量合并（`allowPartialMerge`，携带请求时答案快照做冲突检测），绝不撤回或覆盖既有自动/人工答案，用户在请求期间手改的项不被回写。测试再报「自动提取没勾全/没写阴性」先核此口径，不要改成整包覆盖。

`MaintConfigEditor.vue` 的 `saveAndPublish` 按服务端回执状态追加 draft/save/review/publish 步骤，每步用回执同步 `objectId` 和 `expectedRevision`。有 `objectId` 的步骤失败后，用 `reloadDetailPreservingForm` 回读最新修订并恢复错误提示。回读结果须匹配当前 `session`、`kind` 和 `objectId`。

证据等级：依据 HEAD 代码复核＋提交标题，无 transcript；测试执行与真实门户验收未复核。

### VTE 配置维护：已发布对象保存即发布 + 远程下拉已选值补查名称（df-web-vte `3fc5707`，2026-11-26，DFHIS-32963 #4）

1. **已发布对象点保存必须一路发到发布**：`MaintConfigEditor.vue` `saveAndPublish` 按状态排步骤——新建 `draft→review→publish`；非托管对象（`managed === false`）只 `publish`；草稿/已审核按是否有脏改动、是否有修订决定要不要先 `save`；其余状态（已发布）固定串行 `save→review→publish`。只走到 `save` 会让已发布对象停在草稿态，要再手工提交审核和发布。
2. **步骤链按回执续排，不预先写死**：每步 `lifecycle` 回执经 `syncDetailFromStepReceipt` 同步 `objectId`、`expectedRevision`、`configurationVersion` 后再发下一步；`save` 的回执是 `DRAFT` 就在其后插入 `review`，是 `REVIEWED` 就补 `publish`。带 `objectId` 的步骤失败走 `reloadDetailPreservingForm`。
3. **远程搜索下拉回显已选值要补查名称**：HIS 病历模板下拉（`hisTemplate` / `hisTemplateMulti`）只按关键词取列表，已选模板码不在首屏列表时选项退化为「当前模板（码）」。空关键词列表加载完后调 `ensureSelectedHisTemplates`：收集已选但不在列表里的模板码，逐个以模板码为关键词再查，把结果并到选项前面；占位项只在补查不到时才出现。
4. **补查本身要防三件事**（`b344e7f`，同日二审加固）：
   - 逐个模板码的补查用 `Promise.allSettled`，不要 `Promise.all`。一个模板码查询失败不应让其余已选模板的名称全部丢失，失败的只留「当前模板（码）」占位。
   - 以模板码为关键词查回来的行，只收模板码在缺失集合里的，并入前按 `value` 对现有选项和本次新增去重，模板码先 `trim`。关键词搜索会带回其他模板，整批并入会让下拉出现无关选项。
   - 第二次 `await` 之后要再核会话与请求序号（`session !== this.session || requestSeq !== this.hisTemplateRequest` 就丢弃）。补查期间用户已切到别的对象或又发起了一次列表加载，迟到的结果不能写进当前下拉。

证据等级：HEAD 代码复核＋提交标题，无 transcript；对应用例未核，测试执行与 152 门户验收未复核。第 4 点依据 `b344e7f` 标题（harden HIS template hydration）与 HEAD 的 `loadHisTemplates`/`ensureSelectedHisTemplates`，修复前写法未比对。

### VTE 配置版本冲突重试和重复智能评估（df-web-vte `6a314ff`，2026-11-22）

- **配置保存冲突**。收到 `CONFIG_STALE_REVISION` 后若只更新 `expectedRevision` 并沿用旧表单，重试会把他人已发布的字段覆盖成旧值。`reloadDetailPreservingForm` 将本地表单序列化为提交载荷，与原 `form.baseline` 逐字段比较，再在最新修订重建的表单上合并本地改过的字段。更新基线与修订状态后，由用户再次点击保存发布。同一字段被双方修改时，当前实现保留本地值。异字段并发回归用例让另一人先发布新名称、本地只改提醒级别，断言回读与再次发布均保留两处修改。
- **重复智能评估的未保存判定**。完整评估只要返回建议就标记修改，会让结果与草稿相同的量表误入待保存状态。`applyAssessmentSuggestions` 逐项比较答案、来源和自动原因，以实际变更或撤回旧自动答案决定 `changed`，工作台据此调用 `markDirty`。相同结果仍可刷新评估展示。回归用例从已有草稿开始，完全相同的回填应保持 `changed=false`、`pendingScaleCodes` 为空且 `markEdited` 无调用，仅改变自动原因时应标记待保存。

第二轮独立复审曾复现两项问题。修复核对范围为 `6a314ff` 对应实现和 `tests/unit/vte-issues-6-18-regressions.test.mjs` 的两条 `Round 2 Review` 用例定义。

### 外层步骤超时与内嵌「请求→人工弹窗」/插件超时解耦（`DFHIS-33347`，2026-11-27）

- **场景**：外层编排步骤加了固定超时守卫（如 30s `withApplyStepTimeout`），内部串行调用“先请求、命中后再弹人工确认框”的组件（如 `DfGuiZeYq.open`）或自带更长默认超时的公共插件（如 60s 锚点插件）。
- **错误做法**：①不区分请求期与弹窗期，让外层 30s 倒计时在医生阅读弹窗时误杀，且全屏 loading 挡住弹窗；②内层插件不做有界限时（60s > 30s），拖垮整个外层步骤链；③超时包装函数直接收调用结果表达式，同步抛错在入参求值阶段直接漏出。
- **正确做法**：①只对“弹窗未出现前的请求阶段”和单次外部插件设局部超时，并满足串行总预算 < 外层步骤时限；②检测到弹窗可见（如 `dialogTableVisible === true`）立即释放外层遮罩并令外层守卫 `shouldSuspendTimeout` 暂停倒计时；③超时包装函数接收 thunk（`() => fn()`）以同时兜住同步抛错与异步 reject。门诊历史病历诊断套用完整实证（`62dc105c`→`8588a2fe`）见 `dfhis-menzhenysz-frontend-map`。

