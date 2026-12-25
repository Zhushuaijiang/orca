# ToDesk 远程终端实战排查模板

以下模板适用于东昉医疗医院现场只读排障场景：无需在客户 Windows 主机安装 SSH、psql、psycopg2 或任何 npm/pip 依赖。优先通过本机 `his-remote-ops` MCP 工具单步调用，无 MCP 时可使用 `todesk_exec.py` 命令行兜底。

---

## 1. 查看远端日志并按关键字过滤

### MCP 方式（推荐）
调用 `todesk_exec_powershell`（默认 `transport="auto"`，有剪贴板同步时无损回传最多 200,000 字符）：

```powershell
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
try {
    Write-Output 'BEGIN 000001 LOG_TAIL'
    Get-Content -LiteralPath 'C:\logs\app.log' -Encoding UTF8 -Tail 300 |
        Select-String -Pattern 'ERROR|Exception' -Context 1,5 |
        ForEach-Object { Write-Output $_.ToString() }
} catch {
    Write-Output ('ERR ' + $_.Exception.Message)
}
Write-Output 'END 000001'
```

> 读取 GBK/ANSI 编码旧日志时，将 `-Encoding UTF8` 换为 `-Encoding Default`。

### CLI 方式（macOS `QRUN` 或跨平台 `clipboard`）

```bash
SKILL_DIR="$HOME/.agents/skills/todesk-remote-terminal"
python3 -I "$SKILL_DIR/scripts/todesk_exec.py" run-clip -m clipboard -w "<设备名>" --stdin <<'PS'
Get-Content -LiteralPath "C:\logs\app.log" -Encoding UTF8 -Tail 300 |
  Select-String -Pattern "ERROR|Exception" -Context 1,5
PS
```

---

## 2. 无损拉取小文件回本机（Base64 + SHA-256 严格校验）

适用于 ≤ 256 KB（硬上限 512 KB）的配置、日志片段、PDF 或报表模板；超大文件仍走 ToDesk 文件传输。

### MCP 方式（首选：`todesk_fetch_file`）

直接调用 `todesk_fetch_file`：
- `remote_path`: `C:\logs\sample_report.pdf`（支持中文路径）
- `local_path`: `/tmp/sample_report.pdf`
- `max_bytes`: `262144`（默认 256 KB，最大 `524288`）
- `text_redact`: `false`（拉取文本配置/日志时可设为 `true` 并传 `env_md_path` 自动脱敏落盘）
- `transport`: `auto`（或 macOS `qrun`；禁止使用 `ocr`）

工具会在远端读取前校验文件体积并拒绝符号链接（`ReparsePoint`）与二次解析敏感路径，单次读入内存 `$bytes` 后直接计算 SHA-256（无二次读盘 TOCTOU）并以 `B64_BEGIN`..`B64_END` 多行 Base64 块回传（不受 4096 列折行截断影响）；本机解码后再次校验字节数与 `SHA-256` 严格一致后原子落盘，并自动阻断 `.pem/.key/.p12/.env/id_rsa/.ssh`、尾点（`.`）、NTFS ADS（`::$DATA`）、UNC（`\\`）与 `..` 路径。

---

## 3. 访问医院内网 HTTP / 前端 `config.json`

避免 PS 5.1 `Invoke-RestMethod` 编码或 JSON 解析坑，统一用 `Invoke-WebRequest -UseBasicParsing` + UTF-8 解码 `RawContentStream`：

```powershell
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
try {
    Write-Output 'BEGIN 000002 HTTP_GET'
    $resp = Invoke-WebRequest -Uri 'http://<内网IP>:<端口>/config.json' -UseBasicParsing -TimeoutSec 10
    Write-Output ('STATUS=' + $resp.StatusCode)
    Write-Output ([Text.Encoding]::UTF8.GetString($resp.RawContentStream.ToArray()))
} catch {
    Write-Output ('ERR ' + $_.Exception.Message)
}
Write-Output 'END 000002'
```

---

## 4. 查询医院内网 SkyWalking（兼容早期 8.x）

说明：
- 早期 SkyWalking 8.x 的 `queryLogs` 常为旧版整型 `serviceId` 接口且无业务应用日志，排查业务异常优先查 `queryBasicTraces(traceState: ERROR)`，再通过 `queryTrace(traceId)` 拉取 Span Logs 与完整异常堆栈。
- 严禁使用 `Invoke-RestMethod` 解析含 `__type` 字段的 GraphQL 响应（Windows PowerShell 5.1 会抛 `MissingMethodException`），统一用 `Invoke-WebRequest -UseBasicParsing` + `RawContentStream` UTF-8 解码 + `ConvertFrom-Json`。

