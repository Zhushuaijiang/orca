---
name: his-deliver
description: 在 Antigravity CLI（agy）中按多模型流水线交付云效需求（/his-deliver、his-deliver）：当前 Gemini 负责分析与验收合同，后台固定由 GLM-5.4 编码、Kimi 3.1 Pro 独立两轮评审，并校验真实网关回执与隔离沙箱测试证据。支持 doctor 环境自检、status 查询与 resume 断点接续。
---

# his-deliver — 多模型隔离交付流水线

入口脚本为本技能目录下的 `scripts/deliver.py`（Python 3.11+）。全局选项 `--root <云效目录>` 必须放在子命令之前，默认读取 `HIS_DELIVER_ROOT` 或 `~/workspace/yunxiao`。已有原生领取时沿用原工单目录与归档；业务候选仅落在工单隔离目录，不直接覆盖主代码仓，也不越权执行外部交接。

## 命令速查

```bash
SCRIPT="<skill_dir>/scripts/deliver.py"
python3 "$SCRIPT" doctor                                              # 首次使用或排障前检查本机依赖、路由与冷却状态
python3 "$SCRIPT" routes                                              # 查看本机自动发现与自定义合并后的编码/评审候选链
python3 "$SCRIPT" init-routes [--write] [--force]                     # 按本机配置生成可移植 routes.json 模板（--write 落盘）
python3 "$SCRIPT" clear-cooldown [alias]                              # 更换新 Key/恢复额度后立即清除指定或全部路由冷却
python3 "$SCRIPT" prepare <工单号> --source <脱敏快照文件>             # 锁定工单原文修订并初始化状态
python3 "$SCRIPT" submit <工单号> --plan <计划.json> --revision <rev> --expected-version <ver>
python3 "$SCRIPT" wait <工单号> --timeout 1800                        # 等待后台 worker 结束并返回最终状态 JSON
python3 "$SCRIPT" status <工单号>                                     # 只读查询阶段、running、active_dispatch、候选与证据
python3 "$SCRIPT" resume <工单号>                                     # 恢复 blocked/stale 或接续中断的后台 worker
python3 "$SCRIPT" apply-edits <工单号> --edits <edits.json> --reason "<原因>" # 全线编码路由耗尽且用户授权时，当前主模型兜底提交补丁并继续走沙箱 verify+评审
```

## 前置依赖与跨机器路由体系

- 本机需具备 Python 3.11+、`git`、`kimi` CLI（推荐配本机 Magpie 网关以启用账本级回执核验）；macOS 默认通过 `sandbox-exec` 执行写隔离验证，非 macOS 机器若需在临时目录运行验证须显式设置 `HIS_DELIVER_UNSANDBOXED_VERIFY=1`（证据自动标注 `sandbox: "disabled-by-env"`，默认绝不静默跳过隔离）。
- **零配置全自动智能匹配（默认无需任何手工配置或点击向导）**：
  1. **自动发现本机 Magpie 全部强模型（优先）**：直接扫描 `~/.kimi-code/config.toml` 与 `~/.config/magpie/providers.json`，优先标准首选（编码 `zhipu/glm-5.4`，评审 `kimi-code-cn/k3.1-pro`），并按能力梯队自动纳入本机任意 provider 命名下的强模型（GLM/Kimi/Gemini/Claude/Qwen/GPT/DeepSeek/未来新强模型及内置插件 provider），自动过滤 `group/*`、`auto/*` 与 `*-free`/`*-flash`/`*-air` 弱模型。每条 Magpie 路由强制核验 `~/.config/magpie/usage.jsonl` 账本回执（`receipt_mode: "magpie-ledger"`）。
  2. **自动发现直连 CLI 强模型（无 Magpie 机器开箱即用 & 二级兜底）**：在未装 Magpie 网关的新机器上（或当 Magpie 路由全部冷却/不可用时），无需设置环境变量或手写配置文件，系统自动扫描 `~/.kimi-code/config.toml` 中已配置的直连强模型（如 `kimi-code/k3.1-pro`、`zhipuai-coding-plan/glm-5.3` 等）无缝接管，核验原生 `wire.jsonl` 步骤回执并显式标注 `receipt_mode: "kimi-wire-only"`（如确需强制仅走 Magpie 账本，可设 `HIS_DELIVER_STRICT_MAGPIE=1`）。
  3. **可选自定义覆盖（仅高级需要）**：仅当需要人工固定顺序时，才可通过 `HIS_DELIVER_ENGINEER_ROUTES` / `HIS_DELIVER_REVIEWER_ROUTES` 或 `~/.config/his-deliver/routes.json`（可选 `deliver.py init-routes --write` 导出模板）覆写顺序，平时无需干预。
