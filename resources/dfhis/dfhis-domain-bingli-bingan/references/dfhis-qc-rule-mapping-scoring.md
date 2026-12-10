---
name: dfhis-qc-rule-mapping-scoring
description: DFHIS/HIS 病历质控规则与 qc-ai 规则的对照、启用与计分口径。用于回答"qc-ai 哪些规则启用""HIS 规则和 qc-ai 怎么映射""扣分用哪边""规则管理开启数量对不上""批量质控待核对/模型零调用""machine_coverage 全 unknown""qcRuleAssessments fail 归因""文书正文存哪个字段/MinIO 回读""存量批次 reason 文案不更新"等问题；覆盖 qc_rule_sys status 与 is_enabled 双字段陷阱、各质控接口规则加载差异、HIS 分值为权威源+qc-ai 本院计分配置、一对多规则归并计分、显式映射与映射桥 ID 代次断裂、文书正文三层存储（MinIO/ws_binglijlnr/ws_binglijlnr 抽取），以及规则整合 ETL v3 通道（dfhis-etl-rules 七张整合表、来源代次、his-qc-frozen-catalog.v3、程序合同不生成伪提示词、qc.ai.etl-task-version=v3）。触发词：qc-ai 规则启用、is_enabled、HIS 分值、qc-ai 扣分、规则对照/映射、重复扣分、待核对、qcRuleAssessments、wenjianid_xml、ws_binglijlnr、MinIO 回读、ETL v3、frozen-catalog、unknown 归因、单项否决、danxiangfjfz、覆盖度分层报数、选例收口、binglilx 种类、原生等价 manual、签名 CA_QianMingJl、git 并行回退、.pyc 陷阱、BFF 白名单、note_score、评分表重复项。
---

# DFHIS/HIS 与 qc-ai 质控规则对照、启用与计分

来源：2026-10-23 qc-ai「HIS 质控规则对照」会话。用户先要求按 qc-ai 的 1,013 条规则启用演示文书，随后两次纠正了 agent 的方向：

- 「我的建议是保留 HIS 的扣分，但是使用 qc-ai 的评分规则，这样 HIS 这边不用改。」
- 「因为 HIS 这边是现场的规则都已经维护好了。我觉得要改就同步 qc-ai 的分数。」

同一会话用户还纠正过分类口径：「不仅仅是内涵质控需要调用大模型，规则管理下有大模型提示词的开启的规则都需要调用大模型。」

## 一、计分权威口径：HIS 出分，qc-ai 出判断

**错误做法**：按"以 qc-ai 规则为主"推导成"把 qc-ai 的分值同步进 HIS 评分项"，让现场改 HIS 评分维护。这是本会话首版方案，被用户直接否掉。

**正确做法**：

| 内容 | 权威来源 |
| --- | --- |
| 本次应评分的 HIS 项目、分值、单项否决、扣分上限 | HIS 现场评分维护 |
| 检查规则、条件、提示词、版本、启用状态 | qc-ai |
| 规则与现场评分项的对应关系 | qc-ai 本院映射（显式编码，带版本/条件/归并方式） |
| 缺陷依据 | qc-ai（原文证据或可核验的结构化事实） |
| 扣分数值 | 按 HIS 现场标准计算，模型不得自由决定分值 |
| 确认、否认、回填、正式保存 | HIS 现有页面，人工确认后保存生效 |

- 分值差异从 **HIS 同步到 qc-ai 的本院计分配置**，不反向修改现场 HIS。
- **不要把本院分值直接覆盖 `qc_rule_sys.deduct_score` 全局默认值**：一条 qc-ai 规则可能服务多家医院、多个质控类型，各自分值不同。本院配置按「医院＋质控类型＋HIS 评分项」保存。
- 同一检查在两边分值不同的实例：「31 天内再住院计划」qc-ai 默认 0.6 分、HIS 0.3 分 → 本院返回用 0.3。

**多对一归并计分**（HIS 994 项 vs qc-ai 1,013 条，粒度天然不对齐）：

| 关系 | 处理 |
| --- | --- |
| 1 条 qc-ai 规则 ↔ 1 个 HIS 项目 | 视为同一缺陷，套该 HIS 项目计分合同 |
| 多条 qc-ai 规则 → 1 个 HIS 项目 | 汇总证据，按现场「每项/每次/封顶」方式计分，**不能把各条默认分相加** |
| 1 条 qc-ai 规则 → 多个 HIS 项目 | 先裁决缺陷归属；同一事实不因多个映射重复扣分 |

## 二、规则启用：`status` 与 `is_enabled` 是两套字段

**场景**：统计"qc-ai 启用了多少条规则"、决定演示要开哪些规则、页面上显示"开启"但质控不执行。

2026-10-23 线上快照（`qc-rules-live.json`，1,013 条未删除规则）：

| 口径 | 数量 |
| --- | ---: |
| `status='开启'` | 786 |
| `is_enabled=true` | 96 |
| 实际启用且带提示词 | 96 |
| 全库带提示词 `llm_prompt_explanation` 非空 | 972 |
| 存量 `is_llm_supported='是'` | 231 |
| `status` 与 `is_enabled` 不一致 | 690 |
| 存量 `is_llm_supported` 与提示词是否非空不一致 | 741 |

**代码口径**（qc-ai 仓库）：

- 执行准入：`qc-server/app/rules/dynamic_rule_engine.py` 只认 `QCRuleSys.is_enabled == True`。
- 门诊质控：`qc-server/app/services/outpatient_ruleqc_service.py` 同时要求 `status == '开启'` **且** `is_enabled == True`。
- 分类统计：`qc-server/.../repositories/rule_category_stats_repository.py` 计数同样两个条件都要。
- 列表筛选：`qc_rule_sys_service.py` 把 `status=开启/生效` 映射成 `is_enabled=True` 作为准入；前端 `qc-web-vue3/src/pages/rule-management/api.ts` 也以 `item.is_enabled` 为权威状态。
- 单条更新会同步两字段（`qc_rule_sys_service.py` 的 status↔is_enabled 互写，注释说明与 bulk_operation 一致），但**存量数据已经漂移**，同步逻辑只保证以后不再新增不一致。

**正确做法**：

- 报"启用多少条"一律以 `is_enabled` 为准；`status=开启` 的 786 是存量虚高，不能直接全部启用。
- 批量启用规则时**同时写 `status` 与 `is_enabled`**，否则会在门诊质控/分类统计路径上被二次过滤。
- 判断是否要调用大模型，看 `llm_prompt_explanation` 是否非空，**不要用存量 `is_llm_supported`**（741 条与提示词不一致；该字段在保存时由提示词重新推导）。
- 编码比对注意尾部空格（实例：`MZ014 `），否则映射查不到。

## 三、模型分流：有提示词就必须进大模型

用户纠正了"只有内涵质控才调用大模型"的旧假设。对本次就诊适用且已启用的规则：

1. **提示词非空** → 必须进入大模型评估，分类为内涵、完整性、一致性、时效性、文书缺失性都一样。
2. 无提示词但有经过验证的执行配置（SQL 执行器）→ 用程序执行。
3. 无提示词且没有完整执行配置 → 记为**待补配置**，不能视为通过，也不能只凭规则标题臆造执行逻辑。

补充：现有 9 条配了 SQL 执行器的启用规则**也有提示词**，仍须进模型；程序只负责先算出时长、记录存在性等事实喂给模型，同一缺陷最终只扣一次。

**不要直接复用独立 LLM 链路的旧策略**：其中有"SQL 执行器排除模型""时效规则过滤""每类最多 30 条、合计最多 100 条"的截断逻辑，与"启用且带提示词全量评估"冲突。

提速放在适用范围与调度上，不靠截断规则：按文书类型、门诊/住院、手术/出院等事件筛选适用规则；同批材料一次读取、多条规则共享上下文；分批并发、已完成结果及时返回；相同就诊＋材料摘要＋HIS 计分版本＋qc-ai 规则版本复用有效结果，规则/病历/HIS 分值变化后重新评估。

## 四、HIS↔qc-ai 对照怎么做

