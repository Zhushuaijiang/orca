# 东昉医疗 HIS 双 MCP（`desktop-cua` + `his-remote-ops`）无 Orca 跨平台独立部署指南

本文面向两类读者：
1. **研发 / 运维同事**：在未安装 Orca 的 macOS / Windows 电脑上（或与 Orca 并行使用 WorkBuddy / WorkBuddy AI / CodeBuddy / Qoder 时），通过一条命令完成 `cua-driver` 检查、双技能校验落盘、客户端技能同步、9 端幂等 MCP 注册与真实 stdio 握手体检。
2. **兵部 / 平台运维**：将本一键脚本零侵入托管至 `192.168.1.10:18800` 与 `https://bot-direct.dfounder.cn` 静态下载目录并做免登录 HTTP 200 验收。

> **合规红线**：任何环境均**严禁**安装或启用 `cua-perception` 扩展（`AGPL-3.0-only` 协议，与商用发布冲突）。

---

## 一、面向同事：一键安装命令（复制即用）

> 脚本默认采用**双源自动切换**：先 2s/3s 绕代理探测公司内网高速源（`http://192.168.1.10:18800/static/downloads/dfhis`），内网不可达时自动回落正式外网域名（`https://bot-direct.dfounder.cn/static/downloads/dfhis`）；全部文件均经 `dfhis-skill-pack.json` 全集 SHA-256 校验与防穿越安全解包后落盘，改动任何既有客户端配置前自动在 `~/.cache/his-mcp-backups/`（目录 `0700`、备份文件 `0600`）留痕。

### 1.1 公司内网高速源（办公室 / VPN 内网推荐）

**macOS / Linux（Terminal）**：
```bash
curl -fsSL --noproxy '192.168.1.10' http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.sh | bash
```

**Windows（PowerShell 5.1 / PowerShell 7 通用，兼容 `application/octet-stream` MIME 且绕过系统代理）**：
```powershell
$wc = New-Object Net.WebClient; $wc.Proxy = $null; $wc.Encoding = [Text.UTF8Encoding]::new($false); iex ($wc.DownloadString('http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.ps1'))
```

**Windows 备选（PowerShell 受代理或策略限制时使用 `curl.exe`）**：
```powershell
curl.exe -fsSL --noproxy "192.168.1.10" http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.ps1 -o "$env:TEMP\install-his-mcp.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-his-mcp.ps1"
```

### 1.2 正式外网域名（出差 / 居家 / 医院现场推荐）

**macOS / Linux（Terminal）**：
```bash
curl -fsSL https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.sh | bash
```

**Windows（PowerShell 5.1 / PowerShell 7 通用，含 TLS 1.2 与 UTF-8 文本下载加固）**：
```powershell
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; $wc = New-Object Net.WebClient; $wc.Encoding = [Text.UTF8Encoding]::new($false); iex ($wc.DownloadString('https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.ps1'))
```

**Windows 备选（`curl.exe`）**：
```powershell
curl.exe -fsSL https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.ps1 -o "$env:TEMP\install-his-mcp.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-his-mcp.ps1"
```

---

## 二、进阶用法（双修 Orca 隔离、离线包、全量技能）

### 2.1 Orca + WorkBuddy / Qoder / CodeBuddy 双修同事（精准限定 `--targets`）

若本机已使用 Orca 托管 Claude Code / Codex / Cursor，可通过 `HIS_MCP_TARGETS`（或 `--targets`）**只注册非 Orca 客户端**，完全不碰 `~/.claude.json`、`~/.codex/config.toml`、`~/.cursor/mcp.json`：

```bash
# macOS / Linux（注意：环境变量必须置于管道右侧 bash 之前，避免仅作用于 curl 子进程）
curl -fsSL https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.sh | HIS_MCP_TARGETS="workbuddy,workbuddy-ai,codebuddy,qoder" bash
```

```powershell
# Windows PowerShell 5.1 / PowerShell 7 通用
$env:HIS_MCP_TARGETS = "workbuddy,workbuddy-ai,codebuddy,qoder"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; $wc = New-Object Net.WebClient; $wc.Encoding = [Text.UTF8Encoding]::new($false); iex ($wc.DownloadString('https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.ps1'))
```