- **动态异构避让 + 冷却记忆 + 超时/截断切异构**：
  - 评审阶段自动读取最近一次 `implement` 的模型家族并将其降到候选末尾，防止同模自审（仅当所有异构家族均不可用时回落，并在回执标注 `same_family_review: true`）。
  - 遇 **HTTP 429 额度耗尽（`APIProviderQuotaExhaustedError`）或 502/503/504** 时，按当前 worker 精确 `cwd` 定位 `wire.jsonl` 解析重置时刻并写入 `~/.cache/his-deliver/cooldowns.json` 冷却，后续阶段/工单自动跳过冷却账号并顺次切换下一候选路由，在 `receipt` 记录 `fallback: true` 与 `attempted` 明细。
  - 遇 **单次超时或输出被 `max_tokens` 截断导致 JSON 不完整** 时，自动跳过同家族模型直接切换异构强模型（且单轮最多重试 1 次超时类故障，避免串行久等）。
- **全线耗尽时的受控主模型兜底（`apply-edits`）**：若编码候选链全部不可用且经用户授权，当前主控模型（如 Gemini）可通过 `deliver.py apply-edits <工单号> --edits <edits.json> --reason "<原因>"` 提交受 `writable` 范围约束的补丁；系统自动记录 `mode="host-agent-fallback"` 回执，并照常推进隔离沙箱 `verify` → 异构评审 → `recheck` → `delivery.json` 哈希校验。
- **解析与编辑自愈**：内置严谨 JSON 提取（兼容 Markdown 代码块与前后简短说明），常见 `edit` 匹配/已存在错误自动回流 `feedback` 重试；`status` 在运行中通过 `active_dispatch` 实时展示当前路由、已耗时与已切换记录。

## 执行流程

