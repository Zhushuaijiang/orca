# {WORK_ITEM_ID} {TITLE} PRD And Code Analysis

## 1. Requirement Contract

- Status: `needs_clarification / ready_to_build / missing_repo / blocked / ready_to_verify`
- Owner: `product / development / qa / agent / external`
- Next action:
- Intent:
- Local archive directory:
- PRD path:
- Workflow gate marker: `Orca Yunxiao requirement workflow gate`
- Trigger source: `manual_prompt / todo_pool / linked_work_item / followup / unknown`
- Evidence updated at:
- Contract updated at:

### 需求意图与大白话（1 分钟看懂，详见 `requirement-plain-brief`）

> 紧扣医院真实业务场景（科室/工作站、诊疗流转、异常兜底），禁出现裸表名、字段名、类名、接口路径与行号；正文含公式/字段清单时另附逐条白话解码表。本节为零术语首屏摘要，结构化规格展开见 `§4`，仅真正阻断项进入 `§1.1`（最多 1-3 个）。

- **一句话定性**：
- **1. 现场遇到什么麻烦（业务场景 + 脱敏数字样例 + 后果）**：
- **2. 为什么现在会这样**：
- **3. 这次想改成什么样（上下游变化 / 开关档位 / 兜底 / 先不管）**：
- **4. 验收怎么看算改好**：
- **5. 明显笔误 vs 真要拍板的 1-3 句话（附推荐答案）**：
- **云效大白话评论台账**：`commentId=` / `description_sha256=`（或 `草稿未发（命中零写豁免）`）

### 1.1 Blocking Questions

Ask only questions whose answers change implementation, acceptance criteria, rollout, data/API behavior, or UI workflow. Prefer 1-3 options with a recommended choice. If status is `ready_to_build`, write `None` and remove placeholder question rows. If status is `needs_clarification`, include 1-3 blocking questions only.

| ID | Question | Options | Why Blocking | Owner | Status |
| --- | --- | --- | --- | --- | --- |
| None |  |  |  |  |  |

### 1.2 Decision Ledger

Record every answer before continuing. If no decision has been made yet, write `None` and remove placeholder decision rows.

| ID | Decision | Source | Implementation Impact | Decided At |
| --- | --- | --- | --- | --- |
| None |  |  |  |  |

### 1.3 Contract Evidence Summary

- Confirmed:
- Inferred:
- Not confirmed:

### 1.4 Methodology Gate

Use this section to keep the workflow compact but auditable. Default low-risk work to one builder plus local verification. Use focused review for unresolved decisions, UI/workflow, API/database, requirement conflict, weak verification, or explicit review requests. Use mandatory PRD/architecture/implementation/verifier review for multi-repo, permission/release, API/database plus weak verification, or UI/workflow plus requirement conflict cases.

| Gate | Required? | Evidence / Link |
| --- | --- | --- |
| Orca Yunxiao requirement workflow gate | Yes |  |
| Implementation plan before edits |  |  |
| DFHIS build/API guardrail checked | Yes | Confirm no `build.gradle`/`settings.gradle`/`pom.xml`/dependency lock changes. If API contracts/DTOs/Req/Feign clients changed, confirm the matching `df-his-api` module and API jar/release dependency are included, and no project-local `*-api` module is the only contract change. A NEW cross-service `mic-*/agg-*-api` coordinate inside a business service (e.g. jj-guahao importing lc-menzhenjz) violates the no-mutual-dependency red line — run `git diff <base> <branch> -- '*gradle*'` and check imports/`@Autowired` for any added coordinate; move orchestration to BFF instead (see `dfhis-shared-api-contract`). |
| Test-first or regression evidence |  |  |
| Independent review checks |  |  |
| Final verification evidence |  |  |

### 1.5 Review Checks Snapshot

Record independent reviewer outputs here when focused or mandatory review is required. The coordinator decides by evidence against the contract, not by vote count.

| Role | Verdict | Top Risks | Evidence / Dispatch | Reviewed At |
| --- | --- | --- | --- | --- |
| None |  |  |  |  |

## 2. Document Status

- Work item: `{WORK_ITEM_ID}`
- Yunxiao link:
- Local archive directory:
- Archive quality:
- Archive generated at:
- Document generated at:
- HIS code root:
- Analyst:
- Current conclusion: `可开发 / 需补仓库 / 需补需求 / 阻塞 / 待验证`

## 3. Source Evidence

### 3.1 Yunxiao Metadata

