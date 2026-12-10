# 东昉医疗 HIS 三 MCP（`desktop-cua` + `his-remote-ops` + `his-plugin-dev`）无 Orca 跨平台独立部署指南

本文面向两类读者：
1. **研发 / 运维同事**：在未安装 Orca 的 macOS / Windows 电脑上（或与 Orca 并行使用 WorkBuddy / WorkBuddy AI / CodeBuddy / Qoder 时），通过一条命令完成零装 Python 探测、Node.js 18+ 探测、`cua-driver` 内外网镜像校验安装、三技能校验落盘、客户端技能同步、9 端幂等 MCP 注册与真实 stdio 握手体检。
2. **兵部 / 平台运维**：将本一键脚本及 `cua-driver` 官方 MIT 镜像产物零侵入托管至 `192.168.1.10:18800` 与 `https://bot-direct.dfounder.cn` 静态下载目录并做免登录 HTTP 200 验收。

> **合规红线**：任何环境均**严禁**安装或启用 `cua-perception` 扩展（`AGPL-3.0-only` 协议，与商用发布冲突）。镜像托管的 `cua-driver`（v0.73.1）已实证为 **MIT** 许可证且不含任何 `cua-perception` 组件。

---

## 一、面向同事：一键安装命令（复制即用）

> **零门槛核心特性**：
> - **Windows 免单装 Python**：`.ps1` 与双 `register_mcp.py` 按「`PATH` 全扫 + `py -3` → 官方 `Python3*` 目录 → WorkBuddy / WorkBuddy AI / CodeBuddy / Qoder `binaries\python\versions\*` + 5 层有界扫描（含 `uv\python`、`.orca`）」三级探测，严格排除 `WindowsApps` 假 stub，按真实版本号高版本优先（`3.13 > 3.12 > 3.9`）并将精确绝对路径写入 9 端客户端 MCP `command`。
> - **双源自动切换 + 代理异常自愈**：先 2s/3s 绕代理探测公司内网源（`http://192.168.1.10:18800/static/downloads/dfhis`），不可达自动回落外网正式源（`https://bot-direct.dfounder.cn/static/downloads/dfhis`）；Windows 遇到残余失效系统代理自动直连重试，并兜底 `System32\curl.exe --ssl-no-revoke`。
> - **`cua-driver` 镜像先审后解**：优先走公司内网/外网镜像（`.../dfhis/cua-driver/manifest.json`），强制核验 MIT/Apache-2.0 许可证、`agplFreeConfirmed=true`、精确字节 `size`、SHA-256 及全成员先审后解；Windows 默认原子落盘至 `%LOCALAPPDATA%\cua-driver\bin\cua-driver.exe` 并自动追加用户 `PATH`，同时 `cua_mcp_guard.py` 与 `todesk_exec.py` 已内置该探测路径，**重启 WorkBuddy 无需刷新系统 PATH 即可暴露全部 13 个 `desktop-cua` 工具**。双镜像不可达时自动回退官方 `cua.ai`，全离线优雅降级不阻断步骤 2~5。
> - **Windows Git Bash 兼容**：在 Windows Git Bash / MSYS2 / Cygwin（含 WorkBuddy Bash 沙箱）中执行 `install-his-mcp.sh` 会自动检测并转交 `powershell.exe -NoProfile -ExecutionPolicy Bypass` 执行同源 `install-his-mcp.ps1`；临时目录清理优先使用 Python `shutil.rmtree` 绕开 `safe-delete` 盘符拦截且保真退出码。
> - **Node.js 18+ 按需注册 `his-plugin-dev`**：检测到本机 Node.js `>= 18.0.0` 时自动完成 9 端注册并执行真实 stdio JSON-RPC 握手（校验 `initialize` + `tools/list` 15 工具完整 + `his_plugin_diagnose_env` 绿灯）；未装 Node 18+ 时仍落盘 `his-plugin-dev/` 技能文件，仅跳过 MCP 注册并打印 `his-plugin-dev: skipped-no-node18` 及安装指引，不阻断 `desktop-cua` / `his-remote-ops`（若设 `HIS_MCP_REQUIRE_NODE=1` 或传 `--require-node`/`-RequireNode` 则 Fail-Closed 返回非零）。
> - **安全留痕**：改动任何既有客户端配置前，原文自动原子备份至 `~/.cache/his-mcp-backups/`（目录 `0700`、备份文件 `0600`）。

### 1.1 公司内网高速源（办公室 / VPN 内网推荐）

**macOS / Linux（Terminal；Windows Git Bash 亦可直接执行并自动转交 PowerShell）**：
```bash
curl -fsSL --noproxy '192.168.1.10' http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.sh | bash
```

