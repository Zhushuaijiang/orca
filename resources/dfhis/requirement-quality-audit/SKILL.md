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
| 需求描述 | 30 | 空=0；纯标题复读（去医院前缀/标点后与标题一致或仅增<=4字且<40字）上限 10–12 分；<15字=10；15–29字=20；30–49字含明确 UI/技术锚点且有 Bug/改动意图且非复读=25（否则20）；>=50字=30。融合「相关截图」下 >=12 字的实质排查说明（同步纳入 AI 分析输入） |
| 目标/预期结果 | 20 | 栏填且非笼统套话：>=10字=20，<10字按正文详尽度给 8–14；栏内为「按照要求实现」「显示相关类容」等套话=6；栏空兜底：非纯复读且正文含 UI/技术锚点 + Bug 现象/明确改动动作按完整度给 12–16 分，否则=0 |
| 相关截图 | 15 | 云效独立附件 + 正文任意位置有效 `<img>`（覆盖 `htmlValue`、`jsonMLValue` 与 Markdown 兜底，过滤空 `src` 与 `<=32x32` 图标/emoji 噪点）+ 视频链接 >=1 即=15；无图但含表名/类名/SQL 根因定位（>=80字）=10（不报缺图噪音）；仅实质文字说明=8；否则=0 |
| 提出科室/角色 | 10 | 栏填=10；栏空时从正文/标题提取明确科室/角色/工作站=8；仅靠非「其他」云效「系统」字段兜底=5（防与系统归属叠加放水敷衍单）；否则=0 |
| 相关材料 | 5 | 条件触发加分项：有材料文字/云效附件/正文文档或外部链接=5；普通 UI Bug/小改造无材料得 0 分且**不输出「相关材料为空」噪音整改项**；仅命中接口/报表/模板/附卡/政策规范关键词且无材料、无内嵌媒体且描述<120字时输出材料补充提示 |
| 系统归属 | 10 | 云效「系统」字段已选=10；未选=0 |
| 可开发性 | 10 | 纯标题复读且无具体目标=0；取消 >100 字硬门槛，综合文本长度、UI/技术锚点、操作步骤/前后差异/代码根因及图文佐证分档 10 / 7 / 5 / 0 |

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
  - **正确做法**：通知状态不是 completed 时先读日志确认停在哪一步，按「本次运行被中断」如实汇报——停在评分阶段＝尚未发任何通知；停在评论阶段＝按已有的 `[COMMENT OK]` 行报已发编号，其余未发。不自行重跑（「只跑一次」优先）。中断批没来得及发的通知不用手工补：下一批仍在拉取范围内的需求会按 PG 去重记录自然补发（见「排障：脚本 Traceback 退出」的「恢复后漏发通知的去向」）。分页上限已于 2026-12-11 前修复（见「范围与通知结果核对」），被新需求「挤出首页」的漏审风险随之消失——此后只有已关闭、或创建满 7 天出窗的需求不再重审，汇报时按日志实情说明，是否补处理由用户决定。每次运行开头顺带看上一条 `audit_run_*.log` 是否以「完成！详细报告见」收尾，不是就在汇报里注明上一批次未完成。
  - 2026-11-26 run_id=86 正常完成（11 条整改评论、9 条 AI 分析评论，邮件仍因 `smtpUser` 为空跳过）。
  - 2026-12-16 再次被停止（run_id=100）：日志共 25 行、停在评分阶段 `[11/87]`（这 11 条里已有 4 条 `[SKIP]`，见「排障：部分需求详情 Connection refused」节的线上触发情况），无 Traceback、无「完成！」，0 条通知；次日 run_id=101 正常整批跑完并自然重审，中断原因同样未查明。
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
| 工具名 | `dfhis_agent_chat`（参数：`message`、`session_id`、`timeout_seconds`、`mcp_token`） |
| 会话隔离 | 每条待分析诉求由 `build_agent_session_id` 显式生成独立 `session_id`（`req-audit-<sn>-<ts>-<rand>`，不含凭据/隐私），避免命中 MCP 30 分钟默认共享会话导致上下文滚雪球与跨单串味 |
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
- 整个批量审核常超过 600 秒（2026-10-22 实测 20 条约 35 分钟，2026-10-23 实测 19 条约 8 分钟，2026-11-13 实测 19 条约 18.5 分钟且多数 AI 调用因 429 提前返回）。按「长时运行」一节跟踪同一后台任务。前台等待超时后先检查原任务状态，重跑可能新增通知。2026-12-11 分页修复后窗口内条数由约 20 条涨到 70 条以上（run_id=97 拉到 72 条），单批时长随之变长——当日实测约 77 分钟（09:03 启动，收尾时报告头「审核时间 10:20:04」；达标 41 条里 38 条有 AI 分析、3 次 `timed out`）——进度慢是预期，不是卡死，不要重跑。