- Project:
- Work item type:
- Status:
- Assignee:
- Creator:
- Sprint:
- Customer:
- System/module:
- Priority:
- Parent requirements:

### 3.2 Archive Files

List the downloaded files used for this document. Include `raw.json`, `requirement.md`, `context.txt`, `analysis.md`, `attachments_manifest.json`, parent requirement files, and attachment count.

### 3.3 Attachment Evidence

For every screenshot or attachment that affects implementation, record:

| Attachment | Page/Module | Visible Controls/Fields | Confirmed Requirement Facts | Implementation Impact |
| --- | --- | --- | --- | --- |
| `attachments/...` |  |  |  |  |

## 4. Requirement PRD

### 4.1 Background And Problem

Describe the current business problem in product terms. Do not copy raw HTML or long source excerpts.

### 4.2 Goals

- 

### 4.3 Non-Goals

- 

### 4.4 Users And Scenarios

| User Role | Scenario | Entry Point | Expected Result |
| --- | --- | --- | --- |
|  |  |  |  |

### 4.5 Functional Requirements

Use stable requirement ids, for example `FR-001`.

| ID | Requirement | Trigger/Condition | Expected Behavior | Source Evidence |
| --- | --- | --- | --- | --- |
| FR-001 |  |  |  |  |

### 4.6 Compatibility Rules

Document feature flags/parameters and parameter-off behavior. Parameter-off mode must preserve current behavior unless the Yunxiao requirement says otherwise.

### 4.7 Validation And Error Messages

| Rule | Condition | Message | Blocking? | Frontend/Backend Owner |
| --- | --- | --- | --- | --- |
|  |  |  |  |  |

### 4.8 State Transitions

Describe business state changes before and after implementation.

| Entity | Current State | Event | Next State | Notes |
| --- | --- | --- | --- | --- |
|  |  |  |  |  |

## 5. Current Code Analysis

### 5.1 Repository Map

| Repository | Local Path | Branch | Remote | Role | Present Locally? |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |

### 5.2 Page / Component Ownership Trace

For UI requirements, prove which repository owns the rendered page before editing. The selected task repository may only be a shell/container. Trace routes, menu config, iframe/micro-frontend registration, remote imports, shared package aliases, and screenshot-visible labels. If not a UI requirement, write `Not applicable`.

| Screenshot/Page | Route/Menu Evidence | Mount/Import Evidence | Container Repository | Rendered Component Repository | Conclusion |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |

### 5.3 Existing Flow

Explain the existing frontend-to-backend flow with concrete evidence.

| Step | Current Behavior | Evidence File:Line | Notes |
| --- | --- | --- | --- |
|  |  |  |  |

### 5.4 Affected Frontend Code

| File | Lines/Function | Current Responsibility | Required Change | Risk |
| --- | --- | --- | --- | --- |
|  |  |  |  |  |

### 5.5 Affected Backend Code

| File | Lines/Class/Method | Current Responsibility | Required Change | Risk |
| --- | --- | --- | --- | --- |
|  |  |  |  |  |

### 5.6 Database, Parameter, Dictionary, And API Impact

Do not use project-local `*-api` / API modules or build/dependency edits as the only implementation path. If the requirement needs API contracts, DTOs, Req classes, Feign clients, or external API fields, locate the corresponding shared module in `df-his-api`, include that repository in the implementation/release plan, record the API jar dependency, and verify every consuming service compiles against the shared API. If the `df-his-api` path or release dependency is unclear, mark it as `待确认` and block for architecture/product confirmation.

| Type | Name | Current Evidence | Required Change | Migration/Config Notes |
| --- | --- | --- | --- | --- |
| Parameter |  |  |  |  |
| Dictionary |  |  |  |  |
| Table/Column |  |  |  |  |
| API |  |  |  |  |

### 5.7 Missing Or External Repositories

If a referenced service/API implementation is absent from the local code root, list it here with the evidence that proves it is required.

| Missing Component | Evidence | Why Required | Next Action |
| --- | --- | --- | --- |
|  |  |  |  |

## 6. Proposed Implementation Plan

### 6.1 Design Summary

State the chosen approach and why it matches the existing architecture.

### 6.1.1 Alternatives And Design Confirmation

Keep this short. For focused/mandatory risk, record the main alternatives before edits and the chosen design confirmation.

| Option | Why Considered | Decision | Reason |
| --- | --- | --- | --- |
|  |  |  |  |

### 6.2 Frontend Changes

| Order | File | Change | Dependency |
| --- | --- | --- | --- |
| 1 |  |  |  |

### 6.3 Backend Changes