### 2.2 纯离线包部署（无内网且无外网）

提前拷入 `dfhis-skill-pack.zip`（强烈建议一并拷入 `dfhis-skill-pack.json` 以启用全集 SHA-256 校验）：

```bash
# macOS / Linux
bash install-his-mcp.sh \
  --zip-path /path/to/dfhis-skill-pack.zip \
  --manifest-path /path/to/dfhis-skill-pack.json \
  --skip-cua-install
```

```powershell
# Windows PowerShell 5.1+
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-his-mcp.ps1 `
  -ZipPath "D:\offline\dfhis-skill-pack.zip" `
  -ManifestPath "D:\offline\dfhis-skill-pack.json" `
  -SkipCuaInstall
```

> 若仅提供 `--zip-path` 而未提供 `--manifest-path`，脚本会显式打印降级告警（跳过逐文件 SHA-256），但仍强制校验零路径穿越、零软链条目及 4 个核心脚本入口齐全。

### 2.3 常用环境变量速查

| 变量名 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `HIS_MCP_BASE_URL` | 显式锁定唯一源地址（Fail-Closed，不可达直接中止，绝不静默漂移） | 空（启用双源自动切换） |
| `HIS_MCP_MODE` | `core`（仅部署 `desktop-computer-use` + `todesk-remote-terminal`）或 `full`（全量 DFHIS 技能包） | `core` |
| `HIS_MCP_TARGETS` | 逗号分隔的目标客户端子集（9 端白名单，见下表） | 空（探测全部已装客户端） |
| `HIS_MCP_SKIP_CUA_INSTALL` | 设为 `1` 跳过自动安装 `cua-driver` | `0` |
| `HIS_MCP_NONINTERACTIVE` | 设为 `1` 禁止触发 macOS 交互式权限引导弹窗 | `0` |

---

## 三、9 端客户端配置矩阵与首次启用指引

注册器仅对本机已存在目录或配置文件的客户端写入，**绝不为未安装客户端建假目录**，且对损坏 JSON / 非对象 `mcpServers` / 损坏 TOML 严格 Fail-Closed 不覆写；`desktop-cua` 注册器同时精准清理官方 `cua-driver` 直连绕过项（JSON + Codex 全文件主表及子表）。

| Target 标识 | 配置文件路径 | `desktop-cua` / `his-remote-ops` Schema 特征 |
| :--- | :--- | :--- |
| `antigravity` | `~/.gemini/config/mcp_config.json` | `desktop-cua` 含 `timeoutSeconds: 300, eager: true`；`his-remote-ops` 含 `command, args` |
| `gemini` | `~/.gemini/settings.json` | `command, args` |
| `claude` | `~/.claude.json` | `type: "stdio", command, args` |
| `codex` | `~/.codex/config.toml` | `[mcp_servers.<name>]`（`command` + `args`） |
| `cursor` | `~/.cursor/mcp.json` | `command, args`（双 MCP 均已覆盖） |
| `workbuddy` | `~/.workbuddy/mcp.json` | `type: "stdio", command, args, env: {}` |
| `workbuddy-ai` | `~/.workbuddy-ai/mcp.json` | `type: "stdio", command, args, env: {}` |
| `codebuddy` | `~/.codebuddy/.mcp.json`（注意 `.` 前缀） | `type: "stdio", command, args, env: {}` |
| `qoder` | `~/.qoder/settings.json` | `command, args`（完整保留 `model`/`enabledPlugins`/`permissions`/`security`/`providers`/`hooks` 与其他 `mcpServers`） |

### 首次使用必看
- **WorkBuddy / WorkBuddy AI**：安装完成后重启客户端，在「连接器（MCP）」页面找到 `desktop-cua` 与 `his-remote-ops`，**首次点击信任 / 启用**即可在对话中调用。
- **macOS TCC 权限**：打开「系统设置 → 隐私与安全性」，分别为实际运行的宿主客户端（WorkBuddy / Qoder / CodeBuddy / Terminal / Orca 等）勾选**「辅助功能」**与**「屏幕录制」**；也可在终端运行 `cua-driver permissions grant` 按引导完成授权。
- **配置回滚**：每次修改既有配置前，原文均已原子备份至 `~/.cache/his-mcp-backups/`（格式 `<UTC时间>_<微秒>_<PID>_<序号>_<配置名>.bak`），按需复制还原即可。

---

## 四、面向兵部：静态托管上线与免登录校验步骤

脚本采用零侵入托管方式，直接落入 `bot_manager` 现有静态下载目录，**无需修改 `app.py` 或重启业务服务**。

### 4.1 托管路径
```text
/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/install-his-mcp.sh
/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/install-his-mcp.ps1
```

### 4.2 发布步骤
1. 从已验收的 Orca 仓 `resources/dfhis/desktop-computer-use/scripts/` 或本机正本 `~/.agents/skills/desktop-computer-use/scripts/` 同步两份脚本至上述托管目录（建议先拷贝为 `.tmp` 再 `mv` 原子替换）。
2. 设置权限并核对 SHA-256 与正本逐字节一致：
   ```bash
   chmod 0755 /opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/install-his-mcp.sh
   chmod 0644 /opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/install-his-mcp.ps1
   sha256sum /opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/install-his-mcp.{sh,ps1}
   ```
3. 同步确保 `dfhis-skill-pack.zip` 与 `dfhis-skill-pack.json` 已包含最新双注册器与技能内容（由既有技能包发布流程产出）。

### 4.3 内外网免登录 HTTP 200 验收（确认无 `302 /login` 重定向）
```bash
# 1. 公司内网源（必须直接返回 HTTP 200，不得 302 跳转 /login）
for f in install-his-mcp.sh install-his-mcp.ps1 dfhis-skill-pack.json dfhis-skill-pack.zip; do
  code="$(curl -sS -o /dev/null --noproxy '192.168.1.10' -w '%{http_code} %{redirect_url}' "http://192.168.1.10:18800/static/downloads/dfhis/$f")"
  printf '[LAN] %-24s -> %s\n' "$f" "$code"
