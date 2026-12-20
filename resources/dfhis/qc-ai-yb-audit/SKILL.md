---
name: qc-ai-yb-audit
description: 东昉 HIS 医保智能审核（yb-audit）链路索引与已知坑。覆盖 HIS 明细审核 MingXiSh 3101/3102/3103 桥接（各省医保渠道仓、门诊/住院医生站、医保助手、df-mic-yibao 两段式编排与 QC_* 3103 反馈）、df_zhushuju.gy_maodian 12 个审核锚点、df_waibujk 只读融合视图、qc-ai 平台 5 个侧边页（工作台/规则/沙箱/分析/医保局）与 his-init 初始化包。用于医保智能审核、事前预审、违规审核工作台、明细审核反馈 warn_type、拆分费用合并后单价、住院天数 stay_days 计入不计出、9_PRE、QC_ 反馈码、yb-audit、ybAudit、YbAuditWorkbench、医保智能审核锚点插件、--init-his-yb 相关的需求、排障或评审；也用于国家医保局两库规则包导入不生效、NHSA 多批次 ZIP、更新发布替换旧批次、删除知识点补丁、knowledge_id 冲突、YB_DELETE_PATCH_REQUIRES_MERGE、rules/upload-excel 的排障。2026-12-06 据 qc-ai 工位提交与初始化包 README 建立、12-07 补住院天数口径与当日增量、12-10 补 12-07 晚 NHSA 两库导入增量（仅该节核到已在 `gitlab/master`），其余代码合入情况未核，用前核对。
---

# 医保智能审核（yb-audit）

## 1. 范围与代码位置（截至 2026-12-07 19:34 的提交；qc-ai 分支头已是 `gitlab/master`，HIS 侧合入与推送未核）

- **qc-ai 平台**：工位 `his/worktrees/qc-ai-ybaudit-20261204/`，分支 `feat/yb-audit-cleanroom-20261204`（12-04 14:51 起 17 条提交记录，末条 `4cd4586…`@12-05 22:19:36；12-07 另有 5 条 `ff8afc4b…`–`e207bfa7…`，10:04–12:42，要点见第 3 节「12-07 增量」；12-07 晚再 1 条 `09b464a8…`@19:32（NHSA 两库多批次导入），随后并入当时 master 得 `ebaedf50…`，见第 3 节「12-07 晚增量」）。
  - 设计文档在工位内：`docs/yb-audit-product-design-review.md`（产品与架构评审稿）、`docs/yb-audit-full-engineering-design.md`（工程设计与 Sprint 1~4）。主工作区 `master` 未必有，先到工位读。
  - 页面 `qc-web-vue3/src/pages/yb-audit/`：`YbAuditWorkbench.vue`（违规审核工作台）、`YbAuditRulesPage.vue`（规则）、`YbAuditSandboxPage.vue`（沙箱试跑）、`YbAuditAnalyticsPage.vue`（分析）、`YbAuditBureauPage.vue`（医保局申诉）；辅助 `YbCaseReviewDrawer.vue`、`YbItemPolicyModal.vue`、`YbAuditEmbedPage.vue`。
  - HIS 初始化包：`deploy/offline-hospital/sql/his-yb-audit-init/`（README 是接线口径的正本）。
- **HIS 侧**（12-04 15:40 ～ 12-05 09:09，每仓一条提交）：
  - 医保渠道仓 `backend/df-his-yb/{df-mic-yibao,anhui,yb-shan3xi,yb-henan,yb-xinjiang,df-mic-yibao-hunan}`，工位 `worktrees/*-ybaudit-20261204`、`worktrees/yb-*-channel-fix-2026120{4,5}`。
  - `web/lc/df-web-menzhenysz`、`web/lc/df-web-zhuyuanysz`、`web/base/df-web-bui`，工位 `worktrees/df-web-*-ybaudit-20261205`。

## 2. HIS 接入口径（读自初始化包 README）

- 三段脚本按序执行，属主 `df_zhushuju`：`01-…-yb-params-and-address.sql`（占位 `__QC_AI_BASE_URL__`，参数默认关闭 `0`）→ `02-…-yb-anchor-plugin.sql`（动态绑定 12 个锚点，默认停用 `qiyongbz = 0`）→ `03-…-yb-system-menu-role.sql`（应用 `850101` 默认停用 `tingyongbz = 1`，走 HIS 原生 `/main/iframeView` + `embed_key` 免登）。
- 12 个锚点（`df_zhushuju.gy_maodian` 实表核验）：事前 `2`（门诊完成就诊前）、`17`（住院保存医嘱时）、`199`（医嘱提交时）；事中 `21`（诊间预结算前）、`36`（诊间结算前）、`37`（收费结算前）、`64`（住院收费预结算前）、`186`（自费转医保前）；事后 `10`（病案首页保存前）、`105`（病案首页审核前）、`165`（住院收费结算前）、`173`（出院诊断确认前）。逐项录入类高频锚点有意不挂。
- 只读视图脚本 `his-sql/05-yb-audit-views/create_his_yb_readonly_views.source.postgres.sql`，属主 `df_waibujk`，零写入 HIS 业务表。
- 启用顺序：`his-init.sh … --init-his-yb --qc-ai-base-url http://<QC_HOST>:<WEB_PORT> [--yb-embed-key PEK-…]` → `POST /api/v1/yb-audit/preflight-check` 八项体检全绿 → 医院授权 `.lic` 含 `enable_yb_audit=true` → 锚点插件先切「2 测试中」干跑，再切「1 启用」。
- **直接改 `df_zhushuju.gy_canshu` 后必须清参数缓存**，否则不生效：`DEL GONGYONG:CANSHUXX:enable_yb_audit`、`DEL GONGYONG:CANSHUXX:医保智能审核_事前拦截_启用`、`DEL GONGYONG:CANSHUXX:医保智能审核_系统设置`（缓存键口径见 `dfhis-canshu-getlist-cache`；首装流程见 qc-ai 本地技能 `qc-ai-hospital-first-install`）。

