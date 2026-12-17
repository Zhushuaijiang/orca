---
name: qc-ai-evidence-locator
description: qc-ai 质控问题→HIS 原生病历原文定位契约（his-qc-local-locate.v1 / qc.evidence.locate.local / qc-problem-locate IPC）。用于医生点击质控问题定位原文、title-only 历史问题定位、定位被拒（HIS_QC_LOCATE_*、HIS_QC_EVIDENCE_INVALID、STALE_PATIENT_CONTEXT）、住院定位丢在途请求、定位到别的患者、原生文书类型代码不匹配、服务端证据锚点解析（element_anchors、excerptAnchor、问题挂原生模板锚点、未知节不造锚 fail-closed）、code-qc-client-vue3 与 df-web-zhuyuanysz/menzhenysz 的 dfai* 定位服务联调或新增定位能力时使用。本技能是**定位 IPC 契约速查**；证据抽取与原生语义保真的完整口径见 `qc-ai-evidence-fidelity`，改动定位契约须两处同步。
---

# qc-ai 证据定位契约（质控问题 → HIS 原文选中）

医生在 qc-ai 桌面客户端（code-qc-client-vue3）点质控问题 → HIS 原生编辑器按原文精确选中高亮。链路：渲染端 `QcWorkspace.vue` → IPC `qc-problem-locate`（main.js）→ `dispatchRendererPageTool('qc.evidence.locate.local')` → 患者级桥 → HIS 页面 `dfaiHisQcPageTools.js` 执行。契约版本 `his-qc-local-locate.v1`；只读高亮，不改病历、不写分数。

来源：2026-10-27~28 定位链路 1 feat + 连续 4 fix + 契约测试对齐后定型（qc-ai 仓 commits b21febb7…88e57aad）。证据等级：已证实（客户端 main.js / QcWorkspace.vue / 两个 locate 测试、df-web-zhuyuanysz dfai* 服务当前代码）。

## 契约要点（错误做法 → 正确做法）

1. **文书身份用原生类型代码原样透传**
   - 错误：自造 QC 侧类型 key 或拿中文模板名做导航匹配（qc-web `inpatientModel.ts` 的 consultation/admission 等是 QC 内部口径，不是原生码）→ 匹配不上或定位错文书。
   - 正确：payload `documentType = problem.doc_type || problem.doc_type_name || problem.section`（QcWorkspace.vue）；HIS 侧以原生 `moBanLx` / `documentTypeCode` 比对（dfaiHisQcPageTools.js）。代码优先，名称只兜底展示。
   - 门诊即时质控 `doc_type` 同样只传原生编码：`getCurrentTemplate` 必须从 **`moBanXx.moBanLx`** 透传到 `document_type_code`，桌面端以它作为 `doc_type`，模板名称仅作 `doc_type_name`。不要从 `bingLiMbObj` 猜编码，也不要把 `门诊病历(复诊)` 等名称填入 `doc_type`；`MenZhenBL` 等编码由 `df_waibujk.medqc_medical_record_doc_type_hospital_dict_view` 经 ETL 同步后，只需关联标准文书，不新增中文别名。2026-10-29 两轮返工实证：先误取 `bingLiMbObj.mobanlx` 导致空值，改取 `moBanXx.moBanLx` 后，199 真实桥快照为 `MenZhenBL`，客户端完成质控且不再报未映射。
   - 改口径必须同步契约测试 `test/qc_problem_locate_{wiring,handler}.test.js`。

2. **住院定位必须走患者级桥 zyAgent，不能绑文书桥会话**
   - 错误：在途定位请求派发到文书桥（zy）会话——导航打开目标文书时 HIS 会重建文书会话，在途请求直接丢失。
   - 正确：`activeAgentBridgeForTool('qc.evidence.locate.local')` 在 `activePatientContextSource === 'zy'` 时固定 `[zyAgent, zy]` 顺序，由患者级桥接收并自动进入文书页，zy 仅作滚动升级兼容。

3. **title-only 历史问题可定位，不能一刀切拒绝**
   - 错误：无 evidence 就返回 `HIS_QC_EVIDENCE_INVALID` → 历史问题（只有标题没有留存原文）永远点不开。
   - 正确：`!evidence && recordId && problemTitle` 视为合法 title-only 定位；只拒绝既无证据又无文书身份的。

4. **详情窗口必须带打开时的患者代际**
   - 错误：详情窗停留在旧患者、定位请求无代际校验 → 旧患者的问题定位到新患者。
   - 正确：detail.html 发起的定位必须显式带 `context_epoch`（缺省直接 `STALE_PATIENT_CONTEXT`），主进程再核对当前槽位；主/详情窗各自校验受信 IPC 来源。

