---
name: requirement-quality-audit
description: >-
  云效客户需求（ORIGIN-*）质量自动审核（v2 — PG持久化 + HIS Agent AI分析）。
  用于批量拉取 HIS客户需求反馈 空间下近 7 天创建且未关闭的客户诉求，
  按 7 个维度（需求描述/目标/截图/科室/材料/系统/可开发性）自动评分（满分100，达标线60），
  对分数 >= 60 的需求调 HIS MCP（192.168.1.10:9020）的 dfhis_agent_chat 工具，
  由东昉HIS Agent 做业务分析（涉及模块/业务风险/补充建议），
  结果持久化到 PostgreSQL（通过 SSH 到 192.168.1.10），
  基于 PG audit_notifications 表去重后发不达标整改评论、邮件通知及达标需求 AI 分析评论，
  生成按人归类的汇总报告。支持手动触发和定时任务自动执行。
---

# 客户需求质量自动审核

## 与单需求交付的边界

本技能用于明确请求的客户诉求批量质量审核，不是普通 DFHIS 需求完成前的必经门禁。`--dry-run` 仍会持久化数据库，并非只读预览。调用前确认任务范围包含相应持久化/通知行为；普通交付采用云效归档技能的契约与验证证据检查。Laya 分类不能代替七维质量审核或授权通知。

## 用途

当需要以下操作时使用此技能：

1. **批量审核**：拉取云效 HIS客户需求反馈 空间下近 7 天创建且未关闭的 ORIGIN-* 客户诉求，自动评分
2. **AI业务分析**：对分数 >= 60 的需求调 HIS MCP `dfhis_agent_chat` 工具（东昉HIS Agent）分析涉及模块、业务风险、补充建议；已有 PG 分析时复用
3. **PG持久化**：审核结果、AI分析、通知记录持久化到 PostgreSQL
4. **自动通知**：基于 PG 去重，对不达标需求发整改评论并按邮件配置通知；对达标且有分析结果的需求另发 AI 分析评论
5. **汇总报告**：从 PG 查询数据，按提单人归类统计不合格率、平均分，输出 Markdown 报告
6. **定时执行**：通过 CronCreate 设置定时任务，定期自动审核新提交的诉求

## 评分标准（满分 100，达标线 60）

| 维度 | 满分 | 评分规则 |
|------|------|---------|
| 需求描述 | 30 | 空=0；<15字=10；<50字=20；>=50字=30 |
| 目标/预期结果 | 20 | 空=0；<10字=8；>=10字=20 |
| 相关截图 | 15 | 有附件=15；无=0 |
| 提出科室/角色 | 10 | 有内容=10；空=0 |
| 相关材料 | 10 | 有内容或有附件=10；空=0 |
| 系统归属 | 10 | 云效「系统」字段已选=10；未选=0 |
| 可开发性 | 5 | 描述含页面/按钮/接口等关键词且>100字=5；>50字=3；否则=0 |

## 执行方式

### 手动执行

```bash
# 试运行（评分+AI分析+PG持久化，不发评论/邮件）
python3 scripts/requirement_quality_audit.py --dry-run

# 完整执行（评分+AI分析+评论+邮件+PG持久化）
python3 scripts/requirement_quality_audit.py --comment

# 从 PG 生成报告
python3 scripts/requirement_quality_audit.py --report-only

# 忽略去重，强制重发所有不达标需求
python3 scripts/requirement_quality_audit.py --comment --force

# 跳过AI分析（加速模式）
python3 scripts/requirement_quality_audit.py --comment --no-analysis
```

### 长时运行：后台执行 + 落日志（2026-10-22 实际发生）

场景：`--comment` 含 AI 分析时整批常超过 10 分钟（Agent 单条 1-5 分钟）。2026-10-22 一次执行跑到 600 秒前台上限仍未结束，会话结束时用户没拿到汇总结果。

- **错误做法**：前台执行并把 `timeout` 设成上限 600000；命令末尾接 `| tail -120`——管道要等进程退出才吐数据，后台输出文件在运行期间始终为空，无法判断进度。
- **正确做法**：一开始就用后台模式，stdout/stderr 重定向到独立日志，并加 `-u` 关闭 Python 缓冲：
  `python3 -u scripts/requirement_quality_audit.py --comment > ~/Desktop/requirement_audit_cache/audit_run_$(date +%Y%m%d_%H%M).log 2>&1`
  不要接 `tail`。需要反馈进度时，用 Read 查看本次日志中的 `[COMMENT OK]`、`[AI COMMENT OK]` 和邮件成功记录。
