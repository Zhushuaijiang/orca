---
name: dfhis-bingrenlb-vte-display
description: 开发或排障 DFHIS 病人列表 VTE 显示列（从病历文书提取内容）时使用。覆盖参数【病人列表_VTE显示配置】JSON 结构、来源=2 VTE 系统预留位与 B23 实施契约（riskCode 冻结 high/mid/low、待签/待复评状态词、取最近已审核评估、三处展示同源、fail-empty）、ws_binglijl/mb_mobanxx_v2/ws_binglisjtq 查询链、元素名称占位替换、床位牌 vteXianShi.js、个性化列配置陷阱。来源 DFHIS-32535（2026-09-22 海宁皮革城）；来源=2 对接归属 DFHIS-32963 巩留 VTE 系统（2026-11-02 前期设计，2026-11-10 B23 显示契约冻结）。触发词：VTE、病人列表VTE显示配置、ws_binglisjtq、binglisjtq、病历文书提取、jichumbdm、mb_mobanxx_v2、VTE分级、vteXianShi、fromVteSystem、shouldRequestVte、vteRiskClass、ChuangWeiPai、来源2、DFHIS-32963、B23、riskCode、待签、待复评、出血风险、B23_BACKEND_SOURCE2_CONTRACT、B23VteDisplayDTO、BingLiVteXianShiService、信息栏接线点、病人列表_VTE信息栏_启用、病人列表_VTE入口_启用、PatientInfo.vue、受门项前端壳、J03、J04、J07、C07、D03、D04、evidence-chain、vte-trigger-prompt、INTEGRATION-PENDING、W54、W55、真实验收、vte-entry、f07-assessment、vte-bff、leg-circumference-wiring、vte-w54-152。
---

# 病人列表 VTE 显示（病历文书内容提取）

## 参数

参数【病人列表_VTE显示配置】（gy_canshu，yingyongid=00，默认空串）：

```json
{"来源":"1病历文书/2VTE系统","模版代码":"竖线分隔(基础模版代码)","元素名称":"[VTE分级]-[VTE评分]-[出血情况]"}
```

**参数空 = 不显示 VTE 列且后端不查**。来源=2 是给独立 VTE 系统预留的对接位：前端切片已于 2026-11-10 落地并由总控合并（见下节「前端落点与实现」；`feature-DFHIS-32963` 已推 origin，RC 侧为本地 cherry-pick，推送统一由总控从主检出执行）；bingliku 后端取数、参数开通与 DBA 种子尚未执行，功能整体仍未上线——没有后端配合时排障仍按来源=1 现状。

**来源=2 的归属系统已立项设计（2026-11-02）**：DFHIS-32963【巩留人民医院】VTE 系统。前期设计稿、10 项原材料冲突清单（评分版本混用、提醒等级反向、点击评估即关事件等）和 D01–D03 决策台账在 `/Users/jianzhu/workspace/yunxiao/DFHIS-32963/`（PRD_AND_CODE_ANALYSIS.md + design/）。该系统落地时，本参数来源=2、床位牌与患者头是三处展示对接点；落地前按来源=1 现状排障，不要把来源=2 当已上线能力。床位牌侧另有 `df-web-zhuyuanhsz/src/components/ChuangWeiPai/utils/vteXianShi.js`（同一套参数解析、按住院 ID 合并结果），其来源=2 解析与色档已于 2026-11-10 实现（见下节）。

## 来源=2 实施契约（B23，2026-11-10 冻结草案）

场景：实现或验收病人列表 / 床位牌 / 患者头信息栏的 VTE 系统（来源=2）展示。权威契约在 qc-ai 仓 `artifacts/vte-dev-plan-20261109/wave1/B23_DISPLAY_CONTRACT.md`，配套 `b23_display_param_seed.sql` 与 `B23_DBA_EXECUTION_PACKET.md`（152/199 双环境，未执行）。

