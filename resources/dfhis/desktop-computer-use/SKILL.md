---
name: desktop-computer-use
description: 全编码 Agent 通用受控本机桌面 Computer Use MCP（`desktop-cua`）操作规范与排障指南。基于 `cua_mcp_guard.py` 薄 stdio 代理，在 Antigravity、Claude Code、Codex、Gemini CLI、Cursor、OpenCode 与 Orca 宿主中通用暴露 12 个核心桌面语义工具 + `desktop_doctor`，用于操作本机原生桌面 App 与 ToDesk 外围 GUI（搜设备 / 开终端 / 清断连弹窗）；协议级防绕过禁止触碰 ToDesk 远程终端窗口并与 `his-remote-ops` 共享跨平台互斥锁。触发词：desktop-cua、desktop_doctor、桌面自动化、Computer Use、原生桌面应用、ToDesk 搜设备、ToDesk 开终端、清理 ToDesk 断连弹窗、cua-driver。
---

# 本机桌面 Computer Use 通用操作指南（`desktop-cua` MCP）

`desktop-cua` 是面向全部编码 Agent 的受控本机桌面 MCP 服务（由 `~/.agents/skills/desktop-computer-use/scripts/cua_mcp_guard.py` 提供零依赖 stdio 代理），底层按需桥接本机 `cua-driver mcp`，与 `his-remote-ops` 保持双独立 MCP 分层协同。

---

## 1. 严格分工边界（必须先选对工具）

| 场景 | 必须使用的工具 | 严禁越界行为 |
| :--- | :--- | :--- |
| **ToDesk 远程终端内操作**（查 Loki / PG 只读 / Nacos / SkyWalking / 拉小文件 / 跑 PowerShell / 凭据清理 / **清理远程终端窗口内嵌的「安全提示：连接已断开 / 确定」模态框**） | **`his-remote-ops`**（`todesk_*`，内嵌断连弹窗专用 `todesk_dismiss_disconnect_dialog`） | **严禁**用 `desktop-cua` 向 ToDesk 远程终端窗口执行任何交互操作（含终端内嵌断连弹窗；`cua_mcp_guard.py` 协议级防绕过零削弱，硬拦截并返回「终端内操作请使用 `his-remote-ops` 工具」） |
| **ToDesk 外围 GUI 操作**（主窗口搜索设备别名、点击「远程终端」按钮、关闭 ToDesk 主窗/独立外围的断连或重连提示窗） | **`desktop-cua`** | 打开远程终端窗口后立即移交 `his-remote-ops`，不在 `run_steps` 中串接面向终端的隐式输入；若断连弹窗内嵌在远程终端窗口内，交由 `his-remote-ops` 的 `todesk_dismiss_disconnect_dialog` 处理 |
| **本机原生桌面应用**（Electron / macOS AppKit / Windows Win32 & UIA 客户端、系统弹窗等） | **`desktop-cua`** | 优先后台语义交互，避免抢焦点、抢鼠标 |
| **Web 页面浏览、测试、截图与表单交互** | **内置浏览器工具 / Orca Browser / Playwright** | `desktop-cua` 协议层默认剔除全部 `browser_*` 工具，禁止拿桌面 GUI 点网页 |

---

## 2. 六条操作铁律（Token 与稳定性最优）

1. **开工先自检**：首次使用或怀疑环境异常时，先调用 `desktop_doctor`（无 `cua-driver` 时仍可用），确认 `cua-driver` 版本、策略文件、macOS TCC 权限（辅助功能 + 屏幕录制）及互斥锁路径状态。
2. **后台模式优先**：所有交互类工具默认使用 **`delivery_mode: "background"`**，不抢用户前台焦点与物理鼠标；仅当目标自绘/画布窗口明确拒绝后台注入时，才局部降级 `delivery_mode: "foreground"`。
3. **`element_token` 语义优先**：先通过 `list_windows` → `get_window_state` 获取无障碍树与 `element_token`，交互时优先传 `element_token`（禁止优先盲点像素坐标）。
4. **重索引禁带截图**：二次刷新窗口树、检查按钮状态或连续操作后重索引时，传 **`include_screenshot: false`**，大幅降低多模态 Token 消耗与响应延迟。
5. **连续动作合并 `run_steps`**：同一窗口的连续点击/输入/滚动优先合并进单次 `run_steps` 批量执行，减少往返轮次；注意不得在 `run_steps` 中对 ToDesk 窗口点击后串接无显式目标窗口的隐式前台输入（会被协议层 Fail-Closed 拦截）。
6. **严禁安装 `cua-perception`（合规红线）**：`cua-perception` 扩展采用 **`AGPL-3.0-only`** 协议，禁止在团队与商用研发机安装或启用。

---