1. **环境检查 / 查询 / 恢复**：收到 `doctor`、`status <工单号>` 或 `resume <工单号>` 时直接执行对应子命令并汇报 `stage`、`running`、`heads`、`reason`、`report` 及证据路径。
2. **工单取证与快照**：首次接单按 `yunxiao-requirement-archiver` 核对最新正文、评论与附件，整理仅含本单必要信息的**脱敏需求快照**（去掉患者隐私与凭据）写入工单目录，运行 `prepare`。若已有运行，先核对 `revision` 和阶段，不重复分析。
3. **分析与验收合同**：由当前 Gemini 阅读关联业务技能、真实用户入口、基线仓与既有测试（HIS 验证命令可参考 `his-workflow-harness`；凡涉及数据库结构、参数 `gy_canshu`、字典 `gy_daima`、视图、索引或修复 SQL 的需求，必须同步加载 `dfhis-data-change-sql` 并严格对照 [sql-release-developer-rules.md](../dfhis-data-change-sql/references/sql-release-developer-rules.md) 规则 1.1~6.4 设计 SQL）。区分明确要求与待澄清冲突；关键口径冲突先暂停澄清。
4. **提交结构化计划**：将计划写入工单目录后调用 `submit`，提交后立即回读 `status` 确认进入后台执行。
   - `repos.<name>.path` 为本机基线仓绝对路径，`base` 为 40 位完整 commit SHA。
   - `files` 为传给外部模型的最小文本上下文，`write` 为允许修改的子集（允许列尚未创建的新文件）；对数千行的 HIS 大单体文件（如 `ServiceImpl.java` / 大型 `.vue`）及**数百行既有大测试类**，均建议用可选 `ranges: {"path": [[start, end], ...]}` 只提供关键行段与插入点上下文（`edit` 仍作用于完整文件，避免上下文过大导致单轮推理超时或触碰 500KB 上限）。涉及新建 Java/前端单测文件时，建议在 `files` 中附带 1 个同仓既有测试切片，或在验收说明里注明测试框架版本（如 JUnit 4 `org.junit.Test`）与关键 DTO getter。
   - **验收涉及特定框架调用时，必须给生产真实样例，不能只写测试目标**（2026-12-01 病程记录需求实证）：`files` 只有 DTO、实体和测试夹具，缺少生产仓储的 import/投影段，编码模型把 `DfProjections` 猜成不存在的包；随后把测试退化为「查实体 + 手工转换」，虽全绿却被 R1 判定没有覆盖约定的投影路径，恢复投影断言时又猜错同一个包名。正确做法：把对应生产文件及其 import、关键调用段加入 `files/ranges`，在 `acceptance` 固定真实 API 包名和最小调用骨架；测试只能补夹具，不能换成更弱的另一路径。出现「测试绿但未测约定路径」时先补齐计划上下文并重新 `submit`，不要只把上一回失败日志反复交给编码模型。
   - `checks` 为可区分正确/错误行为的真实命令（以 `argv` 执行，各命令在干净浅克隆 + `sandbox-exec` 写隔离临时目录运行，退出码与日志 SHA-256 自动落盘）。执行器会自动为存在 `node_modules` 的前端仓挂载只读软链，并自动放行 `~/.gradle`、`~/.m2` 缓存及注入 `GRADLE_USER_HOME` / `-Djava.io.tmpdir=<tmp>`；Gradle 单测命令建议追加 `--offline --no-daemon --info`（让失败栈直接落盘给编码模型排错）；如需注入 `JAVA_HOME`、`PATH`（如 Node 18）、`TZ` 等只读环境变量，可在单条 check 中配置可选 `env`（禁止覆盖 `HOME`/`TMPDIR`/`DYLD_*`/`LD_*`）与 `timeout`（1–3600 秒）。多文件 Java 仓建议使用 `wait --timeout 1800`。
   - **SQL 强制门禁自动注入**：只要 `plan.repos.*.write` 中包含 `.sql` 文件，`deliver.py` 的 `verify` / `recheck` 阶段会自动在隔离沙箱内追加执行 `dfhis-data-change-sql/scripts/check_data_change.py --file`（强制校验规则 1.1~6.4：所有对象含子查询显式带 `schema.object`、严禁 `WITH` CTE、单列单句 `ALTER`、严禁 `WHERE` 部分索引、严禁重复列序索引、`DROP VIEW IF EXISTS` 与 `CREATE VIEW` 紧邻配对等），违规直接打回 `feedback` 要求修复；工单若仅在工单目录生成不入代码仓的独立 SQL，也必须在交付回写前跑通 `check_data_change.py`（退出码 0）。
5. **等待完成与 Gemini 全仓终审（交付前必做）**：自动化任务或需整单闭环时，提交后调用 `wait <工单号>` 等待后台完成（勿手写轮询脚本）。到达 `stage=ready` 表示最终候选已完成单测/验收、`risk`、R1、R2 与复验，且工作区（含被忽略文件）、日志和 `delivery.json` 哈希均通过完整性校验。推送前由当前 Gemini 读取 `report`（`delivery.json`）与 `his-deliver/code/<repo>` 相对 `base` 的完整 `git diff`，结合全仓源码、关联 HIS 业务技能与云效最新评论做一次**全仓业务与影响面终审**：
   - 核查是否遗漏 `plan.files` 之外的关联调用方、变体页、前后端配对或数据变更 SQL（凡有数据变更 SQL，必须确认已 100% 通过 `dfhis-data-change-sql` 的 `sql-release-developer-rules.md` 1.1~6.4 与 `check_data_change.py` 退出码 0）；
   - 核查实现与工单最新口径完全一致、验收测试无水分、差异无无关文件或凭据/患者数据泄露。
   - 若终审发现阻断问题，不得绕过 `his-deliver` 手改业务仓，应补全 `files`/`write`/`checks` 重新 `submit` 闭环。
