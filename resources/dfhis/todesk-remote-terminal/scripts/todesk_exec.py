#!/usr/bin/env python3
"""Cross-platform (macOS + Windows) ToDesk remote PowerShell executor & preflight helper.

Works out-of-the-box with Python 3 standard library ONLY (zero pip dependencies) on:
  - macOS: Cocoa/CoreGraphics Swift bridge + Accessibility (AXActivationPoint/AXMain) +
           CoreGraphics ctypes cursor restore/click + pbcopy/pbpaste + screencapture + sips
  - Windows: Win32 ctypes (user32/kernel32) + PowerShell System.Drawing capture & clipboard,
             sending Ctrl+V (Windows ToDesk) instead of Cmd+V (macOS ToDesk)

Transport modes:
  - `clipboard` : Zero-config lossless return channel (Cmd+V/Ctrl+V + Set-Clipboard/clip.exe
                  with one-time random boundary markers `__TDB_<tok>__`/`__TDX_<tok>__`/`__TDE_<tok>__`).
  - `qrun`      : macOS optional `QRUN` bottom-bar quick button trigger (`#TDEXEC:<base64>` +
                  CoreGraphics click), bypassing macOS ToDesk keyboard event filtering.
  - `ocr`       : Zero-config legacy fallback (Cmd+V/Ctrl+V + screenshot + native OS OCR).

Subcommands:
  preflight     Check capture capability, lock state, frontmost app, list ToDesk windows
                (with macOS AXActivationPoint discrimination), and print recommended flags.
  qrun-setup    Print (and optionally `--copy`) the one-time ToDesk `QRUN` quick-button command.
  run-ps        Lint .ps1 with pscheck.py -> wrap in Base64 (+ auto Deflate >2KB) + SHA-256 ->
                optionally inject `$global:sec` via `--secret-env` -> execute (OCR or clipboard/qrun).
  run-clip      Execute a PowerShell or CMD snippet via lossless clipboard (`clipboard` or `qrun`).
  capture       Passive read-only terminal window/region screenshot + upscale (ZERO clicks/keys).
  paste-secret  Read secret from an environment variable (never argv!) and paste into an active
                `Read-Host -AsSecureString` prompt without echo, restoring clipboard/cursor/focus.
  selftest      Offline cross-platform self-test of window ranking, QRUN/clipboard codecs,
                Deflate wrapper, build_pg_probe.py, hospital_env_runner.py, and pscheck.py.
"""
import argparse
import base64
import contextlib
import ctypes
from datetime import datetime, timezone
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import zlib

if os.name == 'nt':
    import msvcrt  # pragma: no cover
else:
    import fcntl

IS_WINDOWS = (os.name == 'nt')
IS_MAC = (sys.platform == 'darwin')

DESKTOP_OPS_LOCK_META_OFFSET = 16
DESKTOP_OPS_LOCK_META_SLOT_LEN = 240
_DESKTOP_LOCK_GUARD = threading.Lock()
_DESKTOP_LOCK_STATE = {}  # norm_path -> {'depth': int, 'fd': int, 'tid': int}
_WINDOW_LOCK_GUARD = threading.Lock()
_WINDOW_LOCK_STATE = {}   # norm_path -> {'depth': int, 'fd': int, 'tid': int, 'wid': int}


class DesktopOpsLockTimeoutError(TimeoutError):
    """Raised when the shared `~/.cache/his-desktop-ops.lock` mutex cannot be acquired in time."""


class WindowLockTimeoutError(TimeoutError):
    """Raised when a per-window `~/.cache/his-todesk-win-<wid>.lock` mutex cannot be acquired in time."""


def get_desktop_ops_lock_path():
    override = os.environ.get('HIS_DESKTOP_OPS_LOCK_PATH', '').strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    return os.path.join(os.path.expanduser('~'), '.cache', 'his-desktop-ops.lock')


def get_window_lock_dir():
    override = os.environ.get('HIS_TODESK_WIN_LOCK_DIR', '').strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    return os.path.join(os.path.expanduser('~'), '.cache')


def get_window_lock_path(window_id, lock_dir=None):
    wid = int(window_id)
    if wid <= 0:
        raise ValueError(f'Invalid ToDesk window_id for window_lock: {window_id!r}')
    base_dir = os.path.abspath(os.path.expanduser(lock_dir)) if lock_dir else get_window_lock_dir()
    return os.path.join(base_dir, f'his-todesk-win-{wid}.lock')


def _get_desktop_ops_lock_timeout_sec():
    raw = os.environ.get('HIS_DESKTOP_OPS_LOCK_TIMEOUT_SEC', '').strip()
    if raw:
        try:
            val = float(raw)
            if val > 0:
                return val
        except ValueError:
            pass
    return 30.0


def _get_window_lock_timeout_sec():
    raw = os.environ.get('HIS_TODESK_WIN_LOCK_TIMEOUT_SEC', '').strip()
    if raw:
        try:
            val = float(raw)
            if val > 0:
                return val
        except ValueError:
            pass
    return 60.0


def _is_desktop_lock_inherited_from_parent():
    raw = os.environ.get('HIS_DESKTOP_OPS_LOCK_HELD', '').strip()
    if not raw:
        return False
    try:
        return int(raw) == os.getppid()
    except (ValueError, TypeError):
        return False


def _is_window_lock_inherited_from_parent(window_id):
    raw = os.environ.get('HIS_TODESK_WIN_LOCK_HELD', '').strip()
    if not raw or ':' not in raw:
        return False
    try:
        pid_s, wid_s = raw.split(':', 1)
        return int(pid_s) == os.getppid() and int(wid_s) == int(window_id)
    except (ValueError, TypeError):
        return False


def is_desktop_ops_lock_held_by_current_thread(lock_path=None):
    if _is_desktop_lock_inherited_from_parent():
        return True
    path = os.path.abspath(os.path.expanduser(lock_path or get_desktop_ops_lock_path()))
    norm_path = os.path.normcase(path)
    tid = threading.get_ident()
    with _DESKTOP_LOCK_GUARD:
        entry = _DESKTOP_LOCK_STATE.get(norm_path)
        return entry is not None and entry['tid'] == tid and entry['depth'] > 0


def is_window_lock_held_by_current_thread(window_id, lock_dir=None):
    try:
        wid = int(window_id)
    except (ValueError, TypeError):
        return False
    if wid <= 0:
        return False
    if _is_window_lock_inherited_from_parent(wid):
        return True
    path = get_window_lock_path(wid, lock_dir=lock_dir)
    norm_path = os.path.normcase(path)
    tid = threading.get_ident()
    with _WINDOW_LOCK_GUARD:
        entry = _WINDOW_LOCK_STATE.get(norm_path)
        return entry is not None and entry['tid'] == tid and entry['depth'] > 0


def build_subprocess_env(base_env=None, window_id=None, lock_path=None, lock_dir=None):
    """Build an isolated subprocess env dict without mutating global os.environ.

    Passes `HIS_DESKTOP_OPS_LOCK_HELD` ONLY when the current thread genuinely holds
    `desktop_ops_lock`, and `HIS_TODESK_WIN_LOCK_HELD` ONLY when holding `window_lock(window_id)`.
    """
    env = dict(os.environ if base_env is None else base_env)
    if is_desktop_ops_lock_held_by_current_thread(lock_path=lock_path):
        env['HIS_DESKTOP_OPS_LOCK_HELD'] = str(os.getpid())
    else:
        env.pop('HIS_DESKTOP_OPS_LOCK_HELD', None)
    if window_id is not None and is_window_lock_held_by_current_thread(window_id, lock_dir=lock_dir):
        env['HIS_TODESK_WIN_LOCK_HELD'] = f'{os.getpid()}:{int(window_id)}'
    else:
        env.pop('HIS_TODESK_WIN_LOCK_HELD', None)
    return env


def _ensure_lock_header_bytes(fd):
    try:
        size = os.fstat(fd).st_size
    except OSError:
        size = 0
    if size < DESKTOP_OPS_LOCK_META_OFFSET:
        os.lseek(fd, 0, os.SEEK_SET)
        os.write(fd, b' ' * DESKTOP_OPS_LOCK_META_OFFSET)


def _write_desktop_lock_holder_meta(fd, owner):
    payload = json.dumps(
        {
            'owner': str(owner)[:48],
            'pid': os.getpid(),
            'ts': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        },
        ensure_ascii=True,
        separators=(',', ':'),
    ).encode('ascii', errors='replace')
    if len(payload) >= DESKTOP_OPS_LOCK_META_SLOT_LEN:
        payload = payload[:DESKTOP_OPS_LOCK_META_SLOT_LEN - 1]
    padded = payload.ljust(DESKTOP_OPS_LOCK_META_SLOT_LEN - 1, b' ') + b'\n'
    try:
        os.lseek(fd, DESKTOP_OPS_LOCK_META_OFFSET, os.SEEK_SET)
        os.write(fd, padded)
    except OSError:
        pass


def _read_desktop_lock_holder_meta(lock_path):
    fd = None
    try:
        fd = os.open(lock_path, os.O_RDONLY)
        os.lseek(fd, DESKTOP_OPS_LOCK_META_OFFSET, os.SEEK_SET)
        raw = os.read(fd, DESKTOP_OPS_LOCK_META_SLOT_LEN).decode('ascii', errors='replace').strip()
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


def _try_os_desktop_lock(fd):
    if IS_WINDOWS:  # pragma: no cover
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


def _release_os_desktop_lock(fd):
    try:
        if IS_WINDOWS:  # pragma: no cover
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
        else:
            fcntl.flock(fd, fcntl.LOCK_UN)
    except OSError:
        pass


@contextlib.contextmanager
def _advisory_file_lock(
    path,
    owner,
    timeout,
    state_dict,
    state_guard,
    timeout_exc_cls,
    error_code,
    label,
    extra_state=None,
):
    """Shared thread-safe, in-process reentrant, cross-process advisory file mutex.

    Invariants:
      1. Never unlinks the lock file on release (prevents POSIX inode drift).
      2. Opens with O_CREAT | O_RDWR (never truncates).
      3. Guards against cross-thread penetration in the same process.
      4. Windows locks byte 0 only after lseek(0); holder JSON is padded at offset 16.
    """
    norm_path = os.path.normcase(path)
    tid = threading.get_ident()

    with state_guard:
        entry = state_dict.get(norm_path)
        if entry is not None and entry['tid'] == tid:
            entry['depth'] += 1
            reentered = True
        else:
            reentered = False

    if reentered:
        try:
            yield
        finally:
            with state_guard:
                entry = state_dict.get(norm_path)
                if entry is not None and entry['tid'] == tid:
                    entry['depth'] -= 1
                    if entry['depth'] <= 0:
                        fd_to_close = entry['fd']
                        del state_dict[norm_path]
                        _release_os_desktop_lock(fd_to_close)
                        try:
                            os.close(fd_to_close)
                        except OSError:
                            pass
        return

    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
        if not IS_WINDOWS:
            try:
                os.chmod(parent, 0o700)
            except OSError:
                pass

    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    if not IS_WINDOWS:
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass

    acquired = False
    deadline = time.monotonic() + max(0.05, float(timeout))
    try:
        while True:
            with state_guard:
                existing = state_dict.get(norm_path)
                if existing is not None:
                    # Held by another thread in this process — must wait (no cross-thread penetration)
                    pass
                elif _try_os_desktop_lock(fd):
                    _ensure_lock_header_bytes(fd)
                    _write_desktop_lock_holder_meta(fd, owner)
                    rec = {'depth': 1, 'fd': fd, 'tid': tid}
                    if extra_state:
                        rec.update(extra_state)
                    state_dict[norm_path] = rec
                    acquired = True
                    break
            if time.monotonic() >= deadline:
                holder = _read_desktop_lock_holder_meta(path)
                holder_desc = json.dumps(holder, ensure_ascii=True) if holder else 'unknown'
                raise timeout_exc_cls(
                    f'{error_code}: Timed out after {timeout:.1f}s waiting for '
                    f'{label} ({path}); current holder={holder_desc}'
                )
            time.sleep(0.05)
        yield
    finally:
        if acquired:
            with state_guard:
                entry = state_dict.get(norm_path)
                if entry is not None and entry['tid'] == tid:
                    entry['depth'] -= 1
                    if entry['depth'] <= 0:
                        fd_to_close = entry['fd']
                        del state_dict[norm_path]
                        _release_os_desktop_lock(fd_to_close)
                        try:
                            os.close(fd_to_close)
                        except OSError:
                            pass
        elif fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass


@contextlib.contextmanager
def window_lock(window_id, owner='his-remote-ops', timeout_sec=None, lock_dir=None):
    """Outer per-window task mutex (`~/.cache/his-todesk-win-<wid>.lock`).

    Enforces strict two-level lock ordering: `window_lock(wid)` MUST be acquired
    BEFORE `desktop_ops_lock`. Different `window_id`s never block each other.
    """
    wid = int(window_id)
    if wid <= 0:
        raise ValueError(f'Invalid ToDesk window_id for window_lock: {window_id!r}')
    if _is_window_lock_inherited_from_parent(wid):
        yield
        return

    path = get_window_lock_path(wid, lock_dir=lock_dir)
    norm_path = os.path.normcase(path)
    tid = threading.get_ident()
    with _WINDOW_LOCK_GUARD:
        already_held_here = (
            norm_path in _WINDOW_LOCK_STATE and _WINDOW_LOCK_STATE[norm_path]['tid'] == tid
        )
    if not already_held_here and is_desktop_ops_lock_held_by_current_thread():
        raise RuntimeError(
            f'LOCK_ORDER_VIOLATION: cannot acquire window_lock({wid}) while holding desktop_ops_lock; '
            'always acquire window_lock(wid) before desktop_ops_lock.'
        )

    timeout = _get_window_lock_timeout_sec() if timeout_sec is None else max(0.05, float(timeout_sec))
    with _advisory_file_lock(
        path=path,
        owner=owner,
        timeout=timeout,
        state_dict=_WINDOW_LOCK_STATE,
        state_guard=_WINDOW_LOCK_GUARD,
        timeout_exc_cls=WindowLockTimeoutError,
        error_code='WINDOW_LOCK_TIMEOUT',
        label=f'ToDesk window mutex (wid={wid})',
        extra_state={'wid': wid},
    ):
        yield


@contextlib.contextmanager
def desktop_ops_lock(owner='his-remote-ops', timeout_sec=None, lock_path=None):
    """Cross-platform, thread-safe, in-process reentrant mutex shared with `desktop-cua`.

    Always acquired INSIDE `window_lock(wid)` for ToDesk operations, and released immediately
    after input delivery + clipboard restore so remote waits and background OCR run in parallel.
    """
    if _is_desktop_lock_inherited_from_parent():
        yield
        return

    path = os.path.abspath(os.path.expanduser(lock_path or get_desktop_ops_lock_path()))
    timeout = _get_desktop_ops_lock_timeout_sec() if timeout_sec is None else max(0.05, float(timeout_sec))
    with _advisory_file_lock(
        path=path,
        owner=owner,
        timeout=timeout,
        state_dict=_DESKTOP_LOCK_STATE,
        state_guard=_DESKTOP_LOCK_GUARD,
        timeout_exc_cls=DesktopOpsLockTimeoutError,
        error_code='DESKTOP_OPS_LOCK_TIMEOUT',
        label='shared desktop mutex',
    ):
        yield

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PSCHECK_PATH = os.path.join(SCRIPT_DIR, 'pscheck.py')
BUILD_PG_PATH = os.path.join(SCRIPT_DIR, 'build_pg_probe.py')
ENV_RUNNER_PATH = os.path.join(SCRIPT_DIR, 'hospital_env_runner.py')

MANAGER_TITLE_RE = re.compile(r'^\[(.+)\]的终端$')

DEFAULT_MAX_CHARS = 200000
DEFAULT_QRUN_BTN_X = 62.0
DEFAULT_QRUN_BTN_Y = 16.0
DEFAULT_QRUN_SYNC_DELAY = 0.45

QRUN_BOOTSTRAP_PS = (
    '$c=Get-Clipboard -Raw;'
    'if($c -and $c.StartsWith("#TDEXEC:")){'
    'try{Set-Clipboard -Value " "}catch{" "|clip.exe};'
    'iex([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($c.Substring(8).Trim())))'
    '}'
)

# macOS CoreGraphics constants
_kCGHIDEventTap = 0
_kCGEventLeftMouseDown = 1
_kCGEventLeftMouseUp = 2
_kCGMouseButtonLeft = 0
_kCGMouseEventClickState = 1
_kCGEventSourceStateHIDSystemState = 1


class _CGPoint(ctypes.Structure):
    _fields_ = [('x', ctypes.c_double), ('y', ctypes.c_double)]


# ---------------- macOS Swift Bridges ----------------

PREFLIGHT_SWIFT = r'''import Cocoa
import CoreGraphics
import Foundation

let screenAccess = CGPreflightScreenCaptureAccess()
let frontApp = NSWorkspace.shared.frontmostApplication?.localizedName ?? "nil"
var screenLocked = false
if let d = CGSessionCopyCurrentDictionary() as? [String: Any],
   let locked = d["CGSSessionScreenIsLocked"] as? Bool, locked {
    screenLocked = true
}

var windows: [[String: Any]] = []
let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
if let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] {
    var zIdx = 0
    for w in list {
        let owner = w[kCGWindowOwnerName as String] as? String ?? ""
        if owner.lowercased().contains("todesk") {
            let wid = w[kCGWindowNumber as String] as? Int ?? 0
            let ownerPid = w[kCGWindowOwnerPID as String] as? Int ?? 0
            let isOnScreen = w[kCGWindowIsOnscreen as String] as? Bool ?? true
            let name = w[kCGWindowName as String] as? String ?? ""
            let layer = w[kCGWindowLayer as String] as? Int ?? 0
            let bounds = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
            let x = Int((bounds["X"] as? NSNumber)?.doubleValue ?? 0)
            let y = Int((bounds["Y"] as? NSNumber)?.doubleValue ?? 0)
            let width = Int((bounds["Width"] as? NSNumber)?.doubleValue ?? 0)
            let height = Int((bounds["Height"] as? NSNumber)?.doubleValue ?? 0)
            windows.append([
                "windowId": wid,
                "pid": ownerPid,
                "owner": owner,
                "isOnScreen": isOnScreen,
                "zIndex": zIdx,
                "layer": layer,
                "x": x,
                "y": y,
                "width": width,
                "height": height,
                "title": name
            ])
            zIdx += 1
        }
    }
}

let out: [String: Any] = [
    "screenCaptureAccess": screenAccess,
    "screenLocked": screenLocked,
    "frontmostApp": frontApp,
    "windows": windows
]
if let data = try? JSONSerialization.data(withJSONObject: out, options: []),
   let text = String(data: data, encoding: .utf8) {
    print(text)
}
'''

ACTIVATE_TODESK_SWIFT = r'''import Cocoa
var activated = false
let byBundle = NSRunningApplication.runningApplications(withBundleIdentifier: "com.youqu.todesk.mac")
if let app = byBundle.first {
    activated = app.activate(options: [.activateIgnoringOtherApps])
} else {
    for app in NSWorkspace.shared.runningApplications {
        if (app.localizedName ?? "").lowercased().contains("todesk") {
            activated = app.activate(options: [.activateIgnoringOtherApps])
            break
        }
    }
}
usleep(550000)
let front = NSWorkspace.shared.frontmostApplication?.localizedName ?? "nil"
print("ACTIVATED=\(activated) FRONT=\(front)")
'''