- **必须加 `-u`（2026-11-16 09:03 实测）**：脚本里没有 `flush=True`，stdout 重定向到文件时是块缓冲；单批总输出通常只有 5–7KB（小于 8KB 缓冲块），不加 `-u` 日志在整个运行期间一直是 0B，只有进程退出才一次性落盘——此时「读日志尾部判断进度」完全失效。看到 0B 不代表卡死，不要据此重跑（重跑可能新增通知），等后台完成通知再读。
- **完成判据（2026-11-20 复核）**。单次 `--comment` 在后台运行时，错误做法是用「已启动」收尾，或要求重定向的日志必须以 `[exited with code 0]` 结尾。保留后台任务 ID 和本次日志路径。用进度消息报告启动，然后按下一条的方式等完成通知并确认退出状态。收到通知后读取本次日志核对 PG 批次、报告及实际通知结果，按「范围与通知结果核对」汇报。日志缺少退出码标记时查执行器状态，继续跟踪同一任务。
- **等完成通知＝结束当前回合，不要在回合内"保活"（2026-12-03 复核）**。启动后台任务后只输出一句进度说明（任务 ID＋日志路径），**不再调用任何工具，直接结束当前回合**；任务退出时 harness 会把 `<task-notification>` 作为新一轮输入重新唤起会话，届时再读日志、核对并汇报。这不属于「已启动收尾」——收尾指不再等通知、不核对日志就当作最终汇报。已验证：12-01 会话 `6f8deda5-5b66-42a0-8480-5d2136262fb3` 第 101 行启动、第 110 行回合结束、第 115–116 行完成通知入队并出队为新一轮；11-20 会话 `f36304aa-2aab-4c6c-8175-11f7720b9fe1` 第 72–76 行相同。
  - **错误做法**：为了"不收尾"留在回合内反复调用 `true`、`ps`、重复 Read 日志，或再起一个等待用的后台 `until` 任务 / Monitor。12-02（会话 `bc4c7ffd-b057-4c0d-ac1d-251c017db8aa`）、12-03（会话 `edc78c20-9ce7-4801-88ff-698a4fbc8aa2`）连续两天如此：12-03 启动后约 2 分钟内 13 次这类调用，不产生任何进展，每次请求都带完整上下文，还多出两个主任务结束后要 TaskStop 清理的等待任务。
  - 确需留在回合内等结果时（如用户在线要求当场等），只保留**一个**阻塞等待——前台 `until grep -q '完成！详细报告见' <日志>; do <进程存活检查，退出即 exit 1>; sleep 2; done`，`timeout` 设 600000（12-03 实测该循环未被拦截）；超时只续等同一任务，不重跑。
- **证据**。会话 `f36304aa-2aab-4c6c-8175-11f7720b9fe1` 第 56、59、69、73 行记录了启动和等待阶段。脚本 `main()` 最后打印报告路径。`audit_run_20261119_0903.log` 完成时以该行收尾，`audit_run_20261118_0903.log` 另有退出码标记。
- **后台任务被停止（2026-11-25 实测）**。完成通知可能是 `<status>killed</status>`（Background command … was stopped）而不是完成：当日后台任务启动 3 分 47 秒后被停止，日志停在评分阶段 `[3/19]`（run_id=85），会话没有续跑——当天 0 条评论、0 汇报，日志里没有任何报错。中断原因未查明。
  - **错误做法**：把停在中途的日志当成"还在跑"或"下次会自己补上"；下一次运行只看本次日志，不提上一批次未完成。
  - **正确做法**：通知状态不是 completed 时先读日志确认停在哪一步，按「本次运行被中断」如实汇报——停在评分阶段＝尚未发任何通知；停在评论阶段＝按已有的 `[COMMENT OK]` 行报已发编号，其余未发。不自行重跑（「只跑一次」优先）；但注意在脚本分页参数 `pageSize`→`perPage` 修复前，下次定时任务仅拉取空间最新 20 条，被新需求挤出首页的漏审项不会被自动覆盖，汇报时须注明该风险（是否补处理由用户决定）。每次运行开头顺带看上一条 `audit_run_*.log` 是否以「完成！详细报告见」收尾，不是就在汇报里注明上一批次未完成。
  - 2026-11-26 run_id=86 正常完成（11 条整改评论、9 条 AI 分析评论，邮件仍因 `smtpUser` 为空跳过）。
  - 另一种中断形态是脚本自身抛异常：通知为 `<status>failed</status>`（退出码 1）且日志带 `Traceback`，处理见「排障：脚本 Traceback 退出」。
  - 同步状态（2026-12-07 复核）：`~/.claude/skills` 已为指向 `../.agents/skills` 的符号链接，与唯一正本自动对齐（不再存在历史副本漂移）；`~/.codex/skills`、`~/.config/agents/skills` 等可写副本以正本同步为准。

### 命令行参数

| 参数 | 说明 |
|------|------|
| `--dry-run` | 仅评分+分析+PG持久化，不发评论/邮件 |
| `--comment` | 评分+分析+评论+邮件+PG持久化 |
| `--report-only` | 从 PG 数据库生成报告 |
| `--force` | 忽略去重，强制重发 |
| `--no-analysis` | 跳过 HIS Agent AI 分析（加速模式） |

