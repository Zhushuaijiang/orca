---
name: todesk-remote-terminal
description: 在 macOS 上通过已连接的 ToDesk 远程桌面窗口或远程终端安全、稳定地脚本化操作现场 Windows PowerShell 终端并截图回读。用于医院现场无 SSH/k8s/VPN 直连、仅提供 ToDesk 远控终端拉取日志（Loki/Grafana/Nacos/客户端日志）、调用内网只读接口、排查生产故障或单笔补传验证时。内置屏幕录制权限预检、窗口与终端坐标校准、PowerShell 5.1 本地语法预检（pscheck.py）、Base64+SHA256 防截断执行器（todesk_exec.py）、环境变量掩码输密与会话凭据清理模板。触发词：ToDesk、todesk、操作 todesk、远程桌面终端、远控终端、现场终端取证、远程 PowerShell。来源 ORIGIN-11824（会话 221e7d54，2026-11-30～12-01 岳西实证）。
---

# ToDesk 远程终端脚本化操作指南（macOS → 现场 Windows PowerShell）

当现场没有 SSH、kubectl 或数据库直连，只提供一台已打开 ToDesk 的远控窗口时，**严禁在远程桌面里点图形界面或手敲长命令**。统一用本技能自带的预检器与执行器，以「本地写 `.ps1` → `pscheck.py` 静态预检 → Base64+SHA256 原子粘贴执行 → 终端区域截图放大回读」闭环操作。

## 1. 快速上手（标准 4 步，2 分钟跑通）

技能脚本目录：`~/.agents/skills/todesk-remote-terminal/scripts`（模板在同级 `templates/`）。

```bash
SKILL_DIR="$HOME/.agents/skills/todesk-remote-terminal"

# 第 1 步：权限与窗口预检（查屏幕录制权限、锁屏状态，自动优选 `[xxx]的终端` 窗口并输出推荐坐标）
python3 -I "$SKILL_DIR/scripts/todesk_exec.py" preflight --preview /private/tmp/todesk_layout.png

# 第 2 步：基于 templates/probe_skeleton.ps1 编写纯 ASCII 探针脚本，跑本地 PS 5.1 语法预检
python3 -I "$SKILL_DIR/scripts/pscheck.py" /private/tmp/probe_01.ps1

# 第 3 步：确认用户当前未操作本机后，激活并原子执行脚本 + 截取终端区域放大图
# （支持 --auto-window 自动锁定独立远程终端窗口并裁掉顶部工具栏，也支持显式 --click-x/--click-y/--rect）
python3 -I "$SKILL_DIR/scripts/todesk_exec.py" run-ps \
  /private/tmp/probe_01.ps1 \
  /private/tmp/probe_01 \
  --activate --auto-window \
  --wait-ms 8000

# 第 4 步：只读查看放大后的终端区域图 /private/tmp/probe_01_term_big.png
# 若尚未打印当前轮次的 `END <HHmmss>`（慢查询仍在跑），用 capture 零按键被动延时重截，严禁重发命令：
python3 -I "$SKILL_DIR/scripts/todesk_exec.py" capture \
  /private/tmp/probe_01_retry --auto-window --wait-ms 5000
```

需要输入密码（Grafana / Nacos / 门户登录）时，**绝不把密码写进脚本或命令行参数**，配合 `templates/auth_init.ps1` 免回显建鉴权头：

```bash
# 1) 先在远端打开掩码输入提示（不回显）：$global:sec = Read-Host -AsSecureString 'InputSecret'
# 2) 在本机子进程内存中注入环境变量，调用 paste-secret 贴入掩码提示符并自动还原剪贴板
DFHIS_SECRET_INPUT="$SECRET_FROM_APPROVED_STORE" \
  python3 -I "$SKILL_DIR/scripts/todesk_exec.py" paste-secret \
  --env-var DFHIS_SECRET_INPUT --auto-window
# 3) 基于 templates/auth_init.ps1 在远端内存构造 $global:lokiHeaders / $global:nacosAccessToken（自动 ZeroFreeBSTR 销毁密文）
```

任务结束或交接前，运行 `templates/cred_cleanup.ps1` 清理远端会话中的敏感变量并确认 `LEFT=0`。

---

## 2. 血泪踩坑与硬性红线（会话 `221e7d54` 实证）

### 通道与焦点红线

