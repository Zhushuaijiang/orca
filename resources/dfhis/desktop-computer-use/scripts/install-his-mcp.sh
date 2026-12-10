#!/usr/bin/env bash
# 东昉医疗 HIS 三 MCP（desktop-cua + his-remote-ops + his-plugin-dev）无 Orca 跨平台一键安装脚本（macOS / Linux / Windows Git Bash 自动委派）
# 支持管道执行：curl -fsSL <url>/install-his-mcp.sh | bash
# 合规红线：严禁安装或启用 cua-perception（AGPL-3.0-only）

set -euo pipefail

_HIS_MCP_TMP_DIR=""
_HIS_MCP_PY_CMD=""

detect_uname_s() {
  if [ -n "${HIS_MCP_FORCE_UNAME_S:-}" ]; then
    printf '%s\n' "$HIS_MCP_FORCE_UNAME_S"
  else
    uname -s 2>/dev/null || true
  fi
}

is_windows_shell() {
  local os_name
  os_name="$(detect_uname_s)"
  case "$os_name" in
    MINGW*|MSYS*|CYGWIN*) return 0 ;;
    *) return 1 ;;
  esac
}

make_safe_tmp_dir() {
  local base="${TMPDIR:-/tmp}"
  while [ "${#base}" -gt 1 ] && { [ "${base%/}" != "$base" ] || [ "${base%\\}" != "$base" ]; }; do
    base="${base%/}"
    base="${base%\\}"
  done
  mktemp -d "${base}/his-mcp-install.XXXXXX"
}

cleanup_tmp_dir() {
  local rc=$?
  local target="${_HIS_MCP_TMP_DIR:-}"
  _HIS_MCP_TMP_DIR=""
  if [ -n "$target" ] && [ -e "$target" ]; then
    local py_bin="${_HIS_MCP_PY_CMD:-}"
    if [ -z "$py_bin" ]; then
      py_bin="$(command -v python3 2>/dev/null || command -v python 2>/dev/null || true)"
    fi
    if [ -n "$py_bin" ]; then
      "$py_bin" -I -c 'import shutil, sys; shutil.rmtree(sys.argv[1], ignore_errors=True)' "$target" </dev/null >/dev/null 2>&1 || true
    fi
    if [ -e "$target" ]; then
      rm -rf "$target" </dev/null >/dev/null 2>&1 || true
    fi
  fi
  return "$rc"
}

to_windows_path() {
  local p="$1"
  if [ -z "$p" ]; then
    return 0
  fi
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -w "$p" 2>/dev/null || printf '%s\n' "$p"
  else
    printf '%s\n' "$p"
  fi
}

find_windows_powershell() {
  if [ -n "${HIS_MCP_POWERSHELL_BIN:-}" ]; then
    if [ -x "$HIS_MCP_POWERSHELL_BIN" ] || command -v "$HIS_MCP_POWERSHELL_BIN" >/dev/null 2>&1; then
      printf '%s\n' "$HIS_MCP_POWERSHELL_BIN"
      return 0
    fi
    return 1
  fi
  local cand
  for cand in powershell.exe powershell /c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe; do
    if command -v "$cand" >/dev/null 2>&1; then
      command -v "$cand"
      return 0
    fi
    if [ -x "$cand" ]; then
      printf '%s\n' "$cand"
      return 0
    fi
  done
  return 1
}

download_ps1_in_windows_bash() {
  local url="$1"
  local dest="$2"
  local is_lan="${3:-0}"
  local connect_t="${4:-5}"
  local max_t="${5:-30}"

  if command -v curl >/dev/null 2>&1; then
    if [ "$is_lan" = "1" ]; then
      if curl -fsSL --noproxy '*' --connect-timeout "$connect_t" --max-time "$max_t" "$url" -o "$dest" </dev/null 2>/dev/null; then
        return 0
      fi
    else
      if curl -fsSL --connect-timeout "$connect_t" --max-time "$max_t" "$url" -o "$dest" </dev/null 2>/dev/null; then
        return 0
      fi
      if curl -fsSL --noproxy '*' --connect-timeout "$connect_t" --max-time "$max_t" "$url" -o "$dest" </dev/null 2>/dev/null; then
        return 0
      fi
      # MSYS2/OpenSSL curl may reject --ssl-no-revoke; attach it only after verifying support.
      if curl --help all 2>/dev/null | grep -q -- '--ssl-no-revoke' \
        || curl --help tls 2>/dev/null | grep -q -- '--ssl-no-revoke'; then
        if curl -fsSL --ssl-no-revoke --connect-timeout "$connect_t" --max-time "$max_t" "$url" -o "$dest" </dev/null 2>/dev/null; then
          return 0
        fi
        if curl -fsSL --ssl-no-revoke --noproxy '*' --connect-timeout "$connect_t" --max-time "$max_t" "$url" -o "$dest" </dev/null 2>/dev/null; then
          return 0
        fi
      fi
    fi
  fi

  local sys_curl=""
  if [ -x /c/Windows/System32/curl.exe ]; then
    sys_curl="/c/Windows/System32/curl.exe"
  elif command -v curl.exe >/dev/null 2>&1; then
    sys_curl="$(command -v curl.exe)"
  fi
  if [ -n "$sys_curl" ]; then
    local dest_win
    dest_win="$(to_windows_path "$dest")"
    if [ "$is_lan" = "1" ]; then
      if "$sys_curl" -fsSL --noproxy '*' --connect-timeout "$connect_t" --max-time "$max_t" "$url" -o "$dest_win" </dev/null 2>/dev/null; then
        return 0
      fi
    else
      if "$sys_curl" -fsSL --ssl-no-revoke --connect-timeout "$connect_t" --max-time "$max_t" "$url" -o "$dest_win" </dev/null 2>/dev/null; then
        return 0
      fi
      if "$sys_curl" -fsSL --ssl-no-revoke --noproxy '*' --connect-timeout "$connect_t" --max-time "$max_t" "$url" -o "$dest_win" </dev/null 2>/dev/null; then
        return 0
      fi
    fi
  fi
  return 1
}

delegate_windows_powershell() {
  local os_name="$1"
  local base_url="$2"
  local lan_base_url="$3"
  local ext_base_url="$4"
  local zip_path="$5"
  local manifest_path="$6"
  local mode="$7"
  local home_explicit="$8"
  local target_home="$9"
  local targets="${10}"
  local skip_cua="${11}"
  local non_interactive="${12}"
  local cua_mirror_base_url="${13}"
  local cua_lan_base_url="${14}"
  local cua_ext_base_url="${15}"
  local cua_offline_dir="${16}"
  local cua_install_url="${17}"
  local force_cua="${18:-0}"
  local require_node="${19:-0}"
  local node_cmd="${20:-}"

  printf '[INFO] 检测到当前处于 Windows Bash 环境（%s），正在自动切换至 Windows PowerShell 执行同源 install-his-mcp.ps1...\n' "$os_name"

  local ps_bin
  if ! ps_bin="$(find_windows_powershell)"; then
    printf '[ERROR] 当前 Windows Bash 环境中未检测到可用的 powershell.exe，无法自动委派。\n' >&2
    printf '请在 Windows PowerShell 中直接执行以下任一命令：\n' >&2
    printf '  公司内网源：\n' >&2
    printf "    \$wc = New-Object Net.WebClient; \$wc.Proxy = \$null; \$wc.Encoding = [Text.UTF8Encoding]::new(\$false); iex (\$wc.DownloadString('%s/install-his-mcp.ps1'))\n" "${lan_base_url%/}" >&2
    printf '  外网正式源：\n' >&2
    printf "    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; \$wc = New-Object Net.WebClient; \$wc.Encoding = [Text.UTF8Encoding]::new(\$false); iex (\$wc.DownloadString('%s/install-his-mcp.ps1'))\n" "${ext_base_url%/}" >&2
    printf '  或使用 curl.exe：\n' >&2
    printf '    curl.exe -fsSL --ssl-no-revoke %s/install-his-mcp.ps1 -o "$env:TEMP\\install-his-mcp.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\\install-his-mcp.ps1"\n' "${ext_base_url%/}" >&2
    return 1
  fi

  local ps1_local=""
  if [ -n "${BASH_SOURCE[0]:-}" ] && [ "${BASH_SOURCE[0]}" != "-" ] && [ -f "${BASH_SOURCE[0]}" ]; then
    local self_dir
    self_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
    if [ -f "$self_dir/install-his-mcp.ps1" ]; then
      ps1_local="$self_dir/install-his-mcp.ps1"
    fi
  fi

  local ps1_to_run=""
  if [ -n "$ps1_local" ]; then
    ps1_to_run="$ps1_local"
  else
    _HIS_MCP_TMP_DIR="$(make_safe_tmp_dir)"
    ps1_to_run="$_HIS_MCP_TMP_DIR/install-his-mcp.ps1"
    if [ -n "$base_url" ]; then
      local norm_base="${base_url%/}"
      norm_base="${norm_base%/dfhis-skill-pack.json}"
      local u1="${norm_base}/install-his-mcp.ps1"
      local u2="${norm_base}/static/downloads/dfhis/install-his-mcp.ps1"
      local is_priv=0
      if printf '%s' "$norm_base" | grep -Eq '^https?://(127\.|localhost([:/]|$)|192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)'; then
        is_priv=1
      fi
      local downloaded=0
      if download_ps1_in_windows_bash "$u1" "$ps1_to_run" "$is_priv" 5 30; then
        downloaded=1
      elif [ "$norm_base" = "${norm_base%/static/downloads/dfhis}" ] && download_ps1_in_windows_bash "$u2" "$ps1_to_run" "$is_priv" 5 30; then
        downloaded=1
      fi
      if [ "$downloaded" != "1" ]; then
        printf '[ERROR] 无法从显式源 %s 下载同源 install-his-mcp.ps1（Fail-Closed，绝不漂移至默认源）。\n' "$base_url" >&2
        return 1
      fi
    else
      local lan_u="${lan_base_url%/}/install-his-mcp.ps1"
      local ext_u="${ext_base_url%/}/install-his-mcp.ps1"
      if ! download_ps1_in_windows_bash "$lan_u" "$ps1_to_run" 1 2 5; then
        printf '  [INFO] 公司内网源不可达，自动回落外网正式源拉取 install-his-mcp.ps1...\n'
        if ! download_ps1_in_windows_bash "$ext_u" "$ps1_to_run" 0 5 30; then
          printf '[ERROR] 无法从内网源（%s）或外网源（%s）下载 install-his-mcp.ps1。\n' "$lan_u" "$ext_u" >&2
          return 1
        fi
      fi
    fi
  fi

  local ps1_win_path zip_win manifest_win home_win cua_offline_win
  ps1_win_path="$(to_windows_path "$ps1_to_run")"
  zip_win="$(to_windows_path "$zip_path")"
  manifest_win="$(to_windows_path "$manifest_path")"
  cua_offline_win="$(to_windows_path "$cua_offline_dir")"
  home_win=""
  if [ "$home_explicit" = "1" ]; then
    home_win="$(to_windows_path "$target_home")"
  fi

  local ps_rc=0
  (
    export HIS_MCP_BASE_URL="$base_url"
    export HIS_MCP_LAN_BASE_URL="$lan_base_url"
    export HIS_MCP_EXTERNAL_BASE_URL="$ext_base_url"
    export HIS_MCP_ZIP_PATH="$zip_win"
    export HIS_MCP_MANIFEST_PATH="$manifest_win"
    export HIS_MCP_MODE="$mode"
    export HIS_MCP_TARGETS="$targets"
    export HIS_MCP_SKIP_CUA_INSTALL="$skip_cua"
    export HIS_MCP_FORCE_CUA_INSTALL="$force_cua"
    export HIS_MCP_NONINTERACTIVE="$non_interactive"
    export HIS_MCP_REQUIRE_NODE="$require_node"
    if [ -n "$node_cmd" ]; then
      export HIS_MCP_NODE_BIN="$(to_windows_path "$node_cmd")"
    else
      unset HIS_MCP_NODE_BIN || true
    fi
    export HIS_MCP_CUA_MIRROR_BASE_URL="$cua_mirror_base_url"
    export HIS_MCP_CUA_LAN_BASE_URL="$cua_lan_base_url"
    export HIS_MCP_CUA_EXTERNAL_BASE_URL="$cua_ext_base_url"
    export HIS_MCP_CUA_OFFLINE_DIR="$cua_offline_win"
    if [ -n "$cua_install_url" ] && [ "$cua_install_url" != "https://cua.ai/driver/install.sh" ]; then
      export HIS_MCP_CUA_INSTALL_URL="$cua_install_url"
    else
      unset HIS_MCP_CUA_INSTALL_URL || true
    fi
    if [ "$home_explicit" = "1" ]; then
      export HIS_MCP_HOME="$home_win"
    else
      unset HIS_MCP_HOME || true
    fi
    "$ps_bin" -NoProfile -ExecutionPolicy Bypass -File "$ps1_win_path" </dev/null
  ) || ps_rc=$?
  return "$ps_rc"
}

detect_python() {
  local cand exe
  for cand in /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3 python3 python; do
    if ! command -v "$cand" >/dev/null 2>&1 && [ ! -x "$cand" ]; then
      continue
    fi
    exe="$("$cand" -c 'import sys; assert sys.version_info >= (3, 7); print(sys.executable)' </dev/null 2>/dev/null || true)"
    exe="$(printf '%s' "$exe" | tail -n 1 | tr -d '\r')"
    if [ -n "$exe" ] && [ -f "$exe" ]; then
      printf '%s\n' "$exe"
      return 0
    fi
  done
  return 1
}

