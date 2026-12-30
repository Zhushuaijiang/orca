# Yunxiao code delivery workflow

Read this file only when a requirement is ready for code edits or delivery.

## Prepare and edit

1. Confirm `PRD_AND_CODE_ANALYSIS.md` has a non-blocked contract, current evidence, affected repositories, exact files/symbols, implementation plan, and acceptance checks.
2. Resolve each remote from an existing local clone. Use `prepare_local_worktree.py` to create `{requirement_dir}/code/<repo>` on `feature-DFHIS-12345` for a requirement, including reopened work and follow-up fixes. Reuse its existing feature branch; a reopened requirement is not a new hotfix flow. A separately authorized bug flow may use `hotfix-DFHIS-12345`. Do not copy a server checkout.

   新分支的**基线**不要默认 develop/master 或任务 brief 给定的分支：仓库活跃集成分支通常是 RC 分支（近期需求与 bugfix 都 cherry-pick 落在那），目标页面可能已带同类问题的部分修复。开工前先在 remote 上找到活跃 RC 分支并对目标文件 `git log` 近期同类变更，再基于它创建工作分支。场景（2026-11-04 DFHIS-33034）：给定分支基于 develop 切出（develop 停在 DFHIS-20900），而同页布局修复 DFHIS-31431 已在 `RC_2.16.1_250514`；核对后换基线，发现 31431 只修了一半（flex:1 无 min-height:0），避免在陈旧基线上重复合并冲突或重复修复。

   **客户医院专属需求：医院名/缩写不是发布线证据**（2026-11-18 DFHIS-33225 实证）：标题带 `{新疆白鸟胡}` 即按 XJBNH 客户线切基线交付，用户随后指出白鸟湖现场实际走 `release_2.15.3_SP20_261013`——整版重建。切基线前先核实客户实际运行线：云效工作项「客户端/服务端变更」字段的近期交付记录、同客户上一单的基线、或直接问用户，再对目标文件做线间 diff（同一缺陷不同线的守卫/分支结构可能不同——SP20 该段已带 `index.vue` Delete 守卫与 `jiaShouLx===-1` 负项分支，XJBNH 没有）。错误基线的代价不可回收：云效评论不可删除（DFHIS-33225 留 3 条：24376644 初版/24378615 错线版/24377934 更正版），且测试名、守卫点、行号全部要按新线重做。核实方法见 `his-release-merge`「多发布线并行交付」节。
3. Immediately before an edit, run:

   ```bash
   python3 scripts/guard_code_edit.py --requirement-dir /path/to/DFHIS-12345 /exact/file
   ```

   新建文件时不要把尚不存在的文件路径传给守卫（会报 `path does not exist`，退出码 2）。先紧贴创建动作对**现有父目录**运行同一守卫，通过后创建；之后修改已存在的文件时再守卫具体文件。场景：2026-11-03 门诊医技划价新增回归测试，误传新文件路径而暂停，核对脚本接受目录并经协调者确认后改为目录守卫。

   Orca worker 环境下，环境提供的隔离 worktree（`~/orca/workspaces/<repo>/<task>`，专用分支）无法映射到守卫的 `{requirement_dir}/code/<repo>` 真实目录约定（resolve 拒绝 symlink、路径必须在 requirement-dir/code 下）。此时不要强行改造路径或放弃隔离：守卫的意图是「只在本需求的隔离工作区改代码、不触碰原始检出」。确认 Orca worktree + 专用分支已满足该意图（Orca 环境指令也明确要求在其中工作）后，直接在 Orca worktree 内实施，并在交付中记录该偏差与隔离证据。场景：2026-11-04 DFHIS-33034。

   守卫分支白名单是**精确匹配** `{feature-<ID>, hotfix-<ID>}`（脚本 `allowed = {f"feature-{work_item}", f"hotfix-{work_item}"}`），带任何后缀的分支（如 `feature-DFHIS-33031-v2`）一律 `exit=2` 拒绝。场景（2026-11-04 DFHIS-33031）：监督方为避开已推送的旧方案 B 分支 `origin/feature-DFHIS-33031`，要求前端用 `-v2` 后缀分支，守卫直接拒。错误做法：把后缀分支当成「guard 例外」申请绕过（第一回合曾获准，监督方随后否定并要求修根因）。正确做法：本地 worktree 用**不带后缀**的 `feature-DFHIS-33031`（可从干净基线重建独立 clone，守卫即通过、零例外），推送由原 agent 用显式 refspec 落到远端后缀分支：`git push origin feature-DFHIS-33031:feature-DFHIS-33031-v2`——远端保留 `-v2` 语义、又不覆盖已存在的旧分支，全程不 force-push。即「分支后缀属于远端命名，不属于本地守卫分支」。

