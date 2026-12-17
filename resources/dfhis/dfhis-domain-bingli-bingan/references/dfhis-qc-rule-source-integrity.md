---
name: dfhis-qc-rule-source-integrity
description: 诊断、修改或评审 DFHIS 病历质控"原评分表绑定规则不可用"（HIS_QC_ORIGINAL_RULE_SOURCE_UNAVAILABLE）、门诊/住院 aiQc/run 整单失败、评分项目引用不存在/已作废评分规则、质控类型共享（门诊质控5→门诊全院质控6）、以及 qc-ai 免凭证 ETL 质控通道（/his-suggest/tasks/start/etl/direct、his_qc_etl_rule_catalog、exact binding、route=pending）时使用；也用于门诊取源 HisQcOutpatientScoreSourceReader/HisQcAppDocumentReader 报错、分段类别编码为空整单中止、ETL 文书正文解析失败、MZBL 主文书取源、门诊页面能否自动调用质控接口的判断。触发词：原评分表绑定规则不可用、HIS_QC_ORIGINAL_RULE_SOURCE、aiQc/run 失败、评分规则不存在/已作废、blzk_pingfengz/blzk_pingfenxm/blzk_zhikonglx、免凭证质控、his-suggest etl direct、分段类别为空、文书解析失败、MZBL、exact binding 失配、评分项未执行、住院确认回填被拒。
---

# DFHIS 质控规则来源完整性与免凭证 ETL 通道

来源：2026-10-23 qc-ai「HIS 质控混合规则」会话。用户报门诊质控 `/aiQc/run` 失败，最终定位为**HIS 评分项目引用了不存在/已作废的评分规则**，与 qc-ai 凭证、License、网络无关。会话中途用户另有两处纠正：要求"不用凭证也能调用"，以及"门诊不应该调用这个接口"。同日续接会话补充门诊 622770 整单中止（分段空类别）与 ETL 文书 XML 解析两节。

## 一、报错形态与含义

前端拿到的是 HIS 侧业务异常，不是 HTTP 401/403：

```json
{
  "returnCode": 0,
  "returnMessage": "[HIS_QC_ORIGINAL_RULE_SOURCE_UNAVAILABLE] 原评分表绑定规则或完整模板关系不可用，未扩大目录查询",
  "exceptionPosition": "/aiQc/run",
  "businessStackTraces": [
    "NativeOriginalScoreRuleReadService#unavailable@76",
    "NativeOriginalScoreRuleReadService#definitions@44",
    "NativeOriginalScoreRuleReadService#read@35",
    "NativeReadAuthorityService#originalScoreRules@59",
    "NativeReadAuthorityController#originalScoreRules@-1"
  ]
}
```

看到 `definitions@44` 就是 `findById(...).orElseThrow(unavailable)` 命中：**还没进 qc-ai，HIS 读规则阶段就中止了**。同族还有 `[HIS_QC_ORIGINAL_RULE_SOURCE_CHANGED]`（读取期间评分表/规则变化，服务前后各读一次 `getPingFenXq` 比对）。

`NativeOriginalScoreRuleReadService`（`mic-lc-binglizk/.../binglizk/readaccess/`）旧版整单拒绝的判定规则（修复后的逐项处置见下文）：

- 规则不存在、`zuoFeiBz != 0`（已作废）、`guiZePdffId == null` → unavailable；
- 规则模板关系 `PingFenGzMbDy` 为 null / 超 5000 条 / 有 null / 明细 id 重复 → unavailable；
- 评分项目 id 重复或已作废、单次超过 500 条规则 → unavailable；
- **故意不扩大目录查询**：`PingFenGzDz`（自动评分目录）不是授权来源，缺规则时不允许拿它兜底。

## 一（续）、门诊 aiQc/run 因分段空类别整单中止（2026-10-23 实证）

与规则来源失败同族，同样是 **HIS 读取原病历阶段就中止、还没进 qc-ai**，不要查凭证、License、网络：