EXEC_SWIFT_TEMPLATE = r'''import Cocoa

func postKey(_ code: CGKeyCode, _ flags: CGEventFlags = []) {
    let s = CGEventSource(stateID: .combinedSessionState)
    let d = CGEvent(keyboardEventSource: s, virtualKey: code, keyDown: true)
    d?.flags = flags
    d?.post(tap: .cghidEventTap)
    usleep(120000)
    let u = CGEvent(keyboardEventSource: s, virtualKey: code, keyDown: false)
    u?.flags = flags
    u?.post(tap: .cghidEventTap)
    usleep(120000)
}

if let d = CGSessionCopyCurrentDictionary() as? [String: Any],
   let locked = d["CGSSessionScreenIsLocked"] as? Bool, locked {
    fputs("SCREEN_IS_LOCKED\n", stderr)
    exit(4)
}

guard (NSWorkspace.shared.frontmostApplication?.localizedName ?? "").lowercased().contains("todesk") else {
    fputs("FOREGROUND_APP_MISMATCH_BEFORE_CLICK\n", stderr)
    exit(2)
}

let s = CGEventSource(stateID: .combinedSessionState)
if __DO_CLICK__ {
    let p = CGPoint(x: __CLICK_X__, y: __CLICK_Y__)
    CGEvent(mouseEventSource: s, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(100000)
    CGEvent(mouseEventSource: s, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(450000)
} else {
    usleep(120000)
}

guard (NSWorkspace.shared.frontmostApplication?.localizedName ?? "").lowercased().contains("todesk") else {
    fputs("FOREGROUND_APP_MISMATCH_AFTER_CLICK\n", stderr)
    exit(3)
}

// Explicit Command key down/up prevents macOS ToDesk from dropping the modifier and typing literal 'v'
let cmdDown = CGEvent(keyboardEventSource: s, virtualKey: 55, keyDown: true)
cmdDown?.flags = .maskCommand
cmdDown?.post(tap: .cghidEventTap)
usleep(150000)
postKey(9, .maskCommand)
let cmdUp = CGEvent(keyboardEventSource: s, virtualKey: 55, keyDown: false)
cmdUp?.post(tap: .cghidEventTap)
usleep(750000)

postKey(36)
usleep(__WAIT_USEC__)

let stillFront = (NSWorkspace.shared.frontmostApplication?.localizedName ?? "").lowercased().contains("todesk")
print("STILL_FRONTMOST_AFTER_WAIT=\(stillFront)")
'''


# ---------------- QRUN, Clipboard Codec & Platform-Agnostic Helpers ----------------

def get_qrun_command():
    """Return the one-time PowerShell command string to paste into ToDesk's QRUN quick button."""
    b64 = base64.b64encode(QRUN_BOOTSTRAP_PS.encode('utf-16-le')).decode('ascii')
    return f'powershell -NoProfile -NonInteractive -EncodedCommand {b64}'


def encode_tdexec_payload(ps_script):
    """Wrap a PowerShell script in the `#TDEXEC:<base64>` clipboard envelope consumed by QRUN."""
    b64 = base64.b64encode(ps_script.encode('utf-8')).decode('ascii')
    return f'#TDEXEC:{b64}'


def decode_tdexec_payload(payload):
    """Validate and decode a `#TDEXEC:<base64>` QRUN clipboard payload back to UTF-8 text."""
    if not isinstance(payload, str) or not payload.startswith('#TDEXEC:'):
        raise ValueError('Payload does not start with #TDEXEC:')
    raw_b64 = payload[8:].strip()
    if not raw_b64:
        raise ValueError('Empty #TDEXEC: base64 payload')
    return base64.b64decode(raw_b64).decode('utf-8')


def prepend_utf8_native(ps_text):
    """Prepend UTF-8 native console/pipe encoding statements if not already present."""
    need_console = '[Console]::OutputEncoding' not in ps_text
    need_pipe = '$OutputEncoding' not in ps_text
    prefix_lines = []
    if need_console:
        prefix_lines.append('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8')
    if need_pipe:
        prefix_lines.append('$OutputEncoding = [System.Text.Encoding]::UTF8')
    if not prefix_lines:
        return ps_text
    return '\n'.join(prefix_lines) + '\n' + ps_text


def build_clipboard_wrapper_ps1(
    command,
    token,
    shell='pwsh',
    max_chars=DEFAULT_MAX_CHARS,
    utf8_native=False,
    also_print=False,
):
    """Build a PowerShell 5.1 wrapper that captures output + exit code and writes it to clipboard
    delimited by random one-time `__TDB_<token>__` / `__TDX_<token>__` / `__TDE_<token>__` markers.

    When `also_print=True` (used by `auto` transport), the captured output is ALSO written to the
    terminal stdout so OCR fallback can read the screen without re-executing the command.
    Secrets are NEVER embedded into this wrapper (use `Read-Host -AsSecureString` console injection).
    """
    if not re.match(r'^[A-Za-z0-9]{6,32}$', str(token)):
        raise ValueError(f'Invalid clipboard token: {token!r}')
    if shell not in ('pwsh', 'cmd'):
        raise ValueError(f'Unsupported shell: {shell!r}')
    max_chars_int = max(256, int(max_chars))

    if shell == 'cmd':
        cmd_b64 = base64.b64encode(command.encode('utf-8')).decode('ascii')
        exec_block = (
            f"$__cmd = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{cmd_b64}'))\n"
            f'cmd.exe /c $__cmd'
        )
    else:
        exec_block = command

    utf8_prefix = (
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n'
        '$OutputEncoding = [System.Text.Encoding]::UTF8\n'
        if utf8_native
        else ''
    )

    print_block = 'if ($__out.Length -gt 0) { Write-Output $__out }\n' if also_print else ''

    return (
        "$ErrorActionPreference = 'Continue'\n"
        f'{utf8_prefix}'
        '$global:LASTEXITCODE = 0\n'
        '$__code = 0\n'
        '$__out = try {\n'
        '  & {\n'
        f'{exec_block}\n'
        '  } 2>&1 | Out-String -Width 4096\n'
        '} catch {\n'
        '  $__code = 1\n'
        '  ($_ | Out-String -Width 4096)\n'
        '}\n'
        'if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { $__code = $LASTEXITCODE }\n'
        "if ($null -eq $__out) { $__out = '' }\n"
        '$__out = $__out -replace "`r`n", "`n"\n'
        f'if ($__out.Length -gt {max_chars_int}) {{\n'
        '  $__total = $__out.Length\n'
        f'  $__out = $__out.Substring(0, {max_chars_int}) + "`n...[TRUNCATED: total $__total chars]"\n'
        '}\n'
        f'$__payload = "__TDB_{token}__`n__TDX_{token}__:$__code`n$__out`n__TDE_{token}__"\n'
        'if (Get-Command Set-Clipboard -ErrorAction SilentlyContinue) {\n'
        '  Set-Clipboard -Value $__payload\n'
        '} else {\n'
        '  $__payload | clip.exe\n'
        '}\n'
        f'{print_block}'
    )


def build_tdexec_clipboard_payload(
    command,
    token,
    shell='pwsh',
    max_chars=DEFAULT_MAX_CHARS,
    utf8_native=False,
    also_print=False,
):
    """Build `#TDEXEC:<base64>` clipboard payload for macOS QRUN trigger mode (secret-free only)."""
    ps_script = build_clipboard_wrapper_ps1(
        command=command,
        token=token,
        shell=shell,
        max_chars=max_chars,
        utf8_native=utf8_native,
        also_print=also_print,
    )
    return encode_tdexec_payload(ps_script)


def _redact_cli_text(text, secret_value=None):
    if not text:
        return ''
    out = str(text)
    if secret_value:
        if isinstance(secret_value, (str, bytes)):
            items = [secret_value.decode('utf-8', errors='replace') if isinstance(secret_value, bytes) else secret_value]
        else:
            items = [str(s) for s in secret_value if s]
        for sec in items:
            if sec and len(sec) >= 2:
                out = out.replace(sec, '***REDACTED***')
    out = re.sub(r'(?i)(Authorization\s*[:=]\s*(?:Basic|Bearer)\s+)[A-Za-z0-9._+/=-]{6,}', r'\1***REDACTED***', out)
    out = re.sub(r'(?i)(accessToken=)[^&\s\'"]+', r'\1***REDACTED***', out)
    out = re.sub(r"(?m)^[^\r\n]*is not recognized as the name of a cmdlet[^\r\n]*$", '[REDACTED_CMD_NOT_FOUND_LINE]', out)
    return out


def extract_clipboard_result(clip_text, token):
    """Parse `(found, exit_code, body)` from a clipboard snapshot containing `__TDB_<tok>__`..`__TDE_<tok>__`."""
    if not clip_text:
        return False, 0, ''
    begin_marker = f'__TDB_{token}__'
    end_marker = f'__TDE_{token}__'
    b_idx = clip_text.find(begin_marker)
    if b_idx == -1:
        return False, 0, ''
    e_idx = clip_text.find(end_marker, b_idx + len(begin_marker))
    if e_idx == -1:
        return False, 0, ''
    body = clip_text[b_idx + len(begin_marker):e_idx].replace('\r\n', '\n')
    exit_code = 0
    exit_re = re.compile(rf'^__TDX_{re.escape(token)}__:(-?\d+)\r?$', re.MULTILINE)
    m = exit_re.search(body)
    if m:
        exit_code = int(m.group(1))
        body = body[m.end():]
    if body.startswith('\n'):
        body = body[1:]
    if body.endswith('\n'):
        body = body[:-1]
    return True, exit_code, body


def wait_for_clipboard_result(token, timeout_sec=30.0, poll_interval=0.2, reader=None):
    """Poll local clipboard until `__TDB_<token>__`..`__TDE_<token>__` arrives or timeout expires."""
    read_fn = reader or get_clipboard_text
    deadline = time.monotonic() + max(0.2, float(timeout_sec))
    while True:
        clip = read_fn()
        found, exit_code, body = extract_clipboard_result(clip, token)
        if found:
            return exit_code, body
        if time.monotonic() >= deadline:
            break
        time.sleep(poll_interval)
    raise TimeoutError(
        f'Timed out after {timeout_sec:.1f}s waiting for clipboard marker __TDB_{token}__ '
        '(ensure ToDesk bidirectional clipboard sync is enabled and remote terminal is idle).'
    )


def parse_rect(rect_str):
    parts = [int(x.strip()) for x in rect_str.split(',')]
    if len(parts) != 4 or parts[2] <= 0 or parts[3] <= 0:
        raise ValueError(f'Invalid --rect {rect_str!r}, expected x,y,w,h with positive w,h')
    return parts


def find_paired_terminal_aliases(windows):
    """Detect aliases where BOTH `[<alias>]的终端` (ToDesk Remote Terminal companion dialog)
    AND `<alias>` (actual opened Remote Terminal tab window) are on screen simultaneously."""
    manager_aliases = set()
    plain_titles = set()
    for w in windows:
        if w.get('layer', 0) != 0:
            continue
        if w.get('minimized') is True:
            continue
        if int(w.get('width', 0)) < 360 or int(w.get('height', 0)) < 240:
            continue
        t = str(w.get('title', '')).strip()
        m = MANAGER_TITLE_RE.match(t)
        if m:
            manager_aliases.add(m.group(1).strip())
        elif t and t.lower() != 'todesk':
            plain_titles.add(t)
    return manager_aliases & plain_titles


def merge_ax_metadata(cg_windows, ax_windows):
    """Enrich CGWindowList windows with macOS Accessibility metadata (subrole, minimized,
    AXActivationPoint inside-bounds check, AXMain) by matching title and closest frame."""
    if not ax_windows:
        return [dict(w) for w in cg_windows]
    used_ax = set()
    merged = []
    for w in cg_windows:
        item = dict(w)
        best_idx = None
        best_dist = 1e9
        for idx, ax in enumerate(ax_windows):
            if idx in used_ax:
                continue
            if str(ax.get('title', '')).strip() != str(w.get('title', '')).strip():
                continue
            dist = (
                abs(float(ax.get('x', 0)) - float(w.get('x', 0)))
                + abs(float(ax.get('y', 0)) - float(w.get('y', 0)))
                + abs(float(ax.get('width', 0)) - float(w.get('width', 0)))
                + abs(float(ax.get('height', 0)) - float(w.get('height', 0)))
            )
            if dist <= 24 and dist < best_dist:
                best_dist = dist
                best_idx = idx
        if best_idx is not None:
            used_ax.add(best_idx)
            ax = ax_windows[best_idx]
            item['subrole'] = ax.get('subrole', '')
            item['minimized'] = bool(ax.get('minimized', False))
            item['apX'] = ax.get('apX')
            item['apY'] = ax.get('apY')
            item['apInside'] = bool(ax.get('apInside', False))
            item['axMain'] = bool(ax.get('axMain', False))
        merged.append(item)
    return merged


def is_legal_terminal_window(w):
    """Strict eligibility filter for real ToDesk Remote Terminal windows (Fail-Closed).

    Legal conditions:
      - Belongs to ToDesk process (when owner/app_name metadata is present)
      - On screen (`is_on_screen` / `isOnScreen` is True when present)
      - Not minimized (`minimized` is not True)
      - Normal window layer (`layer == 0`) and usable dimensions (>= 360x240)
      - Not main ToDesk launcher window (`title != "ToDesk"`)
      - Not companion manager dialog (does not match `^\\[.*\\]的终端$`)
      - Not Remote Desktop GUI window (`apInside is not False`)
    """
    if not isinstance(w, dict):
        return False
    owner = w.get('owner') if 'owner' in w else w.get('app_name')
    if owner is not None and 'todesk' not in str(owner).lower():
        return False
    if 'is_on_screen' in w and w.get('is_on_screen') is not True:
        return False
    if 'isOnScreen' in w and w.get('isOnScreen') is not True:
        return False
    if w.get('minimized') is True:
        return False
    if int(w.get('layer', 0) or 0) != 0:
        return False
    width = int(w.get('width', 0) or 0)
    height = int(w.get('height', 0) or 0)
    if width < 360 or height < 240:
        return False
    title = str(w.get('title', '')).strip()
    if not title or title.lower() == 'todesk':
        return False
    if MANAGER_TITLE_RE.match(title):
        return False
    if w.get('apInside') is False:
        return False
    return True


def list_legal_terminal_windows(windows):
    """Return only legal, active, on-screen ToDesk Remote Terminal windows."""
    return [w for w in (windows or []) if is_legal_terminal_window(w)]


def _window_rejection_reason(w):
    if not isinstance(w, dict):
        return 'invalid_window_record'
    owner = w.get('owner') if 'owner' in w else w.get('app_name')
    if owner is not None and 'todesk' not in str(owner).lower():
        return f'non_todesk_owner:{owner}'
    if ('is_on_screen' in w and w.get('is_on_screen') is not True) or (
        'isOnScreen' in w and w.get('isOnScreen') is not True
    ):
        return 'not_on_screen'
    if w.get('minimized') is True:
        return 'minimized'
    if int(w.get('layer', 0) or 0) != 0:
        return f"invalid_layer:{w.get('layer')}"
    if int(w.get('width', 0) or 0) < 360 or int(w.get('height', 0) or 0) < 240:
        return 'window_too_small'
    title = str(w.get('title', '')).strip()
    if not title or title.lower() == 'todesk':
        return 'main_launcher_window'
    if MANAGER_TITLE_RE.match(title):
        return 'companion_manager_window'
    if w.get('apInside') is False:
        return 'remote_desktop_gui_window'
    return 'ineligible'