### 定时任务

通过 CronCreate 设置，建议每天上午执行一次：

```
# 每天早上 8:57 自动审核（错峰避免整点）
cron: "57 8 * * *"
```

定时任务的 prompt 应为：

```
自动执行客户需求质量审核：运行 requirement-quality-audit 技能的 --comment 模式，
审核近 7 天创建且未关闭的 ORIGIN-* 客户诉求，对不达标需求发整改评论和邮件通知，对达标需求做AI分析并按去重结果发分析评论，持久化到PG，生成汇总报告。
```

## 凭据与安全配置（强制 fail-closed）

本技能脚本**严禁硬编码任何明文密码、Token 或授权码**，所有凭据仅在运行时按以下优先级读取：

1. **进程环境变量**（最高优先级）；
2. **可选 `0600` 凭据文件**：通过 `REQ_AUDIT_ENV_FILE` 指定路径（POSIX 下脚本自动校验权限位 `mode & 0o077 == 0`，权限过宽如 `0644` 或文件不存在直接拒绝退出）；
3. **本地 DFHIS Setup 配置**（仅 `YUNXIAO_ACCESS_TOKEN` 与可选 `SMTP` 字段回退读取 `dfhis-environment.json`）。

| 环境变量 | 必需范围 | 说明 |
|----------|----------|------|
| `REQ_AUDIT_PG_PASS` | 全部模式（含 `--report-only`） | PostgreSQL `dfhis_bot_direct` 密码（无默认值） |
| `REQ_AUDIT_HIS_MCP_TOKEN` | 启用 AI 分析时（非 `--report-only` / 非 `--no-analysis`） | `192.168.1.10:9020/mcp` 成员令牌（无默认值，禁止拼进 URL `?t=`） |
| `YUNXIAO_ACCESS_TOKEN` | 非 `--report-only` | 云效 MCP 令牌（可回退 `dfhis-environment.json` 的 `yunxiaoAccessToken`） |
| `REQ_AUDIT_ENV_FILE` | 可选 | `0600` 权限 `KEY=VALUE` 凭据文件路径（例如 `~/.config/dfhis/requirement-quality-audit.env`） |
| `REQ_AUDIT_HIS_MCP_URL` | 可选 | HIS Agent MCP 裸地址（默认 `http://192.168.1.10:9020/mcp`，禁止带 `?t=`/`?token=`） |
| `REQ_AUDIT_PG_HOST` / `REQ_AUDIT_PG_PORT` / `REQ_AUDIT_PG_USER` / `REQ_AUDIT_PG_DB` | 可选 | PG 非敏感连接参数（默认 `127.0.0.1` / `5432` / `dfhis_bot_direct` / `dfhis_bot_direct`） |
| `REQ_AUDIT_SSH_HOST` / `REQ_AUDIT_SSH_USER` | 可选 | SSH 跳板主机与用户（默认 `192.168.1.10` / `root`） |
| `REQ_AUDIT_SMTP_USER` / `REQ_AUDIT_SMTP_PASS` | 可选 | SMTP 发件邮箱与授权码（可回退 `dfhis-environment.json`，缺省时打印 `[MAIL SKIP]`） |
| `REQ_AUDIT_SMTP_HOST` / `REQ_AUDIT_SMTP_PORT` / `REQ_AUDIT_SMTP_FROM_NAME` | 可选 | SMTP 非敏感参数（默认 `smtp.exmail.qq.com` / `465` / `HIS需求质量审核`） |
| `YUNXIAO_MCP_URL` | 可选 | 云效 MCP 地址覆盖 |

### 推荐配置方式（`0600` 凭据文件）

```bash
set +o history 2>/dev/null || setopt HIST_NO_STORE 2>/dev/null || true
umask 077
install -d -m 700 ~/.config/dfhis
cat <<'EOF' > ~/.config/dfhis/requirement-quality-audit.env
REQ_AUDIT_PG_PASS=<REPLACE_WITH_PG_PASSWORD>
REQ_AUDIT_HIS_MCP_TOKEN=<REPLACE_WITH_MCP_MEMBER_TOKEN>
# 可选：若不走 dfhis-environment.json 可在此注入
# YUNXIAO_ACCESS_TOKEN=<REPLACE_WITH_YUNXIAO_TOKEN>
# REQ_AUDIT_SMTP_USER=<REPLACE_WITH_SMTP_USER>
# REQ_AUDIT_SMTP_PASS=<REPLACE_WITH_SMTP_AUTH_CODE>
EOF
chmod 600 ~/.config/dfhis/requirement-quality-audit.env

REQ_AUDIT_ENV_FILE=~/.config/dfhis/requirement-quality-audit.env \
  python3 scripts/requirement_quality_audit.py --comment
```