- **参数种子复核结论（2026-11-10 W30/W32）**：`b23_display_param_seed.sql` 原默认收敛段（`WHERE ... canshuzhi <> ''`）会清空已配置的来源=1/2 值，不能直接交 DBA 执行。hsz 仓已落 `docs/vte-b23-param-seed-patch.sql`（批次 `B23-PARAM-W32`）与 `docs/vte-b23-param-seed-rollback.sql`（`B23-PARAM-W32-RB`）；**patch A 的 WHERE 仍是多列 OR + 一次 SET 两列，`canshuzhi` 有值而 `queshengzhi` 为空的行仍会被连坐清空，执行前须按 `dfhis-data-change-sql`「参数种子补丁」条改成逐列 UPDATE**。顺序：P1–P5 只读预检 → patch A → 后端来源=2 发布且医院书面确认后 patch B → V1–V8 回读 → 异常走回滚；B 后不得重跑 A。

- **riskCode 枚举冻结为 `high`/`mid`/`low` 三值**：前后端、qc-server、DBA 脚本、文档全链一致；禁止 `medium`/`moderate` 等任何同义变体（巡查实证：mock 用 `medium`、`display.mjs` 兼容 `moderate`，冻结时删冗余映射）；消费方 mock/前端同样**不得给枚举值加沙箱前缀**（实证 2026-11-10 工位 `vte-history-p1` 写成 `QCTEST-RISK-HIGH`，`QCTEST-` 只用于 id 类标识），详见 `dfhis-vte-system`「QCTEST mock 的契约漂移与对齐测试」。`待签`(pending)/`待复评`(due) 是状态词，有独立 CSS class，不占 riskCode 三值域。显示文本取 `risk_level` 原文（高危/中危/低危/量表自定义档名），riskCode 只是内部与传递编码。
- **等级取数**：`visit_id ∈ 请求集合` 且强制 `hospital_id=当前院`；`is_void=0`；已审核=`doctor_signed_at` 非空（F01 双向审核模式启用时还须 `nurse_signed_at` 非空，读模式配置不写死）；按 `max(assess_time)` 取一行，同刻 `scale_type=1` 优先。存在未审核更新时显示 `待签` 而非其等级（未审核等级不得外泄）；无任何未作废评估 → 空串，不显示"未评估"。
- **出血风险**：同过滤条件下 `scale_type=2` 最近一行，只出 高危/非高危/待确认 三值（L02 Surgery 唯一判定入口）。
- **参数 fail-closed**：空串 / 坏 JSON / 非 object / 来源前缀非 1、2 → 不显示列且后端零查询；来源=2 忽略 `模版代码`（键保留仅为兼容旧解析器）。未上线前**不得预置来源=2 参数值**。
- **异常 fail-empty**：查询失败/超时 → 整格空串，不重试、不降级回来源=1、不阻塞病人列表加载（对齐来源=1 `BingLiJlDslRepositoryImpl.java:672` 的 warn 先例）。
- **三处一致 + 色带**：病人列表列 / 床位牌 / 信息栏（含门户入口）共用同一取数与渲染实现，等级文本与色带 class 逐字一致，禁止各造第二套。色带 high 红 `#F56C6C`、mid 橙 `#E6A23C`、low 蓝 `#409EFF`（契约声明的色带；hsz 现网既有三档色值与之不同，见下节「前端落点与实现」）；同格 VTE+出血取更高档；事件 `alert_level` 不进显示列。
- **占位词**（来源=2）：`[VTE等级]` `[VTE评分]` `[出血风险]` `[评估时间]` `[复评状态]`；无值占位替换为空串、整格不留残缺占位符。
- **上线边界**：代码分支、参数开通、DBA 执行、双环境回读各为独立门禁；DBA 回执未回收前来源=2 不得宣称可用。

- **后端取数契约**：`B23_BACKEND_SOURCE2_CONTRACT.md`（2026-11-10 W17-1）给出 bingliku 挂点：`BingLiVteXianShiService`/`Formatter`/`Assembler`/`Repository`/`Controller`；来源=1 查询链 `ws_binglijl` + `mb_mobanxx_v2` + `ws_binglisjtq` 不变；来源=2 新增接口与 `B23VteDisplayDTO`；riskCode 严格冻结，查询失败 fail-empty，不降级回来源=1。

## 前端落点与实现（B23 来源=2 切片，2026-11-10 已交付：feature 分支 + RC cherry-pick）

