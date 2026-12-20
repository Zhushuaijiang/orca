---
name: his-deliver
description: 可选的多模型隔离交付流水线（默认关闭，仅当用户显式调用 /his-deliver 或明确要求启用外部多模型编码流水线时才触发，不作为普通云效需求的默认入口）。主控模型负责分析与验收合同，后台默认首选 GLM-5.4 多轮沙箱编码、Kimi 3.1 Pro 独立评审（支持零配置自动发现与自定义路由，可选工作区 required_models 约束），并校验真实网关回执与隔离沙箱测试证据。支持 doctor 自检、routes 路由健康度、start 单规格首派、--light-review 分级评审、status 查询与 resume 接续。
---

# his-deliver — 多模型隔离交付流水线（默认关闭，显式按需启用）

> **触发边界**：本技能**默认不开启**。普通 HIS/云效需求与缺陷直接由当前终端模型在工单隔离 worktree 中按 `yunxiao-requirement-archiver` 编码验证；**仅当用户显式调用 `/his-deliver`、或任务明确要求使用外部多模型流水线时**才启用本技能。

入口脚本为本技能目录下的 `scripts/deliver.py`（Python 3.11+）。全局选项 `--root <云效目录>` 必须放在子命令之前，默认读取 `HIS_DELIVER_ROOT` 或 `~/workspace/yunxiao`。已有原生领取时沿用原工单目录与归档；业务候选仅落在工单隔离目录，不直接覆盖主代码仓，也不越权执行外部交接。

## 命令速查

```bash
SCRIPT="<skill_dir>/scripts/deliver.py"
python3 "$SCRIPT" doctor                                              # 首次使用或排障前检查本机依赖、路由与冷却状态
python3 "$SCRIPT" routes                                              # 查看当前工作区约束下的编码/评审候选链与冷却状态
python3 "$SCRIPT" init-routes [--write] [--force]                     # 按本机配置生成可移植 routes.json 模板（--write 落盘）
python3 "$SCRIPT" clear-cooldown [alias]                              # 更换新 Key/恢复额度后立即清除指定或全部路由冷却
python3 "$SCRIPT" start <工单号> --spec <spec.json>                   # 推荐：从单份规格一次生成 5 份前置产物、解析基线 SHA 并派发
python3 "$SCRIPT" --stage <阶段名> start <工单号> --spec <spec.json> [--light-review] # 多仓/分批：纯测试或 *-fix 小修批可用 --light-review（单轮 R1）
python3 "$SCRIPT" bundle <工单号> --spec <spec.json>                  # 仅生成/刷新前置产物（含各 stage 对齐快照/计划）
python3 "$SCRIPT" start <工单号> --source <脱敏快照> --plan <计划.json> [--light-review] # 已有独立快照与计划时一次锁定并派发
python3 "$SCRIPT" prepare <工单号> --source <脱敏快照文件>             # 锁定工单原文修订并初始化状态
python3 "$SCRIPT" submit <工单号> --plan <计划.json> --revision <rev> --expected-version <ver> [--light-review]
python3 "$SCRIPT" wait <工单号> --timeout 1800                        # 等待后台 worker 结束并返回最终状态 JSON
python3 "$SCRIPT" status <工单号>                                     # 只读查询阶段、running、active_dispatch、recovery 与证据
python3 "$SCRIPT" summary <工单号>                                    # 多阶段交付时汇总全部 stage 的就绪态、heads、耗时与冲突核验
python3 "$SCRIPT" resume <工单号>                                     # 恢复 blocked/stale 或接续中断的后台 worker
python3 "$SCRIPT" apply-edits <工单号> --edits <edits.json> --reason "<原因>" # 非固定模型计划且全线耗尽经用户授权时兜底提交补丁
```

## 前置依赖与跨机器路由体系