### Fail-Closed 与防泄露约定

- 任一必需环境变量缺失时，脚本在连接数据库与外部 API 前以退出码 `2` 终止，且 `stderr` **仅打印缺失的变量名**；
- `PG` 与 `SMTP` 均通过 SSH `stdin` JSON 管道向远端 `python3 -c` 传递凭据（远端 `psql` 仅通过子进程 `env["PGPASSWORD"]` 接收），本地与远端命令行参数（`argv` / `ps`）**零凭据暴露**；
- `HIS MCP` 通过内存 `Authorization: Bearer` 请求头与 JSON-RPC body 传参，URL 中不携带令牌，所有错误输出与异常均经 `redact_secrets` 脱敏。

## 云效配置

| 配置项 | 值 |
|--------|---|
| 组织 ID | `64cc7343a0c93ee7446892d5` |
| 空间 ID | `861cf73fff19343cb479aca872`（HIS客户需求反馈） |
| 工作项类型 | 客户诉求（categoryId=Request） |
| 达标线 | 60 分（脚本 `PASS_THRESHOLD`） |
| MCP Token | 从 `~/Library/Application Support/orca-dev/dfhis-environment.json`（不存在时回退 `orca/dfhis-environment.json`，Windows 同理为 `%APPDATA%/orca-dev` → `orca`）读取 `yunxiaoAccessToken` |

## PostgreSQL 持久化

所有 PG 操作通过 SSH 到 `192.168.1.10` 执行 psql（凭据与 SQL 均经 stdin JSON 管道传输，不进入命令行 argv）。

| 配置项 | 值 |
|--------|---|
| SSH Host | `192.168.1.10` |
| SSH User | `root` |
| PG Host | `127.0.0.1`（远端本地） |
| PG User / DB | `dfhis_bot_direct` |
| PG Password | 通过环境变量 `REQ_AUDIT_PG_PASS` 注入（无默认值，详见「凭据与安全配置」） |

### 数据库表结构

| 表名 | 用途 |
|------|------|
| `audit_runs` | 每次审核批次记录（时间、总数、达标/不达标数、平均分、模式、通知计数） |
| `audit_items` | 每条需求的评分明细（7维度分数、issues JSONB、issues_hash） |
| `audit_analysis` | HIS Agent AI 分析结果（模块归属、业务风险、改进建议、业务评分、原始响应 JSONB） |
| `audit_notifications` | 通知发送记录（serial_number + issues_hash + channel 唯一约束，去重依据） |

## HIS Agent AI 分析（dfhis_agent_chat）

AI 分析通过 HIS MCP 的 `dfhis_agent_chat` 工具完成，由东昉HIS Agent（与钉钉机器人同源）
基于真实 HIS 业务知识做需求分析，替代原 DeepSeek 泛化分析。

| 配置项 | 值 |
|--------|---|
| MCP URL | `http://192.168.1.10:9020/mcp`（不含 `?t=`；令牌经 `REQ_AUDIT_HIS_MCP_TOKEN` 注入 `Authorization: Bearer` 头与 JSON-RPC `mcp_token`） |
| 工具名 | `dfhis_agent_chat`（参数：`message`、`timeout_seconds`、`mcp_token`） |
| 单次超时 | 360 秒（脚本 `HIS_AGENT_TIMEOUT`，服务端兜底至少 300） |
| MCP 会话 | 脚本内复用同一 MCP session，失败自动重建 |

- 从本地 Mac 直接调用 192.168.1.10 的 HIS MCP，无需额外 API Key
- 令牌通过环境变量 `REQ_AUDIT_HIS_MCP_TOKEN` 注入：脚本在内存中设置 `Authorization: Bearer` 请求头，并在 `tools/call` 的 `arguments` 中附带 `mcp_token`（兼容服务端 v1.27+）；禁止把 `?t=` 写进 `REQ_AUDIT_HIS_MCP_URL`（脚本会 fail-closed 拒绝）
- 仅对分数 >= 60 的需求调用（太低分连描述都没有，分析无意义）
- 提示词要求 Agent 输出四行结构化文本：涉及模块 / 业务风险 / 补充建议 / 业务评分(1-5)
- 已有 PG 分析记录的需求不重复调用（自动复用）
- `--no-analysis` 可跳过（加速模式）
- AI 分析结果追加到评论内容中（涉及模块/业务风险/补充建议）
- Agent 单次响应可能需要 1-5 分钟，批量审核时请预留时间
- 整个批量审核常超过 600 秒（2026-10-22 实测 20 条约 35 分钟，2026-10-23 实测 19 条约 8 分钟，2026-11-13 实测 19 条约 18.5 分钟且多数 AI 调用因 429 提前返回）。按「长时运行」一节跟踪同一后台任务。前台等待超时后先检查原任务状态，重跑可能新增通知。

