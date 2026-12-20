---
name: qc-ai-inpatient-auto-qc
description: qc-ai 住院自动质控（inpatient auto-QC）本地范围、四模式触发计划、诊中触发链路与无客户端架构边界排障。用于 ALL_ENABLED/local_table/HIS 质控类型范围、trigger-plan 预览与实际触发不一致、文书保存/首页保存/临床节点/提交差集/批量质控、桌面端触发前提（127.0.0.1:17888、AiQcMedicalRecordEventSubscriber 占位现状、hisOrigins 直连 vs JWT 差异、gy_dizhipz 两项地址分离）、local_medqc_snapshot、mappingGroups reviewed、deploymentRevision 门禁、refresh_request_id、VTE 规则串域、空壳规则、SQL 规则不执行、文书父子类型串触发、0 字节草稿污染同类型有效文书、HOMEPAGE 合成证据、无客户端切换的已提交变更来源、单篇作废误取消其他文书、迟到旧结果覆盖新结论、切患者后旧消息串入面板、零改 Nacos 实机闭环及 HIS 托管面板异步参数开关时。触发词：住院自动质控、住院即时质控、触发计划、白盒触发、四模式调度、住院规则不触发、桌面端没开不触发、病案室重复跑、质控结果 unknown、本地 MVCC 快照、病案首页质控、无客户端、免桌面端、客户端没开、登录模式 sourceAllowed false、直连放行登录被拦、手工补检被跳过、规则开启但不执行、切评分范围报错、文书族、sourceOrder、contextEpoch、wal_level、全库发布、作废误伤、旧结果覆盖、旧分数残留、待评分、totalScore、displayStatus、HystrixRequestContext、outbox-worker、gy-jichufw、Nacos hospital-id 残留、零改 Nacos、xitongid 缺失、OWNERSHIP_MISSING、source_instance_id 隔离、401 自愈、DEAD 锁死、未上 qc-ai 零影响、not_checked_yet、冷启动重新核对、黄金向量、HIS 托管质控面板、质控核对页签、公用_AI病历质控否启用、capabilities 重复探测、异步参数开关。
---

# qc-ai 住院自动质控：本地范围、触发计划与运行切片

来源：分支 `feat/inpatient-trigger-plan-20261202`，提交 `4546185b`、`92fac037`、`dcbea903`、`03b366c5`、`472c727b`、`d9188620`、`332b1fc3`；直读 `inpatient_local_scope.py`、`inpatient_auto_qc_policy.py`、`his_qc_execution_records.py` 与 `tests/inpatient_trigger_plan_test.py`。

证据边界：本次评审无会话 transcript，未运行测试，未独立复核 3199/8001 在线效果。回归用例明确记载最后一轮修复来自 3199/8001 沙箱五项发现；以下作为代码契约与排障入口，不宣称已完成发布验收。

2026-12-07 增量：提交 `52943697`（第 5 节 doc_id 防 0 字节草稿，直读 `his_qc_execution_records.py`；同样未复核线上效果）。跨文书定位的导航租约与旧版守卫重试见 [qc-ai-evidence-locator](../qc-ai-evidence-locator/SKILL.md) 第 7 条。

2026-12-12 增量：第 7–10 节来自 2026-12-12 会话——提交 `cae9fb19`、152/199 双环境 16 事件实测、公共壳离线模拟与本地原型。证据等级：代码口径直读 `AiQcMedicalRecordEventSubscriber.java`、`qcAppBridge.js`、`his_anchor_qc.py`、`inpatient_auto_qc_policy.py`；152/199 在线结论转引自该会话终端回执，未独立复跑。

2026-12-13 增量：第 10–11 节补入独立设计审核。审核结论为「可按合同分模块开发，暂缓真实业务切流」，不是禁止开发，也不是线上验收通过。反例均为本地合成数据／组件复现，两站只读取证仅覆盖数据库目录；来源为 `qc-ai/requirements/his-event-qc-design-20261029/CLIENTLESS_REVIEW.md` 与修订后的 `CLIENTLESS_DESIGN.md`，本评审未重跑其测试。

