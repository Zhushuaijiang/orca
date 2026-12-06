#!/usr/bin/env python3
"""Zero-dependency cross-platform stdio MCP guard proxy (`desktop-cua`) for Cua Driver.

Design & security contract (L2 reviewed):
  1. Bridges any MCP coding agent over stdio (dual framing: newline JSON & Content-Length)
     to local `cua-driver mcp`, with graceful degradation when `cua-driver` is missing or
     fails policy/startup checks (always completes MCP `initialize` and exposes `desktop_doctor`).
  2. Enforces strict allowlist pruning on BOTH `tools/list` and `tools/call`:
     - Default 12 core desktop tools + built-in `desktop_doctor` (13 total).
     - `run_script` is excluded by default and upstream receives `CUA_DRIVER_DISABLE_RUN_SCRIPT=1`
       to prevent QuickJS script bypasses against ToDesk Remote Terminal windows.
     - `browser_*` and high-risk tools (`launch_app`, `kill_app`, `open_url`, `run_script`)
       are stripped unless explicitly enabled via env vars.
  3. Enforces protocol-level ToDesk Remote Terminal anti-bypass interception:
     - Blocks ALL mutating/interactive tools (`type_text`, `set_value`, `press_key`, `hotkey`,
       `click`, `invoke_menu`, `scroll`, `run_script`) targeting ToDesk Remote Terminal windows
       (including cold-cache refresh, bare-coordinate/implicit-foreground Fail-Closed checks,
       and recursive `run_steps` cross-step focus-shift checks with max depth guard).
     - Allows ToDesk outer GUI (main device-search window and disconnect/reconnect dialogs)
       and read-only observation tools.
  4. Shares a cross-platform advisory file mutex (`~/.cache/his-desktop-ops.lock`) with
     `his-remote-ops` (`todesk-remote-terminal`) to serialize desktop/ToDesk/clipboard mutations.
  5. Writes strictly sanitized JSONL audit logs (`~/.cache/desktop-cua/audit.jsonl`) with static
     reason codes and hashed window titles — NEVER persisting screenshots, input text, secrets,
     raw window titles, or PHI.
"""
import atexit
import contextlib
import ctypes
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone

if os.name == 'nt':
    import msvcrt  # pragma: no cover
else:
    import fcntl

SERVER_NAME = 'desktop-cua'
SERVER_VERSION = '1.0.0'
SUPPORTED_PROTOCOLS = ('2025-06-18', '2025-03-26', '2024-11-05')
DEFAULT_PROTOCOL = '2024-11-05'

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(SCRIPT_DIR)
DEFAULT_MANAGED_POLICY_PATH = os.path.join(SKILL_DIR, 'policy', 'managed-policy.yaml')
DEFAULT_BOUNDED_MANIFEST_PATH = os.path.join(SKILL_DIR, 'policy', 'team-bounded-manifest.yaml')

DESKTOP_DOCTOR_TOOL_NAME = 'desktop_doctor'

# Default 12 core desktop tools (P0-1: `run_script` removed from default allowlist)
ALLOWED_CORE_TOOLS = (
    'list_apps',
    'list_windows',
    'get_window_state',
    'click',
    'type_text',
    'set_value',
    'press_key',
    'hotkey',
    'scroll',
    'invoke_menu',
    'verify_state',
    'run_steps',
)

OPT_IN_HIGH_RISK_TOOLS = frozenset({
    'run_script',
    'launch_app',
    'kill_app',
    'open_url',
})

READ_ONLY_TOOLS = frozenset({
    DESKTOP_DOCTOR_TOOL_NAME,
    'list_apps',
    'list_windows',
    'get_window_state',
    'verify_state',
})

# P0-2: All interactive/mutating tools blocked against ToDesk Remote Terminal windows
TODESK_TERMINAL_BLOCKED_TOOLS = frozenset({
    'type_text',
    'set_value',
    'press_key',
    'hotkey',
    'click',
    'invoke_menu',
    'scroll',
    'run_script',
})

MUTATING_TOOLS = frozenset(TODESK_TERMINAL_BLOCKED_TOOLS | {
    'run_steps',
    'launch_app',
    'kill_app',
    'open_url',
})

MAX_STEP_RECURSION_DEPTH = 4
TODESK_BLOCK_MESSAGE = '终端内操作请使用 his-remote-ops 工具'

# Paired ToDesk companion window pattern (identical to todesk_exec.py)
MANAGER_TITLE_RE = re.compile(r'^\[(.+?)\]的终端$')

TERMINAL_TITLE_MARKERS = (
    '终端',
    'terminal',
    'powershell',
    'pwsh',
    'cmd.exe',
    'command prompt',
    '命令提示符',
    'conhost',
    '远程终端',
    'ssh',
    'bash',
    'zsh',
)

TODESK_OUTER_MAIN_PREFIXES = (
    'todesk',
    'todesk个人版',
    'todesk企业版',
    'todesk专业版',
    'todesk精简版',
    'todesk lite',
    'todesk远程控制',
    'todesk客户端',
)

TODESK_OUTER_DIALOG_MARKERS = (
    '提示',
    '断开',
    '重连',
    '重新连接',
    '连接已断开',
    '连接异常',
    '网络异常',
    '确认',
    '提醒',
    '通知',
    'alert',
    'dialog',
    'warning',
    'notice',
    'disconnect',
    'reconnect',
)

LOCK_META_OFFSET = 16
LOCK_META_SLOT_LEN = 240
AUDIT_MAX_BYTES = 5 * 1024 * 1024  # 5 MB
WINDOW_CACHE_TTL_SEC = 3.0

# Process-local thread-safe reentrant lock state (keyed by normalized lock file path)
_LOCK_THREAD_GUARD = threading.Lock()
_LOCK_STATE = {}  # norm_path -> {'depth': int, 'fd': int, 'tid': int}

DESKTOP_DOCTOR_SCHEMA = {
    'name': DESKTOP_DOCTOR_TOOL_NAME,
    'description': (
        'Diagnose local desktop-cua readiness: cua-driver binary/version, managed policy & '
        'bounded manifest validation, OS accessibility/screen-recording permissions, shared '
        'his-remote-ops mutex lock, audit log writability, active tool allowlist, and '
        'step-by-step remediation commands. Always available even without cua-driver installed.'
    ),
    'inputSchema': {
        'type': 'object',
        'properties': {
            'include_remediation': {
                'type': 'boolean',
                'description': 'Include copy-pasteable OS install and permission remediation commands (default true).',
            },
        },
        'additionalProperties': False,
    },
}


# ---------------------------------------------------------------------------
# Cross-Platform Advisory File Mutex (`~/.cache/his-desktop-ops.lock`)
# ---------------------------------------------------------------------------

class DesktopOpsLockTimeoutError(TimeoutError):
    """Raised when the shared his-desktop-ops mutex lock cannot be acquired in time."""


def get_lock_path():
    override = os.environ.get('HIS_DESKTOP_OPS_LOCK_PATH', '').strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    return os.path.join(os.path.expanduser('~'), '.cache', 'his-desktop-ops.lock')


def get_lock_timeout_sec():
    raw = os.environ.get('HIS_DESKTOP_OPS_LOCK_TIMEOUT_SEC', '').strip()
    if raw:
        try:
            val = float(raw)
            if val > 0:
                return val
        except ValueError:
            pass
    return 30.0


def _is_lock_inherited_from_parent():
    raw = os.environ.get('HIS_DESKTOP_OPS_LOCK_HELD', '').strip()
    if not raw:
        return False
    try:
        return int(raw) == os.getppid()
    except (ValueError, TypeError):
        return False


def _ensure_lock_header_bytes(fd):
    """Ensure the lock file has at least LOCK_META_OFFSET bytes without truncating."""
    try:
        size = os.fstat(fd).st_size
    except OSError:
        size = 0
    if size < LOCK_META_OFFSET:
        os.lseek(fd, 0, os.SEEK_SET)
        os.write(fd, b' ' * LOCK_META_OFFSET)


def _write_lock_holder_meta(fd, owner):
    """Write fixed-length space-padded holder JSON at offset >= 16 (never calls ftruncate)."""
    payload = json.dumps(
        {
            'owner': str(owner)[:48],
            'pid': os.getpid(),
            'ts': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        },
        ensure_ascii=True,
        separators=(',', ':'),
    ).encode('ascii', errors='replace')
    if len(payload) >= LOCK_META_SLOT_LEN:
        payload = payload[:LOCK_META_SLOT_LEN - 1]
    padded = payload.ljust(LOCK_META_SLOT_LEN - 1, b' ') + b'\n'
    try:
        os.lseek(fd, LOCK_META_OFFSET, os.SEEK_SET)
        os.write(fd, padded)
    except OSError:
        pass


def _read_lock_holder_meta(lock_path):
    """Best-effort read of non-sensitive holder metadata from bytes 16..256."""
    fd = None
    try:
        fd = os.open(lock_path, os.O_RDONLY)
        os.lseek(fd, LOCK_META_OFFSET, os.SEEK_SET)
        raw = os.read(fd, LOCK_META_SLOT_LEN).decode('ascii', errors='replace').strip()
        if raw:
            obj = json.loads(raw)
            if isinstance(obj, dict):
                return {
                    'owner': str(obj.get('owner', 'unknown'))[:48],
                    'pid': obj.get('pid'),
                    'ts': str(obj.get('ts', ''))[:32],
                }
    except Exception:
        pass
    finally:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
    return None


def _try_os_lock(fd):
    if os.name == 'nt':  # pragma: no cover
        os.lseek(fd, 0, os.SEEK_SET)
        try:
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            return True
        except OSError:
            return False
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except (BlockingIOError, OSError):
        return False


def _release_os_lock(fd):
    try:
        if os.name == 'nt':  # pragma: no cover
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        else:
            fcntl.flock(fd, fcntl.LOCK_UN)
    except OSError:
        pass