- **两边都没有正式关联编码**：qc-ai 规则的外部 HIS 编码为空，HIS 规则的外部编码也为空，不能靠编码直接互定位，必须建显式映射表。
- **名称检索只用于产生候选，不能自动等价**。需逐项核对：缺陷含义、文书范围、首诊/复诊、触发条件、次数、等级、计分上限。
- 粒度不对齐是常态：HIS 全部评分项 1,614 项，有效且非加分 994 项；全院运行质控类型 50 的有效评分项 457 项，门诊全院质控类型 6 的 120 项。一个 HIS 项目可能对应多条 qc-ai 规则（如"诊断依据或拟诊讨论"对两条规则），不能按两条累加扣分。
- 演示启用建议的判据（不是固定数字）：保留现有 `is_enabled` 规则；补入院记录、首次病程、出院记录等演示文书缺的通用规则；缺提示词的规则先补提示词再启用。

本会话产出（qc-ai 仓库内，接手可直接读）：

- `outputs/his-qc-rule-comparison-20261023/QC-AI与HIS质控规则对照.xlsx`
- `outputs/his-qc-rule-comparison-20261023/实施方案.md`
- 规则快照：`outputs/his-qc-rule-comparison-20261023/rule-comparison/qc-rules-live.json`

**开放环**：会话结束时只完成对照与方案，正式映射落地、"确认后回填"验收仍未完成；接手先读上述两份产物，不要重新拉一遍线上规则再从头对照。

## 五、检查清单

- [ ] 报启用数量前先确认统计字段是 `is_enabled` 还是 `status`，两者当前差 690 条。
- [ ] 要启用的规则同时写 `status='开启'` 和 `is_enabled=true`。
- [ ] 调不调模型看 `llm_prompt_explanation`，不看 `is_llm_supported`。
- [ ] 分值以 HIS 评分项为准，差异写进 qc-ai 本院计分配置，不改 HIS、不改 `qc_rule_sys.deduct_score` 全局默认。
- [ ] 多规则命中同一 HIS 项目时归并计分并受项目封顶约束，禁止分值相加。
- [ ] 没有对应 HIS 评分项的 qc-ai 检出只展示建议，不回填扣分。

## 关联技能

- AI 质控完整调用链、三道闸门、规则权威源：`his-agent-platform-turns`
- HIS 侧规则引用完整性（悬挂/作废规则导致整单失败）与免凭证 ETL 通道：`dfhis-qc-rule-source-integrity`
- 扣分保存链路（dtoState 陷阱）：`dfhis-binglizk-kaifen-save`

## 六、机器核验率为零：先定位判定在哪一层丢失

2026-10-24 门诊40项实证：映射导入后，QC节点已产生5个fail和2个pass，HIS报告却全部unknown。跨语言回归复现HIS `HisQcMachineSourceVerifier` 把当时全局1013条规则数量硬编码为结果数组上限；本院规则加入后1147条触发异常，将7个已知结论降为SOURCE_FACT_UNVERIFIED。修复使用有界协议容量，并保留重复ID、定义摘要、证据和来源范围校验，不能删校验换通过。

操作顺序：
1. 先用同一任务句柄只读比较QC节点machineAssessments/qcRuleAssessments、HIS接收后machineAssessments；记录每层已知状态和原因计数，不另发模型掩盖差异，不导出token/正文。
2. 节点已知而HIS未知，优先检查反序列化容量、字段合同、独立事实核验、原始文书引用；不能先增加映射或改提示词。容量测试需覆盖全局+本院规则总数以及重复/超限负控。
3. 节点unknown时再区分模型unknown、未调用模型、来源未取得、适用性缺口。聚合器不能因为没有已完成事实引用就把模型unknown伪报为文书类型缺失。
4. 原字段已迁移不代表判定链已接好。首诊案例中raw初诊/挂号列已存在、ETL源观察也已包含，但目录sourceContract没有该family/fieldProvenance，仍无法判适用性；补源合同前必须核真实view定义摘要/原表达式与本次sourceObservation一致。不要从CASE ELSE“复诊”显示值推raw0。
5. 发布至少包含代码、目录配置、本次完整来源、HIS独立接收核验四个环节；使用固定病例和不同初/复诊病例跑完整原项目集合。单测或配置导入只是中间门禁，不能替代真实主链结论。旧ETL快照缺sourceObservation时必须经原补采链刷新，不能伪补证明。
6. 用户要求持续解决覆盖率时，修一层发现下一层缺口就继续定界和修复；不得每轮只报告“未达标”后停工。真实缺陷也属于已完成核验；不为目标数把缺陷改通过。质量核验与可计分资格须分别如实说明，不用缺分配置掩盖已经完成的质量判断，也不伪造现场分值。
7. 若验收明确要求“90%必须同时具备计分条件”，质量已知但缺合法分值的项目不能计入目标，NA也不能绕过计分缺口。页面同时展示质量核验与可计分核验，始终保留原全集分母。先核普通分、单否分、等级、计分说明及原生算法；分类封顶不能继承成单项分值。公开近似标准不能直接套给本院，尤其分类分值或条款拆分不一致时。没有权威依据则保留配置缺失，不补0、不均摊、不缩分母。
8. 程序已独立核验初复诊适用性时，内容QC提示词不要再次强制模型从未提供的正文中证明该枚举。把内容原子限定为内容子检查，外层仍要求适用性和内容全部完成，缺原始枚举继续unknown。2026-10-24真实同病例14/40含计分资格、页面与接口计数一致；该证据只说明链路和计数，不代表已达90%或临床准确率已验证。
9. 任务已处理完整原项后仍TASK_RESULT_UNAVAILABLE时，不要直接认定模型失败。先记录仅固定技术码/代码位置/计数的诊断，不输出异常原文或病历。2026-10-24住院同真实结果A/B复现：完整blocked配置使结果1119308字节，触发原1MB限制；将唯一已审blocked配置保留编号和定义摘要后为783019字节，同旧校验器通过。所有153原项、1153 QC结果、已执行证明和模型调用仍保留；重复映射不得压缩掉而隐藏歧义。先清理无执行证据的重复配置载荷，不以截断原项/证据、删除适用模型调用或无界扩容解决。
10. 页面不能只改总计数却仍按旧数字评分的pendingItemCount显示“待人工核对”。机器unknown与原评分unknown是两种口径。逐项机器结论应在原规则卡片只读显示，明确没有扣分建议的检出不能自动变成评分行；确认仍只处理原生backfill。展示前核对当前患者、就诊、场景、质控类型、task/runId与原树完整ID集合；仅ID集合一致不够，因为不同患者使用相同评分表。筛选不改完整分母，暂停或失效结果不冒充当前结论。

证据：qc-ai `artifacts/his-qc-outpatient-coverage-20261023/machine-adapter/ROOT-CAUSE-DIAGNOSIS.md`、`node-result-diagnostic.json`、`FIRST-VISIT-SOURCE-VERIFICATION.json`。以上根因有同任务双端及跨语言测试实证；各阶段实际发布/验收状态以当前工作区回执为准。


## 7. Repeated suggestions and internal score leakage (2026-10-24)

Evidence: qc-ai artifacts/his-qc-outpatient-coverage-20261023/machine-adapter/scoring-audit/. User screenshots and read-only DB proved three active proposals for the same visit/item/document across runs. Some generated reasons stated 1.0 while native values were 10/15/25. All forty native score contracts matched the site mirror.

- Internal QC unit values and global defaults never determine native deductions. Generate public numeric explanations from the native contract; preserve clinical measurements and exact evidence.
- Distinguish pending AI proposals from saved formal deductions. The reported cases had zero formal score rows; do not claim a saved 75-point deduction from three pending 25-point proposals.
- runId:itemId identities provide only within-run idempotency. Verify cross-run reconciliation by tenant, visit, scene, original category/item, document/type, task version and review state. Preserve history and reviewed records. Retired old-run retries must not retire the current run, and the same reviewed defect must not become adoptable again. Test concurrent runs and cross-scene isolation.
- Verify persistence, reads and adoption together; a frontend-only duplicate filter is insufficient. Pass/unknown in the current run must not retain stale pending failures.
- Native item values and category caps can differ: the observed item is 25, its category cap is 20. Preserve the original contract and test native capped accumulation; never sum three proposals into 75 or silently change the native item to 20. Native veto code can have separate fixed behavior; test it before claiming a final score.
- Different QC codes can describe one defect. MZ022 already delegates complete physical-exam absence to MZ018, yet the consumer accepted both failures. Apply reviewed same-document precedence; do not suppress independent defects in other documents.
- Compare displayed chart material with scored material. A saved MZBL body can omit dynamically rendered diagnoses/orders. Missing dynamic material cannot prove absent diagnosis/treatment, and table presence alone cannot prove that a document records it. Block unsupported absence deductions until the complete authoritative scope is verified.