2026-12-14 增量：qc-ai `gitlab/master` 新增 `302968e4`（DFHIS-33561 L3 无客户端住院事件 QC）及 `16bbabea`／`46df531c`（HIS 托管面板与旧分数守卫）。第 11 节补入评分遮蔽并更新切人反例的代码状态；证据为直读 `HisQcInpatientClientlessService.java`、`hostedQcModel.ts`、`hisHosted.spec.ts` 与 `StandaloneQCPanel.spec.ts`，本评审未重跑测试，未复核 152／199 部署或真实业务切流。

## 1. 本地范围与四模式先分清

本地住院范围有三类：`ALL_ENABLED`（本地启用的住院 QC 规则）、`local_table:<id>`（本院评分表）、HIS 质控类型 ID（来自本地镜像目录）。`ALL_ENABLED` 的设计前提是不依赖 HIS 外部规则配置视图或 MappingRelease 锁；若它仍等待这些外部条件，先查是否误走了 HIS reviewed/precomputed 链路。

| 产品模式 | 存储编码 `(eval_scope, trigger_timing_codes)` | 运行口径 |
|---|---|---|
| `auto` | `single_doc`, `[]` | 按文书、首页和临床事实自动推导；也是旧 `single_doc`/`periodic` 空节点配置的兼容默认值 |
| `submit_only` | `cross_doc`, `[]` | 草稿保存和临床节点不跑，在面板核对/提交差集及完成病历时跑 |
| `clinical_node` | `encounter_fact`, 非空规范节点码 | 仅在所选 `ADMISSION/TRANSFER/SURGERY/ORDERS/DISCHARGE` 节点快检，完结时差集兜底 |
| `batch_only` | `batch_only`, `[]` | 诊中静默，仅管理端批量/阶段质控；提交差集也要排除 |

**错误做法**：给预览单独写一套推导，或通过修改 MappingRelease/catalog 让页面显示新时机。**正确做法**：预览与运行必须共用解析和切片 helper；实时规则调度只覆盖执行计划，不改变 `catalog_digest`。验收要对同一规则分别比较预览桶、实际选中项和空切片回执，不能只验证配置保存成功。

## 2. 本地运行没有 pass/fail：先查映射门禁，不要全局放松 reviewed

- 场景：本地范围已选中规则、模型也返回结果，但任务结果仍停在未核验映射或不能投影 pass/fail。
- 错误做法：删除公共 `_group_premise` 的 `reviewed is True` 检查，或把任意外部映射都当作已核验。
- 正确做法：本地构建器为“规则代码、评分项、分类、分值精确对应”的合成 `mappingGroups` 显式写 `reviewed: True`，并保留 `aggregation/reviewRelation/qcCodes` 等合同字段。公共链路仍拒绝未核验外部映射；本地免的是外部发布锁，不是映射真实性声明。

## 3. 本地 MVCC 快照与 HIS 预计算复用门禁要隔离

- 本地快照来源以 `evidence_manifest.nativeSource.origin == 'local_medqc_snapshot'` 标识。
- 错误做法：为了消除 `PRECOMPUTED_INFERENCE_DEPLOYMENT_REVISION_REQUIRED`，对所有 batch 去掉 `deploymentRevision` 或预计算 cipher 门禁。
- 正确做法：仅对带上述 origin 的本地住院运行豁免 HIS 预计算复用门禁；普通 HIS batch 仍必须满足原门禁。排障先确认 origin 是否从准备阶段一直保留到 execution record，再查门禁。
- 本地直接读 `medqc.*` MVCC 快照时，不依赖 `:manifest` 的 `jsonb_array_elements`；至少覆盖 `inpatient_info_patient` 与 `medical_record_patient`。
- `EtlSnapshot.refresh_request_id` 必须是正整数：优先取本地最新有效刷新 ID，无记录时按本地合同回退为 `1`。不要给评估响应传 `0/None`，也不要把缺 ID 当成模型评估失败。

## 4. 规则是否可执行：域、提示词和 SQL 配置三项分开判

