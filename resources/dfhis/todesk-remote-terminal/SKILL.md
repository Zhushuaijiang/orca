---
name: todesk-remote-terminal
description: 跨平台（macOS + Windows）通过已连接的 ToDesk 远程终端安全、极速操作任意医院现场 Windows PowerShell 并自动回传原生 OCR 纯文本。内置零依赖本机 stdio MCP 服务 `his-remote-ops`（Orca 启动自动注册，提供 `todesk_status`、`todesk_loki_query`、`todesk_pg_readonly`、`todesk_nacos_get`、`todesk_exec_powershell`、`todesk_cleanup` 6 个高层工具）与命令行兜底脚本。用于医院现场无 SSH/k8s/VPN 直连、仅提供 ToDesk 远控终端与 `<医院环境信息>.md` 时拉取 Loki/Nacos、无 psql 环境只读查 PostgreSQL、排查生产故障或安全执行自定义 PowerShell。触发词：ToDesk、todesk、操作 todesk、远程桌面终端、远控终端、现场终端取证、远程 PowerShell、his-remote-ops。
---

# ToDesk 远程终端通用操作指南（MCP 首选 + 跨平台 CLI 兜底）

当医院现场无 SSH、kubectl 或数据库直连，仅提供本机桌面上已打开的 **ToDesk「远程终端」** 与一份 **`<医院环境信息>.md`** 时，**严禁在远程桌面里点图形界面或手敲长命令**。

---

## 1. 首选方式：直接调用本机 `his-remote-ops` MCP 工具（零脚本、文本直出）

Orca 启动时已自动将 `his-remote-ops` MCP 注册到所有智能体（macOS 走 Apple Vision 原生 OCR，Windows 走系统内置 WinRT OCR，医院密码全程锁在本机内存且输出自动脱敏，无需模型具备识图能力）。

| MCP 工具名 | 适用场景与核心参数 |
| :--- | :--- |
| `todesk_status` | **开工必调（零点击只读）**：检查屏幕录制权限、锁屏状态、自动辨析真终端窗与 `[别名]的终端` 管理列表窗，并可传 `env_md_path` 脱敏校验医院环境表解析结果。 |
| `todesk_loki_query` | **一键查 Loki 日志**：传 `env_md_path` + `logql`（如 `{app="df-sapi"} \|= "yiDongHl"`，原生支持中文关键字）+ `minutes_ago` 或 `start_time`/`end_time`，自动去 CRI 前缀并返回纯文本日志。 |
| `todesk_pg_readonly` | **一键只读查 PostgreSQL**：远端仅需 Python 3（无需 `psql`/`psycopg2`），兼容 Cleartext/MD5/SCRAM-SHA-256，强制 `SELECT` + `BEGIN READ ONLY ... ROLLBACK`，传 `env_md_path` + `sql` 返回结构化结果。 |
| `todesk_nacos_get` | **一键查 Nacos 配置**：传 `env_md_path`（可选 `data_id`、`namespace`、`grep_pattern`），远端打印前自动将 `password/secret/token` 行掩码为 `***REDACTED***`。 |
| `todesk_exec_powershell` | **万能兜底逃生舱**：传任意纯 ASCII PowerShell 5.1 `script`（自动经 `pscheck.py` 语法门禁、>2KB 自动 Deflate 压缩防 ConPTY 截断、等待 `END` 标记并 OCR 回传）；或设 `passive_capture_only=true` 做零点击被动重截。 |
| `todesk_cleanup` | **收尾必调**：任务结束或交接前清理远端会话中的 `$global:loki*`、`$global:nacos*`、`$global:pg*`、`$global:sec*` 变量并确认 `LEFT=0`。 |

---

## 2. 安全与操作红线（Mac / Windows 通用）

1. **共用桌面焦点纪律**：
   - 执行点击粘贴前必须先调 `todesk_status` 确认 `ready=true`，并提醒用户执行期间（约 5 秒）勿移动鼠标切走焦点。
   - 若返回 `WARN_FOCUS_LOST_DURING_WAIT`，严禁盲目重发写命令，先用 `todesk_exec_powershell(passive_capture_only=true)` 被动读取当前终端画面。
2. **凭据零泄漏（配合 `agent-credential-safety`）**：
   - 严禁把 `<医院环境信息>.md` 里的明文密码贴进对话、写入 `.ps1` 文件或拼上命令行参数；统一传 `env_md_path` 交由本机工具在内存内注入。
3. **Loki 查询防网关 504 超时**：
   - 优先按明确微服务流查询（如 `{app="df-sapi"}`、`{app="df-oapi"}`）；查高吞吐网关 `{app="his-gateway"}` 或宽泛流时，时间窗控制在 `1 ~ 15` 分钟内。
4. **自定义 PowerShell 5.1 铁律（用 `todesk_exec_powershell` 时）**：
   - **严禁裸 `exit`**（会直接关掉现场运维人员的远程终端窗口）；统一用 `try { ... } catch { ... }` 收尾打印 `END <tag>`。
   - **严禁覆盖自动变量**（`$matches`、`$args`、`$input`、`$error`、`$pwd`、`$pid`、`$home`、`$host`）。
   - 调用原生 `python` 时外层临时设 `$ErrorActionPreference = 'Continue'` 且不要接 `2>&1`，避免 PS 5.1 把 stderr 包装成终止异常。

---

## 3. 命令行兜底入口（无 MCP 环境时使用）

技能脚本位于 `~/.agents/skills/todesk-remote-terminal/scripts/`（Windows 为 `%USERPROFILE%\.agents\skills\todesk-remote-terminal\scripts\`）：

```bash
SKILL_DIR="$HOME/.agents/skills/todesk-remote-terminal"

# 1. 脱敏检查医院环境 .md 解析结果 + ToDesk 窗口预检
python3 -I "$SKILL_DIR/scripts/hospital_env_runner.py" inspect --env-md "<医院环境信息.md>"
python3 -I "$SKILL_DIR/scripts/todesk_exec.py" preflight

# 2. 一键初始化 Loki / Nacos 或执行只读 PG 查询
python3 -I "$SKILL_DIR/scripts/hospital_env_runner.py" loki-init --env-md "<医院环境信息.md>" --output-prefix "$TMPDIR/loki_init" --activate --auto-window
python3 -I "$SKILL_DIR/scripts/hospital_env_runner.py" pg-query --env-md "<医院环境信息.md>" --output-prefix "$TMPDIR/pg_q1" --sql "SELECT current_database()" --activate --auto-window

# 3. 本机原生 OCR 识别截图文字 & 离线全量自检
python3 -I "$SKILL_DIR/scripts/native_ocr.py" recognize "$TMPDIR/pg_q1_term_big.png"
python3 -I "$SKILL_DIR/scripts/mcp_server.py" --selftest
```