### 排障：云效 API 全部 Connection refused（评分塌缩，不污染通知）

场景（2026-11-12 实测）：日志每条需求先报 `获取详情失败: <urlopen error [Errno 61] Connection refused>`，随后全部评成 10/100（18 条全 FAIL、平均分 16.8）；接着 `[COMMENT FAIL]` 17 条、AI 分析与邮件同样 Connection refused。云效 API 此刻不可达（VPN/代理断或限流），脚本对「详情拿不到」的需求打最低分。

- **错误做法**：把 18 条 10 分当作真实不达标汇报，或宣称「已发整改评论」——本批实际 `共发送 0/17 条评论`；也不要为重跑而重跑（PG 已持久化 run_id=76 的污染评分）。
- **正确做法**：识别特征信号——同一 run 里列表分页成功、但详情/评论/AI/邮件全部 `Errno 61 Connection refused`。汇报时明确「云效 API 不可达，本批评分为详情缺失的保底分，不代表真实质量；0 条评论实际发出」；提示恢复连通后由下次定时任务自然重审（详情能取到后 issues 会变，去重 hash 变化会自动重发，无需手工干预）。只有列表分页本身也失败时才需要换网络后手动重跑。

### 排障：部分需求详情 Connection refused（保底评分仍可能发整改评论）

场景（2026-11-30 实测，run_id=88）：同批前 11 条详情获取成功，第 12～15 条连续出现 `获取详情失败: <urlopen error [Errno 61] Connection refused>`，随后详情与评论接口又恢复。脚本仍把这 4 条按空详情评成 10/100，并对它们输出 `[COMMENT OK]`；最终 5 条新增整改评论中只有 1 条来自成功获取详情的评分。证据：`audit_run_20261130_0904.log` 第 24～31、49～55 行；会话 `f12763b0-ac73-498d-a25e-2006aa7144d5`。