- **VTE 隔离**：住院 QC 的 `ALL_ENABLED` 和实时 scheduling map 只取 `biz_domain='QC'`，并排除 `VTE-*`。错误做法是只靠 `doc_type` 过滤，导致 VTE 规则串入普通住院质控。
- **空壳规则**：启用状态不等于可执行。无 LLM 提示词且没有活动 `QCRuleExecConfig(exec_type='sql')` 的规则应显示 `unconfigured/待配执行逻辑`，不进入诊中执行，也不要拿空提示词调用模型。
- **SQL 规则**：有活动 SQL 配置时，即使 LLM 提示词为空也应判为 `exec_mode='sql'`。先由规则执行器产出确定性 violation，再把结果覆盖到通用评估响应的 `unknown` 项；错误做法是只跑通用语义评估，最后把 SQL 规则留成 `unknown`。

## 5. 文书路由：父子扩展不能变成兄弟互串

- 同义模板代码可双向等价；`病程记录`、`知情同意书` 等父类只能向子类单向扩展。保存“首次病程记录”可命中“首次病程＋病程通用”规则，但不能命中“日常病程”兄弟规则。
- 粗粒度 `doc_type`（如“术前术中”“谈话记录”）不能只靠父类扩展决定运行范围；还要按具体规则目标文书路由，避免保存一篇术前沟通记录就触发术前讨论、术前小结等全部规则。
- 跨文书比较规则要把伴随文书一并作为输入。例如 `ZKGZ176` 比较首次病程与入院记录时，只给首程正文会造成缺证或误判。
- 同一文书类型存在不可读 0 字节草稿时，按 `recordId + documentTypeCode` 隔离不可用项；不能让一个坏草稿把同类型有效文书整体判为 unavailable。
- 问题落库的 `doc_id` 同样防 0 字节草稿（2026-12-07 增量，`his_qc_execution_records.py`）：住院执行投影先按当前患者＋就诊查 `medical_record_patient` 正文长度（`content` 与 `original_content` 取较长者）；主 `recordId` 长度为 0 时改选正文非空的已核验证据文书（同文书类型优先）；已有 `doc_id` 正文非空而候选为 0 字节时不覆盖（仅当本次带已核验文书引用且旧 ID 不在其中才替换）。
- 含“术后”的输血记录规则不必然属于 `SURGERY` 节点；例如 `DL-118` 不应只因文本出现“术后”就漏进手术节点。自动节点路由需结合规则目标和临床边界，不只跑关键词。

## 6. 病案首页不是普通文书正文

本地快照没有首页文书时，用 `mr_patient/mr_disease/mr_operation/mr_other` 等结构化表合成 `HOMEPAGE:<visit_id>`，供首页 LLM 与定位链使用；`_source_keys` 应能解析这个合成 ID。不要因 documents 中无首页记录就把首页规则判成无材料。

带 `afterDischarge=True` 的规则在在院患者上应返回 `not_due`，而不是 pass/fail；其余首页完整性规则仍可执行。`HOMEPAGE_SAVED` 与 `ARCHIVE_HOMEPAGE_SAVED` 都应进入同一切片口径，直接归档首页不能成为旁路。

## 7. 诊中触发链路：桌面端是唯一投递方（2026-12-12 实证）

**场景**：医生在 HIS 正式保存病历后，住院自动质控是否触发。