4. Implement the smallest evidence-backed change. Keep requirement ids out of production identifiers; use business names.
5. 缺陷修复（含重开续修）在实现前必须过 `his-evidence-prompt-guide` 核心约束第 10 条的取证门：本地已复现错误行为（链路级红测试/报文重放/运行时观测三者其一），且能说明判定点实际收到的输入；改完的回归必须驱动真实调用链。无法本地复现时先解决观测手段，不得以发布代替验证。
6. Add focused unit/regression tests for the changed branches. Use `his-workflow-harness` to select Node/JDK/package manager and run tests plus build. Record commands, runtime versions, scenario count, and results.

## 同一需求统一沿用 feature 分支

用户在 DFHIS-32118 明确纠正：同一需求的修改和重打开续修统一在 `feature-DFHIS-<ID>` 上进行，再按 `his-release-merge` 合入实际 16.1 和 15.3 版本分支。不要因为这次动作叫“修复”就新增 hotfix 来源，也不要随版本另建永久 hotfix 或 feature 后缀分支，除非用户另有明确指示。

- 已有 feature 分支时保留其提交，正常追加本需求的实际修复 diff；不为了来源统一而覆盖或 force-push 原分支。
- 已在版本分支存在等价修复时，用实际改动文件和 patch-id 核对最终行为；把修复补齐到 feature 后不重复合入版本分支，不重写共享分支历史来美化来源。
- 服务端/客户端变更字段按当前有效交付整理，只列统一 feature 来源和已实际合入的版本分支；hotfix 等过程分支留在历史评论和审计证据中，不继续叠加进字段。
- 整理字段前必须确认 feature 中真实包含最终修复，不能只把字段里的 hotfix 字样改成 feature。用户明确要求纠正旧条目时可替换、去重这些条目，同时保留其他仓库的有效变更及工作项状态、归属、数据字段。

来源：2026-10-22 DFHIS-32118 用户纠正及三个仓库 feature 正常追加、两版本等价修复核验、云效字段回读证据。

## Null-pointer summaries and existing caller contracts

When an archive contains only `NullPointerException` without a business stack, inspect the same call chain's existing null-value handling before classifying the entire change as blocked. If current code gives an explicit convention and a regression reproduces a violation, implement that narrowly proven defect and record the original-site correlation as a separate acceptance limitation. Do not infer missing amounts, group identities, or other business defaults without code or business evidence; do not report the hospital incident as resolved merely because the local regression passes.

Source: DFHIS-32767 (2026-10-19). Earlier passes stopped after demonstrating multiple candidate null paths. The later pass found an explicit upstream aggregation convention, reproduced four failures through the real BFF query method, and shipped a two-site aggregation correction with 53 passing tests plus a build. The original hospital stack and post-deployment acceptance remained pending. This is a bounded code-delivery decision, not authority to invent a clinical or financial default.

## Evidence by change type

- Any code: `passing_test` plus actual runtime version.
- Frontend/workflow: build plus final-page screenshots; inspect the images before upload.
- Backend/API: focused tests plus compile/build.
- SQL/data/config/parameter/dictionary: validate the exact patch against `dfhis-data-change-sql` (including CloudHIS platform rules 1.1~6.4 in `../../dfhis-data-change-sql/references/sql-release-developer-rules.md`: explicit `schema.object` everywhere including subqueries, no `WITH` CTE, single-action `ALTER TABLE`, no partial index `WHERE`, no duplicate key-column-order index, `DROP VIEW IF EXISTS` adjacent to `CREATE VIEW`, no `do $$` / `begin/commit` / stored procedures), run `check_data_change.py` to exit 0, and write the SQL body directly into the `数据变更` field (only >16,000-char scripts attach `.sql` and write `存在脚本，脚本在附件`; release SQL files follow `版本号__序号__schema名.sql`). Field, attachment (if any), and repo SQL must match.
- Clinical semantics or mandatory HIS MCP case: `business` evidence.
- Release requested: local build plus Jenkins, deployment, and smoke evidence.