### 排障：云效 API 全部 Connection refused（评分塌缩，不污染通知）

场景（2026-11-12 实测）：日志每条需求先报 `获取详情失败: <urlopen error [Errno 61] Connection refused>`，随后全部评成 10/100（18 条全 FAIL、平均分 16.8）；接着 `[COMMENT FAIL]` 17 条、AI 分析与邮件同样 Connection refused。云效 API 此刻不可达（VPN/代理断或限流），脚本对「详情拿不到」的需求打最低分。

- **错误做法**：把 18 条 10 分当作真实不达标汇报，或宣称「已发整改评论」——本批实际 `共发送 0/17 条评论`；也不要为重跑而重跑（PG 已持久化 run_id=76 的污染评分）。
- **正确做法**：识别特征信号——同一 run 里列表分页成功、但详情/评论/AI/邮件全部 `Errno 61 Connection refused`。汇报时明确「云效 API 不可达，本批评分为详情缺失的保底分，不代表真实质量；0 条评论实际发出」；提示恢复连通后由下次定时任务自然重审（详情能取到后 issues 会变，去重 hash 变化会自动重发，无需手工干预）。只有列表分页本身也失败时才需要换网络后手动重跑。

### 排障：部分需求详情 Connection refused（保底评分仍可能发整改评论）

场景（2026-11-30 实测，run_id=88）：同批前 11 条详情获取成功，第 12～15 条连续出现 `获取详情失败: <urlopen error [Errno 61] Connection refused>`，随后详情与评论接口又恢复。脚本仍把这 4 条按空详情评成 10/100，并对它们输出 `[COMMENT OK]`；最终 5 条新增整改评论中只有 1 条来自成功获取详情的评分。证据：`audit_run_20261130_0904.log` 第 24～31、49～55 行；会话 `f12763b0-ac73-498d-a25e-2006aa7144d5`。

- **错误做法**：只识别「整批全部失败」模式；因同批其他条目或后续评论成功，就把这些 10 分及「描述/目标为空」当作真实质量结论；或宣称脚本异常时不会发通知。
- **正确做法**：逐条关联「获取详情失败」编号与 `[COMMENT OK]` 回执，把相关分数、缺失项和汇总达标率标为受污染、未核实，同时如实报告已经发出的评论数；可信新增整改清单只纳入详情获取成功的需求。不要为重评或补分析自行再跑 `--comment`，也不要把下次重审说成能撤回本次评论；需要补发纠错说明时另行取得授权。
- **脚本防线路径**：在获得修改授权时，让详情获取失败的需求进入「数据获取失败」并跳过评分及全部通知，不要构造空 `sections` 继续走不达标通知；在该防线落地前，执行后的汇报必须做上述逐条污染核对。

### 排障：脚本 Traceback 退出（exit 1，评分阶段整批中断，且会在同一条需求重复失败）

场景（2026-12-03 实测，run_id=91）：后台任务通知为 `<status>failed</status>`「failed with exit code 1」；日志在 14 条 `[n/N]` 行后直接是 `Traceback`，停在 `get_analysis_from_pg` 第 337 行——`int(r[3])` 报 `ValueError: invalid literal for int() with base 10: '需确认运城口腔…'`（报错正文是「补充建议」）。中断发生在评分阶段：没有「评分结果已缓存」「完成！」行和本批报告，`[COMMENT OK]`/`[AI COMMENT OK]`/`[MAIL` 行一条都没有，即 0 条通知。证据：`audit_run_20261203_090439.log` 第 27–37 行；会话 `edc78c20-9ce7-4801-88ff-698a4fbc8aa2`。

- **原因（读脚本核实）**：`pg_exec` 以 `psql -t -A -F '|'` 输出，`pg_query_rows` 再按 `|` 切分每行（第 124、190–192 行），而 AI 分析文本里可以含 `|`。PG 中某条历史分析含 `|`，读回时字段右移一位，`r[3]`（应为 `business_score`）成了 `improvement_suggestions`；`main()` 第 1485 行调用 `get_analysis_from_pg(sn)` 没有异常隔离，一条坏数据即中止整批。当次按列表顺序与报错正文推断为 ORIGIN-11832（该需求 12-02 已有 AI 分析评论，分析在此之前入库；未查 PG 原始行，属推断）。报告生成走 `pg_query_json`（`row_to_json`），不受影响；`--no-analysis` 不读历史分析，不会触发。
- **与其它中断的区别**：这是确定性的脚本缺陷，不是网络抖动，也不会被下次定时任务"自然补上"——只要该需求仍在拉取范围（最新 20 条、近 7 天未关闭）且分数 ≥ 60，之后每次 `--dry-run`/`--comment` 都在同一处崩溃、发不出任何通知。它被新需求挤出首页后不再触发，但之后任何一条新存入的分析含 `|` 都会复现。
- **错误做法**：只报「运行中断、0 条通知」而不说明后续每次都会失败、需要人工修复；为"补上本批"重跑（同样会崩）；任务禁止改脚本时自行改脚本。
- **正确做法**：读 Traceback 指向的脚本行定位原因；汇报写明中断阶段、实际通知数（本例 0）、出错需求（日志没有该行时，按上一批日志的顺序和报错正文推断并注明是推断），并明确写出「同一条需求在拉取范围内时后续每次运行都会失败，需修复脚本或该条数据后才恢复，请授权」。不重跑。
- **脚本防线路径**（获得修改授权后）：`get_analysis_from_pg` 改用已有的 `pg_query_json`（`row_to_json`）读取；至少把该调用包进 try/except，读取失败按"无历史分析"重新调 AI，并让单条异常不中止整批。