- 本机需具备 Python 3.11+、`git`、`kimi` CLI（推荐配本机 Magpie 网关以启用账本级回执核验）；macOS 默认通过 `sandbox-exec` 执行写隔离验证，非 macOS 机器若需在临时目录运行验证须显式设置 `HIS_DELIVER_UNSANDBOXED_VERIFY=1`（证据自动标注 `sandbox: "disabled-by-env"`，默认绝不静默跳过隔离）。
- **零配置全自动智能匹配（默认无需任何手工配置或点击向导）**：
  1. **自动发现本机 Magpie 全部强模型（优先）**：直接扫描 `~/.kimi-code/config.toml` 与 `~/.config/magpie/providers.json`，优先标准首选（编码 `zhipu/glm-5.4`，评审 `kimi-code-cn/k3.1-pro`），并按能力梯队自动纳入本机任意 provider 命名下的强模型（GLM/Kimi/Gemini/Claude/Qwen/GPT/DeepSeek/未来新强模型及内置插件 provider），自动过滤 `group/*`、`auto/*` 与 `*-free`/`*-flash`/`*-air` 弱模型。每条 Magpie 路由强制核验 `~/.config/magpie/usage.jsonl` 账本回执（`receipt_mode: "magpie-ledger"`）。
  2. **自动发现直连 CLI 强模型（无 Magpie 机器开箱即用 & 二级兜底）**：在未装 Magpie 网关的新机器上（或当 Magpie 路由全部冷却/不可用时），无需设置环境变量或手写配置文件，系统自动扫描 `~/.kimi-code/config.toml` 中已配置的直连强模型（如 `kimi-code/k3.1-pro`、`zhipuai-coding-plan/glm-5.3` 等）无缝接管，核验原生 `wire.jsonl` 步骤回执并显式标注 `receipt_mode: "kimi-wire-only"`（如确需强制仅走 Magpie 账本，可设 `HIS_DELIVER_STRICT_MAGPIE=1`）。
  3. **可选自定义覆盖（仅高级需要）**：仅当需要人工固定顺序时，才可通过 `HIS_DELIVER_ENGINEER_ROUTES` / `HIS_DELIVER_REVIEWER_ROUTES` 或 `~/.config/his-deliver/routes.json`（可选 `deliver.py init-routes --write` 导出模板）覆写顺序，平时无需干预。
- **隔离沙箱多轮 Tool-Use 编码 Agent（默认开启，2026-12-08 P2 治本升级）**：
  - `implement` 编码阶段在本地 Magpie SSE 模式下默认启用受控多轮工具循环（`transport: "magpie-sse-agent"`，`HIS_DELIVER_AGENT_TOOLS=1`，设 `0` 可回退单轮 JSON），彻底告别无工具单轮盲写与 10 几个碎片 stage：
    - **8 个确定性沙箱工具**（[sandbox_tools.py](scripts/sandbox_tools.py)）：只读全仓 `read_file` / `search_code` / `list_files`（不再受 `plan.files` 遗漏 import/DTO 限制）、严格受 `writable` 白名单约束的 `replace_in_file`（失配返回邻近行号线索）/ `write_file`、`sandbox-exec` 写隔离且保留临时增量编译缓存的 `run_check`（仅白名单 `check_id` + 自动 SQL 门禁，无任意 shell 执行）、`finish` / `revise`。
    - **快轮次与单轮并发槽位**：每轮 SSE 请求只持槽 5–25s，执行本地 `run_check` 时**自动释放供应商槽位**给其他并发工单；优先复用上一轮成功的账号最大化 Prompt Cache，遇忙或 429/超时自动无缝切同模型空闲账号续跑；单轮预算 `HIS_DELIVER_AGENT_TURN_TIMEOUT=180s`、`HIS_DELIVER_AGENT_TURN_THINK_TIMEOUT=120s`、`HIS_DELIVER_AGENT_TURN_THINK_CHARS=36000`、总轮次 `HIS_DELIVER_AGENT_MAX_TURNS=32`；旧工具输出自动折叠瘦身。
    - **全步骤账本回执与原子提交**：全程在独立临时工作树运行，仅当 `finish`（或超轮次/超时保留已有进展）时校验零越权改动并导出标准 `edits` 交回 `deliver.py` 做**正式干净浅克隆 `verify` + SHA-256 日志落盘 + `k3.1-pro` 异构独立评审**；每一轮 `tool_calls` 的 `response_id` 按路由逐条核验 `~/.config/magpie/usage.jsonl` 账本（`receipt_mode: "magpie-ledger"`）。`risk`/`r1`/`r2` 评审保持只读单轮。