- LC truncates kouFenSm to the first 300 UTF-16 code units while the node accepts 500 characters. Put native amount/cap/occurrence explanations first and test after the actual LC limit, including supplementary Unicode characters. Do not rewrite clinical evidence to make the explanation fit.
- Blocking an unsupported numeric mapping alone does not block its machine finding. When dynamic source coverage is unverified, mark both the scoring mapping and the exact machine execution gate pending; otherwise the UI can still label a false absence as a verified defect.
- An initial page can load historical engine rows without a current task. They must not default to adoptable confirmation. Verify initial-open, reload, select-all and confirmation paths, preserving manual scoring and reviewed history.

- A fresh run exposed a new unsupported 50-point allergy proposal despite an explicit same-record drug-allergy denial. The old numerical mapping searched for a homepage field while the unified complete-rule checker used a different scope. Fixing units/deduplication alone does not prove clinical trigger correctness.
- For an item with a unified machine contract, automatic numerical fail requires a verified machine fail and native scoring eligibility. Pass, inapplicable, not-due and unknown cannot produce an automatic debit through an older mapping. Withhold such numeric failure prefixes until the final complete-rule verdict; a later conflict cannot safely revoke an immutable published prefix. HIS must apply the same guard after independent source verification, rather than trust a node version flag. Review missing-field vs known-empty-field scope explicitly and retire unsupported unreviewed proposals without changing formal scores.

These are verified incident findings and acceptance requirements. Deployment/completion status must come from the current release receipts.


## 批量预计算与HIS即时取用必须验收同一完整结果（2026-10-24）

用户纠正的目的：批量质控用于提前完成耗时评估，稍后从HIS发起时直接取得有效结果；仅有QC任务中心“执行完成”和问题统计不等于业务闭环。

- 先区分存储：QC执行历史`his_qc_execution_record`、批次`qc_batch_job/item/attempt`、QC问题投影与`his_qc_problem_link`，均不是HIS待审建议表`df_yiliaogl.blzk_bingliaipfmx`。`projection_status=done`只证明QC统计采用，不能证明HIS已签收。
- 复用要保存可核验的完整有界响应及证据，不从脱敏摘要拼造完整证据或直接SQL塞入HIS。完整缓存只留医院节点、加密、有期限并物理清理，执行审计历史保留；正式评分仍须走原HIS人工确认。
- 同院、患者、就诊、场景、原质控类型、完整原规则/金额/适用性/来源范围、当前目录与引擎版本必须匹配，读取时重新核验原材料和时钟条件。相同就诊ID绝不足够；`partial`含待核不是全通过。取消、过时代次、缺失来源和未完整保存证据的旧批次不能伪装命中。
- 同范围已有已完成批量却证据不完整/合同不一致时，返回明确“不可复用”原因；不要暗中重跑模型掩盖对接缺口。确有材料/规则变化时才按新输入评估；正在执行的同一批次应复用进度，避免并行重复推理。
- 完整跨端输入实际对照不可省：batch若缺`nativeRule`观察、HIS原项目顺序或门诊审核上下文，合成测试同一个payload虽能命中，现场仍会miss。原绑定只观察`unverified/manual`不构成执行授权；缺/废规则保持人工核对。不可删除nativeRule、分值、时点或顺序硬凑命中。
- 原项目顺序可能影响缺陷归并。原LC的分类ID/分类序号/项目序号稳定排序存在并列时，沿原查询读序并绑定其来源摘要，不能擅加项目ID优先级改变原序。以原HIS真实接口逐项、逐序对照，不能只比较ID集合。
- 发布前同时核对API与独立Worker的实际引擎指纹/完整模块合同；健康和Worker在线不代表兼容。新表迁移、保存期限配置和定期过期密文清理须与生产者/消费者接线一起交付。
- 完成标准：一次真实批量预计算后，原HIS入口连续取两次，量测返回时延、预计算来源run/时间、实际模型请求增量0、原项目全量/待核保留、HIS待审建议不重复及正式评分零自动写；重启、来源变化与失效对照也要有运行回执。不能用本地测试、组件存在或“旧批次已完成”替代真实跨端验收。

来源：用户对批量目的的明确纠正；代码/数据库/Worker日志三方核对证实旧流程只投影QC统计、HIS建议无记录；真实原规则定义与153项顺序对照发现输入差异。仓库证据入口：`requirements/his-qc-batch-20261024/PRECOMPUTE-CONTRACT.md`与`artifacts/his-qc-batch-his-results-20261024/`。具体部署完成状态以独立运行回执为准。

## 2026-10-24 批量链路：规则导入对齐与映射桥断裂

