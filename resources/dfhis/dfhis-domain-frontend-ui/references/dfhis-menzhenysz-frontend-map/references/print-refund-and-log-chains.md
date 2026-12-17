# 门诊病历/处方打印、退费申请单与留观链路

## 门诊病历打印弹窗链路与参数子集覆盖（DFHIS-32664，2026-09-30）

改"门诊医生站打印病历"类需求前先按此链路找全入口，不要只改第一个命中按钮。

- 入口链：病历工具栏打印按钮（`menZhenBl/index.vue:515`）→ `openYiZhuDysDialog`(3466，重拉 `getBingRenXxJzXx` 取最新数据) → `cmpYiZhuDyDilog` 打印弹窗（收 `curJiuZhenBlForPrint` prop，保留 `dtoZjJiuZhenXx`）→ 统一打印按钮(258) → `daYinShuJu`(709) 按 `focusData.value` 分发：`'病'`=病历打印（cmpDyBingLiDy，`$refs.dongTaiZj.printData`）、`'文'`=文书打印（cmpDyBingLiWsDy，`.print`）、`'西'/导/收/消/查/住/引/诊/输/血'`=其他单据。cmpDyBingLiWsDy 内另有"报告打印"=检验检查报告，不在病历拦截面。
- 兄弟入口：`printMzBl`（`mengZhenCommonHelper.js`，保存/结算后按参数【诊间_病历自动打印】自动打印，`DAYINLX==='门诊病历'` 分支）；调用点 index.vue 完成接诊/保存流程与 jieSuanDialog:739。
- **参数子集覆盖坑（DFHIS-32045 同款）**：弹窗本地 data `canShuList`（420行）由 `getQuanXianCs()` 按应用拉参数子集，覆盖 mixin computed；新参数必须**同时**登记 `menZhenInit.canShuArr`（mixin/printMzBl 路径）与弹窗 `getQuanXianCs` 列表（弹窗路径），漏一处该路径读参数恒 undefined。
- 归档标志：`zj_jiuzhenxx.guidangbz` 已随 `dtoZjJiuZhenXx.guiDangBz`（Integer）下发，后端归档写 10；既有消费：打印后自动归档(1451)、归档提交后限制操作(2835)、取消归档按钮(598，===10)、DFHIS-32408 归档遮罩（10/20）。空值按 0 未归档处理。
- 门控纯函数模式：`src/pages/menZhenBl/utils/guiDangDayinKz.js`（参数【病历_控制不能打印的归档状态】，默认空=不控制，`|` 分隔精确匹配）+ `tests/menZhenBl/guiDangDayinKz.test.js`（plain node，含组件/mixin 接线断言防重构移除）。参数 SQL 交付格式参照 gy_canshu INSERT+NOT EXISTS+UPDATE 幂等三段式。

## 医嘱打印弹窗新增单据页签模板与皮试单口径（DFHIS-32980，2026-11-01 验证）

「门诊医生站新增 XX 单打印」类需求（先例：皮试单 `cmpDyPsd.vue`，克隆自输液单 `cmpDySyd.vue`，交付 `feature-DFHIS-32980` 基线 63c7fb34b）按此模板找全接线点，漏一处就是页签不显示/打印无反应/筛选失效。

- **cmpYiZhuDyDilog.vue 五处接线 + 两个等价**：①`daYinYuanSu` 新项（label、value 用单字、tab=组件注册名、daYinLx=打印类型号，皮试单=`{label:'皮试单', value:'皮', tab:'cmpDyPsd', daYinLx:14}`）；②import + components 注册（动态挂载 `:is="currentTabComponent"` 按注册名解析）；③未打印/已打印筛选组数组加 tab 名（`['cmpDySyd','cmpDyZlxqd','cmpDyPsd'].includes(currentTab)`）；④`liClick` 的 checkShow=false 隐藏全选列表加 tab 名；⑤参数 fallback 列表追加 `{XIANGMUID:14, XIANGMUMC:'皮试单', XIANSHIBZ:'1'}`；⑥`daYinShuJu` 的 `switch(focusData.value)` 新 case 必须与母本 case（如 `case '输'`）逐行等价：`await this.$refs.dongTaiZj.exposePrintData()` + try/catch/finally 三处 loading 复位；⑦`src/assets/utils/bingLiDaYinLxEnum.js` 加枚举项（皮试单:14）。新组件克隆 cmpDySyd 后，核对过滤条件、moKuai、danJuDxMc、name，并用 diff（`diff cmpDySyd.vue cmpDyPsd.vue`）验收无意外漂移；克隆修正母本笔误（cmpDySyd 的 name 是从 cmpDyZyz 复制来的错名）属良性漂移。
- **皮试单过滤口径（勿沿用输液单 zhixingbz）**：字典 `df_zhushuju.gy_geiyaofslx` 实查 `15=皮试 且 zhixingbz=NULL`；输液单过滤是 `zhiXingBz===1`（该口径覆盖 2=输液/8=注射/11=雾化/13=静注/14=肌注/17=微泵）。皮试必须 `String(geiYaoFs.geiYaoFsLx)==='15'`（String 兜底字典数字/字符串混型），按 zhixingbz 判会把皮试全部漏掉；两口径天然双向互斥（皮试 zhixingbz NULL 不进输液单，其余类型 geiYaoFsLx≠15 不进皮试单）。**撞码陷阱**：给药方式 geiyaofslx 14=肌注，病历打印类型 daYinLx 14=皮试单——两套字典同码不同义，别拿 14 互推。
- **页签显隐参数**：参数【门诊病历_打印控制】JSON 项按 `daYinLx === parseInt(XIANGMUID)` 匹配覆盖 XIANSHIBZ，`'0'` 隐藏、缺省兜底 '1' 显示。存量缺陷（未修）：参数键整体缺失时 `JSON.parse(undefined)` 抛 TypeError，代码里的 fallback 列表实际不可达（仅参数值为 JSON null 时可达）——排查显隐问题先分清「参数项配 0」与「参数键缺失」两种输入。
- **组药继承边界。** `String(geiYaoFsId) === '8'` 的组药优先用 `chengZuYzId` 找主药，按主药的 geiYaoFsLx 判定。缺主药时按当行类型查字典，医嘱和字典两侧的类型编码均转为字符串比较。未匹配到皮试类型的行单独跳过，字典晚到时补查。验证混型编码、缺主药与正常皮试行同批的结果。

