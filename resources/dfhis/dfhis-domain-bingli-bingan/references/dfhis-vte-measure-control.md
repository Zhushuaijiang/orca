# VTE 评估工作台「预防措施」控制：分层拦截、理由必填、禁忌警示与抗凝同意书自动生成

> 来源：DFHIS-33444（2026-12-05，客户名含「医共体」，实为经典云 HIS 病区医生站 VTE 模块，不走 YGT 平台）。
> 交付状态（2026-12-06 评审回填，记录至 2026-12-05 18:36 云效闭环）：四仓 `feature-DFHIS-33444`（基线 `origin/RC_2.16.1_250514`）已推送；门下省 L2 终审第 1 轮封驳 9 项（5 P0 + 3 P1 + 1 P2），已在 `df-web-vte` / `df-bff-binglizk` / `df-mic-yiliaogl` 返修并压单 commit 强推，**第 2 轮复审已【准予放行】（2026-12-05 18:36，9 项全闭合）**（`df-web-zhuyuanysz` 与 SQL 第 1 轮已过审）；云效已正式闭环并只读回读：评论单条、状态 `开发测试`、负责人兼唯一参与人为临床组开发麻利旺，「服务端变更」「客户端变更」写四仓 `feature-DFHIS-33444`，「数据变更」内联纯 PG SQL（与 `sql/DFHIS-33444.sql` 一致，无附件）；尚未合入 15.3/SP 线。`runtime_ui: not_verified`——页面点击、落库、CA 弹窗链路均未在测试环境执行。
> 证据等级：降级线索（评审时无 transcript），依据工单目录 `CONTINUITY.md`、`menxia-handoff-summary.md`、`delivery-comment.txt`、`menxia-handoff-round2.md` 自述；口径 1~5 与草稿回执四坑未读四仓 diff、未执行测试；「L2 第 1 轮封驳后的口径修订」的函数名与分支已在交付工作树 `DFHIS-33444/code/<仓>` 检索核对，单测通过数为会话自述、评审未复跑。规则编号 2.1/2.2/2.3 与确认项 D-001~D-005 均出自同一来源，动代码前回读 `PRD_AND_CODE_ANALYSIS.md` 核对。

## 涉及仓库与落点

| 仓库 | 主要落点 |
|---|---|
| `df-mic-yiliaogl` | `VteWorkbenchWriteService.java`（分层校验、不采取措施软作废、强校验事务闭环）、`VteMeasureControlValidator`、`JpaVteWorkbenchWriteRepository#findTemplate`（投影补 `leixing` 列）；回归 `VteWorkbenchMeasureControlTest.java` |
| `df-bff-binglizk` | VTE 工作台草稿/文书服务与医嘱字典客户端；回归 `VteWorkbenchDraftTest`、`VteWorkbenchDocumentServiceTest`、`VteOrderItemDictClientTest` |
| `df-web-vte` | `PreventionZone.vue`、`AssessmentDraftPanel.vue`、`AssessmentTabs.vue`、`Workbench.vue`、`src/adapters/workbench-draft.mjs`、`workbench.bff.mjs`、`scoring.mjs`、`draft-form.mjs`、配置维护页；回归 `vte-measure-control-ui.test.mjs`、`vte-measure-control-scoring.test.mjs` |
| `df-web-zhuyuanysz` | VTE 文本医嘱导入住院医嘱开立；回归 `tests/vteWorkspaceAction.test.mjs` 等 `tests/vte*.test.mjs` |

`df-his-api`、`df-mic-lc-zhuyuan`、`df-mic-bingliku` 零改动（未动跨服务 Feign 契约）。

## 口径 1：拦截分层（D-001）

- **场景**：预防措施的合规校验放在哪一步执行。
- **错误做法**：顶部评估量表保存时就强拦，或保存时覆盖已有预防措施与决策。
- **正确做法**：①顶部评估量表保存不强拦，且保留已有预防措施与决策；②底部预防措施保存与「同步至医嘱」在前后端同一事务内强校验规则 2.1/2.2/2.3；③医生站顶栏「VTE 签名」是最终总关门，强拦截并聚焦到预防措施区（不拦护士审核）；④选「不采取措施」时显式软作废原 `vte_huanzheyufangcs` 有效记录；⑤同节点切到未评估 Tab 时回退 `currentRevision`，措施回显不丢。