5. **客户端预检只拦“能确定不属于当前文书”的**
   - 错误：按名称模糊拦截 → 别名/泛化标签（GENERIC_LOCATE_DOCUMENT_TYPES：病历文书、其他文书、历史质控问题、质控问题、其他）被误挡，可定位问题点不动。
   - 正确：只拦跨门诊/住院语义冲突、门诊数字 recordId 不一致（`HIS_QC_LOCATE_DOCUMENT_MISMATCH`）；不确定的情况交给 HIS 页面原文匹配后再解释。

6. **HIS 未确认不算成功**：返回必须 `located === true` 才算 ok（否则 `HIS_QC_LOCATE_NOT_CONFIRMED`）。HIS 侧失败码：`HIS_QC_LOCATE_UNSUPPORTED` / `HIS_QC_LOCATE_REQUIRES_SAVED_SOURCE` / `HIS_QC_LOCATE_CONTRACT_INVALID` / `HIS_QC_LOCATE_DOCUMENT_MISMATCH` / `HIS_QC_SOURCE_CHANGED` / `HIS_QC_NAVIGATION_NOT_DEPLOYED`，文案必须给可执行动作（如“先在 HIS 打开对应文书”）。

## 锚点解析端（qc-server，问题/证据 → 原生元素锚点）

定位执行端的上游在 qc-server（已证实，qc-ai 仓当前代码 + `qc-server/tests/outpatient_problem_anchor_test.py`）：

- `app/services/document_text.py::element_anchors()` 从原生文书 XML 解析锚点，兼容两代格式：legacy `<doc><node name code>` 与新 `xTextDocument/xElement/xInputField`；产出 `elementCode/elementName/elementPath/text`。
- `resolve_problem_element_anchor()` 按问题 title 中的节名匹配锚点：最长节名优先；别名映射（现病史↔病史、处理意见↔诊疗意见，真实 HIS 标签如 DFNODE_2/ZHILIAOJH 也要能解析）；唯一匹配才返回。
- **fail-closed 不造锚**：未知节名、多义匹配、空证据 → `elementCode=None`，绝不编造叙述性 location 文本当定位依据。自定义模板字段（非枚举 code）也必须能解析，不依赖字段枚举表。
- `app/api/v1/endpoints/outpatient_qc.py::_attach_problem_element_anchors` 把锚点挂到问题上；前端 shape（`qc-web-vue3/src/services/qcBatchService.ts`、`components/qc/EvidenceQuotes.vue`）证据引用按 `documentTypeCode` 分组并带 `excerptAnchor`。
- 改锚点口径先改契约测试 `outpatient_problem_anchor_test.py`；199 发布包形态见 qc-ai 仓 `artifacts/qc199-*-anchor-*`。

## 关联技能

- [qc-ai-desktop-client](../qc-ai-desktop-client/SKILL.md)（客户端构建、桥通道审计）
- [dfhis-cross-app-patient-context](../dfhis-domain-frontend-ui/references/dfhis-cross-app-patient-context.md)（HIS 微前端患者上下文；本契约的代际/槽位校验是 Electron 桥上的同类问题）
- [qc-ai-199-preprod](../qc-ai-199-preprod/SKILL.md)（联调环境）
- [qc-ai-evidence-fidelity](../qc-ai-evidence-fidelity/SKILL.md)（同链教训完整版：文书身份/患者 bridge 路由 4 轮返工的「错误做法→正确做法」、MinIO 锚点、已保存文书导航守卫；本技能是契约速查，两技能同链维护，改定位契约须两处同步）

## 患者文书 Tab 导航归主壳（2026-10-29）

- 用户截图实证：`yiZhuKaiLi` 地址与“医嘱开立”仍选中，正文却被文书树覆盖。`openInpatientQcDocumentMenu` 只改住院子应用 `config/SET_ACTIVE_CAI_DAN` / `SET_KEEP_ALIVE_LIST` 是错误做法，父壳菜单与路由不会跟随，后续广播还可能覆盖子应用镜像。
- 正确方向：主壳统一维护既有患者 Tab 的菜单、打开记录、配置镜像与路由；子应用通过 `DFhelper.openPatientDocumentTab({patientKey,caiDanId})` 请求。主壳核对当前患者与已授权 `/bingLiWenShu` 菜单，使用原生 `createTabObj(...,true)`，先广播镜像再跳患者文书路由；不使用通用 `$addTab` 创建独立文书页。旧主壳缺能力明确报未部署，不回退本地镜像修改。
- 已挂载/缓存文书实例也要先激活对应 Tab；主壳返回后还须等待子应用菜单镜像选中文书，再复用实例。整个等待固定原患者/就诊快照，患者变化立即拒绝，不能随当前患者更新匹配目标。
- 代码与本地回归：`qc-ai/artifacts/qc-document-tab-fix-20261029/`；随后已按发布助手流程完成199预发配套发布并核线上制品SHA、Pod Ready和真实UI：首次/缓存定位均激活病历文书Tab，切回医嘱Tab正常。原文记录身份/模板匹配仍未通过，不得把修复Tab等同于原文精确选中成功。