- **错误做法**：只识别「整批全部失败」模式；因同批其他条目或后续评论成功，就把这些 10 分及「描述/目标为空」当作真实质量结论；或宣称脚本异常时不会发通知。
- **正确做法**：逐条关联「获取详情失败」编号与 `[COMMENT OK]` 回执，把相关分数、缺失项和汇总达标率标为受污染、未核实，同时如实报告已经发出的评论数；可信新增整改清单只纳入详情获取成功的需求。不要为重评或补分析自行再跑 `--comment`，也不要把下次重审说成能撤回本次评论；需要补发纠错说明时另行取得授权。
- **脚本防线路径（已落地；经门下省 Item 151 老板授权修复并复审，2026-12-14 补强核心字段校验）**：`main()` 评分循环通过 `_is_valid_work_item_detail()` 校验 `get_full_work_item` 返回体，凡请求抛异常、返回空 dict、或缺少核心工单字段（`id`/`serialNumber`/`subject`/`description` 全无的错误 JSON / `raw_text`）一律直接跳过，打印 `[n/N] <编号> [SKIP] 获取详情失败，跳过评分与通知: <原因>`，不计分、不落库、不入通知，汇总处另打印 `获取详情失败（已跳过评分与通知）：N 条（编号…）`；单条处理的其他异常同样被隔离，打印 `[n/N] <编号> [ITEM ERROR] 单条处理异常，已隔离跳过` 并在汇总处列出。**现行汇报口径**：把这两类行单列为「本批未审核」——不计入达标率、也没发任何通知（没有记录，下一批仍在窗口内会重审），不要把它们算成不达标或当成整批中断。**旧口径的适用条件**：只有日志里仍是「获取详情失败」后紧跟该编号的正常评分行（10 分保底）时，才做上面的逐条污染核对——那说明跑的是旧版脚本副本。回归测试：`tests/test_requirement_quality_audit.py` 的 `test_main_isolates_item_errors_and_skips_detail_fetch_failures`、`test_error_json_detail_objects_are_skipped_without_scoring_or_commenting`。**线上触发情况**：run_id=97（72 条）、run_id=98（90 条）、run_id=99（91 条）全批均未出现 `[SKIP]`／`[ITEM ERROR]` 行；`[ITEM ERROR]`／`[PG WARN]` 至今（run_id=101）仍未出现。**`[SKIP]` 首次线上触发**（2026-12-16 run_id=100：前 11 条里 4 条；2026-12-17 run_id=101：79 条里 10 条，汇总行 `获取详情失败（已跳过评分与通知）：10 条（编号…）`）。原因全是云效详情接口的 TLS 层瞬时错误（`SSL: UNEXPECTED_EOF_WHILE_READING` 7 次，`The handshake operation timed out`、`Remote end closed connection without response`、`The read operation timed out` 各 1 次），同批列表分页、整改评论、AI 分析评论都成功——与上面两节的 `Errno 61 Connection refused`（VPN／代理断）不是一回事。**对账**（run_id=101）：`总数 69 = 共获取 79 − [SKIP] 10`；不达标 22＝`[COMMENT OK]` 5＋去重 17；AI分析 45＝`[AI COMMENT OK]` 11＋去重 34＝达标 47−`[AI] timed out` 2。**去向**：被跳过的需求没有记录，下一批仍在窗口内会自然重审（12-16 跳过的 11988 → 12-17 `[COMMENT OK]`，11994／11990 → `[AI COMMENT OK]`），不手工补。**错误做法**：把 `[SKIP]` 编号算进不达标或达标率、报成整批中断、为此重跑；或看到 `获取详情失败` 就套上面两节的「保底 10 分污染通知」口径——那是旧版脚本的行为，前提是失败行后紧跟同编号的正常评分行。**正确做法**：按「本批未审核」单列编号汇报；跳过占比高时（如 10/79）注明这批整改／AI 分析评论会晚一天；同一编号连续两批被跳过再查网络或代理稳定性（本轮未见到连续跳过，属推断）。脚本对详情获取**没有重试**（正本脚本全文 Grep `retry|Retry|重试|attempt` 零命中），单次抖动即当天跳过；是否加有限重试由用户决定，改脚本需授权。证据：`audit_run_20261216_0903.log` 第 17–20 行、`audit_run_20261217_0903.log` 第 42–80 行与第 99–128 行。

### 排障：脚本 Traceback 退出（exit 1，评分阶段整批中断，且会在同一条需求重复失败）

场景（2026-12-03 实测，run_id=91）：后台任务通知为 `<status>failed</status>`「failed with exit code 1」；日志在 14 条 `[n/N]` 行后直接是 `Traceback`，停在 `get_analysis_from_pg` 第 337 行——`int(r[3])` 报 `ValueError: invalid literal for int() with base 10: '需确认运城口腔…'`（报错正文是「补充建议」）。中断发生在评分阶段：没有「评分结果已缓存」「完成！」行和本批报告，`[COMMENT OK]`/`[AI COMMENT OK]`/`[MAIL` 行一条都没有，即 0 条通知。证据：`audit_run_20261203_090439.log` 第 27–37 行；会话 `edc78c20-9ce7-4801-88ff-698a4fbc8aa2`。