Code review is not runtime evidence. If a material edit follows verification, rerun affected checks and replace superseded evidence.

## Commit and push

**HIS 零豁免硬闸**：任何 HIS 代码修复（含生产加急热修）必须先有真实 `DFHIS-*` 云效单号（建单默认先指派竺帅江 `64f14341e7be53b98de143c1`），需求分支名含 `DFHIS-*`（`feature-DFHIS-<ID>`），commit message 精确使用该工作项的完整云效 URL（`/req/DFHIS-*` 或 `/bug/DFHIS-*`，与 claim「提交信息」完全一致）。Push the explicit requirement branch and verify upstream tracking with `git status -sb`.

**为什么必须显式 refspec**：`prepare_local_worktree.py` 从本地克隆建需求分支时，分支 upstream 会被设为切基的 RC 基线——`git status -sb` 显示 `## feature-DFHIS-xxxx...origin/RC_2.16.1_250514`（DFHIS-33089 2026-11-08 实测）。此时裸 `git push` 会把需求提交误推上共享 RC 线。正确做法：`git push -u origin feature-DFHIS-xxxx:feature-DFHIS-xxxx`（显式 refspec 顺带把 upstream 修正回需求分支），推送后 `git status -sb` 应显示 `...origin/feature-DFHIS-xxxx`。

开发阶段禁止把未审未验的 `feature-*` 提交误推上共享 RC 分支；Do not change build definitions or a project-local API module to bypass unpublished shared contracts.

### 四步必做收尾闭环与 16.1（`RC_2.16.1_250514`）隔离合线授权（2026-12-20 老板常设授权）

单条云效需求完成代码实现后，统一执行以下**四步必做闭环**，任一步未通过或存在冲突/硬阻断时**严禁推送 16.1**：

1. **Step 1 — 独立代码 Review**：所有代码改动必经独立代码 Review；检出 P0/P1 阻断项必须修复并复审清零（0 P0 / 0 P1），不得口头跳过。
2. **Step 2 — 真实测试验证（不得出错）**：按改动类型执行单测、构建、运行态或页面真机/沙箱验证；凡涉库表/SQL/参数/字典/菜单/视图/索引，必先核对最新在线 SQL 权威规则 `http://192.168.1.10:18100/s/iYe53rCGTZgzFFY/download`（规则 1.1~6.4，严禁旧链 `LBKLMHQaZJdWsz3`）并跑通 `check_data_change.py`（退出码 0）。
3. **Step 3 — 验证结果与脱敏截图评论回写云效并独立回读**：推送 `feature-DFHIS-*` 后，将验证结果（用例覆盖、单测/构建/运行态输出、仓库/分支/提交 SHA、未验证边界）与**核验已脱敏**的截图上传工单附件并内嵌至云效评论（单次发送，400 特殊符号预清洗），同步回写结构化字段（含 `是否AI修改=是`），并通过 `list_work_item_comments` / `list_workitem_attachments` / `get_work_item` 只读回读确认全部无误。*三省六部前置门禁衔接*：若任务要求先送门下省终审，则先将脱敏截图、验证证据与评论草稿落盘归档目录送门下省裁决，获「准予放行」后再连续执行 Step 3 正式写云效与 Step 4 合线推送。
4. **Step 4 — 全部通过且无阻断后，隔离合入 16.1（`RC_2.16.1_250514`）提交推送、远端回读与钉钉群通知**：
   - 在**隔离 worktree / 独立本地 clone**（严禁污染原始聚合源码仓）基于最新 `origin/RC_2.16.1_250514` 按 `his-release-merge` 规范 `cherry-pick -x` 本需求实际提交（不整并分支世系、整理干净 commit、提交信息为云效完整 URL、排除 `npm run build` 副作用改写的 `public/config.json`），执行 `his-release-merge` §5.7 完整性核对（0 冲突标记 + 文件清单覆盖 + 零上下文 patch-id / 新增行命中 + 目标线编译/单测校验）；
   - 使用显式 refspec 推送（`git push origin ${SHA}:refs/heads/RC_2.16.1_250514`，严禁 `--force` 或改写共享历史），执行 `git ls-remote origin refs/heads/RC_2.16.1_250514` 回读远端 SHA 与本地 HEAD 完全一致；
   - 在云效 `服务端变更` / `客户端变更` 按实际交付分支逐行补记 `仓库：RC_2.16.1_250514`（中文冒号、无空格、无哈希），推送成功且远端回读一致后按 **`dingtalk-group-notify`** 发送钉钉群合并通知（若为被主会话派发且任务书明示由主会话统一通知则按指令跳过并留痕；Review 未过、测试失败、冲突未解或仅预发演练时严禁发群通知），最后清理临时隔离目录。

