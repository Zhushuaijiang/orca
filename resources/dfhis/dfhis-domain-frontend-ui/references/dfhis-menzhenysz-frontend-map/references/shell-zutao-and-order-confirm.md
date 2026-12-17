# 门户预加载、壳白屏、组套与医嘱确认链路

## 门户预加载链路口径（DFHIS-32338，2026-09-05 已落地）

- 住院医生站（app10，iframe 承载，不走 qiankun 注册）预加载双门：`preloadUtils.shouldPreload`（allowlist 门，管空闲/常驻自动预加载，默认 `preloadApps: []`）与 `preloadUtils.canPreload`（意图门，管悬停/即将进入）。恢复某医院空闲预加载只需把应用ID加回 `preloadApps`。
- **意图悬停不能复用 `triggerKeywords`**：该列表含门诊也会出现的「病历夹/病历文书/医生工作站」。allowlist 清空后若 hover 改走 `canPreload`，门诊悬停病历夹会把 247 chunk 风暴从空闲挪到悬停。住院 iframe 只认 `hisIframeIntentKeywords`（住院医生站/病区医生站）和 `data-xiTongId=10`（`preloadUtils.isHisIframeIntentTarget`）。
- 意图入口 `smartPreloadHisIframe` 还有 `showHisIframe` 前置守卫：常驻（`公用_住院医生站常驻=1`）或已打开时页面内已有实例，不再重复预加载。152 环境该参数实测为 '1'。
- 旧 `criticalResources`（/static/js/app.js 等）已清空：现网产物为 content-hash 文件名，静态配置必 404；`preloadResources` 用 `joinResourceUrl` 去重首尾斜杠（修复 `/apps/10//static/*` 双斜杠 404）。
- "病区医生站"用户界面在本版本经菜单配置跳转 app12 `bingRenLieBiao?configForm=ysz`（医生站模式，qiankun）；该页宿主仓是 **df-web-zhuyuanhsz**（护士站/医生站共用页，`configForm` 只是模式参数），改病人列表别在本仓找。app10 iframe 只是常驻/预加载容器。门户入口取证时不要把 app10 iframe 可见性当作用户界面判据。
- 回归测试锚点：`df-web-main/tests/preloadConfig.test.cjs`（纯 node vm，断言门控/拼接/child-view 接线 marker）。

## 壳启动白屏与切系统白屏机制（DFHIS-32937，2026-10-29 代码实证）

来源：塔城人民医院（兆芯 KX-U6780A 4核 2.7GHz 弱机）录屏：双击壳快捷方式白屏约 4-5s 才出登录页；登录后切另一系统同样白屏很久。基线 `RC_2.16.1_250514`（9277c0a3）；DFHIS-32937 修复落地后行号可能漂移，复用前按机制对当前 HEAD 核实。

- **启动链串行阻塞（"启动慢"先查这里，不要先怀疑子应用）**：`public/index.html` 无任何骨架占位且同步加载 `report-sdk/sight-report-embed.js`；`src/main.js:49` 首屏 `render()` 被 `Promise.all([loadWebBui(), new IndexedDb(logModelsConfig)])` 阻塞——登录页出现前要先完整下载+mount web-bui（业务公用 gymk 微应用，另一个完整前端；`src/plugins/df-bui.js:56-93` onMount 才 resolve）+ IndexedDB 初始化。
- **永久白屏缺陷**：`df-bui.js:86-91` web-bui 加载失败仅弹提示、Promise 永久 pending（不 resolve 不 reject）→ 页面永久白屏。改启动时序必须同时补失败路径（reject 或降级 resolve + 可见提示），别只优化正常路径。
- **render 可提前**：`window.DFBuiUtils` 在 src 内无消费方（登录页/壳渲染不依赖 web-bui，仅 `web-gymk-bui-view.vue` 另一处写入），render 提前风险低；但提前后要审计 `window.db`/`logCreate` 消费点（IndexedDB 失败需 catch 降级/缓冲，web-bui 改后台并行）。
- **切系统白屏三因叠加**：①`child-view.vue:163` 子应用 entry 每次拼 `?v=${new Date().getTime()}` 绕过 HTTP 缓存，每次切系统都冷拉 entry HTML 并重解析依赖图；②目标系统不在 qiankun prefetch 热点名单（`child-view.vue:206-213`，`['04','12','05','11','23']`）时包体冷加载；③兆芯 CPU JS 解析慢。修法方向是版本联动的 entry 缓存键替换时间戳（发布新版本必须自动失效，防旧版本残留），不是简单去掉缓存破坏。
- **勿回退的既有保护**：MRU `maxMounted=3`（`preloadConfig.js`，DFHIS-32624 弱机内存保护：切出 MRU 窗口的系统 unmount、切回冷启动）；`beforeLoad` 对非 55/03/07 应用已有"应用加载中..."遮罩。评估切系统卡顿先算目标系统在不在 MRU 窗口/热点名单，别急着调大 maxMounted（弱机内存红线）；web-bui 仍必须加载且常驻（业务公用模块依赖），只可调它与首屏渲染的时序关系。


