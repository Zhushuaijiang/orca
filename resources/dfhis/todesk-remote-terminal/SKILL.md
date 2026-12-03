---
name: todesk-remote-terminal
description: 跨平台（macOS + Windows）通过已连接的 ToDesk 远程终端安全、极速操作任意医院现场 Windows PowerShell，支持无损双向剪贴板回传（含 macOS 可选 QRUN 快捷按钮绕过键盘拦截）与原生 OS OCR 自动降级兜底。内置零依赖本机 stdio MCP 服务 `his-remote-ops`（Orca 启动自动注册，提供 `todesk_status`、`todesk_loki_query`、`todesk_pg_readonly`、`todesk_nacos_get`、`todesk_skywalking_query`、`todesk_fetch_file`、`todesk_exec_powershell`、`todesk_cleanup` 8 个高层工具）与命令行兜底脚本。适用于东昉医疗医院现场无 SSH/k8s/VPN 直连、仅提供 ToDesk 远控终端与 `<医院环境信息>.md` 时拉取 Loki/Nacos/SkyWalking 8.x、无 psql 环境只读查 PostgreSQL（Python 3 → Node.js 双运行时兜底）、无损拉取小文件或安全执行自定义 PowerShell。触发词：ToDesk、todesk、操作 todesk、远程桌面终端、远控终端、现场终端取证、远程 PowerShell、his-remote-ops、QRUN、SkyWalking、todesk_fetch_file。
---

# ToDesk 远程终端通用操作指南（双通道无损回传 + 跨平台 MCP 首选）

当东昉医疗医院现场无 SSH、kubectl 或数据库直连，仅提供本机桌面上已打开的 **ToDesk「远程终端」** 与一份 **`<医院环境信息>.md`** 时，**严禁在远程桌面里点图形界面或手敲长命令**。

---

## 1. 首选方式：直接调用本机 `his-remote-ops` MCP 工具（零脚本、文本直出）

Orca 启动时已自动将 `his-remote-ops` MCP 注册到所有智能体（零第三方依赖；支持 **无损双向剪贴板回传** 与 **macOS Apple Vision / Windows WinRT 原生 OCR 自动降级兜底**；医院密码全程锁在本机内存且所有通道输出自动脱敏；执行后自动还原鼠标坐标、前台应用与原剪贴板）。

| MCP 工具名 | 适用场景与核心参数 |
| :--- | :--- |
| `todesk_status` | **开工必调（零点击只读）**：检查屏幕录制/辅助功能权限、锁屏状态，在 macOS 上结合 `AXActivationPoint` 与 `AXMain` 精准区分真实远程终端窗、伴生管理窗 `[别名]的终端` 与远程桌面 GUI 窗口；可传 `env_md_path` 脱敏校验医院环境表（含 Loki/Nacos/PostgreSQL/SkyWalking）。 |
| `todesk_loki_query` | **一键查 Loki 日志**：传 `env_md_path` + `logql`（如 `{app="df-sapi"} \|= "yiDongHl"`，原生支持中文关键字）+ `minutes_ago` 或 `start_time`/`end_time`，自动去 CRI 前缀并返回文本日志；可选 `transport`。 |
| `todesk_pg_readonly` | **一键只读查 PostgreSQL（Python 3 → Node.js 双运行时兜底）**：无需 `psql`/`psycopg2`/`npm`，远端自动依次探测 `python` → `py -3` → `node`（含常见 Windows 安装目录）；均支持 Trust/Cleartext/MD5/SCRAM-SHA-256，强制单语句白名单 + `BEGIN TRANSACTION READ ONLY` + `statement_timeout=8s` + `ROLLBACK`。 |
| `todesk_nacos_get` | **一键查 Nacos 配置**：传 `env_md_path`（可选 `data_id`、`namespace`、`grep_pattern`、`transport`），远端输出前自动将 `password/secret/token/key` 行掩码为 `***REDACTED***`。 |
| `todesk_skywalking_query` | **一键查 SkyWalking 8.x 链路**：传 `action`（`list_services` / `error_traces` / `trace_detail`）+ `skywalking_url`（或从 `env_md_path` 自动解析），可选 `service_keyword`、`service_id`、`trace_id`、`minutes_ago`；严格用 `Invoke-WebRequest -UseBasicParsing` + UTF-8 `RawContentStream` 规避 PS 5.1 `Invoke-RestMethod` 解析 `__type` 抛 `MissingMethodException` 的坑。 |
| `todesk_fetch_file` | **无损拉取远端小文件**：经剪贴板无损通道按多行 Base64 块（`B64_BEGIN`..`B64_END`）拉取 `remote_path` 并写入 `local_path`，远端对单次读入内存的 `$bytes` 直接算 SHA-256（无二次读盘 TOCTOU）并与本机严格比对；默认上限 `max_bytes=262144`（256 KB，硬上限 `524288` / 512 KB），拒绝私钥/凭据敏感路径、尾点（`.`）、NTFS ADS（`::$DATA`）、UNC/设备路径、`..` 与符号链接（ReparsePoint），可选 `text_redact=true` 文本脱敏落盘。 |
| `todesk_exec_powershell` | **万能兜底逃生舱**：传纯 ASCII PowerShell 5.1 `script`（经 `pscheck.py` 门禁、Base64+Deflate 封装），支持 `transport`（`auto`/`clipboard`/`qrun`/`ocr`）、`utf8_native`（调用 `node`/`python`/`curl` 时自动开启 UTF-8 防 GBK 乱码）、`max_chars`（默认 `200000`）；或设 `passive_capture_only=true` 零点击被动重截。 |
| `todesk_cleanup` | **收尾必调**：任务结束或交接前清理远端交互父会话中的 `$global:loki*`、`$global:nacos*`、`$global:pg*`、`$global:sec*` 变量并确认 `LEFT=0`（仅支持 `auto`/`clipboard`/`ocr`，禁止 `qrun`）。 |