## 口径 2：规则 2.1「不采取措施理由」的必填范围（D-002）

- **正确做法**：仅当 VTE 风险模块（`vte_pingfenmb.leixing = 1`）为中/高危（含极高危，`riskCode ∈ {mid, high}`）时，`bucaiqucsly` 必填；低危/极低危（`low`）或没有 VTE 模块时选填。
- **错误做法**：把出血/Wells/PESI 的高危混进 2.1 判定。
- 后端判定依赖模板类型，`findTemplate` 的投影必须带 `leixing` 列（本次补上）。

## 口径 3：禁忌交互由置灰硬锁改为「警示 + 理由」（D-004）

- **错误做法**：命中出血高危/溶栓禁忌/药物禁忌即 `DRAFT_CONTRA_LOCKED`、`measureLockState` 给 `disabled: true`，医生无法勾选措施。
- **正确做法**：`warned: true, disabled: false`——给警示提示、允许勾选、强制填理由。
  - 规则 2.2：出血高危 **OR** 溶栓禁忌 **OR** 药物禁忌，且勾选了药物措施 → `yaowuyfly` 必填（OR 语义与需求原文一致，不要写成 AND）。
  - 规则 2.3：机械禁忌且勾选了机械措施 → `jixiecsly` 必填。

## 口径 4：抗凝知情同意书自动生成与签名前幂等兜底（D-003）

- **场景**：医生保存了含药物措施的预防措施后点「VTE 签名」。
- **错误做法**：生成目标不锁定（可能误触发 `THROMBOLYSIS`）；签名时不兜底导致同意书缺席；生成中反复重试；兜底晚于批量读同意书。
- **正确做法**：
  1. 目标严格锁定 `object_code = 'PREVENTION'`；保存含药物措施后自动触发，签名前再做一次幂等兜底。
  2. 同患者同评估共享在途 Promise 锁 `${encounterId}::${assessmentId}::PREVENTION`；状态 `BOUND` 静默跳过，`GENERATING` 只等 800ms 回读一次，防止重试风暴。
  3. 请求失败或视图态不是 `BOUND` → 中止签名（不弹 CA），单独弹出同意书处理窗。
  4. 兜底执行时机严格早于 `readBatchConsents`，否则新生成的同意书进不了批量签名。

## 口径 5：预防措施一对多医嘱配置与文本医嘱（D-005）

- **场景**：一个预防措施要对应多条医嘱，其中可以有自由文本医嘱，并一键同步到住院医嘱开立。
- **数据变更**（`df_yiliaogl`）：
  - `vte_huanzhepgjl`：新增 `shifoucqcs`、`bucaiqucsly`、`yaowuyfly`、`jixiecsly` 及检查约束；
  - `vte_yufangcsfl` 新增 `cuoshilx`、`vte_jinjifl` 新增 `jinjilx`，均幂等回填；
  - `vte_yufangcsdyyz`：放宽 `ck_vte_yufangcsdyyz_fl` 新增分类 `WENBEN`，新增正文列 `yizhuneirong varchar(500)`。
- **文本医嘱的项目标识**：`yizhuxmid` 写 `TXT_<sha256 前 16 位>`（兼容既有视图与唯一索引），不要硬编目录项目 id。
- **配置维护页**随需求修掉的既有问题：行键 `WeakMap`、旧驼峰字段 `yiZhuFenLei`/`yiZhuXmId` 归一化、保留草稿 `orders`、去重、禁用频次 `allow-create`。
- **住院医生站导入参数口径**：`daYinJl='1'`、`yiZhuXmId=''`（文本医嘱无目录项目）、频次兜底 `ONCE` 或首个 `PINCILX=2` 的字典项、回执同时对账来源 12 与 47。

