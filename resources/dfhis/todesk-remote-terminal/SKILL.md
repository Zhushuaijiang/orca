---
name: todesk-remote-terminal
description: 跨平台（macOS + Windows）通过已连接的 ToDesk 远程终端安全、极速操作任意医院现场 Windows PowerShell。跨平台静默口径严格区分：macOS 支持 `cua-driver` 后台零鼠标零焦点真静默模式（支持 2~3 终端真并行，两级锁 `window_lock(wid)` → `desktop_ops_lock`）；Windows 端目前统一回退前台短暂借用+自动还原模式（暂未实现全程 0 抢焦点真静默）。支持无损双向剪贴板回传（含 macOS 可选 QRUN 快捷按钮绕过键盘拦截）与原生 OS OCR 自动降级兜底；内置零依赖本机 stdio MCP 服务 `his-remote-ops`（v2.2.0，Orca 启动自动注册，多线程并发，提供 `todesk_status`、`todesk_loki_query`、`todesk_pg_readonly`、`todesk_nacos_get`、`todesk_skywalking_query`、`todesk_fetch_file`、`todesk_exec_powershell`、`todesk_cleanup`、`todesk_dismiss_disconnect_dialog` 9 个高层工具）与命令行兜底脚本。适用于东昉医疗医院现场无 SSH/k8s/VPN 直连、仅提供 ToDesk 远控终端与 `<医院环境信息>.md` 时拉取 Loki/Nacos/SkyWalking 8.x、无 psql 环境只读查 PostgreSQL（Python 3 → Node.js 双运行时兜底，支持 SSLRequest/TLS 与 `sslmode=disable|prefer|require`）、无损拉取小文件、安全执行自定义 PowerShell、清理终端内嵌「连接已断开」模态框，以及排查 WorkBuddy/Qoder 等外部客户端未走 MCP 自写脚本抢焦点问题。触发词：ToDesk、todesk、操作 todesk、远程桌面终端、远控终端、现场终端取证、远程 PowerShell、his-remote-ops、QRUN、SkyWalking、todesk_fetch_file、todesk_dismiss_disconnect_dialog、cua_background、抢焦点、后台静默、WorkBuddy、td_cmd.py、sslmode、no encryption。
---

# ToDesk 远程终端通用操作指南（macOS 后台真静默并行 + Windows 前台自动还原 + 跨平台 MCP 首选）

当东昉医疗医院现场无 SSH、kubectl 或数据库直连，仅提供本机桌面上已打开的 **ToDesk「远程终端」** 与一份 **`<医院环境信息>.md`** 时，**严禁在远程桌面里点图形界面或手敲长命令**。

---

## 1. 首选方式：直接调用本机 `his-remote-ops` MCP 工具（零脚本、文本直出）

Orca 启动时已自动将 `his-remote-ops` MCP 注册到所有智能体（零第三方依赖、单进程多线程并发；**macOS** 在 `cua-driver` 就绪时默认走 **0 鼠标 / 0 焦点真静默后台模式** 并支持 **2~3 个远程终端窗真并行**，**Windows** 目前 `backend="auto"` 统一回退**前台短暂借用 + 自动还原模式**、暂未实现全程 0 抢焦点真静默；同时支持 **200 KB 无损双向剪贴板回传** 与 **macOS Apple Vision / Windows WinRT 原生 OCR**；医院密码全程锁在本机内存、永不进入 `cua-driver` RPC 且所有输出自动脱敏；前台模式下自动还原鼠标坐标、前台应用与原剪贴板）。

所有 9 个 MCP 工具均支持可选公共参数：
- `window_id`（`integer`）：精确锁定单个合法远程终端窗（取自 `todesk_status.terminalWindows[].windowId`）。显式传入 `window_id` 或 `window_title` 未命中合法终端窗时**立即 Fail-Closed 拒执行**，绝不静默回退到其它窗口。
- `backend`（`"auto" | "cua_background" | "foreground"`，默认 `"auto"`）：控制投递后端，返回体统一携带 `backend_used`、`window_id` 及 `backend_reason` / `fallback_reason`。