- **原因（读脚本核实）**：`pg_exec` 以 `psql -t -A -F '|'` 输出，`pg_query_rows` 再按 `|` 切分每行（第 124、190–192 行），而 AI 分析文本里可以含 `|`。PG 中某条历史分析含 `|`，读回时字段右移一位，`r[3]`（应为 `business_score`）成了 `improvement_suggestions`；`main()` 第 1485 行调用 `get_analysis_from_pg(sn)` 没有异常隔离，一条坏数据即中止整批。当次按列表顺序与报错正文推断为 ORIGIN-11832（该需求 12-02 已有 AI 分析评论，分析在此之前入库；未查 PG 原始行，属推断）。报告生成走 `pg_query_json`（`row_to_json`），不受影响；`--no-analysis` 不读历史分析，不会触发。
- **与其它中断的区别**：这是确定性的脚本缺陷，不是网络抖动，也不会被下次定时任务"自然补上"——只要该需求仍在拉取范围（当时＝最新 20 条、近 7 天未关闭；2026-12-11 起分页与该缺陷均已修，见本节末条）且分数 ≥ 60，之后每次 `--dry-run`/`--comment` 都在同一处崩溃、发不出任何通知。它被新需求挤出首页后不再触发，但之后任何一条新存入的分析含 `|` 都会复现。
- **错误做法**：只报「运行中断、0 条通知」而不说明后续每次都会失败、需要人工修复；为"补上本批"重跑（同样会崩）；任务禁止改脚本时自行改脚本。
- **正确做法**：读 Traceback 指向的脚本行定位原因；汇报写明中断阶段、实际通知数（本例 0）、出错需求（日志没有该行时，按上一批日志的顺序和报错正文推断并注明是推断），并明确写出「同一条需求在拉取范围内时后续每次运行都会失败，需修复脚本或该条数据后才恢复，请授权」。不重跑。
- **脚本防线路径**（获得修改授权后）：`get_analysis_from_pg` 改用已有的 `pg_query_json`（`row_to_json`）读取；至少把该调用包进 try/except，读取失败按"无历史分析"重新调 AI，并让单条异常不中止整批。
- **行号已整体后移，定位以当次 Traceback 给出的行号为准**（2026-12-09 复现时读脚本核实）：`psql -F "|"` 在第 302 行，`pg_query_rows` 的 `line.split("|")` 在第 421 行，`int(r[3])` 在第 566 行，`main()` 调用在第 1758 行；上面写的 124、190–192／337／1485 是 12-03 当时的行号（2026-12-07 凭据加固后下移），不要照它翻脚本。
- **复现实证（2026-12-09，run_id=95）**：12-04、12-07、12-08 三批（run_id=92～94）都「完成！」收尾，12-09 在 16 条 `[n/N]` 行后再次以同一 Traceback 中断，报错正文换成另一条分析（「开发前需现场明确——…」），其后同样没有任何通知行；按列表顺序推断触发条目是 ORIGIN-11886（12-08 批第 2 条、73 分，未查 PG 原始行）。**错误做法**：看到前面几批正常完成就认为缺陷已修，或沿用 12-03 那次的出错需求。**正确做法**：中间几批正常只说明拉取范围内当时没有含 `|` 的存量分析（上一触发条目被挤出首页），不代表缺陷已修；每次都按当批列表顺序与报错正文重新推断出错需求并注明是推断，汇报仍写明「后续每次运行都会失败，需修复脚本或该条数据后才恢复，请授权」。证据：`audit_run_20261209_0904.log` 第 36–45 行。
- **恢复后漏发通知的去向（2026-12-10 实证，run_id=96）**：触发条目离开拉取范围、下一批恢复正常后，崩溃当批没发出去的整改评论**不用人工重发**——去重键是「编号＋问题指纹＋渠道」（`was_notified`），崩溃批没来得及写记录，仍在范围内的不达标需求下一批照常发出（12-09 崩溃批首次参审的 11902／11900／11898，12-10 均 `[COMMENT OK]`，当日无「去重：跳过」行）。其间已关闭或出窗的不再出现。**订正（2026-12-11，run_id=97 日志实证）**：12-10 那批「同批 11888～11896 整段不在清单」当时推断为已关闭，是错的——这 9 条 12-11 全部仍在清单（未关闭、在窗内），其中 5 条不达标（11896／11895／11891／11890／11889）直到 12-11 才首次 `[COMMENT OK]`，整改评论比首次参审晚了两天；另有 4 条达标（11894／11893／11892／11888）12-09 的 AI 分析超时，12-11 才重试（前 3 条发出 AI 分析评论，11888 再次超时）。它们 12-10 不在清单，是因为旧脚本只取首页 20 条：12-09 之后新建的 13 条（11903～11916）把 11896 及更早的挤到第 2 页（当日清单止于 11897），不是已关闭。**错误做法**：崩溃当批之后对同一批不达标需求手工补发评论（下一批会重复）；或恢复后仍报「有漏发需人工处理」；或把某编号「本批不在清单」直接说成已关闭／出窗——12-10 及以前的批次还可能是被挤出首页。**正确做法**：崩溃当批只报中断、实际通知数与授权请求；恢复后拿上一批 `[FAIL]` 编号对照本批 `[COMMENT OK]`，未出现的逐条说明去向——12-11 分页修复后只剩已关闭、创建满 7 天出窗、或被 `[SKIP]`／`[ITEM ERROR]` 行跳过三种（日志有对应行），要坐实再查云效状态。不重跑、不手工补发。证据：`audit_run_20261209_0904.log` 第 13–35 行、`audit_run_20261210_0903.log` 第 13–36、47–57 行、`audit_run_20261211_0903.log` 第 50–59、108–112、130–132 行。
- **缺陷已修（经门下省 Item 151 老板授权修复并复审）**：`get_analysis_from_pg` 已改用 `pg_query_json`（`COALESCE(json_agg(row_to_json(t)), '[]'::json)::text`）读取，不再按 `|` 切分（分数解析走 `_parse_business_score`）；`main()` 对它的调用已包进 try/except，读历史分析异常时打印 `[PG WARN] <编号> 读取历史AI分析异常，降级为重新分析` 后照常调 AI，不再中止整批。上面「被挤出首页才恢复」「同一条需求后续每次都会失败」只是 12-10 及之前的历史口径。**错误做法**：再把 `get_analysis_from_pg`／`int(r[3])` 的 Traceback 当成现行缺陷去要授权；或看到 `pg_query_rows` 里仍有 `line.split("|")`（供 `audit_runs` 这类纯数字聚合取数）就认定没修。**正确做法**：Traceback 一律按当次报错的行号读**正本**脚本定位；若仍停在 `get_analysis_from_pg` 内的旧实现，说明执行的是旧副本，先确认跑的是哪一份再下结论。回归测试：`test_get_analysis_from_pg_handles_pipes_quotes_newlines_and_nulls`。**线上验证（2026-12-11 run_id=97、2026-12-14 run_id=98）**：72 条 / 90 条全量整批跑完均 0 Traceback；12-09 的推断触发条目 ORIGIN-11886 正常复用历史分析并 `[AI COMMENT OK]`。

