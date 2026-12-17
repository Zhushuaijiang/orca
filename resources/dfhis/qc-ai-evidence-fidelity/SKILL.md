---
name: qc-ai-evidence-fidelity
description: qc-ai 病案质控证据链完整性与原生语义保真口径（2026-10-26 qc-evidence 发布多轮返工提炼）。设计、修改、评审或排障 qc-server/medqc-etl 的质控证据抽取与消费时使用：reviewed source facts、临界值/诊断/手术证据、门诊勾选框、共享绑定义书、签名与提交时钟、LLM 质控漏项重试、ETL-only 规则集成与本地规则目录、external_views_v2 透传视图与队列别名。触发词：质控证据、证据不完整、布尔推断、原生语义、时钟精度、勾选框、绑定义书、规则目录重复、qri_external、缺证零行。
---

# qc-ai 质控证据链完整性与原生语义保真

2026-10-26 qc-evidence 完整性发布提炼（同日 18 个 commit，critical-value 与门诊文书证据各返工 4 轮以上）。反复出现的模式：证据在抽取层被截断、过滤、布尔化或丢精度 → 验收发现质控结论与 HIS 实际不符 → 修复方向都是「完整保留原生值」。下次新增证据 family、新规则或改 reviewed source 链路时，先按本口径自检。

## 证据抽取口径：搬运而不判断

1. **不布尔化状态**：（错误）把临界值处理状态、诊断标志折叠成 true/false 或「已处理/未处理」二元；（正确）按原枚举透出并解释语义，未知值原样传给规则层。实证提交：explain native critical-value handling states without boolean inference、preserve native diagnosis question-mark flag semantics。
2. **不推断未发生**：零行/缺文书 ≠ 事件未发生。family 缺证标 unavailable；查到为空就记录为空（代码口径 "zero rows remain recorded zero"），区分「查到为空」与「没查到」；空留观不推断未发生，recorded-row 域不等于真实世界完整性。
3. **保留时钟精度**：源时间戳微秒精度与原生秒级证据并存，不做归一化丢弃（retain source clock precision alongside native second-level evidence）。
4. **选中与未选中都是证据**：legacy XML 勾选框只取已勾选会漏判，未勾选状态同样保留（preserve selected and unselected legacy XML checkbox facts）。
5. **完整对象 + 全部分发**：文书对象要完整 body 不截断；每条已审核的原始绑定义书都要分发到规则评估，共享门诊文书不能漏（include shared outpatient documents and exact file bodies、dispatch every reviewed original bound document to rule evaluation）。
6. **对齐 native query 语义**：ETL「有效记录」口径必须与 HIS 原生查询一致，不自创过滤或状态排除（align active critical records with native query semantics）。

## 规则与模型调用

- LLM 质控输出漏项：**原预算内逐条重试缺失项**，不整体重跑（retry omitted model items individually within original budget）。
- 本地规则捕获须与 legacy runtime catalog 合并去重，不能整套复制造成规则重复评估（capture complete local rules without duplicating legacy runtime catalog）。
- 同操作员的规则审查必须显式授权并审计（audit explicitly authorized same-operator rule review）。

## 合同与协议底线

细节以 repo `medqc-etl/docs/reviewed-external-views.md` 为单一来源，此处只列红线：

- external_views_v2 透传视图：不允许过滤/JOIN/聚合/状态排除，无效/撤销记录也保留；缺视图→该 family 标 unavailable，不回退旧表、不把缺证当零行；`pg_get_viewdef` 与登记 SELECT 逐字比对，`pg_rewrite/pg_depend` 依赖必须只含登记原表，带引号标识符不做大小写归一化。
- 队列别名协议隔离：新模式任务用 `qri_external_*` 别名；旧 transport 收到别名立即终态拒绝（`EXTERNAL_VIEW_TRANSPORT_REQUIRED`），不许先跑旧原表读取再等 Node 报错。
- **视图列合同顺序敏感**：每次快照前用 live view 的列名列表与登记列表逐位比对，列名集合或顺序变化即让该 family `unavailable`，reasonCode `EXTERNAL_SOURCE_VIEW_COLUMNS_CHANGED`（`medqc-etl/src/medqc_etl/reviewed_external_views.py`）。这不是缺证或数据问题，也不要改 ETL 放宽校验；应把节点视图与 ETL 对齐到同一代登记定义（以视图包登记列/ETL 期望列为准）后再复验。活链路验收同时断言 scene1/2 family `available`、`modelCalls=0`、`formalScoreWrites=0`（2026-10-27 199 r5→r6 实证）。
- `sourceObservationClocks` 只证明 observedAt 与数据库时区同源，不冒充未执行的 family 元数据查询证据；本地测试通过 ≠ 现场建视图/授权/env 切换已完成。