### MCP 方式（首选：`todesk_skywalking_query`）

1. **列出服务**：
   - `action`: `"list_services"`
   - `skywalking_url`: `"http://<SkyWalking主机>:28080"`（若 `<医院环境信息>.md` 中含 `skywalking` 行，也可只传 `env_md_path` 自动解析）
   - `service_keyword`: `"sapi"`
2. **查询报错链路**：
   - `action`: `"error_traces"`
   - `service_keyword`: `"df-sapi"`（或显式传 `service_id`）
   - `minutes_ago`: `60`（或传 `start_time` / `end_time`）
   - `limit`: `10`
3. **拉取单条链路 Span Logs 与异常堆栈**：
   - `action`: `"trace_detail"`
   - `trace_id`: `"<上一步返回的traceId>"`

### 原始 PowerShell 模板（备用）

```powershell
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
$swUrl = 'http://<SkyWalking主机>:28080/graphql'
function Invoke-SW([string]$query, $variables) {
    $json = (@{ query = $query; variables = $variables } | ConvertTo-Json -Depth 10 -Compress)
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $resp = Invoke-WebRequest -Uri $swUrl -Method Post -ContentType 'application/json; charset=utf-8' -Body $bytes -UseBasicParsing -TimeoutSec 20
    return ([Text.Encoding]::UTF8.GetString($resp.RawContentStream.ToArray()) | ConvertFrom-Json)
}
$now = Get-Date
$dur = @{ start = $now.AddHours(-1).ToString('yyyy-MM-dd HHmm'); end = $now.ToString('yyyy-MM-dd HHmm'); step = 'MINUTE' }
$svcs = (Invoke-SW 'query($d: Duration!) { services: getAllServices(duration: $d) { id name } }' @{ d = $dur }).data.services
$svcs | ForEach-Object { Write-Output ($_.id + ' | ' + $_.name) }
```

---

## 5. 只读查 PostgreSQL（Python 3 → Node.js 零依赖自动兜底）

### MCP 方式（首选：`todesk_pg_readonly`）

直接调用 `todesk_pg_readonly(env_md_path="<医院环境信息>.md", sql="SELECT ...", dbname="df_his", sslmode="prefer", max_rows=12)`：
- 远端自动依次探测：`python`（Python 3） → `py -3` → `node`（含 `C:\Program Files\nodejs\node.exe`、`C:\Program Files (x86)\nodejs\node.exe`、`%LOCALAPPDATA%\Programs\nodejs\node.exe`）；
- Python 3 与 Node.js 均使用零依赖原生 PostgreSQL v3 线协议（支持 Trust / Cleartext / MD5 / SCRAM-SHA-256）及 8 字节 `SSLRequest` + TLS 握手升级：
  - `sslmode` 仅接受精确小写 `disable` / `prefer`（默认）/ `require`（省略或 `null` 取 `prefer`，与 CLI `choices` 一致；不读取宿主 `PGSSLMODE`，防本地 `verify-full` 误伤）；
  - **证书边界（对齐 libpq）**：`prefer` 与 `require` 仅加密传输、**不校验证书链或主机名**（适配医院内网 IP + 自签证书只读排障；强校验 `verify-ca`/`verify-full` 为后续预留扩展）；仅非 IP 域名传递 SNI（规避 RFC 6066 IP 字面量告警）；
  - **降级边界**：`require` 下遇到 `N`/EOF/TCP RST/`E`/缺 SSL/TLS 模块一律立即失败不降级；`prefer` 下服务端一旦响应 `S`，TLS 握手失败同样硬失败不回退明文；`prefer` 仅在服务端回 `N`、SSLRequest 阶段 EOF/RST/`E`（按 16s 总预算重连 1 次跳过 SSLRequest）或远端 Python/Node 缺 `ssl`/`tls` 模块（打印 `PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN`）时回退明文；
  - **结构化返回字段**：返回 `sslModeRequested` 与 `tlsEstablished`（`true`/`false`/`null`，由远端头部 `PG_TLS=1/0` 首次值锁定驱动，查表结果区不可覆盖）；`ok: true` 仅代表远端 PowerShell 探针执行至 `END <tag>`，连接/SQL 错误须结合 `terminalText`、`pgErrorCode` 与 `pgErrorHint` 判断；
  - **`no encryption` / `SSL off` 排查**：当服务端因 `hostssl` 返回 `pg_hba.conf ... no encryption`（PG <14 亦涵盖 `SSL off`，中文含全角/半角标点的 `未加密`/`无加密` 与 `无加密的 pg_hba.conf 记录`）时，远端在截断前识别 `M` 字段并独立输出 `PG_HINT=SSL_REQUIRED_NO_ENCRYPTION`（清洗 `\x00` 与全部换行/行分隔符，防 Win32 剪贴板截断与控制行伪造），宿主自动展开 `pgErrorHint`（若同时命中 `PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN`，会直接提示远端运行时缺 SSL/TLS 组件）；
  - **OCR 视窗固有限制**：`raw_output=False` 时 `Out-Chunk`（`m=2`，单行最多 `168` 字符）可能截断极长 `PG_EX:` 尾部（前缀错误码与独立 `PG_HINT=` 仍完整保留）；若查询输出超过 30+ 行并发生滚屏，头部 `PG_TLS=0/1` 可能滑出视窗导致 `tlsEstablished: null`，需要完整回传时请显式传 `transport="clipboard"`；