## 草稿回执与可写判定的四个坑（门下省阶段二评审 §6.1）

- `mapDraftReceipt(value, { assessmentKind })`：`MEASURES` 类草稿的 `huanZhePgMbId` 允许为 `null`（措施不绑定评分模板），不能沿用量表草稿的非空校验。
- `AssessmentDraftPanel.vue` 的 `readBack` / `saveMeasures`：绝不以 `null` 调 `getRevision`，回退到 `readbackModuleId` 或 `listTimeline`。
- `assertDraftWritable` 对 `MEASURES` 按 `measureReadonly` 判定可写（允许仅出血已签时继续编辑措施）；`saveDraft` 对 `MEASURES` 不挂 `bingLiJlId`。
- 多仓交付统一用 `feature-DFHIS-<单号>`，提交说明写精确的云效工作项链接。

## 验证基线与已知红项

- `df-mic-yiliaogl`（Zulu 8 + Gradle 6.8.3）：定向 `vteworkbench.*` + `VteConfigServiceTest` + `VteConfigSqlTest` 487/487。基线既有红项 `VteConfigSqlExecutionTest.scaleItemList_executesAndReturnsRows`（H2 缺 `VTE_PZBB` 表），与本需求无关。
- `df-bff-binglizk`（JDK 11 + Gradle 6.8.3）：`com.df.cbhis.binglizk.vte.*` 337/338。基线既有红项 `VteWorkbenchForwardServiceEventSyncTest:204`（来自 RC `7aba446`）。
- `df-web-vte`（Node 22）：`npm test` 945/945、`npm run lint` 0 错 0 警、`npm run format:check` 通过、`npm run build`（`vte` + `sdk`）通过。
- `df-web-zhuyuanysz`：隔离工位的 `node_modules` 软链若指向主仓另一条发布线（本次为 `release_2.15.3_hnxx_260122`），Vue 小版本锁不一致，全量 webpack 打包会被 `vue.runtime.esm.js` 版本检查拦住。改用 `node --test tests/vte*.test.mjs`（含 Babel AST + Vue 模板编译校验）与 `ui-spec-review --changed-only` 做本地门禁，完整 dist 交 Jenkins 按 RC 依赖构建确认。
- SQL 发布拦截门禁：`check_data_change.py --file <sql> --json` → `ok: true, problemCount: 0`。
- 第 2 轮返修后复跑（会话自述，基线红项未复跑）：`df-mic-yiliaogl` 目标单测 489/489；`df-bff-binglizk` 的 `VteWorkbenchDraftTest` / `VteWorkbenchDocumentServiceTest` / `VteOrderItemDictClientTest` 98/98；`df-web-vte` `npm test` 953/953，`ui-spec-review --changed-only` 对 `PreventionZone.vue` 0 违规。

## 评审返工与收口方式（过程经验只在此留指针）

- 分段流水线共 11 段：7 段 `stage=ready`（GLM-5.4 编码 + Kimi 3.1 Pro R1/R2），R1/R2 合计 11 次 `fix`，集中在两类测试写法，见 `his-deliver`「评审返工的两类高频写法」。
- 其余段（工作台核心、草稿、写入服务、UI 分区/外壳）编码路由连续失败（思考超预算、900s/1200s 超时、`finish=length`），最后按老板授权「快速直收」收口，见 `his-deliver` 同节的「快速直收」。

## L2 第 1 轮封驳后的口径修订（2026-12-05 返修，第 2 轮复审已放行）

门下省 L2 终审第 1 轮封驳 9 项（5 P0 + 3 P1 + 1 P2）：`df-web-zhuyuanysz` 与 SQL 过审，其余三仓返修后压单 commit 强推。每条写「初版错在哪 → 现在的口径」。