场景：改病人列表/床位牌的 VTE 列解析、注入、色档或补测试。落点在 **df-web-zhuyuanhsz**（不是 ysz）——`bingRenLieBiao?configForm=ysz` 只是医生站模式参数，页面宿主仓仍是 hsz；工作树 `/Users/jianzhu/orca/workspaces/df-web-zhuyuanhsz/b23-display-p1`。**交付终态（2026-11-10）**：工位分支已切到 `feature-DFHIS-32963`，B23 两提交 `1cafe11c`/`1cee3f42`（rebase 后形态）由总控合并——df-web-vte 集成线快进并已推 origin（`feature-DFHIS-32963`），`RC_2.16.1_250514` 本地 cherry-pick 为 `0e4bc0a4`/`c71ff99e`（四文件与验收版逐字节一致，`git patch-id` 等价）。worktree 内 push 会 SSH 失败，推送统一由总控从主检出执行；判断是否已交付看分支/RC 实际 tip，不要用本文件的历史 pin（如 `b20bcee`）当现状，RC 是否已推送以远端分支回读为准。

- **纯函数**全在 `src/components/ChuangWeiPai/utils/vteXianShi.js`：`parseVteXianShiConfig`（新增 `fromVteSystem`，`来源` 前缀 `2`）、`shouldShowVteColumn`、`shouldRequestVte`、`collectBingRenZyIds`、`mergeVteXianShi`（递归 children，空串不覆盖原值）、`buildVteColumn`/`insertVteColumn`（插在 `biaoQian` 后一位，无该列则末尾）、`vteRiskClass`。
- **取数在 `ChuangWeiPai/index.vue`**：`getVteXianShiByBingRenZyIdList`（`@/apis/lc-bingliku`）一次批量拿全表显示文本，须等参数 `canShuReady` 后再 `fillVteXianShi`，否则首屏列空。来源=1/2 复用同一批量口（B23 §2.2 首选通道），所以 `shouldRequestVte` 对来源=2 由 false 翻转为 true——设计内语义变更，不是回归，别按老断言"来源=2 不请求"回改。
- **前端不解析 riskCode**：后端按契约把等级/评分/出血/时间/复评状态拼成显示串，前端只按文本子串取色，riskCode 冻结只发生在服务端与 DBA 侧。
- **色档判定顺序即契约**：`待签` 最先判（`待签-高危` → pending，未审核等级不外泄）→ `高`→`中`→`低` 子串 → `待复评` 最后（`中危-待复评` → mid，取更高档）。副作用：**「非高危」含「高」会命中红档**，是既有子串匹配属性；要修只能由数据层换词或前端加白名单，别在 `vteRiskClass` 里悄悄改顺序。
- **色值实际与契约文字不一致**：契约写 high 红 `#F56C6C`/mid 橙 `#E6A23C`/low 蓝 `#409EFF`，但 hsz 现网 CSS 是 high `#c10002`、mid `#1a7f37`（绿）、low `#1d4ed8`；本次只加 `--pending` 灰 `#909399`、`--due` 灰字灰底 `#f4f4f5` + 橙描边 `#E6A23C`，不动既有三档（改了会连带改来源=1 现网观感）。要按契约统一配色属独立需求，先与总工确认。
- **测试入口**：`node tests/ChuangWeiPai/vteXianShi.test.js` 零依赖直跑（含对 `index.vue`/表格组件的静态字符串断言）；jest 定向 `tests/unit/vteXianShiSource2.spec.js`。**两条命令分开跑**：`ChuangWeiPai` 脚本在 jest `testMatch` 之外，合并传给 `test:unit` 只跑 spec 却仍打印两路径（以 `Test Suites: N total` 核对）。工位无 `node_modules` 时的只读跑法见 `dfhis-frontend-unit-test-guide`「例外仓：df-web-zhuyuanhsz」节。基线坑：老断言 `columns[2]` 自 `9475a0a3`（插入锚点 `zeRenHsXm`→`biaoQian`）起基线即红，正确口径是「有 `biaoQian` 插其后、无则末尾」（用例已勘误为 `columns[3]` + biaoQian 用例），别当成本次回归。
- **宿主落点实查（2026-11-10 W15-4）**：`df-web-zhuyuanysz` 全仓 grep `vteXianShi/VTE` 零命中、无独立患者信息栏组件——病人头由 `df-web-main/portal/view/patient-info.vue` 承载，B23 §3 #4/#5 应合并为「主壳宿主一处实现」，不要在 sz 新造第二套；`df-web-main` 的 VTE 代码仅在 `origin/feature-DFHIS-32963`，本地 release 检出开工前先 fetch/切分支。
- **归属裁定补充（2026-11-10，覆盖上句的落点判断）**：B23 §3 #4 患者信息栏组件以 **df-web-vte** 为家（`src/components/VtePatientInfoBar.vue` + `vte-info-bar.mjs`，props 驱动），**宿主挂载点待 D01 裁决**，hsz/sz 都不新造第二套，主壳病人头接入属另一片。组件契约与纯函数口径见 `dfhis-vte-system`「B23 #4 患者信息栏组件与跨仓归属判定」节。
- **信息栏与患者头入口参数分工（2026-11-10 W37 落点；2026-11-27 源码核实修订）**：落点 hsz `src/components/ChuangWeiPai/components/PatientInfo.vue`。~~旧口径：信息栏读【病人列表_VTE信息栏_启用】~~——实查现行源码 `PatientInfo.vue:88-90,131-156,378`，**信息栏已改为复用页面级【`病人列表_VTE显示配置`】**（`vteInfoBarEnabled`，不再另设独立开关，【`病人列表_VTE信息栏_启用`】仅在冷启动 SQL `02b` 中作为历史兼容保留位）；`PatientInfo.vue` 在 `created` 里通过 `config/getCanShuList([{yingYongId, canShuId}])` 自取的实际开关是【**`病人列表_VTE入口_启用`**】（`VTE_ENTRY_CAN_SHU_ID`，默认不配=关闭，`'1'` 才渲染患者头「VTE 评估」入口按钮 `vteEntryEnabled`；`index.vue` 的 `canShuMap` / `Main.vue` `provide` 的 `main.canShu` 不含该开关，store 按 `yingYongId+canShuId` 缓存）。新医院正式开通时需同时确认【`病人列表_VTE显示配置`】与【`病人列表_VTE入口_启用`】两项并清 Redis `GONGYONG:CANSHUXX:*`（见 `dfhis-canshu-getlist-cache`），4 项前瞻壳开关（`EMR解析`/`CPOE推荐`/`签名文书`/`强制评估提示`）正式医院保持关闭。信息栏开启后文本取 `data.vteXianShi`、class 由 `vteRiskClass` 返回、空文本不渲染，与列表列/床位牌同源；组件内不要写 `vte-xian-shi` 字面量、不要定义颜色样式，否则单一来源扫描会把 PatientInfo 记成第二套色带。D-1 拍板后把该占位块换成 df-web-vte `VtePatientInfoBar`，开关保留。
- **同源守卫有两份，接线时必须同改**：`tests/unit/vteXianShiSource2.spec.js` 的 W24 守卫与零依赖 `tests/ChuangWeiPai/vteXianShi.test.js` 的 W24 守卫都断言 PatientInfo 不含 VTE 字段；接线后只改 Jest 那份会让 Node 脚本红、Jest 仍绿（Node 脚本不在 `testMatch`），所以「Jest 27/27」不能证明 VTE 回归全绿。交付前定向 spec 与 `node tests/ChuangWeiPai/vteXianShi.test.js` 两条都要跑，并核对两份守卫断言口径一致。Node 测试常不在派单写集内，改它要在回执里显式声明写集偏差（只改守卫断言、不动产品代码）。
- **验收基线**：以上测试与 lint 的仓级存量失败口径见 `dfhis-frontend-unit-test-guide` 的「例外仓：df-web-zhuyuanhsz」小节；列缓存与参数开通门禁见本文「页面与陷阱」「上线边界」。