### 排障：AI 分析返回 HTTP 429（与 Token 过期区分）

场景：日志出现 `[AI] dfhis_agent_chat 返回无法解析，原始: API call failed after 3 retries: HTTP 429: ...`，有两种文案、同一处理（2026-10-22 实测 `Go usage limit exceeded`，20 条中 9 条；2026-11-13 实测 `You have exceeded the monthly usage quota. It will reset ...`，19 条中 11 条，run_id=77）。错误做法：当成凭证失效去换 `?t=`/`mcp_token`，或为补齐分析自行重跑 `--comment`。正确做法：

1. 429 是上游 Agent 额度/频控，不是 token 失效；评分、PG 持久化、整改评论/邮件均不受影响，汇报时只标注“AI 分析部分缺失”。
2. 不换 key、不重跑（重跑可能新增 AI 分析评论，违反“只跑一次”的任务约束）；额度恢复后由下次定时任务自动补齐。注意 `monthly usage quota` 是**月度**配额，"It will reset" 要等月度重置——短期内连着几次定时任务都可能继续 429，汇报时说明这一点，不要承诺“明天补齐”。
3. 只有报 `MCP_AUTH_REQUIRED` /「MCP 身份凭证无效或已失效」时才按上一节 Token 过期流程处理。
4. 同一前缀后面不是 `HTTP 429` 的不属于 429：`API call failed after 3 retries: Connection error.`（2026-12-01 实测，run_id=89，7 条需新分析的需求全部失败，同批评分、整改评论、PG 均正常）判断为上游 Agent 连 LLM API 失败（未在服务端核实）。只标注「这些需求 AI 分析缺失」并留待下次定时任务补调，不要说成额度耗尽或等月度重置；缺失编号的归属见「范围与通知结果核对」。

### 排障：AI 分析单条「timed out」（单次调用超时，非额度/Token）

场景（2026-11-13 实测，run_id=77）：日志出现 `[AI] dfhis_agent_chat 返回无法解析，原始: 东昉HIS Agent 调用失败：timed out`，该条需求没有分析结果，同批其他条目的失败均为 429 额度问题。这是单次调用超过脚本 `HIS_AGENT_TIMEOUT`（360 秒）后失败，是服务端响应慢，不是 429 额度、也不是 Token 失效——与 429/Token 的区分点：只有个别条目 timed out 且其余条目能拿到分析。