医保后跨表故障及前轮排查纠正统一见 [dfhis-devextreme-render-callback-safety](../../dfhis-devextreme-render-callback-safety/SKILL.md)。

## 治疗确认操作列按钮不可见（df-dx-table fixed:right + 晚到数据，2026-09-12 实证）

症状：治疗卡-治疗确认弹窗（`zhiLiaoKaQrDialog`→`components/zhiLiaoQrCz.vue`）操作列空白，未治疗行没有"执行"按钮，连带治疗医师/时间/说明无法录入（那三列本来就是纯展示列，录入走"执行"按钮打开的 `dialog/zhiXingXinXiXz.vue`，无任何权限控制）。

根因（预发环境 Playwright 实证，非权限、非数据、非 showable）：df-dx-table 标准 `operation-buttons` 由库 `finialColumns` 强制追加 `fixed:right + renderAsync:true` 的操作列；弹窗内网格先空渲染、tableData 经 `getJiuZhenXxByJiuZhenId→getJiuZhenXx→getListZhiLiaoKaJLByZhiLiaoKaId` 串行接口晚到时，固定列内容表不为晚到行渲染单元格模板——按钮真实渲染在 DOM 里但在主表隐藏占位格（`dx-hidden-cell`, `visibility:hidden`），可见侧永远空白。实测 `refresh()`/repaint/`renderAsync=false`/改 `keyExpr` 全无效，**只有操作列去掉 fixed 才恢复**；非固定列 + cellTemplate 插槽渲染正常。

修复（页面级，已落地验证）：`zhiLiaoQrCz.vue` 不用 `:operation-buttons`，`mixins/zhiLiaoKaTableColumns.js` 的 `zhiLiaoQrCzColumns` 末尾显式声明 `dataField:'action', cellTemplate:'actionSlot'` 操作列且**禁止 fixed**，模板内 `#actionSlot` 插槽配 `utils/zhiLiaoKaQrActions.js` 纯函数渲染按钮。key-expr 保留 `zhiLiaoKaZxJlId`（多记录时 zhiLiaoKaId 重复，本身也应改）。回归锚点 `tests/zhiLiaoKa/zhiLiaoKaQrActions.test.js`（断言"不得 operation-buttons、必须 actionSlot、操作列禁止 fixed"）。

教训：①hotfix 分支 `hotfix-zhiliaoka-qr-execute-SP18`（30faf65ba，只改 key-expr）诊断不准，单独交付无效；②同类"弹窗/异步晚到数据 + dx-table 操作列按钮不见"问题先怀疑 fixed:right，别再按权限/参数排查；③HEAD 的 actionSlot 旧方案当年也带 fixed:true，同样会中招——历史修复记录要看列定义细节。

## 迭代基线分支陷阱（DFHIS-32458，2026-09-14 实证）

`origin/develop` 上部分组件是**旧版**（如 jieSuanDialog 仅 1044 行、5 个打印勾选项），与现网截图（8 项）不符；324xx 迭代提交均落在 `origin/RC_2.16.1_250514`（2054 行版）。**worktree 基线必须按近期同迭代提交所在分支核实**（`git branch -r --contains <近期DFHIS提交>`），勿默认 develop。

## 组套检查治疗备注（yiShengZt，DFHIS-32556）

门诊病历检查治疗「备注」列 `dataField` 是 `yiShengZt`，不是 `beiZhu`。保存组套时已写入 `lcgy_menzhenzt_yizhu.yishengzt`。西成药组套列早已有「嘱托」且套用会赋值；检查治疗列原先没有备注，套用处置骨架 `StepOfAddTableDataRow`/`WithSeq` 曾把 `yiShengZt` 写死为空。改组套备注时：列在 `zuTaoJianChaCzColumns`（操作列前），套用只在源备注非空时写入；空备注不得覆盖病历已有行。组套内编辑 DxTextBox 必须吃 `value-changed` 的 `event.value` 并用 `$set` 写回，与西成药嘱托 `onVirtualYiShengZtChange` 一致。工具函数 `src/pages/menZhenZuTaoGl/utils/zuTaoJianChaCzYiShengZt.js`。