@contextlib.contextmanager
def desktop_ops_lock(owner=SERVER_NAME, timeout_sec=None, lock_path=None):
    """Cross-platform, thread-safe, in-process reentrant advisory mutex shared with his-remote-ops.

    Invariants:
      1. Never unlinks the lock file on release (prevents POSIX inode drift).
      2. Opens with O_CREAT | O_RDWR (never truncates).
      3. Windows locks byte 0 only after lseek(0); holder JSON is written at offset 16
         with fixed-length padding (never calls ftruncate).
    """
    if _is_lock_inherited_from_parent():
        yield
        return

    path = os.path.abspath(os.path.expanduser(lock_path or get_lock_path()))
    norm_path = os.path.normcase(path)
    timeout = get_lock_timeout_sec() if timeout_sec is None else max(0.05, float(timeout_sec))
    tid = threading.get_ident()

    # Reentrant fast path strictly for the SAME thread within this process
    with _LOCK_THREAD_GUARD:
        entry = _LOCK_STATE.get(norm_path)
        if entry is not None and entry['tid'] == tid:
            entry['depth'] += 1
            reentered = True
        else:
            reentered = False

    if reentered:
        try:
            yield
        finally:
            with _LOCK_THREAD_GUARD:
                entry = _LOCK_STATE.get(norm_path)
                if entry is not None and entry['tid'] == tid:
                    entry['depth'] -= 1
                    if entry['depth'] <= 0:
                        fd_to_close = entry['fd']
                        del _LOCK_STATE[norm_path]
                        _release_os_lock(fd_to_close)
                        try:
                            os.close(fd_to_close)
                        except OSError:
                            pass
        return

    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
        if os.name != 'nt':
            try:
                os.chmod(parent, 0o700)
            except OSError:
                pass

    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    if os.name != 'nt':
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass

    acquired = False
    deadline = time.monotonic() + timeout
    try:
        while True:
            with _LOCK_THREAD_GUARD:
                existing = _LOCK_STATE.get(norm_path)
                if existing is not None:
                    # Held by another thread in this process — must wait (no cross-thread penetration)
                    pass
                elif _try_os_lock(fd):
                    _ensure_lock_header_bytes(fd)
                    _write_lock_holder_meta(fd, owner)
                    _LOCK_STATE[norm_path] = {'depth': 1, 'fd': fd, 'tid': tid}
                    acquired = True
                    break
            if time.monotonic() >= deadline:
                holder = _read_lock_holder_meta(path)
                holder_desc = json.dumps(holder, ensure_ascii=True) if holder else 'unknown'
                raise DesktopOpsLockTimeoutError(
                    f'DESKTOP_OPS_LOCK_TIMEOUT: Timed out after {timeout:.1f}s waiting for '
                    f'shared desktop mutex ({path}); current holder={holder_desc}'
                )
            time.sleep(0.05)

        yield
    finally:
        if acquired:
            with _LOCK_THREAD_GUARD:
                entry = _LOCK_STATE.get(norm_path)
                if entry is not None and entry['tid'] == tid:
                    entry['depth'] -= 1
                    if entry['depth'] <= 0:
                        fd_to_close = entry['fd']
                        del _LOCK_STATE[norm_path]
                        _release_os_lock(fd_to_close)
                        try:
                            os.close(fd_to_close)
                        except OSError:
                            pass
        elif fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass


# ---------------------------------------------------------------------------
# Sanitized Audit Logger (Zero PHI / Zero Secrets / Zero Screenshots)
# ---------------------------------------------------------------------------

def get_audit_log_path():
    override = os.environ.get('DESKTOP_CUA_AUDIT_LOG', '').strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    return os.path.join(os.path.expanduser('~'), '.cache', 'desktop-cua', 'audit.jsonl')


def _safe_title_hash(title):
    if not title:
        return ''
    return hashlib.sha256(str(title).encode('utf-8', errors='replace')).hexdigest()[:8]


def _sanitize_app_name(app_name):
    if not app_name:
        return ''
    cleaned = re.sub(r'[^A-Za-z0-9._\- ]+', '', str(app_name))
    return cleaned.strip()[:64]


def _build_safe_audit_target(meta=None, tool_args=None):
    meta = meta if isinstance(meta, dict) else {}
    args = tool_args if isinstance(tool_args, dict) else {}
    target = {}
    app = _sanitize_app_name(meta.get('app_name') or meta.get('bundle_id') or args.get('app') or args.get('app_name') or '')
    if app:
        target['app'] = app
    pid = meta.get('pid') if meta.get('pid') is not None else args.get('pid')
    if isinstance(pid, int):
        target['pid'] = pid
    wid = meta.get('window_id') if meta.get('window_id') is not None else args.get('window_id')
    if wid is not None and str(wid).strip():
        target['window_id'] = str(wid).strip()[:64]
    dm = args.get('delivery_mode')
    if isinstance(dm, str) and dm in ('background', 'foreground'):
        target['delivery_mode'] = dm
    steps = args.get('steps')
    if isinstance(steps, list):
        target['step_count'] = len(steps)
    if 'is_todesk_app' in meta:
        target['is_todesk_app'] = bool(meta['is_todesk_app'])
    if 'is_todesk_terminal' in meta:
        target['is_todesk_terminal'] = bool(meta['is_todesk_terminal'])
    raw_title = meta.get('title', '')
    if raw_title:
        target['title_sha256_8'] = _safe_title_hash(raw_title)
    return target


class AuditLogger:
    def __init__(self, path=None):
        self.path = os.path.abspath(os.path.expanduser(path or get_audit_log_path()))
        self._lock = threading.Lock()

    def write(self, event, tool, decision, reason, duration_ms=0, target=None):
        """Append one strictly sanitized JSONL record. `reason` MUST be a static code string."""
        record = {
            'ts': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z',
            'event': str(event)[:32],
            'tool': str(tool)[:64],
            'decision': str(decision)[:40],
            'reason': re.sub(r'[^a-z0-9_]+', '_', str(reason).lower())[:64] or 'unspecified',
            'duration_ms': max(0, int(duration_ms)),
            'target': target if isinstance(target, dict) else {},
        }
        line = (json.dumps(record, ensure_ascii=True, separators=(',', ':')) + '\n').encode('ascii', errors='replace')
        with self._lock:
            try:
                parent = os.path.dirname(self.path)
                if parent:
                    os.makedirs(parent, mode=0o700, exist_ok=True)
                    if os.name != 'nt':
                        try:
                            os.chmod(parent, 0o700)
                        except OSError:
                            pass
                if os.path.isfile(self.path) and os.path.getsize(self.path) >= AUDIT_MAX_BYTES:
                    rotated = self.path + '.1'
                    try:
                        os.replace(self.path, rotated)
                    except OSError:
                        pass
                fd = os.open(self.path, os.O_CREAT | os.O_WRONLY | os.O_APPEND, 0o600)
                try:
                    if os.name != 'nt':
                        try:
                            os.chmod(self.path, 0o600)
                        except OSError:
                            pass
                    os.write(fd, line)
                finally:
                    os.close(fd)
            except OSError:
                # Never break MCP execution because of audit I/O failure
                pass


# ---------------------------------------------------------------------------
# Tool Allowlist & Policy Helpers
# ---------------------------------------------------------------------------

def get_opt_in_tools():
    raw = os.environ.get('DESKTOP_CUA_ENABLE_TOOLS', '').strip()
    if not raw:
        return set()
    enabled = set()
    for part in raw.split(','):
        name = part.strip()
        if name in OPT_IN_HIGH_RISK_TOOLS:
            enabled.add(name)
    return enabled


def is_browser_allowed():
    return os.environ.get('DESKTOP_CUA_ALLOW_BROWSER', '').strip() == '1'


def get_allowed_tool_names():
    allowed = set(ALLOWED_CORE_TOOLS)
    allowed.update(get_opt_in_tools())
    return allowed


def check_tool_policy(tool_name):
    """Return `(allowed: bool, reason_code: str)` for an upstream tool name.

    Strictly rejects any leading/trailing whitespace so allowlist, routing, and forwarding
    always compare identical exact tool identifiers.
    """
    if not isinstance(tool_name, str) or not tool_name or tool_name != tool_name.strip():
        return False, 'invalid_tool_name'
    name = tool_name
    if name == DESKTOP_DOCTOR_TOOL_NAME:
        return True, 'ok'
    if name.startswith('browser_') or name in ('get_browser_state', 'page'):
        if is_browser_allowed():
            return True, 'ok'
        return False, 'browser_tool_blocked'
    if name in get_allowed_tool_names():
        return True, 'ok'
    return False, 'not_in_allowlist'


def get_managed_policy_path():
    override = os.environ.get('CUA_DRIVER_MANAGED_POLICY_FILE', '').strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    return DEFAULT_MANAGED_POLICY_PATH


def get_bounded_manifest_path():
    override = os.environ.get('CUA_DRIVER_CAPABILITY_MANIFEST_FILE', '').strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    return DEFAULT_BOUNDED_MANIFEST_PATH


def is_bounded_manifest_enabled():
    return os.environ.get('DESKTOP_CUA_USE_BOUNDED_MANIFEST', '').strip() == '1'


def inspect_policy_files():
    managed_path = get_managed_policy_path()
    bounded_path = get_bounded_manifest_path()

    managed_info = {'path': managed_path, 'exists': os.path.isfile(managed_path), 'valid': False}
    if managed_info['exists']:
        try:
            with open(managed_path, 'r', encoding='utf-8') as f:
                txt = f.read()
            has_allow = 'allow:' in txt and 'list_windows' in txt
            has_no_wildcard = '*' not in re.sub(r'#.*', '', txt)
            denies_run_script = 'run_script' in txt and 'deny:' in txt
            managed_info['valid'] = bool(has_allow and has_no_wildcard and denies_run_script)
            managed_info['deniesRunScript'] = denies_run_script
            managed_info['wildcardFree'] = has_no_wildcard
        except OSError:
            managed_info['valid'] = False

    bounded_info = {
        'path': bounded_path,
        'exists': os.path.isfile(bounded_path),
        'valid': False,
        'enabled': is_bounded_manifest_enabled(),
    }
    if bounded_info['exists']:
        try:
            with open(bounded_path, 'r', encoding='utf-8') as f:
                txt = f.read()
            body = re.sub(r'#.*', '', txt)
            desktop_display_false = bool(re.search(r'(?ms)resources:\s+.*?desktop:\s+.*?display:\s*false\b', body))
            clipboard_disabled = bool(
                re.search(r'(?m)^\s*-\s*clipboard_read\s*$', body)
                and re.search(r'(?m)^\s*-\s*clipboard_write\s*$', body)
            )
            perception_denied = bool(
                re.search(r'(?m)^\s*-\s*install_extension\s*$', body)
                and re.search(r'(?m)^\s*-\s*parse_visual_regions\s*$', body)
            )
            bounded_info['desktopDisplayDisabled'] = desktop_display_false
            bounded_info['clipboardDisabled'] = clipboard_disabled
            bounded_info['perceptionBlocked'] = perception_denied
            bounded_info['valid'] = bool(desktop_display_false and clipboard_disabled and perception_denied)
        except OSError:
            bounded_info['valid'] = False

    return {'managedPolicy': managed_info, 'boundedManifest': bounded_info}