verify_cua_driver_exec() {
  local bin="$1"
  [ -n "$bin" ] && [ -x "$bin" ] && "$bin" --version </dev/null >/dev/null 2>&1
}

detect_cua_driver() {
  local home_dir="$1"
  local isolated_home="${2:-0}"
  local cand

  if [ "$isolated_home" = "1" ]; then
    cand="$home_dir/.local/bin/cua-driver"
    if verify_cua_driver_exec "$cand"; then
      printf '%s\n' "$cand"
      return 0
    fi
    return 1
  fi

  if command -v cua-driver >/dev/null 2>&1; then
    cand="$(command -v cua-driver)"
    if verify_cua_driver_exec "$cand"; then
      printf '%s\n' "$cand"
      return 0
    fi
  fi
  for cand in \
    "$home_dir/.local/bin/cua-driver" \
    /opt/homebrew/bin/cua-driver \
    /usr/local/bin/cua-driver \
    /usr/bin/cua-driver \
    /Applications/CuaDriver.app/Contents/MacOS/cua-driver \
    "$home_dir/Applications/CuaDriver.app/Contents/MacOS/cua-driver"; do
    if verify_cua_driver_exec "$cand"; then
      printf '%s\n' "$cand"
      return 0
    fi
  done
  return 1
}

macos_permissions_missing() {
  local status_text="$1"
  local acc_ok=0 scr_ok=0
  if printf '%s\n' "$status_text" | grep -Ei 'Accessibility.*(on|granted|✅)' >/dev/null 2>&1; then
    acc_ok=1
  fi
  if printf '%s\n' "$status_text" | grep -Ei 'Screen Recording.*(on|granted|✅)' >/dev/null 2>&1; then
    scr_ok=1
  fi
  if [ "$acc_ok" -eq 1 ] && [ "$scr_ok" -eq 1 ]; then
    return 1
  fi
  return 0
}

print_usage() {
  cat <<'EOF'
用法：
  curl -fsSL http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.sh | bash
  bash install-his-mcp.sh [选项]

选项（亦可经同名环境变量传入）：
  --base-url <url>             显式指定技能包源地址（Fail-Closed，失败不漂移，对应 HIS_MCP_BASE_URL）
  --zip-path <file>            离线 dfhis-skill-pack.zip 路径（对应 HIS_MCP_ZIP_PATH）
  --manifest-path <file>       离线 dfhis-skill-pack.json 路径（对应 HIS_MCP_MANIFEST_PATH）
  --mode <core|full>           安装范围：core（默认，仅三 MCP 核心技能）或 full（对应 HIS_MCP_MODE）
  --home <dir>                 目标用户目录（默认 $HOME，对应 HIS_MCP_HOME）
  --targets <csv>              仅同步并注册指定客户端子集（对应 HIS_MCP_TARGETS）
  --cua-mirror-base-url <url>  显式锁定 cua-driver 镜像地址（Fail-Closed，对应 HIS_MCP_CUA_MIRROR_BASE_URL）
  --cua-offline-dir <dir>      离线 cua-driver 镜像目录（Fail-Closed，对应 HIS_MCP_CUA_OFFLINE_DIR）
  --force-cua-install          即使本机已存在 cua-driver 也强制从镜像校验重装/升级（对应 HIS_MCP_FORCE_CUA_INSTALL=1）
  --skip-cua-install           跳过自动安装 cua-driver（对应 HIS_MCP_SKIP_CUA_INSTALL=1）
  --require-node               强制要求本机具备 Node.js >= 18（否则 Fail-Closed 返回非零，对应 HIS_MCP_REQUIRE_NODE=1）
  --node-cmd <path>            显式指定 Node.js >= 18 可执行文件路径（对应 HIS_MCP_NODE_BIN）
  --non-interactive            禁止交互式触发 macOS 权限弹窗（对应 HIS_MCP_NONINTERACTIVE=1）
  -h, --help                   显示此帮助
EOF
}

main() {
  local base_url="${HIS_MCP_BASE_URL:-}"
  local lan_base_url="${HIS_MCP_LAN_BASE_URL:-http://192.168.1.10:18800/static/downloads/dfhis}"
  local ext_base_url="${HIS_MCP_EXTERNAL_BASE_URL:-https://bot-direct.dfounder.cn/static/downloads/dfhis}"
  local zip_path="${HIS_MCP_ZIP_PATH:-}"
  local manifest_path="${HIS_MCP_MANIFEST_PATH:-}"
  local mode="${HIS_MCP_MODE:-core}"
  local home_explicit=0
  local target_home="$HOME"
  if [ -n "${HIS_MCP_HOME:-}" ]; then
    home_explicit=1
    target_home="$HIS_MCP_HOME"
  fi
  local targets="${HIS_MCP_TARGETS:-}"
  local skip_cua="${HIS_MCP_SKIP_CUA_INSTALL:-0}"
  local force_cua="${HIS_MCP_FORCE_CUA_INSTALL:-0}"
  local non_interactive="${HIS_MCP_NONINTERACTIVE:-0}"
  local require_node="${HIS_MCP_REQUIRE_NODE:-0}"
  local node_cmd="${HIS_MCP_NODE_BIN:-}"
  local cua_mirror_base_url="${HIS_MCP_CUA_MIRROR_BASE_URL:-}"
  local cua_lan_base_url="${HIS_MCP_CUA_LAN_BASE_URL:-http://192.168.1.10:18800/static/downloads/dfhis/cua-driver}"
  local cua_ext_base_url="${HIS_MCP_CUA_EXTERNAL_BASE_URL:-https://bot-direct.dfounder.cn/static/downloads/dfhis/cua-driver}"
  local cua_offline_dir="${HIS_MCP_CUA_OFFLINE_DIR:-}"
  local cua_install_url="${HIS_MCP_CUA_INSTALL_URL:-https://cua.ai/driver/install.sh}"

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --base-url) base_url="${2:-}"; shift 2 ;;
      --zip-path) zip_path="${2:-}"; shift 2 ;;
      --manifest-path) manifest_path="${2:-}"; shift 2 ;;
      --mode) mode="${2:-}"; shift 2 ;;
      --home) home_explicit=1; target_home="${2:-}"; shift 2 ;;
      --targets) targets="${2:-}"; shift 2 ;;
      --cua-mirror-base-url) cua_mirror_base_url="${2:-}"; shift 2 ;;
      --cua-offline-dir) cua_offline_dir="${2:-}"; shift 2 ;;
      --force-cua-install) force_cua="1"; shift ;;
      --skip-cua-install) skip_cua="1"; shift ;;
      --require-node) require_node="1"; shift ;;
      --node-cmd) node_cmd="${2:-}"; shift 2 ;;
      --non-interactive) non_interactive="1"; shift ;;
      -h|--help) print_usage; return 0 ;;
      *)
        printf '[ERROR] 未知参数: %s\n' "$1" >&2
        print_usage >&2
        return 2
        ;;
    esac
  done

  # Register cleanup trap BEFORE creating any temporary directory (including Windows Bash delegation)
  trap cleanup_tmp_dir EXIT INT TERM

  if is_windows_shell; then
    local win_uname
    win_uname="$(detect_uname_s)"
    delegate_windows_powershell \
      "$win_uname" \
      "$base_url" \
      "$lan_base_url" \
      "$ext_base_url" \
      "$zip_path" \
      "$manifest_path" \
      "$mode" \
      "$home_explicit" \
      "$target_home" \
      "$targets" \
      "$skip_cua" \
      "$non_interactive" \
      "$cua_mirror_base_url" \
      "$cua_lan_base_url" \
      "$cua_ext_base_url" \
      "$cua_offline_dir" \
      "$cua_install_url" \
      "$force_cua" \
      "$require_node" \
      "$node_cmd"
    return $?
  fi

  printf '[Step 1/5] 检查 Python 3.7+ 与 cua-driver 环境...\n'
  local py_cmd
  if ! py_cmd="$(detect_python)"; then
    printf '[ERROR] 未检测到 Python 3.7+ 运行时，请先安装后重试：\n' >&2
    if [ "$(uname -s)" = "Darwin" ]; then
      printf '  macOS 推荐安装：brew install python@3.12\n' >&2
      printf '  或前往下载：https://www.python.org/downloads/macos/\n' >&2
    else
      printf '  Linux 推荐安装：sudo apt-get install -y python3  或  sudo dnf install -y python3\n' >&2
    fi
    return 1
  fi
  _HIS_MCP_PY_CMD="$py_cmd"
  printf '  Python: %s\n' "$py_cmd"

  _HIS_MCP_TMP_DIR="$(make_safe_tmp_dir)"
  local tmp_dir="$_HIS_MCP_TMP_DIR"

  local engine_py="$tmp_dir/deploy_engine.py"
  cat <<'HIS_MCP_ENGINE_EOF' > "$engine_py"
#!/usr/bin/env python3
import argparse
import ctypes
import hashlib
import json
import os
import platform
import re
import shutil
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

CORE_SKILLS = ('desktop-computer-use', 'todesk-remote-terminal', 'his-plugin-dev')
REQUIRED_CORE_ENTRIES = (
    'desktop-computer-use/scripts/cua_mcp_guard.py',
    'desktop-computer-use/scripts/register_mcp.py',
    'todesk-remote-terminal/scripts/mcp_server.py',
    'todesk-remote-terminal/scripts/register_mcp.py',
    'his-plugin-dev/scripts/mcp_server.mjs',
    'his-plugin-dev/scripts/register_mcp.py',
)
MIN_NODE_MAJOR = 18
EXPECTED_PLUGIN_DEV_TOOL_COUNT = 14
SKIP_NAMES = frozenset({'__pycache__', '.DS_Store', '.bundle-manifest.json', '.keepers.local.md'})
VALID_TARGETS = (
    'antigravity',
    'gemini',
    'claude',
    'codex',
    'cursor',
    'workbuddy',
    'workbuddy-ai',
    'codebuddy',
    'qoder',
)
CLIENT_SKILL_SPECS = (
    ('workbuddy', ('.workbuddy',), ('.workbuddy', 'skills')),
    ('workbuddy-ai', ('.workbuddy-ai',), ('.workbuddy-ai', 'skills')),
    ('codebuddy', ('.codebuddy',), ('.codebuddy', 'skills')),
    ('qoder', ('.qoder',), ('.qoder', 'skills')),
    ('cursor', ('.cursor',), ('.cursor', 'skills')),
    ('claude', ('.claude',), ('.claude', 'skills')),
    ('codex', ('.codex',), ('.codex', 'skills')),
    ('gemini', ('.gemini',), ('.gemini', 'skills')),
    ('antigravity', ('.gemini', 'config'), ('.gemini', 'config', 'skills')),
)
ALLOWED_CUA_LICENSES = frozenset({'MIT', 'Apache-2.0'})
DOWNLOAD_TIMEOUT_SEC = 180
HANDSHAKE_TIMEOUT_SEC = 15


class CuaIntegrityError(RuntimeError):
    """Fail-closed integrity/compliance/explicit-mirror error (must abort with rc=2)."""


def _is_private_or_loopback_host(host):
    h = (host or '').strip().lower()
    if h.startswith('[') and h.endswith(']'):
        h = h[1:-1]
    if h in ('localhost', '::1'):
        return True
    m = re.match(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$', h)
    if not m:
        return False
    a, b, c, d = (int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4)))
    if a > 255 or b > 255 or c > 255 or d > 255:
        return False
    if a == 127 or a == 10:
        return True
    if a == 192 and b == 168:
        return True
    if a == 172 and 16 <= b <= 31:
        return True
    return False


def _should_bypass_proxy(url, force_no_proxy=False):
    if force_no_proxy:
        return True
    try:
        host = (urllib.parse.urlparse(url).hostname or '').lower()
    except Exception:
        host = ''
    return _is_private_or_loopback_host(host)


def _make_opener(url, force_no_proxy=False):
    if _should_bypass_proxy(url, force_no_proxy=force_no_proxy):
        return urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener()


def _has_system_proxy():
    try:
        return bool(urllib.request.getproxies())
    except Exception:
        return False


def _find_windows_curl_exe():
    if os.name != 'nt':
        return None
    sys_root = os.environ.get('SystemRoot') or r'C:\Windows'
    cand = os.path.join(sys_root, 'System32', 'curl.exe')
    if os.path.isfile(cand):
        return cand
    return shutil.which('curl.exe')


def _curl_download_windows(url, dest_path, connect_timeout=10, max_time=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=False):
    curl_exe = _find_windows_curl_exe()
    if not curl_exe:
        return False, 'curl.exe not found'
    schemes = [True] if force_no_proxy else [False, True]
    last_err = ''
    for no_proxy in schemes:
        cmd = [
            curl_exe,
            '-fsSL',
            '--ssl-no-revoke',
            '--connect-timeout',
            str(max(1, int(connect_timeout))),
            '--max-time',
            str(max(5, int(max_time))),
        ]
        if no_proxy:
            cmd.extend(['--noproxy', '*'])
        cmd.extend([url, '-o', dest_path])
        try:
            proc = subprocess.run(cmd, capture_output=True, encoding='utf-8', errors='replace', timeout=max_time + 15)
            if proc.returncode == 0 and os.path.isfile(dest_path):
                return True, 'ok'
            last_err = (proc.stderr or proc.stdout or f'curl rc={proc.returncode}').strip()
        except Exception as exc:
            last_err = str(exc)
    return False, last_err