## 我的组套科室下拉：挂号属性与临床属性不能混用（DFHIS-32821）

来源：2026-10-21 DFHIS-32821 implementation 及独立审核会话 `73cb3898-0290-4f7b-b3f4-068889d1a019`。审核用活库字典确认挂号/临床位语义，运行两仓过滤测试，并以真实组件方法复现下述刷新及异步状态问题。审核共识已落到代码：门诊 `354bc2da6`（过滤口径）+ `4662141ab`（整体替换/失效回退/迟到响应加固），村医同源副本 `1556a7d09` + `3bb0a61a4`；两仓纯 node 回归 13/13。浏览器主路径仍未验收（151 环境阻断，见下条），不要据此判定功能已在线可用。

- **场景与错误做法**：「我的组套」科室 tab 下拉原按 `xingZhiSx.substring(1, 2) === '1'`（临床）筛选，导致仅勾挂号的科室不显示；沿用“按照 winform 逻辑”的旧注释、改成“挂号或临床”并集，均不符合该入口口径。原过滤也未排除停用科室，属性为 null 会抛错。
- **正确口径**：本入口只准入挂号属性（第 1 位/index 0 为 `'1'`）且 `zuoFeiBz !== 1` 的科室，先守卫 `xingZhiSx` 字符串类型；null、缺失、空串不入选。第 2 位/index 1 才是临床。brief 的核对锚点是组织管理 `zuZhiGl/keShi.vue` 字典 10028 → `zuZhiSxArr[daiMaId - 1]`、后端 `KeShiPropertyRule.java`、门诊登录 `SelectKeshi.vue`；后续修改先重核这些定义，不把本入口规则批量套到病历查询、门诊日志。
- **改动边界**：门诊 `df-web-menzhenysz` 与村医 `df-web-cunyigzz` 均有 `src/pages/menZhenZuTaoGl/compoments/zuTaoDataLieBiao.vue` 的 `setKeShiSelectData`；两仓同步核查。过滤可抽到同目录层级 `utils/keShiZuTaoKeShiFilter.js`；按 `keShiId` 严格判等去重，单次响应中取第一条合格记录名称。需追实际调用链：本次门诊父组件 `zuTaoGl.vue` 保留已访问页签并再次调用初始化；村医当时未找到调用点，同源方法通过测试不等于真实入口验收。
- **刷新陷阱与正确做法**：旧技能要求保留“已有选项追加”有误。首次加载启用科室 A 后，后续停用、取消挂号属性、失去权限或响应变为 `[]`，纯过滤函数虽正确，组件仅追加仍留下 A，名称变化也不更新。成功响应是当前完整选项快照，应整体替换并同步校验选值；失效选值按明确规则清空或回退，同时更新/清空对应组套列表，不能只改下拉。连续刷新问题在基线与审核提交均可复现，不称为新引入回归，但会使本需求停用过滤不完整。
- **异步选择陷阱与正确做法**：旧技能要求保留“响应后赋登录科室”也有误。请求开始捕获 A，等待期间用户选 B 并加载 B 的组套，迟到响应无条件写回 A，造成选值 A/列表 B。初始化默认值不得覆盖后续用户交互；可请求期间禁止切换，或用请求/交互版本控制拒绝过期写回，并保证选值、查询参数和列表一致。此项已复现为既有风险，审核时与本次新增缺陷分开说明，未处理则登记遗留。
- **复验要点**：基础过滤覆盖仅挂号、挂号兼临床、仅临床、停用、空属性与重复 ID；再用同一组件实例连续处理启用→停用、属性取消、权限移除、空响应和改名，断言最终选项、选值与列表。延迟权限响应后手动切科室，并反序完成多次请求，断言迟到响应不覆盖新选择。纯函数测试及“组件调用了工具函数”的源码匹配均不能证明这些状态行为；方法级测试也不能替代真实页面验收。
- **UI 主路径被环境阻断时先做基线对照**（2026-10-21 实证）：151（`192.168.1.151:8015`）用 DBA 账号进「医生组套维护」后正文不渲染，但登录、子应用挂载与病人列表正常。判别方法=同一环境、同一账号、同一路由注入**未改动的现网包**复跑同一路径；基线同样不渲染才可判为环境/账号数据问题（本次附件图2），基线正常则按本次改动回归排查。判为环境阻断后可带边界说明转测试，但必须写清不可验收的具体现象、基线对照结论和可用环境的复验要点，不能写成“UI 已验证”。村医仓构建若因私服缺 `@df_scope/df-ui@1.7.597` 失败，先 `git stash` 基线对照确认既有问题，再注明待私服恢复重跑。