**第 2 轮复审结论（2026-12-05 18:36）**：【准予放行】，9 项全闭合，口径未再改，以下即交付口径。冻结远端 SHA（单 commit，提交说明为云效工作项 URL）：`df-mic-yiliaogl` `d965f2db02ae`、`df-bff-binglizk` `7dbfc00e1a87`、`df-web-vte` `2530546bb706`、`df-web-zhuyuanysz` `9c15f72f1399`。复跑证据（会话自述，评审未复跑）：`df-mic-yiliaogl` 489/489、`df-bff-binglizk` 98/98、`df-web-vte` 953/953 且 lint / format / build 通过；SQL 门禁 exit 0。`runtime_ui` 仍 `not_verified`。

**这 9 项的共性（L2 终审会抓的三类写法，下次直收前自查）**：

- 隐式依赖组件内旧状态、缺省即放行、返回契约不一（P0-1 ~ P0-5、P1-1）：保存目标不显式传、编辑器不声明「不更新哪块」、签名角色或状态缺失当已签、未识别编码兜底归最高危类、落库为空仍放行签名。写法：目标与范围一律显式入参，缺失一律 fail-closed，归类用白名单。
- 模糊匹配判类型（P1-2、P0-4）：短编码子串扫描会把 `HEART_FAILURE` 判成溶栓禁忌。写法：语义列优先，回退只匹配完整词或边界 token。
- 校验读的不是实时态（P1-3、P2-1）：已保存的量表结果覆盖不了医生刚改的值，异步回读会冲掉未保存输入。写法：风险与校验取 live 值、文书与签名事实取已保存值，脏态下 watcher 不写本地输入。直收改动送审前的通用自查清单在 `his-deliver`「快速直收」条，此处只留 VTE 口径。

- **量表/禁忌草稿不碰措施子域（P0-1，`AssessmentTabs.vue`、`draft-form.mjs`）**
  - 错误做法：`SCALE` / `CONTRAINDICATIONS` 草稿编辑器不显式声明「本次不更新措施」，`handleDraftDirty` / `flushPendingEdits` 误清 `pendingMeasures`；只改措施时被误报 `OTHER_SCALE_PENDING`。
  - 正确做法：这两类 `draftEditor` 一律显式传 `includeMeasureDecision: false, enforceMeasureControl: false`；`pendingMeasures` 为真时 `currentRevision` watcher 保留未保存措施；`inspectDraftReadback` 在 `includeMeasureDecision === false` 时跳过措施行核对；仅措施脏时直接走 `saveMeasuresOnly` / `handleMeasureSave`。
- **措施保存的目标取本轮回执（P0-2，`AssessmentTabs.vue` / `Workbench.vue` / `AssessmentDraftPanel.vue`）**
  - 错误做法：`saveMeasuresOnly` 不带目标，落到组件里的旧 `lastSavedAssessmentId`；同一轮「已有旧评估 + 新建评估 + 改量表与措施 + 签名」时措施写进旧评估单。
  - 正确做法：`saveMeasuresOnly({ targetAssessmentId, readbackModuleId, enforceMeasureControl })`，目标依次取显式入参、`flushed.result.data`、旧值；`handleSign` 透传刚落库的 `huanZhePgJlId` / `huanZhePgMbId`；`AssessmentDraftPanel` 以 `readbackAssessmentId` 核对模块归属，明确归属目标评估才调 `getRevision`，否则回退 `listTimeline`。
- **仅护士签名不锁措施区（P0-3，`df-bff-binglizk` `VteWorkbenchDocumentService.isModuleDoctorSigned`）**
  - 错误做法：绑定文书回读到 `STATE_SIGNED` 即当作医生已签，护士 CA 签名后医生的措施区被锁。
  - 正确做法：`isOnlyNurseSigned(signature)`（签名事实数组非空且每条 `actorRole = "nurse"`）且 `doctorSignedAt` 为空 → 不锁；含医生签名或角色缺失保持 fail-closed，状态未知仍抛 `VTE_WORKBENCH_SIGNATURE_UNKNOWN`。节点锁定口径：任一 VTE 风险模块已医生签名，或有效模块非空且全部已医生签名；仅出血已签而 VTE 未签、仅护士签名均不锁。