#### 防误合守卫与非标准 16.1 仓分支矩阵

| 阻断 / 仓库类型 | 判定条件 | 执行动作 |
|---|---|---|
| **质量 / 冲突硬阻断** | Review 存在 P0/P1、测试/构建失败、SQL 门禁非 0、云效评论回读失败、`cherry-pick` 冲突无法按原 diff 安全解开或目标线测试变红 | **严禁推送 16.1**；必须先修复重验闭环，无法闭环则显式标记 `blocked` 汇报精确原因 |
| **常规 CloudHIS 前后端仓**（`df-web-*`、`df-mic-*`、`df-agg-*`、`df-bff-*`、`df-sapi` 等） | `git ls-remote origin refs/heads/RC_2.16.1_250514` 存在 | 推 `feature-DFHIS-<ID>` 并在四步全绿后隔离合入推送 `RC_2.16.1_250514` + `ls-remote` 回读 + 钉钉群通知 |
| **`df-web-vte`**（2026-12-08 双线直合授权） | VTE 前端仓 | 四步全绿后同时合入推送 **16.1（`RC_2.16.1_250514`）+ 15.3（`release_2.15.3_250515`）** 双线（不含 `SP20`，排除 `public/config.json`） |
| **`qc-ai`**（2026-12-08 直合授权） | 独立质控平台仓，无 `RC_2.16.1_250514` | 核对 `git remote -v` 指向真实 GitLab 后，四步全绿合入推送 **`master`** |
| **共享契约仓 `df-his-api`** | 仅有 `dev` 集成分支，无 `RC_2.16.1_250514` | 合入推送 **`dev`**，严禁自建 `RC_2.16.1_250514` |
| **YGT 医共体平台仓（`df-ygt-*`、`df-web-ygt*`、`df-web-base`）** | 统一 `master` 主线，无 `RC_2.16.1_250514` | 走 `$ygt` + `df-ygt-main` harness，合入推送 **`master`** |
| **远端无 `RC_2.16.1_250514` 的特殊/医保/老仓**（如 `df-mic-yibao-xinjiang`） | `git ls-remote origin refs/heads/RC_2.16.1_250514` 返回空 | **严禁盲目新建远端 `RC_2.16.1_250514`**！按该仓契约处理（医保无 15.3/16.1 线可按确认落 `dev`，其余仓仅推 `feature-DFHIS-<ID>` 并显式声明「远端无 `RC_2.16.1_250514`，未新建分支」） |
| **工单/用户显式指定非 16.1 目标线**（如 `15.3` / `SP20` / `SP21` / 客户专属线） | 正文、评论或用户指令明确指定发布线 | 严格按指定发布线执行（未经单独授权不得擅自直推未授权 `release_2.15.3_*` / `SP*` 线）；仅在明确要求同时合 16.1 时再额外合入 `RC_2.16.1_250514` |

GitLab 网络、认证、显式推送和远端 SHA 回读统一使用 `gitlab-network-delivery`，本文件不维护第二份网络命令副本。云效侧负责分支提交信息、推送后的结构化变更字段、评论回写与 16.1 闭环对账。