## 受门项前端壳（J03/J04/J07/C07/D03/D04，2026-11-10 W48/W49）

场景：CSV 台账里仍标「待开发/受门」的 VTE 前端项，门（W16 E1/E2、X03、L04、D12）未开，但本波要先交可评审的壳。下一波仍在同一形态上续做，别另起风格。

- **统一形态**：纯 `.mjs`（参数门 `trim() === '1'` 默认关、状态机 `disabled/pending/received/rendered/failed`、空数据 `empty:true, display:''`、`INTEGRATION-PENDING = true`、`nextState` 只认 RECEIVE/RENDER/FAIL/RESET）+ 薄 `.vue`（`v-if` 渲染，点击只 `$emit` 带 `pending:true` 的事件，不跳转、不发 `$busMain`）。锚点 `utils/emr-nlp-shell.mjs`、`utils/cpoe-recommend-shell.mjs`、`utils/sign-document-shell.mjs`（J03/J04/J07）、`utils/evidence-chain.mjs`（C07，12 要素缺失即 fail-empty，回跳要「授权 + 目标」双条件才渲染）、`utils/vte-trigger-prompt.mjs`（D03 六节点 24h / D04 五动作 `blocked=false`）。
- **参数命名同族**：`病人列表_VTE<能力>_启用`（EMR解析 / CPOE推荐 / 签名文书 / 强制评估提示），与既有 `病人列表_VTE信息栏_启用`、`病人列表_VTE入口_启用` 一致；新增即默认关，`'1'` 才开。
- **壳不接宿主**：只交 utils + 组件，建议挂载点写进 `docs/VTE_HSZ_DELIVERY_GUIDE.md`（护理记录单 `index.vue` 顶部工具条、床位牌 NormalBed 页脚徽标旁），等裁决再接线——既不碰床位牌/腿围既有逻辑，也避免不可测的页面改动。
- **接线落点必须可测**：本仓病人列表 `index.vue` 在 Jest 里 import 会撞 vue-jest→buble 模板编译 `SyntaxError`（既有问题，非本次引入）。A08 入口先落 `index.vue`、测不了后 `git checkout` 回退改到 `PatientInfo.vue` 才通过；新入口优先放可导入的子组件。
- **派单举例与 CSV 冲突时以 CSV 为准**：W48 任务书举例「PESI 打印/病程同步/报告回传」与 CSV 第 113/114/117 行（EMR NLP / CPOE 推荐 / CA 签名）不符，壳按 CSV 原文做，并在文档与回执显式声明差异，不按举例猜语义。