def _candidate_pairs_for_base(base_url):
    base = base_url.strip().rstrip('/')
    if base.endswith('/dfhis-skill-pack.json'):
        parent = base[:-len('/dfhis-skill-pack.json')]
        return [(base, parent + '/dfhis-skill-pack.zip')]
    pairs = [(base + '/dfhis-skill-pack.json', base + '/dfhis-skill-pack.zip')]
    if not base.endswith('/static/downloads/dfhis'):
        sub = base + '/static/downloads/dfhis'
        pairs.append((sub + '/dfhis-skill-pack.json', sub + '/dfhis-skill-pack.zip'))
    return pairs


def _probe_manifest_url_once(manifest_url, connect_timeout, total_timeout, force_no_proxy=False):
    opener = _make_opener(manifest_url, force_no_proxy=force_no_proxy)
    req = urllib.request.Request(
        manifest_url,
        headers={
            'Range': 'bytes=0-511',
            'Accept-Encoding': 'identity',
            'User-Agent': 'his-mcp-standalone-installer/1.0',
        },
    )
    t0 = time.monotonic()
    try:
        with opener.open(req, timeout=connect_timeout) as resp:
            status = getattr(resp, 'status', None) or resp.getcode()
            if status not in (200, 206):
                return False, int(status or 0), f'HTTP {status}'
            buf = bytearray()
            while len(buf) < 4096:
                if time.monotonic() - t0 > total_timeout:
                    return False, int(status), f'probe timeout > {total_timeout}s'
                chunk = resp.read(min(1024, 4096 - len(buf)))
                if not chunk:
                    break
                buf.extend(chunk)
            prefix = buf.decode('utf-8', errors='replace')
            if '"skillPackId"' in prefix and '"dfhis"' in prefix and '"files"' in prefix:
                return True, int(status), 'ok'
            return False, int(status), '响应前段缺少 skillPackId/dfhis/files 标记'
    except urllib.error.HTTPError as exc:
        return False, int(exc.code), f'HTTP {exc.code}'
    except (urllib.error.URLError, socket.timeout, TimeoutError, OSError) as exc:
        return False, 0, str(exc)


def _probe_manifest_url(manifest_url, connect_timeout, total_timeout, force_no_proxy=False):
    bypass = _should_bypass_proxy(manifest_url, force_no_proxy=force_no_proxy)
    ok, status, reason = _probe_manifest_url_once(
        manifest_url, connect_timeout, total_timeout, force_no_proxy=bypass
    )
    if not ok and status == 0 and not bypass and _has_system_proxy():
        print('  [INFO] 检测到系统代理连接异常，已自动切换直连重试...')
        ok2, status2, reason2 = _probe_manifest_url_once(
            manifest_url, connect_timeout, total_timeout, force_no_proxy=True
        )
        if ok2:
            return True, status2, 'ok-direct-fallback'
        return False, status2, f'{reason}; direct={reason2}'
    return ok, status, reason


def _resolve_online_source(explicit_base, lan_base, ext_base):
    if explicit_base:
        pairs = _candidate_pairs_for_base(explicit_base)
        attempts = []
        for idx, (m_url, z_url) in enumerate(pairs):
            no_proxy = _should_bypass_proxy(m_url)
            ok, status, reason = _probe_manifest_url(
                m_url,
                connect_timeout=3 if no_proxy else 5,
                total_timeout=5 if no_proxy else 8,
                force_no_proxy=no_proxy,
            )
            attempts.append(f'{m_url} -> {reason}')
            if ok:
                used_no_proxy = no_proxy or reason == 'ok-direct-fallback'
                return 'explicit', m_url, z_url, used_no_proxy, status
            if idx == 0 and status == 404 and len(pairs) > 1:
                continue
            break
        raise RuntimeError(
            '显式指定的 HIS_MCP_BASE_URL 不可达（Fail-Closed，绝不自动漂移至默认源）：'
            + ' ; '.join(attempts)
        )

    lan_m, lan_z = _candidate_pairs_for_base(lan_base)[0]
    ok_lan, status_lan, reason_lan = _probe_manifest_url(
        lan_m, connect_timeout=2, total_timeout=3, force_no_proxy=True
    )
    if ok_lan:
        return 'lan', lan_m, lan_z, True, status_lan

    print(f'  [INFO] 公司内网源不可达（{reason_lan}），自动回落外网正式源...')
    ext_m, ext_z = _candidate_pairs_for_base(ext_base)[0]
    ext_no_proxy = _should_bypass_proxy(ext_m, force_no_proxy=False)
    ok_ext, status_ext, reason_ext = _probe_manifest_url(
        ext_m, connect_timeout=5, total_timeout=8, force_no_proxy=ext_no_proxy
    )
    if ok_ext:
        used_no_proxy = ext_no_proxy or reason_ext == 'ok-direct-fallback'
        return 'external', ext_m, ext_z, used_no_proxy, status_ext

    raise RuntimeError(
        f'内网源与外网源均不可达：内网({lan_m}: {reason_lan})；外网({ext_m}: {reason_ext})'
    )


def _sha256_and_size_file(file_path):
    h = hashlib.sha256()
    total = 0
    with open(file_path, 'rb') as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
            total += len(chunk)
    return total, h.hexdigest().lower()


def _download_file_once(url, dest_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=False):
    opener = _make_opener(url, force_no_proxy=force_no_proxy)
    req = urllib.request.Request(
        url,
        headers={'User-Agent': 'his-mcp-standalone-installer/1.0'},
    )
    t0 = time.monotonic()
    h = hashlib.sha256()
    total = 0
    with opener.open(req, timeout=timeout_sec) as resp, open(dest_path, 'wb') as out:
        status = getattr(resp, 'status', None) or resp.getcode()
        if status not in (200, 206):
            raise RuntimeError(f'下载失败 {url}: HTTP {status}')
        while True:
            if time.monotonic() - t0 > timeout_sec:
                raise RuntimeError(f'下载超时（>{timeout_sec}s）: {url}')
            chunk = resp.read(65536)
            if not chunk:
                break
            out.write(chunk)
            h.update(chunk)
            total += len(chunk)
    return total, h.hexdigest().lower()


def _download_file(url, dest_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=False):
    bypass = _should_bypass_proxy(url, force_no_proxy=force_no_proxy)
    try:
        return _download_file_once(url, dest_path, timeout_sec=timeout_sec, force_no_proxy=bypass)
    except urllib.error.HTTPError:
        raise
    except (urllib.error.URLError, socket.timeout, TimeoutError, OSError) as exc:
        if not bypass and _has_system_proxy():
            print('  [INFO] 检测到系统代理异常，下载自动切换直连重试...')
            try:
                return _download_file_once(url, dest_path, timeout_sec=timeout_sec, force_no_proxy=True)
            except urllib.error.HTTPError:
                raise
            except (urllib.error.URLError, socket.timeout, TimeoutError, OSError) as exc2:
                if os.name == 'nt':
                    ok_c, err_c = _curl_download_windows(
                        url, dest_path, connect_timeout=10, max_time=timeout_sec, force_no_proxy=False
                    )
                    if ok_c:
                        return _sha256_and_size_file(dest_path)
                    raise RuntimeError(f'下载失败 {url}: {exc2}; curl={err_c}')
                raise
        if os.name == 'nt':
            ok_c, err_c = _curl_download_windows(
                url, dest_path, connect_timeout=10, max_time=timeout_sec, force_no_proxy=bypass
            )
            if ok_c:
                return _sha256_and_size_file(dest_path)
            raise RuntimeError(f'下载失败 {url}: {exc}; curl={err_c}')
        raise


def _validate_rel_path(raw_path):
    if not isinstance(raw_path, str) or not raw_path or '\x00' in raw_path:
        raise RuntimeError(f'非法空路径或含空字节路径: {raw_path!r}')
    if raw_path.startswith('/') or raw_path.startswith('\\') or re.match(r'^[A-Za-z]:', raw_path):
        raise RuntimeError(f'拒绝绝对路径或盘符路径: {raw_path!r}')
    norm = raw_path.replace('\\', '/')
    if norm.startswith('/'):
        raise RuntimeError(f'拒绝绝对路径: {raw_path!r}')
    parts = [p for p in norm.split('/') if p != '']
    if not parts:
        raise RuntimeError(f'非法空路径: {raw_path!r}')
    for part in parts:
        if part in ('.', '..'):
            raise RuntimeError(f'拒绝路径穿越条目: {raw_path!r}')
    return '/'.join(parts)


def _is_noise_path(rel_path):
    for part in rel_path.split('/'):
        if part in SKIP_NAMES or part.endswith('.pyc'):
            return True
    return False


def _detect_cua_platform_key(override=''):
    if override and str(override).strip():
        return str(override).strip().lower()
    mach = (platform.machine() or '').strip().lower()
    if os.name == 'nt':
        if mach in ('amd64', 'x86_64', 'x64'):
            return 'windows-x86_64'
        if mach in ('arm64', 'aarch64'):
            return 'windows-arm64'
        return f'windows-{mach or "unknown"}'
    if sys.platform == 'darwin':
        if mach in ('arm64', 'aarch64'):
            return 'darwin-arm64'
        if mach in ('x86_64', 'amd64'):
            return 'darwin-x86_64'
        return f'darwin-{mach or "unknown"}'
    if mach in ('x86_64', 'amd64'):
        return 'linux-x86_64'
    if mach in ('arm64', 'aarch64'):
        return 'linux-arm64'
    return f'linux-{mach or "unknown"}'


def _assert_not_perception_or_agpl(val, label):
    low = str(val or '').lower()
    if 'cua-perception' in low or 'cua_perception' in low or 'agpl' in low:
        raise CuaIntegrityError(f'合规拦截（{label}）：禁止包含 cua-perception 或 AGPL 条目 ({val!r})')


def _validate_cua_manifest(data, platform_key):
    if not isinstance(data, dict):
        raise CuaIntegrityError('cua-driver manifest 根对象不是 JSON Object')
    if type(data.get('schemaVersion')) is not int or data.get('schemaVersion') != 1:
        raise CuaIntegrityError('cua-driver manifest schemaVersion 必须为整数 1')
    if data.get('package') != 'cua-driver':
        raise CuaIntegrityError(f'cua-driver manifest package 不匹配: {data.get("package")!r}')
    version = data.get('version')
    if not isinstance(version, str) or not re.match(r'^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9._-]+)?$', version.strip()):
        raise CuaIntegrityError(f'cua-driver manifest version 非法: {version!r}')
    top_lic = data.get('license')
    if not isinstance(top_lic, str) or top_lic not in ALLOWED_CUA_LICENSES:
        raise CuaIntegrityError(f'cua-driver manifest 顶层许可证不合规（仅允许 MIT / Apache-2.0）: {top_lic!r}')
    agpl_flag = data.get('agplFreeConfirmed')
    if type(agpl_flag) is not bool or agpl_flag is not True:
        raise CuaIntegrityError(f'cua-driver manifest 缺少严格布尔值 agplFreeConfirmed=true: {agpl_flag!r}')

    platforms = data.get('platforms')
    if not isinstance(platforms, dict):
        raise CuaIntegrityError('cua-driver manifest 缺少 platforms 映射')
    pinfo = platforms.get(platform_key)
    if not isinstance(pinfo, dict):
        raise CuaIntegrityError(f'cua-driver manifest 未包含当前平台 {platform_key!r}')

    plat_lic = pinfo.get('license')
    if not isinstance(plat_lic, str) or plat_lic not in ALLOWED_CUA_LICENSES:
        raise CuaIntegrityError(f'cua-driver 平台许可证不合规（仅允许 MIT / Apache-2.0）: {plat_lic!r}')

    arch_fmt = pinfo.get('archiveFormat')
    if arch_fmt not in ('zip', 'tar.gz'):
        raise CuaIntegrityError(f'cua-driver archiveFormat 非法: {arch_fmt!r}')

    filename = pinfo.get('filename')
    if (
        not isinstance(filename, str)
        or not filename
        or '/' in filename
        or '\\' in filename
        or '..' in filename
        or '\x00' in filename
        or not re.match(r'^[A-Za-z0-9._-]+$', filename)
    ):
        raise CuaIntegrityError(f'cua-driver filename 非法: {filename!r}')
    expected_ext = '.zip' if arch_fmt == 'zip' else '.tar.gz'
    if not filename.endswith(expected_ext):
        raise CuaIntegrityError(f'cua-driver filename ({filename}) 与 archiveFormat ({arch_fmt}) 不匹配')
    _assert_not_perception_or_agpl(filename, 'filename')

    sha = pinfo.get('sha256')
    if not isinstance(sha, str) or not re.match(r'^[a-fA-F0-9]{64}$', sha.strip()):
        raise CuaIntegrityError(f'cua-driver sha256 格式非法: {sha!r}')

    size = pinfo.get('size')
    if type(size) is not int or size <= 0:
        raise CuaIntegrityError(f'cua-driver size 必须为正整数: {size!r}')

    try:
        bin_rel = _validate_rel_path(pinfo.get('binaryRelPath'))
    except RuntimeError as exc:
        raise CuaIntegrityError(f'cua-driver binaryRelPath 非法: {exc}')
    _assert_not_perception_or_agpl(bin_rel, 'binaryRelPath')

    companions = []
    if 'companionRelPaths' in pinfo and pinfo['companionRelPaths'] is not None:
        raw_comp = pinfo['companionRelPaths']
        if not isinstance(raw_comp, list):
            raise CuaIntegrityError('cua-driver companionRelPaths 必须为数组')
        for item in raw_comp:
            try:
                rel = _validate_rel_path(item)
            except RuntimeError as exc:
                raise CuaIntegrityError(f'cua-driver companionRelPaths 条目非法: {exc}')
            _assert_not_perception_or_agpl(rel, 'companionRelPaths')
            companions.append(rel)

    app_bundle_rel = ''
    if 'appBundleRelPath' in pinfo and pinfo['appBundleRelPath'] is not None:
        try:
            app_bundle_rel = _validate_rel_path(pinfo['appBundleRelPath'])
        except RuntimeError as exc:
            raise CuaIntegrityError(f'cua-driver appBundleRelPath 非法: {exc}')
        _assert_not_perception_or_agpl(app_bundle_rel, 'appBundleRelPath')

    return {
        'version': version.strip(),
        'license': plat_lic,
        'filename': filename,
        'sha256': sha.strip().lower(),
        'size': size,
        'archiveFormat': arch_fmt,
        'binaryRelPath': bin_rel,
        'companionRelPaths': companions,
        'appBundleRelPath': app_bundle_rel,
    }