- **锐浪 PRT 支持接线（跨仓 df-web-yewugymk）**：测试打回「未支持锐浪打印」= 新单据缺 PRT handler。`src/components/print/index.vue` 用 `danJuDxLm = danJuXx.danJuDxLm_web || danJuXx.danJuDxLm` 去 `PRT/functionList.js` 注册表查处理器，缺注册直接报「未找到PRT方法」。补法两处：`PRT/linChuang/<域>/PRT_xxx.js` 新建 handler（克隆最近同构母本）+ `functionList.js` 加一行注册；handler 契约 `async (value, {defaultDanJuId, danJuXx}) => {Master, Detail}`，**Master 必须是 Grid++ 记录集数组**（组件下发的是裸对象时在 handler 内 `Array.isArray` 归一化，重打读 Master[0]）；`prtPrintService(prtName, data)` 走简搭 `/jd-api/print/prtPrint_*`，catch 返原 data 兜底。现场还要在 `gy_danjudxxx` 配 `danjudxlm_web=PRT_xxx` 与 `chulifs=1`（1=前端PRT/2=简搭/3=OAPI）。
  - 公共仓的 PRT 回归见 `tests/print/pishiPrint.test.js`，覆盖注册、Master 裸对象与记录集、服务拒绝兜底和空数据。测试本机「不打印」设置时，公用 `App.vue` 的夹具应绑定真实 `ensurePrintComponentLoaded` 并传 `printEngine: 'legacy'` 进入传统分支。旧 `noPrintPrompt.test.js` 缺加载方法，直接跑默认入口无法验证这项设置。
- **打印重试与筛选勾选。** `setTableData` 重载时，`selection-changed` 可能没有回填 `multipleSelection`，导致重打提示「没有需要打印的信息」。用 `selectionReady` 区分首次默认全选与已有选择。重载或切换筛选时，按医嘱 ID 恢复旧键与可见行的交集，同步 `selectedRowKeys` 和 `multipleSelection`。「只勾 B → 筛选仅见 A → 切回全部」应保持空选，把空交集当作首次加载会扩大下次打印范围。
  - 从实际打印按钮验证，因为 `cmpYiZhuDyDilog` 在 `exposePrintData()` 前先检查 `multipleSelection`。覆盖重打、主动清空、无结果和成组取消，核对界面勾选、打印 `Detail` 与记次使用的医嘱 ID。现有恢复用例使用表格桩，仍需在目标版本 `df-dx-table` 核对实际选择 API 和事件。