## W54/W55 护理摘要、三入口与 152 真实验收（2026-11-11）

场景：续做 hsz 侧 F07 护理摘要、J06 腿围、A08/X02 三入口、H12 Dashboard 或 B23 真实环境验收。本切片落在 `feature-DFHIS-32963` 提交 `5ef6bcef`；这只是历史锚点，续接先回读当前分支与文件，别另造一套接口。

- **文件地图**：`src/components/ChuangWeiPai/utils/vte-entry.js` 负责 X02 九字段上下文、`patientKey=zy_<住院次>` 与 `openPatientTab` payload；只有 `ready` 才发事件，缺 `patient_id/encounter_no/operator_id/operator_role/caller_service/trace_id` 要登记缺失，绝不拿 `patientKey` 顶替。`f07-assessment.mjs` 只做落地摘要的归一、revision 去重/撤回与展示卡；hsz 是**接收端**，浏览器不得 POST `/lc-vte/f07/assessment-result`，也不得二次评分。`vte-bff.mjs` 冻结 `GET /lc-vte/nursing/summary`、`GET /lc-vte/metrics/h12`，本切片 `VTE_BFF_DEPLOYED=false`，未部署/请求失败一律 fail-closed。`leg-circumference-wiring.mjs` 组 J06 `saveHuLiJlNew` 写入与 `getHuLiJlByConditions` 回读，单位 cm、数值进 `shuZhi1`、`ziFuZhi1=null`。接线点在 `PatientInfo.vue` 与 `VteDashboard.vue`，测试锚点 `tests/unit/vteW54Wiring.spec.js`。
- **SFC 面向的 util 用 `.js`**：`vte-entry` 从 `.mjs` 改名为 `.js`，因为 `.vue` import `.mjs` 会让既有 Jest 转换链失败；嵌套 `.mjs` 的 vm 加载法见 `dfhis-frontend-unit-test-guide`。
- **参数开通不是 hsz 页面内可完成的动作**：本仓只见 `/gy-jichufw/canShuXxWh/getList`、`getCanShuZhi` 读链，未见【病人列表_VTE信息栏_启用】等参数的写入口；写入归主数据/服务端/DBA。无权限或无路由时向总控升级，不伪造开通、不擅自执行 SQL。参数关闭时目标接口零调用只能证明 **fail-closed**，不能证明列、信息栏或入口已验收。
- **152 E2E 锚点**：`tests/e2e/vte-w54-152.cjs`，门户 `192.168.1.152:8015`，登录后选病区护士站与综合外一病区；登录函数优先复用 `dfhis-e2e-reuse`，口令只在本进程读取 `~/.dfhis-e2e-env`，依赖可借兄弟工位 `playwright-core` + 系统 Chrome。结果与最小截图放 `artifacts/w54-e2e/`（`artifacts/` 必须 gitignore），患者截图不入库。
- **B23/A08 只认精确锚点**：单元格须落在 `vteXianShi` dataField 或目标列内，色档只认 `vte-xian-shi--high/mid/low/pending/due`，信息栏认 `[data-testid="vte-info-bar"]`；禁止用页面包含「VTE」判 PASS（首轮曾误中跌倒徽标「VTE0人」）。无业务数据就写「接口已调用、0 行」，不把空数据写成显示通过；通用假阳性规则已同步到 `dfhis-e2e-reuse`。
- **诚实终态优先于旧文档数字**：本会话末真实结果是 PARTIAL——参数关闭下 fail-closed 已证实，B23 精确 locator 因未开通而无真实显示证据，F07/H12 为 INTEGRATION-PENDING。交付指南若仍写首轮「8/8 PASS」，那是已被推翻的旧结果，复验前不得引用为验收证据。
- **总控代收提交时保持写集边界**：派单明确「coordinator path-scoped commit」时，worker 只改白名单文件并留下工作树，不裸 commit、不 push；回执列文件、Jest/lint/build/E2E 证据及未闭环字段。若 `git status` 突然只剩少数文件，先查 `git log` 与磁盘文件确认总控已收，不重复提交，也不把他人改动卷入。