```text
请求：{"bingRenId":"2129794","bingRenJzId":"622770","menZhenZyBz":1,"zhiKongLxId":"5",
      "taskAction":"start","clientRequestId":"..."}
businessStackTraces:
  com.df.cbhis.binglizk.aiqc.HisQcAppDocumentReader#error@321
  com.df.cbhis.binglizk.aiqc.HisQcOutpatientScoreSourceReader.read@86
  ... scoreDocuments@42 → prepare@157
```

- **根因**：本次就诊 14 条有效病历记录里有 3 条结构化分段是"类别编码为空 + 正文为空 + 无文件"的章节占位；校验把**任一分段的空类别**当成整张病历无效，直接中止质控。完整的 `MZBL` 主文书其实存在。
- **正确判据**：空类别＋空正文＋无文件的占位行不参与评分（变更校验保留），**有正文却无类别仍要拦截**；主文书与分段记录分开判定，不要给空分段猜类别。
- **取源口径**：ETL 源视图取的就是完整 `MZBL` 主文书，记录 ID 与 HIS 一致、正文及规范化摘要一致（qc-ai 仓库 `artifacts/his-qc-coverage-20261023/outpatient-source-parity.json` 可复核）。修复沿用完整主文书，**不要靠放宽患者范围或猜类别绕过校验**。
- **只跳过空章节不够**：完整 `MZBL` 与部分分段编码不在旧模板明细里，取源方式不一起改，后续校验仍会失败。
- **两道闸门要同步改**：栈顶 `HisQcAppDocumentReader#error@321` 是 App 侧预检，`HisQcOutpatientScoreSourceReader.read@86` 是取源校验，彼此独立；只放行 reader 不改预检，下一跳照样整单失败。放行空占位时保留 `outpatientHeaders` 摘要校验，非空正文但类别为空仍然拒绝。
- **回归范围按用户给的就诊定**：622770（`patient 2129794`，本次报错）必测，622851（`patient 2130313`，同 `zhiKongLxId=5`）加回归；两者都要走到"读取 → 规则结果 → 确认回填"，只消除报错不算质控成功。

## 二、表链路（schema `df_yiliaogl`）

| 用途 | 表 | 关键列 |
| --- | --- | --- |
| 质控类型 | `blzk_zhikonglx` | `zhikonglxid`、`gongxiangzklxid`（共享类型）、`zuofeibz` |
| 评分分类 | `blzk_pingfenfl` | `pingfenflid`、`zhikonglxid`、`zuofeibz` |
| 评分项目 | `blzk_pingfenxm` | `pingfenxmid`、`pingfengzid`（→规则）、`pingfenflid`、`zuofeibz` |
| 评分规则 | `blzk_pingfengz` | `pingfengzid`、`pingfengzmc`、`zuofeibz`、`guizepdffid` |

**命名错位，搜代码/写 SQL 时最容易踩**：Java 实体是多词驼峰 `BLZK_PingFenGz` / `getPingFenGzId()`，物理表却是连写的 `blzk_pingfengz` / `pingfengzid`。按 `pingFenGz` 找不到表，按 `pingfengz` 找不到类。

## 三、诊断步骤

1. **先展开共享质控类型**。门诊质控 `zhiKongLxId=5` 的 `gongxiangzklxid=6`（门诊全院质控），规则实际按 6 取；只看 5 会漏掉全部项目。

   ```sql
   select zhikonglxid, zhikonglxmc, gongxiangzklxid, zuofeibz
   from df_yiliaogl.blzk_zhikonglx where zhikonglxid in ('5','6');
   ```

2. **列出该作用域下所有未作废项目及其规则引用**：

   ```sql
   select x.pingfenxmid, x.pingfenxmnr, x.pingfengzid, f.zhikonglxid, f.zuofeibz as category_void
   from df_yiliaogl.blzk_pingfenxm x
   join df_yiliaogl.blzk_pingfenfl f on f.pingfenflid = x.pingfenflid
   where x.zuofeibz = 0 and f.zhikonglxid in ('5','6') and x.pingfengzid is not null;
   ```

3. **回查规则本体**：`pingfengzid in (...)` 查 `blzk_pingfengz`，逐条判定"不存在 / `zuofeibz<>0` / `guizepdffid is null`"。