| Order | File | Change | Dependency |
| --- | --- | --- | --- |
| 1 |  |  |  |

### 6.4 Database/Configuration Changes

Include migration SQL or config records if known. If not known, write the exact table/parameter/dictionary that must be provided and mark as `待确认`.

| Kind | Table / Parameter / Dictionary | Delivery file | Yunxiao data-change value | Attachment required | Verification |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |

If the requirement adds or changes tables, columns, indexes, constraints, views, parameters, dictionaries, tenant seed data, menus, permissions, or config-table rows, create a real SQL/data patch file **that strictly complies with CloudHIS `sql-release-developer-rules.md` (Rules 1.1~6.4 in `dfhis-data-change-sql`) and put its body into the Yunxiao `数据变更` field** — explicit `schema.object` everywhere (including subqueries), single-column/single-action `ALTER TABLE`, no `WITH` CTE, no partial index `WHERE`, no duplicate column-order index, adjacent `DROP VIEW IF EXISTS` + `CREATE VIEW` when rebuilding views, no `begin/commit`, no `do $$`, no stored procedures/functions, and no attachment-only pointers. Do not write `数据变更: 无` (leave the field empty when there is no database change).

Before uploading anything, pushing release SQL, or writing the field, run the mandatory gate and paste its result here:

```bash
python3 ~/.agents/skills/dfhis-data-change-sql/scripts/check_data_change.py --file <requirement_dir>/sql/<id>.sql
```

- [ ] Gate exit 0 (complies with CloudHIS SQL rules 1.1~6.4). If the script exceeds the 16,000-character field cap, write `存在脚本，脚本在附件` in the field, attach the gate-verified `.sql` file, and explain in the comment; that is the only case where the field may point at an attachment.
- [ ] Work-item types without a `数据变更` field: paste the SQL body into a comment instead.

### 6.5 API Contract

For every new or changed API:

```text
API:
Method:
Path:
Request:
Response:
Validation:
Error cases:
Backward compatibility:
```

## 7. Acceptance Criteria

| ID | Scenario | Given | When | Then |
| --- | --- | --- | --- | --- |
| AC-001 |  |  |  |  |

## 8. Test Plan

### 8.1 Developer Verification

- 

### 8.2 QA Regression

| Area | Case | Expected Result |
| --- | --- | --- |
|  |  |  |

### 8.3 Data Setup

- 

### 8.4 Verification Evidence Records

Do not claim completion without fresh evidence. Prefer command, screenshot, build, test, or inspected artifact records over prose.

For frontend repositories, record the selected Node version and package manager before lint/build evidence. If the repo has `yarn.lock` and a legacy Vue CLI stack, try Node 18 + Yarn in the isolated worktree before treating missing dependencies as a blocker.

| Environment Item | Value / Command | Result | Side Effects Checked |
| --- | --- | --- | --- |
| Node version |  |  |  |
| Package manager / lock file |  |  |  |
| Dependency install |  |  |  |

| Type | Command / Artifact | Result | Evidence Link / Output Summary | Collected At |
| --- | --- | --- | --- | --- |
|  |  |  |  |  |

## 9. Risks And Open Questions

| ID | Risk/Open Question | Impact | Owner | Required Decision |
| --- | --- | --- | --- | --- |
| Q-001 |  |  |  |  |

## 10. Developer Checklist

- [ ] Confirm archive quality and source evidence.
- [ ] Complete jargon-free plain-language brief & 5-category errata scan per `requirement-plain-brief` (and for modification-authorized non-exempt Yunxiao items, deduplicate with full pagination, sanitize 400 glyphs, post Markdown comment, read back, and record `commentId` + `description_sha256`).
- [ ] Confirm Requirement Contract status is `ready_to_build` before code edits.
- [ ] Record answers to blocking questions in the decision ledger.
- [ ] Confirm all impacted repositories exist locally or record missing repositories.
- [ ] For UI work, confirm page/component ownership and mounted repository before edits.
- [ ] Apply database/parameter/dictionary changes: SQL body written into the `数据变更` field (plain PostgreSQL DDL/DML) and `check_data_change.py` exits 0.
- [ ] Implement backend changes.
- [ ] Implement frontend changes.
- [ ] For frontend repositories, confirm Node/package-manager selection and guard against dependency-definition churn before local verification.
- [ ] Run local verification.
- [ ] Update this document with actual changed files and validation results.
- [ ] Push branch and comment on Yunxiao if code was changed.
- [ ] Data-change gate passed before the comment/attachment/field writeback (see 6.4).