def _fetch_cua_manifest_http(manifest_url, connect_timeout, total_timeout, force_no_proxy=False):
    bypass = _should_bypass_proxy(manifest_url, force_no_proxy=force_no_proxy)

    def _try_once(no_proxy):
        opener = _make_opener(manifest_url, force_no_proxy=no_proxy)
        req = urllib.request.Request(
            manifest_url,
            headers={'Accept': 'application/json', 'User-Agent': 'his-mcp-standalone-installer/1.0'},
        )
        t0 = time.monotonic()
        try:
            with opener.open(req, timeout=connect_timeout) as resp:
                status = getattr(resp, 'status', None) or resp.getcode()
                if status not in (200, 206):
                    return False, int(status or 0), None, f'HTTP {status}'
                buf = bytearray()
                while True:
                    if time.monotonic() - t0 > total_timeout:
                        return False, 0, None, f'manifest timeout > {total_timeout}s'
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    buf.extend(chunk)
                    if len(buf) > 1024 * 1024:
                        raise CuaIntegrityError('cua-driver manifest.json 超过 1 MiB 安全上限')
                return True, int(status), bytes(buf), 'ok'
        except urllib.error.HTTPError as exc:
            return False, int(exc.code), None, f'HTTP {exc.code}'
        except (urllib.error.URLError, socket.timeout, TimeoutError, OSError) as exc:
            return False, 0, None, str(exc)

    ok, status, raw_bytes, reason = _try_once(bypass)
    if ok:
        return True, status, raw_bytes, bypass, 'ok'
    if status == 0 and not bypass and _has_system_proxy():
        print('  [INFO] 检测到系统代理异常，cua-driver 镜像探测自动切换直连重试...')
        ok2, status2, raw2, reason2 = _try_once(True)
        if ok2:
            return True, status2, raw2, True, 'ok-direct-fallback'
        reason = f'{reason}; direct={reason2}'
        status = status2
    if status == 0 and os.name == 'nt':
        with tempfile.TemporaryDirectory(prefix='his-cua-mf-') as td:
            mf_tmp = os.path.join(td, 'manifest.json')
            ok_c, err_c = _curl_download_windows(
                manifest_url, mf_tmp, connect_timeout=connect_timeout, max_time=total_timeout, force_no_proxy=bypass
            )
            if ok_c:
                with open(mf_tmp, 'rb') as f:
                    return True, 200, f.read(), bypass, 'ok-curl-fallback'
            reason = f'{reason}; curl={err_c}'
    return False, status, None, bypass, reason


def _preaudit_and_extract_cua_archive(archive_path, fmt, spec, extract_root):
    real_extract = os.path.realpath(extract_root)
    required_files = [spec['binaryRelPath'], *spec['companionRelPaths']]
    app_bundle_rel = spec.get('appBundleRelPath') or ''

    if fmt == 'zip':
        try:
            zf_obj = zipfile.ZipFile(archive_path, 'r')
        except Exception as exc:
            raise CuaIntegrityError(f'cua-driver zip 归档损坏: {exc}')
        with zf_obj as zf:
            audited = {}
            dirs_seen = set()
            for info in zf.infolist():
                mode_bits = (info.external_attr >> 16) & 0o170000
                if mode_bits == 0o120000:
                    raise CuaIntegrityError(f'安全拦截：cua-driver zip 包含符号链接条目 {info.filename!r}')
                if mode_bits not in (0, 0o100000, 0o040000):
                    raise CuaIntegrityError(f'安全拦截：cua-driver zip 包含非常规文件条目 {info.filename!r}')
                raw_name = info.filename
                if info.is_dir():
                    stripped = raw_name.rstrip('/\\')
                    if stripped:
                        try:
                            rel_d = _validate_rel_path(stripped)
                        except RuntimeError as exc:
                            raise CuaIntegrityError(f'安全拦截：cua-driver zip 目录条目非法: {exc}')
                        _assert_not_perception_or_agpl(rel_d, 'zip-entry')
                        dirs_seen.add(rel_d)
                    continue
                try:
                    rel = _validate_rel_path(raw_name)
                except RuntimeError as exc:
                    raise CuaIntegrityError(f'安全拦截：cua-driver zip 条目非法: {exc}')
                _assert_not_perception_or_agpl(rel, 'zip-entry')
                if rel in audited:
                    raise CuaIntegrityError(f'安全拦截：cua-driver zip 存在重复条目 {rel!r}')
                audited[rel] = info

            missing_req = [r for r in required_files if r not in audited]
            if missing_req:
                raise CuaIntegrityError(f'cua-driver zip 缺失声明文件: {", ".join(missing_req)}')
            if app_bundle_rel:
                has_app = app_bundle_rel in dirs_seen or any(k.startswith(app_bundle_rel + '/') for k in audited)
                if not has_app:
                    raise CuaIntegrityError(f'cua-driver zip 缺失声明应用包: {app_bundle_rel}')

            for rel, info in audited.items():
                out_path = os.path.join(extract_root, *rel.split('/'))
                os.makedirs(os.path.dirname(out_path), exist_ok=True)
                real_parent = os.path.realpath(os.path.dirname(out_path))
                if not (real_parent == real_extract or real_parent.startswith(real_extract + os.sep)):
                    raise CuaIntegrityError(f'安全拦截：cua-driver 解包目标越界 {rel!r}')
                with zf.open(info, 'r') as src, open(out_path, 'wb') as dst:
                    while True:
                        chunk = src.read(65536)
                        if not chunk:
                            break
                        dst.write(chunk)
                if os.name != 'nt':
                    unix_mode = (info.external_attr >> 16) & 0o777
                    if unix_mode & 0o111 or rel == spec['binaryRelPath']:
                        os.chmod(out_path, (unix_mode & 0o777) | 0o755)
    else:
        try:
            tf_obj = tarfile.open(archive_path, 'r:gz')
        except Exception as exc:
            raise CuaIntegrityError(f'cua-driver tar.gz 归档损坏: {exc}')
        with tf_obj as tf:
            audited = {}
            dirs_seen = set()
            for m in tf.getmembers():
                if m.issym() or m.islnk() or m.ischr() or m.isblk() or m.isfifo() or m.isdev():
                    raise CuaIntegrityError(f'安全拦截：cua-driver tar.gz 包含符号链接/硬链接/设备文件 {m.name!r}')
                if not (m.isfile() or m.isdir()):
                    raise CuaIntegrityError(f'安全拦截：cua-driver tar.gz 包含未知类型条目 {m.name!r}')
                raw_name = m.name
                if raw_name in ('.', './'):
                    continue
                if raw_name.startswith('./'):
                    raw_name = raw_name[2:]
                if m.isdir():
                    stripped = raw_name.rstrip('/\\')
                    if stripped:
                        try:
                            rel_d = _validate_rel_path(stripped)
                        except RuntimeError as exc:
                            raise CuaIntegrityError(f'安全拦截：cua-driver tar.gz 目录条目非法: {exc}')
                        _assert_not_perception_or_agpl(rel_d, 'tar-entry')
                        dirs_seen.add(rel_d)
                    continue
                try:
                    rel = _validate_rel_path(raw_name)
                except RuntimeError as exc:
                    raise CuaIntegrityError(f'安全拦截：cua-driver tar.gz 条目非法: {exc}')
                _assert_not_perception_or_agpl(rel, 'tar-entry')
                if rel in audited:
                    raise CuaIntegrityError(f'安全拦截：cua-driver tar.gz 存在重复条目 {rel!r}')
                audited[rel] = m

            missing_req = [r for r in required_files if r not in audited]
            if missing_req:
                raise CuaIntegrityError(f'cua-driver tar.gz 缺失声明文件: {", ".join(missing_req)}')
            if app_bundle_rel:
                has_app = app_bundle_rel in dirs_seen or any(k.startswith(app_bundle_rel + '/') for k in audited)
                if not has_app:
                    raise CuaIntegrityError(f'cua-driver tar.gz 缺失声明应用包: {app_bundle_rel}')

            for rel, m in audited.items():
                out_path = os.path.join(extract_root, *rel.split('/'))
                os.makedirs(os.path.dirname(out_path), exist_ok=True)
                real_parent = os.path.realpath(os.path.dirname(out_path))
                if not (real_parent == real_extract or real_parent.startswith(real_extract + os.sep)):
                    raise CuaIntegrityError(f'安全拦截：cua-driver 解包目标越界 {rel!r}')
                src = tf.extractfile(m)
                if src is None:
                    raise CuaIntegrityError(f'无法读取 tar.gz 文件内容: {rel!r}')
                with src, open(out_path, 'wb') as dst:
                    while True:
                        chunk = src.read(65536)
                        if not chunk:
                            break
                        dst.write(chunk)
                if os.name != 'nt':
                    mode_bits = (m.mode & 0o777) | 0o600
                    if rel == spec['binaryRelPath']:
                        mode_bits |= 0o755
                    os.chmod(out_path, mode_bits)

    for rel in required_files:
        p = os.path.join(extract_root, *rel.split('/'))
        rp = os.path.realpath(p)
        if not (rp.startswith(real_extract + os.sep) and os.path.isfile(rp)):
            raise CuaIntegrityError(f'安全拦截：声明文件越界或缺失 {rel!r}')
    if app_bundle_rel:
        ap = os.path.join(extract_root, *app_bundle_rel.split('/'))
        rap = os.path.realpath(ap)
        if not (rap.startswith(real_extract + os.sep) and os.path.isdir(rap)):
            raise CuaIntegrityError(f'安全拦截：声明应用包越界或缺失 {app_bundle_rel!r}')


def _verify_cua_binary_runs(bin_path):
    try:
        proc = subprocess.run(
            [bin_path, '--version'],
            capture_output=True,
            encoding='utf-8',
            errors='replace',
            timeout=10,
        )
    except Exception as exc:
        raise CuaIntegrityError(f'cua-driver 可执行校验失败（{bin_path}）: {exc}')
    out = ((proc.stdout or '') + '\n' + (proc.stderr or '')).strip()
    if proc.returncode != 0 or not out:
        raise CuaIntegrityError(f'cua-driver --version 校验失败 (rc={proc.returncode}): {out}')
    return out.splitlines()[0].strip()


def _atomic_replace_files(dst_dir, file_pairs):
    """Atomically swap `[(src_path, dst_filename, is_exec), ...]` inside `dst_dir` with full rollback."""
    os.makedirs(dst_dir, exist_ok=True)
    tag = f'{os.getpid()}.{time.time_ns()}'
    staged = []
    backups = []
    swapped = []
    try:
        for src_path, dst_name, is_exec in file_pairs:
            stg_path = os.path.join(dst_dir, f'.{dst_name}.staging.{tag}')
            shutil.copy2(src_path, stg_path)
            if os.name != 'nt':
                os.chmod(stg_path, 0o755 if is_exec else 0o644)
            staged.append((stg_path, os.path.join(dst_dir, dst_name), dst_name))

        for stg_path, final_path, dst_name in staged:
            bak_path = os.path.join(dst_dir, f'.{dst_name}.old.{tag}')
            if os.path.lexists(final_path):
                os.rename(final_path, bak_path)
                backups.append((bak_path, final_path))
            os.replace(stg_path, final_path)
            swapped.append(final_path)

        for bak_path, _ in backups:
            try:
                if os.path.isdir(bak_path) and not os.path.islink(bak_path):
                    shutil.rmtree(bak_path, ignore_errors=True)
                elif os.path.lexists(bak_path):
                    os.unlink(bak_path)
            except OSError:
                pass
    except Exception as exc:
        for final_path in swapped:
            try:
                if os.path.lexists(final_path):
                    os.unlink(final_path)
            except OSError:
                pass
        for bak_path, final_path in reversed(backups):
            try:
                if os.path.lexists(bak_path) and not os.path.lexists(final_path):
                    os.rename(bak_path, final_path)
            except OSError:
                pass
        raise CuaIntegrityError(
            f'原子落盘 cua-driver 失败（已回滚并保留旧版本，若 Windows 进程占用请先关闭运行中的 cua-driver）: {exc}'
        )
    finally:
        for stg_path, _, _ in staged:
            if os.path.lexists(stg_path):
                try:
                    os.unlink(stg_path)
                except OSError:
                    pass