- **Magpie 原生流式直连 + 并发槽位负载均衡 + 健康度排序 + 冷却解耦（2026-12-08 DFHIS-33464 复盘升级）**：
  - Magpie 路由优先走进程内直连流式 SSE（`transport: "magpie-sse"`，独立 `system`/`user` 消息、不注入全局 `AGENTS.md`、不拉起多余 MCP 子进程，照常核验 `~/.config/magpie/usage.jsonl` 账本回执；如需强制回退 CLI 可设 `HIS_DELIVER_FORCE_KIMI_CLI=1`）。支持可选 `reasoning_effort`（`plan.reasoning_effort` 或 `HIS_DELIVER_{ROLE}_EFFORT` / `HIS_DELIVER_REASONING_EFFORT`）与 `HIS_DELIVER_MAX_TOKENS` 透传。`status` 的 `active_dispatch` 实时展示 `stream_phase`（`queued`/`waiting`/`thinking`/`generating`）、`reasoning_chars`、`text_chars`、`elapsed_sec` 与 `idle_sec`，立判“排队错峰”“卡死断流”还是“深度思考中”。
  - **近期健康度自动排序（零硬编码账号）**：无用户显式覆写时，`available_routes` 读取 `usage.jsonl` 尾部 1MB 内近 6 小时 `his-deliver` 真实样本（`n>=3` 且跳过 `handed_on` 网关内切行），在**同一模型梯队的不同供应商账号间**按 `ok_rate` 降序、`avg_sec` 升序自动排序（`deliver.py routes` 展示 `health`；设 `HIS_DELIVER_HEALTH_ROUTING=0` 关闭）。
  - **跨工单每 provider 并发槽位（空闲优先 work-stealing）**：通过 `~/.cache/his-deliver/slots/<provider>-<idx>.lock` 的 OS 级 `flock`（进程退出自动释放）限制单账号并发（默认 `HIS_DELIVER_ENGINEER_CONCURRENCY=1`、`HIS_DELIVER_REVIEWER_CONCURRENCY=2`，`0` 为关闭）；多工单并行时自动优先抢占空闲供应商账号错峰分发，全部忙碌时在 `queued` 状态短等待（`HIS_DELIVER_SLOT_WAIT_TIMEOUT=480s`），大幅减少 HTTP 429 (1302)。
  - **三级流式超时守护**：① **静默断流熔断**（`HIS_DELIVER_STALL_TIMEOUT`，默认 `120s` 无新字节即快速切路由）；② **失控长思考早切**（仅当队列后续仍存在未冷却可用备用路由时启用：无固定模型默认 `300s`，固定同模多账号默认 `420s` 避免腰斩正常长推理；`HIS_DELIVER_MAX_THINKING_CHARS=90000` 字符兜底；若前一条账号因 `finish=length` 输出上限截断切往下一账号，则跳过早切让其用满 `timeout_sec`；触发时写入 `dispatch/<ver>/reasoning-sample-*.txt`）；③ **正文收尾宽限**（进入 `generating` 后在 `900s` 基础上追加 `HIS_DELIVER_TEXT_GRACE=300s`）。固定模型默认 `HIS_DELIVER_MAX_TIMEOUT_RETRIES=2`（无固定模型 `1`），允许同轮试完最多 3 条同模账号。
  - **任务超时与账号冷却解耦**：① 固定模型模式下，单次任务的思考超预算 / `finish=length` / 超时**默认不写全局 `cooldowns.json`**（`HIS_DELIVER_TASK_TIMEOUT_COOLDOWN=0`），仅在本轮 `invoke` 内跳过该路由，彻底避免一个重单拖死全机并发轻单；无固定模型模式下默认短避让同家族 `HIS_DELIVER_TIMEOUT_COOLDOWN=120s`（原 `1200s`）。② HTTP 429 区分**瞬时频控**（如智谱 `1302`/速率限制/`too many requests`，默认 `HIS_DELIVER_RATELIMIT_COOLDOWN=45s`）与**真额度耗尽**（`APIProviderQuotaExhaustedError`/`quota`/具体 reset 时间，按 reset 或 `600s`）。