## 医嘱确认打印勾选（jieSuanDialog）链路口径（DFHIS-32458 已落地）

- 组件：`src/components/MenZhen/jieSuanDialog/index.vue`，`type==='yiZhu'` 时标题"医嘱确认"；底部打印勾选 8 项（病历/检验单/检查单/西成处方/草药处方/导诊单/导引单/收费单）。
- 显隐与默认：参数【诊间_病历自动打印】JSON，DAYINLX 存在性控显隐、ZIDONGDAYIN==='1' 控默认（getZiDongPrint，created→canShuInit 调用）。
- 按医生记忆（DFHIS-32458）：localStorage `yiZhuQrPrintSelection:<yongHuId>` 存 8 项布尔快照；打开时可见项按记忆覆盖参数默认（全部不勾也是合法记忆）；仅 `type==='yiZhu'` 的确认消费（setZiDongDyParams：handleConfirm/handleSaved/自费批量/单笔/医保结算共 5 个调用点）写记忆，取消与诊间支付不写。纯函数 `utils/yiZhuPrintSelectionMemory.js`，测试 `tests/unit/yiZhuPrintSelectionMemory.spec.js`。
- 医生身份：`JSON.parse(sessionStorage.getItem('userInfo')).yongHuId`（SelectKeshi.vue:227 同款）。

## 检查治疗按钮排版（DFHIS-32493）

客户名含医共体、截图仍是门诊医生站蓝条时，页面在 `df-web-menzhenysz` 的 `/:bingRenKey/menZhenBl`，村医是 `df-web-cunyigzz` 同名副本。YGT harness 命中 `main` 不能当页面归属。

- 真身仍是 `cmpJianChaCz/cmpJianChaCz.vue`。显示文案可以改成「检验检查」，`permit-key` 保持「检查分类」。
- 参数【门诊病历_操作按钮排版模式】：1 或缺省是按钮在分类右上、总价在表底；只有明确为 2 才把按钮放到左下并加「新增」、总价放到右上。正文若与取值定义冲突，以取值定义和「默认不改变其他医院」为准。
- 底部新增复用检查治疗 `handelAddRow` 和当前处方页签的新增行。门诊医生站草药用 `getCaoYaoCfInstanceAsync`。村医草药组件没有 `item` 入参，`v-show` 下多个实例都在 `$refs` 里，必须按 `curCfId` 匹配当前处方，不能退回 `list[0]`。
- 病历工具栏只在门诊病历页打开。`bingLiCom` 同时被组套维护和病历查询使用，原先 `ribbon.visible = false`。用 `showRecordSideShortcuts` 整段门控；只藏组套、病历两个按钮会让组套模板也出现检验、检查、医嘱。
- 参数 2 的总价只搬检查治疗和西成药原来的表底汇总。草药表单已有「合计」（`chuFangModel.setCaoYaoCfJinE`：结算价 × 数量 × 贴数）。不要再按行 `jieSuanJe` 加一条总价。
- 口径函数 `src/pages/menZhenBl/utils/caoZuoAnNiuPaiBan.js`，测试 `tests/menZhenBl/caoZuoAnNiuPaiBan.test.js`。村医工作站是同名副本，要一起改。

## 批量自费按钮与 df-popover 权限晚到陷阱（DFHIS-32862，2026-10-22）

检查治疗（cmpJianChaCz）与处方（cmpChuFangNew）工具栏各有"批量自费"下拉（df-popover+popover-list，同"草药处方"范式），permit-key="批量自费"、:default-permit="false" 默认不显示；下拉项=qiangZhiBzList（10367 医保自费状态，后端 getByDaiMaLbs 只返回未作废项）。批量逻辑：`utils/piLiangZiFei.js` 纯函数过滤（行级可改口径与各自单行编辑禁用一致：检查治疗 setQiangZhiBzEnable/shouFeiBz1；西成药 shouFeiBz===1||isChaKan||isNoSameGuiDingBz||chengZuBz∈[2,3]||非本人）+ 复用单行 qiangZhiBzChange / handleZiFeiBzChange。锚点 `tests/menZhenBl/piLiangZiFei.test.js`。