## 3. 明细审核桥接的已知修法（依据提交标题，未读 diff，用前读代码核对）

- **拆分费用合并后单价翻倍**：合并时须保留单价（anhui、yb-shan3xi、yb-henan 同批修）。
- **3103 反馈**：`warn_type` 映射错、`API_3103` 地址错、3101/3102 分发错，六个渠道仓同批修；日志保留 `mdtrt_id` 字段；类目/科室目录查询按请求缓存，不在循环里重复远程调用。
- **门诊**：`StepOfYiBaoMingXiShFx` 排在本地诊断/处方校验之后执行，前序步骤已失败则短路。
- **住院**：出院医嘱走 `9_PRE` 预审；3101 报文跳过 `Delete` 状态的费用行。
- **df-mic-yibao**：两段式 qc-ai 智能审核编排，`QC_*` 结论路由到 3103 反馈。
- **df-web-bui 医保助手**：`QC_` 硬拦截守卫、防重复关闭保存、3103 反馈失败放行（fail-open）、一键填临床理由。

### 12-07 增量（`stay_days` 一条直读代码，其余只有提交标题，用前读代码核对）

- **住院天数口径**（直读 `qc-server/app/services/yb_engine/models.py::stay_days`）：已出院按「计入不计出」`max(1, 出院日 − 入院日)`；未出院且未传 `as_of` 时，以最后一笔未撤销费用的日期为截止日并按 `max(1, 差值 + 1)` 计（在院末日当天要计入；修复前同一公式少算 1 天，据提交标题推断）；起止日期取不全时回退为「未撤销费用的不重复日期数」。当天 `stay_days` 连修两轮（10:04 span、10:37 在院 off-by-1）。依赖它的规则如 `OP_QUOTA_WINDOW`（特级/Ⅰ级护理累计数量不得超过实际住院天数）出现「差一天」时先核对这个函数，不要调规则阈值。
- 标题级修法：按小时计的 ICU 监护护理不计入日护理额度；名称替换类识别必须要求 `hilist_code`；规则包重载落盘时校验 `pack_version`；100% 自费过滤；`WN-MATL-GENDER` 通用耗材、新生儿/耗材误报、跨规则去重与科室徽标上限的修正。
- AI verify Step 1 跳过定量阈值条款；河南价格规范引用先清洗再展示（跳过条件与后续由哪一步判定未读）。

### 12-07 晚增量：NHSA「两库」多批次导入（`09b464a8`；直读代码与测试，测试未跑）

读到的是 `qc-server/app/services/yb_engine/nhsa_loader.py`（1–170、407–495、745–834 行）、`qc-server/tests/yb_nhsa_two_libs_import_test.py`（文件头、步骤注释、572–621 行）和 `app/api/v1/endpoints/yb_audit.py` 的上传接口签名；834 行之后各 topic 的解析细节与前端上传页未读。`nhsa_loader.py` 已在按 `gitlab/master` 新建的工位里。