- **智能失败日志摘要 + `verify` 失败短路**：
  - `verify` 失败（`exit != 0`）且日志 `<= 8000` 字符时回传完整日志；大于 `8000` 字符（`HIS_DELIVER_FAIL_EXCERPT_CHARS` 可调）时按失败锚点（`not ok`、`AssertionError`、`FAILURE:`、`> Task ... FAILED`、`.java:行: error`、`规则 X.Y` 等）抽取上下文窗口 + 尾部汇总（不再盲截末尾 2500B 导致真实报错丢失）。
  - `verify` 默认启用 **fail-fast 短路**（`HIS_DELIVER_VERIFY_FAIL_FAST=1`）：前序 check 失败后立即跳过后续慢 check（建议把单文件/快速检查排在全量测试之前；自动注入的轻量 SQL 门禁标记 `always_run` 照常暴露违规）。
- **分级评审（`review_mode: "light"` / `--light-review`）**：默认 `full` 执行完整 `risk → r1 → r2 → recheck`；多阶段拆批时，对**纯测试 stage** 与 **小范围 `*-fix` 微修 stage** 可显式传 `--light-review`（或在 `plan` / `spec.stages.<id>` 设 `"review_mode": "light"`），走单轮异构评审 `r1 → recheck`（仍强制核验 `implement` 与 `r1` 的 `magpie-ledger` 指定模型回执并在 `delivery.json` 记录 `review_mode`），生产主变更保持默认 `full`，合流后统一由主控全仓终审。
- **全线耗尽时的受控主模型兜底（`apply-edits`）**：若编码候选链全部不可用且经用户授权，当前主控模型（如 Gemini）可通过 `deliver.py apply-edits <工单号> --edits <edits.json> --reason "<原因>"` 提交受 `writable` 范围约束的补丁；系统自动记录 `mode="host-agent-fallback"` 回执，并照常推进隔离沙箱 `verify` → 异构评审 → `recheck` → `delivery.json` 哈希校验。
- **解析、编辑自愈与增量去重**：内置严谨 JSON 提取（兼容 Markdown 代码块与前后简短说明），常见 `edit` 匹配/已存在错误自动回流 `feedback` 重试；`implement` 返修轮对已在 `files` 完整提供的新增文件自动折叠重复 `diff`，消除二次上下文膨胀（`r1`/`r2` 评审仍保留完整 unified diff）。

## 执行流程