- **df-popover + 条件渲染 reference 的绑定陷阱**：df-permit-button 内部 v-if（无权限时不渲染）作 reference 时，若权限数据在 df-popover 挂载后才到（reference 挂载时是注释占位节点），df-popover 的 hover 事件绑定失效，下拉永远打不开——同页面常显的"草药处方"下拉正常可作对照。修法：df-popover 自己加 `v-if="showXxx"`（与 DfPermitButton.anNiuList 同源同口径的 computed），权限翻转时整个 popover 重挂载。新做"权限门控的下拉按钮"必须带此加固。
- 处方工具栏委托目标解析"当前激活西成药页签 ref（按 item.name===editableTabsValue 匹配），回退 xcyComRef[0]"，比既有 batchDelete 恒取 [0] 更准（多处方页签场景）。
- 村医站同源副本未同步（按钮默认不显示零影响）；草药处方自费是每味药行粒度且受参数【门诊病历_草药明细允许保内自费选择】门控，与医嘱粒度批量自费无关。
- **权限注册不能随上述 v-if 一起卸载（2026-11-04 重打开修复）**：df-permit-button 的 created 通过 `globalEvent.emit('register-button')` 注册；只给 popover 加权限 v-if 会导致未授权时永远不注册，权限配置无法分配。两处各保留独立 `v-show=false` 注册组件，同时保留 popover 权限翻转重挂载。验收须监听真实 register-button 事件并分别断言未授权可见按钮 0、授权后两处可见，不能只验证授权后的下拉。回归锚点仍为 `tests/menZhenBl/piLiangZiFei.test.js`，修复提交 `9f7a7b958`。
- **收费后旧选中快照绕过禁改（2026-11-04 再次打开，评论 24036853）**：`multipleSelection` 可能保留收费前行对象；直接用旧快照判断 `shouFeiBz1/shouFeiBz`，会出现已收费仍能批量改界面值、保存却无效。两侧数据重绑先 `clearSelection()`，批量执行再按 `yiZhuId` 从当前 `tableData` 回取行并复核最新收费状态；西成药清表格选择必须用真实 `$refs.dxTableRef`，不是 `$refs.dxTable`。禁改提示明确引导取消已收费行勾选。两处按钮补 `df-ml8`。提交 `63d022f0c`；回归须直接执行真实 `batchZiFei` 并断言旧快照/当前行均不改、单行联动零调用，不能只测过滤纯函数或源码锚点。151 历史凭据失效使页面主路径与 8px 几何证据仍缺（复验须补）。**2026-11-09 用户明确指示以当前代码状态流转开发测试**（负责人/唯一参与人移交黄磊），页面验收项（已收费禁改/提示、按钮 8px 几何截图）已在交接评论逐条列为测试侧执行项——沉淀口径：环境性凭据失效 + 用户显式授权可交接；方法级真实反例回归 + 生产构建是开发侧最低证据；交接评论必须逐条列明测试侧待办，不得静默转测。此为例外授权，不推翻「未做运行时验证不得宣称改好/转测」的一般门禁（见 memory 2026-11-05 条）。

## 助手定位推荐组套（2026-09-29）

点击智能体「诊断匹配」里的组套，要打开「我的组套」并选中**该组套**。抽屉是 `v-if="drawerZuTao"`，内容晚于一次 `$nextTick` 才挂上。`orderset.open` 若这时拿不到 `zuTaoGlRef.openZuTaoById`，会提示「当前 HIS 页面正在加载组套，请稍后重试」；组件自己的 `getZuTaoData(true)` 随后把个人列表第一条写成选中。蓝条绑的是 `selectedRowKeys`，只改 `focusedRowKey` 蓝条仍停在第一条。分组列是 `beiZhu`，且 `auto-expand-all` 为 false。

打开前先 `setPendingZuTaoLocate(ordersetId)`，等面板就绪再 `openZuTaoById`。列表返回时若有定位 id，用 `revealZuTaoInList` / `focusZuTaoById` 切到对应 tab（5 个人、3 科室、其余全院），展开分组并写入 `selectedRowKeys`。找不到该 id 时不要改选第一条。初始化那次 `getZuTaoData(isInit, locateId)` 要把 id 抄进参数，避免标记被清掉后又选中第一条。医生之后手工点其他组套或切 tab，不再沿用这次定位。

回归：`node tests/menZhenZuTaoGl/zuTaoLocate.test.js`。