def score_todesk_window(w, title_substr=None, paired_aliases=None):
    """Rank candidate legal ToDesk terminal windows across macOS and Windows.

    On macOS when AX metadata is present, `apInside` (`AXActivationPoint` inside the window bounds)
    strictly distinguishes real Remote Terminal windows from Remote Desktop GUI windows sharing
    the exact same device title.
    """
    if not is_legal_terminal_window(w):
        return -1
    width = int(w.get('width', 0))
    height = int(w.get('height', 0))
    title = str(w.get('title', '')).strip()
    low = title.lower()
    if title_substr:
        needle = str(title_substr).strip().lower()
        if needle and needle not in low:
            return -1

    paired = paired_aliases or set()
    area_bonus = min(width * height // 10000, 200)
    z_bonus = max(0, 20 - int(w.get('zIndex', 0)) * 5)
    ap_inside = w.get('apInside')  # None when AX metadata unavailable (e.g., Windows)
    subrole = str(w.get('subrole', ''))

    if title in paired:
        if ap_inside is True:
            std_bonus = 100 if subrole == 'AXStandardWindow' else 0
            return 1600 + std_bonus + area_bonus + z_bonus
        return 1200 + area_bonus + z_bonus

    if '终端' in title or 'terminal' in low or 'powershell' in low:
        ax_bonus = 200 if ap_inside is True else 0
        return 1000 + ax_bonus + area_bonus + z_bonus

    return 500 + area_bonus + z_bonus


def compute_safe_geometry(w):
    """Strip ToDesk's top title/tab bar (~38px) AND bottom quick-command bar (~42px)."""
    x = int(w['x'])
    y = int(w['y'])
    width = int(w['width'])
    height = int(w['height'])
    top_inset = min(40, max(30, height // 16))
    bottom_inset = 42 if height >= 360 else 12
    side_inset = 4
    crop_x = x + side_inset
    crop_y = y + top_inset
    crop_w = max(200, width - side_inset * 2)
    crop_h = max(160, height - top_inset - bottom_inset)
    click_x = crop_x + crop_w // 2
    click_y = crop_y + int(crop_h * 0.48)
    return {
        'window_id': int(w.get('windowId', 0) or 0),
        'click_x': click_x,
        'click_y': click_y,
        'rect': (crop_x, crop_y, crop_w, crop_h),
        'rect_str': f'{crop_x},{crop_y},{crop_w},{crop_h}',
        'qrun_x': x + DEFAULT_QRUN_BTN_X,
        'qrun_y': y + height - DEFAULT_QRUN_BTN_Y,
    }


def build_ps_wrapper(payload_bytes, force_deflate=False):
    """Wrap UTF-8 .ps1 payload in SHA-256 verified Invoke-Expression one-liner.
    Payloads > 2048 bytes automatically use raw DeflateStream compression to stay well below
    Windows ConPTY's 8191-character single-line input buffer limit."""
    digest = hashlib.sha256(payload_bytes).hexdigest()
    if force_deflate or len(payload_bytes) > 2048:
        co = zlib.compressobj(9, zlib.DEFLATED, -15)
        comp = co.compress(payload_bytes) + co.flush()
        encoded = base64.b64encode(comp).decode('ascii')
        wrapper_cmd = (
            '$z=[Convert]::FromBase64String("' + encoded + '");'
            '$mi=New-Object IO.MemoryStream(,$z);'
            '$ds=New-Object IO.Compression.DeflateStream($mi,[IO.Compression.CompressionMode]::Decompress);'
            '$mo=New-Object IO.MemoryStream;$ds.CopyTo($mo);$ds.Close();$b=$mo.ToArray();'
            '$h=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace("-","").ToLower();'
            'if($h -ne "' + digest + '"){throw "SCRIPT_HASH_MISMATCH"};'
            '$s=[Text.Encoding]::UTF8.GetString($b);Invoke-Expression $s'
        )
    else:
        encoded = base64.b64encode(payload_bytes).decode('ascii')
        wrapper_cmd = (
            '$b=[Convert]::FromBase64String("' + encoded + '");'
            '$h=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace("-","").ToLower();'
            'if($h -ne "' + digest + '"){throw "SCRIPT_HASH_MISMATCH"};'
            '$s=[Text.Encoding]::UTF8.GetString($b);Invoke-Expression $s'
        )
    if len(wrapper_cmd) > 7900:
        raise ValueError(
            f'Wrapped PowerShell one-liner ({len(wrapper_cmd)} chars) exceeds safe ConPTY 7900-char limit; split or shrink script.'
        )
    return wrapper_cmd, digest


def select_best_window(windows, title_substr=None):
    paired = find_paired_terminal_aliases(windows)
    scored = []
    for idx, w in enumerate(windows or []):
        if 'zIndex' not in w:
            w = dict(w, zIndex=idx)
        sc = score_todesk_window(w, title_substr=title_substr, paired_aliases=paired)
        if sc >= 100:
            scored.append((sc, w))
    if not scored:
        return None
    scored.sort(key=lambda item: item[0], reverse=True)
    return scored[0][1]


def resolve_target_window_from_list(windows, window_title=None, window_id=None):
    """Fail-Closed target window resolution against legal ToDesk terminal windows.

    When `window_id` or `window_title` is explicitly specified and matches no legal terminal
    window, raises RuntimeError immediately and NEVER silently falls back to `select_best_window()`.
    """
    all_wins = list(windows or [])
    title_filter = str(window_title).strip() if window_title is not None else ''

    if window_id is not None:
        try:
            want_wid = int(window_id)
        except (ValueError, TypeError):
            raise RuntimeError(f'TARGET_WINDOW_INVALID: invalid window_id={window_id!r}')
        if want_wid <= 0:
            raise RuntimeError(f'TARGET_WINDOW_INVALID: explicit window_id must be > 0, got {window_id!r}')

        raw_match = None
        for w in all_wins:
            if int(w.get('windowId', 0) or 0) == want_wid:
                raw_match = w
                break
        if raw_match is None:
            raise RuntimeError(
                f'TARGET_WINDOW_NOT_FOUND: explicit window_id={want_wid} was not found among active ToDesk windows.'
            )
        if not is_legal_terminal_window(raw_match):
            reason = _window_rejection_reason(raw_match)
            raise RuntimeError(
                f'TARGET_WINDOW_ILLEGAL: explicit window_id={want_wid} (title={raw_match.get("title", "")!r}) '
                f'is not a legal active ToDesk terminal window (reason={reason}).'
            )
        if title_filter and title_filter.lower() not in str(raw_match.get('title', '')).lower():
            raise RuntimeError(
                f'TARGET_WINDOW_MISMATCH: window_id={want_wid} has title={raw_match.get("title", "")!r}, '
                f'which does not match explicit window_title={title_filter!r}.'
            )
        return raw_match

    if title_filter:
        best = select_best_window(all_wins, title_substr=title_filter)
        if best is None:
            raise RuntimeError(
                f'TARGET_WINDOW_NOT_FOUND: explicit window_title={title_filter!r} matched no legal active '
                'ToDesk terminal window (main launcher, companion `[name]的终端`, minimized, off-screen, '
                'and Remote Desktop GUI windows are excluded).'
            )
        return best

    best = select_best_window(all_wins, title_substr=None)
    if best is None:
        raise RuntimeError('No active ToDesk terminal/session window found (is only the ToDesk device list open?)')
    return best


# ---------------- macOS CoreGraphics & Accessibility Helpers ----------------

def _load_cg():
    cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
    cg.CGEventSourceCreate.argtypes = [ctypes.c_int32]
    cg.CGEventSourceCreate.restype = ctypes.c_void_p
    cg.CGEventCreate.argtypes = [ctypes.c_void_p]
    cg.CGEventCreate.restype = ctypes.c_void_p
    cg.CGEventGetLocation.argtypes = [ctypes.c_void_p]
    cg.CGEventGetLocation.restype = _CGPoint
    cg.CGWarpMouseCursorPosition.argtypes = [_CGPoint]
    cg.CGWarpMouseCursorPosition.restype = ctypes.c_int32
    cg.CGAssociateMouseAndMouseCursorPosition.argtypes = [ctypes.c_bool]
    cg.CGAssociateMouseAndMouseCursorPosition.restype = ctypes.c_int32
    cg.CGEventCreateMouseEvent.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        _CGPoint,
        ctypes.c_uint32,
    ]
    cg.CGEventCreateMouseEvent.restype = ctypes.c_void_p
    cg.CGEventSetIntegerValueField.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.c_int64,
    ]
    cg.CGEventSetIntegerValueField.restype = None
    cg.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
    cg.CGEventPost.restype = None
    cg.CFRelease.argtypes = [ctypes.c_void_p]
    cg.CFRelease.restype = None
    return cg


def _run_osascript(script, args=None, timeout=10):
    cmd = ['osascript', '-e', script]
    if args:
        cmd.extend(args)
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    if res.returncode != 0:
        raise RuntimeError(res.stderr.strip() or f'osascript failed (rc={res.returncode})')
    return res.stdout


def get_macos_ax_windows():
    """Query ToDesk windows via macOS Accessibility (AXActivationPoint, AXSubrole, AXMinimized, AXMain)."""
    if not IS_MAC:
        return [], None
    script = '''
    tell application "System Events"
        if not (exists process "ToDesk") then
            return ""
        end if
        tell process "ToDesk"
            set out to ""
            set idx to 1
            repeat with w in windows
                set wName to ""
                set wSub to ""
                set px to 0
                set py to 0
                set sw to 0
                set sh to 0
                set apx to -99999
                set apy to -99999
                set isMin to false
                set isMain to false
                try
                    set wName to name of w
                end try
                try
                    set wSub to subrole of w
                end try
                try
                    set p to position of w
                    set px to item 1 of p
                    set py to item 2 of p
                end try
                try
                    set s to size of w
                    set sw to item 1 of s
                    set sh to item 2 of s
                end try
                try
                    set ap to value of attribute "AXActivationPoint" of w
                    set apx to item 1 of ap
                    set apy to item 2 of ap
                end try
                try
                    set isMin to value of attribute "AXMinimized" of w
                end try
                try
                    set isMain to value of attribute "AXMain" of w
                end try
                set out to out & idx & "\t" & wSub & "\t" & isMin & "\t" & isMain & "\t" & px & "\t" & py & "\t" & sw & "\t" & sh & "\t" & apx & "\t" & apy & "\t" & wName & linefeed
                set idx to idx + 1
            end repeat
            return out
        end tell
    end tell
    '''
    try:
        raw = _run_osascript(script, timeout=8)
    except Exception as exc:
        return [], str(exc)

    windows = []
    for line in raw.splitlines():
        if not line.strip():
            continue
        parts = line.split('\t', 10)
        if len(parts) < 11:
            continue
        idx, subrole, is_min, is_main, px, py, sw, sh, apx, apy, name = parts
        try:
            x, y, w, h = float(px), float(py), float(sw), float(sh)
            ax, ay = float(apx), float(apy)
        except ValueError:
            continue
        windows.append({
            'axIndex': int(idx),
            'subrole': subrole,
            'minimized': is_min == 'true',
            'axMain': is_main == 'true',
            'x': int(round(x)),
            'y': int(round(y)),
            'width': int(round(w)),
            'height': int(round(h)),
            'apX': ax,
            'apY': ay,
            'apInside': (x <= ax <= x + w) and (y <= ay <= y + h),
            'title': name,
        })
    return windows, None


def raise_terminal_window_mac(target):
    """Activate ToDesk, raise the exact target terminal window, and verify `AXMain` is true."""
    script = '''
    on run argv
        set devName to item 1 of argv
        set expectedX to (item 2 of argv) as number
        set expectedY to (item 3 of argv) as number
        set expectedW to (item 4 of argv) as number
        set expectedH to (item 5 of argv) as number
        tell application "ToDesk" to activate
        delay 0.15
        tell application "System Events"
            tell process "ToDesk"
                set frontmost to true
                set targetWin to missing value
                repeat with w in windows
                    if (name of w) is devName then
                        set p to position of w
                        set s to size of w
                        set dx to (item 1 of p) - expectedX
                        if dx < 0 then set dx to -dx
                        set dy to (item 2 of p) - expectedY
                        if dy < 0 then set dy to -dy
                        set dw to (item 1 of s) - expectedW
                        if dw < 0 then set dw to -dw
                        set dh to (item 2 of s) - expectedH
                        if dh < 0 then set dh to -dh
                        if dx <= 6 and dy <= 6 and dw <= 6 and dh <= 6 then
                            set targetWin to w
                            exit repeat
                        end if
                    end if
                end repeat
                if targetWin is missing value then
                    error "Target ToDesk terminal window moved or closed: " & devName
                end if
                perform action "AXRaise" of targetWin
                delay 0.2
                if (frontmost is not true) then
                    error "Failed to bring ToDesk to frontmost; click aborted"
                end if
                set verifiedRect to ""
                repeat with w in windows
                    if (name of w) is devName then
                        set p to position of w
                        set s to size of w
                        set dx to (item 1 of p) - expectedX
                        if dx < 0 then set dx to -dx
                        set dy to (item 2 of p) - expectedY
                        if dy < 0 then set dy to -dy
                        set dw to (item 1 of s) - expectedW
                        if dw < 0 then set dw to -dw
                        set dh to (item 2 of s) - expectedH
                        if dh < 0 then set dh to -dh
                        if dx <= 6 and dy <= 6 and dw <= 6 and dh <= 6 then
                            try
                                if (value of attribute "AXMain" of w) is true then
                                    set verifiedRect to "" & (item 1 of p) & "," & (item 2 of p) & "," & (item 1 of s) & "," & (item 2 of s)
                                    exit repeat
                                end if
                            end try
                        end if
                    end if
                end repeat
                if verifiedRect is "" then
                    error "Target ToDesk terminal window failed AXMain verification: " & devName
                end if
                return verifiedRect
            end tell
        end tell
    end run
    '''
    raw = _run_osascript(
        script,
        [
            str(target.get('title', '')),
            str(int(target['x'])),
            str(int(target['y'])),
            str(int(target['width'])),
            str(int(target['height'])),
        ],
        timeout=12,
    ).strip()
    parts = [float(v.strip()) for v in raw.split(',')]
    return parts[0], parts[1], parts[2], parts[3]


def cg_click_point(cx, cy, restore_cursor=True):
    """Click `(cx, cy)` on macOS via CoreGraphics, optionally restoring the original mouse cursor."""
    cg = _load_cg()
    orig_pos = None
    if restore_cursor:
        cur_ev = cg.CGEventCreate(None)
        if cur_ev:
            orig_pos = cg.CGEventGetLocation(cur_ev)
            cg.CFRelease(cur_ev)

    pt = _CGPoint(float(cx), float(cy))
    cg.CGWarpMouseCursorPosition(pt)
    cg.CGAssociateMouseAndMouseCursorPosition(True)
    time.sleep(0.08)

    src = cg.CGEventSourceCreate(_kCGEventSourceStateHIDSystemState)
    try:
        for ev_type in (_kCGEventLeftMouseDown, _kCGEventLeftMouseUp):
            ev = cg.CGEventCreateMouseEvent(src, ev_type, pt, _kCGMouseButtonLeft)
            cg.CGEventSetIntegerValueField(ev, _kCGMouseEventClickState, 1)
            cg.CGEventPost(_kCGHIDEventTap, ev)
            cg.CFRelease(ev)
            time.sleep(0.05)
    finally:
        if src:
            cg.CFRelease(src)
        if restore_cursor and orig_pos is not None:
            time.sleep(0.05)
            cg.CGWarpMouseCursorPosition(orig_pos)
            cg.CGAssociateMouseAndMouseCursorPosition(True)


# ---------------- Cross-Platform Cursor, Focus & Clipboard State ----------------

def get_mouse_position():
    if IS_MAC:
        try:
            cg = _load_cg()
            ev = cg.CGEventCreate(None)
            if not ev:
                return None
            pos = cg.CGEventGetLocation(ev)
            cg.CFRelease(ev)
            return (float(pos.x), float(pos.y))
        except Exception:
            return None
    if IS_WINDOWS:
        try:
            from ctypes import wintypes
            pt = wintypes.POINT()
            if ctypes.windll.user32.GetCursorPos(ctypes.byref(pt)):
                return (int(pt.x), int(pt.y))
        except Exception:
            return None
    return None


def restore_mouse_position(pos):
    if not pos:
        return
    try:
        if IS_MAC:
            cg = _load_cg()
            cg.CGWarpMouseCursorPosition(_CGPoint(float(pos[0]), float(pos[1])))
            cg.CGAssociateMouseAndMouseCursorPosition(True)
        elif IS_WINDOWS:
            ctypes.windll.user32.SetCursorPos(int(pos[0]), int(pos[1]))
    except Exception:
        pass


def get_frontmost_app():
    if IS_MAC:
        script = '''
        tell application "System Events"
            return name of first application process whose frontmost is true
        end tell
        '''
        try:
            return _run_osascript(script, timeout=5).strip()
        except Exception:
            return ''
    if IS_WINDOWS:
        try:
            hwnd = int(ctypes.windll.user32.GetForegroundWindow())
            return hwnd if hwnd else 0
        except Exception:
            return 0
    return ''


def restore_frontmost_app(prev_app):
    if not prev_app:
        return
    try:
        if IS_MAC:
            if isinstance(prev_app, str) and prev_app.lower() != 'todesk':
                script = '''
                on run argv
                    set appName to item 1 of argv
                    tell application "System Events"
                        if exists process appName then
                            set frontmost of process appName to true
                        end if
                    end tell
                end run
                '''
                _run_osascript(script, [prev_app], timeout=5)
        elif IS_WINDOWS:
            if isinstance(prev_app, int) and prev_app > 0:
                proc = _win_proc_name_from_hwnd(prev_app)
                if 'todesk' not in proc.lower():
                    ctypes.windll.user32.SetForegroundWindow(prev_app)
    except Exception:
        pass


def get_clipboard_bytes():
    if IS_WINDOWS:
        return _win_get_clipboard_text()
    if IS_MAC:
        res = subprocess.run(['pbpaste'], capture_output=True, timeout=10)
        return res.stdout if res.returncode == 0 else b''
    return b''


def set_clipboard_bytes(payload_bytes):
    if IS_WINDOWS:
        _win_set_clipboard_bytes(payload_bytes)
        return
    if IS_MAC:
        subprocess.run(['pbcopy'], input=payload_bytes, check=True, timeout=10)
        return
    raise RuntimeError(f'Clipboard operations require macOS or Windows (current: {sys.platform})')


def get_clipboard_text():
    return get_clipboard_bytes().decode('utf-8', errors='replace')


def set_clipboard_text(text):
    set_clipboard_bytes(text.encode('utf-8'))


# ---------------- Windows Native Backend (ctypes + PowerShell .NET) ----------------

def _win_proc_name_from_hwnd(hwnd):
    from ctypes import wintypes
    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    pid = wintypes.DWORD(0)
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    if not pid.value:
        return ''
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    hproc = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
    if not hproc:
        return ''
    try:
        buf = ctypes.create_unicode_buffer(1024)
        sz = wintypes.DWORD(1024)
        if kernel32.QueryFullProcessImageNameW(hproc, 0, buf, ctypes.byref(sz)):
            return os.path.splitext(os.path.basename(buf.value))[0]
        return ''
    finally:
        kernel32.CloseHandle(hproc)


def _win_query_preflight_state():
    from ctypes import wintypes
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass
    user32 = ctypes.windll.user32
    fg_hwnd = user32.GetForegroundWindow()
    front_app = _win_proc_name_from_hwnd(fg_hwnd) if fg_hwnd else 'nil'
    DESKTOP_SWITCHDESKTOP = 0x0100
    hdesk = user32.OpenInputDesktop(0, False, DESKTOP_SWITCHDESKTOP)
    if hdesk:
        locked = (user32.SwitchDesktop(hdesk) == 0)
        user32.CloseDesktop(hdesk)
    else:
        locked = True

    windows = []
    z_idx = [0]

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def enum_cb(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd) or user32.IsIconic(hwnd):
            return True
        proc_name = _win_proc_name_from_hwnd(hwnd)
        if 'todesk' not in proc_name.lower():
            return True
        ln = user32.GetWindowTextLengthW(hwnd)
        title_buf = ctypes.create_unicode_buffer(ln + 1)
        user32.GetWindowTextW(hwnd, title_buf, ln + 1)
        rect = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        w = rect.right - rect.left
        h = rect.bottom - rect.top
        if w > 0 and h > 0:
            pid_val = wintypes.DWORD(0)
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid_val))
            windows.append({
                'windowId': int(hwnd),
                'pid': int(pid_val.value),
                'owner': proc_name,
                'isOnScreen': True,
                'zIndex': z_idx[0],
                'layer': 0,
                'x': int(rect.left),
                'y': int(rect.top),
                'width': int(w),
                'height': int(h),
                'title': title_buf.value,
            })
            z_idx[0] += 1
        return True

    user32.EnumWindows(enum_cb, 0)
    return {
        'screenCaptureAccess': True,
        'screenLocked': locked,
        'frontmostApp': front_app or 'nil',
        'windows': windows,
    }


def _win_get_clipboard_text():
    res = subprocess.run(
        ['powershell', '-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw'],
        capture_output=True,
        timeout=15,
    )
    return res.stdout if res.returncode == 0 else b''