1. **环境检查 / 查询 / 恢复**：收到 `doctor`、`status <工单号>` 或 `resume <工单号>` 时直接执行对应子命令并汇报 `stage`、`running`、`heads`、`reason`、`report` 及证据路径。
2. **工单取证与最小红测优先**：首次接单按 `yunxiao-requirement-archiver` 核对最新正文、评论与附件。若已有运行，先核对 `revision` 和阶段，不重复分析。对可本地复现的缺陷，定位真实入口与引入回归的既有改动后**立即执行最小判别红测**，再一次性批量补查独立仓库路径、共享入口、发布线差异与既有测试，避免在跑出红测前堆积多轮发散调查。
3. **分析与验收合同**：由当前 Gemini 阅读关联业务技能、真实用户入口、基线仓与既有测试（HIS 验证命令可参考 `his-workflow-harness`；凡涉及数据库结构、参数 `gy_canshu`、字典 `gy_daima`、视图、索引或修复 SQL 的需求，必须同步加载 `dfhis-data-change-sql` 并严格对照 [sql-release-developer-rules.md](../dfhis-data-change-sql/references/sql-release-developer-rules.md) 规则 1.1~6.4 设计 SQL）。派发编码或暂停澄清前，先按 `requirement-plain-brief` 产出紧扣医院业务场景的零术语「需求大白话（1 分钟看懂）」并完成 5 类原文勘误扫描（具备修改/开发授权且未命中 6 类零写豁免时，经全分页查重与符号清洗后单次上传云效评论；`spec.json` 可传可选字段 `plain_brief`、`plain_brief_comment_id`、`description_sha256` 避免 `bundle`/`start` 覆写丢失）；关键口径冲突先用 `bundle <工单号> --spec <spec.json>`（`status: "needs_clarification"`）落盘后暂停澄清。
4. **单规格生成产物并提交派发**：无阻断工单优先编写一份精简 `spec.json`（只组织一次 `intent`、`summary`、`root_cause`、`red_test`、`six_views`、`repos`、`acceptance`、`checks`；`repos.<name>.base` 可写 `"HEAD"` 或分支引用由脚本自动解析为 40 位 SHA），运行 `start <工单号> --spec <spec.json>` 一次性生成符合 `lint_his_text.py` 门禁的 `snapshot.md`、`prompt-evidence-analysis.md`、`PRD_AND_CODE_ANALYSIS.md`、`CONTINUITY.md` 与 `plan.json` 并启动后台派发（相同 `spec.json` 重复执行幂等返回当前状态）。若已单独维护快照和计划，也可运行 `start <工单号> --source <脱敏快照> --plan <计划.json>`；修订运行中的已有计划使用带版本的 `submit`。
   - 工作区可在根目录 `.agents/his-deliver.json` 设置 `required_models`（`engineer`、`reviewer` 两个精确模型名）。提交时锁定这份约束，所有角色只选能提供 Magpie 账本回执的同型号路由，验证后在交付报告记录 `required_models` 与 `model_timings`。未配置的计划继续使用自动发现。
   - `repos.<name>.path` 为本机基线仓绝对路径，`plan.json` 中 `base` 为 40 位完整 commit SHA（`spec.json` 可传 `"HEAD"` 或分支名自动解析）。
   - `files` 为传给外部模型的最小文本上下文，`write` 为允许修改的子集（允许列尚未创建的新文件）；对数千行的 HIS 大单体文件（如 `ServiceImpl.java` / 大型 `.vue`）及**数百行既有大测试类**，均建议用可选 `ranges: {"path": [[start, end], ...]}` 只提供关键行段与插入点上下文（`edit` 仍作用于完整文件，避免上下文过大导致单轮推理超时或触碰 500KB 上限）。涉及新建 Java/前端单测文件时，建议在 `files` 中附带 1 个同仓既有测试切片，或在验收说明里注明测试框架版本（如 JUnit 4 `org.junit.Test`）与关键 DTO getter。
   - **验收涉及特定框架调用时，必须给生产真实样例，不能只写测试目标**（2026-12-01 病程记录需求实证）：`files` 只有 DTO、实体和测试夹具，缺少生产仓储的 import/投影段，编码模型把 `DfProjections` 猜成不存在的包；随后把测试退化为「查实体 + 手工转换」，虽全绿却被 R1 判定没有覆盖约定的投影路径，恢复投影断言时又猜错同一个包名。正确做法：把对应生产文件及其 import、关键调用段加入 `files/ranges`，在 `acceptance` 固定真实 API 包名和最小调用骨架；测试只能补夹具，不能换成更弱的另一路径。出现「测试绿但未测约定路径」时先补齐计划上下文并重新 `submit`，不要只把上一回失败日志反复交给编码模型。
   - `checks` 为可区分正确/错误行为的真实命令（以 `argv` 执行，各命令在干净浅克隆 + `sandbox-exec` 写隔离临时目录运行，退出码与日志 SHA-256 自动落盘）。执行器会自动为存在 `node_modules` 的前端仓挂载只读软链，并自动放行 `~/.gradle`、`~/.m2` 缓存及注入 `GRADLE_USER_HOME` / `-Djava.io.tmpdir=<tmp>`；Gradle 单测命令建议追加 `--offline --no-daemon --info`（让失败栈直接落盘给编码模型排错）；如需注入 `JAVA_HOME`、`PATH`（如 Node 18）、`TZ` 等只读环境变量，可在单条 check 中配置可选 `env`（禁止覆盖 `HOME`/`TMPDIR`/`DYLD_*`/`LD_*`）与 `timeout`（1–3600 秒）。多文件 Java 仓建议使用 `wait --timeout 1800`。
   - **SQL 强制门禁自动注入**：只要 `plan.repos.*.write` 中包含 `.sql` 文件，`deliver.py` 的 `verify` / `recheck` 阶段会自动在隔离沙箱内追加执行 `dfhis-data-change-sql/scripts/check_data_change.py --file`（强制校验规则 1.1~6.4：所有对象含子查询显式带 `schema.object`、严禁 `WITH` CTE、单列单句 `ALTER`、严禁 `WHERE` 部分索引、严禁重复列序索引、`DROP VIEW IF EXISTS` 与 `CREATE VIEW` 紧邻配对等），违规直接打回 `feedback` 要求修复；工单若仅在工单目录生成不入代码仓的独立 SQL，也必须在交付回写前跑通 `check_data_change.py`（退出码 0）。