# ---------------------------------------------------------------------------
# Binary Discovery & OS Permission Diagnostics
# ---------------------------------------------------------------------------

def find_cua_driver_binary():
    for env_key in ('CUA_DRIVER_BIN', 'CUA_DRIVER_PATH'):
        env_bin = os.environ.get(env_key, '').strip()
        if env_bin:
            expanded = os.path.abspath(os.path.expanduser(env_bin))
            if os.path.isfile(expanded) and (os.name == 'nt' or os.access(expanded, os.X_OK)):
                return expanded
            return None

    for name in ('cua-driver.exe', 'cua-driver') if os.name == 'nt' else ('cua-driver',):
        found = shutil.which(name)
        if found and os.path.isfile(found):
            return found

    home = os.path.expanduser('~')
    if os.name == 'nt':
        local_app = os.environ.get('LOCALAPPDATA', '')
        prog_files = os.environ.get('ProgramFiles', '')
        candidates = [
            os.path.join(local_app, 'cua-driver', 'bin', 'cua-driver.exe') if local_app else '',
            os.path.join(local_app, 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe') if local_app else '',
            os.path.join(home, '.cua-driver', 'packages', 'current', 'cua-driver.exe'),
            os.path.join(local_app, 'Programs', 'trycua', 'cua-driver-rs', 'bin', 'cua-driver.exe') if local_app else '',
            os.path.join(local_app, 'Programs', 'cua-driver', 'cua-driver.exe') if local_app else '',
            os.path.join(local_app, 'cua-driver', 'cua-driver.exe') if local_app else '',
            os.path.join(home, '.local', 'bin', 'cua-driver.exe'),
            os.path.join(prog_files, 'cua-driver', 'bin', 'cua-driver.exe') if prog_files else '',
            os.path.join(prog_files, 'cua-driver', 'cua-driver.exe') if prog_files else '',
            os.path.join(home, '.cargo', 'bin', 'cua-driver.exe'),
        ]
    else:
        candidates = [
            os.path.join(home, '.local', 'bin', 'cua-driver'),
            '/opt/homebrew/bin/cua-driver',
            '/usr/local/bin/cua-driver',
            '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
            os.path.join(home, 'Applications', 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver'),
            os.path.join(home, '.cargo', 'bin', 'cua-driver'),
        ]
    for cand in candidates:
        if cand and os.path.isfile(cand) and (os.name == 'nt' or os.access(cand, os.X_OK)):
            return cand
    return None


def probe_cua_driver_version(binary_path):
    if not binary_path or not os.path.isfile(binary_path):
        return None
    try:
        res = subprocess.run(
            [binary_path, '--version'],
            capture_output=True,
            encoding='utf-8',
            errors='replace',
            timeout=5,
        )
        out = (res.stdout or res.stderr or '').strip()
        if res.returncode == 0 and out:
            return out.splitlines()[0][:120]
    except Exception:
        pass
    return None


def probe_cua_driver_permissions(binary_path):
    """Query `cua-driver permissions status --json` so macOS reports the CuaDriver daemon's real TCC."""
    if not binary_path or not os.path.isfile(binary_path):
        return None
    try:
        res = subprocess.run(
            [binary_path, 'permissions', 'status', '--json'],
            capture_output=True,
            encoding='utf-8',
            errors='replace',
            timeout=5,
        )
        if res.returncode == 0 and res.stdout.strip().startswith('{'):
            obj = json.loads(res.stdout)
            if isinstance(obj, dict) and 'accessibility' in obj and 'screen_recording' in obj:
                return obj
    except Exception:
        pass
    return None


def probe_cua_driver_status(binary_path):
    if not binary_path or not os.path.isfile(binary_path):
        return None
    try:
        res = subprocess.run(
            [binary_path, 'status'],
            capture_output=True,
            encoding='utf-8',
            errors='replace',
            timeout=5,
        )
        out = (res.stdout or res.stderr or '').strip()
        if out:
            low = out.lower()
            return {
                'daemonRunning': 'daemon is running' in low,
                'toolCallsOpen': 'tool calls: open' in low,
                'summary': _redact_diagnostic_text(out),
            }
    except Exception:
        pass
    return None


def probe_os_permissions(binary_path=None):
    plat = sys.platform
    info = {
        'platform': plat,
        'executable': sys.executable,
        'pid': os.getpid(),
        'ppid': os.getppid(),
    }
    if plat == 'darwin':
        driver_perms = probe_cua_driver_permissions(binary_path)
        if driver_perms is not None:
            ax_trusted = bool(driver_perms.get('accessibility'))
            screen_ok = bool(driver_perms.get('screen_recording'))
            src = driver_perms.get('source') if isinstance(driver_perms.get('source'), dict) else {}
            info['source'] = 'cua-driver-daemon'
            info['bundleId'] = src.get('bundle_id')
            info['daemonExecutable'] = src.get('executable')
            info['accessibilityTrusted'] = ax_trusted
            info['screenRecordingGranted'] = screen_ok
            info['ready'] = ax_trusted and screen_ok
            info['hostGrantHint'] = (
                'macOS TCC 权限归属于 CuaDriver 守护应用（/Applications/CuaDriver.app，com.trycua.driver），'
                '请在「系统设置 → 隐私与安全性 → 辅助功能 & 屏幕录制」中为 CuaDriver 勾选授权（或运行 `cua-driver permissions grant`）。'
            )
            return info

        ax_trusted = None
        screen_ok = None
        try:
            app_svc = ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
            app_svc.AXIsProcessTrusted.restype = ctypes.c_bool
            ax_trusted = bool(app_svc.AXIsProcessTrusted())
        except Exception:
            ax_trusted = None
        try:
            cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
            cg.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool
            screen_ok = bool(cg.CGPreflightScreenCaptureAccess())
        except Exception:
            screen_ok = None
        info['source'] = 'host-process-fallback'
        info['accessibilityTrusted'] = ax_trusted
        info['screenRecordingGranted'] = screen_ok
        info['ready'] = (ax_trusted is True) and (screen_ok is True)
        info['hostGrantHint'] = (
            'macOS TCC 权限归属于启动本代理的宿主应用（或安装后的 /Applications/CuaDriver.app），'
            '请在「系统设置 → 隐私与安全性 → 辅助功能 & 屏幕录制」中为实际应用勾选授权。'
        )
    elif plat == 'win32':
        info['uiaSession'] = os.environ.get('SESSIONNAME', 'unknown')
        info['ready'] = True
    else:
        has_display = bool(os.environ.get('DISPLAY') or os.environ.get('WAYLAND_DISPLAY'))
        info['display'] = bool(os.environ.get('DISPLAY'))
        info['waylandDisplay'] = bool(os.environ.get('WAYLAND_DISPLAY'))
        info['ready'] = has_display
    return info


def _redact_diagnostic_text(text):
    if not text:
        return ''
    out = str(text)
    out = re.sub(r'(?i)(Authorization\s*[:=]\s*(?:Basic|Bearer)\s+)\S+', r'\1***REDACTED***', out)
    out = re.sub(r'(?i)((?:password|passwd|secret|token|api[-_]?key)\s*[:=]\s*)\S+', r'\1***REDACTED***', out)
    return out.strip()[:600]


# ---------------------------------------------------------------------------
# Window Metadata Registry & ToDesk Remote Terminal Anti-Bypass Classifier
# ---------------------------------------------------------------------------

def _is_todesk_app_text(text):
    return 'todesk' in str(text or '').lower()


def classify_window_meta(meta, paired_aliases=None):
    """Return `(is_todesk_app: bool, is_todesk_terminal: bool)` with Fail-Closed semantics.

    Allows ONLY explicit ToDesk outer GUI windows (main device-search window and
    disconnect/reconnect/alert dialogs). Any ToDesk Remote Terminal window, paired alias
    terminal tab, or ambiguous/unresolved ToDesk window is classified as guarded terminal.
    """
    if not isinstance(meta, dict):
        return False, False
    app_blob = ' '.join(
        str(meta.get(k, '') or '') for k in ('app_name', 'app', 'bundle_id', 'process_name', 'owner')
    ).strip()
    title = str(meta.get('title', '') or meta.get('window_title', '') or '').strip()
    is_todesk = _is_todesk_app_text(app_blob) or (not app_blob and _is_todesk_app_text(title))
    if not is_todesk:
        return False, False

    low_title = title.lower()
    paired = paired_aliases or set()

    # 1. Explicit ToDesk Remote Terminal markers
    if MANAGER_TITLE_RE.match(title):
        return True, True
    if title and title in paired:
        return True, True
    if any(marker in low_title for marker in TERMINAL_TITLE_MARKERS):
        return True, True

    # 2. Explicit ToDesk outer GUI allowlist (device search main window & disconnect dialogs)
    if title:
        for prefix in TODESK_OUTER_MAIN_PREFIXES:
            if low_title == prefix or low_title.startswith(prefix + ' ') or low_title.startswith(prefix + '-'):
                return True, False
        if any(marker in low_title for marker in TODESK_OUTER_DIALOG_MARKERS):
            return True, False

    # 3. Fail-Closed: any other / empty / unresolved ToDesk window is treated as guarded terminal
    return True, True


def _extract_json_payloads_from_mcp_result(result):
    """Extract JSON objects from MCP `tools/call` result (`structuredContent` or `content[].text`)."""
    payloads = []
    if not isinstance(result, dict):
        return payloads
    sc = result.get('structuredContent')
    if isinstance(sc, (dict, list)):
        payloads.append(sc)
    content = result.get('content')
    if isinstance(content, list):
        for item in content:
            if isinstance(item, dict) and item.get('type') == 'text' and isinstance(item.get('text'), str):
                txt = item['text'].strip()
                if txt.startswith(('{', '[')):
                    try:
                        payloads.append(json.loads(txt))
                    except Exception:
                        pass
    return payloads


class WindowRegistry:
    """In-memory cache of desktop apps, windows, snapshot_ids, and element_token -> window_id mappings."""

    def __init__(self):
        self._lock = threading.Lock()
        self.pids = {}       # pid (int) -> {'app_name', 'bundle_id', 'process_name'}
        self.windows = {}    # str(window_id) -> window meta dict
        self.tokens = {}     # element_token -> str(window_id)
        self.snapshots = {}  # snapshot_id (e.g. 's00000001') -> str(window_id)
        self.last_refresh_ts = 0.0

    def _index_elements(self, obj, window_id_str, depth=0):
        if depth > 24 or obj is None:
            return
        if isinstance(obj, dict):
            tok = obj.get('element_token') or obj.get('elementToken')
            if isinstance(tok, str) and tok.strip() and window_id_str:
                self.tokens[tok.strip()] = window_id_str
            for v in obj.values():
                if isinstance(v, (dict, list)):
                    self._index_elements(v, window_id_str, depth + 1)
        elif isinstance(obj, list):
            for item in obj:
                if isinstance(item, (dict, list)):
                    self._index_elements(item, window_id_str, depth + 1)

    def ingest_tool_result(self, tool_name, tool_args, result):
        if not isinstance(result, dict) or result.get('isError'):
            return
        payloads = _extract_json_payloads_from_mcp_result(result)
        if not payloads:
            return
        with self._lock:
            if tool_name == 'list_apps':
                for p in payloads:
                    apps = p.get('apps') if isinstance(p, dict) else p
                    if isinstance(apps, list):
                        for app in apps:
                            if not isinstance(app, dict):
                                continue
                            pid = app.get('pid')
                            if isinstance(pid, int):
                                self.pids[pid] = {
                                    'app_name': str(app.get('name') or app.get('app_name') or ''),
                                    'bundle_id': str(app.get('bundle_id') or app.get('bundleId') or ''),
                                    'process_name': str(app.get('process_name') or app.get('executable') or ''),
                                }
            elif tool_name == 'list_windows':
                fresh_windows = {}
                for p in payloads:
                    wins = p.get('windows') if isinstance(p, dict) else p
                    if isinstance(wins, list):
                        for w in wins:
                            if not isinstance(w, dict):
                                continue
                            wid = w.get('window_id') if w.get('window_id') is not None else w.get('id')
                            if wid is None:
                                continue
                            wid_str = str(wid)
                            pid = w.get('pid')
                            pid_info = self.pids.get(pid, {}) if isinstance(pid, int) else {}
                            app_name = str(
                                w.get('app_name')
                                or w.get('app')
                                or w.get('owner')
                                or pid_info.get('app_name')
                                or ''
                            )
                            bundle_id = str(w.get('bundle_id') or w.get('bundleId') or pid_info.get('bundle_id') or '')
                            process_name = str(w.get('process_name') or pid_info.get('process_name') or '')
                            if isinstance(pid, int) and (app_name or bundle_id):
                                self.pids[pid] = {
                                    'app_name': app_name,
                                    'bundle_id': bundle_id,
                                    'process_name': process_name,
                                }
                            z_idx = w.get('z_index')
                            layer = w.get('layer')
                            fresh_windows[wid_str] = {
                                'window_id': wid_str,
                                'pid': pid if isinstance(pid, int) else None,
                                'app_name': app_name,
                                'bundle_id': bundle_id,
                                'process_name': process_name,
                                'title': str(w.get('title') or w.get('name') or ''),
                                'z_index': z_idx if isinstance(z_idx, int) and not isinstance(z_idx, bool) else None,
                                'layer': layer if isinstance(layer, int) and not isinstance(layer, bool) else 0,
                                'on_current_space': w.get('on_current_space'),
                                'kind': w.get('kind'),
                                'focused': bool(
                                    w.get('focused')
                                    or w.get('is_focused')
                                    or w.get('active')
                                    or w.get('is_active')
                                    or w.get('frontmost')
                                ),
                            }
                if fresh_windows:
                    self.windows = fresh_windows
                    self.last_refresh_ts = time.monotonic()
            elif tool_name == 'get_window_state':
                req_wid = tool_args.get('window_id') if isinstance(tool_args, dict) else None
                req_pid = tool_args.get('pid') if isinstance(tool_args, dict) else None
                for p in payloads:
                    if not isinstance(p, dict):
                        continue
                    win_obj = p.get('window') if isinstance(p.get('window'), dict) else p
                    wid = (
                        win_obj.get('window_id')
                        if win_obj.get('window_id') is not None
                        else (
                            win_obj.get('id')
                            if win_obj.get('id') is not None
                            else (
                                win_obj.get('windowId')
                                if win_obj.get('windowId') is not None
                                else req_wid
                            )
                        )
                    )
                    wid_str = str(wid) if wid is not None else ''
                    if wid_str:
                        existing = dict(self.windows.get(wid_str, {}))
                        pid = win_obj.get('pid') if isinstance(win_obj.get('pid'), int) else (
                            req_pid if isinstance(req_pid, int) else existing.get('pid')
                        )
                        pid_info = self.pids.get(pid, {}) if isinstance(pid, int) else {}
                        existing.update({
                            'window_id': wid_str,
                            'pid': pid,
                            'app_name': str(
                                win_obj.get('app_name')
                                or win_obj.get('app')
                                or existing.get('app_name')
                                or pid_info.get('app_name')
                                or ''
                            ),
                            'bundle_id': str(
                                win_obj.get('bundle_id')
                                or existing.get('bundle_id')
                                or pid_info.get('bundle_id')
                                or ''
                            ),
                            'process_name': str(
                                win_obj.get('process_name')
                                or existing.get('process_name')
                                or pid_info.get('process_name')
                                or ''
                            ),
                            'title': str(win_obj.get('title') or win_obj.get('window_title') or existing.get('title') or ''),
                        })
                        self.windows[wid_str] = existing
                        snap_id = p.get('snapshot_id') or win_obj.get('snapshot_id')
                        if isinstance(snap_id, str) and snap_id.strip():
                            self.snapshots[snap_id.strip()] = wid_str
                        self._index_elements(p, wid_str)

    def _paired_todesk_aliases_unlocked(self):
        """Compute paired ToDesk terminal aliases. Caller MUST hold `self._lock`."""
        manager_aliases = set()
        plain_titles = set()
        for w in self.windows.values():
            app_blob = f"{w.get('app_name', '')} {w.get('bundle_id', '')} {w.get('process_name', '')}"
            if not _is_todesk_app_text(app_blob):
                continue
            t = str(w.get('title', '')).strip()
            m = MANAGER_TITLE_RE.match(t)
            if m:
                manager_aliases.add(m.group(1).strip())
            elif t and t.lower() != 'todesk':
                plain_titles.add(t)
        return manager_aliases & plain_titles

    def paired_todesk_aliases(self):
        with self._lock:
            return self._paired_todesk_aliases_unlocked()

    def is_stale(self, ttl=WINDOW_CACHE_TTL_SEC):
        with self._lock:
            return self.last_refresh_ts <= 0.0 or (time.monotonic() - self.last_refresh_ts) > float(ttl)

    def lookup_target(self, target_args):
        """Resolve authoritative window metadata from cache.

        Returns `(meta_dict_or_None, explicit_target: bool)`.
        Caller-supplied `app_name`/`title`/`window` are NEVER trusted as non-ToDesk proof:
          - They are matched case-insensitively against authoritative `self.windows`:
            * If any matching authoritative window is a ToDesk Remote Terminal -> return it (block).
            * If any matching authoritative window is a ToDesk outer GUI (or caller named ToDesk)
              -> return it so `run_steps` records `todesk_touched=True`.
            * Otherwise (only non-ToDesk or no match, e.g. spoofed `app_name="Notes"`) -> return
              `(None, False)` so authoritative foreground verification still runs.
        Unpacks nested `target: {kind, pid, window_id}` and indexes `<snapshot_id>:<row>` tokens.
        """
        args = target_args if isinstance(target_args, dict) else {}
        nested_target = args.get('target') if isinstance(args.get('target'), dict) else {}
        target_kind = str(nested_target.get('kind') or '').strip().lower()
        scope = str(args.get('scope') or '').strip().lower()

        tok = args.get('element_token') or args.get('elementToken')
        has_tok = isinstance(tok, str) and bool(tok.strip())
        wid = args.get('window_id') if args.get('window_id') is not None else args.get('windowId')
        if wid is None and target_kind == 'window':
            wid = nested_target.get('window_id')
        has_wid = wid is not None and bool(str(wid).strip())
        pid = args.get('pid')
        if pid is None and target_kind == 'window':
            pid = nested_target.get('pid')
        has_pid = isinstance(pid, int) and not isinstance(pid, bool)
        explicit_app = str(args.get('app') or args.get('app_name') or args.get('bundle_id') or '').strip()
        explicit_title = str(args.get('window_title') or args.get('window') or args.get('title') or '').strip()

        # Explicit desktop scope (`scope="desktop"` or `target.kind="desktop"`) handled in `_resolve_and_classify_target`
        if (scope == 'desktop' or target_kind == 'desktop') and not has_tok and not has_wid and not has_pid:
            return None, False

        with self._lock:
            paired = self._paired_todesk_aliases_unlocked()
            if has_tok:
                tok_str = tok.strip()
                mapped_wid = self.tokens.get(tok_str)
                if not mapped_wid and ':' in tok_str:
                    snap_prefix = tok_str.split(':', 1)[0].strip()
                    mapped_wid = self.snapshots.get(snap_prefix)
                if mapped_wid and mapped_wid in self.windows:
                    tok_meta = dict(self.windows[mapped_wid])
                    # If caller ALSO supplied a different window_id that maps to a ToDesk terminal, block Fail-Closed
                    if has_wid:
                        wid_str = str(wid).strip()
                        if wid_str != mapped_wid and wid_str in self.windows:
                            _, wid_is_term = classify_window_meta(self.windows[wid_str], paired)
                            if wid_is_term:
                                return dict(self.windows[wid_str]), True
                    return tok_meta, True
                # Unindexed element_token MUST Fail-Closed (never fall back to caller window_id or foreground)
                return None, True
            if has_wid:
                wid_str = str(wid).strip()
                if wid_str in self.windows:
                    return dict(self.windows[wid_str]), True
                return None, True
            if has_pid:
                matches = [w for w in self.windows.values() if w.get('pid') == pid]
                if len(matches) == 1:
                    return dict(matches[0]), True
                if len(matches) > 1:
                    # Prefer terminal match (Fail-Closed) if multiple windows share pid
                    for w in matches:
                        _, is_term = classify_window_meta(w, paired)
                        if is_term:
                            return dict(w), True
                    return dict(matches[0]), True
                if pid in self.pids:
                    # Do NOT substitute caller-supplied title; leave title empty for Fail-Closed
                    return dict(self.pids[pid], pid=pid, title=''), True
                return None, True
            if explicit_app or explicit_title:
                # Match authoritative `self.windows` by case-insensitive substring (real cua-driver `app`/`window` targeting)
                app_needle = explicit_app.lower()
                title_needle = explicit_title.lower()
                todesk_outer_match = None
                for w in self.windows.values():
                    w_app_blob = f"{w.get('app_name', '')} {w.get('bundle_id', '')} {w.get('process_name', '')}".lower()
                    w_title = str(w.get('title', '') or '').lower()
                    if app_needle and app_needle not in w_app_blob:
                        continue
                    if title_needle and title_needle not in w_title:
                        continue
                    is_td, is_term = classify_window_meta(w, paired)
                    if is_term:
                        return dict(w), True
                    if is_td and todesk_outer_match is None:
                        todesk_outer_match = dict(w)
                if todesk_outer_match is not None:
                    return todesk_outer_match, True
                # Also check caller text itself for ToDesk terminal / ToDesk app markers (never trust as non-ToDesk!)
                caller_meta = {'app_name': explicit_app, 'title': explicit_title}
                caller_is_td, caller_is_term = classify_window_meta(caller_meta, paired)
                if caller_is_term or caller_is_td:
                    return caller_meta, True
            return None, False

    def focused_window(self):
        with self._lock:
            for w in self.windows.values():
                if w.get('focused'):
                    return dict(w)
            # Real `cua-driver 0.73.1` reports `z_index` (max integer = frontmost) instead of `focused`
            best = None
            best_z = None
            for w in self.windows.values():
                if w.get('kind') == 'window_sharing_indicator':
                    continue
                if w.get('layer', 0) != 0:
                    continue
                if w.get('on_current_space') is False:
                    continue
                z = w.get('z_index')
                if isinstance(z, int) and not isinstance(z, bool):
                    if best_z is None or z > best_z:
                        best_z = z
                        best = w
            return dict(best) if best is not None else None

    def any_todesk_terminal_open(self):
        with self._lock:
            paired = self._paired_todesk_aliases_unlocked()
            for w in self.windows.values():
                _, is_term = classify_window_meta(w, paired)
                if is_term:
                    return dict(w)
            return None

    def any_todesk_window_open(self):
        with self._lock:
            for w in self.windows.values():
                app_blob = f"{w.get('app_name', '')} {w.get('bundle_id', '')} {w.get('process_name', '')}"
                if _is_todesk_app_text(app_blob):
                    return dict(w)
            return None


def _probe_os_frontmost_app():
    """Lightweight OS-level frontmost app name/title fallback for bare foreground calls."""
    if sys.platform == 'darwin':
        try:
            res = subprocess.run(
                [
                    'osascript',
                    '-e',
                    'tell application "System Events" to get name of first application process whose frontmost is true',
                ],
                capture_output=True,
                encoding='utf-8',
                errors='replace',
                timeout=2,
            )
            if res.returncode == 0:
                return res.stdout.strip()
        except Exception:
            pass
    elif sys.platform == 'win32':  # pragma: no cover
        try:
            user32 = ctypes.windll.user32
            kernel32 = ctypes.windll.kernel32
            user32.GetForegroundWindow.restype = ctypes.c_void_p
            user32.GetWindowTextW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
            user32.GetWindowTextW.restype = ctypes.c_int
            user32.GetWindowThreadProcessId.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]
            user32.GetWindowThreadProcessId.restype = ctypes.c_ulong
            kernel32.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
            kernel32.OpenProcess.restype = ctypes.c_void_p
            kernel32.QueryFullProcessImageNameW.argtypes = [
                ctypes.c_void_p, ctypes.c_ulong, ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_ulong),
            ]
            kernel32.QueryFullProcessImageNameW.restype = ctypes.c_int
            kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
            kernel32.CloseHandle.restype = ctypes.c_int

            hwnd = user32.GetForegroundWindow()
            if hwnd:
                parts = []
                title_buf = ctypes.create_unicode_buffer(256)
                if user32.GetWindowTextW(hwnd, title_buf, 256) > 0:
                    parts.append(title_buf.value)
                pid = ctypes.c_ulong(0)
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                if pid.value:
                    hproc = kernel32.OpenProcess(0x1000, 0, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
                    if hproc:
                        try:
                            path_buf = ctypes.create_unicode_buffer(512)
                            size = ctypes.c_ulong(512)
                            if kernel32.QueryFullProcessImageNameW(hproc, 0, path_buf, ctypes.byref(size)):
                                parts.append(os.path.basename(path_buf.value))
                        finally:
                            kernel32.CloseHandle(hproc)
                return ' '.join(p for p in parts if p).strip()
        except Exception:
            pass
    return ''


# ---------------------------------------------------------------------------
# Upstream `cua-driver mcp` Stdio Subprocess Bridge
# ---------------------------------------------------------------------------

def _read_jsonrpc_message(stream):
    """Read one JSON-RPC message supporting both newline-delimited JSON and Content-Length framing.

    Returns `(msg_dict_or_None, use_content_length: bool, error_str_or_None)`.
    Returns `(None, False, None)` on clean EOF.
    """
    while True:
        first_line = stream.readline()
        if not first_line:
            return None, False, None
        stripped = first_line.strip()
        if not stripped:
            continue

        use_content_length = False
        if not stripped.startswith((b'{', b'[')) and b':' in stripped:
            use_content_length = True
            headers = {}
            cur = stripped
            while cur:
                if b':' in cur:
                    hk, hv = cur.split(b':', 1)
                    headers[hk.strip().lower()] = hv.strip()
                nxt = stream.readline()
                if not nxt or nxt in (b'\r\n', b'\n'):
                    break
                cur = nxt.strip()
            try:
                length = int(headers.get(b'content-length', b'-1'))
            except ValueError:
                length = -1
            if length < 0 or length > 32 * 1024 * 1024:
                return None, True, 'Invalid Content-Length'
            raw_body = b''
            while len(raw_body) < length:
                chunk = stream.read(length - len(raw_body))
                if not chunk:
                    return None, True, None
                raw_body += chunk
        else:
            raw_body = stripped

        try:
            msg = json.loads(raw_body.decode('utf-8'))
            return msg, use_content_length, None
        except Exception as exc:
            return None, use_content_length, f'Parse error: {exc}'


def _write_jsonrpc_message(stream, obj, use_content_length=False):
    payload = json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if use_content_length:
        stream.write(f'Content-Length: {len(payload)}\r\n\r\n'.encode('ascii') + payload)
    else:
        stream.write(payload + b'\n')
    stream.flush()


class UpstreamCuaClient:
    """Manages lazy startup, JSON-RPC forwarding, stderr capture, and graceful degradation."""

    def __init__(self, binary_path=None):
        self._explicit_binary = binary_path
        self._lock = threading.Lock()
        self._proc = None
        self._next_id = 1
        self._stderr_lines = []
        self._stderr_lock = threading.Lock()
        self.binary_path = None
        self.last_error = None
        self.initialized = False
        self.cached_raw_tools = None
        atexit.register(self.close)

    def _stderr_summary(self):
        with self._stderr_lock:
            return _redact_diagnostic_text('\n'.join(self._stderr_lines))

    def _drain_stderr(self, pipe):
        try:
            for raw in iter(pipe.readline, b''):
                line = raw.decode('utf-8', errors='replace').rstrip('\r\n')
                if not line:
                    continue
                with self._stderr_lock:
                    self._stderr_lines.append(line)
                    if len(self._stderr_lines) > 30:
                        self._stderr_lines = self._stderr_lines[-30:]
        except Exception:
            pass

    def _build_upstream_env(self):
        env = os.environ.copy()
        # P0-1: Disable run_script in upstream unless explicitly opted in
        if 'run_script' not in get_opt_in_tools():
            env['CUA_DRIVER_DISABLE_RUN_SCRIPT'] = '1'
        else:
            env.pop('CUA_DRIVER_DISABLE_RUN_SCRIPT', None)

        # P0-3: Inject strict managed-policy.yaml (never mix bounded manifest into managed policy)
        managed_policy = get_managed_policy_path()
        if os.path.isfile(managed_policy):
            env.setdefault('CUA_DRIVER_MANAGED_POLICY_FILE', managed_policy)

        # P0-3: Bounded manifest is opt-in after host cua-driver version validation
        if is_bounded_manifest_enabled():
            bounded_manifest = get_bounded_manifest_path()
            if os.path.isfile(bounded_manifest):
                env.setdefault('CUA_DRIVER_PERMISSION_MODE', 'bounded')
                env.setdefault('CUA_DRIVER_CAPABILITY_MANIFEST_FILE', bounded_manifest)
        return env

    def is_running(self):
        return self._proc is not None and self._proc.poll() is None and self.initialized

    def _cleanup_proc(self, proc, stderr_thread=None):
        if proc is None:
            return
        try:
            if proc.stdin and not proc.stdin.closed:
                proc.stdin.close()
        except Exception:
            pass
        try:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=2)
        except Exception:
            try:
                proc.kill()
                proc.wait(timeout=2)
            except Exception:
                pass
        if stderr_thread is not None and stderr_thread.is_alive():
            try:
                stderr_thread.join(timeout=0.5)
            except Exception:
                pass
        for stream in (proc.stdout, proc.stderr):
            if stream is not None and not stream.closed:
                try:
                    stream.close()
                except Exception:
                    pass

    def close(self):
        with self._lock:
            proc = self._proc
            stderr_thread = getattr(self, '_stderr_thread', None)
            self._proc = None
            self._stderr_thread = None
            self.initialized = False
        self._cleanup_proc(proc, stderr_thread)

    def _send_and_recv_locked(self, method, params=None, expect_reply=True):
        if self._proc is None or self._proc.poll() is not None:
            raise RuntimeError(self._format_exit_error())
        msg = {'jsonrpc': '2.0', 'method': method}
        req_id = None
        if expect_reply:
            req_id = self._next_id
            self._next_id += 1
            msg['id'] = req_id
        if params is not None:
            msg['params'] = params
        try:
            _write_jsonrpc_message(self._proc.stdin, msg, use_content_length=False)
        except Exception as exc:
            raise RuntimeError(f'Failed writing to upstream cua-driver: {exc}') from exc

        if not expect_reply:
            return None

        # Read until matching response id (skip upstream notifications)
        while True:
            resp, _, err = _read_jsonrpc_message(self._proc.stdout)
            if err:
                raise RuntimeError(f'Upstream protocol error: {err}')
            if resp is None:
                raise RuntimeError(self._format_exit_error())
            if isinstance(resp, dict) and resp.get('id') == req_id:
                return resp

    def _format_exit_error(self):
        code = self._proc.poll() if self._proc is not None else None
        stderr_txt = self._stderr_summary()
        parts = ['Upstream cua-driver mcp is not running']
        if code is not None:
            parts.append(f'(exit={code})')
        if stderr_txt:
            parts.append(f'stderr={stderr_txt}')
        return ' '.join(parts)

    def ensure_started(self):
        """Ensure upstream `cua-driver mcp` is running and initialized. Returns True if ready."""
        with self._lock:
            if self._proc is not None and self._proc.poll() is None and self.initialized:
                return True

            self.binary_path = self._explicit_binary or find_cua_driver_binary()
            if not self.binary_path:
                self.last_error = 'cua-driver binary not found on PATH or standard install directories'
                return False

            # Clean up any dead process before restarting
            if self._proc is not None:
                old_proc = self._proc
                old_thread = getattr(self, '_stderr_thread', None)
                self._proc = None
                self._stderr_thread = None
                self.initialized = False
                self._cleanup_proc(old_proc, old_thread)

            with self._stderr_lock:
                self._stderr_lines.clear()

            env = self._build_upstream_env()
            extra_args = os.environ.get('CUA_DRIVER_MCP_EXTRA_ARGS', '').strip().split()
            cmd = [self.binary_path, 'mcp', *extra_args]
            try:
                self._proc = subprocess.Popen(
                    cmd,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    env=env,
                )
            except Exception as exc:
                self.last_error = _redact_diagnostic_text(f'Failed to spawn cua-driver mcp: {exc}')
                self._proc = None
                return False

            t = threading.Thread(target=self._drain_stderr, args=(self._proc.stderr,), daemon=True)
            self._stderr_thread = t
            t.start()

            try:
                resp = self._send_and_recv_locked(
                    'initialize',
                    {
                        'protocolVersion': DEFAULT_PROTOCOL,
                        'capabilities': {},
                        'clientInfo': {'name': SERVER_NAME, 'version': SERVER_VERSION},
                    },
                    expect_reply=True,
                )
                if 'error' in resp:
                    raise RuntimeError(f"Upstream initialize error: {resp['error']}")
                self._send_and_recv_locked('notifications/initialized', {}, expect_reply=False)
                self.initialized = True
                self.last_error = None
                return True
            except Exception as exc:
                self.last_error = _redact_diagnostic_text(str(exc))
                proc = self._proc
                stderr_thread = getattr(self, '_stderr_thread', None)
                self._proc = None
                self._stderr_thread = None
                self.initialized = False
                self._cleanup_proc(proc, stderr_thread)
                return False

    def request(self, method, params=None):
        if not self.ensure_started():
            return None, self.last_error or 'cua-driver unavailable'
        with self._lock:
            try:
                resp = self._send_and_recv_locked(method, params, expect_reply=True)
                return resp, None
            except Exception as exc:
                self.last_error = _redact_diagnostic_text(str(exc))
                proc = self._proc
                stderr_thread = getattr(self, '_stderr_thread', None)
                self._proc = None
                self._stderr_thread = None
                self.initialized = False
                self._cleanup_proc(proc, stderr_thread)
                return None, self.last_error