---

## 2. 双通道传输模式与可选 `QRUN` 一次性配置

所有执行型工具均支持可选 `transport` 参数（默认 `auto`），并在返回体中明确标出 `transport_used`：

| `transport` 值 | 适用前提 | 工作机制与优势 |
| :--- | :--- | :--- |
| `auto`（默认） | **零前置配置（macOS + Windows）** | 单次执行同时写入远端剪贴板（带随机边界 `__TDB_<tok>__`/`__TDX_<tok>__`/`__TDE_<tok>__`）与终端输出；双向剪贴板开启时立刻无损返回（`transport_used="clipboard"`，无屏高截断、零 OCR 错字），超时则**不重放命令**直接被动截屏走原生 OCR 兜底（`transport_used="ocr"`, `fallback_from="clipboard"`）。 |
| `clipboard` | 零前置配置，需开启双向剪贴板 | 强制无损剪贴板回传（默认上限 `200000` 字符），适合大日志、完整堆栈与 `todesk_fetch_file`。 |
| `qrun` | macOS + 一次性配置底栏 `QRUN` 按钮（仅限无密只读排查与文件拉取） | 通过 `#TDEXEC:<base64>` 安全前缀 + CoreGraphics 点击底栏第 1 位 `QRUN` 按钮触发（读取后第一时间清空剪贴板），**绕开部分 macOS ToDesk 拦截外部合成键盘事件的问题**。注意：`QRUN` 在独立子进程运行且经 `iex` 执行，因此**禁止用于 `todesk_cleanup`（无法清理父会话 `$global:*`）及所有携密工具（`todesk_loki_query`/`todesk_pg_readonly`/`todesk_nacos_get`/`run-ps --secret-env`，防 PowerShell Event ID 4104 落盘与剪贴板驻留泄露）**。 |
| `ocr` | 零前置配置（无需双向剪贴板） | 传统 `Cmd+V/Ctrl+V` + 截屏 + 原生 OS OCR 通道，完全向后兼容。 |

### macOS 可选 `QRUN` 一次性配置步骤（30 秒完成，永久复用）

```bash
SKILL_DIR="$HOME/.agents/skills/todesk-remote-terminal"

# 生成并自动复制 QRUN 按钮配置串（仅在剪贴板以 #TDEXEC: 开头时才解码执行，防误触）
python3 -I "$SKILL_DIR/scripts/todesk_exec.py" qrun-setup --copy
```

1. 打开任意一个 ToDesk Windows 远程终端，在窗口底栏第 1 个位置新增快捷命令按钮：
   - **名称**：`QRUN`（保持在第 1 位；若有偏移可用 `btn_x` / `btn_y` 微调，默认 `62, 16`）
   - **命令**：粘贴上一步生成的 `powershell -NoProfile -NonInteractive -EncodedCommand ...` 整行
   - 若有「自动回车/立即执行」选项则勾选。
2. 确认当前终端 / Orca 已获 macOS「系统设置 → 隐私与安全性 → 辅助功能」与「屏幕录制」授权，且 ToDesk 已开启剪贴板同步。
3. 未配置 `QRUN` 也完全不影响默认使用：`transport="auto"` 在 macOS/Windows 均开箱即用并自动回退 OCR。

---