- **现状链路**：HIS 浏览器 → 公共壳 `df-web-yewugymk` 的 `qcAppBridge.js` → 本机桌面客户端 `http://127.0.0.1:17888/api/v1/his/qc-events` → qc-server `POST /api/v1/anchor-qc/direct/events`。`df-bff-binglizk` 的 `AiQcMedicalRecordEventSubscriber` 目前只 `return Outcome.handled(emptyList())`，**不创建质控任务**。所以不开桌面客户端时 HIS 保存照常成功，但这条诊中质控静默不触发。病案室点「AI质控」是另一个入口，不走这条链。
- **用户纠偏（2026-12-12）**：**错误做法**：把「医生电脑必须开着已配对的桌面客户端」当成固定前提，只在这个前提下做全时机验收并反复提醒。**正确做法**：把它当架构风险一并上报——触发权应放在能确认业务已提交的 HIS 服务端，客户端只负责展示与定位；方向与验证边界见第 10 节。
- **公共壳其实已先发 BFF**：本地离线模拟（直接加载 `qcAppBridge.js`）显示，无论未配置 Electron 地址还是客户端离线，公共壳都会向 `POST /api/winbff-binglizk/aiqc/clinical-events/dispatch` 分发事件。16 个计算事件里 13 个进入 BFF 调用分支，**归档首页保存、归档首页审核、整改复查 3 个不进**；**文书作废、撤签、首页撤回、取消病历完成、取消归档审批 5 个失效事件全部未转发**。暂存（`zanCunBz≠0`）正确跳过。缺的是 BFF 到 qc-server 的真实投递，不是前端发射。
- **可借鉴的服务端机制**：`df-mic-bingliku` 已有 `AI_DOCUMENT_FACT_OUTBOX`（`BingLiJlController` 在保存事务内写事件、`DocumentFactOutboxProcessor` 消费），具备同事务、唯一事件标识＋文书版本、失败重试、作废与旧版本淘汰、异常恢复；当前默认关闭，用于跨文书事实同步。证据等级：源码直读，未在 152/199 启用。

## 8. 来源登记与握手：直连和登录模式读的不是同一份配置（2026-12-12 实证）

**场景**：152（8001）登记 `hisOrigins` 后，直连握手放行，登录（JWT）模式仍返回 `enabled:false / sourceAllowed:false`。

- **两套配置**：直连握手按住院自动质控策略（`inpatient_auto_qc_policy.py` 的 `POLICY_KEY`，存 `system_runtime_config`）的 `hisOrigins` 判来源；登录模式 `/capabilities` 在 `cae9fb19` 之前读的是 `his_anchor_qc.py` 的旧锚点路由（`KEY`/`KEY_V2`）。**错误做法**：只在一处登记来源就断言「两种模式都通了」，或把 JWT 的 false 当成网络／凭据问题去排查。**正确做法**：两种模式都用真实请求各验一遍；登录模式统一读生效的住院路由（`cae9fb19`，已推 `gitlab/master` 并部署 152；真实登录回读：已登记来源放行、未登记来源拒绝）。
- **旧路由管理接口在 8001 不可用**：`PUT /api/v1/anchor-qc/routing` 在 8001 返回 409 `ANCHOR_ETL_DISABLED`（`uses_etl_source` 为 false，GET 返回 `revision=unconfigured`）。登记来源要走住院自动质控策略，不要去写旧路由接口。
- **回环来源会被跳过**：桌面端 `reconcileVisitDiff` 用 `http://127.0.0.1` 作来源。`hisOrigins` 只登记真实 HIS 门户后，手工补检会被判未登记来源而跳过（本地已复现，152 线上未单独复测）。客户端适配器应改用已验证的宿主来源。
- **`gy_dizhipz` 两项地址是分开的**：HIS 库 `df_zhushuju.gy_dizhipz` 里「AI小助手Electron地址」（诊中桌面端，199/152 均为 `http://127.0.0.1:17888`）与「AI质控地址」（病案室评分页「AI质控」入口，指向 3199／8001）是两条独立配置。**错误做法**：只查一条就下结论。**正确做法**：病案室点「AI质控」不通时查「AI质控地址」的 `zuofeibz`（152 曾为 1，已恢复 0 并回读指向 8001；199 为 0）；它停用不影响诊中桌面端触发。

## 9. 时机 0 命中先查规则执行标志；切评分范围前先查缺分值项（2026-12-12 实证）

- **规则 `status='开启'` 不等于会执行**：199 手术知情同意书规则 `ZKGZ798` 显示开启但 `is_enabled=false`，手术申请／完成实际 0 命中；对齐 `is_enabled` 后才命中。**正确做法**：某时机 0 命中时先核该节点规则的 `is_enabled`（执行标志）和执行配置，再怀疑链路。
- **切默认范围到评分表前先查数据**：199 试切评分范围 `50` 后 worker 报 `Batch attempt failed type=ValueError`（`his_qc_etl_qc_rules.py` 的 `evaluate_qc_rules`），原因是诊中评分表有 3 项缺分值且未标记单项否决，已恢复 `ALL_ENABLED`。`9249afd5` 只保留 `danXiangFjBz=1` 的空分值语义否决项，**空分值且非单项否决的项仍 fail-closed**。**正确做法**：切范围前先查 `fenZhi` 为空且 `danXiangFjBz≠1` 的评分项；缺分值口径待院方确认，不要靠放宽校验过关。

