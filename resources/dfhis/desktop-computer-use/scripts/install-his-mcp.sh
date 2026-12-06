#!/usr/bin/env bash
# 东昉医疗 HIS 双 MCP（desktop-cua + his-remote-ops）无 Orca 跨平台一键安装脚本（macOS / Linux）
# 支持管道执行：curl -fsSL <url>/install-his-mcp.sh | bash
# 合规红线：严禁安装或启用 cua-perception（AGPL-3.0-only）

set -euo pipefail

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

detect_cua_driver() {
  local cand home_dir="$1"
  if command -v cua-driver >/dev/null 2>&1; then
    command -v cua-driver
    return 0
  fi
  for cand in \
    "$home_dir/.local/bin/cua-driver" \
    /opt/homebrew/bin/cua-driver \
    /usr/local/bin/cua-driver \
    /usr/bin/cua-driver; do
    if [ -x "$cand" ]; then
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
  --base-url <url>        显式指定技能包源地址（Fail-Closed，失败不漂移，对应 HIS_MCP_BASE_URL）
  --zip-path <file>       离线 dfhis-skill-pack.zip 路径（对应 HIS_MCP_ZIP_PATH）
  --manifest-path <file>  离线 dfhis-skill-pack.json 路径（对应 HIS_MCP_MANIFEST_PATH）
  --mode <core|full>      安装范围：core（默认，仅双 MCP 技能）或 full（对应 HIS_MCP_MODE）
  --home <dir>            目标用户目录（默认 $HOME，对应 HIS_MCP_HOME）
  --targets <csv>         仅同步并注册指定客户端子集（对应 HIS_MCP_TARGETS）
  --skip-cua-install      跳过自动安装 cua-driver（对应 HIS_MCP_SKIP_CUA_INSTALL=1）
  --non-interactive       禁止交互式触发 macOS 权限弹窗（对应 HIS_MCP_NONINTERACTIVE=1）
  -h, --help              显示此帮助
EOF
}

_HIS_MCP_TMP_DIR=""

cleanup_tmp_dir() {
  if [ -n "${_HIS_MCP_TMP_DIR:-}" ] && [ -d "$_HIS_MCP_TMP_DIR" ]; then
    rm -rf "$_HIS_MCP_TMP_DIR"
  fi
}