2026-10-23 实例：24 个原生规则点里 6 条不可用——项目 4457/7057/7097 引用规则 `2222`（表里根本没有），项目 4473/7073/7113 引用规则 `90007`（存在但 `zuofeibz=1`，名称"缺门诊生命体征"，`guizepdffid=12`）。三条坏引用就够整单质控失败。

4. **修复前先决定数据侧还是代码侧**：数据侧=恢复规则或改绑/作废引用它的评分项目（注意 5 和 6 共用项目，改 6 同时影响门诊全院质控）；代码侧=失效规则逐项标"待核对/未执行"，其余规则继续评分。**一条悬挂引用让整单 500 是当前设计的最大痛点**，评审时优先推逐项降级。

## 四、qc-ai 免凭证 ETL 直连通道（用户 2026-10-23 明确要求"不用凭证也能调用"）

HIS 侧完成登录与患者授权后，**不再向 qc-ai 传服务账号/API key**：

- `POST /api/v1/llm-qc/his-suggest/tasks/start/etl/direct`、`/tasks/status/etl/direct`（summary 即"HIS院内免额外凭证ETL质控"）。不读 API key、不读调用方角色、不接受自报医院；**部署医院配置 `assistant_clinical_hospital_id` 是唯一权威**，仍校验 License 特性 `mr_qc`；任务句柄只对 BFF 可见。
- 授权版对应 `/tasks/start/etl`（平台节点头）与 `/his-suggest` 全量接口；`/his-suggest` 在既无签名授权、也无 `X-QC-Client-Key`/`Authorization` 时自动走直连分支。
- 规则目录落在**单表 JSON** `his_qc_etl_rule_catalog(hospital_id, catalog)`，`contractVersion=his-etl-qc-routing.v1`，`hospitalId` 必须等于部署医院；不烤死医院快照。
- 绑定按 `pingFenXmId` **精确匹配**（`MATCH_FIELDS`：pingFenXmId/pingFenFlId/pingFenXmNr/yiJiFlMc/erJiFlMc/fenZhi/danXiangFjBz），禁止标题模糊匹配；`qc_rule_sys` 中对应定义缺失或变化 → `route='pending'`（"需重新核验映射后执行"），不静默续跑。
- 两次一致性门禁：任务启动时快照 catalog，补采后 catalog 变化 → 409「补采期间质控规则已变化，请重新质控」；ETL 源摘要变化 → 409「ETL材料在质控期间已更新」。
- **每个被选中的 pingFenXmId 都必须有结论**（含 unsupported/unavailable），不允许少项。

## 四（续二）、exact binding 失配的根因分布与取证纪律（2026-10-23 门诊 622770 实测）

153 项评分项里 44 项「有非空分值却 exact binding 失配」、17 项原分值本身为空。逐项归因后只有两类真缺陷：

- **35 项 `erJiFlMc` 取错来源**：生成目录用 `blzk_pingfenxm.pingfenflmc`（项目表上的冗余列），运行期 `getPingFenXq` 投影的是 `blzk_pingfenfl.pingfenflmc`（分类表权威名）。修法=生成目录时按 `pingfenflid` 精确 join 分类表取名，不用项目表冗余列。
- **9 项 criterion 尾部 TAB**：Python 侧 normalize 做了 strip，导入目录时没 strip → 文本不等。修法=生成侧复用同一 normalize。
- **17 项 `fenZhi` 为 null**：独立保留 unknown，不填 0、不猜分值。

纪律：

- **不要为了让匹配通过而删 `MATCH_FIELDS` 或退化成标题模糊匹配**。分类名里的**内部**空格用 `strip` 修不了，只能取权威投影。
- **取证陷阱**：BFF 报告会重用原始 title，接口返回 title 相同**不证明** Python matcher 的实际输入相同；必须按 `itemId` 逐项比七字段（pingFenXmId/pingFenFlId/pingFenXmNr/yiJiFlMc/erJiFlMc/fenZhi/danXiangFjBz）。响应本身不携带分类名、原始分值、否决标志，不能声称已直接观测到它们。
- **解除定义门控 ≠ 评估完成**：binding 对上之后，仍可能因 pending 路由、材料范围、模型错误落 unknown。