## 查询链

1. `ws_binglijl A join mb_mobanxx_v2 B on A.mobanid=B.MOBANID`，条件 `(B.jichumbdm in 模版 or A.mobandm in 模版) and bingrenzyid=?`，取 jilusj 最大且未作废/未暂存。
2. 再按 binglijlid 查 `ws_binglisjtq`（文书元素提取表，DFHIS-32534 建）——**该表未被写入则列为空**，属数据侧前置条件。
3. 按 `元素名称` 占位（如 `[VTE分级]`）从提取表替换拼接。

## 页面与陷阱

- 前端 df-web-zhuyuanhsz `/bingRenLieBiao`（护士站/医生站共用）；后端 df-mic-bingliku。
- 个性化列配置有缓存：需勾选/重置列才能看到新列，交付评论要写明。
- 该仓 yarn.lock 与 registry 不一致致 `--frozen-lockfile` 失败（未改 lock，构建绕过）。

## 关联技能

- VTE 系统本体（DFHIS-32963）技术选型/脚手架/跨系统嵌入协议：`dfhis-vte-system`
- 同一 `/bingRenLieBiao` 的母婴床位牌标识、配置位置与底部筛选数据边界：`dfhis-maternal-infant-bed-markers`。
- 病历文书签名/文书域：`dfhis-wenshu-signature-dialog`；环境构建坑：`dfhis-company-environment`。
- 同目录 `ChuangWeiPai/utils/funcs.js` 的空床双击守卫与「病人列表按科室病区」空列表判定：`dfhis-pishisy-bed-patient-list`。
- 同组件 `ChuangWeiPai/children/ZaiYuanBrTable.vue` 主/子表姓名列拼音码（`shuRuMa1`）排序与遗留 `pingYingPaiXu` 陷阱：`dfhis-menzhenysz-frontend-map`（「门诊/病区医生站病人列表姓名拼音码排序与 df-dx-table 列排序口径」节）。