# ---------------------------------------------------------------------------
# Guard Proxy Core
# ---------------------------------------------------------------------------

def format_tool_result(payload, is_error=False):
    text = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False, indent=2)
    return {
        'content': [{'type': 'text', 'text': text}],
        'isError': bool(is_error),
    }


class DesktopCuaGuardServer:
    def __init__(self, upstream=None, audit_logger=None, lock_path=None):
        self.upstream = upstream or UpstreamCuaClient()
        self.audit = audit_logger or AuditLogger()
        self.lock_path = lock_path
        self.registry = WindowRegistry()

    def _refresh_windows_from_upstream(self):
        if not self.upstream.is_running() and not self.upstream.ensure_started():
            return False
        resp, err = self.upstream.request('tools/call', {'name': 'list_windows', 'arguments': {}})
        if err or not isinstance(resp, dict) or 'result' not in resp:
            return False
        self.registry.ingest_tool_result('list_windows', {}, resp['result'])
        return True

    @staticmethod
    def _is_desktop_scope(tool_args):
        args = tool_args if isinstance(tool_args, dict) else {}
        scope = str(args.get('scope') or '').strip().lower()
        nested = args.get('target') if isinstance(args.get('target'), dict) else {}
        target_kind = str(nested.get('kind') or '').strip().lower()
        return scope == 'desktop' or target_kind == 'desktop'

    def _resolve_and_classify_target(self, tool_args, allow_refresh=True):
        """Return `(meta_dict, is_todesk_app, is_todesk_terminal, explicit_verified_non_todesk_terminal)`."""
        # P0-2 (real cua-driver 0.73.1): Whole-desktop coordinate mode (`scope="desktop"` or
        # `target.kind="desktop"`) can click arbitrary on-screen pixels including a non-frontmost
        # visible ToDesk Remote Terminal window -> force live refresh & Fail-Closed whenever any
        # ToDesk terminal is open, refresh fails, or frontmost app is ToDesk.
        if self._is_desktop_scope(tool_args):
            refreshed_ok = self._refresh_windows_from_upstream() if allow_refresh else True
            open_term = self.registry.any_todesk_terminal_open()
            front_app = _probe_os_frontmost_app()
            if not refreshed_ok or open_term is not None or _is_todesk_app_text(front_app):
                meta = dict(open_term) if open_term is not None else {'app_name': front_app or 'ToDesk'}
                meta['is_todesk_app'] = True
                meta['is_todesk_terminal'] = True
                return meta, True, True, False
            return {'is_todesk_app': False, 'is_todesk_terminal': False}, False, False, False

        meta, explicit = self.registry.lookup_target(tool_args)
        cached_is_todesk = bool(meta and classify_window_meta(meta, self.registry.paired_todesk_aliases())[0])
        need_refresh = allow_refresh and (
            meta is None
            or self.registry.is_stale()
            or cached_is_todesk
        )
        refreshed_ok = True
        if need_refresh:
            refreshed_ok = self._refresh_windows_from_upstream()
            meta, explicit = self.registry.lookup_target(tool_args)

        paired = self.registry.paired_todesk_aliases()

        if meta is not None:
            is_td, is_term = classify_window_meta(meta, paired)
            if not refreshed_ok and is_td:
                # P1-3: Refresh failed while targeting a ToDesk window -> Fail-Closed
                enriched = dict(meta, is_todesk_app=True, is_todesk_terminal=True)
                return enriched, True, True, False
            enriched = dict(meta, is_todesk_app=is_td, is_todesk_terminal=is_term)
            return enriched, is_td, is_term, (explicit and not is_term)

        # Explicit target provided (window_id / pid / element_token) but STILL unresolved after refresh
        if explicit:
            open_term = self.registry.any_todesk_terminal_open()
            front_app = _probe_os_frontmost_app()
            if (
                not refreshed_ok
                or open_term is not None
                or _is_todesk_app_text(front_app)
            ):
                return {'app_name': front_app or 'ToDesk', 'is_todesk_app': True, 'is_todesk_terminal': True}, True, True, False
            return {'is_todesk_app': False, 'is_todesk_terminal': False}, False, False, False

        # Implicit foreground / bare coordinate call (no authoritative window_id, pid, or element_token)
        if not refreshed_ok:
            # Refresh failed -> do not trust stale focused_window(); Fail-Closed if any ToDesk risk
            if self.registry.any_todesk_window_open() is not None or _is_todesk_app_text(_probe_os_frontmost_app()):
                return {'app_name': 'ToDesk', 'is_todesk_app': True, 'is_todesk_terminal': True}, True, True, False

        focused = self.registry.focused_window()
        if focused is not None and refreshed_ok:
            is_td, is_term = classify_window_meta(focused, paired)
            enriched = dict(focused, is_todesk_app=is_td, is_todesk_terminal=is_term)
            return enriched, is_td, is_term, False

        # P1-1: Upstream did not mark any focused window (or refresh failed) -> check OS frontmost AND open ToDesk terminals
        front_app = _probe_os_frontmost_app()
        if _is_todesk_app_text(front_app):
            return {'app_name': front_app, 'is_todesk_app': True, 'is_todesk_terminal': True}, True, True, False

        open_term = self.registry.any_todesk_terminal_open()
        if open_term is not None:
            enriched = dict(open_term, is_todesk_app=True, is_todesk_terminal=True)
            return enriched, True, True, False

        return {'is_todesk_app': False, 'is_todesk_terminal': False}, False, False, False

    def _validate_run_steps(self, tool_args, depth=0, inherited_target=None, state=None):
        """Recursively validate `run_steps` for allowlist, depth limit, ToDesk terminal, and cross-step focus shift.

        `state` is shared across the entire recursion tree so touching ToDesk at any nesting
        level enforces cross-step focus Fail-Closed on all subsequent steps at any level.

        Returns `(ok: bool, reason_code: str, error_message: str, audit_meta: dict)`.
        """
        if state is None:
            state = {'todesk_touched': False}

        if depth > MAX_STEP_RECURSION_DEPTH:
            return (
                False,
                'run_steps_depth_exceeded',
                f'run_steps nesting exceeds maximum depth ({MAX_STEP_RECURSION_DEPTH})',
                {},
            )

        steps = tool_args.get('steps') if isinstance(tool_args, dict) else None
        if not isinstance(steps, list):
            return False, 'run_steps_invalid_payload', 'run_steps requires a list in "steps"', {}

        base_target = dict(inherited_target or {})
        for k in ('window_id', 'windowId', 'pid', 'target', 'scope', 'app', 'app_name', 'bundle_id', 'window_title', 'window', 'title'):
            if k in tool_args and tool_args[k] is not None:
                base_target[k] = tool_args[k]

        last_meta = {}
        step_meta_keys = frozenset({'wait_for', 'expect', 'timeout_ms'})

        for idx, step in enumerate(steps):
            if not isinstance(step, dict):
                return False, 'run_steps_invalid_payload', f'run_steps[{idx}] must be an object', {}

            # Support all 3 real `cua-driver 0.73.1` step forms:
            #   1) {tool/action/name/method, args/arguments/params/<fields>}
            #   2) shorthand {<tool_name>: {<args>}} (+ optional wait_for/expect/timeout_ms)
            #   3) pure check-only step ({wait_for?, expect?, timeout_ms?})
            step_tool = step.get('tool') or step.get('action') or step.get('name') or step.get('method')
            raw_step_args = None
            if step_tool is None:
                action_keys = [k for k in step.keys() if k not in step_meta_keys]
                if not action_keys and ('wait_for' in step or 'expect' in step):
                    # Pure read-only wait/check step
                    continue
                if len(action_keys) == 1 and isinstance(step.get(action_keys[0]), dict):
                    step_tool = action_keys[0]
                    raw_step_args = step[step_tool]

            allowed, reason_code = check_tool_policy(step_tool)
            if not allowed:
                return (
                    False,
                    reason_code,
                    f'Tool "{step_tool}" inside run_steps[{idx}] is disallowed by desktop-cua policy ({reason_code})',
                    {},
                )

            if raw_step_args is None:
                raw_step_args = step.get('arguments') if isinstance(step.get('arguments'), dict) else (
                    step.get('args') if isinstance(step.get('args'), dict) else (
                        step.get('params') if isinstance(step.get('params'), dict) else step
                    )
                )
            step_args = dict(raw_step_args)

            # Determine whether the step itself declared an explicit window/element target
            step_nested_target = step_args.get('target') if isinstance(step_args.get('target'), dict) else {}
            step_has_explicit_target = any(
                step_args.get(k) is not None and str(step_args.get(k)).strip() != ''
                for k in ('window_id', 'windowId', 'element_token', 'elementToken')
            ) or (
                str(step_nested_target.get('kind') or '').strip().lower() == 'window'
                and step_nested_target.get('window_id') is not None
            )

            # Inherit batch-level target keys if step didn't override them
            merged_target = dict(base_target)
            for k in ('window_id', 'windowId', 'pid', 'target', 'scope', 'element_token', 'elementToken', 'app', 'app_name', 'bundle_id', 'window_title', 'window', 'title'):
                if k in step_args and step_args[k] is not None:
                    merged_target[k] = step_args[k]

            if step_tool == 'run_steps':
                ok, rcode, errmsg, meta = self._validate_run_steps(
                    step_args,
                    depth=depth + 1,
                    inherited_target=merged_target,
                    state=state,
                )
                if not ok:
                    return False, rcode, errmsg, meta
                continue

            if step_tool in TODESK_TERMINAL_BLOCKED_TOOLS:
                meta, is_td, is_term, verified_non_td_term = self._resolve_and_classify_target(merged_target, allow_refresh=True)
                last_meta = meta
                if is_term:
                    return False, 'todesk_remote_terminal_guard', TODESK_BLOCK_MESSAGE, meta
                # P0-2 Cross-step focus guard (shared across all nesting depths):
                if state['todesk_touched'] and not (step_has_explicit_target and verified_non_td_term and not is_td):
                    return False, 'todesk_cross_step_focus_guard', TODESK_BLOCK_MESSAGE, meta
                if is_td:
                    state['todesk_touched'] = True

        return True, 'ok', '', last_meta

    def handle_desktop_doctor(self, tool_args):
        include_remediation = True
        if isinstance(tool_args, dict) and 'include_remediation' in tool_args:
            include_remediation = bool(tool_args['include_remediation'])

        binary = self.upstream._explicit_binary or find_cua_driver_binary()
        version = probe_cua_driver_version(binary) if binary else None
        daemon_status = probe_cua_driver_status(binary) if binary else None
        policies = inspect_policy_files()
        perms = probe_os_permissions(binary_path=binary)

        lock_path = self.lock_path or get_lock_path()
        lock_dir = os.path.dirname(lock_path) or '.'
        lock_dir_writable = os.access(lock_dir, os.W_OK) if os.path.isdir(lock_dir) else os.access(os.path.dirname(lock_dir) or '.', os.W_OK)

        audit_path = self.audit.path
        audit_dir = os.path.dirname(audit_path) or '.'
        audit_dir_writable = os.access(audit_dir, os.W_OK) if os.path.isdir(audit_dir) else os.access(os.path.dirname(audit_dir) or '.', os.W_OK)

        exposed = [DESKTOP_DOCTOR_TOOL_NAME]
        if binary and (self.upstream.is_running() or self.upstream.ensure_started()):
            resp, _ = self.upstream.request('tools/list', {})
            if isinstance(resp, dict) and isinstance(resp.get('result', {}).get('tools'), list):
                exposed = [
                    t['name'] for t in resp['result']['tools']
                    if isinstance(t, dict) and check_tool_policy(t.get('name'))[0]
                ]
                if DESKTOP_DOCTOR_TOOL_NAME not in exposed:
                    exposed.append(DESKTOP_DOCTOR_TOOL_NAME)

        ready = bool(
            binary
            and self.upstream.is_running()
            and policies['managedPolicy']['valid']
            and perms.get('ready', False)
        )

        payload = {
            'ok': ready,
            'server': {'name': SERVER_NAME, 'version': SERVER_VERSION},
            'platform': sys.platform,
            'machine': platform.machine(),
            'process': {
                'executable': sys.executable,
                'pid': os.getpid(),
                'ppid': os.getppid(),
            },
            'cuaDriver': {
                'installed': bool(binary),
                'path': binary,
                'version': version,
                'running': self.upstream.is_running(),
                'daemonStatus': daemon_status,
                'lastError': self.upstream.last_error,
            },
            'policies': policies,
            'permissions': perms,
            'lockFile': {'path': lock_path, 'dirWritable': lock_dir_writable},
            'auditLog': {'path': audit_path, 'dirWritable': audit_dir_writable},
            'exposedTools': exposed,
            'defaultCoreTools': list(ALLOWED_CORE_TOOLS),
            'optInToolsEnabled': sorted(get_opt_in_tools()),
            'runScriptDisabled': 'run_script' not in get_opt_in_tools(),
            'todeskGuard': {
                'enabled': True,
                'blockedTools': sorted(TODESK_TERMINAL_BLOCKED_TOOLS),
                'crossStepFocusGuard': True,
                'maxStepRecursionDepth': MAX_STEP_RECURSION_DEPTH,
            },
        }

        if include_remediation:
            remediation = []
            if not binary:
                if sys.platform == 'darwin':
                    remediation.append('安装 cua-driver（macOS）：按 Cua Driver 官方发布包安装至 ~/.local/bin/cua-driver 或 /opt/homebrew/bin/cua-driver，或设置 CUA_DRIVER_BIN。')
                elif sys.platform == 'win32':
                    remediation.append('安装 cua-driver（Windows）：运行东昉 HIS 一键部署脚本自动从内/外网镜像安装至 %LOCALAPPDATA%\\cua-driver\\bin\\cua-driver.exe，或放入 %USERPROFILE%\\.local\\bin\\cua-driver.exe / 设置 CUA_DRIVER_BIN。')
                else:
                    remediation.append('安装 cua-driver（Linux）：安装至 ~/.local/bin/cua-driver 并确保已启用 AT-SPI，或设置 CUA_DRIVER_BIN。')
            if binary and not self.upstream.is_running():
                remediation.append('运行 `cua-driver status` 与 `cua-driver --version` 核验本地 daemon 及 managed-policy.yaml schema 兼容性。')
            if sys.platform == 'darwin' and not perms.get('ready', False):
                remediation.append(
                    '打开「系统设置 → 隐私与安全性」为实际宿主应用（Orca / Antigravity / Terminal 等）授予「辅助功能」与「屏幕录制」权限后重启会话。'
                )
            remediation.append(
                '合规红线：严禁安装或启用 `cua-perception` 扩展（AGPL-3.0-only 协议与商用发布冲突）。'
            )
            payload['remediation'] = remediation

        return payload, False

    def handle_tools_list(self):
        tools = []
        if self.upstream.ensure_started():
            resp, _err = self.upstream.request('tools/list', {})
            if isinstance(resp, dict) and isinstance(resp.get('result', {}).get('tools'), list):
                for tool in resp['result']['tools']:
                    if not isinstance(tool, dict):
                        continue
                    tname = tool.get('name')
                    if tname == DESKTOP_DOCTOR_TOOL_NAME:
                        continue
                    allowed, _ = check_tool_policy(tname)
                    if allowed:
                        tools.append(tool)
        tools.append(DESKTOP_DOCTOR_SCHEMA)
        return {'tools': tools}

    def handle_tools_call(self, params):
        start = time.monotonic()
        name = params.get('name') if isinstance(params, dict) else None
        raw_args = params.get('arguments') if isinstance(params, dict) else {}
        tool_args = raw_args if isinstance(raw_args, dict) else {}

        # 1. Built-in desktop_doctor (always available, lock-free)
        if name == DESKTOP_DOCTOR_TOOL_NAME:
            payload, is_err = self.handle_desktop_doctor(tool_args)
            dur = int((time.monotonic() - start) * 1000)
            self.audit.write('tool_call', name, 'allowed', 'ok', dur, {})
            return format_tool_result(payload, is_err)

        # 2. Enforce protocol-level allowlist on tools/call too
        allowed, reason_code = check_tool_policy(name)
        if not allowed:
            dur = int((time.monotonic() - start) * 1000)
            self.audit.write('policy_block', str(name or ''), 'denied_not_in_allowlist', reason_code, dur, _build_safe_audit_target({}, tool_args))
            return format_tool_result(
                {
                    'ok': False,
                    'errorCode': reason_code.upper(),
                    'error': f'Tool "{name}" is not allowed by desktop-cua guard policy ({reason_code}).',
                },
                is_error=True,
            )

        # 3. Check upstream availability (graceful degradation)
        if not self.upstream.ensure_started():
            dur = int((time.monotonic() - start) * 1000)
            code = 'cua_driver_missing' if not self.upstream.binary_path else 'cua_driver_unavailable'
            self.audit.write('tool_call', name, 'degraded_unavailable', code, dur, _build_safe_audit_target({}, tool_args))
            return format_tool_result(
                {
                    'ok': False,
                    'errorCode': code.upper(),
                    'error': (
                        f'desktop-cua is running in degraded mode ({code}). '
                        'Call `desktop_doctor` for installation, policy, and permission diagnostics.'
                    ),
                    'detail': self.upstream.last_error,
                },
                is_error=True,
            )

        # 4. Protocol-level ToDesk Remote Terminal anti-bypass guard
        audit_meta = {}
        if name == 'run_steps':
            ok, rcode, errmsg, audit_meta = self._validate_run_steps(tool_args, depth=0)
            if not ok:
                dur = int((time.monotonic() - start) * 1000)
                decision = 'denied_todesk_terminal' if 'todesk' in rcode else 'denied_not_in_allowlist'
                self.audit.write('policy_block', name, decision, rcode, dur, _build_safe_audit_target(audit_meta, tool_args))
                return format_tool_result(
                    {'ok': False, 'errorCode': rcode.upper(), 'error': errmsg},
                    is_error=True,
                )
        elif name in TODESK_TERMINAL_BLOCKED_TOOLS:
            meta, _is_td, is_term, _ = self._resolve_and_classify_target(tool_args, allow_refresh=True)
            audit_meta = meta
            if is_term:
                dur = int((time.monotonic() - start) * 1000)
                self.audit.write(
                    'policy_block',
                    name,
                    'denied_todesk_terminal',
                    'todesk_remote_terminal_guard',
                    dur,
                    _build_safe_audit_target(meta, tool_args),
                )
                return format_tool_result(
                    {
                        'ok': False,
                        'errorCode': 'TODESK_REMOTE_TERMINAL_BLOCKED',
                        'error': TODESK_BLOCK_MESSAGE,
                    },
                    is_error=True,
                )

        # 5. Execute upstream call (mutating tools acquire shared his-desktop-ops.lock)
        needs_lock = name not in READ_ONLY_TOOLS
        try:
            lock_cm = desktop_ops_lock(owner=SERVER_NAME, lock_path=self.lock_path) if needs_lock else contextlib.nullcontext()
            with lock_cm:
                resp, err = self.upstream.request('tools/call', {'name': name, 'arguments': tool_args})
        except DesktopOpsLockTimeoutError:
            dur = int((time.monotonic() - start) * 1000)
            self.audit.write('lock_timeout', name, 'error', 'lock_timeout', dur, _build_safe_audit_target(audit_meta, tool_args))
            return format_tool_result(
                {
                    'ok': False,
                    'errorCode': 'DESKTOP_OPS_LOCK_TIMEOUT',
                    'error': '另一个桌面或 his-remote-ops 操作正在占用共享互斥锁，请稍后重试。',
                },
                is_error=True,
            )

        dur = int((time.monotonic() - start) * 1000)
        if err or not isinstance(resp, dict):
            self.audit.write('tool_call', name, 'error', 'upstream_error', dur, _build_safe_audit_target(audit_meta, tool_args))
            return format_tool_result(
                {
                    'ok': False,
                    'errorCode': 'UPSTREAM_ERROR',
                    'error': 'Upstream cua-driver call failed; run `desktop_doctor` for diagnostics.',
                    'detail': _redact_diagnostic_text(err or 'empty upstream response'),
                },
                is_error=True,
            )

        if 'error' in resp:
            self.audit.write('tool_call', name, 'error', 'upstream_rpc_error', dur, _build_safe_audit_target(audit_meta, tool_args))
            return format_tool_result(
                {
                    'ok': False,
                    'errorCode': 'UPSTREAM_RPC_ERROR',
                    'error': _redact_diagnostic_text(resp['error'].get('message', 'Upstream RPC error')) if isinstance(resp['error'], dict) else 'Upstream RPC error',
                },
                is_error=True,
            )

        result = resp.get('result', {})
        if name in ('list_apps', 'list_windows', 'get_window_state'):
            self.registry.ingest_tool_result(name, tool_args, result)

        self.audit.write('tool_call', name, 'allowed', 'ok', dur, _build_safe_audit_target(audit_meta, tool_args))
        return result

    def handle_jsonrpc_message(self, msg):
        if not isinstance(msg, dict) or 'method' not in msg:
            return None
        if 'id' not in msg:
            return None

        method = msg.get('method')
        msg_id = msg.get('id')
        raw_params = msg.get('params')
        params = raw_params if isinstance(raw_params, dict) else {}

        if method == 'initialize':
            req_proto = params.get('protocolVersion')
            proto = req_proto if req_proto in SUPPORTED_PROTOCOLS else DEFAULT_PROTOCOL
            return {
                'jsonrpc': '2.0',
                'id': msg_id,
                'result': {
                    'protocolVersion': proto,
                    'capabilities': {'tools': {}},
                    'serverInfo': {'name': SERVER_NAME, 'version': SERVER_VERSION},
                },
            }
        if method == 'ping':
            return {'jsonrpc': '2.0', 'id': msg_id, 'result': {}}
        if method == 'tools/list':
            return {'jsonrpc': '2.0', 'id': msg_id, 'result': self.handle_tools_list()}
        if method == 'resources/list':
            return {'jsonrpc': '2.0', 'id': msg_id, 'result': {'resources': []}}
        if method == 'prompts/list':
            return {'jsonrpc': '2.0', 'id': msg_id, 'result': {'prompts': []}}
        if method == 'tools/call':
            return {'jsonrpc': '2.0', 'id': msg_id, 'result': self.handle_tools_call(params)}

        return {
            'jsonrpc': '2.0',
            'id': msg_id,
            'error': {'code': -32601, 'message': f'Method not found: {method}'},
        }