### 排障：AI 分析返回 HTTP 429（与 Token 过期区分）

场景：日志出现 `[AI] dfhis_agent_chat 返回无法解析，原始: API call failed after 3 retries: HTTP 429: ...`，有两种文案、同一处理（2026-10-22 实测 `Go usage limit exceeded`，20 条中 9 条；2026-11-13 实测 `You have exceeded the monthly usage quota. It will reset ...`，19 条中 11 条，run_id=77）。错误做法：当成凭证失效去换 `?t=`/`mcp_token`，或为补齐分析自行重跑 `--comment`。正确做法：

1. 429 是上游 Agent 额度/频控，不是 token 失效；评分、PG 持久化、整改评论/邮件均不受影响，汇报时只标注“AI 分析部分缺失”。
2. 不换 key、不重跑（重跑可能新增 AI 分析评论，违反“只跑一次”的任务约束）；额度恢复后由下次定时任务自动补齐。注意 `monthly usage quota` 是**月度**配额，"It will reset" 要等月度重置——短期内连着几次定时任务都可能继续 429，汇报时说明这一点，不要承诺“明天补齐”。
3. 只有报 `MCP_AUTH_REQUIRED` /「MCP 身份凭证无效或已失效」时才按上一节 Token 过期流程处理。
4. 同一前缀后面不是 `HTTP 429` 的不属于 429：`API call failed after 3 retries: Connection error.`（2026-12-01 实测，run_id=89，7 条需新分析的需求全部失败，同批评分、整改评论、PG 均正常）判断为上游 Agent 连 LLM API 失败（未在服务端核实）。只标注「这些需求 AI 分析缺失」并留待下次定时任务补调，不要说成额度耗尽或等月度重置；缺失编号的归属见「范围与通知结果核对」。

### 排障：AI 分析单条「timed out」（单次调用超时，非额度/Token）

场景（2026-11-13 实测，run_id=77）：日志出现 `[AI] dfhis_agent_chat 返回无法解析，原始: 东昉HIS Agent 调用失败：timed out`，该条需求没有分析结果，同批其他条目的失败均为 429 额度问题。这是单次调用超过脚本 `HIS_AGENT_TIMEOUT`（360 秒）后失败，是服务端响应慢，不是 429 额度、也不是 Token 失效——与 429/Token 的区分点：只有个别条目 timed out 且其余条目能拿到分析。

- **错误做法**：当成额度或凭证问题去换 `?t=`/`mcp_token`；或为补齐这一条重跑 `--comment`（违反「只跑一次」约束）。
- **正确做法**：按「该条 AI 分析缺失」如实汇报（不要把它混进 429 的统计里）；评分、PG 持久化、评论/邮件均不受影响，留待下次定时任务自动补调（PG 无分析记录会重试）。仅当同批大面积 timed out 时才怀疑服务端负载，人工核实服务状态，仍不自行重跑。

### 排障：AI 分析返回「澄清式反问」（无法解析，但不是 429 / Token）

场景（2026-10-23 实测）：日志出现 `[AI] dfhis_agent_chat 返回无法解析，原始: 涉及到现有代码修改的场景，我需要先了解你要做的是哪一类修改…请补充这些信息`——Agent 把需求标题/描述误当成「帮我改代码」的指令，回了反问澄清而不是四行结构化分析（当次 19 条中仅 ORIGIN-11406 如此，其余 11 条分析正常）。

- **错误做法**：当成凭证失效去换 `?t=`/`mcp_token`；或为补齐这一条重跑 `--comment`（会新增评论，违反「只跑一次」约束）。
- **正确做法**：按「该条 AI 分析缺失」如实汇报；评分、PG 持久化、整改评论、其他需求的 AI 分析评论均不受影响，留待下次定时任务重试（PG 无分析记录的需求会自动补调）。只有原始响应出现 `MCP_AUTH_REQUIRED`/「身份凭证无效」才走 Token 流程，出现 `HTTP 429` 才按上一节处理。

### 排障：MCP Token 过期（AI 分析失败）