产物：`artifacts/his-qc-coverage-20261023/mapping-audit.md` / `.json`（逐 item 差异字段 + 源码证据 + 最小修法），取源一致性见同目录 `outpatient-source-parity.json`。

状态（该会话终止时）：目录生成逻辑修复与 `45e5d05` 文书解析修复已交付，由并行会话统一发布（HIS 已发 `15.3_20261023_18`，qc-ai 新引擎与规则目录上线）；**门诊 622770 / 622851 的「读取 → 补采 → 规则结果 → 确认回填」全流程业务验收未完成**，接手先做这一步，不要重做差异审计。

## 四（续三）、门诊质控验收口径：153 项机器判定率 ≥90%（2026-10-23 用户原话）

用户当场给的门槛，不是优化项、不是可以"下轮再说"的差额："153 条有 149 条需要人工，那岂不是人工累死了，需要 90% 以上，大部分可以机器核对掉，这样才正常嘛"。同一轮他还要求"还有哪些地方规则不对，找出问题"——**覆盖率与规则正确性一起交，只报主链可用不算交付**。

- **分母**：全部 153 项进分母，不允许只统计"有分值可判"的子集来凑比例。
- **三类结论分开列**：机器判定 / 有证据判"不适用"（单列，**不得伪装成 pass**）/ 证据不足。某病例缺分值是配置问题（补分值、补规则），不能变成每份病历都要人工的常态项。
- **瓶颈在结构化事实，不在提示词**：当时请求的 `source_keys` 只挂文本，出院、手术、会诊、输血、危急值、VTE、签名、病危这些事实没有结构化来源进判定，所以规则只能落人工。先补数据家族真实覆盖 + manifest 完整性（该有而未写的文书要能证明确实缺），再谈改规则条件。
- **与 exact binding 分开报**：binding 对上只说明"规则能执行"，机器判定率说明"要不要人工"，两个指标分别给数、分别改进，别用一个替另一个背书。
- 计分侧同时保留 HIS 口径：现场评分项、扣分值、按次规则、分类上限、单项否决都由 HIS 决定，qc-ai 只提供规则逻辑与提示词（见 `dfhis-qc-rule-mapping-scoring`）。

## 四（续四）、把"待人工"降下来：逐项归因与机器判定合同（2026-10-23 门诊 622710 实证）

**场景**：门诊 622710 跑通后返回 40 项，只有 4 项自动核验（1 通过 + 3 扣分），36 项待人工。用户当场否定这个结果："有 36 项需要人工审核，这个工作量实在太大了……90% 及以上的工作应该是能自动审核掉的。你看一下是不是规则有问题，需要把规则的技术数据配置好、维护好。"

**错误做法**：把 36 项统一归因为"模型判不了"；或直接把 `unknown` 改成 `pass` 去凑比例；或只报"任务返回、主链可用"就算交付。

**正确做法**：先按可复用的五类逐项归因，再分别处置（本次实测分布）：

| 归因 | 本次数量 | 处置 |
| --- | ---: | --- |
| 没有完成规则映射 | 15 | 补**已核验**（reviewed）的 exact 映射；缺映射计入 `REVIEWED_RULE_MAPPING_MISSING` |
| 未先判适用性（留观/抢救/手术/出观等） | 11 | 先取业务事实原子，再判 `not_applicable`；**不得**按标题猜不适用 |
| 初诊/复诊混淆 | — | "明确是复诊"可用 `visit_type` 自动判不适用；"初复诊信息缺失"只能 unknown，两者不能合并 |
| 有规则但没接结构化事实 | 多项 | 补 `source_keys`/事实家族（出院、手术、会诊、输血、危急值、VTE、签名等），别只把病历正文交给模型 |
| HIS 原分值为空 | 11（`HIS_SCORE_NULL`） | 记配置问题交规则维护人员；**不是**临床判断，也不算自动审核成功 |