- **入口与开关**：`load_nhsa_official_pack(rules_dir)` 默认 `pack_code=NHSA_NATIONAL_TWO_LIBS`、`pack_version=2026.08`、`admdvs=100000`，返回 `(CompiledRulePack | None, NhsaLoadReport)`。接口 `POST /api/v1/yb-audit/rules/upload-excel`，表单项 `merge_current_active`、`include_weining_clean`、`include_flycheck_core`、`persist_to_db`、`enforce_golden_gate` **默认全是 true**（接口说明是「通过黄金用例门禁后激活」）；纯两库导入在测试里把前三项显式传 false。
- **文件发现**：递归只收 `.xlsx/.xls`；跳过符号链接、任一级以 `.` 或 `__MACOSX` 开头的目录、`~$` 临时文件和 PDF／Markdown 伴生文件；读不开的表记 `report.warnings` 后跳过。真实素材包 `素材/规则库` 共 79 个文件（39 Excel＋39 PDF＋1 MD）。
- **分类靠关键词，未命中静默跳过**：`_classify_nhsa_workbook` 把「相对路径＋首个 sheet 名＋前 4 行横幅」拼成特征串，先判删除补丁（含「删除知识点」；再含「二线」＝`DELETE_DRUG_SECOND_LINE`，否则 `DELETE_GENERIC_DRUG`），再按固定先后判 topic：`DIAG_GENDER`、`HERB_NONPAY_ALL`、`HERB_SINGLE_NONPAY`、`DRUG_INTERNET_BAN`、`DRUG_SECOND_LINE`、`DRUG_INDICATION`、`DRUG_GENDER`、`DRUG_CHILD_ONLY`、`DRUG_CHILD_LIMIT`、`DRUG_INSU_WORK`、`DRUG_INSU_MAT`、`DRUG_SETTING`、`DRUG_HOSP_LV`、`DRUG_PAY_DAYS`、`SURG_INCISION_DISCOUNT`、`ITEM_DUP_CHARGE`、`ITEM_GENDER`、`ITEM_CHILD_ONLY`、`ITEM_AGE_LIMIT`、`ITEM_QUOTA_CYCLE`、`ITEM_QUOTA_DAY`、`ITEM_PAY_DAYS`，排在前面的优先。**某批官方表没进包而 `warnings` 为空，先查这里的关键词**，不要去调规则阈值。
- **更新发布＝整类替换**：文件名或所在目录以「更新」开头即更新包，路径里的日期作排序键（没有日期记 `9999-99-99`）。同一 topic 只要同时有更新包和非更新包（或 topic 在可整类替换清单 `_REPLACEABLE_SINGLE_TOPICS` 里），只保留日期最大的更新包，其余整份作废（`更新发布_2026-01-28` 顶掉 `第01/03/04/05/06批`，防 2024 已废止目录码继续生效），被顶掉的文件与知识点行数、代码数逐项计入 `NhsaLoadReport`。`DRUG_SECOND_LINE`、`DRUG_INDICATION` 不在该清单里，多批次累加，按代码逻辑要减内容只能靠删除补丁。
- **删除补丁＝做减法**：`apply_deletion_patches_to_pack` 按药品／项目代码和知识条目两层从已编译包里扣减，回执有 `codes_deleted_by_patch`、`entries_deleted_by_patch`，接口响应带 `deleted_patch_codes`。**单独上传删除补丁必须带 `merge_current_active=true`**，否则 400 `YB_DELETE_PATCH_REQUIRES_MERGE`。
- **标识取自内容**：知识标签 `NHSA-{topic}-{8 位内容摘要}`，摘要只取前两个 sheet 的前 64 行×8 列加行数，分批增量上传 `file_seq` 相同也不撞 `knowledge_id`。
- **中药饮片**：`sync_tcm_herb_restricted_codes` 让 `YB-HERB-SINGLE-NONPAY` 的受限集＝「单复方均不予支付」∪「单方使用不予支付」——单味受限药与正常药组方放行，全不予支付药仍命中。
- **端到端测试护住的口径**（`yb_nhsa_two_libs_import_test.py`）：不认识的 Excel 被拒且不改动现行包；本院自定义规则与白名单在规则包上传、落库重载后仍在；同切口手术折价组里未折价条目命中、`qty=0.5` 的已折价条目放行；`@ICD:` 前缀的白名单项不进目录检索、匹配不分大小写；超过 60 码的多规格药品整条加白后，按第 60 个之后的码检索也算已加白。

## 4. 平台页布局口径（两轮独立评审清零 P0/P1/P2 后的终态）

- 5 个独立侧边页，页面不放技术调试信息；规则配置统一为主从布局。
- 顶-左-右三区按视口锁定，只有内层内容区滚动，不做整页滚动；工作台操作列右侧固定。
- 返工路径：首版把调试信息堆在页面 → 拆成 5 页 → 布局滚动单独修一轮 → 全栈评审再清一轮。新做 qc-ai 业务页直接按上面终态起步。

## 5. 架构口径（设计文档章节指针，正文未摘录）

- 零医保明细 ETL：院内直连 HIS PG 只读从库，`df_waibujk` 零存储融合视图（评审稿 7 张，工程稿新增懒加载视图 `v_yb_clinical_evidence` 为第 8 张）；`medqc` 侧 12 张表，不存患者费用明细。
- 事前开单 400ms Fail-Open；确定性与 AI 分层；违规单生命周期状态机；核心 API 前缀 `/api/v1/yb-audit`；三通道鉴权。
- 规则体系：标准算子 + 三层概念知识库，每条规则配测试例子（工程稿第二、三节）。

## 6. 证据与边界

- 直接读到：初始化包 README 全文要点、两份设计文档的章节标题、页面文件清单、各工位 reflog 提交标题。
- 未核：各修法的具体代码与前后对比、单测与实测结果、是否推送、是否合入 `master`、HIS 侧需求对应的云效单号。
- 无 transcript，未取到用户原话；第 4 节的返工路径是从提交标题顺序推出的；「12-07 增量」里除 `stay_days` 外均未读代码与 diff。