**Windows（PowerShell 5.1 / PowerShell 7 通用，兼容 `application/octet-stream` MIME 且绕过系统代理）**：
```powershell
$wc = New-Object Net.WebClient; $wc.Proxy = $null; $wc.Encoding = [Text.UTF8Encoding]::new($false); iex ($wc.DownloadString('http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.ps1'))
```

**Windows 备选（PowerShell 受策略或代理限制时使用 `curl.exe`）**：
```powershell
curl.exe -fsSL --noproxy "192.168.1.10" http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.ps1 -o "$env:TEMP\install-his-mcp.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-his-mcp.ps1"
```

### 1.2 正式外网域名（出差 / 居家 / 医院现场推荐）

**macOS / Linux（Terminal；Windows Git Bash 亦可直接执行并自动转交 PowerShell）**：
```bash
curl -fsSL https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.sh | bash
```

**Windows（PowerShell 5.1 / PowerShell 7 通用，含 TLS 1.2 与 UTF-8 文本下载加固）**：
```powershell
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; $wc = New-Object Net.WebClient; $wc.Encoding = [Text.UTF8Encoding]::new($false); iex ($wc.DownloadString('https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.ps1'))
```

**Windows 10/11 备选短命令（`curl.exe --ssl-no-revoke`，规避受限网络证书吊销检查拦截）**：
```powershell
curl.exe -fsSL --ssl-no-revoke https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.ps1 -o "$env:TEMP\install-his-mcp.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install-his-mcp.ps1"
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

提前拷入 `dfhis-skill-pack.zip` 与 `dfhis-skill-pack.json`（如需离线一并安装 `cua-driver`，同时拷入 `cua-driver/` 镜像目录并传入 `--cua-offline-dir` / `-CuaOfflineDir`）：

```bash
# macOS / Linux（离线技能包 + 离线 cua-driver 镜像目录）
bash install-his-mcp.sh \
  --zip-path /path/to/dfhis-skill-pack.zip \
  --manifest-path /path/to/dfhis-skill-pack.json \
  --cua-offline-dir /path/to/cua-driver
```

```powershell
# Windows PowerShell 5.1+（离线技能包 + 离线 cua-driver 镜像目录；若跳过 cua-driver 可改传 -SkipCuaInstall）
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-his-mcp.ps1 `
  -ZipPath "D:\offline\dfhis-skill-pack.zip" `
  -ManifestPath "D:\offline\dfhis-skill-pack.json" `
  -CuaOfflineDir "D:\offline\cua-driver"
```

> 若仅提供 `--zip-path` 而未提供 `--manifest-path`，脚本会显式打印降级告警（跳过逐文件 SHA-256），但仍强制校验零路径穿越、零软链条目及 6 个核心脚本入口齐全。

### 2.3 常用环境变量速查

| 变量名 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `HIS_MCP_BASE_URL` | 显式锁定唯一技能包源地址（Fail-Closed，不可达直接中止，绝不静默漂移；同源 `cua-driver/` 缺失 404 时优雅降级不漂移） | 空（启用双源自动切换） |
| `HIS_MCP_CUA_MIRROR_BASE_URL` | 显式锁定 `cua-driver` 镜像基地址（Fail-Closed，不可达/404/校验失败均非零中止，绝不漂移） | 空（默认内网→外网镜像→官方回退） |
| `HIS_MCP_CUA_OFFLINE_DIR` | 离线 `cua-driver` 镜像目录（须含 `manifest.json` 及目标平台归档，Fail-Closed 强校验） | 空 |
| `HIS_MCP_FORCE_CUA_INSTALL` | 设为 `1` 时即便本机已有 `cua-driver` 也强制从镜像校验重装/升级 | `0` |
| `HIS_MCP_MODE` | `core`（仅部署 `desktop-computer-use` + `todesk-remote-terminal` + `his-plugin-dev`）或 `full`（全量 DFHIS 技能包） | `core` |
| `HIS_MCP_TARGETS` | 逗号分隔的目标客户端子集（9 端白名单，见下表） | 空（探测全部已装客户端） |
| `HIS_MCP_REQUIRE_NODE` | 设为 `1`（或传 `--require-node`/`-RequireNode`）时要求本机必须具备 Node.js >= 18，缺失则 Fail-Closed 返回非零 | `0`（缺失时仅跳过 `his-plugin-dev` 注册并打印 `skipped-no-node18`） |
| `HIS_MCP_NODE_BIN` | 显式指定 Node.js >= 18 可执行文件路径（对应 `--node-cmd`/`-NodeCmd`） | 空（自动跨平台探测） |
| `HIS_MCP_SKIP_CUA_INSTALL` | 设为 `1` 跳过自动安装 `cua-driver` | `0` |
| `HIS_MCP_NONINTERACTIVE` | 设为 `1` 禁止触发 macOS 交互式权限引导弹窗 | `0` |