- 程序能判的先走程序检查（首页字段、指定诊断类别、文书栏目存在性），不调模型、保留 HIS 原分值和封顶；本次程序检查 68 项、含回归 164 项通过。
- 机器判定合同 `dispositions.v1`（qc-server `review_disposition.py`）：`clinicalDecision ∈ {pass, fail, not_applicable, unknown}`；`automaticResolved` 仅当状态已核验（有证据）且**非部分计分**；`blocker ∈ {configuration, source, clinical, none}`；`configurationIssues` 如 `HIS_SCORE_UNCONFIGURED`、`REVIEWED_RULE_MAPPING_MISSING`。
- **分母永远是全部原 HIS 项目**；配置阻塞与临床复核分开报数，配置项不许计入"自动成功"。
- 硬纪律：不把"待核对"改成"通过"来凑 90%；`not_applicable` 必须有 `evidenceKind='applicability_facts'` 的事实，否则改写 `unknown`。

**速度口径**（回答"能否两分钟内质控好一个病人"）：本例点击→结果响应 **101.4 秒**（HIS 建任务 9.1s、qc-ai 内部 68.1s、模型调用 3 次），只证明单例；返回任务 ≠ 全部质控点已自动判定。批量质控要**持久化队列 + 受控并发 + 进度页面**，不能按"68 秒 × 并发数"线性估算——多病人共享模型额度，任务容器还有容量与保留时间限制，需实测多病例排队与 95 分位完成时间。

**防重复回填的取证**：确认后按钮变灰**不是**证据——切回 AI 页签后按钮会重新可用；必须对同一批结果再执行一次确认，核对草稿无重复扣分，并只读比对正式评分主表/明细前后不变。

**状态**：90% 自动审核**尚未达标**，会话末由并行统一负责人采纳该机器判定合同（交接见 `artifacts/his-qc-outpatient-coverage-20261023/coordination-handoff/MACHINE-CONTRACT-ADOPTION.md`）；接手先读交接与本例验收记录，勿重做归因审计。

## 四（续）、文书正文为空：先查原始 XML 解析，别怪规则映射

- **现象**：入院记录已进 ETL、文书 ID 与原生类型都匹配，但内涵检查拿不到正文。
- **先查解析**：现场 XML 根是 `doc`，含 171 个 `node` + 1 个 `expr`；旧解析器只支持 `xTextDocument`，所以显示"0 份可用、1 份解析失败"。此时加规则映射、补启用规则都无效。
- **修法**：`document_text.py` 增加严格的 `doc/node/expr` 投影——保留嵌套栏目、空栏目标签、原文顺序、正文与尾部；表达式只取已保存的显示值，不执行表达式。
- **验收标志**：同一份入院记录由 0 份可用变 1 份可用，2385 字 / 278 段非空原文全保留、文书类型不变；46 项测试（旧 RTF/HTML/XML 回归、新结构 XML、异常输入拒绝、ETL 精确来源筛选、真实 FastAPI 免凭证路由）通过。提交 `45e5d05`。
- **发布注意**：镜像/overlay 必须包含 `document_text.py`，否则修复不进运行容器。

## 五、门诊触发口径（用户纠正："门诊不应该调用这个接口吧？"）

- 门诊医生站**打开患者、切换患者、编辑病历、医院绑定初始化**期间不得自动调用质控/医院校验接口；初始化只做本地、无副作用准备。
- 只有医生主动点「质控」才发起 `/aiQc/run`。请求形态（门诊）：

  ```json
  {"bingRenId":"2130095","bingRenJzId":"622710","menZhenZyBz":1,
   "zhiKongLxId":"5","taskAction":"start","clientRequestId":"..."}
  ```

- 错误做法：把医院绑定校验挂进页面初始化链，页面一打开就弹窗报错，用户以为是质控/凭证坏了。正确做法：按需触发，失败只影响医生点击后的那一次评分。

## 六、动手前的检查清单

### 原页面验收的登录、菜单上下文与失效规则（2026-10-23 实证）