| MCP 工具名 | 适用场景与核心参数 |
| :--- | :--- |
| `todesk_status` | **开工必调（零点击只读）**：检查屏幕录制/辅助功能权限、锁屏状态，返回仅含合法终端窗的 `terminalWindows`（每项含 `windowId`/`pid`/`title`/`axMain`/`width`/`height`/`connected`/`disconnectedDialogDetected`，自动识别内嵌断连弹窗并排除出可投递候选；支持可选 `check_session_health` 参数）、跨 Space/最小化离屏终端窗 `offScreenTerminalWindows`（在屏为空但离屏非空时明确返回 `reason="window_in_other_space_or_minimized"`）及 `cuaBackground`；可传 `env_md_path` 脱敏校验医院环境表并自动注册进本进程内存脱敏集。 |
| `todesk_loki_query` | **一键查 Loki 日志**：传 `env_md_path` + `logql`（如 `{app="df-sapi"} \|= "yiDongHl"`，原生支持中文关键字）+ `minutes_ago` 或 `start_time`/`end_time`，自动去 CRI 前缀并返回文本日志；可选 `window_id`、`backend`、`transport`（后台 OCR 自动设 `raw_output=False` 适配屏宽防滚屏截断）。 |
| `todesk_pg_readonly` | **一键只读查 PostgreSQL（Python 3 → Node.js 双运行时兜底）**：无需 `psql`/`psycopg2`/`npm`，远端自动依次探测 `python` → `py -3` → `node`（含常见 Windows 安装目录）；均支持 Trust/Cleartext/MD5/SCRAM-SHA-256 及 PostgreSQL `SSLRequest` + TLS 升级（`sslmode=disable\|prefer\|require`，默认 `prefer`，不读宿主 `PGSSLMODE`；对齐 libpq，`prefer`/`require` 仅加密传输、不校验证书；遇 `no encryption` 自动输出 `PG_HINT` 并返回 `sslModeRequested`/`tlsEstablished`/`pgErrorCode`/`pgErrorHint`；`ok: true` 仅代表探针执行至 `END`）。强制单语句白名单 + `BEGIN TRANSACTION READ ONLY` + `statement_timeout=8s` + `ROLLBACK`，每次调用注入唯一 `run_tag`；可选 `window_id`、`backend`、`transport`。 |
| `todesk_nacos_get` | **一键查 Nacos 配置**：传 `env_md_path`（可选 `data_id`、`namespace`、`grep_pattern`、`window_id`、`backend`、`transport`），远端输出前自动将 `password/secret/token/key` 行掩码为 `***REDACTED***`。 |
| `todesk_skywalking_query` | **一键查 SkyWalking 8.x 链路**：传 `action`（`list_services` / `error_traces` / `trace_detail`）+ `skywalking_url`（或从 `env_md_path` 自动解析），可选 `service_keyword`、`service_id`、`trace_id`、`minutes_ago`、`window_id`、`backend`、`transport`；严格用 `Invoke-WebRequest -UseBasicParsing` + UTF-8 `RawContentStream` 规避 PS 5.1 `Invoke-RestMethod` 解析 `__type` 抛 `MissingMethodException` 的坑。 |
| `todesk_fetch_file` | **无损拉取远端小文件**：经剪贴板无损通道按多行 Base64 块（`B64_BEGIN`..`B64_END`）拉取 `remote_path` 并写入 `local_path`，远端对单次读入内存的 `$bytes` 直接算 SHA-256（无二次读盘 TOCTOU）并与本机严格比对；默认上限 `max_bytes=262144`（256 KB，硬上限 `524288` / 512 KB），拒绝私钥/凭据敏感路径、尾点（`.`）、NTFS ADS（`::$DATA`）、UNC/设备路径、`..` 与符号链接（ReparsePoint），可选 `text_redact=true` 结合进程脱敏缓存落盘。**`backend="auto"` 自动路由到 `foreground`（显式 `backend="cua_background"` 立即报错防降级 OCR）**。 |
| `todesk_exec_powershell` | **万能兜底逃生舱**：传纯 ASCII PowerShell 5.1 `script`（经 `pscheck.py` 门禁，单行超 `1200` 字符自动安全分块投递），支持 `window_id`、`backend`、`transport`（`auto`/`clipboard`/`qrun`/`ocr`）、`utf8_native`（调用 `node`/`python`/`curl` 时自动开启 UTF-8 防 GBK 乱码）、`max_chars`（默认 `200000`）；或设 `passive_capture_only=true` 零点击被动重截。 |
| `todesk_cleanup` | **收尾必调**：任务结束或交接前清理远端交互父会话中的 `$global:loki*`、`$global:nacos*`、`$global:pg*`、`$global:sec*` 及分块/握手临时变量 `$global:__td_*` 并确认 `LEFT=0`（支持 `window_id`/`backend`，注入唯一 `run_tag`，仅支持 `auto`/`clipboard`/`ocr`，禁止 `qrun`）。 |
| `todesk_dismiss_disconnect_dialog` | **专职清理终端内嵌断连弹窗**：当 `todesk_status` 或执行工具返回 `stage="session_disconnected"`（`TODESK_SESSION_DISCONNECTED`）时调用，对目标远程终端窗内嵌的「安全提示：连接已断开 / 确定」模态框做预检 + 持锁最新帧 TOCTOU 二次核验，未见弹窗或坐标漂移则 0 点击 Fail-Closed 退出，确认后最多单击「确定」一次并复核消除（复核 OCR 失败亦 Fail-Closed 返 `dismiss_verification_unverifiable` / `DISMISS_POST_OCR_FAILED` 不循环点击）；严禁借 `desktop-cua` 触碰远程终端窗（`desktop-cua` 仅管 ToDesk 主窗与独立外围弹窗）。 |