def _install_cua_from_extracted(extract_root, spec, home_dir, isolated_home):
    staged_bin = os.path.join(extract_root, *spec['binaryRelPath'].split('/'))
    ver_out = _verify_cua_binary_runs(staged_bin)

    app_bundle_rel = spec.get('appBundleRelPath') or ''
    if sys.platform == 'darwin' and not isolated_home and app_bundle_rel:
        app_src = os.path.join(extract_root, *app_bundle_rel.split('/'))
        apps_root = '/Applications'
        if os.path.isdir(app_src) and os.path.isdir(apps_root) and os.access(apps_root, os.W_OK):
            tag = f'{os.getpid()}.{time.time_ns()}'
            app_staging = os.path.join(apps_root, f'.CuaDriver.app.staging.{tag}')
            app_backup = os.path.join(apps_root, f'.CuaDriver.app.old.{tag}')
            app_dest = os.path.join(apps_root, 'CuaDriver.app')
            moved_old = False
            try:
                r_ditto = subprocess.run(['ditto', app_src, app_staging], capture_output=True, text=True, timeout=60)
                if r_ditto.returncode == 0:
                    r_sign = subprocess.run(
                        ['codesign', '--verify', '--deep', '--strict', app_staging],
                        capture_output=True, text=True, timeout=30,
                    )
                    app_staged_bin = os.path.join(app_staging, 'Contents', 'MacOS', 'cua-driver')
                    if r_sign.returncode == 0 and os.path.isfile(app_staged_bin):
                        ver_out = _verify_cua_binary_runs(app_staged_bin)
                        if os.path.lexists(app_dest):
                            os.rename(app_dest, app_backup)
                            moved_old = True
                        os.rename(app_staging, app_dest)
                        if moved_old and os.path.lexists(app_backup):
                            shutil.rmtree(app_backup, ignore_errors=True)
                        local_bin_dir = os.path.join(home_dir, '.local', 'bin')
                        os.makedirs(local_bin_dir, exist_ok=True)
                        final_link = os.path.join(local_bin_dir, 'cua-driver')
                        tmp_link = os.path.join(local_bin_dir, f'.cua-driver.link.{tag}')
                        os.symlink(os.path.join(app_dest, 'Contents', 'MacOS', 'cua-driver'), tmp_link)
                        os.replace(tmp_link, final_link)
                        return final_link, ver_out
            except Exception:
                if moved_old and os.path.lexists(app_backup) and not os.path.lexists(app_dest):
                    try:
                        os.rename(app_backup, app_dest)
                    except OSError:
                        pass
            finally:
                if os.path.lexists(app_staging):
                    shutil.rmtree(app_staging, ignore_errors=True)

    if os.name == 'nt':
        local_app = os.environ.get('LOCALAPPDATA', '').strip()
        if (not isolated_home) and local_app:
            dst_dir = os.path.join(local_app, 'cua-driver', 'bin')
        else:
            dst_dir = os.path.join(home_dir, '.local', 'bin')
        pairs = [(staged_bin, 'cua-driver.exe', True)]
        for rel in spec.get('companionRelPaths') or []:
            src_c = os.path.join(extract_root, *rel.split('/'))
            base_c = os.path.basename(rel)
            if base_c.lower() == 'cua-driver.exe':
                continue
            pairs.append((src_c, base_c, base_c.lower().endswith('.exe')))
        _atomic_replace_files(dst_dir, pairs)
        final_bin = os.path.join(dst_dir, 'cua-driver.exe')
        ver_out = _verify_cua_binary_runs(final_bin)
        return final_bin, ver_out

    dst_dir = os.path.join(home_dir, '.local', 'bin')
    bin_pairs = [(staged_bin, 'cua-driver', True)]
    notice_pairs = []
    for rel in spec.get('companionRelPaths') or []:
        src_c = os.path.join(extract_root, *rel.split('/'))
        base_c = os.path.basename(rel)
        if base_c == 'cua-driver':
            continue
        if base_c in ('LICENSE', 'THIRD_PARTY_NOTICES.md'):
            notice_pairs.append((src_c, base_c, False))
        else:
            bin_pairs.append((src_c, base_c, True))
    _atomic_replace_files(dst_dir, bin_pairs)
    if notice_pairs:
        _atomic_replace_files(os.path.join(home_dir, '.local', 'share', 'cua-driver'), notice_pairs)
    final_bin = os.path.join(dst_dir, 'cua-driver')
    ver_out = _verify_cua_binary_runs(final_bin)
    return final_bin, ver_out


def run_cua_mirror_install(args):
    home_dir = os.path.abspath(os.path.expanduser(args.home))
    isolated_home = bool(args.isolated_home)
    platform_key = _detect_cua_platform_key(args.cua_platform)
    offline_dir = (args.cua_offline_dir or '').strip()
    explicit_mirror = (args.cua_mirror_base_url or '').strip()
    explicit_base = (args.base_url or '').strip()
    lan_base = (args.cua_lan_base_url or '').strip()
    ext_base = (args.cua_external_base_url or '').strip()

    with tempfile.TemporaryDirectory(prefix='his-cua-stage-') as stage_tmp:
        archive_path = ''
        source_kind = ''
        spec = None

        if offline_dir:
            off_root = os.path.abspath(os.path.expanduser(offline_dir))
            mf_path = os.path.join(off_root, 'manifest.json')
            if not os.path.isfile(mf_path):
                raise CuaIntegrityError(f'显式离线 cua-driver 镜像目录缺少 manifest.json: {mf_path}')
            try:
                with open(mf_path, 'r', encoding='utf-8') as f:
                    mf_data = json.load(f)
            except Exception as exc:
                raise CuaIntegrityError(f'离线 cua-driver manifest.json 解析失败: {exc}')
            spec = _validate_cua_manifest(mf_data, platform_key)
            archive_path = os.path.join(off_root, spec['filename'])
            if not os.path.isfile(archive_path):
                raise CuaIntegrityError(f'离线 cua-driver 镜像缺少文件: {archive_path}')
            source_kind = f'offline-mirror ({off_root})'
        elif explicit_mirror:
            mbase = explicit_mirror.rstrip('/')
            if mbase.endswith('/manifest.json'):
                mbase = mbase[:-len('/manifest.json')]
            m_url = mbase + '/manifest.json'
            no_proxy = _should_bypass_proxy(m_url)
            ok, status, raw_bytes, used_no_proxy, reason = _fetch_cua_manifest_http(
                m_url, connect_timeout=3 if no_proxy else 5, total_timeout=10, force_no_proxy=no_proxy
            )
            if not ok:
                raise CuaIntegrityError(
                    f'显式指定的 HIS_MCP_CUA_MIRROR_BASE_URL 不可达（Fail-Closed，绝不漂移）：{m_url} -> {reason}'
                )
            try:
                mf_data = json.loads(raw_bytes.decode('utf-8'))
            except Exception as exc:
                raise CuaIntegrityError(f'cua-driver manifest.json 解析失败（{m_url}）: {exc}')
            spec = _validate_cua_manifest(mf_data, platform_key)
            archive_url = mbase + '/' + spec['filename']
            archive_path = os.path.join(stage_tmp, spec['filename'])
            try:
                _download_file(archive_url, archive_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=used_no_proxy)
            except Exception as exc:
                raise CuaIntegrityError(f'显式镜像下载 cua-driver 归档失败（{archive_url}）: {exc}')
            source_kind = f'explicit-mirror ({mbase})'
        elif explicit_base:
            eb = explicit_base.rstrip('/')
            if eb.endswith('/dfhis-skill-pack.json'):
                eb = eb[:-len('/dfhis-skill-pack.json')]
            cand_bases = [eb + '/cua-driver']
            if not eb.endswith('/static/downloads/dfhis'):
                cand_bases.append(eb + '/static/downloads/dfhis/cua-driver')
            locked = None
            attempts = []
            for idx, cb in enumerate(cand_bases):
                m_url = cb + '/manifest.json'
                no_proxy = _should_bypass_proxy(m_url)
                ok, status, raw_bytes, used_no_proxy, reason = _fetch_cua_manifest_http(
                    m_url, connect_timeout=3 if no_proxy else 5, total_timeout=8, force_no_proxy=no_proxy
                )
                attempts.append(f'{m_url} -> {reason}')
                if ok:
                    locked = (cb, raw_bytes, used_no_proxy)
                    break
                if idx == 0 and status == 404 and len(cand_bases) > 1:
                    continue
                break
            if locked is None:
                print(
                    f'  [INFO] 显式源未托管 cua-driver 镜像（{" ; ".join(attempts)}），绝不漂移至默认源，优雅降级继续步骤 2~5。'
                )
                return 11
            cb, raw_bytes, used_no_proxy = locked
            try:
                mf_data = json.loads(raw_bytes.decode('utf-8'))
            except Exception as exc:
                raise CuaIntegrityError(f'cua-driver manifest.json 解析失败（{cb}/manifest.json）: {exc}')
            spec = _validate_cua_manifest(mf_data, platform_key)
            archive_url = cb + '/' + spec['filename']
            archive_path = os.path.join(stage_tmp, spec['filename'])
            try:
                _download_file(archive_url, archive_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=used_no_proxy)
            except Exception as exc:
                raise CuaIntegrityError(f'下载 cua-driver 归档失败（{archive_url}）: {exc}')
            source_kind = f'explicit-base-mirror ({cb})'
        else:
            lan_clean = lan_base.rstrip('/')
            ext_clean = ext_base.rstrip('/')
            ok_lan, status_lan, raw_lan, np_lan, reason_lan = _fetch_cua_manifest_http(
                lan_clean + '/manifest.json', connect_timeout=2, total_timeout=3, force_no_proxy=True
            )
            locked = None
            if ok_lan:
                locked = ('lan-mirror', lan_clean, raw_lan, True)
            else:
                print(f'  [INFO] 公司内网 cua-driver 镜像不可达（{reason_lan}），尝试外网镜像源...')
                ext_np = _should_bypass_proxy(ext_clean + '/manifest.json', force_no_proxy=False)
                ok_ext, status_ext, raw_ext, np_ext, reason_ext = _fetch_cua_manifest_http(
                    ext_clean + '/manifest.json', connect_timeout=5, total_timeout=8, force_no_proxy=ext_np
                )
                if ok_ext:
                    locked = ('external-mirror', ext_clean, raw_ext, np_ext)
                else:
                    print(f'  [INFO] 外网 cua-driver 镜像不可达（{reason_ext}），将回退官方源尝试安装...')
                    return 10
            skind, mbase, raw_bytes, used_no_proxy = locked
            try:
                mf_data = json.loads(raw_bytes.decode('utf-8'))
            except Exception as exc:
                raise CuaIntegrityError(f'cua-driver manifest.json 解析失败（{mbase}/manifest.json）: {exc}')
            spec = _validate_cua_manifest(mf_data, platform_key)
            archive_url = mbase + '/' + spec['filename']
            archive_path = os.path.join(stage_tmp, spec['filename'])
            try:
                _download_file(archive_url, archive_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=used_no_proxy)
            except Exception as exc:
                raise CuaIntegrityError(f'镜像下载 cua-driver 归档失败（{archive_url}）: {exc}')
            source_kind = f'{skind} ({mbase})'

        actual_size, actual_sha = _sha256_and_size_file(archive_path)
        if actual_size != spec['size']:
            raise CuaIntegrityError(
                f'cua-driver 归档 size 校验失败（{spec["filename"]}）：期望 {spec["size"]} bytes，实际 {actual_size} bytes（已拒装且未修改既有文件）'
            )
        if actual_sha != spec['sha256']:
            raise CuaIntegrityError(
                f'cua-driver 归档 SHA-256 校验失败（{spec["filename"]}）：期望 {spec["sha256"]}，实际 {actual_sha}（已拒装且未修改既有文件）'
            )

        extract_root = os.path.join(stage_tmp, 'extracted')
        os.makedirs(extract_root, exist_ok=True)
        _preaudit_and_extract_cua_archive(archive_path, spec['archiveFormat'], spec, extract_root)
        installed_bin, version_text = _install_cua_from_extracted(extract_root, spec, home_dir, isolated_home)

        result_payload = {
            'ok': True,
            'binary': installed_bin,
            'version': version_text,
            'manifestVersion': spec['version'],
            'license': spec['license'],
            'source': source_kind,
            'platform': platform_key,
            'isolatedHome': isolated_home,
        }
        print('CUA_MIRROR_RESULT=' + json.dumps(result_payload, ensure_ascii=False))
        return 0


def _parse_manifest_file(manifest_path):
    with open(manifest_path, 'r', encoding='utf-8') as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise RuntimeError('manifest 根对象不是 JSON Object')
    if data.get('schemaVersion') != 1 or data.get('skillPackId') != 'dfhis' or not isinstance(data.get('files'), list):
        raise RuntimeError('manifest schema 校验失败（要求 schemaVersion=1, skillPackId="dfhis", files=[]）')
    return data