def serve_stdio():
    stdin = sys.stdin.buffer
    stdout = sys.stdout.buffer
    server = DesktopCuaGuardServer()
    try:
        while True:
            msg, use_content_length, err = _read_jsonrpc_message(stdin)
            if err:
                _write_jsonrpc_message(
                    stdout,
                    {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': err}},
                    use_content_length=use_content_length,
                )
                continue
            if msg is None:
                break
            reply = server.handle_jsonrpc_message(msg)
            if reply is not None:
                _write_jsonrpc_message(stdout, reply, use_content_length=use_content_length)
    finally:
        server.upstream.close()


def run_selftest():
    """Built-in offline smoke test (degraded initialize + desktop_doctor + ToDesk classifier + lock)."""
    with tempfile.TemporaryDirectory() as td:
        env = os.environ.copy()
        env['CUA_DRIVER_BIN'] = os.path.join(td, 'nonexistent-cua-driver')
        env['HIS_DESKTOP_OPS_LOCK_PATH'] = os.path.join(td, 'ops.lock')
        env['DESKTOP_CUA_AUDIT_LOG'] = os.path.join(td, 'audit.jsonl')

        reqs = [
            {
                'jsonrpc': '2.0',
                'id': 1,
                'method': 'initialize',
                'params': {'protocolVersion': '2024-11-05', 'capabilities': {}, 'clientInfo': {'name': 'selftest', 'version': '1.0'}},
            },
            {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'desktop_doctor', 'arguments': {}}},
            {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'run_script', 'arguments': {'script': '1+1'}}},
        ]
        stdin_bytes = ('\n'.join(json.dumps(r) for r in reqs) + '\n').encode('utf-8')
        proc = subprocess.run(
            [sys.executable, '-I', '-X', 'utf8', os.path.abspath(__file__)],
            input=stdin_bytes,
            capture_output=True,
            env=env,
            timeout=15,
        )
        assert proc.returncode == 0, f'guard exited {proc.returncode}: {proc.stderr.decode("utf-8", "replace")}'
        lines = [json.loads(ln) for ln in proc.stdout.decode('utf-8').splitlines() if ln.strip()]
        assert len(lines) == 4, f'Expected 4 responses, got {len(lines)}'
        assert lines[0]['result']['serverInfo']['name'] == SERVER_NAME
        assert [t['name'] for t in lines[1]['result']['tools']] == [DESKTOP_DOCTOR_TOOL_NAME]
        doc = json.loads(lines[2]['result']['content'][0]['text'])
        assert doc['cuaDriver']['installed'] is False
        assert doc['runScriptDisabled'] is True
        assert doc['policies']['managedPolicy']['valid'] is True
        assert doc['policies']['boundedManifest']['valid'] is True
        assert lines[3]['result']['isError'] is True
        assert 'NOT_IN_ALLOWLIST' in lines[3]['result']['content'][0]['text']

        # Reentrant lock sanity check
        lock_file = os.path.join(td, 'reentrant.lock')
        with desktop_ops_lock(owner='selftest', lock_path=lock_file):
            with desktop_ops_lock(owner='selftest', lock_path=lock_file):
                meta = _read_lock_holder_meta(lock_file)
                assert meta and meta['owner'] == 'selftest'
        assert os.path.isfile(lock_file), 'Lock file must not be unlinked on release'

    print('CUA_MCP_GUARD_SELFTEST_OK', json.dumps({'server': SERVER_NAME, 'version': SERVER_VERSION, 'coreTools': len(ALLOWED_CORE_TOOLS)}))
    return 0


if __name__ == '__main__':
    if '--selftest' in sys.argv:
        sys.exit(run_selftest())
    serve_stdio()