1. **剪贴板单向可用，回读只认终端区域截图**：
   - 本机 `pbcopy` → ToDesk 内 `Cmd+V` 可稳定粘贴；但远端 `Set-Clipboard` **不会可靠同步回本机 `pbpaste`**（实测 `CLIPBOARD_SYNC_NOT_OBSERVED`），修改远端 `$host.UI.RawUI.WindowTitle` 也无法透出到 macOS 窗口标题。不要在双向剪贴板上浪费时间。
2. **禁用 `osascript keystroke` 直敲命令**：
   - AppleScript `keystroke` 在 ToDesk 中会随机丢失空格、引号、`Return` 和 `Ctrl+C`，导致拼出错误命令或卡在 `>>` 续行提示符；分两次调用「点击」和「输入」还会被本机聊天窗口抢回焦点，把命令敲进本地输入框。
   - **唯一正确方式**：单次 Swift `CGEvent` 原子完成「校验前台是 ToDesk → 点击终端坐标 → 二次校验前台仍是 ToDesk → 显式 `CommandDown(55)` + `V(9)` + `CommandUp(55)`（带 150ms/800ms 延时，防止退化成普通字母 `v`）→ `Return(36)` → `finally` 恢复原剪贴板」。
3. **禁用裸贴复杂单行命令，强制走 Base64 + SHA-256 校验**：
   - 单行 PowerShell 嵌套引号极易截断落入 `>>`。`todesk_exec.py run-ps` 会将 `.ps1` 编码为 Base64，远端解码后先算 SHA-256 与本地摘要比对，不一致直接 `throw "SCRIPT_HASH_MISMATCH"` 拒跑，一致才 `Invoke-Expression`。
4. **共用电脑红线（08:47 焦点切换事故）**：
   - **用户正在使用这台 Mac（如前台是 VS Code / 浏览器）时，未经用户明确许可，严禁 `--activate` 抢焦点、点击或发按键**。
   - 前台校验只能保护点击瞬间；`--wait-ms` 等待期间若用户切走窗口，截图会拍到本机画面，`todesk_exec.py` 会报 `WARN_FOCUS_LOST_DURING_WAIT`。此时**命令是否已执行属于未知状态，严禁盲目重发登录或写操作**，须先向用户说明并回读远端状态变量。
5. **优先用 ToDesk「远程终端」而非「远程桌面」，且区分聊天截图假窗口**：
   - ToDesk 同时支持独立「远程终端」（窗口标题如 `[xxx]的终端`）与完整「远程桌面」（窗口标题如 `Windows-xxx`）：有独立「远程终端」时一律用它，**禁止在远程桌面里 `Start-Process` 拉起现场业务 GUI 程序（如 `ZLLIS+.exe`）遮挡 PowerShell 或盲点远端任务栏**（17:41 实测踩坑，用户明确要求只用终端）。
   - 钉钉/微信里点开的终端截图预览窗外观与真终端完全一致！首次或恢复操作前必跑 `preflight` 核对 `ToDesk` 进程真实窗口 `POS` 与 `SIZE`，确保 `(click_x, click_y)` 落在真实 PowerShell 区域内，不压在聊天窗口或 ToDesk 顶部工具栏上。
6. **只截终端区域，禁止整屏裸发**：
   - 用 `--rect x,y,w,h` 只截 PowerShell 黑框并由脚本自动 `sips` 放大，既提高小字号 OCR 识别率，又防止把现场桌面的无关聊天、工号密码或患者隐私带入会话日志（454MB 会话膨胀根源就是早期高频整屏大图）。
7. **沙箱与屏幕录制权限**：
   - `screencapture` 在受限命令沙箱内会报 `could not create image from display/rect`，需在非沙箱权限下调用；若 `preflight` 显示 `SCREEN_CAPTURE_ACCESS=False`，执行 `open 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'` 请用户授权一次即可。

### 远端 PowerShell 5.1 编写铁律（本机无 `pwsh`，靠 `pscheck.py` 门禁）

1. **纯 ASCII 无 BOM**：脚本内容只写 ASCII（中文匹配词可用 `\uXXXX` 构造或纯英文字段/正则），避免跨端编码乱码。
2. **严禁写裸 `exit`**：`Invoke-Expression` 在当前交互会话作用域运行，写 `exit` 会直接把现场好不容易打开的 PowerShell 窗口关掉闪退！提前结束用 `return` 或 `throw`。
3. **禁用 PowerShell 7 专属语法**：现场 Windows 多为 PowerShell 5.1，**不支持三元运算符 `a ? b : c`、空合并 `a ?? b`、以及管道链 `&&` / `||`**（`pscheck.py` 自动拦截 `??`、`&&`、`||`），一律写标准 `;` 或 `if (...) { ... } else { ... }`。
4. **变量名大小写不敏感 + 避开自动变量**：
   - PS 5.1 中 `$matches` 与正则自动变量 `$Matches` 是同一个变量！给 `$matches = @()` 赋值会被后续 `-match` 改写或报错。严禁赋值 `$matches`、`$input`、`$args`、`$error`、`$host`、`$pwd`、`$pid`、`$home`（`pscheck.py` 会自动拦截）。