---

## 2. 后台无感模式、多终端并发与 200KB 无损剪贴板显式用法

### 2.1 `backend` 与 `transport` 路由矩阵（投递与回读解耦）

| 场景 / 参数组合 | 实际执行策略 | 适用场景 |
| :--- | :--- | :--- |
| `backend="auto"`（默认）+ `transport="auto"` / `"ocr"`（macOS 且 `cua-driver` 就绪） | **`cua_background` + 后台原生 Vision OCR**（`transport_used="ocr"`, `backend_used="cua_background"`）：因 macOS ToDesk 非前台 Qt 窗会静默吞掉 `direct_type` 字符，默认关闭后台 `direct_type`（仅显式 `HIS_TODESK_ALLOW_BG_DIRECT_TYPE=1` 开启），统一走 Base64+SHA-256 封装（单行 `>1200` 字符自动安全分块，每数据块 `<=760` 字符、末块三重校验且纯 `Remove-Variable` 清理）+ `pbcopy` + 后台 `Cmd+V` + `finally` 立即还原剪贴板；投递前后做规范化 OCR 基线比对与三优先级效果核验（消灭假阳性 `ok:true`；仅零注入实证且满足安全条件时 `auto` 才降级前台一次）。 | **日常高频查询与多院并行排障（0 鼠标、0 抢焦点）**。 |
| `transport="clipboard"` + `backend="auto"` 或 `"foreground"` | **强制 200 KB 无损双向剪贴板回传**（`backend_used="foreground"`, `backend_reason="clipboard_return_requires_foreground"`）：不截断屏宽、零 OCR 错字；需开启 ToDesk 双向剪贴板同步。注意：显式传 `backend="cua_background"` + `transport="clipboard"`（或 `todesk_fetch_file`）会直接 Fail-Fast 报错，绝不降级 OCR。 | **需要完整大日志、长堆栈、大表查询（最高 200,000 字符）或 `todesk_fetch_file` 无损拉文件时显式传入 `transport="clipboard"`**。 |
| `transport="qrun"` + `backend="auto"` / `"foreground"` | 前台按 `QRUN` 按钮触发 + 无损剪贴板回传（`backend_reason="qrun_clipboard_return_requires_foreground"`）。仅显式传 `backend="cua_background"` + `transport="qrun"` 时走后台换算像素坐标点击底栏第 1 位 `QRUN`（0 鼠标 0 焦点）；携密与 `todesk_cleanup` 均硬阻断 `qrun`。 | macOS 绕过键盘拦截（仅无密只读排查与文件拉取）。 |
| Windows 主机 / `cua-driver` 未就绪 / 后台发送回车前明确拒收 | `backend="auto"` 无缝回退 `foreground`（`fallback_reason` 如实标注）；若已发出 `return`（`unverifiable`），**绝不重放命令**，仅后台被动截窗读回。 | 跨平台 100% 兼容与防重复写操作。 |