main() {
  local base_url="${HIS_MCP_BASE_URL:-}"
  local lan_base_url="${HIS_MCP_LAN_BASE_URL:-http://192.168.1.10:18800/static/downloads/dfhis}"
  local ext_base_url="${HIS_MCP_EXTERNAL_BASE_URL:-https://bot-direct.dfounder.cn/static/downloads/dfhis}"
  local zip_path="${HIS_MCP_ZIP_PATH:-}"
  local manifest_path="${HIS_MCP_MANIFEST_PATH:-}"
  local mode="${HIS_MCP_MODE:-core}"
  local target_home="${HIS_MCP_HOME:-$HOME}"
  local targets="${HIS_MCP_TARGETS:-}"
  local skip_cua="${HIS_MCP_SKIP_CUA_INSTALL:-0}"
  local non_interactive="${HIS_MCP_NONINTERACTIVE:-0}"
  local cua_install_url="${HIS_MCP_CUA_INSTALL_URL:-https://cua.ai/driver/install.sh}"

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --base-url) base_url="${2:-}"; shift 2 ;;
      --zip-path) zip_path="${2:-}"; shift 2 ;;
      --manifest-path) manifest_path="${2:-}"; shift 2 ;;
      --mode) mode="${2:-}"; shift 2 ;;
      --home) target_home="${2:-}"; shift 2 ;;
      --targets) targets="${2:-}"; shift 2 ;;
      --skip-cua-install) skip_cua="1"; shift ;;
      --non-interactive) non_interactive="1"; shift ;;
      -h|--help) print_usage; return 0 ;;
      *)
        printf '[ERROR] 未知参数: %s\n' "$1" >&2
        print_usage >&2
        return 2
        ;;
    esac
  done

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
  printf '  Python: %s\n' "$py_cmd"

  _HIS_MCP_TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/his-mcp-install.XXXXXX")"
  local tmp_dir="$_HIS_MCP_TMP_DIR"
  trap cleanup_tmp_dir EXIT INT TERM

  local cua_bin="" cua_note=""
  if cua_bin="$(detect_cua_driver "$target_home")"; then
    cua_note="already-installed"
    printf '  cua-driver: %s（已安装）\n' "$cua_bin"
  elif [ "$skip_cua" = "1" ]; then
    cua_note="skipped-by-env"
    printf '  [INFO] 已按 HIS_MCP_SKIP_CUA_INSTALL=1 跳过 cua-driver 自动安装（将继续完成技能与双 MCP 部署）\n'
  else
    printf '  未检测到 cua-driver，尝试从官方源安装（严禁安装 cua-perception / AGPL-3.0-only）...\n'
    local cua_sh="$tmp_dir/install-cua-driver.sh"
    if command -v curl >/dev/null 2>&1 \
      && curl -fsSL --noproxy '192.168.1.10,localhost,127.0.0.1' --connect-timeout 5 --max-time 45 "$cua_install_url" -o "$cua_sh" </dev/null 2>/dev/null \
      && CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1 bash "$cua_sh" --no-connect --no-test </dev/null; then
      if cua_bin="$(detect_cua_driver "$target_home")"; then
        cua_note="installed-now"
        printf '  cua-driver 安装成功: %s\n' "$cua_bin"
      else
        cua_note="install-unverified-degraded"
        printf '  [WARN] cua-driver 安装脚本执行结束，但未在标准路径发现可执行文件，以降级模式继续步骤 2~5。\n' >&2
      fi
    else
      cua_note="install-failed-degraded"
      printf '  [WARN] 无法从 %s 自动安装 cua-driver（可能处于离线/受限网络），将优雅降级继续完成步骤 2~5。\n' "$cua_install_url" >&2
      printf '  [WARN] 联网后可手工安装：/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"（严禁安装 cua-perception）\n' >&2
    fi
  fi

  if [ -n "$cua_bin" ]; then
    "$cua_bin" telemetry disable </dev/null >/dev/null 2>&1 || true
    if [ "$(uname -s)" = "Darwin" ]; then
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

  local engine_py="$tmp_dir/deploy_engine.py"
  cat <<'HIS_MCP_ENGINE_EOF' > "$engine_py"
#!/usr/bin/env python3
import argparse
import ctypes
import hashlib
import json
import os
import re
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

CORE_SKILLS = ('desktop-computer-use', 'todesk-remote-terminal')
REQUIRED_CORE_ENTRIES = (
    'desktop-computer-use/scripts/cua_mcp_guard.py',
    'desktop-computer-use/scripts/register_mcp.py',
    'todesk-remote-terminal/scripts/mcp_server.py',
    'todesk-remote-terminal/scripts/register_mcp.py',
)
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
DOWNLOAD_TIMEOUT_SEC = 180
HANDSHAKE_TIMEOUT_SEC = 15


def _should_bypass_proxy(url, force_no_proxy=False):
    if force_no_proxy:
        return True
    try:
        host = (urllib.parse.urlparse(url).hostname or '').lower()
    except Exception:
        host = ''
    return host in ('127.0.0.1', 'localhost', '::1', '192.168.1.10')


def _make_opener(url, force_no_proxy=False):
    if _should_bypass_proxy(url, force_no_proxy=force_no_proxy):
        return urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener()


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


def _probe_manifest_url(manifest_url, connect_timeout, total_timeout, force_no_proxy=False):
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
                return 'explicit', m_url, z_url, no_proxy, status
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
        return 'external', ext_m, ext_z, ext_no_proxy, status_ext

    raise RuntimeError(
        f'内网源与外网源均不可达：内网({lan_m}: {reason_lan})；外网({ext_m}: {reason_ext})'
    )


def _download_file(url, dest_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=False):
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