- 两条分支执行**完全等价**的只读安全门禁：
  1. 本地 `validate_readonly_sql` 单语句白名单（仅允许 `SELECT/WITH/SHOW/EXPLAIN/VALUES`，禁用 `$` dollar-quote 与写/管理函数）；
  2. 会话级 `SET default_transaction_read_only = on`；
  3. 每条 SQL 强制包裹 `BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '8000'; SET LOCAL lock_timeout = '2000'` → 执行查询（限制 `max_rows`）→ `ROLLBACK`；
  4. 密码仅经 `$env:PG_PASS` 内存传递并在 `finally` 中 `ZeroFreeBSTR` + 清理环境变量；
  5. 若远端同时缺少 Python 3 与 Node.js，明确返回 `REMOTE_PG_RUNTIME_NOT_FOUND`。

### 命令行生成独立探针脚本（或 `hospital_env_runner.py pg-query --sslmode prefer`）

```bash
SKILL_DIR="$HOME/.agents/skills/todesk-remote-terminal"
python3 -I -X utf8 "$SKILL_DIR/scripts/build_pg_probe.py" \
  --host 10.0.0.11 --port 5000 --user df_zhushuju --dbname df_his --sslmode prefer \
  --sql "SELECT current_database(), now()" \
  --raw-output --out "$TMPDIR/pg_probe.ps1"
python3 -I "$SKILL_DIR/scripts/pscheck.py" "$TMPDIR/pg_probe.ps1"
```

> **技能更新发布顺序提醒**：Orca 启动后台刷新链会自动升级未手改且匹配 manifest 哈希的技能，因此改动发布时须按 **① 双仓（`dfhis-skills` + `orca/resources/dfhis/todesk-remote-terminal`）同步推送并回读 SHA → ② 发布 `192.168.1.10:18800`（`to-pool`/`promote`/`rebuild-zip` + 双端逐文件 SHA-256 回读）→ ③ 再经 Orca 刷新（或连同 `.orca-dfhis-workflow-pack.json` 哈希一并更新）收敛本机副本** 的顺序执行。

---

## 6. 常见现场故障与 `--utf8-native` / `QRUN` 排障速查

1. **远端调用 `node.exe` / `python.exe` / `curl.exe` 输出中文乱码**：
   - 在 `todesk_exec_powershell` 中开启 `utf8_native: true`（或省略时由服务端自动检测关键字开启），CLI 中加 `--utf8-native`，确保同时设置 `[Console]::OutputEncoding = [Text.Encoding]::UTF8` 与 `$OutputEncoding = [Text.Encoding]::UTF8`。
2. **`transport="auto"` 回退到了 `ocr`（`fallback_from="clipboard"`）**：
   - 说明 ToDesk 当前未开启双向剪贴板同步，可在远端终端手动执行 `echo ok | clip` 验证本机粘贴板是否立刻收到 `ok`。