def _win_set_clipboard_bytes(payload_bytes):
    if not payload_bytes:
        subprocess.run(
            [
                'powershell', '-NoProfile', '-NonInteractive', '-Command',
                'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::Clear()'
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
        )
        return
    env = os.environ.copy()
    env['_TD_CLIP_B64'] = base64.b64encode(payload_bytes).decode('ascii')
    subprocess.run(
        [
            'powershell', '-NoProfile', '-NonInteractive', '-Command',
            '$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:_TD_CLIP_B64)); Set-Clipboard -Value $t'
        ],
        env=env,
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=15,
    )


def _win_paste_and_enter_sequence(
    steps,
    click_x,
    click_y,
    window_id,
    activate,
    restore_clipboard=True,
    restore_cursor=True,
    restore_focus=False,
):
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        pass
    user32 = ctypes.windll.user32
    prev_app = get_frontmost_app() if restore_focus else 0
    prev_cursor = get_mouse_position() if restore_cursor else None
    old_clip = _win_get_clipboard_text() if restore_clipboard else None
    still_front = False

    try:
        if activate and window_id:
            user32.ShowWindow(window_id, 9)  # SW_RESTORE
            user32.SetForegroundWindow(window_id)
            time.sleep(0.45)

        fg_proc = _win_proc_name_from_hwnd(user32.GetForegroundWindow())
        if 'todesk' not in fg_proc.lower():
            sys.stderr.write('FOREGROUND_APP_MISMATCH_BEFORE_CLICK\n')
            return 2, False

        for step_idx, (payload_bytes, wait_ms) in enumerate(steps):
            _win_set_clipboard_bytes(payload_bytes)
            if step_idx == 0:
                user32.SetCursorPos(int(click_x), int(click_y))
                user32.mouse_event(0x0002, 0, 0, 0, 0)  # MOUSEEVENTF_LEFTDOWN
                time.sleep(0.08)
                user32.mouse_event(0x0004, 0, 0, 0, 0)  # MOUSEEVENTF_LEFTUP
                time.sleep(0.35)
                if restore_cursor and prev_cursor:
                    restore_mouse_position(prev_cursor)
            else:
                time.sleep(0.12)

            if 'todesk' not in _win_proc_name_from_hwnd(user32.GetForegroundWindow()).lower():
                sys.stderr.write('FOREGROUND_APP_MISMATCH_AFTER_CLICK\n')
                return 3, False

            # Ctrl+V + Return on Windows ToDesk
            user32.keybd_event(0x11, 0, 0, 0)       # VK_CONTROL down
            time.sleep(0.10)
            user32.keybd_event(0x56, 0, 0, 0)       # 'V' down
            time.sleep(0.10)
            user32.keybd_event(0x56, 0, 0x0002, 0)  # 'V' up
            time.sleep(0.10)
            user32.keybd_event(0x11, 0, 0x0002, 0)  # VK_CONTROL up
            time.sleep(0.60)
            user32.keybd_event(0x0D, 0, 0, 0)       # VK_RETURN down
            time.sleep(0.08)
            user32.keybd_event(0x0D, 0, 0x0002, 0)  # VK_RETURN up
            time.sleep(max(0, int(wait_ms)) / 1000.0)
            still_front = ('todesk' in _win_proc_name_from_hwnd(user32.GetForegroundWindow()).lower())
    finally:
        if restore_cursor and prev_cursor:
            restore_mouse_position(prev_cursor)
        if restore_clipboard and old_clip is not None:
            try:
                _win_set_clipboard_bytes(old_clip)
            except Exception:
                try:
                    _win_set_clipboard_bytes(b' ')
                except Exception:
                    pass
        if restore_focus and prev_app:
            restore_frontmost_app(prev_app)
    return 0, still_front


def _win_capture_rect(rect_tuple, term_png, big_png):
    x, y, w, h = rect_tuple
    up_w = max(w * 2, 1800) if w < 1600 else w
    up_h = int(round(h * (up_w / float(w))))
    ps_cap = (
        'Add-Type -TypeDefinition \'using System.Runtime.InteropServices; '
        'public class Dpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }\'; '
        '[Dpi]::SetProcessDPIAware() | Out-Null; '
        'Add-Type -AssemblyName System.Drawing; '
        f'$bmp = New-Object System.Drawing.Bitmap({w}, {h}); '
        '$g = [System.Drawing.Graphics]::FromImage($bmp); '
        f'$g.CopyFromScreen({x}, {y}, 0, 0, $bmp.Size); '
        '$g.Dispose(); '
        '$bmp.Save($env:_TD_TERM_PNG, [System.Drawing.Imaging.ImageFormat]::Png); '
        f'$big = New-Object System.Drawing.Bitmap({up_w}, {up_h}); '
        '$g2 = [System.Drawing.Graphics]::FromImage($big); '
        '$g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; '
        f'$g2.DrawImage($bmp, 0, 0, {up_w}, {up_h}); '
        '$g2.Dispose(); '
        '$big.Save($env:_TD_BIG_PNG, [System.Drawing.Imaging.ImageFormat]::Png); '
        '$big.Dispose(); $bmp.Dispose()'
    )
    env = os.environ.copy()
    env['_TD_TERM_PNG'] = os.path.abspath(term_png)
    env['_TD_BIG_PNG'] = os.path.abspath(big_png)
    subprocess.run(['powershell', '-NoProfile', '-Command', ps_cap], env=env, check=True, timeout=25)
    print(f'TERM_IMAGE={term_png}')
    print(f'TERM_UPSCALED={big_png}')


# ---------------- Unified OS Dispatchers ----------------

def run_swift(code, timeout=30):
    return subprocess.run(['swift', '-suppress-warnings', '-e', code], capture_output=True, text=True, timeout=timeout)


def query_preflight_state():
    if IS_WINDOWS:
        return _win_query_preflight_state()
    if not IS_MAC:
        raise RuntimeError(f'Live ToDesk GUI automation supports macOS and Windows (current: {sys.platform})')
    res = run_swift(PREFLIGHT_SWIFT, timeout=20)
    if res.returncode != 0:
        raise RuntimeError(res.stderr.strip() or 'swift preflight failed')
    state = json.loads(res.stdout.strip())
    ax_windows, ax_err = get_macos_ax_windows()
    if ax_windows:
        state['windows'] = merge_ax_metadata(state.get('windows', []), ax_windows)
        state['accessibilityAccess'] = True
    else:
        state['accessibilityAccess'] = (ax_err is None)
        if ax_err:
            state['accessibilityNote'] = ax_err
    return state


def activate_todesk():
    res = run_swift(ACTIVATE_TODESK_SWIFT, timeout=15)
    if res.returncode != 0 or 'todesk' not in res.stdout.lower():
        subprocess.run(
            ['osascript', '-e', 'tell application "ToDesk" to activate'],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=10,
        )
        time.sleep(0.6)


def resolve_target_window(window_title=None, window_id=None):
    state = query_preflight_state()
    if state.get('screenLocked'):
        raise RuntimeError('SCREEN_IS_LOCKED')
    windows = state.get('windows', [])
    best = resolve_target_window_from_list(windows, window_title=window_title, window_id=window_id)
    return best, compute_safe_geometry(best), state


def resolve_target_geometry(args, need_click=True, need_rect=True):
    use_auto = getattr(args, 'auto_window', False)
    click_x = getattr(args, 'click_x', None)
    click_y = getattr(args, 'click_y', None)
    rect_str = getattr(args, 'rect', None)
    window_id = getattr(args, 'window_id', None)
    title_match = getattr(args, 'window_title', None)

    explicit_rect = bool(rect_str)
    need_window_lookup = (
        use_auto
        or window_id is not None
        or bool(title_match)
        or (need_click and (click_x is None or click_y is None))
        or (need_rect and not rect_str and window_id is None)
    )
    if need_window_lookup:
        if not use_auto and window_id is None and not title_match:
            raise ValueError('Provide explicit --click-x/--click-y/--rect (or --window-id) or pass --auto-window')
        state = query_preflight_state()
        if state.get('screenLocked'):
            raise RuntimeError('SCREEN_IS_LOCKED')
        windows = state.get('windows', [])
        best = resolve_target_window_from_list(windows, window_title=title_match, window_id=window_id)
        geom = compute_safe_geometry(best)
        if click_x is None:
            click_x = geom['click_x']
        if click_y is None:
            click_y = geom['click_y']
        if not rect_str:
            rect_str = geom['rect_str']
        if window_id is None and not explicit_rect and geom['window_id'] > 0:
            window_id = geom['window_id']
        print(
            f"AUTO_WINDOW_SELECTED wid={geom['window_id']} title={best.get('title','')!r} "
            f"click={click_x},{click_y} rect={rect_str}"
        )

    rect_tuple = parse_rect(rect_str) if (need_rect and rect_str) else None
    return click_x, click_y, rect_tuple, int(window_id or 0)


# ---------------- macOS cua-driver Zero-Focus Background Backend ----------------

DEFAULT_BG_DIRECT_TYPE_MAX_CHARS = 320
BG_DIRECT_TYPE_DELAY_MS = 120
BG_PASTE_DELAY_MS = 550
BG_SECRET_PROMPT_WAIT_SEC = 1.35
BG_SECRET_AFTER_WAIT_SEC = 0.70

_PRE_RETURN_REFUSAL_CODES = frozenset({
    'ax_window_unresolved',
    'ax_app_launching',
    'window_id_not_found',
    'window_owner_pid_mismatch',
    'background_unavailable',
    'window_scope_unproven',
    'permission_required',
    'stale_capture',
    'capture_id_mismatch',
    'target_focus_unconfirmed',
    'no_focused_text_input',
    'cua_driver_not_found',
    'daemon_unavailable',
    'refused',
})


def find_cua_driver_binary():
    """Locate local `cua-driver` executable without external dependencies."""
    for env_key in ('CUA_DRIVER_BIN', 'CUA_DRIVER_PATH'):
        override = os.environ.get(env_key, '').strip()
        if override:
            cand = os.path.abspath(os.path.expanduser(override))
            if os.path.isfile(cand) and (os.name == 'nt' or os.access(cand, os.X_OK)):
                return cand
            return None

    for name in ('cua-driver.exe', 'cua-driver') if os.name == 'nt' else ('cua-driver',):
        found = shutil.which(name)
        if found and os.path.isfile(found):
            return found

    home = os.path.expanduser('~')
    if os.name == 'nt':
        local_app = os.environ.get('LOCALAPPDATA', '')
        prog_files = os.environ.get('ProgramFiles', '')
        candidates = (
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
        )
    else:
        candidates = (
            os.path.join(home, '.local', 'bin', 'cua-driver'),
            '/opt/homebrew/bin/cua-driver',
            '/usr/local/bin/cua-driver',
            '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
            os.path.join(home, 'Applications', 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver'),
            os.path.join(home, '.cargo', 'bin', 'cua-driver'),
        )
    for cand in candidates:
        if cand and os.path.isfile(cand) and (os.name == 'nt' or os.access(cand, os.X_OK)):
            return cand
    return None


def _restore_clipboard_safely(prev_clip):
    if prev_clip is None:
        return
    try:
        set_clipboard_bytes(prev_clip)
    except Exception:
        try:
            set_clipboard_bytes(b'')
        except Exception:
            pass


def run_cua_driver_call(tool_name, payload_dict=None, timeout_sec=15.0, secrets_to_scrub=None):
    """Invoke `cua-driver call <tool_name>` with JSON strictly on stdin (0 argv payload/secrets).

    All stdout/stderr error text is redacted via `_redact_cli_text`.
    Returns `(ok: bool, data: dict, error_code: str, error_msg: str)`.
    """
    binary = find_cua_driver_binary()
    if not binary:
        return False, {}, 'cua_driver_not_found', 'cua-driver binary not found on host'

    body_bytes = json.dumps(payload_dict or {}, ensure_ascii=False).encode('utf-8')
    try:
        proc = subprocess.run(
            [binary, 'call', str(tool_name)],
            input=body_bytes,
            capture_output=True,
            timeout=max(1.0, float(timeout_sec)),
        )
    except subprocess.TimeoutExpired:
        return False, {}, 'cua_timeout', f'cua-driver call {tool_name} timed out after {timeout_sec}s'
    except OSError as exc:
        return False, {}, 'cua_exec_error', _redact_cli_text(str(exc), secrets_to_scrub)

    stdout_txt = proc.stdout.decode('utf-8', errors='replace').strip()
    stderr_txt = proc.stderr.decode('utf-8', errors='replace').strip()
    parsed = {}
    if stdout_txt:
        try:
            obj = json.loads(stdout_txt)
            if isinstance(obj, dict):
                parsed = obj
        except ValueError:
            pass

    if proc.returncode == 0:
        if parsed.get('effect') == 'refused':
            code = str(parsed.get('code') or parsed.get('reason') or 'refused')
            msg = _redact_cli_text(parsed.get('error') or parsed.get('hint') or code, secrets_to_scrub)
            return False, parsed, code, msg
        return True, parsed, '', ''

    err_code = str(parsed.get('code') or '')
    raw_err = parsed.get('error') or parsed.get('message') or parsed.get('hint') or stderr_txt or stdout_txt
    safe_err = _redact_cli_text(raw_err or f'cua-driver call {tool_name} exited with rc={proc.returncode}', secrets_to_scrub)
    if not err_code:
        low_err = safe_err.lower()
        if 'daemon' in low_err or 'socket' in low_err or 'connect' in low_err:
            err_code = 'daemon_unavailable'
        elif 'permission' in low_err or 'policy' in low_err or 'denied' in low_err:
            err_code = 'permission_required'
        else:
            err_code = f'rc_{proc.returncode}'
    return False, parsed, err_code, safe_err


def cua_end_session(session_id, timeout_sec=3.0):
    """Best-effort `end_session` cleanup for a per-window `cua-driver` session."""
    if not session_id:
        return False
    try:
        ok, _, _, _ = run_cua_driver_call('end_session', {'session': str(session_id)}, timeout_sec=min(3.0, float(timeout_sec)))
        return ok
    except Exception:
        return False


def cua_get_recording_state(timeout_sec=3.0):
    """Query global `cua-driver` trajectory recorder state (3s timeout, read-only).

    Returns `{'ok': bool, 'recordingActive': True | False | None, 'raw': dict | None, 'error': str}`.
    """
    ok, data, err_code, err_msg = run_cua_driver_call('get_recording_state', {}, timeout_sec=min(3.0, float(timeout_sec)))
    if not ok or not isinstance(data, dict):
        return {
            'ok': False,
            'recordingActive': None,
            'raw': data if isinstance(data, dict) else None,
            'error': err_msg or err_code or 'get_recording_state_failed',
        }
    active = bool(data.get('recording') or data.get('enabled') or data.get('video_active'))
    return {
        'ok': True,
        'recordingActive': active,
        'raw': data,
        'error': '',
    }


def probe_cua_background_status(check_recording=True):
    """Read-only probe of macOS `cua-driver` background capability, permissions, and recorder state."""
    if not IS_MAC:
        return {
            'available': False,
            'version': None,
            'permissionsOk': False,
            'recordingActive': None,
            'reason': 'non_macos_platform',
        }

    binary = find_cua_driver_binary()
    if not binary:
        return {
            'available': False,
            'version': None,
            'permissionsOk': False,
            'recordingActive': None,
            'reason': 'cua_driver_not_found',
        }

    version_str = None
    try:
        v_proc = subprocess.run([binary, '--version'], capture_output=True, text=True, timeout=3.0)
        if v_proc.returncode == 0 and v_proc.stdout.strip():
            version_str = v_proc.stdout.strip().splitlines()[0].strip()
    except Exception:
        pass

    daemon_running = False
    perms_ok = False
    perm_reason = ''
    try:
        p_proc = subprocess.run([binary, 'permissions', 'status', '--json'], capture_output=True, text=True, timeout=3.0)
        if p_proc.returncode == 0 and p_proc.stdout.strip():
            p_obj = json.loads(p_proc.stdout.strip())
            daemon_running = bool(p_obj.get('daemon_running'))
            acc = bool(p_obj.get('accessibility'))
            scr = bool(p_obj.get('screen_recording'))
            perms_ok = acc and scr
            if not daemon_running:
                perm_reason = 'cua_daemon_not_running'
            elif not perms_ok:
                perm_reason = 'cua_permissions_missing'
        else:
            perm_reason = 'cua_permissions_probe_failed'
    except Exception:
        perm_reason = 'cua_permissions_probe_error'

    recording_active = None
    if check_recording and daemon_running:
        rec = cua_get_recording_state(timeout_sec=3.0)
        recording_active = rec.get('recordingActive')

    available = bool(daemon_running and perms_ok)
    reason = 'ok' if available else (perm_reason or 'cua_background_unavailable')
    return {
        'available': available,
        'version': version_str,
        'permissionsOk': perms_ok,
        'recordingActive': recording_active,
        'reason': reason,
    }


def resolve_backend_route(
    transport='auto',
    backend='auto',
    is_fetch_file=False,
    has_secret=False,
    cua_probe=None,
):
    """Deterministic routing matrix decoupling input delivery backend from readback transport.

    Returns:
      {
        'ok': bool,
        'effective_backend': 'cua_background' | 'foreground',
        'readback_channel': 'ocr' | 'clipboard' | 'auto_clipboard_then_ocr',
        'raw_output': bool,
        'backend_reason': str,
        'fallback_reason': str | None,
        'error': dict | None,
      }
    """
    req_backend = str(backend or 'auto').strip().lower()
    if req_backend not in ('auto', 'cua_background', 'foreground'):
        return {
            'ok': False,
            'effective_backend': 'foreground',
            'readback_channel': 'ocr',
            'raw_output': False,
            'backend_reason': 'invalid_backend',
            'fallback_reason': None,
            'error': {
                'ok': False,
                'stage': 'invalid_backend',
                'error': f'Unsupported backend {backend!r}; expected one of auto, cua_background, foreground',
            },
        }

    req_transport = str(transport or 'auto').strip().lower()
    if req_transport not in ('auto', 'clipboard', 'qrun', 'ocr'):
        return {
            'ok': False,
            'effective_backend': 'foreground',
            'readback_channel': 'ocr',
            'raw_output': False,
            'backend_reason': 'invalid_transport',
            'fallback_reason': None,
            'error': {
                'ok': False,
                'stage': 'invalid_transport',
                'error': f'Unsupported transport {transport!r}; expected one of auto, clipboard, qrun, ocr',
            },
        }

    # 1. File fetch or explicit lossless clipboard transport
    if is_fetch_file or req_transport == 'clipboard':
        if req_backend == 'cua_background':
            target_desc = '`todesk_fetch_file`' if is_fetch_file else 'transport="clipboard"'
            return {
                'ok': False,
                'effective_backend': 'cua_background',
                'readback_channel': 'clipboard',
                'raw_output': True,
                'backend_reason': 'clipboard_return_requires_foreground',
                'fallback_reason': None,
                'error': {
                    'ok': False,
                    'stage': 'backend_transport_incompatible',
                    'backend_used': 'cua_background',
                    'transport_used': req_transport,
                    'error': (
                        f'BACKEND_TRANSPORT_INCOMPATIBLE: {target_desc} requires lossless clipboard return '
                        'and cannot downgrade to background OCR; use backend="auto" or backend="foreground".'
                    ),
                },
            }
        reason = (
            'qrun_clipboard_return_requires_foreground'
            if (is_fetch_file and req_transport == 'qrun')
            else ('clipboard_return_requires_foreground' if req_backend == 'auto' else 'explicit_foreground')
        )
        return {
            'ok': True,
            'effective_backend': 'foreground',
            'readback_channel': 'clipboard',
            'raw_output': True,
            'backend_reason': reason,
            'fallback_reason': None,
            'error': None,
        }

    # 2. Explicit QRUN transport (not fetch_file)
    if req_transport == 'qrun':
        if req_backend == 'auto':
            return {
                'ok': True,
                'effective_backend': 'foreground',
                'readback_channel': 'clipboard',
                'raw_output': True,
                'backend_reason': 'qrun_clipboard_return_requires_foreground',
                'fallback_reason': None,
                'error': None,
            }
        if req_backend == 'foreground':
            return {
                'ok': True,
                'effective_backend': 'foreground',
                'readback_channel': 'clipboard',
                'raw_output': True,
                'backend_reason': 'explicit_foreground',
                'fallback_reason': None,
                'error': None,
            }
        # Explicit backend="cua_background" + transport="qrun"
        probe = cua_probe if cua_probe is not None else probe_cua_background_status(check_recording=False)
        if not probe.get('available'):
            return {
                'ok': False,
                'effective_backend': 'cua_background',
                'readback_channel': 'ocr',
                'raw_output': False,
                'backend_reason': str(probe.get('reason') or 'cua_background_unavailable'),
                'fallback_reason': None,
                'error': {
                    'ok': False,
                    'stage': 'cua_background_unavailable',
                    'backend_used': 'cua_background',
                    'transport_used': 'qrun',
                    'error': f"CUA_BACKGROUND_UNAVAILABLE: {probe.get('reason', 'unavailable')}",
                },
            }
        return {
            'ok': True,
            'effective_backend': 'cua_background',
            'readback_channel': 'ocr',
            'raw_output': False,
            'backend_reason': 'explicit_cua_background_qrun',
            'fallback_reason': None,
            'error': None,
        }

    # 3. Regular execution (`transport` in `auto` / `ocr`)
    if req_backend == 'foreground':
        readback = 'ocr' if req_transport == 'ocr' else 'auto_clipboard_then_ocr'
        return {
            'ok': True,
            'effective_backend': 'foreground',
            'readback_channel': readback,
            'raw_output': (req_transport != 'ocr'),
            'backend_reason': 'explicit_foreground',
            'fallback_reason': None,
            'error': None,
        }

    probe = cua_probe if cua_probe is not None else probe_cua_background_status(check_recording=bool(has_secret))
    if not probe.get('available'):
        reason = str(probe.get('reason') or 'cua_background_unavailable')
        if req_backend == 'cua_background':
            return {
                'ok': False,
                'effective_backend': 'cua_background',
                'readback_channel': 'ocr',
                'raw_output': False,
                'backend_reason': reason,
                'fallback_reason': None,
                'error': {
                    'ok': False,
                    'stage': 'cua_background_unavailable',
                    'backend_used': 'cua_background',
                    'transport_used': req_transport,
                    'error': f'CUA_BACKGROUND_UNAVAILABLE: {reason}',
                },
            }
        readback = 'ocr' if req_transport == 'ocr' else 'auto_clipboard_then_ocr'
        return {
            'ok': True,
            'effective_backend': 'foreground',
            'readback_channel': readback,
            'raw_output': (req_transport != 'ocr'),
            'backend_reason': reason,
            'fallback_reason': reason,
            'error': None,
        }

    # Secret recording Fail-Closed gate before entering cua_background
    if has_secret:
        rec_active = probe.get('recordingActive')
        if rec_active is True:
            return {
                'ok': False,
                'effective_backend': 'cua_background',
                'readback_channel': 'ocr',
                'raw_output': False,
                'backend_reason': 'recording_active_secret_blocked',
                'fallback_reason': None,
                'error': {
                    'ok': False,
                    'stage': 'recording_active_secret_blocked',
                    'backend_used': 'cua_background',
                    'transport_used': req_transport,
                    'error': (
                        'RECORDING_ACTIVE_SECRET_BLOCKED: Global cua-driver recording is active; '
                        'credential-bearing commands are blocked in background mode. '
                        'Run `cua-driver recording stop` first and retry.'
                    ),
                },
            }
        if rec_active is None:
            if req_backend == 'auto':
                readback = 'ocr' if req_transport == 'ocr' else 'auto_clipboard_then_ocr'
                return {
                    'ok': True,
                    'effective_backend': 'foreground',
                    'readback_channel': readback,
                    'raw_output': (req_transport != 'ocr'),
                    'backend_reason': 'recording_state_unverifiable_fail_closed',
                    'fallback_reason': 'recording_state_unverifiable_fail_closed',
                    'error': None,
                }
            return {
                'ok': False,
                'effective_backend': 'cua_background',
                'readback_channel': 'ocr',
                'raw_output': False,
                'backend_reason': 'recording_state_unverifiable_fail_closed',
                'fallback_reason': None,
                'error': {
                    'ok': False,
                    'stage': 'recording_state_unverifiable',
                    'backend_used': 'cua_background',
                    'transport_used': req_transport,
                    'error': (
                        'RECORDING_STATE_UNVERIFIABLE_SECRET_BLOCKED: Could not verify cua-driver '
                        'recording state (fail-closed for secret-bearing commands); use backend="auto" or "foreground".'
                    ),
                },
            }

    return {
        'ok': True,
        'effective_backend': 'cua_background',
        'readback_channel': 'ocr',
        'raw_output': False,
        'backend_reason': 'cua_background_ready',
        'fallback_reason': None,
        'error': None,
    }


def scale_window_point_to_screenshot_px(logical_x, logical_y, win_w, win_h, img_w, img_h):
    """Scale window-local logical coordinates `(logical_x, logical_y)` to screenshot pixel coords."""
    win_w_f = float(win_w)
    win_h_f = float(win_h)
    img_w_i = int(img_w)
    img_h_i = int(img_h)
    if win_w_f <= 0 or win_h_f <= 0 or img_w_i <= 0 or img_h_i <= 0:
        raise ValueError(
            f'Invalid window/screenshot dimensions for scaling: win=({win_w},{win_h}) img=({img_w},{img_h})'
        )
    px_x = int(round(float(logical_x) * img_w_i / win_w_f))
    px_y = int(round(float(logical_y) * img_h_i / win_h_f))
    px_x = max(0, min(img_w_i - 1, px_x))
    px_y = max(0, min(img_h_i - 1, px_y))
    return px_x, px_y


def should_use_bg_direct_type(command_text, secret_value=None, utf8_native=False):
    """Return True iff command qualifies for zero-clipboard background `type_text(literal=True)`.

    Requires: no secret, `utf8_native=False`, non-empty, length <= 320, no CR/LF, printable ASCII only.
    """
    if secret_value or utf8_native:
        return False
    if not isinstance(command_text, str) or not command_text.strip():
        return False
    if '\r' in command_text or '\n' in command_text:
        return False
    if len(command_text) > DEFAULT_BG_DIRECT_TYPE_MAX_CHARS:
        return False
    return all(32 <= ord(ch) <= 126 for ch in command_text)


def is_cua_background_input_available(window_state):
    """Inspect `get_window_state` response for screen lock, AX degradation, or disabled bg routes."""
    if not isinstance(window_state, dict):
        return False, 'empty_window_state'
    degraded = str(window_state.get('degraded_reason') or '').strip()
    if degraded == 'screen_locked':
        return False, 'screen_locked'
    if degraded in ('ax_window_unresolved', 'ax_app_launching'):
        return False, degraded
    bg = window_state.get('background_input')
    if isinstance(bg, dict):
        exact = bg.get('exact_window')
        if isinstance(exact, dict) and exact.get('status') not in (None, 'matched'):
            return False, f"exact_window_{exact.get('status')}"
        routes = bg.get('routes')
        if isinstance(routes, list):
            route_map = {
                str(r.get('route', '')): str(r.get('status', ''))
                for r in routes
                if isinstance(r, dict)
            }
            for needed in ('window_pointer', 'pid_keyboard'):
                if needed in route_map and route_map[needed] not in ('available', 'ok'):
                    return False, f'{needed}_{route_map[needed]}'
    return True, 'ok'


def _analyze_run_steps_outcome(ok, data, err_code, err_msg, return_step_idx):
    """Distinguish explicit pre-Return refusals (safe to fallback) from post-Return/unverifiable outcomes."""
    steps_out = data.get('steps') if isinstance(data, dict) else None
    fail_idx = None
    fail_code = err_code
    fail_msg = err_msg
    fail_effect = ''

    if isinstance(steps_out, list):
        for idx, st in enumerate(steps_out):
            if not isinstance(st, dict):
                continue
            st_ok = st.get('ok')
            st_eff = str(st.get('effect') or '')
            if st_ok is False or st_eff == 'refused':
                fail_idx = idx
                fail_effect = st_eff
                fail_code = str(st.get('code') or st.get('reason') or fail_code or 'step_failed')
                fail_msg = str(st.get('error') or st.get('hint') or fail_msg or fail_code)
                break

    if fail_idx is None and isinstance(data, dict) and isinstance(data.get('failed_step'), int):
        raw_fs = int(data['failed_step'])
        if 0 <= raw_fs <= return_step_idx:
            fail_idx = raw_fs

    if ok and fail_idx is None:
        return True, True, False, '', ''

    # Failed strictly BEFORE the Return step -> Return was never sent
    if fail_idx is not None and fail_idx < return_step_idx:
        return False, False, True, fail_code or 'pre_return_refusal', fail_msg

    # Failed AT Return step with explicit driver refusal -> driver deliberately did not dispatch Return
    if fail_idx == return_step_idx and (fail_effect == 'refused' or fail_code in _PRE_RETURN_REFUSAL_CODES):
        return False, False, True, fail_code or 'return_refused', fail_msg

    # Top-level refusal before any step ran
    if fail_idx is None and fail_code in _PRE_RETURN_REFUSAL_CODES:
        return False, False, True, fail_code, fail_msg

    # Unknown / timeout / unverifiable at or after Return -> NEVER replay
    return False, True, False, fail_code or 'unverifiable_after_return', fail_msg


def _cua_prepare_target_pixels(pid, window_id, session_id, secrets_to_scrub=None, logical_point_fn=None):
    """Fetch fresh `get_window_state` and compute scaled screenshot pixel coords & `capture_id`."""
    ok, ws, err_code, err_msg = run_cua_driver_call(
        'get_window_state',
        {
            'pid': int(pid),
            'window_id': int(window_id),
            'include_accessibility_tree': True,
            'include_screenshot': True,
            'max_image_dimension': 0,
            'verbose': True,
            'session': str(session_id),
        },
        timeout_sec=12.0,
        secrets_to_scrub=secrets_to_scrub,
    )
    if not ok:
        if err_code == 'screen_locked':
            return {
                'ok': False,
                'pre_return_refusal': False,
                'screen_locked': True,
                'refusal_reason': 'screen_locked',
                'error': 'SCREEN_IS_LOCKED',
            }
        return {
            'ok': False,
            'pre_return_refusal': True,
            'refusal_reason': err_code or 'get_window_state_failed',
            'error': err_msg or 'get_window_state failed',
        }

    bg_ok, bg_reason = is_cua_background_input_available(ws)
    if not bg_ok:
        if bg_reason == 'screen_locked':
            return {
                'ok': False,
                'pre_return_refusal': False,
                'screen_locked': True,
                'refusal_reason': 'screen_locked',
                'error': 'SCREEN_IS_LOCKED',
            }
        return {
            'ok': False,
            'pre_return_refusal': True,
            'refusal_reason': bg_reason,
            'error': f'Background input unavailable ({bg_reason})',
        }

    wb = ws.get('window_bounds') if isinstance(ws.get('window_bounds'), dict) else {}
    win_x = float(wb.get('x', 0.0))
    win_y = float(wb.get('y', 0.0))
    win_w = float(wb.get('width', 0.0))
    win_h = float(wb.get('height', 0.0))
    img_w = int(ws.get('screenshot_width') or round(win_w))
    img_h = int(ws.get('screenshot_height') or round(win_h))
    if win_w <= 0 or win_h <= 0 or img_w <= 0 or img_h <= 0:
        return {
            'ok': False,
            'pre_return_refusal': True,
            'refusal_reason': 'invalid_window_bounds',
            'error': f'Invalid get_window_state bounds/screenshot size: win=({win_w},{win_h}) img=({img_w},{img_h})',
        }

    if logical_point_fn is not None:
        logical_x, logical_y = logical_point_fn(win_x, win_y, win_w, win_h)
    else:
        geom = compute_safe_geometry({
            'windowId': int(window_id),
            'x': int(round(win_x)),
            'y': int(round(win_y)),
            'width': int(round(win_w)),
            'height': int(round(win_h)),
        })
        logical_x = float(geom['click_x']) - win_x
        logical_y = float(geom['click_y']) - win_y

    px_x, px_y = scale_window_point_to_screenshot_px(logical_x, logical_y, win_w, win_h, img_w, img_h)
    return {
        'ok': True,
        'px_x': px_x,
        'px_y': px_y,
        'capture_id': ws.get('capture_id'),
        'window_state': ws,
    }


def cua_background_deliver(
    pid,
    window_id,
    ps1_content,
    session_id,
    secret_value=None,
    secret_var='sec',
    utf8_native=False,
    secrets_to_scrub=None,
):
    """Deliver a PowerShell command to a backgrounded macOS ToDesk terminal via `cua-driver`.

    MUST be called while holding `window_lock(window_id)` -> `desktop_ops_lock`.
    - Direct short ASCII (<=320 chars, single-line, no secret, no utf8_native): single `run_steps`
      with `click + type_text(literal=True) + press_key("return")` (zero clipboard usage).
    - Longer/multi-line/utf8_native non-secret: Base64+SHA-256 wrapper via `pbcopy` + single
      `run_steps` with `click + hotkey(["cmd","v"]) + press_key("return")` + `finally` restore.
    - Secret-bearing: atomic 3-step injection inside the SAME `desktop_ops_lock` critical section:
      (1) `Read-Host -AsSecureString` + Return -> (2) `pbcopy(secret)` + `hotkey(["cmd","v"])` +
      Return + immediate scrub -> (3) query wrapper + Return -> `finally` restore original clipboard.
      Secrets NEVER enter any `cua-driver` RPC argument or `type_text`.
    """
    scrub_list = list(secrets_to_scrub or [])
    if secret_value and len(secret_value) >= 2:
        scrub_list.append(secret_value)

    prep = _cua_prepare_target_pixels(pid, window_id, session_id, secrets_to_scrub=scrub_list)
    if not prep.get('ok'):
        return {
            'ok': False,
            'return_dispatched': False,
            'pre_return_refusal': bool(prep.get('pre_return_refusal', False)),
            'screen_locked': bool(prep.get('screen_locked', False)),
            'refusal_reason': prep.get('refusal_reason', 'prepare_failed'),
            'delivery_method': 'none',
            'error': _redact_cli_text(prep.get('error', 'prepare failed'), scrub_list),
        }

    px_x = prep['px_x']
    px_y = prep['px_y']
    capture_id = prep.get('capture_id')
    click_args = {'x': px_x, 'y': px_y, 'delivery_mode': 'background'}
    if capture_id:
        click_args['capture_id'] = capture_id

    # Path 1: Secret-bearing atomic 3-step critical section (NEVER passes secret to cua-driver RPC!)
    if secret_value:
        open_cmd_bytes, sec_bytes = load_secret_from_value(secret_value, secret_var)
        payload_text = prepend_utf8_native(ps1_content) if utf8_native else ps1_content
        wrapper_cmd, digest = build_ps_wrapper(payload_text.encode('utf-8'))
        wrapper_bytes = wrapper_cmd.encode('utf-8')

        prev_clip = get_clipboard_bytes()
        try:
            # Step 1: Open Read-Host -AsSecureString prompt
            set_clipboard_bytes(open_cmd_bytes)
            step1_steps = [
                {'tool': 'click', 'args': click_args},
                {'tool': 'hotkey', 'args': {'x': px_x, 'y': px_y, 'keys': ['cmd', 'v'], 'delivery_mode': 'background'}},
                {'tool': 'press_key', 'args': {'key': 'return', 'delivery_mode': 'background'}},
            ]
            ok1, d1, ec1, em1 = run_cua_driver_call(
                'run_steps',
                {
                    'pid': int(pid),
                    'window_id': int(window_id),
                    'delivery_mode': 'background',
                    'foreground_fallback': False,
                    'delay_ms': BG_PASTE_DELAY_MS,
                    'session': str(session_id),
                    'steps': step1_steps,
                },
                timeout_sec=15.0,
                secrets_to_scrub=scrub_list,
            )
            s1_ok, s1_ret, s1_pre, s1_code, s1_msg = _analyze_run_steps_outcome(ok1, d1, ec1, em1, len(step1_steps) - 1)
            if not s1_ok:
                return {
                    'ok': False,
                    'return_dispatched': s1_ret,
                    'pre_return_refusal': s1_pre,
                    'refusal_reason': s1_code,
                    'delivery_method': 'bg_secret_3step',
                    'error': _redact_cli_text(s1_msg, scrub_list),
                }

            time.sleep(BG_SECRET_PROMPT_WAIT_SEC)

            # Step 2: pbcopy(secret) -> bg Cmd+V -> bg Return -> immediate clipboard scrub
            set_clipboard_bytes(sec_bytes)
            try:
                step2_steps = [
                    {'tool': 'hotkey', 'args': {'x': px_x, 'y': px_y, 'keys': ['cmd', 'v'], 'delivery_mode': 'background'}},
                    {'tool': 'press_key', 'args': {'key': 'return', 'delivery_mode': 'background'}},
                ]
                ok2, d2, ec2, em2 = run_cua_driver_call(
                    'run_steps',
                    {
                        'pid': int(pid),
                        'window_id': int(window_id),
                        'delivery_mode': 'background',
                        'foreground_fallback': False,
                        'delay_ms': 250,
                        'session': str(session_id),
                        'steps': step2_steps,
                    },
                    timeout_sec=12.0,
                    secrets_to_scrub=scrub_list,
                )
            finally:
                try:
                    set_clipboard_bytes(b' ')
                except Exception:
                    pass

            s2_ok, _s2_ret, _s2_pre, s2_code, s2_msg = _analyze_run_steps_outcome(ok2, d2, ec2, em2, len(step2_steps) - 1)
            if not s2_ok:
                # Step 1 already sent Return -> NEVER replay!
                return {
                    'ok': False,
                    'return_dispatched': True,
                    'pre_return_refusal': False,
                    'refusal_reason': s2_code,
                    'delivery_method': 'bg_secret_3step',
                    'error': _redact_cli_text(s2_msg, scrub_list),
                }

            time.sleep(BG_SECRET_AFTER_WAIT_SEC)

            # Step 3: Paste actual query wrapper + Return
            set_clipboard_bytes(wrapper_bytes)
            step3_steps = [
                {'tool': 'hotkey', 'args': {'x': px_x, 'y': px_y, 'keys': ['cmd', 'v'], 'delivery_mode': 'background'}},
                {'tool': 'press_key', 'args': {'key': 'return', 'delivery_mode': 'background'}},
            ]
            ok3, d3, ec3, em3 = run_cua_driver_call(
                'run_steps',
                {
                    'pid': int(pid),
                    'window_id': int(window_id),
                    'delivery_mode': 'background',
                    'foreground_fallback': False,
                    'delay_ms': BG_PASTE_DELAY_MS,
                    'session': str(session_id),
                    'steps': step3_steps,
                },
                timeout_sec=15.0,
                secrets_to_scrub=scrub_list,
            )
            s3_ok, _s3_ret, _s3_pre, s3_code, s3_msg = _analyze_run_steps_outcome(ok3, d3, ec3, em3, len(step3_steps) - 1)
            if not s3_ok:
                return {
                    'ok': False,
                    'return_dispatched': True,
                    'pre_return_refusal': False,
                    'refusal_reason': s3_code,
                    'delivery_method': 'bg_secret_3step',
                    'error': _redact_cli_text(s3_msg, scrub_list),
                }

            return {
                'ok': True,
                'return_dispatched': True,
                'pre_return_refusal': False,
                'refusal_reason': '',
                'delivery_method': 'bg_secret_3step',
                'script_sha256': digest,
                'wrapper_chars': len(wrapper_cmd),
                'error': '',
            }
        finally:
            _restore_clipboard_safely(prev_clip)

    # Path 2: Short single-line printable ASCII (zero clipboard)
    if should_use_bg_direct_type(ps1_content, secret_value=None, utf8_native=utf8_native):
        steps = [
            {'tool': 'click', 'args': click_args},
            {'tool': 'type_text', 'args': {'x': px_x, 'y': px_y, 'text': ps1_content, 'literal': True, 'delivery_mode': 'background'}},
            {'tool': 'press_key', 'args': {'key': 'return', 'delivery_mode': 'background'}},
        ]
        ok, data, err_code, err_msg = run_cua_driver_call(
            'run_steps',
            {
                'pid': int(pid),
                'window_id': int(window_id),
                'delivery_mode': 'background',
                'foreground_fallback': False,
                'delay_ms': BG_DIRECT_TYPE_DELAY_MS,
                'session': str(session_id),
                'steps': steps,
            },
            timeout_sec=15.0,
            secrets_to_scrub=scrub_list,
        )
        s_ok, s_ret, s_pre, s_code, s_msg = _analyze_run_steps_outcome(ok, data, err_code, err_msg, len(steps) - 1)
        return {
            'ok': s_ok,
            'return_dispatched': s_ret,
            'pre_return_refusal': s_pre,
            'refusal_reason': s_code,
            'delivery_method': 'direct_type',
            'error': _redact_cli_text(s_msg, scrub_list),
        }

    # Path 3: Non-secret Base64+SHA-256 wrapper via background Cmd+V
    payload_text = prepend_utf8_native(ps1_content) if utf8_native else ps1_content
    wrapper_cmd, digest = build_ps_wrapper(payload_text.encode('utf-8'))
    prev_clip = get_clipboard_bytes()
    try:
        set_clipboard_bytes(wrapper_cmd.encode('utf-8'))
        steps = [
            {'tool': 'click', 'args': click_args},
            {'tool': 'hotkey', 'args': {'x': px_x, 'y': px_y, 'keys': ['cmd', 'v'], 'delivery_mode': 'background'}},
            {'tool': 'press_key', 'args': {'key': 'return', 'delivery_mode': 'background'}},
        ]
        ok, data, err_code, err_msg = run_cua_driver_call(
            'run_steps',
            {
                'pid': int(pid),
                'window_id': int(window_id),
                'delivery_mode': 'background',
                'foreground_fallback': False,
                'delay_ms': BG_PASTE_DELAY_MS,
                'session': str(session_id),
                'steps': steps,
            },
            timeout_sec=15.0,
            secrets_to_scrub=scrub_list,
        )
        s_ok, s_ret, s_pre, s_code, s_msg = _analyze_run_steps_outcome(ok, data, err_code, err_msg, len(steps) - 1)
        return {
            'ok': s_ok,
            'return_dispatched': s_ret,
            'pre_return_refusal': s_pre,
            'refusal_reason': s_code,
            'delivery_method': 'bg_paste',
            'script_sha256': digest,
            'wrapper_chars': len(wrapper_cmd),
            'error': _redact_cli_text(s_msg, scrub_list),
        }
    finally:
        _restore_clipboard_safely(prev_clip)


def cua_background_deliver_qrun(
    pid,
    window_id,
    command,
    token,
    session_id,
    shell='pwsh',
    max_chars=DEFAULT_MAX_CHARS,
    utf8_native=False,
    also_print=True,
    btn_x=DEFAULT_QRUN_BTN_X,
    btn_y=DEFAULT_QRUN_BTN_Y,
    sync_delay=DEFAULT_QRUN_SYNC_DELAY,
    secrets_to_scrub=None,
):
    """Explicit `backend="cua_background"` + `transport="qrun"` delivery via scaled background click."""
    prep = _cua_prepare_target_pixels(
        pid,
        window_id,
        session_id,
        secrets_to_scrub=secrets_to_scrub,
        logical_point_fn=lambda _wx, _wy, _ww, wh: (float(btn_x), float(wh) - float(btn_y)),
    )
    if not prep.get('ok'):
        return {
            'ok': False,
            'return_dispatched': False,
            'pre_return_refusal': bool(prep.get('pre_return_refusal', False)),
            'screen_locked': bool(prep.get('screen_locked', False)),
            'refusal_reason': prep.get('refusal_reason', 'prepare_failed'),
            'delivery_method': 'bg_qrun',
            'error': _redact_cli_text(prep.get('error', 'prepare failed'), secrets_to_scrub),
        }

    clip_payload = build_tdexec_clipboard_payload(
        command=command,
        token=token,
        shell=shell,
        max_chars=max_chars,
        utf8_native=utf8_native,
        also_print=also_print,
    )
    click_args = {'x': prep['px_x'], 'y': prep['px_y'], 'delivery_mode': 'background'}
    if prep.get('capture_id'):
        click_args['capture_id'] = prep['capture_id']

    prev_clip = get_clipboard_bytes()
    try:
        set_clipboard_bytes(clip_payload.encode('utf-8'))
        time.sleep(max(0.05, float(sync_delay)))
        steps = [{'tool': 'click', 'args': click_args}]
        ok, data, err_code, err_msg = run_cua_driver_call(
            'run_steps',
            {
                'pid': int(pid),
                'window_id': int(window_id),
                'delivery_mode': 'background',
                'foreground_fallback': False,
                'delay_ms': 0,
                'session': str(session_id),
                'steps': steps,
            },
            timeout_sec=12.0,
            secrets_to_scrub=secrets_to_scrub,
        )
        s_ok, s_ret, s_pre, s_code, s_msg = _analyze_run_steps_outcome(ok, data, err_code, err_msg, 0)
        if s_ok:
            # Give remote QRUN bootstrap ~0.5s to consume clipboard before local restore
            time.sleep(0.5)
        return {
            'ok': s_ok,
            'return_dispatched': s_ret,
            'pre_return_refusal': s_pre,
            'refusal_reason': s_code,
            'delivery_method': 'bg_qrun',
            'error': _redact_cli_text(s_msg, secrets_to_scrub),
        }
    finally:
        _restore_clipboard_safely(prev_clip)


def crop_and_upscale_window_png_mac(raw_png, term_png, big_png):
    """Crop ToDesk top/bottom chrome and upscale small captures for native Apple Vision OCR."""
    iw, ih = get_image_size_mac(raw_png)
    crop_h = max(160, int(ih * 0.89))
    crop_w = max(200, int(iw * 0.99))
    subprocess.run(
        ['sips', '-c', str(crop_h), str(crop_w), raw_png, '--out', term_png],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=20,
    )
    tw, th = get_image_size_mac(term_png)
    up_w = max(tw * 2, 1800) if tw < 1600 else tw
    up_h = int(round(th * (up_w / float(tw))))
    subprocess.run(
        ['sips', '-z', str(up_h), str(up_w), term_png, '--out', big_png],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=20,
    )


def cua_background_capture_png(pid, window_id, session_id, term_png, big_png, secrets_to_scrub=None):
    """Capture a single ToDesk terminal window in the background via `cua-driver` at native resolution.

    Does NOT require `desktop_ops_lock`. Decodes `screenshot_png_b64` into a private `0o700`
    temp PNG (named with pid + tid + random hex), crops top/bottom bars, upscales, and always
    removes the temporary raw PNG in `finally`.
    """
    ok, ws, err_code, err_msg = run_cua_driver_call(
        'get_window_state',
        {
            'pid': int(pid),
            'window_id': int(window_id),
            'include_accessibility_tree': False,
            'include_screenshot': True,
            'max_image_dimension': 0,
            'session': str(session_id),
        },
        timeout_sec=15.0,
        secrets_to_scrub=secrets_to_scrub,
    )
    if not ok:
        raise RuntimeError(err_msg or f'cua-driver background capture failed ({err_code})')

    b64_png = ws.get('screenshot_png_b64')
    if not b64_png:
        raise RuntimeError('cua-driver get_window_state returned no screenshot_png_b64')

    png_bytes = base64.b64decode(b64_png)
    out_dir = os.path.dirname(os.path.abspath(term_png))
    os.makedirs(out_dir, mode=0o700, exist_ok=True)
    if not IS_WINDOWS:
        try:
            os.chmod(out_dir, 0o700)
        except OSError:
            pass

    raw_png = os.path.join(
        out_dir,
        f'cua_raw_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(4)}.png',
    )
    try:
        fd = os.open(raw_png, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(fd, png_bytes)
        finally:
            os.close(fd)
        crop_and_upscale_window_png_mac(raw_png, term_png, big_png)
    finally:
        if os.path.exists(raw_png):
            try:
                os.remove(raw_png)
            except OSError:
                pass
    return ws


def paste_and_enter_sequence(
    steps,
    click_x,
    click_y,
    window_id,
    activate,
    restore_clipboard=True,
    restore_cursor=True,
    restore_focus=False,
):
    if IS_WINDOWS:
        return _win_paste_and_enter_sequence(
            steps,
            click_x,
            click_y,
            window_id,
            activate,
            restore_clipboard=restore_clipboard,
            restore_cursor=restore_cursor,
            restore_focus=restore_focus,
        )

    prev_app = get_frontmost_app() if restore_focus else ''
    prev_cursor = get_mouse_position() if restore_cursor else None
    old_clipboard = get_clipboard_bytes() if restore_clipboard else None
    still_front = False

    try:
        if activate:
            activate_todesk()

        for step_idx, (payload_bytes, wait_ms) in enumerate(steps):
            swift_code = (
                EXEC_SWIFT_TEMPLATE
                .replace('__DO_CLICK__', 'true' if step_idx == 0 else 'false')
                .replace('__CLICK_X__', str(click_x))
                .replace('__CLICK_Y__', str(click_y))
                .replace('__WAIT_USEC__', str(max(0, int(wait_ms)) * 1000))
            )
            subprocess.run(['pbcopy'], input=payload_bytes, check=True, timeout=10)
            proc = run_swift(swift_code, timeout=max(30, int(wait_ms) // 1000 + 25))
            if step_idx == 0 and restore_cursor and prev_cursor:
                restore_mouse_position(prev_cursor)
            time.sleep(0.35)
            if proc.returncode != 0:
                sys.stderr.write(proc.stderr)
                return proc.returncode, False
            still_front = 'STILL_FRONTMOST_AFTER_WAIT=true' in proc.stdout
    finally:
        if restore_cursor and prev_cursor:
            restore_mouse_position(prev_cursor)
        if restore_clipboard and old_clipboard is not None:
            try:
                subprocess.run(['pbcopy'], input=old_clipboard, check=True, timeout=10)
            except Exception:
                subprocess.run(['pbcopy'], input=b'', check=False, timeout=10)
        if restore_focus and prev_app:
            restore_frontmost_app(prev_app)

    return 0, still_front


def execute_clipboard_channel(
    command,
    mode='clipboard',
    shell='pwsh',
    secret_value=None,
    secret_var='sec',
    window_title=None,
    window_id=None,
    timeout_sec=30.0,
    max_chars=DEFAULT_MAX_CHARS,
    utf8_native=False,
    also_print=False,
    btn_x=DEFAULT_QRUN_BTN_X,
    btn_y=DEFAULT_QRUN_BTN_Y,
    sync_delay=DEFAULT_QRUN_SYNC_DELAY,
    activate=True,
    restore_focus=True,
    restore_clipboard=True,
):
    """Execute a command over ToDesk using lossless clipboard return (`clipboard` or macOS `qrun`).

    Always saves and restores mouse cursor position, previous frontmost app (unless `restore_focus=False`),
    and original local clipboard (unless `restore_clipboard=False`) inside `finally`.
    """
    if mode not in ('clipboard', 'qrun'):
        raise ValueError(f'Unsupported clipboard transport mode: {mode!r}')
    if mode == 'qrun' and secret_value:
        return {
            'ok': False,
            'stage': 'secret_qrun_forbidden',
            'transport_used': mode,
            'error': (
                'SECRET_QRUN_FORBIDDEN: Passing secrets over QRUN/iex is disallowed to prevent '
                'PowerShell ScriptBlock (Event ID 4104) logging and clipboard secret residency. '
                'Use transport="auto", "clipboard", or "ocr" (console Read-Host -AsSecureString).'
            ),
        }
    if mode == 'qrun' and not IS_MAC:
        return {
            'ok': False,
            'stage': 'unsupported_os',
            'transport_used': mode,
            'error': 'QRUN mode requires macOS ToDesk; use transport="clipboard" or "auto" on Windows.',
        }

    pre_best, _pre_geom, _pre_state = resolve_target_window(window_title=window_title, window_id=window_id)
    target_wid = int(pre_best.get('windowId', 0) or 0)
    if target_wid <= 0:
        raise RuntimeError('Resolved ToDesk target window has invalid windowId')

    with window_lock(target_wid, owner='his-remote-ops'):
        best, geom, _state = resolve_target_window(window_title=window_title, window_id=target_wid)
        with desktop_ops_lock(owner='his-remote-ops'):
            res = _execute_clipboard_channel_locked(
                command=command,
                mode=mode,
                shell=shell,
                secret_value=secret_value,
                secret_var=secret_var,
                window_title=window_title,
                window_id=target_wid,
                timeout_sec=timeout_sec,
                max_chars=max_chars,
                utf8_native=utf8_native,
                also_print=also_print,
                btn_x=btn_x,
                btn_y=btn_y,
                sync_delay=sync_delay,
                activate=activate,
                restore_focus=restore_focus,
                restore_clipboard=restore_clipboard,
                resolved_target=(best, geom),
            )
            res.setdefault('window_id', target_wid)
            res.setdefault('backend_used', 'foreground')
            return res


def _execute_clipboard_channel_locked(
    command,
    mode='clipboard',
    shell='pwsh',
    secret_value=None,
    secret_var='sec',
    window_title=None,
    window_id=None,
    timeout_sec=30.0,
    max_chars=DEFAULT_MAX_CHARS,
    utf8_native=False,
    also_print=False,
    btn_x=DEFAULT_QRUN_BTN_X,
    btn_y=DEFAULT_QRUN_BTN_Y,
    sync_delay=DEFAULT_QRUN_SYNC_DELAY,
    activate=True,
    restore_focus=True,
    restore_clipboard=True,
    resolved_target=None,
):
    if resolved_target is not None:
        best, geom = resolved_target
    else:
        best, geom, _state = resolve_target_window(window_title=window_title, window_id=window_id)
    token = secrets.token_hex(6)

    prev_app = get_frontmost_app() if restore_focus else ''
    prev_cursor = get_mouse_position()
    prev_clip = get_clipboard_bytes() if restore_clipboard else None

    try:
        if mode == 'qrun':
            clip_payload = build_tdexec_clipboard_payload(
                command=command,
                token=token,
                shell=shell,
                max_chars=max_chars,
                utf8_native=utf8_native,
                also_print=also_print,
            )
            rx, ry, rw, rh = raise_terminal_window_mac(best)
            set_clipboard_text(clip_payload)
            time.sleep(max(0.05, float(sync_delay)))
            cg_click_point(rx + float(btn_x), ry + rh - float(btn_y), restore_cursor=True)
        else:
            wrapped_clip_ps = build_clipboard_wrapper_ps1(
                command=command,
                token=token,
                shell=shell,
                max_chars=max_chars,
                utf8_native=utf8_native,
                also_print=also_print,
            )
            wrapper_cmd, _digest = build_ps_wrapper(wrapped_clip_ps.encode('utf-8'))
            steps = []
            if secret_value:
                open_cmd, sec_bytes = load_secret_from_value(secret_value, secret_var)
                steps.append((open_cmd, 1350))
                steps.append((sec_bytes, 700))
            steps.append((wrapper_cmd.encode('utf-8'), 250))

            if IS_MAC and activate and best.get('apInside') is True:
                try:
                    raise_terminal_window_mac(best)
                except Exception:
                    pass
            rc, _still_front = paste_and_enter_sequence(
                steps=steps,
                click_x=geom['click_x'],
                click_y=geom['click_y'],
                window_id=geom['window_id'],
                activate=activate,
                restore_clipboard=False,
                restore_cursor=True,
                restore_focus=False,
            )
            if rc != 0:
                return {
                    'ok': False,
                    'stage': 'paste_failed',
                    'transport_used': mode,
                    'error': f'Failed to paste command into ToDesk (rc={rc})',
                    'window': best,
                    'geometry': geom,
                }

        try:
            exit_code, output = wait_for_clipboard_result(
                token=token,
                timeout_sec=timeout_sec,
                poll_interval=0.2,
            )
        except TimeoutError as exc:
            return {
                'ok': False,
                'stage': 'clipboard_timeout',
                'transport_used': mode,
                'error': str(exc),
                'window': best,
                'geometry': geom,
            }

        return {
            'ok': True,
            'transport_used': mode,
            'exitCode': exit_code,
            'output': output,
            'window': best,
            'geometry': geom,
        }
    finally:
        if prev_cursor:
            restore_mouse_position(prev_cursor)
        if restore_clipboard and prev_clip is not None:
            try:
                set_clipboard_bytes(prev_clip)
            except Exception:
                try:
                    set_clipboard_bytes(b'')
                except Exception:
                    pass
        if restore_focus and prev_app:
            restore_frontmost_app(prev_app)


def get_image_size_mac(png_path):
    res = subprocess.run(['sips', '-g', 'pixelWidth', '-g', 'pixelHeight', png_path], capture_output=True, text=True, check=True, timeout=15)
    w_m = re.search(r'pixelWidth:\s*(\d+)', res.stdout)
    h_m = re.search(r'pixelHeight:\s*(\d+)', res.stdout)
    if not w_m or not h_m:
        raise RuntimeError(f'Unable to read image dimensions for {png_path}')
    return int(w_m.group(1)), int(h_m.group(1))


def capture_terminal_output(rect_tuple, window_id, term_png, big_png):
    os.makedirs(os.path.dirname(os.path.abspath(term_png)), exist_ok=True)
    if IS_WINDOWS:
        if not rect_tuple:
            raise RuntimeError('Rect required for Windows screen capture')
        _win_capture_rect(rect_tuple, term_png, big_png)
        return

    captured_by_wid = False
    if window_id and window_id > 0:
        raw_win = term_png + '.win.png'
        sc = subprocess.run(['screencapture', '-x', '-o', '-l', str(window_id), raw_win], stderr=subprocess.DEVNULL, timeout=20)
        if sc.returncode == 0 and os.path.exists(raw_win):
            try:
                crop_and_upscale_window_png_mac(raw_win, term_png, big_png)
                captured_by_wid = True
            finally:
                if os.path.exists(raw_win):
                    os.remove(raw_win)

    if not captured_by_wid:
        if not rect_tuple:
            raise RuntimeError(f'Window capture wid={window_id} failed and no fallback --rect available')
        x, y, w, h = rect_tuple
        subprocess.run(['screencapture', '-x', '-R', f'{x},{y},{w},{h}', term_png], check=True, timeout=20)
        tw, th = get_image_size_mac(term_png)
        up_w = max(tw * 2, 1800) if tw < 1600 else tw
        up_h = int(round(th * (up_w / float(tw))))
        subprocess.run(['sips', '-z', str(up_h), str(up_w), term_png, '--out', big_png], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)

    print(f'TERM_IMAGE={term_png}')
    print(f'TERM_UPSCALED={big_png}')


def load_secret_from_value(raw_secret, var_name='sec'):
    if not re.match(r'^[A-Za-z_][A-Za-z0-9_]*$', var_name):
        raise ValueError(f'Invalid PowerShell variable name: {var_name!r}')
    secret_bytes = raw_secret.encode('utf-8')
    if not secret_bytes or any(c in secret_bytes for c in (b'\r', b'\n', b'\x00')):
        raise ValueError('Missing or invalid single-line secret value')
    open_prompt_ps = (
        f'Set-PSReadLineOption -HistorySaveStyle SaveNothing -ErrorAction SilentlyContinue; '
        f"Clear-Host; $global:{var_name} = Read-Host -AsSecureString 'InputSecret'"
    ).encode('ascii')
    open_wrapper, _ = build_ps_wrapper(open_prompt_ps)
    return open_wrapper.encode('utf-8'), secret_bytes


def load_secret_from_env(env_var, var_name='sec'):
    raw = os.environ.get(env_var, '')
    try:
        return load_secret_from_value(raw, var_name=var_name)
    except ValueError as exc:
        raise ValueError(f'{exc} (env var {env_var})')


# ---------------- CLI Subcommands ----------------

def cmd_preflight(args):
    try:
        state = query_preflight_state()
    except Exception as exc:
        sys.stderr.write(f'{exc}\n')
        return 1

    print(f"HOST_OS={'windows' if IS_WINDOWS else ('macos' if IS_MAC else sys.platform)}")
    print(f"SCREEN_CAPTURE_ACCESS={str(state['screenCaptureAccess']).lower()}")
    if 'accessibilityAccess' in state:
        print(f"ACCESSIBILITY_ACCESS={str(state['accessibilityAccess']).lower()}")
    print(f"SCREEN_LOCKED={str(state['screenLocked']).lower()}")
    print(f"FRONTMOST_APP={state['frontmostApp']}")
    for w in state.get('windows', []):
        ax_info = ''
        if 'apInside' in w:
            ax_info = f" apInside={str(w['apInside']).lower()} subrole={w.get('subrole', '')}"
        print(
            f"TODESK_WIN wid={w.get('windowId',0)} z={w.get('zIndex',0)} layer={w['layer']} "
            f"pos={w['x']},{w['y']} size={w['width']}x{w['height']}{ax_info} title={w['title']}"
        )
    best = select_best_window(state.get('windows', []), title_substr=args.window_title)
    if best:
        geom = compute_safe_geometry(best)
        wid_flag = f"--window-id {geom['window_id']} " if geom['window_id'] > 0 else ''
        print(
            f"RECOMMENDED_TARGET title={best['title']!r} "
            f"{wid_flag}--click-x {geom['click_x']} --click-y {geom['click_y']} --rect {geom['rect_str']}"
        )
    else:
        print('RECOMMENDED_TARGET=NONE (open a ToDesk Remote Terminal window first)')

    if args.preview:
        if IS_WINDOWS:
            sw = ctypes.windll.user32.GetSystemMetrics(0)
            sh = ctypes.windll.user32.GetSystemMetrics(1)
            _win_capture_rect((0, 0, max(800, sw), max(600, sh)), args.preview, args.preview)
        else:
            raw_tmp = args.preview + '.raw.png'
            sc = subprocess.run(['screencapture', '-x', raw_tmp], timeout=20)
            if sc.returncode != 0:
                print('PREVIEW_CAPTURE_FAILED (ensure command runs outside sandbox and Screen Recording is granted)', file=sys.stderr)
                return 1
            try:
                subprocess.run(['sips', '-Z', '1280', raw_tmp, '--out', args.preview], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
            finally:
                if os.path.exists(raw_tmp):
                    os.remove(raw_tmp)
        print(f'PREVIEW_SAVED={args.preview}')
    return 0


def cmd_qrun_setup(args):
    qrun_cmd = get_qrun_command()
    copied = False
    if args.copy:
        try:
            with desktop_ops_lock(owner='his-remote-ops'):
                set_clipboard_text(qrun_cmd)
        except DesktopOpsLockTimeoutError as exc:
            sys.stderr.write(f'{exc}\n')
            return 2
        copied = True
    if args.json:
        print(json.dumps({
            'buttonName': 'QRUN',
            'position': 'bottom-bar slot #1 (default offset --btn-x 62 --btn-y 16)',
            'command': qrun_cmd,
            'copied': copied,
        }, ensure_ascii=False, indent=2))
        return 0
    print('在 ToDesk 远程终端底栏第 1 个位置新建快捷命令按钮，名称填 QRUN，命令如下：\n')
    print(qrun_cmd)
    if copied:
        print('\n（已复制到本机剪贴板，可直接粘贴到 ToDesk 快捷命令框；若有“自动回车/立即执行”请勾选。）')
    return 0


def cmd_run_ps(args):
    lint = subprocess.run(
        [sys.executable, '-I', '-X', 'utf8', PSCHECK_PATH, args.script],
        capture_output=True,
        encoding='utf-8',
        errors='replace',
        timeout=20,
    )
    sys.stdout.write(lint.stdout)
    if lint.returncode != 0:
        sys.stderr.write('ABORTED: pscheck.py failed; nothing was sent to ToDesk.\n')
        return 3

    with open(args.script, 'rb') as f:
        payload = f.read()

    if getattr(args, 'utf8_native', False):
        payload = prepend_utf8_native(payload.decode('utf-8')).encode('utf-8')

    transport = getattr(args, 'transport', 'ocr')
    req_backend = str(getattr(args, 'backend', 'auto') or 'auto').strip().lower()
    has_secret = bool(args.secret_env)

    secret_val = None
    if has_secret:
        if transport == 'qrun':
            sys.stderr.write(
                'SECRET_QRUN_FORBIDDEN: --secret-env cannot be used with --transport qrun; '
                'use --transport clipboard or ocr (console Read-Host -AsSecureString).\n'
            )
            return 2
        try:
            load_secret_from_env(args.secret_env, args.secret_var)
        except ValueError as exc:
            sys.stderr.write(f'{exc}\n')
            return 2
        secret_val = os.environ.get(args.secret_env, '')

    route = resolve_backend_route(
        transport=transport,
        backend=req_backend,
        is_fetch_file=False,
        has_secret=has_secret,
    )
    if not route.get('ok'):
        err_msg = (route.get('error') or {}).get('error', 'Unsupported backend/transport combination')
        sys.stderr.write(_redact_cli_text(err_msg, secret_val) + '\n')
        return 2

    if transport in ('clipboard', 'qrun'):
        if transport == 'qrun' and route['effective_backend'] == 'cua_background':
            try:
                pre_best, _pre_geom, _pre_state = resolve_target_window(
                    window_title=args.window_title,
                    window_id=args.window_id,
                )
                target_wid = int(pre_best['windowId'])
                with window_lock(target_wid, owner='his-remote-ops'):
                    verified_win, _v_geom, _v_state = resolve_target_window(
                        window_title=args.window_title,
                        window_id=target_wid,
                    )
                    target_pid = int(verified_win.get('pid', 0) or 0)
                    session_id = f'his_td_w{target_wid}_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(2)}'
                    try:
                        with desktop_ops_lock(owner='his-remote-ops'):
                            deliv = cua_background_deliver_qrun(
                                pid=target_pid,
                                window_id=target_wid,
                                command=payload.decode('utf-8'),
                                token=secrets.token_hex(6),
                                session_id=session_id,
                                shell='pwsh',
                                max_chars=args.max_chars,
                                utf8_native=getattr(args, 'utf8_native', False),
                                also_print=True,
                                btn_x=args.btn_x,
                                btn_y=args.btn_y,
                                sync_delay=args.sync_delay,
                            )
                        if not deliv.get('ok'):
                            sys.stderr.write(_redact_cli_text(deliv.get('error', 'bg qrun failed'), secret_val) + '\n')
                            return 2
                        if args.wait_ms > 0:
                            time.sleep(args.wait_ms / 1000.0)
                        term_png = f'{args.output_prefix}_term.png'
                        big_png = f'{args.output_prefix}_term_big.png'
                        cua_background_capture_png(target_pid, target_wid, session_id, term_png, big_png)
                        print(f'BACKEND_USED=cua_background WINDOW_ID={target_wid}')
                        print(f'TERM_IMAGE={term_png}')
                        print(f'TERM_UPSCALED={big_png}')
                        return 0
                    finally:
                        cua_end_session(session_id, timeout_sec=3.0)
            except (WindowLockTimeoutError, DesktopOpsLockTimeoutError, Exception) as exc:
                sys.stderr.write(_redact_cli_text(f'{type(exc).__name__}: {exc}', secret_val) + '\n')
                return 2

        try:
            res = execute_clipboard_channel(
                command=payload.decode('utf-8'),
                mode=transport,
                shell='pwsh',
                secret_value=secret_val,
                secret_var=args.secret_var,
                window_title=args.window_title,
                window_id=args.window_id,
                timeout_sec=max(args.timeout, args.wait_ms / 1000.0),
                max_chars=args.max_chars,
                utf8_native=getattr(args, 'utf8_native', False),
                btn_x=args.btn_x,
                btn_y=args.btn_y,
                sync_delay=args.sync_delay,
                activate=args.activate,
            )
        except Exception as exc:
            sys.stderr.write(_redact_cli_text(f'{type(exc).__name__}: {exc}', secret_val) + '\n')
            return 2
        if not res.get('ok'):
            sys.stderr.write(_redact_cli_text(res.get('error', 'clipboard execution failed'), secret_val) + '\n')
            return 2
        if res.get('output'):
            print(_redact_cli_text(res['output'], secret_val))
        return int(res.get('exitCode', 0))

    # transport == 'ocr': resolve target window BEFORE acquiring window_lock(wid) -> desktop_ops_lock
    manual_geom_only = (
        not getattr(args, 'auto_window', False)
        and getattr(args, 'window_id', None) is None
        and not getattr(args, 'window_title', None)
    )
    pre_wid = None
    if not manual_geom_only:
        try:
            pre_best, _pre_geom, _pre_state = resolve_target_window(
                window_title=args.window_title,
                window_id=args.window_id,
            )
            pre_wid = int(pre_best.get('windowId', 0) or 0)
        except Exception as exc:
            sys.stderr.write(_redact_cli_text(f'{exc}\n', secret_val))
            return 2

    def _run_foreground_ocr(target_wid_override=None):
        steps = []
        if secret_val:
            open_cmd, sec_bytes = load_secret_from_value(secret_val, args.secret_var)
            steps.append((open_cmd, 1350))
            steps.append((sec_bytes, 700))
        with desktop_ops_lock(owner='his-remote-ops'):
            if target_wid_override is not None:
                v_win, v_geom, _ = resolve_target_window(window_title=args.window_title, window_id=target_wid_override)
                click_x = args.click_x if args.click_x is not None else v_geom['click_x']
                click_y = args.click_y if args.click_y is not None else v_geom['click_y']
                rect_tuple = parse_rect(args.rect) if args.rect else v_geom['rect']
                window_id = int(v_geom['window_id'])
                print(
                    f"AUTO_WINDOW_SELECTED wid={window_id} title={v_win.get('title','')!r} "
                    f"click={click_x},{click_y} rect={v_geom['rect_str']}"
                )
            else:
                click_x, click_y, rect_tuple, window_id = resolve_target_geometry(args, need_click=True, need_rect=True)

            wrapper_cmd, digest = build_ps_wrapper(payload)
            steps.append((wrapper_cmd.encode('utf-8'), args.wait_ms))

            prev_app = get_frontmost_app() if args.activate else ''
            try:
                rc, still_front = paste_and_enter_sequence(
                    steps,
                    click_x,
                    click_y,
                    window_id,
                    args.activate,
                    restore_clipboard=True,
                    restore_cursor=True,
                    restore_focus=False,
                )
                if rc != 0:
                    return rc

                if args.secret_env:
                    print(f'SECRET_INJECTED_FROM_ENV={args.secret_env} target_var=$global:{args.secret_var}')
                print(f'SCRIPT_SHA256={digest} WRAPPER_CHARS={len(wrapper_cmd)} BACKEND_USED=foreground')
                if not still_front:
                    print(
                        'WARN_FOCUS_LOST_DURING_WAIT=true (User or another app took focus during wait! '
                        'Execution outcome is UNKNOWN — do NOT blindly resend mutations or logins.)',
                        file=sys.stderr,
                    )

                term_png = f'{args.output_prefix}_term.png'
                big_png = f'{args.output_prefix}_term_big.png'
                capture_terminal_output(rect_tuple, window_id, term_png, big_png)
                return 0
            finally:
                if prev_app:
                    restore_frontmost_app(prev_app)

    if pre_wid is None:
        try:
            return _run_foreground_ocr(target_wid_override=None)
        except (DesktopOpsLockTimeoutError, Exception) as exc:
            sys.stderr.write(_redact_cli_text(f'{exc}\n', secret_val))
            return 2

    try:
        with window_lock(pre_wid, owner='his-remote-ops'):
            verified_win, _v_geom, _v_state = resolve_target_window(
                window_title=args.window_title,
                window_id=pre_wid,
            )
            target_pid = int(verified_win.get('pid', 0) or 0)

            if route['effective_backend'] == 'cua_background' and target_pid > 0:
                session_id = f'his_td_w{pre_wid}_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(2)}'
                try:
                    with desktop_ops_lock(owner='his-remote-ops'):
                        deliv = cua_background_deliver(
                            pid=target_pid,
                            window_id=pre_wid,
                            ps1_content=payload.decode('utf-8'),
                            session_id=session_id,
                            secret_value=secret_val,
                            secret_var=args.secret_var,
                            utf8_native=False,  # already prepended to payload if requested
                            secrets_to_scrub=[secret_val] if secret_val else None,
                        )
                    if not deliv.get('ok'):
                        if deliv.get('pre_return_refusal') and not deliv.get('return_dispatched') and req_backend == 'auto':
                            return _run_foreground_ocr(target_wid_override=pre_wid)
                        if not deliv.get('return_dispatched'):
                            sys.stderr.write(_redact_cli_text(deliv.get('error', 'cua_background failed'), secret_val) + '\n')
                            return 2
                        sys.stderr.write(
                            _redact_cli_text(
                                f"WARN_BACKGROUND_UNVERIFIABLE={deliv.get('error', 'unverifiable')}\n",
                                secret_val,
                            )
                        )

                    # desktop_ops_lock released BEFORE waiting & background capture!
                    if args.wait_ms > 0:
                        time.sleep(args.wait_ms / 1000.0)
                    if args.secret_env:
                        print(f'SECRET_INJECTED_FROM_ENV={args.secret_env} target_var=$global:{args.secret_var}')
                    print(f"BACKEND_USED=cua_background WINDOW_ID={pre_wid} DELIVERY={deliv.get('delivery_method')}")
                    term_png = f'{args.output_prefix}_term.png'
                    big_png = f'{args.output_prefix}_term_big.png'
                    cua_background_capture_png(
                        target_pid,
                        pre_wid,
                        session_id,
                        term_png,
                        big_png,
                        secrets_to_scrub=[secret_val] if secret_val else None,
                    )
                    print(f'TERM_IMAGE={term_png}')
                    print(f'TERM_UPSCALED={big_png}')
                    return 0
                finally:
                    cua_end_session(session_id, timeout_sec=3.0)

            return _run_foreground_ocr(target_wid_override=pre_wid)
    except (WindowLockTimeoutError, DesktopOpsLockTimeoutError, Exception) as exc:
        sys.stderr.write(_redact_cli_text(f'{exc}\n', secret_val))
        return 2


def cmd_run_clip(args):
    cmd_text = sys.stdin.read() if args.stdin else (args.command or '')
    if not cmd_text.strip():
        sys.stderr.write('Provide a command argument or pass --stdin.\n')
        return 2
    req_backend = str(getattr(args, 'backend', 'auto') or 'auto').strip().lower()
    route = resolve_backend_route(transport=args.mode, backend=req_backend, is_fetch_file=False, has_secret=False)
    if not route.get('ok'):
        sys.stderr.write(f"[todesk_exec] ERROR: {(route.get('error') or {}).get('error')}\n")
        return 2
    if args.mode == 'qrun' and route['effective_backend'] == 'cua_background':
        try:
            pre_best, _pre_geom, _pre_state = resolve_target_window(
                window_title=args.window_title,
                window_id=args.window_id,
            )
            target_wid = int(pre_best['windowId'])
            with window_lock(target_wid, owner='his-remote-ops'):
                v_win, _, _ = resolve_target_window(window_title=args.window_title, window_id=target_wid)
                target_pid = int(v_win.get('pid', 0) or 0)
                session_id = f'his_td_w{target_wid}_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(2)}'
                try:
                    with desktop_ops_lock(owner='his-remote-ops'):
                        deliv = cua_background_deliver_qrun(
                            pid=target_pid,
                            window_id=target_wid,
                            command=cmd_text,
                            token=secrets.token_hex(6),
                            session_id=session_id,
                            shell=args.shell,
                            max_chars=args.max_chars,
                            utf8_native=args.utf8_native,
                            also_print=True,
                            btn_x=args.btn_x,
                            btn_y=args.btn_y,
                            sync_delay=args.sync_delay,
                        )
                    if not deliv.get('ok'):
                        sys.stderr.write(f"[todesk_exec] ERROR: {deliv.get('error')}\n")
                        return 2
                    print(f'BG_QRUN_DISPATCHED wid={target_wid}')
                    return 0
                finally:
                    cua_end_session(session_id, timeout_sec=3.0)
        except (WindowLockTimeoutError, DesktopOpsLockTimeoutError, Exception) as exc:
            sys.stderr.write(f'[todesk_exec] ERROR: {exc}\n')
            return 2

    try:
        res = execute_clipboard_channel(
            command=cmd_text,
            mode=args.mode,
            shell=args.shell,
            window_title=args.window_title,
            window_id=args.window_id,
            timeout_sec=args.timeout,
            max_chars=args.max_chars,
            utf8_native=args.utf8_native,
            btn_x=args.btn_x,
            btn_y=args.btn_y,
            sync_delay=args.sync_delay,
            activate=True,
            restore_focus=not args.no_restore_focus,
            restore_clipboard=not args.keep_clipboard,
        )
    except (WindowLockTimeoutError, DesktopOpsLockTimeoutError, Exception) as exc:
        sys.stderr.write(f'[todesk_exec] ERROR: {exc}\n')
        return 2
    if not res.get('ok'):
        sys.stderr.write(f"[todesk_exec] ERROR: {res.get('error')}\n")
        return 2
    if res.get('output'):
        print(res['output'])
    return int(res.get('exitCode', 0))


def cmd_capture(args):
    req_backend = str(getattr(args, 'backend', 'auto') or 'auto').strip().lower()
    target_pid = 0
    try:
        _, _, rect_tuple, window_id = resolve_target_geometry(args, need_click=False, need_rect=True)
        if window_id and IS_MAC and req_backend in ('auto', 'cua_background'):
            try:
                best_w, _, _ = resolve_target_window(window_title=args.window_title, window_id=window_id)
                target_pid = int(best_w.get('pid', 0) or 0)
            except Exception:
                target_pid = 0
    except Exception as exc:
        sys.stderr.write(f'{exc}\n')
        return 2

    if args.wait_ms > 0:
        time.sleep(args.wait_ms / 1000.0)
    try:
        state = query_preflight_state()
        print(f"SCREEN_LOCKED={str(state['screenLocked']).lower()}")
        print(f"FRONTMOST_APP={state['frontmostApp']}")
    except Exception:
        pass
    term_png = f'{args.output_prefix}_term.png'
    big_png = f'{args.output_prefix}_term_big.png'
    if req_backend == 'cua_background' and target_pid > 0 and window_id > 0:
        session_id = f'his_td_cap_w{window_id}_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(2)}'
        try:
            cua_background_capture_png(target_pid, window_id, session_id, term_png, big_png)
            print(f'TERM_IMAGE={term_png}')
            print(f'TERM_UPSCALED={big_png}')
            return 0
        finally:
            cua_end_session(session_id, timeout_sec=3.0)
    capture_terminal_output(rect_tuple, window_id, term_png, big_png)
    return 0


def cmd_paste_secret(args):
    raw = os.environ.get(args.env_var, '')
    payload = raw.encode('utf-8')
    if not payload or any(c in payload for c in (b'\r', b'\n', b'\x00')):
        sys.stderr.write(f'Missing or invalid single-line secret in env var {args.env_var}\n')
        return 2

    manual_geom_only = (
        not getattr(args, 'auto_window', False)
        and getattr(args, 'window_id', None) is None
        and not getattr(args, 'window_title', None)
    )
    pre_wid = None
    if not manual_geom_only:
        try:
            pre_best, _, _ = resolve_target_window(window_title=args.window_title, window_id=args.window_id)
            pre_wid = int(pre_best.get('windowId', 0) or 0)
        except Exception as exc:
            sys.stderr.write(f'{exc}\n')
            return 2

    def _do_paste():
        with desktop_ops_lock(owner='his-remote-ops'):
            if pre_wid is not None:
                _v_win, v_geom, _ = resolve_target_window(window_title=args.window_title, window_id=pre_wid)
                click_x = args.click_x if args.click_x is not None else v_geom['click_x']
                click_y = args.click_y if args.click_y is not None else v_geom['click_y']
                wid = int(v_geom['window_id'])
            else:
                click_x, click_y, _, wid = resolve_target_geometry(args, need_click=True, need_rect=False)

            return paste_and_enter_sequence(
                [(payload, args.wait_ms)],
                click_x,
                click_y,
                wid,
                args.activate,
                restore_clipboard=True,
                restore_cursor=True,
                restore_focus=args.activate,
            )

    try:
        if pre_wid is not None:
            with window_lock(pre_wid, owner='his-remote-ops'):
                rc, still_front = _do_paste()
        else:
            rc, still_front = _do_paste()
    except (WindowLockTimeoutError, DesktopOpsLockTimeoutError, Exception) as exc:
        sys.stderr.write(f'{exc}\n')
        return 2
    if rc != 0:
        return rc
    print(f'SECRET_SUBMITTED_FROM_ENV={args.env_var} STILL_FRONTMOST={still_front}')
    return 0


def cmd_selftest(args):
    tpl_dir = os.path.join(os.path.dirname(SCRIPT_DIR), 'templates')
    tpl_files = sorted(
        os.path.join(tpl_dir, f) for f in os.listdir(tpl_dir) if f.endswith('.ps1')
    )
    r1 = subprocess.run([sys.executable, '-I', PSCHECK_PATH, '--selftest'], capture_output=True, text=True, timeout=20)
    if r1.returncode != 0:
        raise AssertionError(f'pscheck --selftest failed: {r1.stdout} {r1.stderr}')
    r2 = subprocess.run([sys.executable, '-I', PSCHECK_PATH, *tpl_files], capture_output=True, text=True, timeout=20)
    if r2.returncode != 0:
        raise AssertionError(f'pscheck templates failed: {r2.stdout} {r2.stderr}')

    mock_windows_standalone = [
        {'windowId': 10, 'pid': 700, 'owner': 'ToDesk', 'isOnScreen': True, 'zIndex': 0, 'layer': 0, 'x': 1065, 'y': 225, 'width': 900, 'height': 568, 'title': 'ToDesk'},
        {'windowId': 11, 'pid': 700, 'owner': 'ToDesk', 'isOnScreen': True, 'zIndex': 1, 'layer': 0, 'x': 1083, 'y': 60, 'width': 866, 'height': 832, 'title': 'Windows-R0X0W6'},
        {'windowId': 12, 'pid': 700, 'owner': 'ToDesk', 'isOnScreen': True, 'zIndex': 2, 'layer': 0, 'x': 1190, 'y': 475, 'width': 640, 'height': 522, 'title': '[现场]的终端'},
    ]
    best1 = select_best_window(mock_windows_standalone)
    assert best1 and best1['windowId'] == 11 and best1['title'] == 'Windows-R0X0W6', f'Expected legal terminal window, got {best1}'
    assert select_best_window([mock_windows_standalone[0], mock_windows_standalone[2]]) is None, 'Launcher & companion windows must never be selected'

    mock_windows_paired = [
        {'windowId': 12997, 'pid': 701, 'owner': 'ToDesk', 'isOnScreen': True, 'zIndex': 0, 'layer': 0, 'x': 979, 'y': 66, 'width': 941, 'height': 894, 'title': '医院A'},
        {'windowId': 12980, 'pid': 701, 'owner': 'ToDesk', 'isOnScreen': True, 'zIndex': 1, 'layer': 0, 'x': 1151, 'y': 758, 'width': 900, 'height': 568, 'title': 'ToDesk'},
        {'windowId': 12994, 'pid': 701, 'owner': 'ToDesk', 'isOnScreen': True, 'zIndex': 2, 'layer': 0, 'x': 1242, 'y': 554, 'width': 640, 'height': 522, 'title': '[医院A]的终端'},
    ]
    best2 = select_best_window(mock_windows_paired)
    assert best2 and best2['windowId'] == 12997 and best2['title'] == '医院A', f'Expected opened tab window 医院A, got {best2}'

    # Fail-Closed verification on explicit window_id / window_title (no silent fallback)
    for bad_kwargs in (
        {'window_id': 12980},
        {'window_id': 12994},
        {'window_id': 999999},
        {'window_title': '不存在医院'},
    ):
        failed = False
        try:
            resolve_target_window_from_list(mock_windows_paired, **bad_kwargs)
        except RuntimeError:
            failed = True
        assert failed, f'Expected Fail-Closed rejection for {bad_kwargs}'

    # AXActivationPoint discrimination: Remote Desktop GUI (apInside=False) vs real Terminal (apInside=True)
    mock_windows_ax = [
        {'windowId': 2001, 'pid': 702, 'owner': 'ToDesk', 'isOnScreen': True, 'zIndex': 0, 'layer': 0, 'x': 0, 'y': 25, 'width': 1440, 'height': 900, 'title': '医院B', 'subrole': 'AXStandardWindow', 'minimized': False, 'apInside': False},
        {'windowId': 2002, 'pid': 702, 'owner': 'ToDesk', 'isOnScreen': True, 'zIndex': 1, 'layer': 0, 'x': 300, 'y': 120, 'width': 860, 'height': 620, 'title': '医院B', 'subrole': 'AXStandardWindow', 'minimized': False, 'apInside': True},
        {'windowId': 2003, 'pid': 702, 'owner': 'ToDesk', 'isOnScreen': True, 'zIndex': 2, 'layer': 0, 'x': 500, 'y': 400, 'width': 640, 'height': 520, 'title': '[医院B]的终端', 'subrole': 'AXStandardWindow', 'minimized': False, 'apInside': True},
    ]
    best_ax = select_best_window(mock_windows_ax)
    assert best_ax and best_ax['windowId'] == 2002, f'Expected AX-verified terminal 2002, got {best_ax}'
    assert [w['windowId'] for w in list_legal_terminal_windows(mock_windows_ax)] == [2002]

    # Coordinate scaling (1x and 2x Retina) & direct-type guard
    assert scale_window_point_to_screenshot_px(440, 315, 880, 630, 1760, 1260) == (880, 630)
    assert should_use_bg_direct_type("Write-Output 'OK'") is True
    assert should_use_bg_direct_type("Write-Output 'OK'", secret_value='pw') is False
    assert should_use_bg_direct_type("a\nb") is False
    assert should_use_bg_direct_type('x' * 321) is False

    # Routing contract checks
    r_clip_auto = resolve_backend_route(transport='clipboard', backend='auto')
    assert r_clip_auto['ok'] and r_clip_auto['effective_backend'] == 'foreground'
    r_clip_bg = resolve_backend_route(transport='clipboard', backend='cua_background')
    assert not r_clip_bg['ok'] and 'BACKEND_TRANSPORT_INCOMPATIBLE' in r_clip_bg['error']['error']
    r_qrun_auto = resolve_backend_route(transport='qrun', backend='auto')
    assert r_qrun_auto['ok'] and r_qrun_auto['effective_backend'] == 'foreground'

    # Window lock reentrancy + strict total order check
    with tempfile.TemporaryDirectory() as lock_td:
        with window_lock(1771, lock_dir=lock_td):
            with window_lock(1771, lock_dir=lock_td):
                assert is_window_lock_held_by_current_thread(1771, lock_dir=lock_td)
        assert os.path.exists(get_window_lock_path(1771, lock_dir=lock_td)), 'window_lock must never unlink lock file'

    geom = compute_safe_geometry(best2)
    rx, ry, rw, rh = parse_rect(geom['rect_str'])
    assert rx > best2['x'] and ry >= best2['y'] + 30
    assert (ry + rh) <= (best2['y'] + best2['height'] - 40), 'Must strip 42px bottom quick-command bar'
    assert rx < geom['click_x'] < rx + rw and ry < geom['click_y'] < ry + rh

    # QRUN command & #TDEXEC: roundtrip + clipboard marker extraction
    qrun_cmd = get_qrun_command()
    assert qrun_cmd.startswith('powershell -NoProfile -NonInteractive -EncodedCommand ')
    qrun_decoded = base64.b64decode(qrun_cmd.split()[-1]).decode('utf-16-le')
    assert '#TDEXEC:' in qrun_decoded and 'Get-Clipboard -Raw' in qrun_decoded and 'Set-Clipboard' in qrun_decoded

    tok = 'a1b2c3d4e5f6'
    td_payload = build_tdexec_clipboard_payload("Write-Output 'HI'", tok, utf8_native=True)
    assert td_payload.startswith('#TDEXEC:')
    assert f'__TDB_{tok}__' not in td_payload, 'Encoded payload must not false-match raw marker'
    decoded_ps = decode_tdexec_payload(td_payload)
    assert '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8' in decoded_ps
    assert f'__TDB_{tok}__' in decoded_ps and f'__TDE_{tok}__' in decoded_ps

    found, rc_val, body = extract_clipboard_result(
        f'noise\n__TDB_{tok}__\n__TDX_{tok}__:0\nline1\n中文OK\n__TDE_{tok}__\ntail',
        tok,
    )
    assert found and rc_val == 0 and body == 'line1\n中文OK'

    w_small, d_small = build_ps_wrapper(b"Write-Output 'OK'\n")
    assert d_small in w_small and 'SCRIPT_HASH_MISMATCH' in w_small and 'DeflateStream' not in w_small
    big_payload = (b"Write-Output 'LINE_1234567890_ABCDEF'\n" * 120)
    w_big, d_big = build_ps_wrapper(big_payload)
    assert d_big in w_big and 'DeflateStream' in w_big and len(w_big) < len(big_payload)

    if os.path.isfile(BUILD_PG_PATH):
        with tempfile.TemporaryDirectory() as td:
            out_ps1 = os.path.join(td, 'pg_test.ps1')
            r_pg = subprocess.run(
                [sys.executable, '-I', BUILD_PG_PATH, '--host', '127.0.0.1', '--port', '5432', '--user', 'ro_user', '--dbname', 'df_his', '--sql', 'SELECT 1 AS ok', '--out', out_ps1],
                capture_output=True,
                text=True,
                timeout=20,
            )
            assert r_pg.returncode == 0, f'build_pg_probe failed: {r_pg.stdout} {r_pg.stderr}'
            r_chk = subprocess.run([sys.executable, '-I', PSCHECK_PATH, out_ps1], capture_output=True, text=True, timeout=20)
            assert r_chk.returncode == 0, f'pscheck on generated pg probe failed: {r_chk.stdout} {r_chk.stderr}'
            with open(out_ps1, 'rb') as f:
                pg_wrapped, _ = build_ps_wrapper(f.read())
            assert len(pg_wrapped) < 7900, f'PG probe wrapper exceeded ConPTY cap: {len(pg_wrapped)}'

    if os.path.isfile(ENV_RUNNER_PATH):
        r_env = subprocess.run([sys.executable, '-I', ENV_RUNNER_PATH, 'selftest'], capture_output=True, text=True, timeout=20)
        assert r_env.returncode == 0, f'hospital_env_runner selftest failed: {r_env.stdout} {r_env.stderr}'

    result = {
        'ok': True,
        'hostOs': 'windows' if IS_WINDOWS else ('macos' if IS_MAC else sys.platform),
        'templatesVerified': len(tpl_files),
        'standaloneSelected': best1['title'],
        'pairedSelected': best2['title'],
        'axSelectedWid': best_ax['windowId'],
        'deflateRatio': round(len(w_big) / float(len(big_payload)), 3),
    }
    if getattr(args, 'json', False):
        print(json.dumps(result, ensure_ascii=False))
    else:
        print(f'SELFTEST_OK {json.dumps(result, ensure_ascii=False)}')
    return 0


def build_parser():
    p = argparse.ArgumentParser(description='Cross-platform ToDesk remote PowerShell automation tool')
    sub = p.add_subparsers(dest='subcmd', required=True)

    pf = sub.add_parser('preflight', help='Check capture access, lock status, and ToDesk window bounds')
    pf.add_argument('--preview', help='Optional output PNG path for a downsampled full-screen layout check')
    pf.add_argument('--window-title', help='Optional substring to filter ToDesk window title')
    pf.set_defaults(func=cmd_preflight)

    qs = sub.add_parser('qrun-setup', help='Print (and optionally copy) the one-time ToDesk QRUN quick-button command')
    qs.add_argument('--copy', action='store_true', help='Copy the generated QRUN command to local clipboard')
    qs.add_argument('--json', action='store_true', help='Output JSON payload')
    qs.set_defaults(func=cmd_qrun_setup)

    rp = sub.add_parser('run-ps', help='Lint, Base64/Deflate+SHA256 wrap, execute .ps1 in ToDesk, and capture output')
    rp.add_argument('script', help='Path to local ASCII .ps1 file')
    rp.add_argument('output_prefix', help='Output prefix for <prefix>_term.png and <prefix>_term_big.png')
    rp.add_argument('--window-id', type=int, help='Target ToDesk window ID (CGWindowNumber on macOS / HWND on Windows)')
    rp.add_argument('--click-x', type=int, help='Safe X coordinate inside remote PowerShell window')
    rp.add_argument('--click-y', type=int, help='Safe Y coordinate inside remote PowerShell window')
    rp.add_argument('--rect', help='Fallback/explicit terminal crop rectangle x,y,w,h (no spaces)')
    rp.add_argument('--auto-window', action='store_true', help='Auto-select active ToDesk terminal window geometry & windowId')
    rp.add_argument('--window-title', help='Optional substring to filter ToDesk window title with --auto-window')
    rp.add_argument('--secret-env', help='Optional env var name to atomically inject into $global:<secret-var> before running script')
    rp.add_argument('--secret-var', default='sec', help='Global SecureString variable name when --secret-env is used (default: sec)')
    rp.add_argument('--wait-ms', type=int, default=5000, help='Milliseconds to wait after pressing Return before capture')
    rp.add_argument('--activate', action='store_true', help='Activate ToDesk before clicking (ONLY when user is not using the computer)')
    rp.add_argument('--transport', choices=['ocr', 'clipboard', 'qrun'], default='ocr', help='Execution return channel (default: ocr for CLI compatibility)')
    rp.add_argument('--backend', choices=['auto', 'cua_background', 'foreground'], default='auto', help='Delivery backend: auto, cua_background (macOS zero-focus), or foreground')
    rp.add_argument('--utf8-native', action='store_true', help='Force UTF-8 console/pipe encoding for native node/python/curl UTF-8 output')
    rp.add_argument('--timeout', type=float, default=30.0, help='Clipboard wait timeout seconds (for clipboard/qrun transport)')
    rp.add_argument('--max-chars', type=int, default=DEFAULT_MAX_CHARS, help='Max clipboard output chars (default: 200000)')
    rp.add_argument('--btn-x', type=float, default=DEFAULT_QRUN_BTN_X, help='QRUN button X offset from window left edge (default: 62)')
    rp.add_argument('--btn-y', type=float, default=DEFAULT_QRUN_BTN_Y, help='QRUN button Y offset from window bottom edge (default: 16)')
    rp.add_argument('--sync-delay', type=float, default=DEFAULT_QRUN_SYNC_DELAY, help='Clipboard sync delay seconds before clicking QRUN (default: 0.45)')
    rp.set_defaults(func=cmd_run_ps)

    rc_cmd = sub.add_parser('run-clip', help='Run a PowerShell or CMD command via lossless clipboard return (`clipboard` or macOS `qrun`)')
    rc_cmd.add_argument('command', nargs='?', help='Command text to run on remote Windows host (or pass --stdin)')
    rc_cmd.add_argument('--stdin', action='store_true', help='Read command text from stdin')
    rc_cmd.add_argument('-m', '--mode', choices=['clipboard', 'qrun'], default='clipboard', help='Trigger mode: clipboard (paste) or qrun (macOS QRUN button)')
    rc_cmd.add_argument('-s', '--shell', choices=['pwsh', 'cmd'], default='pwsh', help='Remote shell: pwsh (default) or cmd')
    rc_cmd.add_argument('-w', '--window-title', help='ToDesk terminal window title filter')
    rc_cmd.add_argument('--window-id', type=int, help='Explicit ToDesk window ID')
    rc_cmd.add_argument('--backend', choices=['auto', 'cua_background', 'foreground'], default='auto', help='Delivery backend: auto, cua_background, or foreground')
    rc_cmd.add_argument('--utf8-native', action='store_true', help='Force UTF-8 native process encoding on remote PowerShell')
    rc_cmd.add_argument('-t', '--timeout', type=float, default=30.0, help='Clipboard wait timeout in seconds (default: 30)')
    rc_cmd.add_argument('--max-chars', type=int, default=DEFAULT_MAX_CHARS, help='Max output chars returned via clipboard (default: 200000)')
    rc_cmd.add_argument('--btn-x', type=float, default=DEFAULT_QRUN_BTN_X, help='QRUN button X offset from window left edge (default: 62)')
    rc_cmd.add_argument('--btn-y', type=float, default=DEFAULT_QRUN_BTN_Y, help='QRUN button Y offset from window bottom edge (default: 16)')
    rc_cmd.add_argument('--sync-delay', type=float, default=DEFAULT_QRUN_SYNC_DELAY, help='Clipboard sync delay seconds before clicking QRUN (default: 0.45)')
    rc_cmd.add_argument('--no-restore-focus', action='store_true', help='Do not restore previous frontmost app after execution')
    rc_cmd.add_argument('--keep-clipboard', action='store_true', help='Do not restore previous local clipboard after execution')
    rc_cmd.set_defaults(func=cmd_run_clip)

    cp = sub.add_parser('capture', help='Passive read-only crop & upscale without clicking or pasting')
    cp.add_argument('output_prefix', help='Output prefix for <prefix>_term.png and <prefix>_term_big.png')
    cp.add_argument('--window-id', type=int, help='Target ToDesk window ID')
    cp.add_argument('--rect', help='Fallback/explicit terminal crop rectangle x,y,w,h (no spaces)')
    cp.add_argument('--auto-window', action='store_true', help='Auto-select active ToDesk terminal window')
    cp.add_argument('--window-title', help='Optional substring to filter ToDesk window title with --auto-window')
    cp.add_argument('--backend', choices=['auto', 'cua_background', 'foreground'], default='auto', help='Capture backend: auto, cua_background, or foreground')
    cp.add_argument('--wait-ms', type=int, default=0, help='Optional milliseconds to sleep before passive capture')
    cp.set_defaults(func=cmd_capture)

    ps = sub.add_parser('paste-secret', help='Paste secret from env var into active Read-Host -AsSecureString prompt')
    ps.add_argument('--env-var', required=True, help='Name of environment variable holding the secret')
    ps.add_argument('--window-id', type=int, help='Optional ToDesk window ID')
    ps.add_argument('--click-x', type=int, help='Safe X coordinate inside remote PowerShell window')
    ps.add_argument('--click-y', type=int, help='Safe Y coordinate inside remote PowerShell window')
    ps.add_argument('--auto-window', action='store_true', help='Auto-select active ToDesk terminal window click point')
    ps.add_argument('--window-title', help='Optional substring to filter ToDesk window title with --auto-window')
    ps.add_argument('--wait-ms', type=int, default=1500, help='Milliseconds to wait after pressing Return')
    ps.add_argument('--activate', action='store_true', help='Activate ToDesk before clicking')
    ps.set_defaults(func=cmd_paste_secret)

    st = sub.add_parser('selftest', help='Run offline self-tests across OSes')
    st.add_argument('--json', action='store_true', help='Output JSON summary')
    st.set_defaults(func=cmd_selftest)

    return p


if __name__ == '__main__':
    parser = build_parser()
    parsed = parser.parse_args()
    sys.exit(parsed.func(parsed))