## 中医诊断导入（门诊 diagnosis.import，2026-09-29）

门诊中医一行是病名加证候，治法可选，不是三条诊断。目录与诊断输入法相同：`基础公用_诊断` / `按输入码及门诊住院使用区分中西医`。`ZHENDUANLX` 0 西医、1 中医；`ZHONGYIZDFL` 0 西医、1 主病、2 证候、3 治法。`MENZHENSY=1`，`ZHUYUANSY=0`。

- 页面工具在 `menZhenBl/services/dfaiElectronAgentTools.js`。病名查分类 1，证候查 2 写入 `zhongYiZhIdC` / `zhongYiZhMcC` / `zhongYiZhiCdBm`（取 ICD10），治法查 3 写入 `zhongYiZfId` / `zhongYiZfMc`。`importBingLiTaoYong` 已按 `zhongYiBz===1` 分到 `curZyZhenDuanRef` 并拷贝这些字段。
- 病名未命中则整条不导入。证候或治法未命中仍导入病名，并写入 `not_imported`。诊断区已有同一病名 ICD 时不改原行去补证候。证候编码不参与病名 `icdBm` 去重。
- `catalog.match` 的诊断类目保持西医：`buildDiagnosisCatalogRequest(keyword, false, ctx)`。组件对照是 `cmpZhenDuanNew/cmpZhenDuanNew.vue` 的 `handleZhongYiZhMcChange`。不要改 qc-ai 里的 DFHIS-31942 快照副本。
- 回归：`node tests/menZhenBl/dfaiElectronAgentTools.tcmDiagnosis.test.js`。
- 推荐诊断卡要同时带西医和中医病证，口径在 `qc-ai-desktop-client`「推荐诊断必须同时带中医病证」。本段只约定导入时一行病名加证候。

## 开立区改次量 order.adjust 写不到可见行（2026-09-29）

症状：助手说已把西成药次量改为「4粒」、HIS 实时接口成功，开立区剂量仍是 4、单位仍是 g。页面两次 ACK 都是 `已调整「…」开立区草稿（dose）`。

根因有两层，都在 `menZhenBl/services/dfaiElectronAgentTools.js` 的 `order.adjust`：

- 可见表格不是它写的那份数据。`cmpXiChengCfNewTemp.bindYpXcyDataSource` 用 `{...item}` 把 `dtoMzYiZhuKlList` 浅拷成 `tableData` 再交给 `df-dx-table`。工具走 `curChuangRef.dtoMzChuFangList` 改原行的 `daYinJl`。屏幕上的行是另一份对象，所以成功回执时格子不变。保存时 `getDataSource()` 又用表格这份覆盖回去，草稿改动也不会进保存。
- 工具没有剂量单位。列是分开的：剂量 `daYinJl`、单位 `yiCiJlDw`。`updates` 只有 `dose` / `quantity` / `days`，`dose` 整串写入 `daYinJl`，不拆「4粒」，不写 `yiCiJlDw`，也不走 `handleJlChange` / `handleJiLiangDwChange`（这两处才重算数量、最小单位剂量和金额）。规格 `0.35g*24粒` 时，把 4g 改成 4粒 是改单位，不是把数字 4 再写一遍。

助手正文里的「HIS 实时接口返回成功」来自页面给所有工具 ACK 统一盖的 `source: 'HIS 实时接口'`，加上模型把医生要的「4粒」说成了已落到格子上。工具原文只说草稿字段 `dose`，并要求医生核对后再保存。

写西成药必须改当前页签 `cmpXiChengCfNewTemp.tableData` 里的那一行（真身是 Temp，组件名 `CmpXiChengCfNew`，不是外层废弃的 `cmpXiChengCfNew.vue`）。单位变更走 `handleJiLiangDwChange`，纯数字次量走 `handleJlChange`。改完读回表格上的 `daYinJl` 和 `yiCiJlDw` 放进回执的 `display.dose` / `display.dose_unit`。回执不得把未改的单位说成已改。

16.1 检出已按此改（2026-09-29，未提交）：`src/pages/menZhenBl/utils/orderAdjustDose.js` 解析「4粒」；`order.adjust` 只改已打开页签里的那一行。不在打开的表格中就报错，不回写 DTO 冒充成功。草药次量带单位直接拒绝。回归 `node tests/menZhenBl/dfaiElectronAgentTools.orderAdjust.test.js`。这是门诊页面逻辑，本地 8022 热更新即可，不在 HIS智能体助手安装包里。