场景：脚本输出/汇总出现「AI 分析模块因 MCP API key 过期未返回结果」——评分、PG 持久化、评论/邮件通知均不受影响，仅 AI 分析缺失（2026-10-20 实际发生）。错误做法：只改脚本不更新本文件，或拿到新 key 直接全量重跑。正确做法：

1. 在 `192.168.1.10:18800`（`bot_mcp_members`，`bot1`）签发新成员令牌（支持与旧令牌双 Token 过渡），更新进程环境或 `0600` 凭据文件中的 `REQ_AUDIT_HIS_MCP_TOKEN`（**严禁写回脚本或本文件**），验证通过后停用旧令牌。
2. 先验证再重跑：用 MCP 工具 `dfhis_agent_chat`，`mcp_token` 参数传新 key，发一句"请回复连接正常"确认 Agent 能回复——比直接重跑全量审核便宜得多。
3. 换 key 后重跑 `--comment` 仍可能发送通知：PG 会复用已有分析并跳过已记录的同类通知，但补齐分析后，尚未通知的达标需求会新增 AI 分析评论。不能宣称重跑“只回填、不发通知”；用户限定只跑一次时不得自行重跑。

## SMTP 邮件配置

SMTP 配置按 `scripts/requirement_quality_audit.py` 的 `load_config()` 顺序读取：优先 `~/Library/Application Support/orca-dev/dfhis-environment.json`（macOS）或 `%APPDATA%/orca-dev/dfhis-environment.json`（Windows），不存在时回退到同级 `orca/dfhis-environment.json`，不再硬编码在脚本中。`smtpUser` 或 `smtpPassword` 为空时打印 `[MAIL SKIP]` 并跳过全部邮件发送，但脚本仍以退出码 0 结束。

| JSON 字段 | 说明 | 示例 |
|-----------|------|------|
| `smtpHost` | SMTP 服务器 | `smtp.exmail.qq.com` |
| `smtpPort` | 端口 | `465` |
| `smtpUser` | 发件人邮箱 | `zhushuaijiang@df-mic.com` |
| `smtpPassword` | 授权码 | `<REPLACE_WITH_SMTP_AUTH_CODE>`（通过 `REQ_AUDIT_SMTP_PASS` 或本地 `0600` `dfhis-environment.json` 注入） |
| `smtpFromName` | 发件人显示名 | `HIS需求质量审核` |
| `emailCc` | 抄送列表 | `["chenbin@df-mic.com", "yangyan@df-mic.com"]` |

邮件通过 SSH 到 `192.168.1.10` 执行 Python smtplib 发送（SMTP 凭据与正文均经 stdin JSON 管道传输，不进入命令行 argv）。

## 提单人邮箱映射

仅公司内部人员有 `@df-mic.com` 邮箱，地区人员（安徽/河南/新疆/四川等）暂无邮箱映射，
只能通过云效评论通知。邮箱映射维护在脚本 `EMAIL_MAP` 字典中。

## 输出文件

审核数据统一输出到桌面 `~/Desktop/requirement_audit_cache/`（脚本 `CACHE_DIR`），不放在技能目录下：

| 文件 | 说明 |
|------|------|
| `~/Desktop/requirement_audit_cache/audit_results.json` | 原始评分数据（每次覆盖，兼容缓存） |
| `~/Desktop/requirement_audit_cache/audit_report.md` | Markdown 汇总报告（数据源从 PG 查询） |
| `客户诉求提交规范.md`（技能目录下） | 标准提交模板（静态） |

## 去重机制（基于 PG）

去重基于 PG `audit_notifications` 表（`serial_number` + `issues_hash` + `channel` 唯一约束）。

| 情况 | 行为 |
|------|------|
| 需求首次不达标 | 发评论 + 发邮件，记录到 audit_notifications |
| 同一需求再次审核，issues 内容没变 | **跳过**，不重复发 |
| 提单人补充了部分信息但仍不达标，issues 变了 | 重新发评论 + 发邮件 |
| 需求已达标 | 不发整改评论；有 AI 分析且尚未通知时发送分析评论（去重键为 serial_number + issues_hash="analysis" + channel="comment"） |
| 使用 `--force` 参数 | 忽略去重，全部重发 |

## 范围与通知结果核对（2026-10-21 纠偏；2026-11-27 复核修订；2026-12-01 补充 AI 失败行归属）

来源：会话 `0803c112-6f2f-4d61-9b1f-e6bea711daa7`、`0df4ec7e-7b6f-4148-ad5a-69ec03ef0a01` 与 `75231de6-769f-4a7e-8834-592907876281` 的脚本日志，并核对 `scripts/requirement_quality_audit.py` 的 `PAGE_SIZE`/`fetch_all_origins`（第 46、1000–1053 行）、`send_emails`（第 890–900 行）与云效 MCP `search_workitems` 工具 schema；属已验证行为。