- 原失效规则修复后，缺失、作废、无判定方法的定义不再让整单失败；保留原项目ID和分值，将不可执行项标待人工。错ID、坏模板关系、来源变化仍拒绝。指定门诊真实回归中两条失效规则均unknown、扣分null、无引用，其余项继续执行。
- `HIS_QC_NATIVE_LOGIN_NOT_VERIFIED`在认证服务`QcUserTokenVerifier.verify:60`是统一catch，单凭该栈不能断言token过期；应正常登录后重测，不能以关闭校验处理。
- 正常登录后直接goto已知评分详情深链接，会缺原菜单上下文。本次线上请求的`CaiDanId`为字符串`undefined`，`HisQcOriginalRunIdentity.complete:49`因原授权菜单匹配数量不为1而拒绝。必须从原菜单→列表筛选→指定就诊详情进入，不注入headers、Vue状态或浏览器存储来补权限。原菜单正常链仍有问题时才定位真实上下文传递缺陷。
- 共享环境并行发布时先读当前运行JAR/commit和最新验收证据；其他患者已成功不能代替用户指定的patient/visit/scene/type。节点终态也不能代替HIS接收结果和人工确认回填。
- 确认回填后按钮禁用只能证明UI防重复，不能报告成“实际发送第二次确认的服务端幂等测试”。正式保存未点击时仍以正式评分主表/明细before-after只读摘要核对无写入。
- 本次证据：qc-ai `artifacts/his-qc-hybrid-rules-20261023/OUTPATIENT-FIX-20261023.md`及`outpatient-current-login-menu-diagnostic.json`。40项返回、4核验、36人工，主链可用不等于全规则自动评分。

- [ ] 先确认报错码：`HIS_QC_ORIGINAL_RULE_SOURCE_*` = HIS 规则数据问题，不要去查 qc-ai 凭证、License、网络。
- [ ] 已展开共享质控类型（5→6）再统计项目与规则。
- [ ] 用 `blzk_pingfengz` 判定"不存在/已作废/无判定方法"三类，而不是只看 `pingfenxm.zuofeibz`。
- [ ] 改数据前确认该规则是否被多个质控类型共用。
- [ ] 新增/调整集成时走免凭证直连端点，不引入服务账号；写操作与凭证仍由 HIS 侧掌握。
- [ ] 门诊页面只在医生显式点击时调用质控。

## 关联技能

- qc-ai 规则启用字段（`status` vs `is_enabled`）、有提示词必须进大模型、HIS 分值为权威源与多规则归并计分：`dfhis-qc-rule-mapping-scoring`
- AI 质控完整调用链、规则权威源、三道闸门：`his-agent-platform-turns`
- 扣分保存链路（dtoState 陷阱）：`dfhis-binglizk-kaifen-save`
- 病案定时质控任务（zhiKongLxId / dingShiZiDongJianCha）：`dfhis-bingli-zhikong-dingshi`
- 199/http 预发环境与客户端免密直连：`qc-ai-199-preprod`


## 2026-10-25：原任务合同无效、0/40 的双层拒绝

- 实证来源：622859 普通门诊，199 BFF e5eb10db；证据 `qc-ai/artifacts/qc-original-task-contract-20261025/`。关闭预计算复用后现场仍报“原质控后台任务身份、完整结果或进度合同无效”，故不能把冻结信封不同直接当根因。缓存返回也经过 OriginalQcTasks 包装。
- 先核对运行 JAR 的 git.properties，不能以本地 RC 分支替代 15.3 运行源码。Redis 任务元数据只读对比 requestId/handle/payloadDigest/计数；再取真实异常行号，避免把 status() 的统一 invalid() 当具体错误。
- **进度拒绝**：projectOriginalProgress 把 evaluated 改成前缀总条数、清空 skipped、强制 complete=false，破坏节点合法合同。3条 unknown 前缀应是 total=3/evaluated=0/unknown=3/skipped=3/complete=false；全核验前缀 complete可为true，而外层任务仍 running/total=40。保留节点计数，按前缀项目子集走原校验；不要在 BFF 猜测或修饰 malformed 统计。真实服务测试应覆盖全unknown、全核验、混合、增量→终态及原始wire不变。
- **终态拒绝**：finishOriginalTask 的返回 success=false 可被上层统一 invalid() 吞掉真实原因。此次实际原因是“原计分建议与本次独立机器事实结论冲突”。只采样 success/error/report-unavailable 固定诊断，不输出文书/患者内容。
- **禁止规则名前缀绕过**：HIS6-OP-* 本地完整条款名称不能代替完整机器事实合同。已声明统一机器判定的项目，数值扣分仍需相同项目 fail+eligible；machine=unknown/pass/not_applicable/not_due 或缺失时应保留 unknown，不能仅凭规则code发扣分。此次4462/4463机器unknown却有扣分，导致BFF整单拒绝；修正产出端一致性，不放松HIS门禁。
- 验证必须覆盖同一patient/visit/type的中间结果、终态与页面显示；health200、代码哈希、节点40/40均不代表BFF已接收。旧任务结果不会随代码修复自动重算，必须显式重新发起后验收。
- 本节记录已证实根因与修复原则，不代表该证据目录中的发布/UI验收已完成；以目录README最新状态为准。