def _validate_rel_path(raw_path):
    if not raw_path or '\x00' in raw_path:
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
    p = argparse.ArgumentParser(description='HIS MCP standalone deployment engine (Steps 2-5)')
    p.add_argument('--python-cmd', required=True)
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
    args = p.parse_args()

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
            h = hashlib.sha256()
            with open(zip_file, 'rb') as f:
                while True:
                    b = f.read(65536)
                    if not b:
                        break
                    h.update(b)
            zip_sha256 = h.hexdigest().lower()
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

    print('[Step 4/5] 幂等注册双 MCP（desktop-cua + his-remote-ops）并清理直连绕过项...')
    cua_reg_script = os.path.join(home_dir, '.agents', 'skills', 'desktop-computer-use', 'scripts', 'register_mcp.py')
    td_reg_script = os.path.join(home_dir, '.agents', 'skills', 'todesk-remote-terminal', 'scripts', 'register_mcp.py')
    reg_cua = run_registrar(args.python_cmd, cua_reg_script, home_dir, targets_csv=targets_csv)
    reg_td = run_registrar(args.python_cmd, td_reg_script, home_dir, targets_csv=targets_csv)

    print('[Step 5/5] 执行双 MCP 真实 stdio JSON-RPC 握手自检...')
    cua_srv_script = os.path.join(home_dir, '.agents', 'skills', 'desktop-computer-use', 'scripts', 'cua_mcp_guard.py')
    td_srv_script = os.path.join(home_dir, '.agents', 'skills', 'todesk-remote-terminal', 'scripts', 'mcp_server.py')
    hs_cua = probe_mcp_stdio(
        args.python_cmd, cua_srv_script, 'desktop_doctor', home_dir=home_dir, cua_driver_bin=args.cua_driver_bin
    )
    hs_td = probe_mcp_stdio(
        args.python_cmd, td_srv_script, 'todesk_status', home_dir=home_dir, cua_driver_bin=args.cua_driver_bin
    )

    print('')
    print('============================================================')
    print('  东昉医疗 HIS 双 MCP 独立部署体检报告')
    print('============================================================')
    print(f'用户目录   : {home_dir}')
    print(f'技能来源   : {source_desc}' + (f' [version={manifest_version}]' if manifest_version else ''))
    print(f'安装模式   : {mode}（已落盘 {len(deployed_skills)} 个技能，校验 {verified_count} 个文件' + ('；纯离线无 manifest 降级' if offline_no_manifest else '；SHA-256 100% 匹配') + '）')
    print(f'Python 路径: {args.python_cmd}')
    print(f'cua-driver : {args.cua_driver_bin or "未安装（降级模式可用 desktop_doctor）"} ({args.cua_driver_note or "unknown"})')
    print('')
    print('[1] 客户端 MCP 配置注册明细')
    for label, reg in (('desktop-cua', reg_cua), ('his-remote-ops', reg_td)):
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
    print('[3] 双 MCP 真实 stdio JSON-RPC 握手结果')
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

    print('')
    print('[4] 后续使用指引')
    print('  - WorkBuddy / WorkBuddy AI：重启客户端后，首次在「连接器（MCP）」中点击信任/启用 desktop-cua 与 his-remote-ops。')
    if sys.platform == 'darwin':
        print('  - macOS 权限：请在「系统设置 → 隐私与安全性」为宿主客户端授予「辅助功能」与「屏幕录制」权限，或运行 cua-driver permissions grant。')
    print('  - 合规红线：严禁安装或启用 cua-perception（AGPL-3.0-only）。')
    print('============================================================')

    overall_ok = bool(reg_cua.get('ok') and reg_td.get('ok') and hs_cua.get('ok') and hs_td.get('ok'))
    return 0 if overall_ok else 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as exc:
        print(f'[ERROR] 部署中止: {exc}', file=sys.stderr)
        sys.exit(1)
HIS_MCP_ENGINE_EOF

  local engine_args=(
    --python-cmd "$py_cmd"
    --home "$target_home"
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

  "$py_cmd" -I -X utf8 "$engine_py" "${engine_args[@]}" </dev/null
}

main "$@"