### 数据变更门禁（发云效与发版之前，硬门禁）

需求只要有数据库结构 / SQL / 参数 / 字典 / 菜单 / 视图 / 索引变更，**每个需求都必须先核对最新在线权威规则 `http://192.168.1.10:18100/s/iYe53rCGTZgzFFY/download`（严禁使用已失效旧链 `LBKLMHQaZJdWsz3`），强制通过 `dfhis-data-change-sql`（含 CloudHIS 智能运维管理平台 [sql-release-developer-rules.md](../../dfhis-data-change-sql/references/sql-release-developer-rules.md) 规则 1.1~6.4），并把 SQL 正文直接写进云效「数据变更」字段，门禁退出码 0 后才允许发评论/传附件/回写字段/合入 16.1/构建发版**。2026-10-27 全量扫 1357 条工单整改 68 条，2026-11-26 平台《SQL规则不通过清单》再次集中拦截裸对象（5.3）、部分索引（4.5）、同列序重复索引与重复段（4.6）、同列重复改类型（6.3.3）、`DROP VIEW` 缺 `IF EXISTS`/未紧邻 `CREATE VIEW`（6.4）。

发云效或合入发布线前必须跑通（退出码 0）：

```bash
python3 ~/.agents/skills/dfhis-data-change-sql/scripts/check_data_change.py --file <requirement_dir>/sql/<id>.sql
python3 ~/.agents/skills/dfhis-data-change-sql/scripts/check_data_change.py --work-item <DFHIS-ID>
```

- 非 0 时严禁继续上传/评论/回写/发版；按门禁报错的 `[规则 X.Y]` 逐条修复：补齐所有对象的 `schema.` 前缀（含子查询 `FROM/JOIN`）、改写 `WITH` CTE 为子查询、拆分单句多列 `ALTER TABLE`、移除部分索引 `WHERE`、消除同列序重复索引、将不兼容视图升级改为紧邻成对的 `DROP VIEW IF EXISTS schema.view;` + `CREATE VIEW schema.view AS ...;`、去掉 `begin;/commit;` 与 `do $$`、把附件指针改为 SQL 正文。
- 脚本长度上限 **16,000 字符**（实测 400）；超长时字段写「超过字段上限 + 摘要 + 附件名」，并在评论说明原因，这是唯一允许指向附件的场景。
- 工作项类型没有「数据变更」字段（缺陷类型、个别需求类型）时，把 SQL 正文贴到评论里并说明原因。
- 数据库函数体（`create or replace function`）无法普通化，属例外，需在评论说明。
- 脚本里不得出现数据库密码、令牌或患者敏感数据；门禁结果与执行证据一并写进 PRD 证据表，不只在聊天里口述。

**只改「数据变更」字段，不要顺手传 `--status-name`**：`update_yunxiao_completion_fields.py` 默认值是「开发测试」，会把已经走到「待测试」的单子回退（2026-10-27 DFHIS-32736 实测踩坑，需用 `list_workitem_activities` 查原状态再改回）；也会把停在「待开发」的单子**推进**到「开发测试」（2026-11-07 DFHIS-33088 实证：仅想回写客户端变更字段、未传 `--status-name`，状态被默认值流转，且空服务端字段同时产生校验误报）。脚本总是提交 status 字段、没有"保持原状态"模式——不想动状态时优先用下一段的「当前状态名」保位形态；不适用时改用 MCP `update_work_item` 只提交目标字段键（不带 status），写字段前先 `get_work_item` 回读当前状态。

**「只写字段不流转」的已验证形态（2026-11-17 DFHIS-33316 实证）**：`update_yunxiao_completion_fields.py` 没有专门的保持原状态开关，但把 `--status-name` 传成**当前状态名**（缺陷「待修复」现场实测）即可原地不动——`find_status_id` 能解析该名称，`update_work_item` 写同值状态等于不发生流转；同时传 `--no-add-assignee --no-add-current-user`，participants 只沿用回写前的 `before` 快照，负责人不变。`check_handoff_before_network` 对非默认状态直接放行，不会因缺交接台账被拦。现场执行后回读：状态仍为「待修复」、`assignedTo` 未变、`--append-client/--append-server/--append-data` 三字段合并生效、脚本自带 verification 五项全 true。适用范围只到已实测的「非默认流转目标」状态；其他状态先用 `get_work_item_workflow` 确认同值提交不会触发流转，拿不准就仍走 MCP 只提交字段键。