## 10. 无客户端（免桌面端）质控：设计方向与验证边界（2026-12-12）

- **方向**：HIS 业务服务在同一事务内写待投递事件 → 后台投递器交给 qc-server（按事件 ID 幂等受理）→ 医生在 HIS 页面或嵌入助手按登录态查结果；桌面端降级为可选展示入口。跨入口去重要建与业务提交绑定的事件标识（现有请求键含操作者与通道）。
- **已验证（本地原型）**：未配置 Electron 地址、已配置但离线两种场景下，正式保存事件进入真实 qc-server 路由并被队列领取；暂存 0 事件；同请求重投复用同一批次；同请求 ID 携不同内容返回 409 `ANCHOR_REQUEST_CONFLICT`；未登记来源 `reasonCode=source_not_registered`；无密钥 401、医院不符 403。验证止于队列领取，Java BFF 转换与医院授权是测试替身。
- **未验证**：事务提交后不漏事件、Java 服务鉴权、并发与跨入口去重、真实 worker 运算、医生界面回显；152／199 均未部署。
- **设计文档与审核状态**：`qc-ai/requirements/his-event-qc-design-20261029/CLIENTLESS_DESIGN.md`（含 `implementation/probe_clientless_document.py`、`capture_clientless_save.mjs`）。2026-12-13 独立审核结论为「可按合同分模块开发，暂缓真实业务切流」；反例与复跑步骤见同目录 `CLIENTLESS_REVIEW.md`，阻断项见第 11 节。
- **152 首个现场验收目标**：关闭客户端与侧栏，正式保存后立即关页，重新登录仍能看到该文书版本的质控结果；作废该文书后旧结论退出当前结果。

## 11. 无客户端切流前的来源、顺序与隔离防线（2026-12-13 审核）