- **错误做法**：当成额度或凭证问题去换 `?t=`/`mcp_token`；或为补齐这一条重跑 `--comment`（违反「只跑一次」约束）。
- **正确做法**：按「该条 AI 分析缺失」如实汇报（不要把它混进 429 的统计里）；评分、PG 持久化、评论/邮件均不受影响，留待下次定时任务自动补调（PG 无分析记录会重试）。若同批大面积 `timed out`（如 2026-12-09 7/7、12-10 5/11、12-14 7/23 实证），不要先怀疑 MCP 宕机或盲目拉大 `HIS_AGENT_TIMEOUT`，按以下路径在 `192.168.1.10` 只读排查（不自行重跑 `--comment`）：
  1. 查 `/opt/workspace/df-his/df-knowledge/.mcp-index/his_mcp_audit.jsonl`（确认是否 `TimeoutError after 360xxxms`）与 `/root/.hermes/profiles/bot1/logs/agent.log`（若 `aiohttp.access` 出现 `status=200 bytes=0` 且耗时 >360s，说明服务端非宕机，而是单次推理过慢或客户端断开后僵尸任务继续占用并发）；
  2. 核对三项核心防线是否生效：① 调用端是否已按单传入独立 `session_id`（`req-audit-<sn>-*`，避免 30 分钟默认共享会话将上下文滚至 326K–490K tokens）；② `bot1` `yunxiao-demand-analysis-4line/SKILL.md` 是否保持精简（防止后台自省再次膨胀至 165KB）且 `api_server` 已关闭自动 `bg-review`；③ `api_server` 非流式 `/v1/chat/completions` 是否已启用客户端断开取消在途推理（disconnect cancellation）。
  3. 回归测试：`test_analyze_with_dfhis_agent_sends_unique_session_id_per_item`。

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

SMTP 配置由 `scripts/requirement_quality_audit.py` 的 `get_smtp_config()` 读取（2026-12-08 读脚本复核）：先取环境变量 `REQ_AUDIT_SMTP_USER` / `REQ_AUDIT_SMTP_PASS`（含 `REQ_AUDIT_ENV_FILE` 指向的 `0600` 文件），为空再回退 `~/Library/Application Support/orca-dev/dfhis-environment.json`（macOS）或 `%APPDATA%/orca-dev/dfhis-environment.json`（Windows），不存在时回退到同级 `orca/dfhis-environment.json`，不再硬编码在脚本中。`smtpUser` 或 `smtpPassword` 任一为空时打印 `[MAIL SKIP] SMTP 账号/授权码为空（未配置 REQ_AUDIT_SMTP_USER/REQ_AUDIT_SMTP_PASS 或 dfhis-environment.json 缺少 smtpUser/smtpPassword）` 并跳过全部邮件发送，但脚本仍以退出码 0 结束。排查时环境变量与 JSON 两处来源都要核对，不能只看 JSON。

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

## 去重与防刷屏机制（基于 PG）

去重基于 PG `audit_notifications` 表（`serial_number` + `issues_hash` + `channel` 唯一约束），并叠加**工单内容指纹防刷屏**与**已交付状态保护**：

| 情况 | 行为 |
|------|------|
| 需求首次不达标（未交付状态） | 发评论 + 发邮件，记录到 `audit_notifications` |
| 同一需求再次审核，`issues_hash` 未变 | **跳过**，不重复发 |
| 规则/文案升级导致 `issues_hash` 变化，但工单内容指纹（`subject` + `system_field` + 归一化 6 规范段落 + 原始 `attachment_count`）与最近一次已通知快照一致 | **跳过**（日志输出 `[DEDUP-CONTENT]`），不重复催改/发邮件；已知边界：仅增删内嵌图未改文字且仍不达标时沿用前次整改提醒、不重复催改 |
| 提单人补充修改了文字/字段/附件但仍不达标，内容指纹与 `issues_hash` 均变化 | 重新发评论 + 发邮件 |
| 不达标工单状态已为「发布完成」或「已完成」（非 `--force`） | 保持正常评分与 PG 落库，但**跳过**整改评论与整改邮件（日志输出 `[SKIP-STATUS]`），避免向已交付单追发催改噪音 |
| 需求已达标 | 不发整改评论；有 AI 分析且尚未通知时发送分析评论（去重键为 `serial_number` + `issues_hash="analysis"` + `channel="comment"`） |
| 使用 `--force` 参数 | 忽略去重、内容指纹与已交付状态保护，全部重发 |