6. **自动提交推送与云效回写**：Gemini 全仓终审通过后，按 `yunxiao-requirement-archiver` 的 `references/delivery-workflow.md` 将 `his-deliver/code/<repo>` 中已验候选的精确差异落入工单交付工作区（`prepare_local_worktree.py` + `guard_code_edit.py`），核对最终 diff 与测试一致后执行提交、推送远端、上传附件/SQL、发表云效评论、回写结构化字段、流转 `开发测试` 并回读确认。模型回执缺失或 CLI 报错绝不可视作通过。

## 阶段与处置

| `stage` | 含义 | 处置 |
|---|---|---|
| `analysis` | 已 `prepare`，等待提交验收计划 | 完成分析并执行 `submit` |
| `implement` / `verify` / `risk` / `r1` / `r2` / `recheck` | 流水线执行中 | `running=true` 时等待即可；`running=false`（如终端或进程中断）执行 `resume` 接续 |
| `ready` | 全部检查与两轮独立评审通过 | 按 `heads` 与 `report`（`delivery.json`）进入后续交付 |
| `stale` | 原文快照、候选工作区、日志或交付报告已变化 | 原文变化则重新 `prepare` 并分析；其余情况可执行 `resume` 触发重新验证 |
| `blocked` | 工具/网络/额度/路由或编辑异常中断 | 查看 `reason` 排除环境或路由问题后执行 `resume` |
| `revision` | 连续相同失败、达五轮尝试或编码方提出需求冲突 | 结合 `feedback`/`evidence` 重新分析并提交新计划 |

### `blocked` 的两类常见原因与恢复（2026-12-01 DFHIS-33366 实证）

- **单次模型调用超时**：每个角色（编码/评审）各起一次 `kimi` CLI 子进程，超时由环境变量 `HIS_DELIVER_MODEL_TIMEOUT` 控制（默认 900 秒，夹在 60–1800，见 `scripts/models.py:243-269`），与 `wait --timeout`（等后台 worker 的总时长）是两回事。`reason` 形如 `<角色> CLI 调用超时（900s）` 时，先按报错建议用 `ranges` 缩小大文件/大测试上下文；工单本身单轮就重时，在 `resume` 前设 `HIS_DELIVER_MODEL_TIMEOUT=1800`（上限）再 `wait --timeout 1800`。该单限额恢复后的下一次 dispatch 卡满 900 秒被判 `blocked`，调到 1800 后通过（`reason` 原文转录自任务记录，未回读）。
- **额度耗尽（HTTP 429）与自动备用切换（2026-12-01 DFHIS-33364 优化）**：主路由返回 `APIProviderQuotaExhaustedError`（HTTP 429）时，`scripts/models.py` 按当前 worker 精确 `cwd` 定位 `wire.jsonl` 解析重置时间、写入本地冷却表，并顺次自动故障转移到本机自动发现或 `routes.json` 配置的下一条有效候选路由（遇超时或 JSON 输出截断时自动跳过同家族切异构模型），保留真实回执与 `fallback`/`attempted` 审计记录，无需卡死等待 5 小时重置；仅当整条候选链全部耗尽时才进入 `blocked` 并列出各路由原因，届时可补充额度、等最早重置后 `resume`，或经用户明确指令通过 `deliver.py apply-edits` 由当前主模型在沙箱验收下兜底。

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