- **场景**：执行一次 `--comment` 后汇报审核覆盖范围。**错误做法**：照搬报告中的“所有未关闭”标题宣称覆盖历史全量，或仅凭 `fetch_all_origins(client, days=7)` 宣称已覆盖“近 7 天全部”。**正确做法**：当前脚本调用 `search_workitems` 传的是 `"pageSize": 50`，而 MCP 实际参数名为 `perPage`（默认 20）；`pageSize` 被忽略导致首页只返回 20 条（含已关闭也占位），命中 `len(items) < PAGE_SIZE` 即停止翻页。因此在脚本将 `"pageSize"` 改为 `"perPage"` 之前，汇报覆盖范围应写「空间最新 20 条中近 7 天未关闭诉求」，不宣称近 7 天全量或窗口内不达标均已通知；任务禁止改脚本时只如实说明差异与中断后被挤出首页的风险，不擅自改脚本。
- **场景**：核对新增通知、去重跳过与邮件发送结果。**错误做法**：把不达标总数当新增通知数，或看到整改评论全部跳过就宣布“无新通知”；把达标等同于不会发评论；只看脚本退出码 0 /「完成！」就默认邮件已发。**正确做法**：分别读取日志中的 `[COMMENT OK]`、`[AI COMMENT OK]`、`[MAIL OK]` 与 `[MAIL SKIP]` 行，按成功的整改评论对应编号列不达标需求，AI 分析评论单独计数；出现 `[MAIL SKIP]` 时如实说明邮件未发（可只读检查 `dfhis-environment.json` 中 `smtpUser`/`smtpPassword` 是否非空，不输出明文）。PG 的评论总数会合并整改与分析评论，不能直接当作整改条数；报告明细包含去重需求，不能直接当作新增清单。
- **场景**：从日志核对「哪些需求缺 AI 分析」（2026-12-01 实测，run_id=89）。**错误做法**：把 `[AI] dfhis_agent_chat 返回无法解析…` / `[AI ERROR]` 行算给它上面那条需求。**正确做法**：脚本对每条需求依次取详情、评分、存 PG、调 AI 分析，最后才打印 `[n/N] 编号 [OK|FAIL] 分数` 这一行（`analyze_with_dfhis_agent` 第 772/778 行、评分循环第 1481–1505 行），所以不带序号的 `[AI]` 失败行属于紧随其后的第一条需求行（`获取详情失败` 行自带 `[n/N]` 和编号、`[PG WARN]` 行自带编号，不受影响）。归属后用两个约束对账：只有 ≥60 分且 PG 无历史分析的需求才会出现 `[AI]` 行；「AI分析：N 条」＝ PG 复用＋本次成功；对不上再读脚本。当次 7 行失败按此归属为 7 条新达标需求（ORIGIN-11829、11828、11826、11825、ORIGIN-11824、11812、11811），与「AI分析：10 条」全为复用吻合；按上一行读会错记到 11830、11827（不足 60 分，本就不调 AI）和已有分析的 11813，并漏报 11828、11811。`[AI]` 行只打印原始响应前 100 字符（`text[:100]`），响应含换行时其后到下一条需求行之间的空行和文字（当次第 22–23 行的 `SQL 真实执行校验：…`）是该响应的尾巴，不是本地动作（技能目录检索不到该字符串、位置紧跟 `[AI]` 行，属推断）。证据：`audit_run_20261201_0903.log` 第 13–41 行；会话 `6f8deda5-5b66-42a0-8480-5d2136262fb3`。

## 注意事项

1. 云效评论 API **不支持 emoji**，评论内容必须纯文本
2. 评分仅基于 description HTML 段落解析，不做语义理解
3. 已关闭/已拒绝/已撤销/已作废的诉求会被跳过
4. 脚本运行必须配置 `REQ_AUDIT_PG_PASS`、`REQ_AUDIT_HIS_MCP_TOKEN`（启用 AI 分析时）及 `YUNXIAO_ACCESS_TOKEN`（或 `REQ_AUDIT_ENV_FILE` 指向的 `0600` 文件）
5. PG 操作和邮件发送均需要 SSH 访问 `192.168.1.10`
6. HIS Agent AI 分析直接调用 `192.168.1.10:9020` 的 MCP，无需 DeepSeek API Key
7. 定时任务使用 `--comment` 模式（带去重），不要用 `--force`
8. `--report-only` 从 PG 最新批次读取数据，需先运行过 `--dry-run` 或 `--comment`
9. 出现「AI 分析模块因 MCP API key 过期」时，按「排障：MCP Token 过期」小节处理；重跑可能新增分析评论，须符合当前任务授权，单次执行要求优先
10. `--comment` 通常超过 10 分钟，按「长时运行：后台执行 + 落日志」小节用 `python3 -u` 后台跑，不要前台等超时，也不要接 `tail`