## 范围与通知结果核对（2026-10-21 纠偏；2026-11-27 复核修订；2026-12-01 补充 AI 失败行归属；2026-12-11 分页修复后改写覆盖范围口径）

来源：会话 `0803c112-6f2f-4d61-9b1f-e6bea711daa7`、`0df4ec7e-7b6f-4148-ad5a-69ec03ef0a01` 与 `75231de6-769f-4a7e-8834-592907876281` 的脚本日志，并核对 `scripts/requirement_quality_audit.py` 的 `PAGE_SIZE`/`fetch_all_origins`（第 46、1000–1053 行；2026-12-11 复核时已移到第 48、1292–1375 行）、`send_emails`（第 890–900 行，2026-12-11 未复核）与云效 MCP `search_workitems` 工具 schema；属已验证行为。

- **场景**：执行一次 `--comment` 后汇报审核覆盖范围。**错误做法**：照搬报告中的“所有未关闭”标题宣称覆盖历史全量，或仅凭 `fetch_all_origins(client, days=7)` 宣称已覆盖“近 7 天全部”。**正确做法（2026-12-11 读正本脚本与 run_id=97 日志修订）**：分页缺陷已修——`fetch_all_origins` 调 `search_workitems` 现传 `"perPage": PAGE_SIZE`（`PAGE_SIZE = 50`，第 48、1315 行），并带同页去重、7 天截止（在状态／前缀过滤之前判断，第 1339–1349 行）、空页／重复页防死循环（第 1365 行）与深度上限 `page * perPage <= 10000`（`MAX_SEARCH_DEPTH`，第 49、1370 行）。日志随之逐页输出 `第 n 页：获取 50 条，累计近 7 天 ORIGIN-* 未关闭 N 条`（run_id=97 实测 2 页、`共获取 72 条`，此前每批只有 19～20 条）。汇报覆盖范围以日志的 `共获取 N 条未关闭的 ORIGIN-* 诉求` 为准，写「近 7 天创建且未关闭的诉求 N 条」；**「最新 20 条」的旧口径（含开局记忆里的同名条目）已过时，以本节为准**。**判别旧副本**：日志只有 `第 1 页：获取 20 条` 且总数不超过 20 ＝ 跑的是仍传 `"pageSize"` 的旧脚本（MCP 忽略该参数、按默认 20 条返回并命中 `len(items) < PAGE_SIZE` 停止翻页），此时才沿用旧口径「空间最新 20 条」并在汇报里说明；`~/.gemini/antigravity/skills/requirement-quality-audit/scripts/` 下的副本 2026-12-11 读到属此类（`"pageSize"` 在第 1277 行），定时任务当天实跑的是已修版本（50 条／页为证）。回归测试：`test_fetch_all_origins_uses_per_page_and_paginates_multiple_pages`、`test_fetch_all_origins_stops_at_7day_cutoff_even_on_closed_item`、`test_fetch_all_origins_terminates_on_empty_duplicate_and_depth_cap`。历史背景（2026-11-26 记录，只适用于 12-10 及之前的批次）：当时传 `"pageSize": 50` 被 MCP 忽略，首页只返回 20 条（含已关闭也占位），所以那段时间的汇报只对「空间最新 20 条」成立。
- **场景**：核对新增通知、去重跳过与邮件发送结果。**错误做法**：把不达标总数当新增通知数，或看到整改评论全部跳过就宣布“无新通知”；把达标等同于不会发评论；只看脚本退出码 0 /「完成！」就默认邮件已发。**正确做法**：分别读取日志中的 `[COMMENT OK]`、`[AI COMMENT OK]`、`[MAIL OK]` 与 `[MAIL SKIP]` 行，按成功的整改评论对应编号列不达标需求，AI 分析评论单独计数；出现 `[MAIL SKIP]` 时如实说明邮件未发（可只读检查 `dfhis-environment.json` 中 `smtpUser`/`smtpPassword` 是否非空，不输出明文）。覆盖范围扩大后「去重：跳过 N 条」成为常态（run_id=97 首个全量批：不达标 31＝新发 11＋跳过 20；「AI分析 38 条」＝新发 19＋跳过 19；达标 41−38＝3 行 `[AI]` 失败），汇报写「新发 X 条、去重跳过 Y 条（含 `[DEDUP-CONTENT]` 内容指纹去重与 `[SKIP-STATUS]` 已交付状态跳过）」，对账式为：`不达标总数 = [COMMENT OK] + [COMMENT FAIL] + issues_hash去重跳过 + [DEDUP-CONTENT] + [SKIP-STATUS]`，三个主对账式对不上再读脚本。日志有 `[SKIP]` 行时再核第四式：`总数 = 共获取条数 − 获取详情失败条数`（2026-12-17 run_id=101：69 = 79 − 10，被跳过的不进任何一对账式）。PG 的评论总数会合并整改与分析评论，不能直接当作整改条数；报告明细包含去重需求，不能直接当作新增清单。
- **场景**：从日志核对「哪些需求缺 AI 分析」（2026-12-01 实测，run_id=89）。**错误做法**：把 `[AI] dfhis_agent_chat 返回无法解析…` / `[AI ERROR]` 行算给它上面那条需求。**正确做法**：脚本对每条需求依次取详情、评分、存 PG、调 AI 分析，最后才打印 `[n/N] 编号 [OK|FAIL] 分数` 这一行（`analyze_with_dfhis_agent` 第 1033 行、打印在第 1071 行；评分循环第 1774–1878 行，结果行打印在第 1866–1870 行——2026-12-11 行号），所以不带序号的 `[AI]` 失败行属于紧随其后的第一条需求行（`获取详情失败` 行自带 `[n/N]` 和编号、`[PG WARN]` 行自带编号，不受影响）。归属后用两个约束对账：只有 ≥60 分且 PG 无历史分析的需求才会出现 `[AI]` 行；「AI分析：N 条」＝ PG 复用＋本次成功；对不上再读脚本。当次 7 行失败按此归属为 7 条新达标需求（ORIGIN-11829、11828、11826、11825、ORIGIN-11824、11812、11811），与「AI分析：10 条」全为复用吻合；按上一行读会错记到 11830、11827（不足 60 分，本就不调 AI）和已有分析的 11813，并漏报 11828、11811。`[AI]` 行只打印原始响应前 100 字符（`text[:100]`），响应含换行时其后到下一条需求行之间的空行和文字（当次第 22–23 行的 `SQL 真实执行校验：…`）是该响应的尾巴，不是本地动作（技能目录检索不到该字符串、位置紧跟 `[AI]` 行，属推断）。证据：`audit_run_20261201_0903.log` 第 13–41 行；会话 `6f8deda5-5b66-42a0-8480-5d2136262fb3`。