## 3. 安全与 PowerShell 5.1 操作红线（Mac / Windows 通用）

1. **现场无感还原与焦点纪律**：
   - 执行前先调 `todesk_status` 确认 `ready=true`（macOS 会自动用 `AXActivationPoint` 排除同名远程桌面 GUI 窗口，并用 `AXMain` 强校验置顶）。
   - 工具在 `finally` 中自动还原原鼠标坐标、原前台应用与原剪贴板内容；若 OCR 模式返回 `WARN_FOCUS_LOST_DURING_WAIT`，严禁盲目重发写命令，先用 `todesk_exec_powershell(passive_capture_only=true)` 被动读屏。
2. **凭据零泄漏（配合 `agent-credential-safety`）**：
   - 严禁把 `<医院环境信息>.md` 里的明文密码贴进对话、写入 `.ps1` 文件或拼上命令行参数；携密工具（`todesk_loki_query`、`todesk_pg_readonly`、`todesk_nacos_get`、`run-ps --secret-env`）统一走控制台 `Read-Host -AsSecureString` 内存注入（**严禁走 `qrun`**），并脱敏所有正常与异常错误输出。
   - `todesk_fetch_file` 严禁用于拉取私钥/凭据文件（内置阻断 `.pem/.key/.p12/.pfx/.env/id_rsa/.ssh` 及尾点 `.`、NTFS ADS `::$DATA`、UNC `\\`、`..`、符号链接 ReparsePoint），文本配置建议传 `text_redact=true`。
3. **Loki 查询防网关 504 超时**：
   - 优先按明确微服务流查询（如 `{app="df-sapi"}`、`{app="df-oapi"}`）；查高吞吐网关 `{app="his-gateway"}` 时时间窗控制在 `1 ~ 15` 分钟内。
4. **自定义 PowerShell 5.1 铁律（用 `todesk_exec_powershell` 时）**：
   - **严禁裸 `exit`**（会直接关掉现场运维人员的远程终端窗口）；统一用 `try { ... } catch { ... }` 收尾打印 `END <tag>`。
   - **严禁覆盖自动变量**（`$matches`、`$args`、`$input`、`$error`、`$pwd`、`$pid`、`$home`、`$host`）。
   - 调用原生 `python`/`node`/`curl` 输出中文时启用 `utf8_native=true`（`todesk_exec_powershell` 缺省会自动检测开启），外层临时设 `$ErrorActionPreference = 'Continue'` 且不要接 `2>&1` 避免 PS 5.1 把 stderr 包装成终止异常。
   - 访问含 `__type` 字段的 GraphQL（如 SkyWalking）禁止用 `Invoke-RestMethod`，统一用 `Invoke-WebRequest -UseBasicParsing` + UTF-8 `RawContentStream` + `ConvertFrom-Json`。

---

## 4. 实战模板与命令行兜底入口

完整排查模板（日志过滤、小文件拉取、内网 HTTP、SkyWalking 8.x、Node.js 零依赖只读查 PostgreSQL、`--utf8-native`）见 [references/recipes.md](./references/recipes.md)。

技能脚本位于 `~/.agents/skills/todesk-remote-terminal/scripts/`（Windows 为 `%USERPROFILE%\.agents\skills\todesk-remote-terminal\scripts\`）：

```bash
SKILL_DIR="$HOME/.agents/skills/todesk-remote-terminal"

# 1. 脱敏检查医院环境 .md 解析结果 + ToDesk 窗口预检（含 AXActivationPoint 检测）
python3 -I "$SKILL_DIR/scripts/hospital_env_runner.py" inspect --env-md "<医院环境信息.md>"
python3 -I "$SKILL_DIR/scripts/todesk_exec.py" preflight

# 2. 生成/复制 macOS QRUN 一次性配置串，并用无损剪贴板通道执行命令（支持 --utf8-native）
python3 -I "$SKILL_DIR/scripts/todesk_exec.py" qrun-setup --copy
python3 -I "$SKILL_DIR/scripts/todesk_exec.py" run-clip -m qrun --utf8-native -w "<设备名>" 'Get-Date'

# 3. 命令行兜底查 PG（自动 Python 3 -> Node.js 兜底）与离线全量自检
python3 -I "$SKILL_DIR/scripts/hospital_env_runner.py" pg-query --env-md "<医院环境信息.md>" --output-prefix "$TMPDIR/pg_q1" --sql "SELECT current_database()" --activate --auto-window
python3 -I "$SKILL_DIR/scripts/todesk_exec.py" selftest
python3 -I "$SKILL_DIR/scripts/mcp_server.py" --selftest
```