3. **macOS 上 `Cmd+V` 粘贴无反应与 `QRUN` 边界**：
   - 部分 macOS ToDesk 版本会过滤外部合成键盘事件，按 [SKILL.md](../SKILL.md) 配置一次性 `QRUN` 按钮后，对**无密排查与文件拉取**（`todesk_exec_powershell`、`todesk_skywalking_query`、`todesk_fetch_file`）传 `transport: "qrun"` 即可绕开；若 `QRUN` 按钮不在默认偏移 `(62, 16)`，调整 `btn_x` / `btn_y` 参数。
   - 携密工具（`todesk_loki_query`、`todesk_pg_readonly`、`todesk_nacos_get`）及 `todesk_cleanup` 明确禁用 `qrun`，统一使用 `auto` / `clipboard` / `ocr`。
4. **Windows 重定向管道终端（`[Console]::IsInputRedirected -eq $true`）下携密或清屏异常**：
   - `todesk_exec.py` Step 1 已自动按 `[Console]::IsInputRedirected` 分流（重定向管道走 `[Console]::In.ReadLine()` + `ConvertTo-SecureString` + 三重清屏 + `[Console]::Out.Flush()`，真控制台保持 `Read-Host -AsSecureString`），所有内建脚本与模板均将 `Clear-Host` 包裹在 `try { Clear-Host } catch {}` 中。自定义脚本若需清屏也务必写 `try { Clear-Host } catch {}`。
   - 若返回 `stage="secret_handshake_timeout"`（`SECRET_PROMPT_NOT_READY`），说明远端终端未回显 `TD_SEC_READY_<nonce>`（常见于卡死/未就绪/被占用），程序已 Fail-Closed 阻断 Step 2 密文粘贴；先用 `todesk_exec_powershell(passive_capture_only=true)` 检查终端状态。
5. **命中内嵌断连弹窗（`stage="session_disconnected"` / `TODESK_SESSION_DISCONNECTED`）**：
   - `todesk_status` 与全部执行/回读路径会自动识别终端窗口内的「安全提示：连接已断开 / 确定」模态框并立即 Fail-Closed 阻止盲投命令或密文。
   - **清理方式**：调用 **`todesk_dismiss_disconnect_dialog(window_id=<wid>)`**（严禁用 `desktop-cua` 点击远程终端窗）；若后台单击后弹窗仍在且返回 `stage="dismiss_verification_failed"`，按 `actionHint` 显式传 `backend="foreground"` 再执行一次；若点击后复核 OCR 失败则返回 `stage="dismiss_verification_unverifiable"`（`DISMISS_POST_OCR_FAILED`，Fail-Closed 不循环点击，先被动截屏确认窗口状态）；清理完毕后再由 `desktop-cua` 在 ToDesk 主窗重新打开该设备的远程终端。
6. **返回 `stage="delivery_no_effect"` / `stage="delivery_unverifiable"`（防假阳性与防重放）**：
   - `delivery_no_effect`（`DELIVERY_NO_EFFECT`）：表示二次确认前后终端规范化 OCR 完全零变化且无执行标记（常见于 macOS 非前台窗口吞键）。`backend="auto"` 下仅非携密单块会在确认零注入后自动降级前台一次；若在携密 Step 3 或显式 `backend="cua_background"` 下出现，改传 `backend="foreground"` 重试即可（不会误报 `ok:true`）。
   - `delivery_unverifiable`（`DELIVERY_UNVERIFIABLE`）：表示出现半截残影、清屏命令 `pre==post`、OCR 失败或驱动超时，按防重放铁律**严禁自动重放**；先调用 `todesk_exec_powershell(passive_capture_only=true)` 确认现场结果再决定是否手动重跑。
7. **`todesk_status` 报 `reason="window_in_other_space_or_minimized"`**：
   - 说明存在合法 ToDesk 远程终端窗但位于其它 macOS 桌面 Space 或已最小化，窗口信息见 `offScreenTerminalWindows[]`。切回对应桌面空间或取消最小化后再调 `todesk_status` 确认 `ready=true`。
8. **超长脚本分块投递与 `__td_ck` 残留清理**：
   - 单行包装超过 `1,200` 字符的探针（如 `todesk_pg_readonly`、`todesk_loki_query`、`cred_cleanup.ps1`）会自动分块存入 `$global:__td_ck[i]`（每块 `<= 760` 字符）并在末块核验块数/长度/SHA-256 后纯 `Remove-Variable` 清理。若中途断连或前台失焦返回 `CHUNK_DELIVERY_INTERRUPTED`，恢复连接后执行一次 `todesk_cleanup` 即可彻底清空残留 `$global:__td_*` 并核验 `LEFT=0`。