- **全库发布不等于可用事件源**：152、199 的 PostgreSQL 14 目录均显示 `wal_level=logical`，`df_bingli.ws_binglijl` 被一个全库发布覆盖，默认复制标识键为 `binglijlid`；两站按准确名称均未找到 `AI_DOCUMENT_FACT_OUTBOX`。这些只证明数据库具备部分前提，**不证明**已有获授权、限表限字段、可重放的院内变更流。错误做法是直接把全库发布交给质控，或据此承诺「关页不漏」。正确做法是先落实最小权限变更源、删除前文书归属映射、保留与断点恢复；删除只能取得主键时须靠既有映射生成失效，日志缺口或归属不明时暂停受影响结果并重建对账。
- **作废范围按依赖，不按整次住院**：本地反例中，同一就诊独立文书 A、B 各有一个任务，只作废 A 却把两项都取消。错误做法是复用就诊级整批取消。正确做法是区分 `documentFamilyId`、物理 `recordId` 和单调 `sourceOrder`，只取消或重算依赖旧记录、旧签名或相关文书集合的项；B 继续执行，A+B 的跨文书规则重新判断。批签换号、撤签恢复和物理删除也要覆盖。
- **旧结果只能留审计，不能回写当前结论**：本地按「1 失败 → 3 通过 → 迟到的 2 失败」调用问题投影，观察到当前执行号从 3 回退为 2、问题重新待处理。正确做法是在任务发布与问题投影两处都核验来源版本、当前代次和领取租约；过期结果保留历史，禁止覆盖当前结论或人工处理状态。不能只防 worker 主路径而漏掉独立重试的 `_project`。
- **切患者必须校验上下文代次**：组件反例中，就诊已从 A 切到 B，迟到的 A 结果仍传给子组件；仅比较父窗口或来源不够。正确做法是登录、切患者、就诊或文书时签发新的 `contextEpoch`，请求、响应、消息、轮询和定位回执都核对当前会话、代次与版本，切换立即清空旧列表和定位；A → B → A 也要拒绝第一次 A 的迟到响应。2026-12-13 审核时该反例仍失败；`46df531c` 已加入 epoch／session／seq 与患者、就诊校验，并有 A → B → A、上下文清除后恢复及登出永久隔离的回归用例。本评审只直读代码与测试、未重跑，不能据此宣称线上已修复。
- **非可评分状态必须遮蔽旧分数**：BFF 在来源摘要不可用或整次就诊待同步时会把 `displayStatus` 改为 `pending_sync` 并清空问题，但可保留节点原响应里的 `summary.totalScore`／`grade`。错误做法是只凭总分字段存在就显示等级和分数，或把 `Number(false)`、`Number('')` 得到的 0 当有效分；这会让等待同步、质控中或已失效状态继续亮旧分。正确做法是仅 `completed` 与已核验的 `partial` 可评分；`pending_sync`／`queued`／`running`／`failed`／`no_applicable_rules`／`skipped`／`invalidated` 及未知、缺失状态一律显示「待评分」，`partial` 且 `coverage.verifiedItemCount=0`、无问题时也不得显示旧分；数值解析拒绝 boolean 与空白字符串，但保留合法 0 分。运行中可保留同一患者、就诊的上次问题并标注「保留上次结果」，分数仍须遮蔽，切人立即清空。对应回归为 `qc-web-vue3/src/pages/qc-panel/__tests__/hisHosted.spec.ts` 的 P1-1／P2-1 用例，本评审未执行。
- **验收看真实处置与选中规则，不只看状态**：`source_not_registered` 可伴随 HTTP 202，批次 `completed`、`resultPhase=final` 或差集 `converged` 也不能单独证明通过。须回读任务项、失效记录、实际规则码和当前问题状态。合成目录中仅有 `RYJL` 且无字典时入院规则命中 0，显式 `RYJL → 入院记录` 字典后才选中入院规则并排除出院规则；现场按真实字典与规则验证，不把模板代码存在等同于路由正确。

审核证据边界：2026-12-13 节点原型及相关测试 42 项、公共壳 26 项、面板原有 14 项通过，另加的切人反例 1 项失败；2026-12-14 直读 `46df531c` 已见对应防护与回归用例，但本评审未执行。两站医生操作、真实变更源与新服务入口尚待联调，当前不得扩大真实业务切流。

## 12. 零改 Nacos 实机闭环：后台 Feign 上下文、跨服务头缺失与多实例隔离（2026-12-14，已合 16.1 与 qc-ai master）