## 注意事项

1. 云效评论 API **不支持 emoji**，评论内容必须纯文本
2. 评分基于云效字段、富文本 HTML/JSONML 段落与内嵌媒体（图片/视频/文档链接）以及确定性规则校验，不依赖外部大模型评分；`audit_items.attachment_count` 保持记录云效独立附件数以兼容历史内容指纹比对
3. 已关闭/已拒绝/已撤销/已作废的诉求会被跳过
4. 脚本运行必须配置 `REQ_AUDIT_PG_PASS`、`REQ_AUDIT_HIS_MCP_TOKEN`（启用 AI 分析时）及 `YUNXIAO_ACCESS_TOKEN`（或 `REQ_AUDIT_ENV_FILE` 指向的 `0600` 文件）
5. PG 操作和邮件发送均需要 SSH 访问 `192.168.1.10`
6. HIS Agent AI 分析直接调用 `192.168.1.10:9020` 的 MCP，无需 DeepSeek API Key
7. 定时任务使用 `--comment` 模式（带去重），不要用 `--force`
8. `--report-only` 从 PG 最新批次读取数据，需先运行过 `--dry-run` 或 `--comment`
9. 出现「AI 分析模块因 MCP API key 过期」时，按「排障：MCP Token 过期」小节处理；重跑可能新增分析评论，须符合当前任务授权，单次执行要求优先
10. `--comment` 通常超过 10 分钟，按「长时运行：后台执行 + 落日志」小节用 `python3 -u` 后台跑，不要前台等超时，也不要接 `tail`