## MinIO 正文回读与 H5 原文锚点（2026-10-27 用户纠正）

- HIS/MinIO 源端配置统一由 Web 的 ETL 设置维护，worker 每轮刷新；只给页面加字段而 worker 仍固定读 `ETL_MINIO_*` 不算完成。新凭据使用独立 `ETL_RUNTIME_CONFIG_KEY` 加密保存，API 不回显，旧环境变量仅作兼容回退，不复用 JWT。
- 下载 XML/RTF 后必须按 HIS 原生 `document_text` 合同校验并生成规范文本投影；畸形或不支持的格式 fail closed，不能把去标签后的残缺正文当完整成功。
- `original_content` / `emr_content` 始终保留原始文件，不用规范文本覆盖。规范文本供模型阅读，原文供证据回查和 H5 定位；`doc_id`、元素 `code/name`、嵌套结构和原文摘要都是后续锚点合同。验收须真实覆盖 RTF、legacy `<doc><node>`、原生 `xTextDocument`、输入域、勾选状态和元素 ID 保留。
- 门诊即时质控的 `emr_content` 是清洗后的纯文本，不含 XML，后端不能从它还原原生元素 ID。桌面端必须把当前编辑器模板字段的 `code/display_name/path/text` 作为白名单 `element_anchors` 随请求提交，后端优先按这些锚点返回 `elementCode/Name/Path`；空栏目也必须保留，否则“体格检查为空”永远只能全文匹配失败。验收要同时核对最新 API 响应锚点非空、实际运行 App 的 asar 含透传代码，不能只看重新发起了质控。
- 不逐字段枚举定位映射：即时链按问题标题与当次文书全量实际 `elementName` 动态匹配，重名则拒绝选择；历史语义差异只能作兜底。手工/批量链按证据原文在全量 XML anchors 中找最小区间，不能用主诉/体格检查等固定清单限制其他模板。动态 EMR 字段优先用 `emrFields.contentInterval`，`findInputFieldByCode` 查不到不等于元素不存在；`DFNODE_*` 可带 `parent`，不得用 `!parent` 把它们过滤掉。定位结果在窄窗口用右下角浮动通知，不能只放列表顶部。
- 响应锚点非空仍可能到页面变成空值：桌面端 `mapOutpatientProblemToIssueShape()` 必须同时透传 `elementCode/Name/Path`，再用 mapper 行为测试证明 `DFNODE_2` 不丢。排查时逐段核响应→mapper→IPC→HIS 定位器，不要只看 schema 和最终归一化类型。
- HIS 注册包装也必须传锚点：`dfaiElectronAgentTools` 应是 `(ctx,evidence,current,anchor)=>locateQcEditorEvidence(current,evidence,anchor)`，三参数箭头会静默丢锚。测试要覆盖真实注册链，不能只测 `createHisQcPageTools` 或定位函数本体。
- 锚点发布的终态验收是活链路：真实 HIS 门诊患者页（如 199 :8015 门诊医生站）打开病历并发起质控后，经 CDP 11337 连到运行中助手窗口点「定位原文」，断言页面出现「定位成功」并留前后截图（配方见 [[qc-ai-desktop-client]] CDP 节）；API 响应锚点非空、asar 含透传都只是中间证据，不等于定位可用。

## 排障提示

- 验收反馈「质控结果与 HIS 不一致」时，先按上面 6 条逐项核对证据抽取面，再怀疑规则逻辑；本轮 10+ 轮 fix 中多数根因在证据被过滤/推断，而非规则本身。
- 199 预发发布、overlay 与 smoke 归因见 [[qc-ai-199-preprod]]（其「2026-10-26 原始精度」小节记录了同轮 clock overlay 因 copy2 mtime 引发的发布返工，属发布侧、不在此重复）。

关联：通用证据纪律（证据分级、失败处理、边界声明）见 his-evidence-prompt-guide；本技能是其「先取证再下结论」在 qc-ai 证据链上的领域落地。