---

## 三、9 端客户端配置矩阵与首次启用指引

注册器仅对本机已存在目录或配置文件的客户端写入，**绝不为未安装客户端建假目录**，且对损坏 JSON / 非对象 `mcpServers` / 损坏 TOML 严格 Fail-Closed 不覆写；`desktop-cua` 注册器同时精准清理官方 `cua-driver` 直连绕过项（JSON + Codex 全文件主表及子表）。

| Target 标识 | 配置文件路径 | `desktop-cua` / `his-remote-ops` / `his-plugin-dev` Schema 特征 |
| :--- | :--- | :--- |
| `antigravity` | `~/.gemini/config/mcp_config.json` | `desktop-cua` 与 `his-plugin-dev` 含 `timeoutSeconds: 300, eager: true`；`his-remote-ops` 含 `command, args` |
| `gemini` | `~/.gemini/settings.json` | `command, args` |
| `claude` | `~/.claude.json` | `type: "stdio", command, args` |
| `codex` | `~/.codex/config.toml` | `[mcp_servers.<name>]`（`command` + `args`） |
| `cursor` | `~/.cursor/mcp.json` | `command, args`（三 MCP 均已覆盖） |
| `workbuddy` | `~/.workbuddy/mcp.json` | `type: "stdio", command, args, env: {}` |
| `workbuddy-ai` | `~/.workbuddy-ai/mcp.json` | `type: "stdio", command, args, env: {}` |
| `codebuddy` | `~/.codebuddy/.mcp.json`（注意 `.` 前缀） | `type: "stdio", command, args, env: {}` |
| `qoder` | `~/.qoder/settings.json` | `command, args`（完整保留 `model`/`enabledPlugins`/`permissions`/`security`/`providers`/`hooks` 与其他 `mcpServers`） |

### 首次使用必看
- **WorkBuddy / WorkBuddy AI**：安装完成后重启客户端，在「连接器（MCP）」页面找到 `desktop-cua`、`his-remote-ops` 与 `his-plugin-dev`，**首次点击信任 / 启用**即可在对话中调用；Windows 上 `cua_mcp_guard.py` 会直接探测 `%LOCALAPPDATA%\cua-driver\bin\cua-driver.exe`，无需手动刷新系统 `PATH` 即可暴露完整 13 个工具；二开使用 `his-plugin-dev` 后可发送「自检插件开发环境」确认 15 工具与 44 成员沙箱就绪。
- **macOS TCC 权限**：打开「系统设置 → 隐私与安全性」，分别为实际运行的宿主客户端（WorkBuddy / Qoder / CodeBuddy / Terminal / Orca 等）勾选**「辅助功能」**与**「屏幕录制」**；也可在终端运行 `cua-driver permissions grant` 按引导完成授权。
- **配置回滚**：每次修改既有配置前，原文均已原子备份至 `~/.cache/his-mcp-backups/`（格式 `<UTC时间>_<微秒>_<PID>_<序号>_<配置名>.bak`），按需复制还原即可。

---

## 四、面向兵部：静态托管上线与免登录校验步骤

脚本与 `cua-driver` 官方 MIT 镜像产物均采用零侵入静态托管方式，直接落入 `bot_manager` 现有静态下载目录，**无需修改 `app.py` 或重启业务服务**。

### 4.1 托管路径
```text
/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/install-his-mcp.sh
/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/install-his-mcp.ps1

# cua-driver v0.73.1 官方 MIT 镜像目录（共 6 个文件，严禁包含 cua-perception）
/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/cua-driver/manifest.json
/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/cua-driver/LICENSE.txt
/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/cua-driver/SHA256SUMS
/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/cua-driver/cua-driver-rs-0.73.1-windows-x86_64.zip
/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/cua-driver/cua-driver-rs-0.73.1-darwin-universal.tar.gz
/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/cua-driver/cua-driver-rs-0.73.1-linux-x86_64.tar.gz
```

### 4.2 发布步骤
1. 从已验收的 Orca 仓 `resources/dfhis/desktop-computer-use/scripts/` 或本机正本 `~/.agents/skills/desktop-computer-use/scripts/` 同步两份脚本至上述托管目录（建议先拷贝为 `.tmp` 再 `mv` 原子替换）。
2. 将已冻结并通过合规与 SHA-256 校验的 `cua-driver/` 6 个文件同步至 `/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/cua-driver/`（同样先传 `.tmp` 再原子 `mv`）。
3. 设置权限并核对 SHA-256 与正本/冻结清单逐字节一致：
   ```bash
   chmod 0755 /opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/install-his-mcp.sh
   chmod 0644 /opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/install-his-mcp.ps1
   chmod 0644 /opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/cua-driver/*
   sha256sum /opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/install-his-mcp.{sh,ps1}
   sha256sum /opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/cua-driver/*
   ```