def _extract_and_verify_pack(zip_path, manifest_data, zip_sha256, mode, unpack_root):
    if manifest_data is not None:
        exp_zip_sha = manifest_data.get('zipSha256')
        if exp_zip_sha:
            if not re.match(r'^[a-fA-F0-9]{64}$', str(exp_zip_sha)) or str(exp_zip_sha).lower() != zip_sha256:
                raise RuntimeError(
                    f'zipSha256 校验失败：期望 {exp_zip_sha}，实际 {zip_sha256}'
                )

    all_entries = {}
    with zipfile.ZipFile(zip_path, 'r') as zf:
        for info in zf.infolist():
            mode_bits = (info.external_attr >> 16) & 0o170000
            if mode_bits == 0o120000:
                raise RuntimeError(f'安全拦截：zip 包含符号链接条目 {info.filename!r}')
            raw_name = info.filename
            if info.is_dir():
                if raw_name.strip('/\\'):
                    _validate_rel_path(raw_name.rstrip('/\\'))
                continue
            rel = _validate_rel_path(raw_name)
            if _is_noise_path(rel):
                continue
            if rel in all_entries:
                raise RuntimeError(f'安全拦截：zip 存在重复路径条目 {rel!r}')
            all_entries[rel] = info

        if mode == 'core':
            target_skills = set(CORE_SKILLS)
        else:
            discovered = set()
            if manifest_data is not None:
                for item in manifest_data['files']:
                    if isinstance(item, dict) and isinstance(item.get('path'), str):
                        rpath = _validate_rel_path(item['path'])
                        if '/' in rpath and not _is_noise_path(rpath):
                            discovered.add(rpath.split('/', 1)[0])
            else:
                for rel in all_entries:
                    if '/' in rel:
                        discovered.add(rel.split('/', 1)[0])
            target_skills = discovered | set(CORE_SKILLS)

        expected_manifest_hashes = None
        if manifest_data is not None:
            expected_manifest_hashes = {}
            for item in manifest_data['files']:
                if not isinstance(item, dict):
                    raise RuntimeError('manifest.files 包含非法条目')
                rpath = _validate_rel_path(str(item.get('path') or ''))
                if _is_noise_path(rpath) or '/' not in rpath:
                    continue
                skill = rpath.split('/', 1)[0]
                if skill not in target_skills:
                    continue
                sha = str(item.get('sha256') or '').strip().lower()
                if not re.match(r'^[a-f0-9]{64}$', sha):
                    raise RuntimeError(f'manifest 文件缺少合法 sha256: {rpath}')
                expected_manifest_hashes[rpath] = sha

            missing_core = [p for p in REQUIRED_CORE_ENTRIES if p not in expected_manifest_hashes]
            if missing_core:
                raise RuntimeError(f'manifest 缺少核心入口声明: {", ".join(missing_core)}')

            missing_in_zip = sorted(set(expected_manifest_hashes.keys()) - set(all_entries.keys()))
            if missing_in_zip:
                raise RuntimeError(
                    f'zip 缺失 manifest 声明文件（共 {len(missing_in_zip)} 项，示例：{", ".join(missing_in_zip[:5])}）'
                )
            to_extract = sorted(expected_manifest_hashes.keys())
        else:
            to_extract = sorted(
                rel for rel in all_entries
                if '/' in rel and rel.split('/', 1)[0] in target_skills
            )

        real_unpack = os.path.realpath(unpack_root)
        extracted_hashes = {}
        for rel in to_extract:
            info = all_entries[rel]
            out_path = os.path.join(unpack_root, *rel.split('/'))
            os.makedirs(os.path.dirname(out_path), exist_ok=True)
            real_out = os.path.realpath(os.path.dirname(out_path))
            if not (real_out == real_unpack or real_out.startswith(real_unpack + os.sep)):
                raise RuntimeError(f'安全拦截：解包目标越界 {rel!r}')
            h = hashlib.sha256()
            with zf.open(info, 'r') as src, open(out_path, 'wb') as dst:
                while True:
                    chunk = src.read(65536)
                    if not chunk:
                        break
                    dst.write(chunk)
                    h.update(chunk)
            actual_sha = h.hexdigest().lower()
            if expected_manifest_hashes is not None and actual_sha != expected_manifest_hashes[rel]:
                raise RuntimeError(
                    f'SHA-256 校验失败（{rel}）：期望 {expected_manifest_hashes[rel]}，实际 {actual_sha}'
                )
            extracted_hashes[rel] = actual_sha
            if os.name != 'nt' and (rel.endswith('.sh') or ('/scripts/' in rel and rel.endswith('.py'))):
                os.chmod(out_path, 0o755)

    missing_core_after = [p for p in REQUIRED_CORE_ENTRIES if p not in extracted_hashes]
    if missing_core_after:
        raise RuntimeError(f'解包后缺少核心入口文件: {", ".join(missing_core_after)}')

    deployed_skills = sorted(s for s in target_skills if os.path.isdir(os.path.join(unpack_root, s)))
    return deployed_skills, len(extracted_hashes)


def is_symlink_or_junction(path):
    if os.path.islink(path):
        return True
    if os.name == 'nt' and os.path.lexists(path):
        try:
            st = os.lstat(path)
            attrs = getattr(st, 'st_file_attributes', 0)
            if attrs & 0x0400:
                return True
        except OSError:
            pass
        try:
            attrs = ctypes.windll.kernel32.GetFileAttributesW(str(path))
            if attrs != -1 and (attrs & 0x0400):
                return True
        except Exception:
            pass
    return False


def remove_link_only(path):
    if os.name == 'nt' and os.path.isdir(path):
        os.rmdir(path)
    else:
        os.unlink(path)


def _same_realpath(p1, p2):
    try:
        return os.path.normcase(os.path.realpath(p1)) == os.path.normcase(os.path.realpath(p2))
    except OSError:
        return False


def _copy_clean_tree(src_dir, dst_dir):
    os.makedirs(dst_dir, exist_ok=True)
    for root, dirs, files in os.walk(src_dir):
        dirs[:] = [d for d in dirs if d not in SKIP_NAMES]
        rel_root = os.path.relpath(root, src_dir)
        out_root = dst_dir if rel_root == '.' else os.path.join(dst_dir, rel_root)
        os.makedirs(out_root, exist_ok=True)
        for fname in files:
            if fname in SKIP_NAMES or fname.endswith('.pyc'):
                continue
            s_file = os.path.join(root, fname)
            d_file = os.path.join(out_root, fname)
            shutil.copy2(s_file, d_file)


def atomic_replace_dir(src_dir, dst_dir):
    parent = os.path.dirname(dst_dir)
    name = os.path.basename(dst_dir)
    os.makedirs(parent, exist_ok=True)
    tag = f'{os.getpid()}.{time.time_ns()}'
    staging = os.path.join(parent, f'.{name}.staging.{tag}')
    backup_old = os.path.join(parent, f'.{name}.old.{tag}')
    moved_old = False
    try:
        _copy_clean_tree(src_dir, staging)
        if is_symlink_or_junction(dst_dir):
            remove_link_only(dst_dir)
        elif os.path.exists(dst_dir):
            os.rename(dst_dir, backup_old)
            moved_old = True
        try:
            os.rename(staging, dst_dir)
        except Exception:
            if moved_old and os.path.exists(backup_old) and not os.path.exists(dst_dir):
                try:
                    os.rename(backup_old, dst_dir)
                except OSError:
                    pass
            raise
        if moved_old and os.path.exists(backup_old):
            shutil.rmtree(backup_old, ignore_errors=True)
    finally:
        if os.path.exists(staging):
            shutil.rmtree(staging, ignore_errors=True)


def parse_targets_csv(raw):
    if not raw or not str(raw).strip():
        return None
    out = []
    seen = set()
    invalid = []
    for item in str(raw).split(','):
        tok = item.strip().lower()
        if not tok:
            continue
        if tok not in VALID_TARGETS:
            invalid.append(tok)
        elif tok not in seen:
            seen.add(tok)
            out.append(tok)
    if invalid:
        raise RuntimeError(f'非法目标客户端: {", ".join(invalid)}；允许值: {", ".join(VALID_TARGETS)}')
    if not out:
        raise RuntimeError('HIS_MCP_TARGETS 不能为空')
    return tuple(out)


def sync_client_skills(home_dir, deployed_skills, selected_targets=None):
    agents_skills = os.path.join(home_dir, '.agents', 'skills')
    results = []
    for client, root_parts, skills_parts in CLIENT_SKILL_SPECS:
        if selected_targets is not None and client not in selected_targets:
            continue
        client_root = os.path.join(home_dir, *root_parts)
        client_skills = os.path.join(home_dir, *skills_parts)
        if not os.path.isdir(client_root):
            results.append({'client': client, 'skillsDir': client_skills, 'status': 'skipped-not-installed'})
            continue
        if os.path.exists(client_skills) and _same_realpath(client_skills, agents_skills):
            results.append({'client': client, 'skillsDir': client_skills, 'status': 'already-linked-to-agents'})
            continue

        os.makedirs(client_skills, exist_ok=True)
        replaced_links = []
        synced = []
        for skill in deployed_skills:
            src_skill = os.path.join(agents_skills, skill)
            dst_skill = os.path.join(client_skills, skill)
            if is_symlink_or_junction(dst_skill):
                remove_link_only(dst_skill)
                atomic_replace_dir(src_skill, dst_skill)
                replaced_links.append(skill)
                synced.append(skill)
            elif os.path.exists(dst_skill) and _same_realpath(dst_skill, src_skill):
                continue
            else:
                atomic_replace_dir(src_skill, dst_skill)
                synced.append(skill)
        results.append({
            'client': client,
            'skillsDir': client_skills,
            'status': 'synced',
            'syncedSkills': synced,
            'replacedSymlinks': replaced_links,
        })
    return results


def run_registrar(py_cmd, script_path, home_dir, targets_csv=None):
    cmd = [py_cmd, '-I', '-X', 'utf8', script_path, '--home', home_dir, '--python-cmd', py_cmd, '--json']
    if targets_csv:
        cmd.extend(['--targets', targets_csv])
    proc = subprocess.run(cmd, capture_output=True, encoding='utf-8', errors='replace', timeout=30)
    data = None
    if proc.stdout.strip():
        try:
            data = json.loads(proc.stdout)
        except Exception:
            data = None
    if not isinstance(data, dict):
        return {
            'ok': False,
            'error': (proc.stderr or proc.stdout or f'exit code {proc.returncode}').strip(),
            'targets': [],
        }
    if proc.returncode != 0:
        data['ok'] = False
    return data


def _is_windows_store_stub(path):
    if not path:
        return False
    norm = str(path).replace('/', '\\').lower()
    return '\\microsoft\\windowsapps\\' in norm


def _probe_node_ge18(node_bin):
    if not node_bin:
        return None
    raw = str(node_bin).strip()
    if os.name == 'nt' and _is_windows_store_stub(raw):
        return None
    snippet = (
        'const v=process.versions.node.split(".").map(Number);'
        'if(!v[0]||v[0]<18)process.exit(2);'
        'console.log(process.versions.node+"|"+process.execPath);'
    )
    try:
        proc = subprocess.run(
            [raw, '-e', snippet],
            capture_output=True,
            encoding='utf-8',
            errors='replace',
            timeout=5,
        )
        if proc.returncode != 0:
            return None
        lines = [ln.strip() for ln in (proc.stdout or '').splitlines() if ln.strip()]
        if not lines or '|' not in lines[-1]:
            return None
        ver_s, exe = lines[-1].split('|', 1)
        m = re.match(r'^v?(\d+)\.(\d+)\.(\d+)', ver_s.strip())
        if not m:
            return None
        ver = (int(m.group(1)), int(m.group(2)), int(m.group(3)))
        exe = exe.strip()
        if ver[0] < MIN_NODE_MAJOR or not exe or not os.path.isfile(exe):
            return None
        if os.name == 'nt' and _is_windows_store_stub(exe):
            return None
        return {'path': exe, 'version': ver, 'versionStr': ver_s.strip()}
    except Exception:
        return None


def detect_node_ge18(home_dir, explicit_node=''):
    if explicit_node:
        return _probe_node_ge18(explicit_node)

    cands = []
    seen = set()

    def _add(p):
        if not p:
            return
        key = p.replace('/', '\\').lower() if os.name == 'nt' else p
        if key in seen:
            return
        if os.name == 'nt' and _is_windows_store_stub(p):
            return
        if os.path.isfile(p):
            seen.add(key)
            cands.append(p)

    exe_name = 'node.exe' if os.name == 'nt' else 'node'
    raw_path = os.environ.get('PATH') or os.environ.get('Path') or ''
    for entry in raw_path.split(os.pathsep):
        d = entry.strip().strip('"')
        if d:
            _add(os.path.join(d, exe_name))

    if os.name == 'nt':
        pf = os.environ.get('ProgramFiles') or ''
        pf86 = os.environ.get('ProgramFiles(x86)') or ''
        lapp = os.environ.get('LOCALAPPDATA') or ''
        for p in (
            os.path.join(pf, 'nodejs', 'node.exe') if pf else '',
            os.path.join(pf86, 'nodejs', 'node.exe') if pf86 else '',
            os.path.join(lapp, 'Programs', 'nodejs', 'node.exe') if lapp else '',
            os.path.join(home_dir, '.volta', 'bin', 'node.exe'),
            'C:\\nodejs\\node.exe',
        ):
            _add(p)
        for dotdir in ('.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'):
            vroot = os.path.join(home_dir, dotdir, 'binaries', 'node', 'versions')
            if os.path.isdir(vroot):
                try:
                    for vname in sorted(os.listdir(vroot), reverse=True):
                        _add(os.path.join(vroot, vname, 'node.exe'))
                        _add(os.path.join(vroot, vname, 'bin', 'node.exe'))
                except OSError:
                    pass
    else:
        for p in ('/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'):
            _add(p)
        nvm_root = os.path.join(home_dir, '.nvm', 'versions', 'node')
        if os.path.isdir(nvm_root):
            try:
                for vname in sorted(os.listdir(nvm_root), reverse=True):
                    _add(os.path.join(nvm_root, vname, 'bin', 'node'))
            except OSError:
                pass
        _add(os.path.join(home_dir, '.volta', 'bin', 'node'))
        for dotdir in ('.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'):
            vroot = os.path.join(home_dir, dotdir, 'binaries', 'node', 'versions')
            if os.path.isdir(vroot):
                try:
                    for vname in sorted(os.listdir(vroot), reverse=True):
                        _add(os.path.join(vroot, vname, 'bin', 'node'))
                except OSError:
                    pass

    best = None
    for cand in cands:
        info = _probe_node_ge18(cand)
        if not info:
            continue
        if best is None or info['version'] > best['version']:
            best = info
    return best