- **场景**：DFHIS-33564 在 152 还原 HIS Nacos 并部署独立分支后，`lc-bingliku` 的 `outbox-worker-*` 后台线程每 5 秒经 `DiZhiPzApi` 调用 `gy-jichufw` 探测「AI质控地址」。健康检查与 HTTP 入口正常，不代表后台投递链可用。
- **错误做法**：非 HTTP 线程只设置 `RequestContextUtil` 请求头和 `DynamicDataSourceContextHolder` 租户便发起 Feign 调用；看到 `Load balancer does not have available server for client: gy-jichufw` 就只查服务注册或网络；只用 mock API 的单元测试验收。本次实机堆栈的首个分歧是 `GrayMetadataRule` 读取 `HystrixRequestVariableDefault` 时抛 `HystrixRequestContext.initializeContext() must be called...`，导致就绪探测反复短退避，尚未进入自动配对和 Outbox 投递。
- **正确做法**：本 HIS Ribbon 灰度链中的定时任务、Outbox worker 等后台执行边界，每次调用 Feign 前显式 `HystrixRequestContext.initializeContext()`，在同一 `try/finally` 中传递既有请求头与租户并 `shutdown()`；回归要覆盖真实后台线程和灰度规则，而不只 mock 下游。修复后同时核对 worker 日志无上述堆栈、地址探测到达 `ADDRESS_CONFIGURED`、新绑定生成且 Outbox 实际投递，不能以 Pod healthy 代替业务闭环。
- **配套基线陷阱**：本次还原的 `pre-dfhis33561` 快照仍带跨院遗留 `qc.ai.hospital-id`；实机回执显示 Nacos 中的旧值压过 K8s env，会令当前环境身份与配对身份冲突。错误做法是把「恢复旧快照＋修改 K8s env」当成干净基线。正确做法是回读服务实际生效的属性源，连同公共配置一起扫描并清除跨环境身份键，再验证当前医院、租户与绑定身份一致。
- **跨服务调用缺 `xitongid` 会误判归属缺失**：`winbff-jichufw -> lc-bingliku /bingLiJl/saveBingLiJl` 的请求头不带 `xitongid`，零 Nacos 下 `sourceSystemId` 为空，Outbox 被打 `QUARANTINED(OWNERSHIP_MISSING)`。错误做法是假定「零 Nacos＝不读任何来源标识」，或只在单仓单测里造带全头的请求。正确做法是给 `sourceSystemId` 显式默认值（本次为 `"10"`）加三级回退，并用真实跨服务链路而不是 mock 回归。
- **多实例共存时汇总与租约必须按 `source_instance_id` 隔离**：老院从 `his-152-dev` 升级到 `his-tenant-0` 后，`OutboxSummaryController` 与 `OutboxLeases.HEAD` 未按实例过滤，旧实例的历史文书家族压掉当前等级得分。错误做法是换实例标识后沿用按就诊／租户聚合的查询。正确做法是汇总、租约、保序查询一律带 `source_instance_id` 过滤（本次零 SQL 变更），并用「旧实例仍有历史数据」的真实库验证得分收敛。
- **401 不得直接打 DEAD，403 吊销不得重试**：轮换或过期导致 401 时，正确顺序是清本地凭据缓存 → `SingleFlight` 强制重配一次 → 原请求至多重试一次；`403 HIS_SOURCE_REVOKED` 严禁重试；重配后仍 401 则 `retry=true` 进指数退避。错误做法是把一次 401 当终态锁死患者面板。
- **未上 qc-ai 医院的零影响验证法**：把 `gy_dizhipz`「AI质控地址」置 `zuofeibz=1`，等超过 BFF 30s 缓存 TTL 后连调 `/capabilities` 与 `/clinical-events/dispatch`，要求 `200 enabled=false`、`accepted=true` 且 `dispatchedSubscribers=[]`，窗口期两服务日志 0 条 ERROR/401/403；随后还原 `zuofeibz=0`，确认再过 TTL 后自动恢复 `enabled=true` 且无需重启。错误做法是只断言接口返回 200，不看日志与自动恢复。
- **策略热关闭与密钥轮换的验收口径**：关闭只改 `enabled` 一个字段，其余 9 个字段按改前快照逐项原样恢复（`revision` 会变，值须一致），并确认 `/capabilities` 里 `embedPanel.enabled=false` 联动；轮换先验宽限期新旧双通与多副本派生摘要一致，再把旧 Key 的 `graceUntil` 推到当前时间之前触发 401，验证双端自愈而不是人工清缓存。
- **L3 送审前先做跨文档一致性自检**：本次两关 R1 共被封驳 4 P0 + 5 P1 + 7 P2，多数是文档间自相矛盾而非代码缺陷——双端 ECDH 封装公式出现 A/B 两版（导致 `InvalidTag`）、挑战可无限重放、401 打 DEAD、归属仓名写错、见证表列数 7/8 不一、状态枚举 `suspended`/`revoked` 混用。正确做法是密码学与契约只保留一份黄金向量文件并在双端（JDK 8 与 Python）逐字节验算，枚举、列数、归属仓在全部文档统一后再送审；挑战消费必须先原子写 Nonce 并独立提交、再插观测请求，保证一枚挑战至多触发一次观测。
- **证据边界**：以上转引 `DFHIS-33564/evidence/152-pilot-deploy/DEPLOY_RECEIPT.md`、`evidence/152-live-verify/DFHIS_33564_152_16ITEM_REPORT.md`、`QC_AI_152_LIVE_VERIFY.md` 与 `evidence/release-merge-readback-20261214.txt`，本评审未重跑部署、未独立直读 HIS 源码。2026-12-14 状态：三仓已合（`df-mic-bingliku` 4 条 cherry-pick 进 `RC_2.16.1_250514`、`df-bff-binglizk` 1 条、`qc-ai` ff-only 进 master），152 实机 16 项矩阵 16/16 PASS，152 常规构建与钉钉通告已回读。后续 L2 修复（空就诊 `pending_sync` 收紧为 `skipped/not_checked_yet`、冷启动手动重新核对）仍在途：本地提交 `0a136a2b`（分支 `feat/inpatient-cold-start-reconcile`，基于 `40704d00`）未推送、待终审，不得据此宣称已交付。