- 同日后续第三层实证：去掉本地条款绕过后，4467/4468原始machine=fail+eligible仍被BFF降SOURCE_FACT_UNVERIFIED。它们位于outpatientMachineMappings，但requiredAtoms只有普通qc_rule（或无kind），没有初复诊premise；旧outpatientPermits硬要求premise导致假拒绝。映射分区不等于适用性谓词：纯文书原子应复用通用permits的完整证据门禁；仅含first_visit_only/follow_up_only才走原生visit flag校验。不得为通行把缺陷改pass/unknown或取消来源核验。BFF 1d4af84，131聚焦测试通过，实际发布/验收状态以证据目录为准。

- 最终现场验收（2026-10-25晚）：BFF 15.3_20261025_16/1d4af84上线后，原被拒任务不重新推理、直接查询成功，Redis committed/processed40，页面“AI质量核验结果已返回”+40/40行+6项扣分建议，机器10/40、30待核验；原评分80未变。合同错误已闭环，自动审核覆盖率仍另行处理。

## 2026-10-26 评审补记：产出侧统一扣分准入守卫与发布顺序纪律（qc-ai 06e9035b/407e9af，证据 machine-adapter/scoring-audit）

- **反例签名**：622702 原 MZBL 明确含"否认药物过敏"，旧"首页字段未找到"数值路线仍产 50 分，而新完整条款路线可判"已记录"。根因不是原 HIS 分值被改，而是**两套触发规则并列、数值扣分没有与机器结论做准入一致性校验**。
- **正确做法（qc-ai 产出侧守卫 `his_qc_scoring_consistency.py`，etl_qc_rules 仅 15 行接线）**：已声明统一机器合同的原项目，仅"完整机器状态 fail 且原 HIS 计分 eligible"才保留自动数值 fail；机器 pass/不适用/未到期/unknown 或计分不具备 → 旧数字路线降 unknown、金额与引用清空、保留待核原因。守卫不推导新分值、不把质量 fail 变 pass、不改临床证据或 HIS 标准；无统一合同的旧接口语义不变；最终统计与 scoringSummary 按守卫后数组重算。与 2026-10-25 节 HIS/BFF 侧"禁止规则名前缀绕过"同一口径，构成双侧防线，修任何一侧时另一侧不得放松。
- **发布顺序纪律**：最终统一判定前暂不发布数字 fail——防止先把 50 写进**不可变任务前缀**、完整来源核验后又必须撤销（真实 OriginalQcTasks 回归证明最终 partial、无可撤回的已发布 50、无 TASK_RESULT_UNAVAILABLE）。
- **HIS 侧同构义务**：须在独立来源引用核验后设置同样的负向计分准入，不能仅信节点 executionStats 的版本声明；已生成但未经人工审核的风险 50 建议须退出可确认状态并保留历史；**再跑一次得到不同模型结果不等于修复**。
- **复验报数口径（root-cause-regression v3/v4 实证）**：数值层 0 fail 只指数值层，不等于病例无质量缺陷（临床 fail=完成缺陷识别，非病历通过）；旧数字评分子报告（如 7/40、5/40）不能代替机器完成率；模型未决有波动，不得以单例增减声称每轮单调改善；统计投影 done ≠ 真实终态，postflight DB 对照完成前不提前判完成，commit_unknown 且无新写入的任务不可盲重放。

## 2026-11-07 原质控任务终态 >1MiB 被 HIS BFF 判“返回格式无效”