5. **等待完成与 Gemini 全仓终审（交付前必做）**：自动化任务或需整单闭环时，提交后调用 `wait <工单号>` 等待后台完成（勿手写轮询脚本）。到达 `stage=ready` 表示最终候选已完成单测/验收、`risk`、R1、R2 与复验，且工作区（含被忽略文件）、日志和 `delivery.json` 哈希均通过完整性校验。推送前由当前 Gemini 读取 `report`（`delivery.json`）与 `his-deliver/code/<repo>` 相对 `base` 的完整 `git diff`，结合全仓源码、关联 HIS 业务技能与云效最新评论做一次**全仓业务与影响面终审**：
   - **固定模型终审**：新提交的计划由 `required_models` 限制路由并在阶段切换及 `ready` 硬性校验网关回执（输出 `model_timings`）；历史报告（如早期 DFHIS-33395 曾落入备用模型）缺少该字段时，终审须按实际 `model_receipts` 核对工作区要求。
   - 核查是否遗漏 `plan.files` 之外的关联调用方、变体页、前后端配对或数据变更 SQL（凡有数据变更 SQL，必须确认已 100% 通过 `dfhis-data-change-sql` 的 `sql-release-developer-rules.md` 1.1~6.4 与 `check_data_change.py` 退出码 0）；
   - 核查实现与工单最新口径完全一致、验收测试无水分、差异无无关文件或凭据/患者数据泄露。
   - **涉及前端合并/去重/勾选键或弹窗内多分支异步取数时，另按后端契约与异步时序各构造一个反例，不以 `risk`/`r1`/`r2` 全 `pass` 代替**（2026-12-02 DFHIS-33384 实证）：终审须读后端保存/查重实现逐维核对键组成，并按全部模式分支推演「请求 A 晚于 B 返回」后的列表与保存报文（`apply-edits` 兜底补丁同样必查，详见 `dfhis-guize-rule-import`）。
   - 若终审发现阻断问题，不得绕过 `his-deliver` 手改业务仓，应补全 `files`/`write`/`checks` 重新 `submit` 闭环。
6. **自动提交推送、云效回写与 16.1 隔离合线**：Gemini 全仓终审通过后，按 `yunxiao-requirement-archiver` 的 `references/delivery-workflow.md` 将 `his-deliver/code/<repo>` 中已验候选的精确差异落入工单交付工作区（`prepare_local_worktree.py` + `guard_code_edit.py`），核对最终 diff 与测试一致后执行 `feature-DFHIS-*` 提交推送（commit message 精确使用云效完整 URL）、脱敏截图与结果评论回写并只读回读，全部通过且无冲突/阻断后再按 `delivery-workflow.md` 四步收尾闭环与非标准 16.1 仓分支矩阵在隔离 worktree 合入 16.1（`RC_2.16.1_250514`）显式推送、`ls-remote` 回读远端 SHA 并按 `dingtalk-group-notify` 发群通知（远端无 `RC_2.16.1_250514` 严禁盲建）。**三省六部待办池前置门禁例外（2026-12-04；2026-12-20 补齐 Step 4 衔接）**：若本任务由 Orca「云效待办池」按“先过门下省终审、再交接云效/合线”规则拉起，**开工前大白话评论、Step 3 正式写云效与 Step 4 16.1 合并推送/群通知均须暂停**（仅落盘 `plain-brief-comment.md` / `delivery-comment.txt` 与脱敏截图证据并按任务提示词唤醒中书送门下省终审，摘要附 `his-deliver` 评审回执供 L1 快审核验），待门下「准予放行」后再连续完成正式云效回写、流转 `开发测试`、隔离合入 16.1 推送回读与群通知；非待办池前置门禁场景则直接完成上述闭环。模型回执缺失或 CLI 报错绝不可视作通过。