**误转「开发测试」后的唯一回退路径（2026-11-07 DFHIS-33088 实证）**：脚本带 `--status-name 待开发` 直接回退被 400 拒绝（"当前状态:开发测试不能流转到目标状态:待开发"）；工作流唯一回退节点是「再次打开」，两步走：MCP `update_work_item` 只提交 `{'status': '30'}`（再次打开）并回读，再只提交 `{'status': '<待开发 statusId>'}` 并回读；每步独立 `get_work_item` 确认，已写入的字段与评论不重发，负责人/参与人不碰。

## Yunxiao closeout

Before the `开发测试` transition in step 4, apply the [development-test handoff conditions](../../dfhis-reopen-lessons/docs/reopen-audit.md#开发测试交接条件). A confirmed narrow code fix may be delivered while a hospital incident remains uncorrelated; report that boundary. This does not qualify an untested new main workflow or unresolved original feedback for automatic handoff. Missing production-release validation alone is different from missing development self-verification.

**需求方指示先行转测、运行态仍未验证（2026-10-30 DFHIS-32880）**：先把环境阻塞穷举完（换科室、刷新列表、换不同就诊状态病人；必要时用诊间挂号造可控病人），仍无法完成 UI 主路径时，不要只停在 `ready_to_verify` 结束回合。需求方明确要求「转开发测试」时按指示流转并交接，但交付评论与 `yunxiaoRequirementOutcomes` 必须写清 `runtime_ui: not_verified`、具体阻塞、已尝试路径和测试环境复验要点，不得表述为已验证。这是需求方对自动交接门禁的覆盖，不是门禁本身放宽。

**用户授权转测但交接台账不完整时的落地路径（2026-11-09 DFHIS-33088 实证）**：需求根目录只要存在 `handoff-evidence.json`/`reopen-evidence.json`（哪怕是本次为记录授权而新建的），`update_yunxiao_completion_fields.py --status-name 开发测试` 就会在联网前被 preflight 拒绝（"development-test handoff evidence incomplete: findings/cases/target branch/final repo heads/..."）。此时**不要补造台账条目、更不要把未跑的 runtime 写成已验证**来哄过 `check_reopen_evidence.py`；按用户显式指示改走 MCP `update_work_item`，`updateWorkItemFields` 只提交 `status`（开发测试 statusId）+ `assignedTo` + `participants`（数组，只放接收人一人），一次完成状态与归属；随后独立 `get_work_item` 回读三项，并补发一条交接评论写明 `runtime_ui: not_verified`、已验证范围（组件级/页面级证据）与测试侧待办（Windows Launcher、已收费处方、物理打印等）。台账文件如实保留为"requested_by_product_owner"记录，不删除也不补假条目。

**缺陷工作流的直接流转（2026-10-27 DFHIS-32905 实证）**：缺陷（Bug）从「待修复」可直接一步转「开发测试」，不必经过「待开发」；`update_yunxiao_completion_fields.py --status-name 开发测试 --handoff-assignee <userId>` 一次完成状态、负责人与唯一参与者，回读 `status=开发测试`、`assignedTo`/`participants` 均为接收人。需两步走的限制只适用于「新」。

**产品类需求「新」的两步流转与部分写入（2026-11-04 DFHIS-33039 实证）**：直接 `新 -> 开发测试` 返回 400「当前状态:新不能流转到目标状态:开发测试」，必须先 `新 -> 待开发`，再 `待开发 -> 开发测试`。首次 400 不一定整体回滚：本次客户端变更和负责人已写入，仅状态未变。失败后先 `get_work_item` 回读实际字段、负责人、参与者和评论，再只补缺失状态/字段；禁止盲目全量重放或重复发评论。最终仍须独立回读开发测试、接收人负责且为唯一参与者。

For reopened work, pass `--handoff-evidence /path/to/reopen-evidence.json` to `update_yunxiao_completion_fields.py`, or put the ledger at the requirement root as `handoff-evidence.json`. The script checks declared evidence before the transition and rejects incomplete handoffs; a successful check still requires review of evidence authenticity and coverage.

1. **先写「数据变更」字段正文并跑门禁**（见上节），再处理其它交付物：UI 截图按需用 `upload_yunxiao_attachment.py` 上传并核对 name/size/id；SQL 脚本不再作为唯一载体放附件。
2. Post a comment with `comment_yunxiao.py` containing repo, branch, commit, changed files, fix summary, test/build evidence, screenshot links when relevant, and the handoff path. **若开工阶段尚未按 `requirement-plain-brief` 上传脱敏大白话评论（全分页查 `list_work_item_comments`，按无右括号前缀 `【需求大白话解读` 及历史语义兜底检索均未命中，且未命中零写豁免），须先补发（使用 `--format-type MARKDOWN` 或直调 MCP `create_work_item_comment` 显式传 `formatType: "MARKDOWN"`；轻量豁免见该技能）**。Keep all auto-posted comment IDs so they can be excluded manually when resolving the last requirement commenter (`update_yunxiao_completion_fields.py` does not auto-filter them).
3. Comment publishing is single-shot. Yunxiao has no comment-delete tool, so a re-send leaves a permanent duplicate. When the first run's output is truncated, swallowed by a pipe (`grep`/`tail`), or otherwise unclear, do **not** re-send to "find out" — first verify via a read-back (`list_work_item_comments`) whether the comment already exists, and only then decide. Redirect/tee the first run's output to a file inside that same command. Recurrence #10 (2026-10-20, DFHIS-32809): a tool-call response was truncated, judged failed, and re-sent, producing duplicate comments 23719101/23719210; same family as pipe-swallowed first runs. Even when the loaded copy of this skill lacks this rule, follow it.
4. Read current custom fields before writing. For incremental deliveries use `--append-client`, `--append-server`, or `--append-data`; never replace existing entries with `无`. `update_yunxiao_completion_fields.py` defaults `是否AI修改` to `是` whenever the work item type defines that field (override with `--ai-modified 否` or skip with `--ai-modified ""`).
5. Check the live status and `assignedTo` via `get_work_item` before any `开发测试` update, following `yunxiao-contacts` as the source of truth:
   - **Already in `开发测试` (highest priority, `yunxiao-contacts` §0.1)**: keep the original `assignedTo` and `participants` unchanged. Call `update_yunxiao_completion_fields.py` **without** `--handoff-assignee` (the script omits `assignedTo`, does not auto-add the current token user into `participants`, and rejects a different `--handoff-assignee` with exit `1` before calling `update_work_item`). Only when the user explicitly requests reassignment in this turn, or the live owner is `DELETED`/disabled/a system account, pass `--allow-reassign-in-devtest --handoff-assignee <uid>` and record the reason.
   - **Transitioning from a non-`开发测试` status** (`新` / `待开发` / `开发中` / `待修复` / `再次打开` into `开发测试`): follow `yunxiao-contacts` (§0.5 VTE → §0.6 文书 → §1～3 excluding 竺帅江, 王哲宏, and disabled accounts, checking live sprint load). Prefer an eligible last requirement commenter; when comments are absent or that author is ineligible, autonomously choose another in-service developer from the directory, verify `ENABLED` plus `userId`, and do not stop merely to ask the user to choose. Run `update_yunxiao_completion_fields.py --handoff-assignee <chosenUserId>`; set only fields matching actual changes, preserve unrelated values, and require read-back of that same assignee, exactly one matching participant, and no 竺帅江/王哲宏 in either field (VTE §0.5 excepted). Explicit user recipient instructions take priority.
6. Keep final acceptance separate from delivery. Before release use `code_pushed_pending_release_validation`; after release verify the deployed child bundle and UI. Missing post-release evidence does not erase completed code delivery, but it does block a claim of final production acceptance.

Any failed comment, attachment, field update, or read-back leaves that closeout step incomplete. Report the exact error and remaining owner.

### Comment text: special symbols are rejected with 400

The Yunxiao comment API returns 400 「请检查是否存在特殊符号或者表情符号」 for `→`, circled numbers (`①②③`), `…`, `·`, `｜`, and emoji (e.g. `🤖`). Measured 2026-10-21 (DFHIS-32384): the first delivery comment containing those glyphs failed; after replacing `→`→`->`, `①②③`→`(1)(2)(3)`, `…`→`...`, and dropping the emoji line, the same content posted (comment 23753998). Chinese punctuation (`——`、`（》、《`) did not trigger the filter. Sanitize these glyphs before the first send — unlike a truncation, a 400 means nothing was created, so a cleaned re-send does not duplicate. Suspect symbols before length. Attribution banners belong to PR descriptions and commit messages only, never comment text.

### Comment ID/body: desensitized placeholder tokens from local archives (2026-11-06 DFHIS-33076)

脚本从本地归档文件取工单号时，该字段可能已被运行时脱敏替换成占位符 token（非真实 `DFHIS-<数字>`）。本次评论命令拿占位符当工作项标识发出：只读回读确认评论侥幸落在目标项（评论 24097871），但正文带着占位符，且云效评论不可删，只能补一条更正评论声明以更正内容为准。发评论/回写前先校验工单号格式为真实 `DFHIS-\d+`（或取 claim「提交信息」原始 URL 里的 ID）；格式不符就停止，用 `get_work_item`/claim 原文拿真实 ID 后再发，发布后仍按单次发送 + 只读回读规则确认落点与正文。

### Attachment size: gateway body cap is far below the 10 MB file cap

`upload_yunxiao_attachment.py` inlines the file as base64 `fileContent` (a remote MCP server cannot read local paths). The Yunxiao MCP gateway caps the **request body at about 100 KB**, so the documented 10 MB per-file limit is not the binding constraint. Measured 2026-10-19 (DFHIS-32753): a 98 KB base64 payload passed; 113 KB returned HTTP 413. That means source files above roughly 73 KB fail even though they are far under 10 MB.

- Before uploading, keep the full-resolution original locally and upload an evidence-region crop/re-encode instead. Crop to the rows or panel that prove the result; do not downscale until text is unreadable. State in the comment that attachments are cropped evidence versions and where the originals are.
- Per-file limits still apply on top of this: ≤10 MB, and svg/tiff are rejected. A screen recording above 10 MB cannot be attached at all — keep it local and name that limitation explicitly; never silently drop it.
- There is no attachment-delete tool (MCP exposes none; OpenAPI `DELETE .../attachments/{id}` returns 404). Never upload probe or temporary files to a real work item. Verify with `list_workitem_attachments` (name + size) using the id/size returned by the first upload; do not re-upload just to "check".
- Patient-data screenshots must be verified masked **before** upload: open each image and check. Mask DevExtreme grids by column `dataField`, not by column index (fixed/frozen columns shift indices). Measured 2026-11-05 (DFHIS-33033): index-based masking left patient-name columns visible, and the images could not be withdrawn — the only remedy was a follow-up comment with corrected images.

### Large files: post multipart to the Yunxiao OpenAPI directly (2026-11-01 DFHIS-31939)

The ~100 KB cap belongs to the MCP gateway JSON body, not to Yunxiao itself. The same personal access token works straight against the Projex OpenAPI:

```bash
curl -X POST "https://openapi-rdc.aliyuncs.com/oapi/v1/projex/organizations/{orgId}/workitems/{workItemId}/attachments" \
  -H "x-yunxiao-token: pt-..." -F "file=@/path/to/file.mp4"
```

Measured: a 7.37 MB mp4 returned HTTP 200 and `list_workitem_attachments` read back the same id/size; a 27 KB probe and two ~70 KB screenshots uploaded through the same route behave identically. The documented ≤10 MB per-file limit still applies (svg/tiff rejected). Prefer this route for full-resolution screenshots and screen recordings instead of downscaling them to ~70 KB; keep the MCP helper for tiny images and when you need the returned `embedMarkdown` link inline.