- **现象**：全院运行质控页面显示“AI评审查询暂停：原质控任务返回格式无效，未采用结果”；qc-ai 节点 `status/etl/direct` 实际 200 且含 153 项结果。先别回头查节点 409/ETL，抓 BFF 真实拒绝点：`ConfiguredQcAiSuggestGateway.originalTaskRequest` 在原始响应 >1MiB 时抛 `IllegalArgumentException`，被 catch 统一改写为上述文案；`AiQcScoreRunReport.ORIGINAL_TASK_MAX_BYTES=1MiB` 是第二道报告上限。
- **定量定界**：该就诊节点终态包 1,241,682 bytes；节点合同 `his_qc_original_tasks.MAX_RESULT_BYTES=8MiB`；BFF 白名单投影报告仅 273,735 bytes（<1MiB）。所以只需放宽 BFF **网关原始响应**上限，报告上限与“不截断”语义保持不动；不要删减节点证据或反向压低节点合同。
- **修复**：15.3 BFF `parseOriginalTaskResponse` 原始响应上限对齐节点合同（8MiB + 64KiB wrapper margin），并保留 malformed/empty 拒绝；特性分支 `cfd1233` → `release_2.15.3_250515` 提交 `4327f5c`，Jenkins `winbff-binglizk-2sftp` #81 SUCCESS，5188 发布助手版本 `15.3_20261107_2`，运行 JAR `git.commit.id=4327f5c` 且类中含 `parseOriginalTaskResponse`。
- **验收**：真实 199 登录 → 全院运行质控菜单 → 用真实 JWT 调 BFF `/api/winbff-binglizk/aiQc/run` 对 `2128935/616937, zhiKongLxId=50` 启动并轮询：终态 `partial`、`scoreReport.assessments=153`、无“返回格式无效”。节点侧同 run 仍 153 unknown（机器覆盖 18/153），属模型结构化覆盖缺口，与本次传输上限修复分开报数。
- **诊断顺序**：页面报“返回格式无效”时，①量节点终态响应字节数；②查 BFF 网关原始响应上限与报告上限两处；③确认 deployed JAR 的 git.properties/方法标记，不能拿本地分支或构建成功代替运行包证据。`clientRequestId` 必须 32 hex、`taskId` 必须 32 hex，status 请求要带 start 返回的 `taskId`。
- **并发验收会把页面任务打成 `commit_unknown`（同日实证）**：BFF `AiQcOriginalRunSelectionStore` 每个患者/质控类型只有一个“当前 generation”；任何新的 `start`（包括自动化验收脚本）都会覆盖该指针，旧任务在终态写入时 `assertCurrentTask` 抛 `HIS_QC_ORIGINAL_RUN_SUPERSEDED`，外层 catch 统一落 `commit_unknown`，页面显示“AI评审回执待核对：建议保存或回执尚未确认，未重放写入”。这不是 1MiB/格式问题，也不是必然写入失败（可能已写或未写）。**验收纪律**：不要与用户页面并行对同一 patient/zhiKongLxId 发起 start；需要自动化验收时先确认页面任务已结束，且串行执行。页面上遇到该状态，刷新页面（新面板 clientRequestId 为空→新建 generation）后单独点一次即可；`commit_unknown` 不支持 retry。
- **不要把 ETL 机器事实直接合成 HIS 回填建议（同日实证，已回滚）**：节点 `machineFacts.evidence` 与 ETL 抽取正文 26/26 逐字一致，但 BFF 原任务合同要求建议证据逐字存在于**本次 HIS 绑定文书** `docContent`；跨源（ETL 快照 vs BFF 现场读取）身份/正文不完全一致时，BFF `validateConfiguredAssessment`/`originalPrimaryQuote` 会拒绝整单（页面仍表现为 `status@156 invalid`，generic）。只保留主证据、去掉 documentEvidence 仍被拒。结论：机器 fail 的“规则+原文+扣分”不能由节点单方面合成回填建议；要么 BFF 用自己已核验的机器事实做**只读展示/建议分**（不落回填），要么先统一 ETL 与 HIS 的文书证据身份合同，再允许回填。不要把此失败误判为 1MiB 或扣分结构问题。