done

# 2. 正式外网域名（必须直接返回 HTTP 200，不得 302 跳转 /login）
for f in install-his-mcp.sh install-his-mcp.ps1 dfhis-skill-pack.json dfhis-skill-pack.zip; do
  code="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "https://bot-direct.dfounder.cn/static/downloads/dfhis/$f")"
  printf '[EXT] %-24s -> %s\n' "$f" "$code"
done

# 3. 核验 install-his-mcp.ps1 内容为真实纯文本脚本而非 HTML 登录页（即使静态服务器返回 application/octet-stream 也可由 Net.WebClient 正确拉取）
curl -fsSL --noproxy '192.168.1.10' http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.ps1 | grep -q 'Invoke-HisMcpStandaloneDeploy' && echo '[LAN PS1 CONTENT OK]'
curl -fsSL https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.ps1 | grep -q 'Invoke-HisMcpStandaloneDeploy' && echo '[EXT PS1 CONTENT OK]'
```

---

## 五、当前实测边界声明

- **已在本机 macOS 与全量自动化套件实测通过**：双注册器 9 端矩阵、`--orca-managed` / `--targets` 隔离、Fail-Closed 损坏保护、原子 `0700`/`0600` 备份、Codex 全文件子表绕过清理、`WindowsApps` 假 stub 过滤单测、`install-his-mcp.sh` 真实管道端到端测试、`install-his-mcp.ps1` `pscheck.py` 静态门禁与 AST 逐句一致性校验，以及本机真实 WorkBuddy / WorkBuddy AI / CodeBuddy / Qoder 4 端注册核验。
- **待 Windows 实机复验项**：
  1. Windows 10/11 真实 PowerShell 5.1 终端直接执行 `install-his-mcp.ps1`（含 `cua-driver autostart enable/kick` 与控制台中文 UTF-8 输出实测）；
  2. Windows 实机上 WorkBuddy、WorkBuddy AI、CodeBuddy、Qoder 的实际 MCP 配置文件落盘位置核实（确认是否均位于 `%USERPROFILE%\.*` 而非 `%APPDATA%`）。