### 2.2 多终端真并行（2~3 终端同时跑，零串窗）

- **单进程多线程 MCP**：`mcp_server.py` 的 `serve_stdio()` 内置 `ThreadPoolExecutor(max_workers=4)` 与单帧原子 `stdout` 写锁，`tools/call` 并发派发，stdin EOF 时优雅 `shutdown(wait=True)` 确保所有在途任务完成 `finally` 剪贴板还原与锁释放。
- **两级严格全序锁**：外层按窗口持有 `~/.cache/his-todesk-win-<wid>.lock`（默认超时 `90s`，不同 `window_id` 互不阻塞），内层仅在输入投递与剪贴板恢复临界区持有与 `desktop-cua` 共享的 `~/.cache/his-desktop-ops.lock`（`his-remote-ops` 默认超时 `65s`，覆盖最坏分块携密与剪贴板通道耗时；`desktop-cua` 保持 `30s`）；发完回车（macOS 后台与前台 OCR 均立即释锁）立刻释放 `desktop_ops_lock`，随后 5~30s 远端执行等待与按 `window_id` 截窗 OCR 完全并发执行，实现 2~3 个医院终端窗真并行且与 `desktop-cua` 零串窗。
- **并发调用方式**：先调一次 `todesk_status` 读取 `terminalWindows` 拿到各医院窗的精确 `windowId`，随后并行发起多路带不同 `window_id` 的工具调用即可。

### 2.3 携密安全、重定向管道兼容与录制门禁（Fail-Closed）

- **重定向管道终端自适配 + 显式哨兵握手（v2.1.0）**：ToDesk 远程终端在部分 Windows 主机以重定向管道启动 `powershell.exe`，`Read-Host -AsSecureString` 会永久死锁且 `Clear-Host` 抛异常。Step 1 封装脚本自动按 `[Console]::IsInputRedirected` 分流——真控制台保持 `Read-Host -AsSecureString`（+ 空密文抛 `TD_SEC_EMPTY_INPUT`），重定向管道走 `[Console]::In.ReadLine()` → `ConvertTo-SecureString -AsPlainText -Force` → 立即清理 `$__td_p` → 三重清屏（`try{Clear-Host}catch{}` + 80 换行滚出视口 + ANSI `[2J[H[3J`）并 `Flush()`；且全程使用唯一 OCR 安全哨兵 `TD_SEC_READY_<nonce>` / `TD_SEC_LOADED_<nonce>` 握手门禁，未观测到就绪哨兵或检出断连即 Fail-Closed 中止、绝不盲贴 Step 2 密文；命中 `TD_SEC_LOADED_<nonce>` 后立即刷新 Step 3 专属基线，杜绝 Step 3 被吞时的假阳性。
- **携密永不进 `cua-driver` RPC + 进程级内存/OCR 模糊脱敏**：`todesk_loki_query`、`todesk_pg_readonly`、`todesk_nacos_get`、`run-ps --secret-env` 严禁走 `type_text` 或 `qrun`；Step 2 局部 `try/finally` 立即用 `b' '` 覆写剪贴板；携密路径即使 OCR 失败也无条件删除全部临时 PNG 且禁返 `debugScreenshotPath`；`mcp_server.py` 维护线程安全零落盘 `ProcessSecretRegistry`（自动过滤 `None`/`null`/`无` 等占位词，配合零 ReDoS OCR 近似字形模糊正则与高频系统词/6–7 位 TitleCase 防误杀门禁），统一覆盖未传 `env_md_path` 的 `passive_capture_only`、`cleanup`、`fetch_file(text_redact=True)` 及所有异常输出。
- **全局录制 Fail-Closed**：携密路径进入 `cua_background` 前必查 `cua-driver call get_recording_state`（3s 超时）；若 `recording`/`enabled`/`video_active` 任一为 `true`，直接阻断报错 `RECORDING_ACTIVE_SECRET_BLOCKED`（提示先执行 `cua-driver recording stop`）；若无法确认录制状态，`backend="auto"` 自动 fail-closed 回退 `foreground`。