def run_node_registrar(py_cmd, script_path, home_dir, node_cmd, targets_csv=None):
    cmd = [py_cmd, '-I', '-X', 'utf8', script_path, '--home', home_dir, '--node-cmd', node_cmd, '--json']
    if targets_csv:
        cmd.extend(['--targets', targets_csv])
    proc = subprocess.run(cmd, capture_output=True, encoding='utf-8', errors='replace', timeout=30)
    data = None
    if proc.stdout.strip():
        try:
            data = json.loads(proc.stdout)
        except Exception:
            data = None
    if not isinstance(data, dict):
        return {
            'ok': False,
            'error': (proc.stderr or proc.stdout or f'exit code {proc.returncode}').strip(),
            'targets': [],
        }
    if proc.returncode != 0:
        data['ok'] = False
    return data


def probe_node_mcp_stdio(node_cmd, server_script, expected_tool_count=EXPECTED_PLUGIN_DEV_TOOL_COUNT, tool_name='his_plugin_diagnose_env', home_dir=None):
    reqs = [
        {
            'jsonrpc': '2.0',
            'id': 1,
            'method': 'initialize',
            'params': {
                'protocolVersion': '2024-11-05',
                'capabilities': {},
                'clientInfo': {'name': 'his-mcp-installer', 'version': '1.0'},
            },
        },
        {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
        {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
        {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': tool_name, 'arguments': {}}},
    ]
    payload = ('\n'.join(json.dumps(r, ensure_ascii=False) for r in reqs) + '\n').encode('utf-8')
    env = os.environ.copy()
    if home_dir:
        env['HOME'] = home_dir
        env['USERPROFILE'] = home_dir
    try:
        proc = subprocess.run(
            [node_cmd, server_script],
            input=payload,
            capture_output=True,
            env=env,
            timeout=HANDSHAKE_TIMEOUT_SEC,
        )
    except subprocess.TimeoutExpired:
        return {'ok': False, 'error': f'stdio 握手超时（>{HANDSHAKE_TIMEOUT_SEC}s）'}
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}

    responses = {}
    for ln in proc.stdout.decode('utf-8', errors='replace').splitlines():
        ln = ln.strip()
        if not ln:
            continue
        try:
            obj = json.loads(ln)
            if isinstance(obj, dict) and 'id' in obj:
                responses[obj['id']] = obj
        except Exception:
            continue

    init_resp = responses.get(1)
    list_resp = responses.get(2)
    call_resp = responses.get(3)
    if not init_resp or 'result' not in init_resp:
        err = proc.stderr.decode('utf-8', errors='replace').strip()
        return {'ok': False, 'error': f'initialize 握手失败 (rc={proc.returncode}): {err}'}
    if not list_resp or 'result' not in list_resp:
        err = proc.stderr.decode('utf-8', errors='replace').strip()
        return {'ok': False, 'error': f'tools/list 失败 (rc={proc.returncode}): {err}'}
    tools = list_resp['result'].get('tools') or []
    if len(tools) != expected_tool_count:
        return {'ok': False, 'error': f'tools/list 工具数不符: 预期 {expected_tool_count}，实际 {len(tools)}'}
    if not call_resp or 'result' not in call_resp:
        err = proc.stderr.decode('utf-8', errors='replace').strip()
        return {'ok': False, 'error': f'{tool_name} 调用失败 (rc={proc.returncode}): {err}'}

    result_obj = call_resp['result']
    is_err = bool(result_obj.get('isError'))
    content = result_obj.get('content') or []
    body_text = content[0].get('text', '') if content and isinstance(content[0], dict) else ''
    try:
        parsed_body = json.loads(body_text)
    except Exception:
        parsed_body = {'raw': body_text[:400]}

    diag_ok = (not is_err) and isinstance(parsed_body, dict) and bool(parsed_body.get('ok')) and bool(parsed_body.get('sandbox_ready'))
    return {
        'ok': diag_ok,
        'toolCount': len(tools),
        'serverInfo': init_resp['result'].get('serverInfo', {}),
        'body': parsed_body,
        'error': None if diag_ok else f'{tool_name} 自检返回未就绪',
    }


def probe_mcp_stdio(py_cmd, server_script, tool_name, home_dir=None, cua_driver_bin=''):
    reqs = [
        {
            'jsonrpc': '2.0',
            'id': 1,
            'method': 'initialize',
            'params': {
                'protocolVersion': '2024-11-05',
                'capabilities': {},
                'clientInfo': {'name': 'his-mcp-installer', 'version': '1.0'},
            },
        },
        {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
        {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': tool_name, 'arguments': {}}},
    ]
    payload = ('\n'.join(json.dumps(r, ensure_ascii=False) for r in reqs) + '\n').encode('utf-8')
    env = os.environ.copy()
    if home_dir:
        env['HOME'] = home_dir
        env['USERPROFILE'] = home_dir
    if cua_driver_bin and not env.get('CUA_DRIVER_BIN'):
        env['CUA_DRIVER_BIN'] = cua_driver_bin
    try:
        proc = subprocess.run(
            [py_cmd, '-I', '-X', 'utf8', server_script],
            input=payload,
            capture_output=True,
            env=env,
            timeout=HANDSHAKE_TIMEOUT_SEC,
        )
    except subprocess.TimeoutExpired:
        return {'ok': False, 'error': f'stdio 握手超时（>{HANDSHAKE_TIMEOUT_SEC}s）'}
    except Exception as exc:
        return {'ok': False, 'error': str(exc)}

    responses = {}
    for ln in proc.stdout.decode('utf-8', errors='replace').splitlines():
        ln = ln.strip()
        if not ln:
            continue
        try:
            obj = json.loads(ln)
            if isinstance(obj, dict) and 'id' in obj:
                responses[obj['id']] = obj
        except Exception:
            continue

    init_resp = responses.get(1)
    call_resp = responses.get(2)
    if not init_resp or 'result' not in init_resp:
        err = proc.stderr.decode('utf-8', errors='replace').strip()
        return {'ok': False, 'error': f'initialize 握手失败 (rc={proc.returncode}): {err}'}
    if not call_resp or 'result' not in call_resp:
        err = proc.stderr.decode('utf-8', errors='replace').strip()
        return {'ok': False, 'error': f'{tool_name} 调用失败 (rc={proc.returncode}): {err}'}

    result_obj = call_resp['result']
    is_err = bool(result_obj.get('isError'))
    content = result_obj.get('content') or []
    body_text = content[0].get('text', '') if content and isinstance(content[0], dict) else ''
    parsed_body = None
    try:
        parsed_body = json.loads(body_text)
    except Exception:
        parsed_body = {'raw': body_text[:400]}

    return {
        'ok': not is_err,
        'serverInfo': init_resp['result'].get('serverInfo', {}),
        'body': parsed_body,
    }


def main():
    p = argparse.ArgumentParser(description='HIS MCP standalone deployment engine')
    p.add_argument('--cua-mirror-install', action='store_true')
    p.add_argument('--isolated-home', action='store_true')
    p.add_argument('--cua-mirror-base-url', default='')
    p.add_argument('--cua-lan-base-url', default='http://192.168.1.10:18800/static/downloads/dfhis/cua-driver')
    p.add_argument('--cua-external-base-url', default='https://bot-direct.dfounder.cn/static/downloads/dfhis/cua-driver')
    p.add_argument('--cua-offline-dir', default='')
    p.add_argument('--cua-platform', default='')
    p.add_argument('--python-cmd', default='')
    p.add_argument('--home', required=True)
    p.add_argument('--base-url', default='')
    p.add_argument('--lan-base-url', default='http://192.168.1.10:18800/static/downloads/dfhis')
    p.add_argument('--external-base-url', default='https://bot-direct.dfounder.cn/static/downloads/dfhis')
    p.add_argument('--zip-path', default='')
    p.add_argument('--manifest-path', default='')
    p.add_argument('--mode', default='core')
    p.add_argument('--targets', default='')
    p.add_argument('--cua-driver-bin', default='')
    p.add_argument('--cua-driver-note', default='')
    p.add_argument('--require-node', action='store_true')
    p.add_argument('--node-cmd', default='')
    args = p.parse_args()

    if args.cua_mirror_install:
        return run_cua_mirror_install(args)

    if not args.python_cmd.strip():
        print('[ERROR] 缺少必填参数 --python-cmd', file=sys.stderr)
        return 2

    home_dir = os.path.abspath(os.path.expanduser(args.home))
    mode = (args.mode or 'core').strip().lower()
    if mode not in ('core', 'full'):
        print(f'[ERROR] 非法 --mode={mode!r}，仅支持 core 或 full', file=sys.stderr)
        return 2

    selected_targets = parse_targets_csv(args.targets) if args.targets.strip() else None
    targets_csv = ','.join(selected_targets) if selected_targets else None

    print('[Step 2/5] 获取并校验 DFHIS 技能包（SHA-256 + 防穿越 + 可回滚落盘）...')
    source_desc = ''
    manifest_version = ''
    offline_no_manifest = False

    with tempfile.TemporaryDirectory(prefix='his-mcp-stage-') as stage_tmp:
        manifest_data = None
        if args.zip_path.strip():
            zip_file = os.path.abspath(os.path.expanduser(args.zip_path.strip()))
            if not os.path.isfile(zip_file):
                raise RuntimeError(f'离线 zip 不存在: {zip_file}')
            _, zip_sha256 = _sha256_and_size_file(zip_file)
            source_desc = f'offline-zip ({zip_file})'
            if args.manifest_path.strip():
                mf_file = os.path.abspath(os.path.expanduser(args.manifest_path.strip()))
                if not os.path.isfile(mf_file):
                    raise RuntimeError(f'离线 manifest 不存在: {mf_file}')
                manifest_data = _parse_manifest_file(mf_file)
                manifest_version = str(manifest_data.get('version') or '')
            else:
                offline_no_manifest = True
                print('  [WARN] 纯离线 zip 模式未提供 manifest，已跳过逐文件 SHA-256 校验，仍强制执行路径防穿越与核心入口校验。')
        else:
            kind, m_url, z_url, no_proxy, probe_status = _resolve_online_source(
                args.base_url.strip(),
                args.lan_base_url.strip(),
                args.external_base_url.strip(),
            )
            source_desc = f'{kind} ({m_url}, probe HTTP {probe_status})'
            print(f'  已锁定可用源: {source_desc}')
            mf_file = os.path.join(stage_tmp, 'dfhis-skill-pack.json')
            zip_file = os.path.join(stage_tmp, 'dfhis-skill-pack.zip')
            mf_size, _ = _download_file(m_url, mf_file, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=no_proxy)
            zip_size, zip_sha256 = _download_file(z_url, zip_file, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=no_proxy)
            print(f'  下载完成: manifest={mf_size} bytes, zip={zip_size} bytes')
            manifest_data = _parse_manifest_file(mf_file)
            manifest_version = str(manifest_data.get('version') or '')

        unpack_root = os.path.join(stage_tmp, 'unpacked')
        os.makedirs(unpack_root, exist_ok=True)
        deployed_skills, verified_count = _extract_and_verify_pack(
            zip_file, manifest_data, zip_sha256, mode, unpack_root
        )

        agents_skills_dir = os.path.join(home_dir, '.agents', 'skills')
        os.makedirs(agents_skills_dir, exist_ok=True)
        for skill in deployed_skills:
            atomic_replace_dir(os.path.join(unpack_root, skill), os.path.join(agents_skills_dir, skill))
        print(f'  正本落盘完成: {agents_skills_dir}（技能数={len(deployed_skills)}，校验文件数={verified_count}）')

    print('[Step 3/5] 同步技能副本至本机已安装客户端 skills/ 目录...')
    skill_sync_results = sync_client_skills(home_dir, deployed_skills, selected_targets=selected_targets)

    print('[Step 4/5] 幂等注册三 MCP（desktop-cua + his-remote-ops + his-plugin-dev）并清理直连绕过项...')
    cua_reg_script = os.path.join(home_dir, '.agents', 'skills', 'desktop-computer-use', 'scripts', 'register_mcp.py')
    td_reg_script = os.path.join(home_dir, '.agents', 'skills', 'todesk-remote-terminal', 'scripts', 'register_mcp.py')
    plugin_reg_script = os.path.join(home_dir, '.agents', 'skills', 'his-plugin-dev', 'scripts', 'register_mcp.py')
    reg_cua = run_registrar(args.python_cmd, cua_reg_script, home_dir, targets_csv=targets_csv)
    reg_td = run_registrar(args.python_cmd, td_reg_script, home_dir, targets_csv=targets_csv)

    node_info = detect_node_ge18(home_dir, explicit_node=args.node_cmd.strip())
    if node_info:
        reg_plugin = run_node_registrar(args.python_cmd, plugin_reg_script, home_dir, node_info['path'], targets_csv=targets_csv)
    else:
        reg_plugin = {
            'ok': not args.require_node,
            'status': 'skipped-no-node18',
            'error': '未检测到 Node.js >= 18（已设 HIS_MCP_REQUIRE_NODE=1，Fail-Closed 阻断）' if args.require_node else None,
            'targets': [],
        }

    print('[Step 5/5] 执行三 MCP 真实 stdio JSON-RPC 握手自检...')
    cua_srv_script = os.path.join(home_dir, '.agents', 'skills', 'desktop-computer-use', 'scripts', 'cua_mcp_guard.py')
    td_srv_script = os.path.join(home_dir, '.agents', 'skills', 'todesk-remote-terminal', 'scripts', 'mcp_server.py')
    plugin_srv_script = os.path.join(home_dir, '.agents', 'skills', 'his-plugin-dev', 'scripts', 'mcp_server.mjs')
    hs_cua = probe_mcp_stdio(
        args.python_cmd, cua_srv_script, 'desktop_doctor', home_dir=home_dir, cua_driver_bin=args.cua_driver_bin
    )
    hs_td = probe_mcp_stdio(
        args.python_cmd, td_srv_script, 'todesk_status', home_dir=home_dir, cua_driver_bin=args.cua_driver_bin
    )
    if node_info:
        hs_plugin = probe_node_mcp_stdio(
            node_info['path'],
            plugin_srv_script,
            expected_tool_count=EXPECTED_PLUGIN_DEV_TOOL_COUNT,
            tool_name='his_plugin_diagnose_env',
            home_dir=home_dir,
        )
    else:
        hs_plugin = {
            'ok': not args.require_node,
            'status': 'skipped-no-node18',
            'error': '未检测到 Node.js >= 18' if args.require_node else None,
        }

    print('')
    print('============================================================')
    print('  东昉医疗 HIS 三 MCP 独立部署体检报告')
    print('============================================================')
    print(f'用户目录   : {home_dir}')
    print(f'技能来源   : {source_desc}' + (f' [version={manifest_version}]' if manifest_version else ''))
    print(f'安装模式   : {mode}（已落盘 {len(deployed_skills)} 个技能，校验 {verified_count} 个文件' + ('；纯离线无 manifest 降级' if offline_no_manifest else '；SHA-256 100% 匹配') + '）')
    print(f'Python 路径: {args.python_cmd}')
    if node_info:
        print(f'Node 路径  : {node_info["path"]} (v{node_info["versionStr"]})')
    else:
        print('Node 路径  : 未检测到 Node.js >= 18（his-plugin-dev: skipped-no-node18）')
    print(f'cua-driver : {args.cua_driver_bin or "未安装（降级模式可用 desktop_doctor）"} ({args.cua_driver_note or "unknown"})')
    print('')
    print('[1] 客户端 MCP 配置注册明细')
    for label, reg in (('desktop-cua', reg_cua), ('his-remote-ops', reg_td), ('his-plugin-dev', reg_plugin)):
        if reg.get('status') == 'skipped-no-node18':
            print(f'  - {label}: skipped-no-node18（技能已落盘，安装 Node.js 18+ 后重跑即可自动注册）')
            if reg.get('error'):
                print(f'    ERROR: {reg["error"]}')
            continue
        print(f'  - {label}: ok={reg.get("ok")}')
        if reg.get('error'):
            print(f'    ERROR: {reg["error"]}')
        for item in reg.get('targets', []):
            extra = []
            if item.get('backupPath'):
                extra.append(f'备份={item["backupPath"]}')
            if item.get('removedBypass'):
                extra.append(f'已清理直连绕过={",".join(item["removedBypass"])}')
            suffix = (' [' + ' | '.join(extra) + ']') if extra else ''
            print(f'    * {item.get("client", "?"):13s} {item.get("status", "?"):22s} {item.get("target", "")}{suffix}')

    print('')
    print('[2] 客户端技能目录同步明细')
    for s in skill_sync_results:
        extra = ''
        if s.get('replacedSymlinks'):
            extra = f' [已安全解除软链并落盘实目录: {",".join(s["replacedSymlinks"])}]'
        print(f'  * {s["client"]:13s} {s["status"]:24s} {s["skillsDir"]}{extra}')

    print('')
    print('[3] 三 MCP 真实 stdio JSON-RPC 握手结果')
    if hs_cua.get('ok'):
        b = hs_cua.get('body') or {}
        cd = b.get('cuaDriver') or {}
        tools = b.get('exposedTools') or []
        print(f'  * desktop-cua   : 握手成功 | exposedTools={len(tools)} | cuaDriver.installed={cd.get("installed")} | version={cd.get("version")}')
    else:
        print(f'  * desktop-cua   : 握手失败 | {hs_cua.get("error")}')

    if hs_td.get('ok'):
        b = hs_td.get('body') or {}
        tw = b.get('terminalWindows') or []
        cb = b.get('cuaBackground') or {}
        print(f'  * his-remote-ops: 握手成功 | todeskReady={b.get("ready")} | terminalWindows={len(tw)} | cuaBackground={cb.get("available")}')
    else:
        print(f'  * his-remote-ops: 握手失败 | {hs_td.get("error")}')

    if hs_plugin.get('status') == 'skipped-no-node18':
        print('  * his-plugin-dev: skipped-no-node18 | 请安装 Node.js 18+（macOS: brew install node@20；Windows: winget install -e --id OpenJS.NodeJS.LTS 或 https://nodejs.org/）后重跑')
    elif hs_plugin.get('ok'):
        b = hs_plugin.get('body') or {}
        print(f'  * his-plugin-dev: 握手成功 | tools={hs_plugin.get("toolCount")} | sandbox_ready={b.get("sandbox_ready")} | node={b.get("nodeVersion")}')
    else:
        print(f'  * his-plugin-dev: 握手失败 | {hs_plugin.get("error")}')

    print('')
    print('[4] 后续使用指引')
    print('  - WorkBuddy / WorkBuddy AI：重启客户端后，首次在「连接器（MCP）」中点击信任/启用 desktop-cua、his-remote-ops 与 his-plugin-dev。')
    if not node_info:
        print('  - 启用插件开发 MCP（his-plugin-dev）：本机未检测到 Node.js >= 18，请安装 Node.js 18+ 后重跑本脚本即可自动完成注册与 14 工具握手体检。')
    if sys.platform == 'darwin':
        print('  - macOS 权限：请在「系统设置 → 隐私与安全性」为宿主客户端授予「辅助功能」与「屏幕录制」权限，或运行 cua-driver permissions grant。')
    print('  - 合规红线：严禁安装或启用 cua-perception（AGPL-3.0-only）。')
    print('============================================================')

    overall_ok = bool(
        reg_cua.get('ok')
        and reg_td.get('ok')
        and reg_plugin.get('ok')
        and hs_cua.get('ok')
        and hs_td.get('ok')
        and hs_plugin.get('ok')
    )
    return 0 if overall_ok else 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except CuaIntegrityError as exc:
        print(f'[ERROR] cua-driver 安全/完整性校验拒绝安装: {exc}', file=sys.stderr)
        sys.exit(2)
    except Exception as exc:
        print(f'[ERROR] 部署中止: {exc}', file=sys.stderr)
        sys.exit(1)
HIS_MCP_ENGINE_EOF

  local norm_target_home norm_real_home isolated_home=0
  norm_target_home="$("$py_cmd" -I -c 'import os, sys; print(os.path.abspath(os.path.expanduser(sys.argv[1])))' "$target_home" </dev/null 2>/dev/null || printf '%s' "$target_home")"
  norm_real_home="$("$py_cmd" -I -c 'import os, sys; print(os.path.abspath(os.path.expanduser(sys.argv[1])))' "$HOME" </dev/null 2>/dev/null || printf '%s' "$HOME")"
  if [ "$norm_target_home" != "$norm_real_home" ]; then
    isolated_home=1
  fi

  local cua_bin="" cua_note=""
  if [ "$force_cua" != "1" ] && cua_bin="$(detect_cua_driver "$norm_target_home" "$isolated_home")"; then
    cua_note="already-installed"
    printf '  cua-driver: %s（已安装）\n' "$cua_bin"
  elif [ "$skip_cua" = "1" ]; then
    cua_note="skipped-by-env"
    printf '  [INFO] 已按 HIS_MCP_SKIP_CUA_INSTALL=1 跳过 cua-driver 自动安装（将继续完成技能与双 MCP 部署）\n'
  else
    printf '  未检测到 cua-driver，优先从公司内/外网镜像校验安装（MIT，严禁安装 cua-perception / AGPL-3.0-only）...\n'
    local cua_args=(
      --cua-mirror-install
      --home "$norm_target_home"
      --cua-lan-base-url "$cua_lan_base_url"
      --cua-external-base-url "$cua_ext_base_url"
    )
    [ "$isolated_home" = "1" ] && cua_args+=(--isolated-home)
    [ -n "$base_url" ] && cua_args+=(--base-url "$base_url")
    [ -n "$cua_mirror_base_url" ] && cua_args+=(--cua-mirror-base-url "$cua_mirror_base_url")
    [ -n "$cua_offline_dir" ] && cua_args+=(--cua-offline-dir "$cua_offline_dir")
    [ -n "${HIS_MCP_CUA_PLATFORM:-}" ] && cua_args+=(--cua-platform "$HIS_MCP_CUA_PLATFORM")

    local cua_out="" cua_rc=0
    cua_out="$("$py_cmd" -I -X utf8 "$engine_py" "${cua_args[@]}" </dev/null)" || cua_rc=$?
    if [ -n "$cua_out" ]; then
      printf '%s\n' "$cua_out" | grep -v '^CUA_MIRROR_RESULT=' || true
    fi

    if [ "$cua_rc" -eq 0 ]; then
      local json_line
      json_line="$(printf '%s\n' "$cua_out" | grep '^CUA_MIRROR_RESULT=' | tail -n 1 || true)"
      if [ -n "$json_line" ]; then
        cua_bin="$("$py_cmd" -I -c 'import json, sys; d = json.loads(sys.argv[1]); print(d.get("binary", ""))' "${json_line#CUA_MIRROR_RESULT=}" </dev/null 2>/dev/null || true)"
      fi
      if [ -z "$cua_bin" ]; then
        cua_bin="$(detect_cua_driver "$norm_target_home" "$isolated_home" || true)"
      fi
      cua_note="installed-from-mirror"
      printf '  cua-driver 镜像校验安装成功: %s\n' "$cua_bin"
    elif [ "$cua_rc" -eq 2 ]; then
      # Fail-Closed: integrity/SHA-256/license/AGPL or explicit mirror failure MUST abort!
      return 2
    elif [ "$cua_rc" -eq 11 ]; then
      cua_note="explicit-base-no-cua-mirror-degraded"
    else
      # rc=10 (or unexpected non-integrity failure): fallback to official cua.ai installer
      printf '  镜像源不可达，尝试回退官方源安装（严禁安装 cua-perception / AGPL-3.0-only）...\n'
      local cua_sh="$tmp_dir/install-cua-driver.sh"
      if command -v curl >/dev/null 2>&1 \
        && curl -fsSL --noproxy '192.168.1.10,localhost,127.0.0.1' --connect-timeout 5 --max-time 45 "$cua_install_url" -o "$cua_sh" </dev/null 2>/dev/null \
        && CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1 bash "$cua_sh" --no-connect --no-test </dev/null; then
        if cua_bin="$(detect_cua_driver "$norm_target_home" "$isolated_home")"; then
          cua_note="installed-from-official"
          printf '  cua-driver 官方安装成功: %s\n' "$cua_bin"
        else
          cua_note="install-unverified-degraded"
          printf '  [WARN] cua-driver 官方安装脚本执行结束，但未在标准路径发现可执行文件，以降级模式继续步骤 2~5。\n' >&2
        fi
      else
        cua_note="install-failed-degraded"
        printf '  [WARN] 无法从内/外网镜像或 %s 自动安装 cua-driver（可能处于离线/受限网络），将优雅降级继续完成步骤 2~5。\n' "$cua_install_url" >&2
        printf '  [WARN] 联网后可手工安装：/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"（严禁安装 cua-perception）\n' >&2
      fi
    fi
  fi

  if [ -n "$cua_bin" ]; then
    "$cua_bin" telemetry disable </dev/null >/dev/null 2>&1 || true
    if [ "$(uname -s)" = "Darwin" ] && [ "$isolated_home" != "1" ]; then
      local perm_out
      perm_out="$("$cua_bin" permissions status </dev/null 2>&1 || true)"
      if macos_permissions_missing "$perm_out"; then
        if [ -t 0 ] && [ -t 1 ] && [ "$non_interactive" != "1" ]; then
          printf '  检测到 macOS 辅助功能/屏幕录制权限未完全授予，正在拉起引导：cua-driver permissions grant\n'
          "$cua_bin" permissions grant || true
        else
          printf '  [INFO] macOS 辅助功能/屏幕录制权限未完全授予（非交互/管道模式不阻塞），请稍后手工执行：\n'
          printf '         "%s" permissions grant\n' "$cua_bin"
        fi
      fi
    fi
  fi

  local engine_args=(
    --python-cmd "$py_cmd"
    --home "$norm_target_home"
    --lan-base-url "$lan_base_url"
    --external-base-url "$ext_base_url"
    --mode "$mode"
  )
  [ -n "$cua_bin" ] && engine_args+=(--cua-driver-bin "$cua_bin")
  [ -n "$cua_note" ] && engine_args+=(--cua-driver-note "$cua_note")
  [ -n "$base_url" ] && engine_args+=(--base-url "$base_url")
  [ -n "$zip_path" ] && engine_args+=(--zip-path "$zip_path")
  [ -n "$manifest_path" ] && engine_args+=(--manifest-path "$manifest_path")
  [ -n "$targets" ] && engine_args+=(--targets "$targets")
  [ "$require_node" = "1" ] && engine_args+=(--require-node)
  [ -n "$node_cmd" ] && engine_args+=(--node-cmd "$node_cmd")

  "$py_cmd" -I -X utf8 "$engine_py" "${engine_args[@]}" </dev/null
}

main "$@"