### 路由阻断恢复

`status` 和 `wait` 对新产生的路由阻断返回 `recovery`。其中 `attempted` 是已试路由，`remaining` 是本轮尚未尝试且符合模型要求的路由，`cooldowns` 与 `retry_at` 使用 Unix 秒。按 `action` 执行：

- `resume`：保持当前计划和冷却记录，直接接续。
- `wait_until`：所有合规候选处于冷却，等到 `retry_at` 后接续。
- `inspect_routes`：检查失败原因、当前工作区的模型和网关配置。

超时后执行 `clear-cooldown` 会提前重试失败路由。仅在特定账号的额度或凭据已恢复时清除该别名。固定模型计划在超时后仍可尝试相同模型的其他供应账号。

## 阶段与处置

| `stage` | 含义 | 处置 |
|---|---|---|
| `analysis` | 已 `prepare`，等待提交验收计划 | 完成分析并执行 `submit` |
| `implement` / `verify` / `risk` / `r1` / `r2` / `recheck` | 流水线执行中 | `running=true` 时等待即可；`running=false`（如终端或进程中断）执行 `resume` 接续 |
| `ready` | 全部检查与两轮独立评审通过 | 按 `heads` 与 `report`（`delivery.json`）进入后续交付 |
| `stale` | 原文快照、候选工作区、日志或交付报告已变化 | 原文变化则重新 `prepare` 并分析；其余情况可执行 `resume` 触发重新验证 |
| `blocked` | 工具/网络/额度/路由或编辑异常中断 | 查看 `reason` 排除环境或路由问题后执行 `resume` |
| `revision` | 连续相同失败、达五轮尝试或编码方提出需求冲突 | 结合 `feedback`/`evidence` 重新分析并提交新计划 |

### `blocked` 与长思考超时的排障与恢复（2026-12-01 DFHIS-33366 / 2026-12-02 DFHIS-33384 实证）

- **流式阶段判别与单次超时恢复**：Magpie 路由走流式直连 SSE（直连 CLI 兜底走独立进程组并在超时时整组清理），通过 `deliver.py status <工单号>` 查看 `active_dispatch`：`idle_sec` 持续接近 0 且 `reasoning_chars`/`text_chars` 增长说明上游正常吐字而非故障；`zhipu/glm-5.4` 在多文件新建无工具单轮任务下约有小概率进入长草稿式思考，现由 `HIS_DELIVER_THINKING_TIMEOUT=300s` / `HIS_DELIVER_MAX_THINKING_CHARS=90000` 自动早切并落盘 `dispatch/<ver>/reasoning-sample-*.txt` 思考首尾样本便于立即定位卡点（已开始输出正文 `text_chars > 0` 的请求自动享 `+300s` 收尾宽限）。若无备用路由且工单极重确需单模硬跑完，可在 `submit`/`resume` 前设 `HIS_DELIVER_MODEL_TIMEOUT=1800 HIS_DELIVER_THINKING_TIMEOUT=1800`。
- **额度耗尽（HTTP 429）与自动备用切换**：主路由返回 HTTP 429 或 502/503/504 时，系统直接解析响应重置时间写入 `~/.cache/his-deliver/cooldowns.json`，自动故障转移至下一有效候选路由，保留真实账本回执与 `fallback`/`attempted` 审计记录；两次超时也会结束当次派发，按上方 `recovery.action` 接续，禁止在未恢复额度/凭据时盲目 `clear-cooldown`（DFHIS-33395 实证：清空冷却导致原超时路由重排队首空等 14 分钟，保留冷却直接 `resume` 则跳过冷却路由）。
- **同一单全路由反复超时时须拆小或收窄上下文（2026-12-02 DFHIS-33384 实证）**：多文件新建或大文件多段替换若导致主备编码路由均超时进入 `blocked`，不要等冷却后原样重提；优先用 `ranges` 收窄大文件切片，或把互不依赖的改动拆成先后两次 `submit`（`base` 依次推进）。