5. **数组与空值陷阱**：
   - `@($null).Count` 是 `1`！过滤空值必须写 `@($items | Where-Object { $null -ne $_ })`。
   - 对象数组调 `$rows.Line.Length` 会发生 PS 成员枚举，拿到的是数组元素个数或意外结果；统计长度必须显式遍历或 `ForEach-Object { $_.Line.Length }`。
6. **清屏防残影 + 行宽 ≤ 93 字符 + 分页缓冲 + 行号报错**：
   - 每次探针开头执行 `Clear-Host` 并打印带时间戳的 `BEGIN <HHmmss>`、末尾打印 `END <HHmmss>`（见 `templates/probe_skeleton.ps1`），防止短输出未滚屏时把**上一轮残留的 `END`** 误判为本轮已完成。
   - 终端窗口宽度有限，超出即折行截断。统一使用 `W` 函数（超 93 字符自动截断或按 84 字符分片 `Out-Chunk`）。
   - 结果超过 18 行时存入 `$global:pageBuf`，每次 `Select-Object -Skip N -First 18` 翻页读取，绝不一次刷屏几百行。
   - 顶层必须包 `try { ... } catch { W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name) }`。没看到本轮 `END <HHmmss>` 说明还在跑或卡在提示符，调 `todesk_exec.py capture` 被动重截，不要重发命令。
7. **会话作用域残留与 PS 5.1 HTTP/Basic 认证坑**：
   - `Invoke-Expression` 创建的普通变量会留在会话里。跨探针复用的状态显式加 `$global:` 前缀（如 `$global:lokiHeaders`、`$global:rpAttempted` 防重入标记），一次性大对象与敏感变量用完按名清理。
   - PS 5.1 的 `Invoke-RestMethod -Credential` 调 Grafana 等接口不会主动发预认证头，直接报 `401`；必须从 `SecureString` 在内存中经 `Marshal::SecureStringToBSTR`（`finally` 中 `ZeroFreeBSTR`）构造 `$headers = @{ Authorization = 'Basic ' + [Convert]::ToBase64String(...) }`。HTTPS 接口先设 `[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12`。

---

## 3. 内置工具说明

| 文件 | 用途 |
|---|---|
| `scripts/pscheck.py` | 本地静态检查 `.ps1`：拦截 UTF-8 BOM、非 ASCII 字符、括号/引号/注释不配对、自动变量冲突赋值、裸 `exit`、PS7 `??`/`&&`/`||` 语法；支持 `--selftest` |
| `scripts/todesk_exec.py` | `preflight`（权限/锁屏/窗口智能优选）、`run-ps`（预检 + `--auto-window` 坐标推算 + Base64/SHA256 粘贴执行 + 焦点守护 + 区域截图放大）、`capture`（零点击零按键被动延时重截）、`paste-secret`（掩码输密）、`selftest`（离线回归自检） |
| `templates/probe_skeleton.ps1` | 标准 PowerShell 5.1 只读探针骨架（含 `Clear-Host`、93 列限宽 `W`、84 列分片 `Out-Chunk`、Loki 查询封装 `Invoke-LokiQuery`、行号异常捕获与 `BEGIN/END <HHmmss>` 哨兵） |
| `templates/auth_init.ps1` | Grafana/Loki（预认证 Basic 头，规避 `-Credential` 401）与 Nacos 令牌免回显初始化模板（内置 `Marshal::ZeroFreeBSTR` 销毁 `SecureString`） |
| `templates/cred_cleanup.ps1` | 远端会话敏感变量与临时文件盘点清理模板（释放 `SecureString`，核验 `LEFT=0`） |

## 4. 关联技能

- `agent-credential-safety`：凭据来源优先级、禁止披露面与进程内传递总则。
- `dfhis-company-environment`：公司与医院现场环境选择、客户端壳日志（GB18030）与网关 401 口径。
- `dfhis-seata-orphan-lock`：Loki 查询窗口拆分、`get global lock fail` 日志解析与 Seata 孤儿锁排查。
- `dfhis-lis-report-writeback`：LIS 检验报告回写链路、只读回读核查与串行补传验收。