## 3. 默认暴露工具集（12 核心工具 + `desktop_doctor` = 13 个）

经 L2 安全门禁审定，`cua_mcp_guard.py` 在 `tools/list` 与 `tools/call` 双向强制执行以下白名单：

- **只读诊断与观测（免互斥锁）**：`desktop_doctor`、`list_apps`、`list_windows`、`get_window_state`、`verify_state`
- **受控桌面交互（自动持 `~/.cache/his-desktop-ops.lock` 互斥锁）**：`click`、`type_text`、`set_value`、`press_key`、`hotkey`、`scroll`、`invoke_menu`、`run_steps`
- **默认剔除的高危/越界工具**：
  - 全部 `browser_*`（默认硬禁，须用浏览器专用工具）；
  - `run_script`（默认剔除并向 `cua-driver` 注入 `CUA_DRIVER_DISABLE_RUN_SCRIPT=1`，防止 QuickJS 脚本绕过 ToDesk 终端拦截）；
  - `launch_app`、`kill_app`、`open_url` 及剪贴板读写工具。
  - 如运维/管理员确需临时开启高危工具，须显式设置环境变量 `DESKTOP_CUA_ENABLE_TOOLS=launch_app,kill_app`（不建议开启 `run_script`）。

---

## 4. 安全与联动机制速查

- **与 `his-remote-ops` 跨进程互斥锁**：双方共享 `~/.cache/his-desktop-ops.lock`（支持 `HIS_DESKTOP_OPS_LOCK_PATH` 覆写），POSIX 采用 `fcntl.flock`、Windows 采用 `msvcrt.locking` 字节 0 锁，进程异常退出由 OS 自动释放，防止并发抢焦点或踩脏系统剪贴板。
- **双策略文件解耦**：
  - `policy/managed-policy.yaml`：严格管理员策略 schema，默认经 `CUA_DRIVER_MANAGED_POLICY_FILE` 注入 `cua-driver mcp`；
  - `policy/team-bounded-manifest.yaml`：Cua Driver v3 `bounded` Capability Manifest 模板（`desktop.display: false`、禁剪贴板、禁 `cua-perception`），待本机安装真实 `cua-driver` 并经 `cua-driver status` 核验 schema 后，可设 `DESKTOP_CUA_USE_BOUNDED_MANIFEST=1` 启用。
- **脱敏操作审计**：`~/.cache/desktop-cua/audit.jsonl`（权限 `0600`，超 5 MB 自动滚动）仅记录时间戳、工具名、静态裁决码与脱敏目标元数据（窗口标题仅留 `title_sha256_8`），**严禁落盘截图、输入文本正文、密码凭据或患者 PHI**。

---

## 5. 跨 Agent 注册、无 Orca 一键部署与离线自检命令

未安装 Orca 或需独立接入 **WorkBuddy / WorkBuddy AI / CodeBuddy / Qoder** 时，请使用跨平台一键部署脚本（`scripts/install-his-mcp.sh`、`scripts/install-his-mcp.ps1`），支持 Windows 免单装 Python（自动复用 IDE/`uv`/Orca 内置 Python 3.7+）、`cua-driver` 内外网 MIT 镜像先审后解安装（Windows 默认落盘 `%LOCALAPPDATA%\cua-driver\bin\cua-driver.exe` 且运行时自动探测免刷新 PATH）与 Windows Git Bash 自动转交 PowerShell，完整内外网一键命令与运维托管说明见 [references/team-standalone-deploy.md](./references/team-standalone-deploy.md)。

```bash
SKILL_DIR="$HOME/.agents/skills/desktop-computer-use"

# 1. 独立环境幂等注册（全 9 端：Antigravity / Gemini CLI / Claude Code / Codex / Cursor / WorkBuddy / WorkBuddy AI / CodeBuddy / Qoder）
python3 -I -X utf8 "$SKILL_DIR/scripts/register_mcp.py" --json

# 2. 按需精准注册指定客户端子集（例如仅注册 WorkBuddy / CodeBuddy / Qoder，不触碰 Orca 托管端）
python3 -I -X utf8 "$SKILL_DIR/scripts/register_mcp.py" --targets workbuddy,workbuddy-ai,codebuddy,qoder --json

# 3. Orca 托管模式（仅写 Antigravity 与 Gemini CLI，避免遮蔽 Orca Host MCP List）
python3 -I -X utf8 "$SKILL_DIR/scripts/register_mcp.py" --orca-managed --json

# 4. 离线自检与完整单元测试
python3 -I -X utf8 "$SKILL_DIR/scripts/register_mcp.py" --selftest
python3 -I -X utf8 "$SKILL_DIR/scripts/cua_mcp_guard.py" --selftest
python3 -I -X utf8 -m unittest discover -s "$SKILL_DIR/tests" -v
```