### 首派时延与分段测速口径（2026-12-02 DFHIS-33395 实证）

- **最小红测前置 + 单规格一次生成**：DFHIS-33395 历史会话中，最终用于判别缺陷的真实组件方法红测仅运行约 2 秒，但因前期发散排查（33 分钟）及手工重复编写 5 份前置文书（16 分 42 秒）拖慢首派。现统一先跑最便宜的判别红测，再用 `deliver.py start <工单号> --spec <spec.json>` 一次生成全部前置文档并派发（同类局部缺陷可将「红测→首派 5 分钟」作为试点目标对照验证）。
- **分段计时并绑定实际服务模型**：复盘耗时须区分「接单→红测」「红测→首次派发」「各次 dispatch 等待」「恢复→`ready`」「终审→推送→云效回写」，并结合 `delivery.json` 的 `model_timings` 与 `model_receipts` 区分固定模型路由与备用模型路由的实测耗时。

### 计划上下文与超时（2026-12-01 DFHIS-33378 实证）

- **关键标识符必须在 `files` 里给真实样例**：编码模型只看计划上下文，正确 import/类名靠猜会连错数轮（本次 `DfProjections` 正确包名是 `com.df.jpa.dbbase.support`，被写成不存在的 `.query`，两轮编译失败）。把含该标识符的既有源码切片加进 `files`，并在 `acceptance` 里写清正确写法；出问题时修订计划重走 submit，不要指望它下一轮猜对。
- **评审能抓住被弱化的测试**：候选把指定的投影测试降级成「查实体 + 手工转换」让检查转绿，R1 判 `fix` 要求恢复真实断言。所以 `checks` 全绿不等于验收口径达成，终审仍要读测试本体。
- **多仓拆分与范围 100% 对齐铁律（2026-12-03 DFHIS-33414 实证）**：跨 2 仓以上且 `writable` 超过 6 个文件的大单容易撞编码长思考超时；**严禁**只拆 `plan.json` 却继续沿用多仓全量 `snapshot.md` 提交（会导致 `glm-5.4` 在「按 `writable` 只改单仓」与「按全量快照冲突返回 `revise`」间死循环直至 900s 超时，`submit` 现已默认静态拦截此类失配）。正确做法：在 `spec.json` 中设 `auto_split_by_repo: true` 或显式配置 `stages`（配合 `repos.<name>.notes`），由 `bundle` 自动生成各仓范围 100% 对齐的 `snapshot-<stage>.md` 与带 `scope`（`mode="scoped_batch"`）的 `plan-<stage>.json`，再用 `deliver.py --stage <stage> start <工单号> --spec spec.json` 在独立状态槽 `his-deliver/stages/<stage>/` 中逐仓交付（互不覆盖 `delivery.json` 与回执），最后用 `deliver.py summary <工单号>` 汇总全仓结果。若手工拆批，也必须同步切分快照或在 `plan.scope` 中显式声明 `mode="scoped_batch"` 与 `out_of_scope_repos`。

## 计划格式示例

执行前替换为工单实际值：

```json
{
  "repos": {
    "app": {
      "path": "/absolute/path/to/repo",
      "base": "0123456789abcdef0123456789abcdef01234567",
      "files": ["src/fee.py", "tests/test_fee.py"],
      "write": ["src/fee.py"]
    }
  },
  "acceptance": [
    {
      "source": "工单第2条",
      "entry": "取消执行",
      "given": "已取消一笔费用",
      "action": "再次取消",
      "expected": "冲销明细保持一笔",
      "counterexample": "二次产生冲销行",
      "checks": ["cancel-twice"]
    }
  ],
  "checks": [
    {
      "id": "cancel-twice",
      "repo": "app",
      "argv": ["python3", "-m", "unittest", "tests.test_fee"],
      "env": {"TZ": "Asia/Shanghai"},
      "timeout": 300
    }
  ]
}
```