## 13. HIS 托管面板接异步参数开关：父子生命周期与零网络门禁（2026-12-16）

- **场景**：`df-web-zhuyuanysz` 病历文书父页异步批量查 `公用_AI病历质控否启用`，`changYong` 子组件同时被父页和医生交班弹窗复用；只有住院模式且参数严格为 `'1'` 才允许 `capabilities`、`visit-state` 和 iframe 桥接。
- **错误做法**：只在 `created/mounted` 读取初始参数或发起探测。父页查参尚未完成时，子组件的初始空字典会被误当终态，造成启用后永不恢复；父子各自查参/探测又会重复请求。只隐藏页签而不销毁桥接、定时器，也不能实现关闭后的零请求。
- **正确做法**：父页在 `init()` 成功后再判定并探测，失败或关闭时清空 capabilities；子组件用立即执行的 enabled watcher 建/毁桥接。父管模式在参数未到时 fail-closed，且子组件不得自行查参；独立挂载仅在父级未提供该键时回退查参。`$yewugymk` 尚未注入时只允许已启用的住院场景保留一个防重重试定时器，关闭、非住院或销毁必须清掉；迟到回包也要重查开关与销毁态。
- **回归口径**：不能只测参数解析 helper 或 DOM 隐藏。至少执行真实父页 `created/init` 接线，并覆盖父管子组件初始空参数后恢复、独立挂载、门诊、参数 `1/0/缺失/异常`、延迟注入、关闭与销毁；分别断言 capabilities、visit-state、查参次数及桥接监听器/定时器清理。下线旧 `AiPingFen` 页签时，同时删除挂载钩子里的 `getPingFenXq` 与失效状态/导入，保留兄弟页签和 `df-web-binglizk` 的既有用途。
- **证据边界与运行期复核**：最终特性提交 `4dea97ca`。199 原生参数 `'1'` + 15.3 本地 dist + 3199 实机对照已复现改前双页签、参数 `'0'` 仍探测；改后参数 `'1'` 仅保留托管页签、`capabilities` 仅 1 次、`getPingFenXq=0`、原文定位通过，参数 `'0'`／缺失均零质控页签、零 iframe、零探测。`evidence/199-runtime-verify/verify-199-result.json` 的 15 项断言均为 true、`verdict=PASS`。其中参数 `'0'`／缺失仅用浏览器 route 构造，未改数据库或医院配置；152 未复验，不能外推其他发布线或医院现场。

## 最小回归入口

主测试：`qc-server/tests/inpatient_trigger_plan_test.py`。

1. 四模式编码兼容、预览与运行同构，以及 submit/batch 的排除边界。
2. `ALL_ENABLED` 无外部视图可用、门诊与 VTE 排除、空壳与 SQL 的执行门禁。
3. 本地快照正数 `refresh_request_id`、`local_medqc_snapshot` 门禁分流。
4. 文书父子/兄弟路由、伴随文书、坏草稿隔离和首页合成输入。
5. SQL 规则从确定性执行到最终响应覆盖 `unknown` 的完整链路。

关联：原生证据与不可用语义见 [qc-ai-evidence-fidelity](../qc-ai-evidence-fidelity/SKILL.md)；原文定位合同见 [qc-ai-evidence-locator](../qc-ai-evidence-locator/SKILL.md)；VTE 专属执行域见 qc-ai 工作区的 `qc-ai-vte-rules`。