- **首个可见页签。** `DaYinCsGgMc` 解析参数后走同一个 `liClick` 入口初始化首个可见页签。直接赋值 `currentTab` 会绕过 `checkShow` 等更新，皮试作为首页签时会误显示「全选」，点击后调用子组件没有的 `tongYiGouXuangSj`。回归覆盖皮试单直接作为首个可见页签的情况。
- **字典绑定与打印状态。** 皮试组件直接使用 `mengZhenCommonHelper` 的 `geiYaoFsLxListStore`、`appInfo`。克隆时重复映射为 Vuex action 会触发 [Vue 2.7 同名绑定问题](../../../../dfhis-frontend-unit-test-guide/SKILL.md#vue-27-的-methods-与-mixin-computed-同名)。首次取打印记录失败时按未打印显示，列表照常出数。父弹窗在 `setDaYinJl` 返回后调用子组件提供的 `refreshPrintStatus` 重新应用筛选，重查失败保留当前状态。验证新记次的行会退出「未打印」列表。

以上更新依据 DFHIS-32980 的 `CONTINUITY.md`「最终评审与修复」和 SP20 提交 `5698b169b`、`f683daee`。皮试 spec 24/24、公共仓 `tests/print` 11/11 文件通过。真实表格交互与出纸按下述验收口径复测。

### 换模板后的打印验收

场景为替换单据模板后，从门诊病历的医嘱打印弹窗勾选样例复测。模板回读、页签可见和「已打印 N 次」分别反映模板保存、页面渲染和业务计数。用实际分发的模板、数据和渲染结果判断打印是否通过。

- `cmpDyPsd.exposePrintData()` 调用 `$yewugymk.print()` 后未返回它的 Promise。父弹窗 `await exposePrintData()` 后在 `$nextTick` 调用 `setDaYinJl`，原生分发前就可能显示「已打印 N 次」。用合成医嘱复测时，可在测试页替换 `setDaYinJl` 隔离计数写入，保留实际打印链路。
- 先看正常点击走到哪个引擎。`df-web-yewugymk/src/App.vue` 优先按传入的 `reportId`/`fileId` 或 `danJuDxMc` 映射尝试报表 SDK，核对实际 `reportId`、参数和预览或 PDF。`chulifs=1` 与 `danjudxlm_web` 是传统组件进入后使用的 PRT 配置。定位锐浪时，在测试浏览器用同一输入附加 `printEngine: 'legacy'` 作对照，依次核对单据路由、PRT handler、`prtPrintService` 请求是否发出和是否结束、模板读取与原生分发。handler 中的 `catch` 兜底要等服务调用拒绝才会执行。
- 按实际环境、院区和 `danJuId` 回读模板，核对标题、明细字段和主表参数，识别同名单据下的占位样式。锐浪分支在 `ReportPrintAndPreview` 报文中对照 `msgParams.danJuNr` 与预期模板，并解析 `msgParams.dataSourceJson` 核对 `Master`、`Detail`。需要验收版式时，继续检查实际预览或出纸。

证据为 DFHIS-32980 的 `CONTINUITY.md`（2026-11-19）及两仓组件源码。正常入口进入报表 SDK，测试页指定锐浪后进入 PRT handler，两条路径均未取得新模板的原生报文或预览。锐浪路径追踪到等待 `prtPrintService`，是否已发出请求及停滞原因待验证。

## 门诊病历 0 值体征打印/二次完成丢失：getTiGeJcData truthy 过滤吞 0（DFHIS-33082，2026-11-09）

场景：宜阳人民「门诊病历生命体征为 0 时，打印病历或再次点完成后需显示为 0 的体征项目」。医嘱确认弹窗（jieSuanDialog「门诊病历」步骤）与打印病历预览**共用** `src/components/MenZhen/bingLiPrintPreviewCom.vue`，其 `getTiGeJcData` 组「体格检查」文本时对体征逐项做 truthy 判断。

- **诊断签名（别当新缺陷从头查）**：首次录入/首次预览显示正常、二次点完成或打印时 0 值体征**整项消失**——首录态是字符串 `'0'`（truthy），保存后服务端 BigDecimal 字段回传 number `0`（falsy），truthy 过滤把它当未录入。「truthy/`||` 兜底吞合法 0」在本仓是复发缺陷家族：daYinJl `|| 1` 把收费数量兜底成 1（见 DFHIS-33076 节，数量回填统一走 `utils/yiZhuQuantity.js`），再遇「某值为 0 的项目不显示/数量变 1」先全局搜 truthy 判断与 `||` 兜底。
- **错误做法**：`if (x.tiWen)` 类 truthy 判断；发现 0 丢失后只在打印分支补特判、不动共用函数（另一入口二次完成照旧丢）。
- **正确做法（已交付 hotfix-DFHIS-33082，commit 542ecad9b）**：显式判 `value !== null && value !== undefined && value !== ''`（组件内 `isTiZhengEntered`）——只有这三个算未录入，数字 0 与字符串 `'0'` 都输出；BMI 保留 `shenGao > 0` 业务条件（0 身高算 BMI 无意义），单侧血压未录入则整项血压不输出。
- **回归锚点**：`tests/printPreview/tiZhengZeroDisplay.test.js`（纯 node，经 `tests/support/sourceMethodTestUtil.js` 从组件真实源码抽 `getTiGeJcData` 执行，8 例：全 0 数值域、`'0'` 与 `0` 输出一致、null/undefined/'' 仍不输出、非 0 输出逐字不变、体重 0 参与 BMI 等；改回 truthy 即失败）。
- **该组件 E2E 访问约束**：预览态（未接诊）点打印按钮 `openYiZhuDyDilog` 会在 `curJiuZhenBl.jiuZhenZt` 上抛 null；进医嘱确认/病历打印预览必须先接诊（会写共享开发病人数据）。headless 需 stub `window.chrome.isDfHisLauncherStart=false` 并自动 accept 原生 alert「请用专用浏览器打开」。运行态主路径受限时以源码级回归+组件级证据交付并写明边界，详见记忆 `dfhis-menzhenysz-local-verify-stack`（DFHIS-33082 补充）。

## 草药处方页签退费状态与 getDataSource 副作用（DFHIS-32406，2026-11-19）

场景：草药处方页签退费标签（待退费/部分退费/已退费）显示错误，结算完成后仍显示「已发药」。`cmpChuFangNew.vue` `calcChuFangMc` 调用**保存路径**的 `getDataSource()`，该方法把处方医嘱列表**就地改写为正行**（供保存报文用）——同一对象被页签判定函数二次读取时负行已丢失，回落显示「已发药」。

- **错误做法**：页签判定函数复用 `getDataSource()` 的输出，或先调 save-path 再读同一对象做展示判定。`getDataSource` 不只写 dtoState（见 daoRuYz 节），还会**结构化改写**列表（过滤负行/重组 DTO）。
- **正确做法**：页签读**绑定快照**（`cfData` 绑定时的完整 DTO），保存导出走独立副本。`prescriptionDataBinding.js` 的 `herbalSaveDto(source, copies=WeakMap)` 过滤草药保存 DTO 及其 `originalValues` 快照里的负行；`mengZhenCommonHelper.js` StepOfZuZhuangBl 里 `chuFangLx===3`（草药）时 `orgCf = herbalSaveDto(original)`，防止最终报文重组时把负行又写回 `originalData`。
- **退费语义（勿混）**：负行（`shuLiang<0`）=本次实际退药量；正行=每帖量×正行贴数。可退量=正行每帖量×正行贴数−已退实际量，**不能正负直接相加**。`shouFeiZt='2'`（string）=待药房退药（显示「待退费」）；退费已完成明细结算后显示「已退费」；部分退显示「部分退费」。fixture 必须同时带 `shouFeiZt:'2'`（**string**）与 `shouFeiZtMc:'待药房退药'`，写 number 2 或只写 Mc 都会失真。
- **数据来源**：`pageChuFangByConditions`/`getBingRenCaoYaoCfByJiuZhenId` 返回 `dtoMzYiZhuKlList`（含正负费用）——当前就诊响应已含全量，页签判定不新增请求。
- **回归锚点**：`tests/menZhenBl/cfTuiFeiLabel.test.js`（`--bench`：1k 医嘱/3k 费用页签首算 ~15ms，连续改价不重复聚合费用）；断言覆盖「StepOfZuZhuangBl 最终报文递归无负行」与「originalData 也不含负行」。
- **副本同步**：`web-mz-rc`、`web-mz-153` 是同文件多副本，改动需按当前发版线核对。

## 退费申请单打印链路（DFHIS-32902，2026-10-30 已落地）

来源：新疆巩留医共体县人民医院「退费申请后添加退费申请单」。交付 `feature-DFHIS-32902`（基线 origin/RC_2.16.1_250514 @ 63c7fb34b，提交 eb7dd1d86）；YGT harness 命中≠页面归属，真身在 HIS 门诊医生站仓。改退费/打印类功能前按此节找口径。

- **真身与副本**：`menZhenBl/components/cmpTuiFeiSq.vue`；村医站 `df-web-cunyigzz` 同名副本漂移 451 行未同步（非本需求范围，改打印类功能先核两仓是否要同步）。弹窗消费 `canShuList` prop（父组件传入），参数子集覆盖坑（见 DFHIS-32664 节）同样适用。
- **参数**【门诊申请退费_提示打印退费申请单模式】（`menZhenInit.js` canShuArr 登记，默认 '0'）：'1'=退费成功后静默直打；'2'=$confirm 询问后预览打印；'0'/未配置=功能关闭且隐藏手动按钮。手动【打印退费申请单】按钮=参数≠0 且持三级权限【门诊病历_允许打印退费申请单】（panDuanSanJiQx，组件内 allowPrintTfSq 默认 false），位于「退费记录」（取消退费）tab，打印勾选的已申请退费明细（2026-11-20 测试定版，归属反转过程见下方二次交付节）。
- **平台单据打印机制**（跨需求可复用）：`$yewugymk.print({danJuDxMc, type})`，type 支持 `print`/`preview`，由业务 gymk（yewugymk）插件按单据对象名驱动，模板不是前端硬编码。danJuDxMc='门诊退费申请单'（先例 '门诊导诊单'）。前端 `getByDanJuId(danJuDxMc)`（gy-jichufw 单据信息服务）探测模板，未配置→提示跳过不报错；打印 try-catch，异常不阻断退费成功提示。
- **实施数据三段种子 SQL**（幂等，PostgreSQL 两遍执行验证）：参数（gy_canshu）、三级权限（`df_zhushuju.gy_quanxian`，quanxianjb=3/gongnongid='*'）、单据注册（`df_zhushuju.gy_danjuxx`，danjumc 匹配 + danjunr 打印模板明文 JSON，参照线上门诊导诊单 Grid 形态）。只读库查这些字典表默认 schema 不含，须按 `information_schema.tables` 查 table_schema 加前缀。
- 打印明细=**提交前快照**（外配失败处方在提交前已被过滤，打印=实际提交的退费明细）。纯函数 `menZhenBl/utils/tuiFeiSqPrintMode.js` + jest `tests/unit/menZhenBl/tuiFeiSqPrint.spec.js`（21 用例：草药 tuiFeiSqHerbal 13 例回归 + 模式/权限/手动打印 + `buildTuiFeiJlPrintMx` 归一 4 例）。
- **退费记录行打印归一 `buildTuiFeiJlPrintMx(rows)`（2026-11-20 终版新增，同文件纯函数）**：退费记录（取消退费 tab）行与收费记录行字段口径不同——名称列 `xiangMuMc`、退费数量=**负数字符串** `tuiFeiDeLs`、金额 `jieSuanJe` 可空（表格 formatter 按 `zongJe` 兜底显示）。原始行直传 PRT 会踩 `PRT_MZ_TuiFeiSq.js` 的 `Math.abs(item.tuiFeiDeLs)` 映射，把退费数量错打成金额。归一规则：数量=`Math.abs(Number(tuiFeiDeLs))`（空/非有限数兜底 `daiTuiSl ?? shuLiang`）、金额=`jieSuanJe ?? zongJe`、名称=`xiangMuMc || yiZhuMc`、`danJia` 有值才带；输出**刻意只带 PRT 取数键**（yiZhuMc/shuLiang/danJia/jieSuanJe），不带 tuiFeiDeLs/daiTuiSl 原键，防 PRT 侧再映射。退费原因弹窗必填（`cmpTuiFeiSq.vue` `if (!this.tuiYaoYy)` 校验），提交时自动打印必带原因；历史重打取弹窗当前值可能为空——门诊退费记录接口 `getKeTuiFeiJl` 返回行无退费原因列（后端缺口），已在云效注明边界而非造数据。

**二次交付打回两缺陷（2026-11-19，测试打回口径）**：

- **锐浪 PRT 通道注册缺口**：现场可改单据 `danjudxlm_web`+`chulifs=1` 走锐浪 PRT 通道（gy_danjudxxx 配置表），但前端 `df-web-yewugymk` 的 `prtFunctionList`（`src/components/print/PRT/functionList.js`）若没注册对应 `PRT_xxx` handler，打印组件 `index.vue:599-602` 抛「未找到PRT方法：{x}方法」。新增单据 PRT 支持=新建 `src/components/print/PRT/linChuang/<域>/PRT_<DanJuMc>.js`（克隆最近同构母本，如 PRT_MZ_DaoZhenDan/PRT_pishi）+ `functionList.js` 注册一行；本单补交付 `df-web-yewugymk/feature-DFHIS-32902` 提交 `3d37d5bb`（PRT_MZ_TuiFeiSq.js，47 行），Detail=退费明细四字段（yiZhuMc/shuLiang/danJia/jieSuanJe），Master=[{...dtoZjJiuZhenXx, Memo_* 按 Parameter 声明}]，`prtPrintService('PRT_MZ_TuiFeiSq',data)` catch 兜底返 data。配置表 `danjudxlm_web`/`chulifs` 由现场单据管理写入，交付时 gy_danjuxx 只种模板不种路由字段。
- **多 tab 弹窗 footer 按钮勾选集错位（归属裁决反转过一次，2026-11-20 测试定版）**：`cmpTuiFeiSq` footer 的【打印退费申请单】按钮曾在「收费记录」（`activeName==='退费'`，勾选集 `multipleSelection`）与「退费记录」（`activeName==='取消退费'`，勾选集 `multipleSelectionTuiFei`）两个 tab 都渲染，但 handler 只读一个勾选集——读错集就「按钮可点却恒报请先勾选」。第一轮修法（提交 `060cc4611`，2026-11-19，按「退费记录勾选语义=取消退费」推理）：按钮 `v-if` 加 `activeName === '退费'`、handler 非收费 tab 直接返回。**2026-11-20 测试红字打回「应该打印放到已申请退费的退费记录去打印/现在弄反了」**，产品定版=申请单手动打印归属「已申请退费」的退费记录 tab；收费记录 tab 提交成功时已按参数自动打印（1/2 档），不再放手动按钮。终版修法（提交 `23031208b`，RC `c963ce17`）：按钮 `v-if` 改 `activeName === '取消退费' && tuiFeiPrintMode !== '0' && allowPrintTfSq`；`handleManualPrintTf` 只处理退费记录 tab、读 `multipleSelectionTuiFei`、空选提示「请先勾选退费记录明细」、走 `printTuiFeiSq('preview', buildTuiFeiJlPrintMx(...))`（见上一条归一）。测试 21 例（按钮 v-if 断言随终版改写）。**教训：tab 按钮归属由产品/测试定版，不由「勾选语义像什么」的代码推理定**；多 tab 共享 footer 按钮+各 tab 独立 multipleSelectionXxx 时，按钮归属 tab 与读取的勾选集先向测试确认再落版，且**凡此类弹窗先核按钮读取的是哪个勾选集**，别把「按钮可见」当「按钮可用」。

## 门诊首页现住址必填误报（DFHIS-32846，2026-10-22 审核）

镇平人民：门诊首页填了现住址，右侧校验仍提示“请填写现住址”。页面在 `src/pages/menZhenShouYe`（路由 `menZhenShouYe`，标题“门诊首页”，`src/router/module/bingRenRoute.js:33`），目录拼写是 `compontent/`。

- **根因**：`jiBenXxForm.vue:227` 的 `<df-form-item prop="jiaTingZhuZhi">` 按**表单 model**取值校验，但省市区级联 `df-city-area-select` 绑的是组件 data 的 `jiaTingZhuZhi`（:232 控件、:535 声明）。created 组装 `formData`（:661）不含该键，:692 只写 `this.jiaTingZhuZhi`；df-ui `form/src/form-item.vue` 的 `getRules` 经 `prop` 读到 `undefined`，必填规则恒报“请填写现住址”。必填由 DB 表单配置按 prop 名匹配，镇平把省市区与详址拆成两个必填项、提示各自独立。
- **正确修法（已交付实现）**：只加**一个** `watch`——`jiaTingZhuZhi: { immediate: true, handler(val) { this.$set(this.formData, 'jiaTingZhuZhi', Array.isArray(val) && val.length ? val.join('/') : '') } }`，让控件值与校验 model 同源。`immediate` 覆盖 created 回填与切病人重建，handler 覆盖选择/清空，不必再在 created、`@change` 分散写；**不 deep**（面板逐级变化无新信息）。写入用 `join('/')` 字符串而非原数组，是为绕开 async-validator 对数组 required 的 type/trigger 歧义：非空串必过、空串仍拦，语义确定。不要关必填、不要过滤错误文案。`formData` 只服务 UI+校验，保存 DTO 仍走 `dtoZjMenZhenBrXx` 的 `xianZhuZhiDm_Sheng/Shi/Xian`、`xianZhuZhi`、`xianZhuZhiXxDz`，别把 formData 专有字段塞进 DTO。
- **DB 配置快照不是阻塞**：现场拿不到 `通用表单配置` 的必填 prop 快照时，不要以此停在 needs_clarification。本修法让 prop 与 model 同源，对任一必填配置都成立；验收只需两向——已填（含仅选到省）能过、清空仍提示，不猜配置值、不猜 `type`。
- **回归与交付边界**：纯 node 回归 `tests/menZhenShouYe/jiaTingZhuZhiSync.test.js`（9 场景：已填/仅省/清空/undefined/null/非数组/字符串语义双向/immediate/非deep），交付 `feature-DFHIS-32846`（基线 `RC_2.16.1_250514`）。本机无依赖、私服受限，未做浏览器 UI 主路径与构建；村医副本未同批改，测试环境需复验。
- **同源副本**：村医 `df-web-cunyigzz` 结构相同、prop 名同样模板写死，修复需同步另提。
- **邻接存量缺陷**：`townStreetChange`（:737-748）直接 `this.townStreetList.find(...).daiMaMc`；`df-select` 可清空，清空会传 `''`（df-ui `select/src/select.vue` 清空实现发空串），`find` 返回 undefined → TypeError；且拼完整地址时用旧 `pathText`。改该字段要处理无匹配，并同步清 `xianZhuZhiMc_Jd`/`xianZhuZhiDm_Jd` 与地址串。
- **校验探针的坑**：用 node 复现 df-ui 必填规则时不能拿字符串当配置键。`form-item.vue` 的配置在 `data()` 里是 `Symbol('configItemKey')`；用字符串键会被 `Object.keys` 过滤掉规则，得出“必填不生效”的假结论（本轮先错后纠正）。可行做法：正则抽出 `form-item.vue` 的 `getRules()` 源码 + `getPropByPath`，以 `Symbol('configItemKey')` 构造 ctx 交给 `async-validator`。探针只证明机制（`undefined`/`[]` 报错、非空数组通过），不等于现场 DB 配置，也不能替代页面验收。

## 门诊日志回车查询与 df-search-bar Enter 链路（DFHIS-32970，2026-11-01 已落地）

新疆佳音医院「门诊日志查询界面可以直接按回车查询」。真身 `src/pages/menZhenRz/menZhenRz.vue`（路由 `/menZhenRz`，菜单「门诊日志(全院)」）。交付 `hotfix-DFHIS-32970`（基线 origin/RC_2.16.1_250514 @ 63c7fb34b，提交 5de80e974，已交接）。

- **根因（df-bui 共享组件机制，各工作站查询页通用）**：`df-search-bar` 不是原生 `<form>`，只是 div 布局 + `submitForm()` 方法（内部校验后 `$emit('submit')`）。页面 `:show-submit-button="false"` 时唯一提交入口是页面自己「查询」df-button 的 click，**整条链路没有任何 Enter 绑定**——输入框回车既无 native form submit（没有 form 元素）也无 keyup 监听。别去查后端或权限，先确认这一层。
- **正确做法（仓内标准模式）**：在目标 df-input 上加 `@keyup.enter.native="$refs.searchbar.submitForm()"`，与查询按钮走同一入口（含校验/守卫），行为一致性最好；df-input 是 Element UI input 的拷贝，根元素 div.el-input，`.native` 修饰符收冒泡 keyup 有效。仓内先例 `bingRenCx/index.vue:8`（直接 `@keyup.enter.native="handleSearch"`，绕过 searchbar 校验）。本次绑定三个文本框：门诊卡号/病人姓名/身份证号。
- **边界口径**：只绑需求点名的文本框；联系电话、日期控件不绑（「回车不误触发」本身是验收项；联系电话是否纳入由提出人确认，同构补一行即可）。查询守卫（如未选科室弹提示）与按钮同链路，回车同样受限，不是缺陷。
- **回归锚点**：`tests/DFHIS-32970/menZhenRzEnterQuery.test.js`（7 用例，纯 node）。E2E 断言用 `winbff-linchuangmz/bingRenXinXi/getMenZhenRz` 请求计数而非 UI 文案；键盘/焦点 harness 坑（初始标签页不收 CDP 键盘须 newPage、壳吃 click 焦点、菜单按钮非叶子节点）见 `dfhis-e2e-reuse` `scripts/DFHIS-32970/e2e-verify.cjs` 与记忆 `yunxiao-e2e-151-shell-keyboard-traps`。
- 其他工作站同款「按回车查询」需求照此模式：先 grep 本仓 `keyup.enter` 找先例保持风格，再核对目标页 searchbar ref 名。

## 留观科室与就诊科室覆盖链路（DFHIS-31504；留观申请单口径，2026-11-12 穿透）

改「留观科室与入留观时不同/就诊科室被改写」类需求先按此链路定位，别全仓重新穿透：

- **就诊科室（jiuzhenks/jiuzhenksmc）唯一覆盖点在前端**：`src/assets/mixins/mengZhenCommonHelper.js` StepOfZuZhuangBl 的 `jiuZhenZt==='0'` 分支（DFHIS-31504 注释锚点；RC_2.16.1 线约 4007-4013，SP19 线 3677-3683，行号随线漂移，按注释定位），把 `dtoZjJiuZhenXx.jiuZhenKsId/jiuZhenKsMc` 覆盖为当前登录科室 `currentKeShi`。完成接诊/保留中/检查中/诊间支付等保存流程全部经此块（menZhenjiuZhenHelper.js、menZhenInit.js、menZhenBl/index.vue 各入口），仅此一处生效。
- **后端无第二覆盖点**：`df-mic-lc-menzhen`（mic-lc-menzhenjz）`ZjJiuZhenXxDslRepositoryImpl.updateJiuZhenXx` 忠实落库前端传值；第三方完成接诊 `ApplicationServiceImpl.wanChengJz` 不改科室。排查「科室被改」先看前端组装，别先怀疑后端 SQL。后端仓 grep 注意 `jiuzhenksmc` 大小写并用 `-i`。
- **入观科室写入路径（护士侧，现状已满足「自动挂号写入入观科室」）**：`df-web-pishisy` 留观/预住院 `ChuangWeiPai/dialog/guaHaoCl.vue` 无就诊信息时挂号科室默认=入观科室（ruYuanKsId，即 `lg_liuguansqd.ruyuanksid`），经门诊医生站 /YuJianFzJs 挂号处理；`JiuZhenXxListener` 把挂号科室写进就诊科室。随后医生跨科首次接诊被 31504 覆盖——这就是「留观科室与入留观时不同」的根因，根因修在覆盖点不在挂号链。
- **表与参数口径**：留观状态 `zj_jiuzhenxx.liuguanzt`（0 未留观/1 在观/2 出观，枚举 LiuGuanZtEnum）；留观申请单 `lg_liuguansqd.ruyuanksid/ruyuanksmc/jiuzhenid/shenqingzt`。开单科室弹窗由参数【门诊病历_开启开单科室选择功能】控制（'1'=仅留观 LIUGUANZT∈[0,1,2] 且科室不同才弹，'2'=全部），`checkKaiDanKeShi`/`handleKaiDanKeShiSubmit` 所选 `currentKaiDanKeShi` 原本只影响医嘱 kaiDanKsId、**不影响就诊科室**。gy_canshu 种子：uk=yingyongid+canshuid+tenantid（门诊医生站 yingyongid='00'，zhujianid 主键 varchar）；前端 `canShuList['参数名']` 未发布/未获取到=undefined，参数默认语义必须按 undefined 落到现状分支设计（如 `=== '0'` 判断使未发布=旧行为）。
- **跨 mixin 状态传递**：menZhenBl/index.vue 同一实例挂 menZhenInit + mengZhenCommonHelper，实例字段（如显式选择标记）经 this 共享；单独消费 mengZhenCommonHelper 的页面没有 menZhenInit 的 data 字段时取 undefined——新分支要按 undefined 安全（不触发变更）设计。
- **接手边界（2026-11-12）**：参数【门诊病历_首次接诊是否同步就诊科室】的 worktree 改动（menZhenInit.js 重置/上下文/提交标记三处 + mengZhenCommonHelper.js 覆盖块参数化，分支 feature-DFHIS-33153，基线 RC_2.16.1_250514）已落盘但会话止于 compact——单测、gy_canshu 种子 SQL、commit/push、云效回写均未见记录，接手先核 worktree git 状态与云效在途状态；完整方案与验收矩阵见该需求归档 PRD_AND_CODE_ANALYSIS.md，勿把本节链路事实当成「已交付」。



入口：病历区「导入」→ `menZhenBl/components/daoRuYiZhuDialog.vue`（薄壳）→ `daoRuYzLiShiPanel.vue`（主面板，34K）。左侧就诊记录：后端 `getBingRenJyJlByBingRenId` 硬编码 `jiuZhenZt=[1,2,3]`，0 态（未看诊）不会返回；前端按当前就诊合成「本次就诊」行插入首位，按 `jiuZhenId` String 判等去重，使 0/1/2 都可点选。不改共享 BFF。

- **未保存医嘱取数=组件内存快照**，三个入口覆盖保存 DTO 的四组字段：西成药+草药走 `curChuangRef.getDataSource()`（cmpChufang / cmpChuFangNew 按 `chuFangKlMs=1/2` 二选一；`dtoMzXiChengCf`=chuFangList 过滤 `chuFangLx!==3`，`dtoMzCaoYaoCf`=过滤 `===3`）；检查治疗走 `curJianChaCzRef.getDataSource()`（async，await）；院外处方走 `getYuanWaiCfDataSource`（仅 cmpChuFangNew，param=2）。
- **getDataSource 有保存副作用**（写 `dtoState`/`xiuGaiRen`/`xiuGaiSj` 到页面 tableData），只读取数必须**先 cloneDeep 再映射**，不得拿返回值直接改。`dtoStateEnum`：New=0、Delete=2——过滤已删行判 `Delete=2`，勿误伤新增行。
- **降级口径可自行推证，不必请示产品**：快照不可用（组件未挂载）时不可能存在未保存行（未保存行只存在于已挂载组件内），"降级丢未保存行"是伪矛盾；纯技术缺口用代码推证闭合后重跑讨论即可。
- **右侧按组选源，不做整弹窗回退**：本次就诊的检查治疗/西成药/草药取界面数据源（含未保存行）；院外只在内存有行时采用，空列表必须置 `null` 回退查库（页签未挂载与确实为空无法区分，按权威空值会隐藏已保存院外处方）；组件缺失该组同样回退查库。快照读取异常→中止导入并提示，不部分导入。该条由测试复核发现后修正（DFHIS-32880，2026-10-27）。
- 纯函数 `menZhenBl/utils/daoRuYzData.js`（`isDeletedRow`、`mergeCurrentJiuZhenRow` String 判等去重、按组 `??` 选源），回归 `tests/menZhenBl/daoRuYzData.test.js`（纯 node）；`tests/menZhenBl/yuanWaiCf.test.js` 锚点断言院外行 `yuanWaiBz: 1`。
- **运行态入口门禁（2026-10-30 实证）**：病历区右键菜单是 `.re-ctx-menu.visible`，菜单项 `.re-ctx-item` 带 `disabled` 时【导入医嘱/导入检验/导入检查】全部点不开。置灰根因是 `cmpBingLi.vue` 的 `bingLiLock`（约 350-380 行）：`isReadOnly = jiuZhenXx.jiuZhenZt !== 0`，仅当 `getListByYeWuId` 返回的业务锁首条 `caoZuoRen === JSON.parse(sessionStorage.userInfo).yongHuId` 才解除；`curGuiDangBz=10/20` 的归档遮罩（见 DFHIS-32408 节）还会单独拦截右键。`jiuZhenZt` 口径 `0未看诊/1保留中/2检查中/3完成/-1退诊`（`src/assets/utils/jiuZhenZtEnum.js`）。业务锁加锁/解锁与残留锁清理口径见 `dfhis-yewusuo-cleanup`。
- **E2E 可控病人选择**：验导入医嘱弹窗优先用 **0 态（未就诊）** 病人，双击打开时按代码 `bingLiLock` 会置 `isReadOnly=false`（仍可能受 `writePermissionDisabled` 等其他门控），先别点接诊；已接诊病人只有在业务锁属于当前登录账号时才可编辑。151 实测可用测试病人常已接诊/归档，换科室、刷新列表、换病人都可能找不到可控 0 态病人，只能记录运行态未验证并转测（云效写明边界），不要只凭“右键菜单能弹出”判定通过。

## 医保事前分析手术医师代码/姓名映射（2026-11-04）

- 症状：术前分析报文 `shuZheYsDm` 出现医生姓名、`shuZheYsXm` 反而带 ID，医保端按姓名查医师代码失败。链路为 `mengZhenCommonHelper.js` 的 `StepOfYiBaoMingXiShFx` → `getListByJiuZhenId` → `shouShuCzXxList`。
- 正确映射：源记录 `shouSHuYsId`（注意 H 大写）→ `shuZheYsDm`，`shouShuYsXm` → `shuZheYsXm`；`maZuiYsId` → `maZuiYsDm`，`maZuiYsXm` → `maZuiYsXm`。源 VO `VO_SM_ShouShuXx` 可核对 `shouSHuYsId` 字段，不能只按变量拼写猜测。
- SP19、SP20、15.3、16.1 曾共用同一反转代码；本次四线已同步修正并推送：SP19 `9979fd71f`、SP20 `5d7ac2c86`、15.3 `91846c004`、16.1 `852497a10`。回归锚点 `tests/unit/menZhenBl/yiBaoShouShuDoctorMapping.spec.js`，覆盖术者、麻醉医师和空值不交叉补值。四线定向用例与生产构建已通过；SP20/15.3/16.1 按各自锁文件安装验证，SP19 因 `df-utils@0.8.47` 私服 404 使用兼容依赖构建，需待包恢复后按锁文件复验。医院真实医保接口未验证。
- 排查同类问题时同时核对麻醉医师两字段，避免只修截图中的术者字段而留下同块反转。

## 门诊病历未接诊写权限链（DFHIS-33077，2026-11-06 已交付）

新疆佳音「不接诊也能删改病历内容」。门诊病历统一写权限链：`src/utils/menZhenPatientRecordWritePermission.js` → `menZhenBl/index.vue` computed `mzPatientRecordWritePermission`（:1412，把 `btnData.jiezhen` 作第三参传入）→ `cmpBingLi.vue` prop `writePermissionDisabled`（:170）拼进 `:is-read-only="isReadOnly || writePermissionDisabled"`（:107）喂给 bingLiCom，底部完成/检查中/保留中/诊间支付按钮（:464/:476/:485）和 `btnSave` 保存前拦截（:3189 warning 后 return）共用同一结果。

- **缺陷模式**：写权限函数原本只有归档/接诊有效期/病历书写有效期三档，没有「未接诊」分支；`cmpBingLi.vue:363` 的兜底 `isReadOnly = 业务锁.jiuZhenZt !== 0` 把 0（未看诊）当可写，于是预览横幅虽写「病历预览模式，请点击接诊按钮进行编辑！」，编辑器与保存入口却全开。同类「未接诊/预览态仍可改 X」先查统一写权限结果有没有吃接诊状态，别只给编辑器加只读或只禁某个按钮。
- **修法（勿回退）**：`getMzPatientRecordWritePermission(…, canShuList, isJieZhen = true)` 增加 `isJieZhen !== true → {disabled:true, reason:'notReceived', message:'病历预览模式，请点击接诊按钮进行编辑！'}` 前置分支；默认 true 保住旧调用方（门诊首页等）兼容——改这条函数签名后必须回查全部调用点是否补传。
- **后端兜底已存在**：`df-mic-lc-menzhen` 的 `JiuZhenBingLiServiceImpl.saveJiuZhenBl` 写前调 `MenZhenPatientRecordWritePermissionSupport.checkByJiuZhenId`；本需求未新增后端契约/参数/数据库。
- **回归锚点**：`tests/unit/menZhenBl/menZhenPatientRecordWritePermission.spec.js` 3 例（未接诊只读不受书写权限参数影响 / 接诊后参数关=0 可写 / 接诊后病历书写有效期仍拦）。交付 `feature-DFHIS-33077`（基线 RC_2.16.1_250514，commit b0580714）。runtime_ui 已验证（2026-11-09，152 真实页面 + 本地固定壳，见下）。
- **切换残留缺陷（2026-11-09 受控复现 3/3，二次修复 commit 6214df9eb 已推送）**：keep-alive 页签「先开已接诊患者再切未接诊患者」时，页面级接诊标记 `btnData.jiezhen` 残留上一患者的 true——新页签实例初始化存在竞态，读到的还是全局 store 上一患者的就诊状态，走接诊分支 `btnUseEnable(false)` 置 true 后不再重算，第三参 isJieZhen 失真 → 未接诊患者守卫全开、编辑器可写（间歇性、时序相关）。修法：computed 以**当前就诊记录**收敛有效接诊态——就诊状态 `jiuZhenZt` ≠0 或接诊时间 `jieZhenSj` 非空才算已接诊（就诊状态=0+有接诊时间=虚拟状态4「已接诊未完成」仍算已接诊），守卫、预览横幅、接诊按钮、`:is-cha-kan` 查看模式统一改用该收敛值；只 gate 守卫不动 UI 会变成「按钮全禁但无横幅、接诊按钮消失」的医生卡死态，必须同源收敛。
- **自洽单测假通过教训（本次返工根因）**：第一版修复在 util 里写 `visit.zt`，但 visit 对象的真实字段是 `jiuZhenZt`（就诊状态），`Number(undefined)=NaN` 使守卫函数走 fallback 返回 true、修复完全无效；而单测用例同样构造 `{zt:0}`——util 与测试共享同一错误字段名会双向自洽、全绿假通过。字段级修复必须先从真实页面/接口报文确认字段名再写 util 与测试，且必须真实页面复验，Jest 全绿≠修复生效。脱敏环境看不到真实标识符时，用 Node 读磁盘上自己的探针脚本（内含真实名）打印 char codes 解码。
- **守卫切换复现配方（写权限守卫类验收必做）**：单患者静态验证通过≠守卫修复完成。同会话先开已接诊患者再切未接诊患者（顶部页签卡纯切换，不写任何接诊数据），重复 3 次，每次断言：激活实例 `editor.readOnly`、route 拦截计数下程序化点 `btnSave` 后保存接口调用数（应 0）、guardDisabled 与 reason。切换后回归 spec 扩至 7/7。

- **四仓三档扩展与超期接诊协同（DFHIS-33555）**：参数【门诊_启用患者病历书写权限控制】档位 `2`（仅按 `guidangbz >= 10` 锁定）、超接诊有效期「接诊」按钮置灰、`StepOfBingLiSxx` 协同与 `btnSave` 异常回写防解锁、跨 `df-web-zhuyuanysz` 病历文书四仓口径见 `dfhis-domain-menzhen/references/dfhis-menzhen-record-write-permission.md`。

## 门诊处方打印慢与重复打印：入口单飞 + joinQueue 队列参数（DFHIS-33088，2026-11-07 代码交付）

宁远人医反馈「门诊打印半天没反应，等一下再点又打两份」。打印弹窗 `cmpYiZhuDyDilog.vue`（入口链见 DFHIS-32664 节）排查口径：

- **双根因**：①统一打印入口 `daYinShuJu` 无单飞守卫，且「西」分支只用 `setTimeout(500)` 复位 `loadingPirnt`——处方打印客户端耗时常超 500ms，按钮复位后即可再点，第二遍整单重打（重复打印）；②西成药 `printXiChengCf`、草药 `printCaoYaoCf` 调共享打印桥时未传 `joinQueue`，走同步直打路径逐张阻塞等回执，是"打印慢"主观感受的来源。别先怀疑后端或现场打印机。
- **正确做法（勿回退）**：入口在 `loadingPirnt` 已开启时直接 `return`（single-flight，防并发二次提交）；两条处方打印调用透传现有 `joinQueue: '加入打印队列'` 入队。共享桥 `df-web-yewugymk` 的 `webView.js` `getChormeFuncParams` 本就支持 `joinQueue`（默认 `''` 不入队），同仓兄弟批量打印入口已有同值用法——前端只透传，不改共享仓/后端/打印模板。
- **验证与边界**：新增 single-flight 用例 4/4，既有门诊打印/处方用例与草药打印预览用例全过，Jest 29/29，Node 18 构建通过；需求隔离 worktree 用 symlink 复用主仓依赖跑定向回归，不装依赖、不改 package/锁文件。`feature-DFHIS-33088` commit `91e119b738212cc2796890d8174fcfa40897c9a3`。真实打印机、壳回执与现场耗时未验证，云效按「代码交付待开发测试」口径回写、状态保持待开发——同类打印链路交付不得写成现场已验收。

## 收费医嘱数量被打印剂量兜底成 1：daYinJl `|| 1` 四入口与发布线核查（DFHIS-33076，2026-11-06）

场景：宁远人医「门诊医生站医嘱中的数量与实际的收费数量不一致」（医嘱数量 15、展开后费用明细数量 1，救护车转运费里程类项目）。真实根因与 DFHIS-33059（0.5 变 1）是同一缺陷模式，不是口径问题。

- **缺陷模式（勿再新增同写法）**：4 个收费费用行初始化入口用 `(dtoYiZhu.daYinJl)?.toDecimalScalePlaces(...) || 1` 回填数量与可退数量——打印剂量 daYinJl 为空（如按里程计费项目）时 `||` 兜底成 1 覆盖业务数量，合法 0 同样被吞。四入口：`src/assets/mixins/mengZhenCommonHelper.js`（约 5741 行，scale(2,4)）、`menZhenBl/components/BLListDrawer/BllistDrawerMixins/model.js`（约 1653 行）、`menZhenBl/mixins/menZhenjiuZhenHelper.js`（约 3501 行）、`mzBingRenLb/mixins/model.js`（约 1580 行）。后端 df-mic-lc-menzhen `processYiZhuFyNew` 仅透传保存，不改数量。
- **正确做法**：数量回填统一走 `menZhenBl/utils/yiZhuQuantity.js` 的 `resolveYiZhuQuantity(yiZhu, fallback=1)`（业务数量字段 → daYinJl → fallback 1；只有 null/undefined/'' 算缺失），回填表达式用 `??` 不用 `||`。修复先例 DFHIS-33059 commit `b0744ca4c`（含 `tests/unit/menZhenBl/yiZhuQuantity.spec.js`）；本次 `feature-DFHIS-33076` commit `49cd5479` 复用同四入口修复并补 15/空打印剂量回归（定向 Jest 6/6）。
- **首轮误判教训（用户打回）**：初判「需求口径不清 needs_clarification」被用户打回（「连续提了好几个问题了」并贴同模式 bug 链接）。遇到「医嘱数量与收费数量不一致」类需求，先全局搜 `daYinJl` + `|| 1` 写法、查同类历史缺陷及其修复提交，再决定是否停在口径澄清。
- **发布线覆盖核查**：`b0744ca4c` 只在 `feature-DFHIS-33059`，`git merge-base --is-ancestor b0744ca4c RC_2.16.1_250514` 不成立——修复没进发布线，同类问题换家医院继续提单。再遇「已修过的 bug 又来一单」，先 `git branch -a --contains <修复提交>` / `merge-base --is-ancestor` 核对修复是否在目标发布线，别当新缺陷从头排查。
- **本地 dev server 灰度挂载入口模式（2026-11-08 补验）**：挂 151 门户灰度时 dev server 要带 `--mode test` 起（`.env.test` 的 `VUE_APP_ISNEW=true` → publicPath `/apps/04/`），qiankun 入口用 `http://localhost:<port>/apps/04/`。裸根 `/` 返回的是未注入脚本的模板 HTML，qiankun 报 `You need to export lifecycle functions in df-web-menzhenysz entry`——该报错是误导：`src/main.js` 的 bootstrap/mount/unmount 一直有导出，问题在 publicPath/入口路径。挂之前先 `curl http://127.0.0.1:<port>/apps/04/` 确认返回含 `/apps/04/js/app.*.js` 的编译 HTML。vue.config.js 默认端口 8022 被其他需求占用时顺延（本次 8023），不杀他人进程。本次运行态验证到「真实页面挂载 + 科室/患者列表」边界：151 无「测试门诊科室」，皮肤科/康复科门诊也无名称含「测试」的患者，真实收费与收费查询回读仍未验证，状态保持待开发、阻塞（命名测试患者/数量 15 或 0.5 且打印剂量为空的医嘱/退费清理方案）已写入云效评论 24130775。