### 2.4 跨平台静默边界与外部客户端抢焦点排障（2026-12-07 实证）

- **跨平台能力边界（对外教程与回复严禁混写）**：
  - **macOS**：`cua-driver` 就绪时默认走 `cua_background` + 后台原生 Vision OCR，实现**全程 0 鼠标、0 抢焦点真静默**与 2～3 终端真并行（仅显式 `transport="clipboard"` 或 `todesk_fetch_file` 因 ToDesk 未激活窗不回传远端剪贴板而按需切前台并自动还原）。
  - **Windows**：目前 `backend="auto"` **统一回退 `foreground`**，**暂未实现全程 0 抢焦点真静默**。走官方 `his-remote-ops` MCP 可获跨进程互斥锁、脱敏及执行后自动还原原前台应用/鼠标/剪贴板，但发命令投递的 1～2 秒仍会短暂借用前台，期间并行切往钉钉等应用打字或复制仍可能冲突。向同事说明或制作教程时必须明确标注 macOS / Windows 差异。
- **外部客户端（WorkBuddy / Qoder / CodeBuddy / Cursor 等）持续抢焦点排查与纠偏**：
  - **典型特征**：联机排查期间窗口被反复抢占、与钉钉等应用互相打架，对话或终端中出现 Agent 绕过 MCP 自写临时脚本（如 `td_cmd.py`、手工 `GetForegroundWindow` 切窗 + 固定 sleep 粘贴）并循环重试。
  - **常见根因**：客户端内 `his-remote-ops` / `desktop-cua` 未安装成功、未在「设置 → 连接器（MCP）」点击「信任并启用」、安装后未彻底重启，或工作目录残留旧临时脚本导致模型沿用脚本路径。
  - **标准纠偏步骤**：① 核对客户端 MCP 配置中 `his-remote-ops` 与 `desktop-cua` 均为已启用状态并彻底重启客户端（独立部署脚本见文末）；② 新开对话先调一次 `todesk_status` 验证官方工具可达且返回合法 `terminalWindows`；③ 删除残留的临时切窗脚本（如 `td_cmd.py`），明确指令直接调用 `his-remote-ops` 工具、禁止自写脚本抢前台；Windows 用户同步告知投递瞬间短暂借用前台的边界。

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
python3 -I "$SKILL_DIR/scripts/register_mcp.py" --selftest
```

> **无 Orca 跨平台独立部署（支持 WorkBuddy / WorkBuddy AI / CodeBuddy / Qoder / Cursor 等全 9 端）**：请使用同套一键安装脚本 `~/.agents/skills/desktop-computer-use/scripts/install-his-mcp.{sh,ps1}`（支持 Windows 免单装 Python、`cua-driver` 内外网 MIT 镜像安装、`CUA_DRIVER_BIN` / `CUA_DRIVER_PATH` 及 Windows `%LOCALAPPDATA%\cua-driver\bin\cua-driver.exe` 统一自动探测，以及 Windows Git Bash 自动转交 PowerShell），内外网一键命令与运维托管指引见 `../desktop-computer-use/references/team-standalone-deploy.md`。