- **量表归类用白名单，未知归 `OTHER`（P0-4，`df-mic-yiliaogl` `VteMeasureControlValidator.scaleCategory`）**
  - 错误做法：未识别的模板编码兜底归 `VTE`，出血或自定义量表的高危混进规则 2.1 的「中高危必填理由」。
  - 正确做法：`BLEEDING`（含 `IMPROVE` / `HAS_BLED` / `HASBLED` / `CHUXUE`）、`CONTRA`、`WELLS`、`PESI`、`VTE`（仅 `CAPRINI` / `PADUA` / `QUEENSLAND`）逐项白名单，其余返回 `OTHER`；Mic、BFF、前端同口径。
- **历史未表态记录签名前先落库（P0-5，`Workbench.vue` `handleSign`）**
  - 错误做法：历史记录 `shifoucqcs` 为 `NULL` 但已有已选措施，前端按「采取措施」回显后直接签名，决策始终没落库。
  - 正确做法：`validateMeasureControl` 通过后，若落库决策为空、节点含 VTE 模块且前端有效决策为 `0/1`，先 `saveMeasuresOnly({ enforceMeasureControl: true })` 写入 `shifoucqcs` 并刷新，再进入签名。
- **同意书在途锁统一返回契约（P1-1，`Workbench.vue`）**
  - 错误做法：`handleConsentGenerate` 与 `ensureAnticoagConsentGenerated` 共用 `_consentGenerateInFlight` 却返回不同形态，手动弹窗生成失败（视图态不是 `BOUND`）时自动兜底仍放行签名。
  - 正确做法：两处统一返回 `{ ok, state, generated, view, reason }`，仅 `view?.state === 'BOUND'` 为 `ok: true`，其余一律阻断签名。
- **语义列优先，禁止短编码子串兜底（P1-2，`VteMeasureControlValidator.java` / `scoring.mjs` / `draft-form.mjs`）**
  - 错误做法：先对 `item_code` 扫 2 字符子串（`RT` / `YW` / `JX`）判禁忌类型，`HEART_FAILURE`、`AORTIC_*` 被误判为溶栓禁忌。
  - 正确做法：`cuoshilx` / `jinjilx` 非空即早返回（保留 `linkedIdsHit` / `linked_contra_codes` 的明确关联）；语义列为空才回退分类编码或中文分类名，且只匹配完整词或边界 token。
- **理由框常驻与脏态门控（P1-3，`PreventionZone.vue`）**
  - 错误做法：理由框只在命中条件时渲染；`measures` / `restoredSelection` 等 watcher 在异步回读时覆盖医生未保存的措施与理由。
  - 正确做法：`decisionFlag !== 0` 时机械/药物列底理由框常驻（命中才标必填，切 `0` 隐藏并清空）；`dirty` prop 绑定 `pendingMeasures`，脏态下回读 watcher 不写本地输入。
- **出血高危的实时态认同量表值（P2-1，`scoring.mjs` `bleedingHigh`）**
  - 错误做法：只读已保存的 `moduleResults`，出血高危改成低危后药物理由仍被标必填。
  - 正确做法：按 `scaleKey` 用 `liveScaleResults` 覆盖 `moduleResults`，与 `vteRiskByScale` 同口径。与 [dfhis-vte-workbench-score-authority](dfhis-vte-workbench-score-authority.md) 不矛盾：风险与校验取 live，文书绑定与签名事实取已保存值。

## 发版参考

- 2026-12-05 核对：4 仓 `origin/RC_2.16.1_250514` 与 `origin/release_2.15.3_250515` 的 VTE 相关文件 0 差异，回合到 15.3 线时预期无冲突（仍须按 `his-release-merge` 做 cherry-pick 只读预检）。

## 关联

- 同一工作台的评分权、多量表节点、模块签名隔离、同意书排序：[dfhis-vte-workbench-score-authority](dfhis-vte-workbench-score-authority.md)。
- 住院医嘱开立侧的改动铁律与医嘱费用 `dtoState` 状态机：`dfhis-yizhu-kaili`。
- CA 签名链：`dfhis-domain-platform-config`。
- 数据变更 SQL 门禁：`dfhis-data-change-sql`。