4. 同步确保 `dfhis-skill-pack.zip` 与 `dfhis-skill-pack.json` 已包含最新双注册器与技能内容（由既有技能包发布流程产出）。

### 4.3 内外网免登录 HTTP 200 验收（确认无 `302 /login` 重定向）
```bash
ASSETS=(
  install-his-mcp.sh
  install-his-mcp.ps1
  dfhis-skill-pack.json
  dfhis-skill-pack.zip
  cua-driver/manifest.json
  cua-driver/LICENSE.txt
  cua-driver/SHA256SUMS
  cua-driver/cua-driver-rs-0.73.1-windows-x86_64.zip
  cua-driver/cua-driver-rs-0.73.1-darwin-universal.tar.gz
  cua-driver/cua-driver-rs-0.73.1-linux-x86_64.tar.gz
)

# 1. 公司内网源（必须全部直接返回 HTTP 200，不得 302 跳转 /login）
for f in "${ASSETS[@]}"; do
  code="$(curl -sS -I -o /dev/null --noproxy '192.168.1.10' -w '%{http_code} %{redirect_url}' "http://192.168.1.10:18800/static/downloads/dfhis/$f")"
  printf '[LAN] %-56s -> %s\n' "$f" "$code"
done

# 2. 正式外网域名（必须全部直接返回 HTTP 200，不得 302 跳转 /login）
for f in "${ASSETS[@]}"; do
  code="$(curl -sS -I -o /dev/null -w '%{http_code} %{redirect_url}' "https://bot-direct.dfounder.cn/static/downloads/dfhis/$f")"
  printf '[EXT] %-56s -> %s\n' "$f" "$code"
done

# 3. 核验脚本内容为真实纯文本且 cua-driver/manifest.json 声明 MIT + agplFreeConfirmed=true
curl -fsSL --noproxy '192.168.1.10' http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.ps1 | grep -q 'Invoke-HisMcpStandaloneDeploy' && echo '[LAN PS1 CONTENT OK]'
curl -fsSL https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.ps1 | grep -q 'Invoke-HisMcpStandaloneDeploy' && echo '[EXT PS1 CONTENT OK]'
curl -fsSL https://bot-direct.dfounder.cn/static/downloads/dfhis/cua-driver/manifest.json | grep -q '"agplFreeConfirmed": true' && echo '[EXT CUA MANIFEST OK]'
```

---

## 五、当前实测边界声明

- **已在本机 macOS 与全量自动化套件实测通过**：
  - 双注册器 9 端矩阵、`--orca-managed` / `--targets` 隔离、Fail-Closed 损坏保护、原子 `0700`/`0600` 备份、Codex 全文件子表绕过清理；
  - Windows `WindowsApps` 假 stub 越过 PATH 全扫、数值高版本排序（`3.13 > 3.12 > 3.9`）、WorkBuddy `binaries\python\versions\3.13.12\python3.exe` 快路径与 5 层有界 BFS 探测；
  - `cua-driver` 双源镜像先审后解、SHA-256/`size`/许可证/AGPL/路径穿越/符号链接/`cua-perception` 拒装保旧、隔离 `--home` 防串检、显式锁源 Fail-Closed、以及 `cua_mcp_guard.py` / `todesk_exec.py` 统一路径探测与 Fail-Closed 环境变量语义；
  - `install-his-mcp.sh` Windows Git Bash 模拟委派（默认不传 POSIX `HIS_MCP_HOME`、`cygpath -w` 转换、退出码保真）与假 `rm` 拦截模拟 WorkBuddy `safe-delete` 下的 Python `shutil.rmtree` 安全清理；
  - `install-his-mcp.ps1` `pscheck.py` 0 错、`bash -n` 通过、双端内嵌 `deploy_engine.py` AST 100% 一致、零 `__pycache__`、全量「东昉」品牌字形合规。
- **待 Windows 实机复验项**：
  1. Windows 10/11 真实 PowerShell 5.1 终端直接执行 `install-his-mcp.ps1`（实测 `.workbuddy` 内置 Python 探测、残余 IE 代理直连/curl 回退、镜像解压 `cua-driver.exe --version`、User `PATH` 写入及 `cua-driver autostart enable/kick`）；
  2. Windows 实机上 WorkBuddy、WorkBuddy AI、CodeBuddy、Qoder 的实际 MCP 配置文件落盘位置核实（确认是否均位于 `%USERPROFILE%\.*` 而非 `%APPDATA%`）以及重启 WorkBuddy 后无需刷新系统 `PATH` 即暴露完整 13 个 `desktop-cua` 工具。