来源：2026-10-24 3199 批量质控会话（qc_rule_sys 导入 → 216 vs 165 质疑 → 批量任务 153 项全待核对 → 参照代码质控收敛通道）。3199 真实 PG 实例判定与登录见 [qc-ai-199-preprod](../qc-ai-199-preprod/SKILL.md#3199-qc-server-实连-pg-的判定法与登录2026-10-24-实证)。

### 各接口规则加载口径差异（补第二节，报数/排障先对口径）

| 执行链路 | 规则加载口径 |
| --- | --- |
| `/full-rule-qc/analyze` | `is_enabled` **且** `status='开启'` 双条件 |
| `/qc/check`（动态引擎） | `is_enabled` 且 `rule_definition` 非空 |
| 批量 ETL 执行器 | `is_enabled` 即可调度（165 条全部可调度） |

用户问"实际开启应该是 N 条"时：先在两侧（源文件+真实库）把 `is_enabled`/`status`/带提示词/`is_llm_supported` 各口径全量数一遍再对答案；N 对不上任何标准口径时**请用户给出处**（页面筛选、演示清单还是字段口径），不要猜。2026-10-24 实例：165 最终 = 现场规则管理页"状态=开启"的编码集合（页面状态筛选映射 `is_enabled`，`qc_rule_sys_service.py`）。

### 启用集合对齐操作法（多退少补到同集合，不是凑数字）

- **SQL配置数与启用数分开核对（2026-10-29实证）**：SQL载荷在`qc_rule_exec_config.config_json.check_sql`，不是`qc_rule_sys.rule_definition`。按规则编码连接旧库与当前库，分别核配置载荷、关联ID和`is_enabled`；配置`is_active=true`不代表父规则已启用。旧3308 MySQL与3199均有9条完整相同SQL，但3199只2条父规则启用；另外7条的`last_modified_by=site_sync_20261024_restore`，是10月24日集合对齐状态。默认“状态=开启”叠加SQL筛选显示2条，清空状态才显示9条。不能为对齐SQL数量直接重启用历史停用规则；证据`qc-ai/artifacts/rule-sql-mysql-comparison-20261029/`。

- 把目标库 `is_enabled` **精确对齐目标编码集合**：集合内置 true、范围外未删除规则全部置 false；目标是以编码集合为单位一致，数量自然对齐。
- **只停用不删除**（用户明确纠正：曾把 124 条范围外规则软删，后恢复为 `is_deleted=0, is_enabled=false`）；改动行统一 `last_modified_by` 标记（如 `site_sync_20261024`）供追溯；改前先导出启用快照备份。
- 改完引擎实时生效（无需重启），页面刷新即见。

### qc_rule_sys 从 MySQL 导出文件幂等导入（3199 真实库）

- 逐行 `NOT EXISTS(qc_point_code)` 防重（幂等，重跑不重复）；业务键是编码不是 id。
- 该库历史导入把序列留滞后：先 `setval` 再插；与现有 id 冲突的行改用序列自增 id（业务键不受影响）。
- 源侧 `is_deleted=1` 的行原样保留带入（不参与执行），`is_enabled` 按源侧保真。

### 映射桥 ID 代次断裂 → 批量任务全部"待核对"

**症状**：批量任务明细全部 `succeeded`，但 `machine_coverage` 呈 `totalItemCount=153, decidedItemCount=0, unknownItemCount=153`，模型 0 次调用、无任何依据。

**根因**：每条 HIS 评分项要机器判定，前提是 `his_qc_etl_rule_catalog` 里有 exact binding 已核验映射（匹配键 = 项目 ID + 评分分类 ID + 一二级分类名 + 项目内容 + 分值，完全一致才算）。HIS 侧在某次目录导入之后**重建过一轮评分项目**（旧 ID 4101/4134/4157… → 新 ID 6077/6532/6577…），旧目录映射与新冻结配置重叠度为 0 → 全部匹配不上。

**判别顺序**：先查执行明细状态与 machine_coverage 计数（排除"执行失败"假象），再对比目录映射用的项目 ID 与任务冻结 `source_contract` 里的项目 ID 是否同代次；同库不同代次 ID 共存是 HIS 重建配置的信号。

**修复**：用当前 HIS 配置重新生成并导入映射目录（按新项目 ID 重建+核验）后重跑；或走未核验原生通道（见下）。诊断入口 `his_qc_etl_evaluator.load_catalog` 链路。

### 评审后目录补丁与评分组扣分门（2026-11-09/10 实证）

**场景**：把已评审的机器映射/评分组写进 `his_qc_etl_rule_catalog` 单表 JSON，并确认新评分组真的能扣分（而不是只出现在建议里）。目录可能同时被其他批次/会话修改。

**错误做法**：直接 `UPDATE catalog` 不核 revision、不锁行；只改 `qcRules` 漏改同内容的 `hospitalLocalRules`；以为 `mappingGroups` 里有记录就会扣分——`_group_premise` 任一条件不满足都会降为 unknown 建议；分值为空时补 0 或放宽 gate 凑扣分。

**落库姿势**（可复用脚本：`artifacts/his-qc-mapping-ledger-20261107/apply_catalog_patch.py`、`apply_scoring_groups.py`）：

1. spec 钉死 `hospitalId` + `catalogRevision`；事务内先 `pg_advisory_xact_lock(hashtext('<ledger-name>'))` + `SELECT ... FOR UPDATE`，revision 不符立即退出，防覆盖并行批次。
2. 改前逐项断言：`qcRules` 与 `hospitalLocalRules` 同名规则逐字段相等（两边同改）；mapping 以 `pingFenXmId`+`mappingId` 定位；评分组只接受单 atom + 非空 `fenZhi`，且 atom 的 `expectedDefinitionDigest` 等于规则当前 `definitionDigest`。
3. 写前 `validate_reviewed_machine_mappings` / `validate_qc_catalog`，`revision = content_digest(catalog)`；先 `DRY_RUN=1` 输出 changed/newRevision 不落库；备份 `/tmp/catalog-backup-<旧 revision>.json`（0600）后同一事务写。
4. commit 后开新 session 回读：断言补丁字段/评分组已在、`revision == content_digest(readback)`，输出 backup sha256。只动目录 JSON，不碰 HIS 分值/存量 run。

**评分组扣分门**（`his_qc_etl_qc_rules._group_premise`，全满足才扣，否则 unknown 建议）：

- 原 HIS 项 `fenZhi` 为空且非单项否决 → 不猜分值，不扣；且原 HIS 项须声明 `qcAiMappedEvaluation=true`，否则不替代原执行算法。
- `reviewed=true`、`aggregation='once'`、`maxDeductScore == rule.fenZhi`；`reviewRelation ∈ {equivalent, sufficient_condition}`；`qcCodes` 不在 `definitionDriftCodes`。
- `scoringGroupScope='same_document'` 时：`scoringGroup` 非空、`duplicatePolicy='first_selected_item'`、仅 1 个 qcCode、`scoringGroupOrder` 唯一非空且与原 HIS 项目顺序一致。
- `conditions` 只允许 `requiresSameDocument/firstVisitOnly/followUpOnly/afterDischarge/event`；`event` 仅 `discharge`；带未核验 `evidenceRequirement` 不扣。初诊/复诊条件缺门诊就诊来源或无法证明 → unknown，不默认适用。
- 机器负向守卫：机器检出仅在 `scoreEligibility='eligible'` 时才升级为扣分建议；HIS 扣分还要求失败结果带非空原文证据、`recordId/documentTypeCode` 落在本项原 HIS 允许范围内，否则保留 unknown。
- 同一 qc-ai 缺陷按 `(qcPointCode, recordId, documentTypeCode, evidence)` 只消费一次；`scoringGroupScope='same_document'` 的归并键再带文书身份，跨文书不重复扣。`partialScoring`/`requiresManualOccurrenceCount` 走次数人工复核，策略是「一次已核验发生，不猜倍数」。

证据提交：`b1ddcd8b`（评分组）、`73bfd08d`（文书见证门）、`caa8aed5`（覆盖补全）；实现入口 `qc-server/app/services/his_qc_etl_qc_rules.py`。

### 病例文书 0 条：先查医院源库作废标志（2026-10-24 实证）

- **症状**：批量病例无任何文书/依据，疑似 ETL 没同步或丢失。
- **错误做法**：直接判 ETL 故障、触发补采重跑。
- **正确做法**：先回医院源库按就诊查文书 `zuofeibz` 分布——615970 的 75 份文书在医院源库全部 `zuofeibz=1`（作废），ETL 同步 0 条是**正确行为**，不是故障。验证批量链路要换有有效文书的就诊（如 616937 有 30 份）。

### 文件型文书正文缺失：HIS 三层存储与 MinIO 回读（2026-10-24/25 实证）

**症状**：批量病例部分文书 `original_content` 为空（区别于 0 条文书：行在、正文空），规则依据"缺文书内容"类 fail；或要回答"HIS 保存文书时正文存到哪个字段"。

**HIS 病历文书正文是三层结构**（代码实证：`BingLiJlServiceImpl:515`、`BingLiWsNrListener`、`HisQcDocumentFieldsReader`）：

| 层 | 位置 | 实况 |
| --- | --- | --- |
| 对象层 | MinIO，对象 ID 落 `ws_binglijl`（如 `wenjianid_xml`） | 保存事务里正文四份 base64 上传 OSS→MinIO，**保存瞬间正文不进库** |
| 转储层 | `ws_binglijlnr`（原始 XML） | 保存后由 CDC 监听器 `BingLiWsNrListener` 异步转储；受参数「病历文书_转储文书类型」控制（管道分隔 moBanLx 匹配，现场值=4）；199 ETL 源库未配该参数 → 仅 337 份有内联正文，295 份文件型文书正文不在库 |
| 抽取层 | `ws_binglisjtq`（yuansudm/yuansumc/yuansuzhi） | **形同虚设**：199 库仅 9 行、覆盖 3/613 份文书，只服务个别配置了"数据抽取"的模板（如 VTE 评估），不要指望它当字段层 |

**真正的字段层不在表里**：`wenjianid_xml` 对象就是病历 XML（`<doc><node name=.. code=..>`），结构化字段＝输入域元素（`xElement` 且 `xsi:type` 含 `xinputfield/xtextfield`，判定见 `HisQcDocumentFieldsReader.java:185`）；HIS 自家 AI 质控取字段就是 `downloadFileBytes(WenJianId_Xml)`（≤400KB）解析输入域，不需要单独的字段表。

**补正文两条路**：

1. **现场补转储**：HIS 有 `updateCdcBingLiWsNrByReq` 接口按请求补转储（本次 295 缺口中 214 份可补）；或现场把「病历文书_转储文书类型」参数覆盖到所需 moBanLx。
2. **ETL 侧 MinIO 回读（已实现，提交 `9f17d00a`）**：住院同步后按 `ws_binglijl` 对象 ID 从 HIS MinIO 读回原始 XML 写 `medical_record_patient.original_content`。MinIO 对象内容与 `ws_binglijlnr` 内联正文**同构（原始 XML），直接写不转换**；一次回读两层收益：全文层（引擎侧统一去标签清洗）＋字段层（解析输入域 `{code,name,value}`，"主诉超 20 字/过敏史未填"类字段规则可程序直判，不烧模型）。

**实操细节（199 环境）**：

- MinIO：`http://192.168.199.102:9000`，199 测试凭证 minioadmin/minioadmin（用户 2026-10-24 提供，现场凭证另询），boto3 S3v4 签名。
- `qc199-pg-qc-server` 容器**无 pip3/boto3**：MinIO 对象在容器外（宿主机/本机）拉取成 JSON 再传入，容器内脚本只用 asyncpg 落库，不要试图在容器里装包。
- 查转储参数/正文分布前先确认所查库环境——199 ETL 源库 ≠ 现场生产库，见 [qc-ai-199-preprod](../qc-ai-199-preprod/SKILL.md) 的 ETL 数据源口径。

### 未核验原生通道与缓存失效（2026-10-24 改造）

- 批量 ETL 执行器（`his_qc_etl_qc_rules.py`）：启用规则在目录未核验通道（scenes/documentTypeAliases 为空）时，按**规则自身文书类型 + 双场景**原生匹配 ETL 快照文书直接调度执行，不再要求先有"已核验映射"；HIS 评分映射闸门不动。逐规则结果落 `evidence_manifest.qcRuleAssessments`，前端结果页"qc-ai 规则执行"区块展示。
- **预计算复用键含引擎源码哈希（`engine_revision()`）**：部署新引擎代码后旧结果（如 0/153 全 unknown）不会被复用，重跑即真实执行——验证新代码不用先清缓存，但也意味着改引擎必然全量重算，评估耗时按此预期。
- 字典扩通道：`hospitalDocTypes`（code↔name）参与文书类型匹配时注意医院字典编码与规则 `doc_type` 的名称对齐。
- 挨个调用既有散接口（`/full-rule-qc/*`、`/qc/check`、`/llm-qc/*`、`/outpatient-qc/*`）不可行：数据源口径不同（批量数据在 ETL 冻结快照）、结果进不了批量链路（不写执行记录/证据/预计算复用）、每例每接口独立模型调用成本高。

### qcRuleAssessments 逐规则归因与复验口径（2026-10-24 实证）

用户方向纠正：规则与 ETL 数据齐备时，先让**启用规则走未核验原生通道出结果**，不要以"HIS 映射未核验"为由让全部项目停在待核对；映射门禁与原生执行并行，互不阻塞。

- **fail 归因先分类再修**（616937 全规则复跑 1260 条 qcRuleAssessments：24 fail / 15 pass）：
  - `MODEL_ITEM_BUDGET_EXHAUSTED`＝批量模型预算/超时耗尽（默认 185s/批 8 项）——调批超时/批大小可快速压降；预算旋钮已可配但**默认保持不动**：改默认值要 recreate 容器，有丢 docker 网络别名风险（见 [qc-ai-199-preprod](../qc-ai-199-preprod/SKILL.md)），演示后再评估。
  - `MODEL_ITEM_SUBMISSION_INVALID`＝本地模型输出不合规（引文伪造/项目缺失被独立引文与 ID 校验拒绝）——只能校验拦截+重试，短期清不了零，**不要放宽校验换通过**。
- **unknown ≠ 失败**：616937 的 150 条 unknown 中 131 条是模型**合法返回 unknown**（证据不足、带临床说明）。归因时把「模型合法 unknown」与「未调用/缺依据/真失败」分开统计，不能混为失败率，也不能据此判定链路故障。
- **存量 run 是冻结的（dsh 口径）**：reason 文案/引擎逻辑改动后，已落库的 qcRuleAssessments **不会回填更新**；验证新文案必须**新建批次重跑**（预计算复用键含 `engine_revision()` 哈希，新引擎下自然真实执行）。不要改存量数据凑验收。
- 结果页「qc-ai 规则执行」区块验收口径：默认隐藏未启用规则、fail 排最前、fail 原因+原文引文首屏可见，页面计数与 qcRuleAssessments 落库行数对得上。

## 2026-10-26 结构化取证语义

- 门诊编辑器简文本不一定含动态诊断和生命体征；必须读取 ETL 结构化字段并标明独立来源，经 BFF 原源摘要核验，不能伪装成正文引文，也不能仅据正文缺字段判“无诊断/无体征”。
- queZhenBz 打印原码：1 追加问号，0 不追加。遗留 confirmed 字段是原编码，不可布尔化成 0=疑诊。
- wanChengJz 首次完成保存 shouZhenSj，状态3=完成接诊，不是病历签名或归档。ETL timestamp 原精度单独保留，原 HIS HTTP 真实只有秒级，不能补 .000；临界一秒、倒序和同秒无法判序仍待核验。
- 无 qc-ai 规则不判断，6019–6029 与证据不足待核验分开，不猜6029五项标准。模型漏项属于执行失败而非缺临床材料；多项一起纠正仍漏项时，使用同一预算内每项一次的单项纠正，严格校验不变。
- 证据：qc-ai69af2ed5/06cd9ff5、BFF55ff291，docs/verification/qc-evidence-20261026。

## 2026-10-26 共享门诊文书、勾选态与完整输入实证

- 门诊原评分同时可能绑定 zj_jiuzhenbl 原生整篇及 ws_binglijl 的门诊共享文书。仅同步 MZBL 会漏 MJZBL；按 patient+visit+campus+scene+有效状态取并集，原生伴随片段按 wholeDocumentRows 的模板+保存批次归组，不当成独立整篇。文件回读也必须按 scene 选择目标表与精确元数据；无 XML ID 时检查是否有真实正文文件 ID，不猜路径。
- 旧 `<doc><node checked="false">` 不是普通文本字段。原 RichEdit parseSimpleNode 只有字符串 true 表示选中。保留已选/未选边界，未选模板内容不是患者事实；不通过忽略属性来凑解析成功。来源 web/base/df-web-signature-service/public/emr-editor/df.richedit.min.js。
- 读全 ETL 不等于模型输入已全。审核后的 requireAllOriginalBindings 必须覆盖全部原HIS绑定身份，不能被单一文书类型别名再次过滤；只在精确当前定义、ready 审核及原绑定策略下补齐，不扩大到未绑定文书。门诊、住院均适用。
- 批次状态需发布后追查，不能只凭一个病例通过宣称所有取证问题消失。本次373例中294例有效普通门诊、71例急诊、8例退诊；场景不适用与材料遗漏分开，不将急诊套普通门诊规则。5例完成后完整性门禁阻断，修复后保留已完成且原源范围未变的结果，通过 retry-failed 恢复剩余项。
- 证据 qc-ai 5b268a69/b34b8f01/34d2fb9d/fd4faad0，docs/verification/qc-evidence-20261026/shared-document-followup。

## 2026-10-26 规则整合 ETL v3：来源代次、程序合同与审核主体

来源：qc-ai 07293037/a82ba640/a1a3c7f5 与交付包 `artifacts/his-qc-integration-release-20261026/UPDATE.md`（实施合同修订10/B35）。用户口径原则（HIS 与 QC-AI 独立、数据只经外部视图 ETL 同步、不得直连 HIS 业务表）已入 memory；本节是实施层纪律。

- **来源代次迁移**：新来源适配器 `dfhis-etl-rules/1` 经独立 `qc_rule_configuration` UUID 任务取完整配置、落七张整合表。**旧来源不能改个标签冒充新来源**——切换=注册新来源代次后重新采集→逐项 review→独立主体 attest→校验→编译→发布→回读，旧快照不继承；旧 embedded 回执只证明历史输入，不充当 fresh 回执。
- **程序合同不造提示词**：`section_presence.v1`、`section_max_length.v1`、`first_visit_applicability.v1` 是已注册且经审核的独立程序定义，不生成伪提示词；没有真实 QC 程序定义的项目保持 blocked，不从 HIS 标题造规则。适用性 NA 不是临床 pass。含程序 release 显式用 `his-qc-frozen-catalog.v3`，但纯文本项仍按自己的完整文本来源合同核验——不得因整体 v3 版本丢弃文本检查。
- **same-operator 审核纪律（a82ba640）**：采集与 review 为同一主体时，仅在显式授权下允许且必须落审计；缺独立审核主体时不得用合成账号/本地测试冒充现场通过（199 当时仅一个启用管理员主体，是已知现场前置）。
- **本地规则捕获去重（a1a3c7f5 fix）**：捕获快照只装完整本地规则定义；legacy `his_qc_etl_rule_catalog` 只记 `legacy_catalog_observation.v1` 身份观察（contract_version/revision/字节量/hospitalLocalRules 摘要），**不要把 legacy catalog 其余条目混进捕获快照**——首版把整目录计入 snapshot，属重复来源。
- **发布切换口径**：七表迁移不是 platform Alembic、启动不自动建表，须受保护管理员手工执行并回读核验约束/触发器/权限；HIS BFF 配 `qc.ai.etl-task-version=v3` 与 `qc.ai.etl-projection-implementation-digest`（填 pyc 运行摘要，非源码摘要）；切镜像前确认批次无 running/queued/pausing/cancelling。就诊 manifest 含同源 `selectionObservation`，缺字段/缺元数据/源身份变化一律拒绝，不补 0、不回退 HIS 直连。
- **revision 与运行期 catalogDigest 是不同算法，不可直接互比（实证返工）**：发布目录 revision（如 `14b584a4…`）与加载实时规则后的执行摘要 catalogDigest（如 `edbe466c…`）本就不同值；提交后临时校验脚本曾把两者直接比较判"漂移"，触发无谓的批次暂停请求（缺控制版本被 422 拒）。核验一律按源码真实摘要算法只读重算再比，确认新批次范围/版本正确后不重复建批次、不改旧账本。

### 事件适用性两负向态与出院/手术门禁（2026-11-11 实证，`96c1a9fb`/`beaad7db`）

**场景**：住院项目的「事件未发生/记录未到期」判定此前只有泛化 `unknown`，既无法区分「事件确实没发生」与「还没到期」，也把在院患者的空手术登记误当「无手术」扣分依据。

- **适用性是五态，不是三态**：`HisQcAssessment.status` = `pass/fail/unknown/not_applicable/not_due`。`not_applicable`=权威源已证明事件未发生（如已出院且无手术记录）；`not_due`=事件尚未到期（如本次尚未出院，出院类记录未到期）；两者都**不扣分也不当符合**。不要把「未到期」塞进 unknown——unknown 留给「来源无法证明」而非「权威源已证明未到期」。
- **权威源事实优先，不泛化 unknown**：`his_qc_etl_qc_rules._event_applicability` 只对 `snapshot.scene==2`（住院）且 `inpatient_info_patient` 恰 1 行时判；`discharge_date` 是该行权威出院标记。快照里没有的 family 是「没取到」，**永远不能用来证明缺失**——这是与「缺数据≠缺事实」同族的 fail-closed 口径。
- **手术缺失必须出院后才成立**：在院时首页未终稿、手术登记为空不等于没做手术；只有 `discharge_date` 非空且 `inpatient_surgery_info`+`mr_operation` 均空才 `not_applicable`。出院/死亡类 condition（`event=discharge`/`afterDischarge`/`death`）在未出院时一律 `not_due`，不扣分。

### 五态跨仓计数合同：NA/ND 单列，BFF 按「未判定」校验（2026-11-12 实证，199 整单「合同无效」）

**场景**：单例原质控结果含 ≥1 条 `not_applicable`/`not_due` 时，BFF 判「原质控后台任务身份、完整结果或进度合同无效，未采用结果」，整单不采用。批量链路不走该校验，所以只在单例暴露。

- **两侧口径必须一致**：引擎 `his_score_sheet.summarize_assessments` 五项计数自洽（`unknownItemCount` 只数纯 unknown，NA/ND 另计，`total == pass+fail+unknown+NA+ND`）；节点进度语义 `verified = pass+fail`、`pending = total - verified`（未判定含 unknown+NA+ND）。BFF 终态校验必须按**未判定 = unknown+NA+ND == total−verified**，不能写 `unknown == total−verified`。
- **定位手法：两侧真实数字对账**。取该次执行的 `assessments` 逐项统计（pass/fail/unknown/NA/ND），与 BFF 要求值相减；**差值恰等于 NA/ND 条数即命中**。不要凭报错文案或「以前好了」推断——本次前一轮曾误判为「重启后的残留横幅」，实际是本次运行被真实拒绝。
- **修复位置**：`df-bff-binglizk` `AiQcOriginalTaskService` 两处终态校验（进度快照 + 终态结果）。`AiQcRunService.requireOriginalStructure`/`finish()` 的覆盖断言是**另一处**，已有 `8da80dc` 修过，别混为一谈。
- **不动 HIS 对外语义**：页面/统计依赖 `unknownItemCount`，只修校验公式，不把 NA/ND 折进 unknown。
- **合成用例注意**：BFF 单测常用「只有计数、没有逐项行」的假结果，校验若强制逐项统计会把这些存量用例判失败。口径应为「节点自称计数为主 + 逐项行存在时交叉核对」。
- **回归口径**：BFF 存量坏测试约 115 项，改动前后须**逐项清单比对 NEW=0**，不能只看总数相等。

### 目录写线纪律：门禁清除与关系转换（2026-11-11 `artifacts/his-qc-coverage-20261111/`）

**场景**：把已审但卡在 executionGate 的 complete-atom 规则接入评分组，或把 `sufficient_condition` 升级为 `equivalent` 让全项通过的规则直接判符合。脚本 `wire_event_rules.py`/`convert_relation.py`/`align_groups.py`/`enable_and_convert.py`，spec `relation_convert_spec.json`。

- **事件门禁冗余时才清除**：仅当规则自身读原文并自行判适用性（`completeJudgementAtoms≥2`、digest 与 mapping atom 相等、fenZhi 非空非否决），事件事实门禁才与逐例模型+原文证据守卫重复，可清；清后 `sourcePolicy.kind` 收敛为 `original_document_text`。条件来源仍缺的项运行态仍返回 unknown，不靠补丁造适用性。
- **`equivalent` vs `sufficient_condition` 的升级判据**：仅当 `completeJudgementAtoms` 声明该已审完整规则覆盖原 HIS 整项要求，且全项通过＋证据属本项原文范围时才升级 `reviewRelation='equivalent'` 判符合；只覆盖部分条件的保持 `sufficient_condition`，检出只留建议不判符合。
- **目录补丁沿用既有姿势**：`pg_advisory_xact_lock` + `FOR UPDATE` + revision 钉死 + `qcRules`/`hospitalLocalRules` 双库同改 + `DRY_RUN` + 备份回读（见上节「评审后目录补丁与评分组扣分门」）；`reviewNotes` 追加事件/关系核验依据不覆盖原文。

### unknown 治理五桶归因（2026-11-11 71 项实证）

**场景**：批次跑完后大量项目落 unknown，需要逐项归因并决定治理动作。产物 `artifacts/his-qc-coverage-20261111/unknown-governance-71.md`。

**错误做法**：把 unknown 当规则缺陷或失败率；把「患者无该临床事件」当可修配置缺口；把「缺分值」当可补 0 的配置项。

**正确做法**：按五桶归因，每桶治理路径不同：

| 桶 | 含义 | 治理动作 |
|---|---|---|
| ① HIS 配置侧 | 原 HIS 评分表未给分值（fenZhi 空）或未声明 `qcAiMappedEvaluation` | 由 HIS 维护方补齐，qc-ai 不代造分值/不代声明 |
| ② 材料侧 | 本项所需原 HIS 文书未取到（ETL 未同步或源端缺文书） | 源端补齐文书并经 ETL 回读，非规则问题 |
| ③ qc-ai 映射侧 | 机器映射已导入但执行门禁未过（签名渠道/原文范围/事件时钟/字段原子/原始配置范围未核验） | qc-ai 逐项核验门禁，可证者转 ready |
| ③-b-1 事件受限 | 适用条件要求某临床事件已证实，本队列患者无该事件 | **合理 unknown**，须选含事件的真实患者覆盖，无法靠改规则消除 |
| ③-b-4 规则未启用 | 规则存在但 `is_enabled=false` | 唯一纯配置项，启用即可 |

**优先级**：①+③-a+③-b-4 可工程治理（39/71）；②+③-b-2+③-b-3 需源端数据（11/71）；③-b-1 需选真实患者（21/71）。unknown ≠ 规则不可用——引擎对「材料不足/事件未证实」一律不推断、不扣分，保留 unknown 待真实依据。

- **选例边界指针**：给 ②/③-b-1（材料/事件受限）挑真实患者前，先读 [qc-ai-199-preprod](../qc-ai-199-preprod/SKILL.md) 的「199 ETL 数据边界」节——环境受限时继续追加患者不改变判定（2026-11-11 覆盖收口实证）。

### A 类 39 项治理落地口径（2026-11-11 实证，`38cbcf09` 起）

产物 `artifacts/his-qc-coverage-20261111/a-class-39-governance-result.md`、`wire_veto_event_rules.py`、`capped-score-data-change.sql`；对照批次 1131b687（修复前）vs b6a74d5e（修复后，同队列同目录）。

- **否决项永远声明不了（danxiangfjfz 坑）**：单项否决项 `fenZhi` 取自 `danxiangfjfz` 常为 NULL，而声明条件要求 `fenZhi` 非空 → 6105/6486/6488/6526 这类否决项**结构性永远无法 declared**。修法是 `qc_batch_source.bind_document_rows` 增加「否决项」声明分支（只放宽资格，扣分仍走完整核验链），不是改声明 SQL 补分值。部署后须用有文书/无文书两个真实患者复验：有文书的 declared=true、无文书的保持未声明才算对。
- **封顶项分值只写在评分说明 → 已改为代码侧推导（2026-11-12 撤回 SQL 数据变更）**：如 6566/6587/6588/6593/6595，机器可读列 `fenzhi` 为空但说明含「0.075分/项」「减至X分」。**错误做法（已撤回，勿再走）**：备好的 `capped-score-data-change.sql` 计划写 `fenzhi=0.075`——两条独立硬阻塞：① `blzk_pingfenxm.fenzhi` 是 `numeric(10,2)`，写 0.075 会被四舍五入成 0.08，把 HIS 权威分值改成错误金额且 HIS 全仓无「封顶/减至」解析逻辑，改列即永久失真；② 源账号 `df_waibujk` 对该表 `has_table_privilege(UPDATE/INSERT)=false`（仅 SELECT），脚本在现有通道下根本执行不了。**正确做法（已实现，不改 HIS 任何数据）**：`qc_batch_source.note_score()` 忠实读评分说明——仅当 `fenzhi IS NULL` 且非否决项才推导，`fenzhi` 非空一律以它为准；说明中混用多种计分单位（每处/每项）、多个每项金额、多个封顶值、封顶<每项金额、金额 0 或非有限值时一律不推导（保持 unknown/人工）。推导结果写入回执 `noteDerivedScores` 与目录 `scoreDerivation` 溯源，`rawScoreContract` 保留 HIS 原始行（`fenzhi` 仍为 null）。全院 1268 条说明实测：339 条与 fenzhi 一致、13 条不一致且全部 fenzhi 非空（不触发）、20 条 fenzhi 空且非否决项可推导。目录侧用 `apply_note_scores.py` 同步刷新冻结 exact-match 副本的 `fenZhi` 与 match 摘要（带 revision 守护+备份）。封顶安全性：既有 `one_verified_occurrence_no_guessed_multiplier` 策略一次只扣一个每项单位，天然落在封顶内，发生次数仍由人工核对不猜倍数。
- **否决项事件门禁接线姿势**：6501/6505 类「唯一阻塞=事件事实门禁」的纯否决项，运行时引擎会按规则自身 condition 注入权威事件事实（`_event_structured_context`），事件未证实即返回 unknown，事件门禁与逐例模型+原文证据守卫重复 → 可清。参照已核验否决模板 6526 建 equivalent 分组且 **`maxDeductScore` 不设**（数值扣分仍归原 HIS 否决规则，qc-ai 只判符合/缺陷并带原文证据）。
- **平台审计先于治理**：`qc_source_evidence_audit.audit_blocked` 干跑判据 CLEARED=0 时，剩余门禁项就不是「改代码能通」——需签名渠道证据/精确文书范围/字段原子/HIS 原条款范围解析等外部输入，强行清门禁=无原文证据产结论=伪造，不做。
- **回归对照口径**：同例对齐只取两批都成功的就诊；`BATCH_ETL_MATERIAL_INCOMPLETE` 发生在取源阶段（`unavailable_documents`），在任何规则执行之前，与声明资格/规则启用无因果关系——失败计数波动先归到取源波动，不算修复副作用。

### 覆盖度分层报数与选例收口判据（2026-11-11/12 实证，`artifacts/his-qc-coverage-20261111/final-153-coverage-report.md`）

**场景**：要回答「153 条 HIS 规则到底覆盖了多少、剩下的还差什么、还要不要再加患者」。

**错误做法**：拿单个批次的 `unknown` 数当覆盖率陈述；把「有权威结论」与「有判定」混成一个数；把仍未决的 68 项写成「规则不可用」；材料不足项反复换患者换规则直到出结论。

**正确做法——四层固定口径报数**（分母恒为 153 原评分项全集，不允许缩成「有分值可判」的子集）：

| 层 | 口径 | 2026-11-11 实测 |
|---|---|---|
| ① 登记 | HIS 原评分表项目全集 | 153/153 |
| ② 有判定 | 产出 `pass`/`fail` | 81/153 |
| ③ 有权威结论 | ②＋`not_due`/`not_applicable`（权威源已证明未发生/未到期） | 85/153 |
| ④ 仍未决 | 需外部输入（配置/材料/事件/能力） | 68/153 |

- `not_due`/`not_applicable` 计入「有权威结论」但**不计入「有判定」**，两者都不扣分也不当符合（语义见上节「适用性是五态」）。把 85 直接说成「85 条已判」是虚报。
- 报数必须**跨全部有效批量执行记录聚合**并显式排除 buggy 批次（本次排除 `766fcfe3`）；单批的 unknown 数既不是覆盖率也不是分母。
- 68 项仍未决对外必须写成「配置/材料/事件/能力输入缺口，非规则不可用」，并按五桶归因给出责任侧（见上节「unknown 治理五桶归因」），不写成失败率。

**选例收口判据（可复用）**：目标事件类型已被真实患者覆盖、且**连续两批选例 0 项由 unknown 转判定**（本次 `015760a8` 8 例 + `e2829b90` 6 例，成功评估 11 例，B 类 11 项 + C 类 21 项全部仍 unknown）→ 判定为**环境数据边界**，收口，不再追加患者；判定依据是「事件事实 + 对应原文」双命中在源侧不可得（源侧材料边界见 [qc-ai-199-preprod](../qc-ai-199-preprod/SKILL.md)）。继续追加患者不改变结论，属无效工作量。

- **材料到位仍不推断＝质量门，不是缺陷**：`7137` 主诉雷同——两次入院（2129842/621237、2129946/622633）均已投影（入院记录原文 8–11k 字符），规则也取到双方主诉，结论仍是「资料不足」。引擎不据单边或不足材料下判定，这是 fail-closed 质量门；不得因此改规则、换模型或放宽阈值。
- 判据落地顺序：先按五桶归因确认该项属「材料/事件受限」而非「门禁/配置可修」，再决定是否值得选例；否则会把环境边界误当工程缺口反复返工。

## 2026-11-12 覆盖收口终版：订正口径与原生能力边界（`final-153-coverage-report.md` 重测订正版）

本版为 2026-11-12 重测订正，替代上节「覆盖度分层报数」中的旧数字。

### 终版四层数字（批次 `3218582aa709…`，8 例，catalog `1ff35dfd…`）

| 层 | 口径 | 数量 |
|---|---|---|
| ① 登记 | 本次评分表项目全集 | 153 |
| ② 可执行 | `executionGate.status == ready` | 122 |
| ③ 实际调用 | 评估携带非空 `qcRuleCodes` | 118 |
| ④ 有结论 | HIS status ∈ {pass, fail, not_applicable, not_due} | 88（其中 pass/fail 75） |
| 机器层有 pass/fail | 机器侧判定（含未提升到 HIS 的） | 77 |
| 仍未决 | ①−④ | 65 |

- **未调用 ≠ 白调用**：②→③ 差 4 项、③→④ 差 30 项是引擎在证据不足时主动拒绝下结论，不是规则没跑。机器层比 HIS 层多判 2 项（6538/6546）——它们走 `structured_field_facts` 程序产出机器判定，但 HIS 层按原生口径保持 unknown，**两层不一致是设计正确的结果**。
- **同就诊对照口径**：不同批次不同 population 不能直接相减；只取两批共同就诊（597953/621590/621758 三例）对齐。净 +2 判定（+3 新增 −1 模型非确定性丢失 6089），不为保住 +3 伪造丢失项。

### 65 项未决的三桶归因（订正后）

| 桶 | 项数 | 含义 |
|---|---|---|
| GATE | 14 | 门禁未核验，引擎拒绝在无核验证据下判定 |
| MATERIAL | 48 | 所需原 HIS 文书本次未取得（再分三子类） |
| OTHER | 3 | 规则未启用 / 分值为空 / 跨就诊主诉未取得 |

**MATERIAL 三子类细分**（原「35 项」中的 13 项被错记为门禁缺口，订正后 MATERIAL=48）：

| 子类 | 项数 | 判据 |
|---|---|---|
| M1 原生等价 manual | 20 | 8 例 `originalBindings` 全部零绑定；HIS 分类声明的文书种类只有 4/5/6（检验/检查/URL），原生 AI 质控同样不执行（`AiQcOriginalRunProjection:267` 对 ∉{1,2,7} 返回 `unsupported=true` + `manual`） |
| M2 文书范围不足 | 22 | 有绑定但所需文书在本环境不存在（8 例无任何日常病程记录） |
| M3 适用事件未证实 | 6 | 有绑定且原文已读到，但适用前提无法证实（源文明确否认该事件） |

### 文书种类 4/5/6 是原生等价行为，不是 qc-ai 缺口（20 项 M1）

- **种类语义以前端为权威**（`bingLiLx.vue:438-449`）：1 首页 / 2 病历文书 / 3 医嘱 / **4 检验** / **5 检查** / **6 URL** / 7 门诊病历 / 8 门诊医嘱 / 9 门诊首页 / 10 会诊申请。`BLZK_ZhiKongBlLx.java:43` 注释写「3 检验 4 检查 5 医嘱 7 URL」是陈旧错误，不可采信。
- **原生 Java 同样只执行 1/2/7**：`AiQcOriginalRunProjection` 对 ∉{1,2,7} `sourceDeclaration()` 返回 null → `unsupported=true` + `manual`，不带证据、不扣分。
- **自动评分根本不读 binglilx**：`ZiDongPingFen` 按 `pingfengz.guiZeCfSjXm` 动态 SQL 执行；种类 4/5/6 只决定**人工评分时打开哪个查看器**。
- **结论**：在 Python 侧实现种类 4/5/6 会偏离原生语义、凭空发明 HIS 不授予的文书权威，不做。给它们清门禁不但无效，还会让 qc-ai 产出 HIS 原生根本不产出的结论。

### HIS 自动评分能力实测边界：153 项中只有 12 项配了规则组

`pingfenxm.pingfengzid` 非空的仅 12 项，指向 6 个规则组：type 12 = SQL（4 项：6488/6486/6530/6105，6105 的 `guizecfsjxm` 为空原生跑不起来）、type 13 = AI（8 项：6077/6079/6547-6550/6597/7137，`guizecfsjxm` 是 app id 不是 SQL）。HIS **无条款结构化能力**——`blzk_pingfenfl.jianchayq` 只供人工详情 popover 展示，`ZiDongPingFen`/`ShouDongPingFen` 全文不读该列。

### 6085 是评分表配置缺陷（错归分类的重复项）

6085「缺一般情况描述」与 6553 **标题逐字相同、分值同 0.20**，但分属不同分类：6085 在「主诉」（检查要求不含「一般情况」），6553 在「现病史」（第 6 条含「一般情况」）。本院已把 8 个同型重复项作废（6080-6084/6472-6474 均 `zuofeibz=1`），**唯独漏了 6085**。处置：不改评分表——作废 6085 属评分表语义变更须院方认定；也不得借 6553 的现病史范围判 6085（会重复扣同一事实）。教训：`blzk_pingfenxm.pingfenflmc` 是陈旧反范式副本，**以分类表 `blzk_pingfenfl` 为权威**。

### 签名权威契约：CA_QianMingJl 独立签名记录表

- 签名不在文书/医嘱表上，在 `CA_QianMingJl`：`jiLuId`（医嘱=YIZHUID / 文书=binglijlid / 门诊=JIUZHENBLID / 首页=bingrenzyid）、`qianMingZhi`、`qianMingLx`（**1 医生CA / 2 病人手写板 / 3 医生文字签名**）、`zuoFeiBz`、`xiangMuLx`（1 住院医嘱 2 病历文书 3 门诊病历 4 病案首页 7 住院医嘱复核）。
- **HIS 判据**：`yiShengSfQm = count(qianMingLx ∈ {1,3} AND zuoFeiBz=0) > 0`，不比对角色/职称/时间。qc-ai `AiQcTrustedMaterialService:414-431` 已同口径实现，签名事实通道已存在。
- **6097「签名不符合要求」在 HIS 无既有实现**——HIS 只判「有没有签名」，不判「签名是否符合要求」，属新增语义须院方定义；6097 本身属基本要求分类（种类 6），也是原生 manual。

### BFF ETL-only 路由不吃白名单（2026-11-12 复核活代码纠正旧结论）

`AiQcRunService.finish` 只在 `!prepared.etlOnlyOriginal` 时调用 `AiQcEtlEvidenceAdapter.reconcile`（`AiQcRunService.java:223`）；原质控 ETL 精确目标路由把 `etlOnlyOriginal` 置为 true（`:172-173`），因此 `FIELDS`/`ROW_FIELDS` 白名单**不作用于该路由**。改走 `requireOriginalStructure`（`:374-425`），只校验结构：fail 的 `deductScore ≤ rule.fenZhi`、建议行 description 与 evidence 非空、扣分与结论一致，**不要求 recordId/documentTypeCode 也不要求文书含引文**。2026-11-08 的整单拒收发生在非 ETL-only 预览路由，与本批不同。

### .pyc 陷阱：容器内 .pyc 陈旧但 .py 被真实加载

两个容器里 `qc_batch_source.pyc` 是陈旧的（不含 `note_score`），但同目录 `.py` 存在且被真实加载。用 `.pyc` 代码对象比对会给出**假的「运行态与源码不一致」**结论。权威核验：import 后 `hasattr(m,'note_score')` / `inspect.getsource(m.select_sheet)`，外加 `.py` 的 `sha256sum`。

### 并行提交回退 git 树（第三次）

同一特性（封顶项分值推导 `note_score`）第三次被并行提交回退：恢复链 `a6919ef1 → 89fe78d1 → 25605b28 → 本次`。运行态本来就正确，只有 git 树被 `44378cc5` 回退（1 file, +2/-36）。若从 git 构建镜像，`note_score` 不存在 → `fenZhi=None` → 评估器全字段相等匹配返回 None → `binding is None or rule['fenZhi'] is None` 跳过 → 6566/6587/6588/6593/6595 **静默停止评估**。教训：修复这类回退时恢复到**与运行态逐字节一致的基线**（sha256 比对），不要重新发明。

### 6595 结构化核验：复合叶子输出被 qc-server 形状约束挡住

6595 pass 侧已判定（28 叶子字段完整性，56 factRefs / 28 requiredAtomIds / 28 completedAtomIds）。fail 侧被两处挡住：① qc-server 通用分组路径要求 fail 必须携带真值 `recordId`+`documentTypeCode`+非空 `evidence`；② `homepage_field_rows` 只接受 route `field`/`row_field`，要求 `hisSection`+`hisField`、`len(bindings)==1`、文书类型 `病案首页`——6595 用 `rows_field` + 28 个绑定且无 hisField/hisSection。阻塞点是**复合多叶子形态**，不是空值（空值引用契约 `yiLiaoFkFs:null` / `zongFy:null` 已被接收）。
