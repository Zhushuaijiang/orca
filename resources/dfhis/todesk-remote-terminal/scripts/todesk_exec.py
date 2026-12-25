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
sys.dont_write_bytecode = True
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
    return 65.0


def _get_window_lock_timeout_sec():
    raw = os.environ.get('HIS_TODESK_WIN_LOCK_TIMEOUT_SEC', '').strip()
    if raw:
        try:
            val = float(raw)
            if val > 0:
                return val
        except ValueError:
            pass
    return 90.0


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
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import native_ocr  # noqa: E402

PSCHECK_PATH = os.path.join(SCRIPT_DIR, 'pscheck.py')
BUILD_PG_PATH = os.path.join(SCRIPT_DIR, 'build_pg_probe.py')
ENV_RUNNER_PATH = os.path.join(SCRIPT_DIR, 'hospital_env_runner.py')

MANAGER_TITLE_RE = re.compile(r'^\[(.+)\]的终端$')

DEFAULT_MAX_CHARS = 200000
DEFAULT_QRUN_BTN_X = 62.0
DEFAULT_QRUN_BTN_Y = 16.0
DEFAULT_QRUN_SYNC_DELAY = 0.45

# Secret handshake, safe chunking, delivery verification & disconnect detection constants
OCR_SAFE_ALPHABET = 'CDEFHJKMNPRTUVWXY347'
CHUNK_TRIGGER_CHARS = 1200
CHUNK_DATA_CHARS = 700
CHUNK_DATA_MAX_CHARS = 760
CHUNK_FINAL_MAX_CHARS = 960
MAX_CHUNK_COUNT = 48
CHUNK_SETTLE_BG_SEC = 0.22
SECRET_HANDSHAKE_TIMEOUT_SEC = 6.0
SECRET_LOAD_TIMEOUT_SEC = 4.0
SECRET_HANDSHAKE_POLL_INTERVAL_SEC = 0.35
SECRET_STEP2_INITIAL_SETTLE_SEC = 0.40
WIN_HANDSHAKE_POLL_OCR_TIMEOUT_SEC = 3.0
DELIVERY_NO_EFFECT_RECHECK_SEC = 0.60
MAX_CLIPBOARD_TIMEOUT_CAP_SEC = 45.0

CLEAR_SCREEN_CMD_RE = re.compile(r'(?i)\b(?:Clear-Host|cls|clear)\b|\[Console\]::Clear')
DISCONNECT_MSG_RE = re.compile(
    r'(?:连接[已己巳]断[开幵]|(?:[已己巳])?断[开幵]连接|远程连接[已己巳]断[开幵]|'
    r'连接[已己巳]中断|网络[已己巳]断[开幵]|(?i:connection\s+(?:lost|closed|disconnected)))'
)
DISCONNECT_HDR_RE = re.compile(r'(?:安全提[示不]|连接提[示不]|断[开幵]提[示不]|ToDesk\s*提[示不])')
DISCONNECT_BTN_R1_RE = re.compile(r'^(?:确[定认]|重[新]?连[接]?|(?i:OK))$')
DISCONNECT_BTN_R2_RE = re.compile(r'^(?:确[定认]|重[新]?连[接]?)$')
LOG_LINE_PREFIX_RE = re.compile(r'^(?:\d{2}:\d{2}|INFO|WARN|ERROR|ERR|FATAL|DEBUG|TRACE|\[|PS\s|[A-Za-z]:\\)')
SYSTEM_OVERLAY_OWNERS = frozenset({
    'Window Server', 'Dock', 'Control Center', 'Notification Center', 'SystemUIServer',
})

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
var onScreenIds: Set<Int> = []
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
            onScreenIds.insert(wid)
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

var offScreenWindows: [[String: Any]] = []
let allOpts: CGWindowListOption = [.optionAll, .excludeDesktopElements]
if let allList = CGWindowListCopyWindowInfo(allOpts, kCGNullWindowID) as? [[String: Any]] {
    var ozIdx = 0
    for w in allList {
        let owner = w[kCGWindowOwnerName as String] as? String ?? ""
        if !owner.lowercased().contains("todesk") { continue }
        let wid = w[kCGWindowNumber as String] as? Int ?? 0
        if onScreenIds.contains(wid) { continue }
        let layer = w[kCGWindowLayer as String] as? Int ?? 0
        if layer != 0 { continue }
        let name = (w[kCGWindowName as String] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty { continue }
        let bounds = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
        let x = Int((bounds["X"] as? NSNumber)?.doubleValue ?? 0)
        let y = Int((bounds["Y"] as? NSNumber)?.doubleValue ?? 0)
        let width = Int((bounds["Width"] as? NSNumber)?.doubleValue ?? 0)
        let height = Int((bounds["Height"] as? NSNumber)?.doubleValue ?? 0)
        if width < 360 || height < 240 { continue }
        let ownerPid = w[kCGWindowOwnerPID as String] as? Int ?? 0
        offScreenWindows.append([
            "windowId": wid,
            "pid": ownerPid,
            "owner": owner,
            "isOnScreen": false,
            "zIndex": ozIdx,
            "layer": layer,
            "x": x,
            "y": y,
            "width": width,
            "height": height,
            "title": name
        ])
        ozIdx += 1
    }
}

let out: [String: Any] = [
    "screenCaptureAccess": screenAccess,
    "screenLocked": screenLocked,
    "frontmostApp": frontApp,
    "windows": windows,
    "offScreenWindows": offScreenWindows
]
if let data = try? JSONSerialization.data(withJSONObject: out, options: []),
   let text = String(data: data, encoding: .utf8) {
    print(text)
}
'''

OCCLUSION_CHECK_SWIFT = r'''import Cocoa
import CoreGraphics
import Foundation

guard CommandLine.arguments.count >= 4,
      let targetWid = Int(CommandLine.arguments[1]),
      let clickX = Double(CommandLine.arguments[2]),
      let clickY = Double(CommandLine.arguments[3]) else {
    fputs("Usage: occlusion_check <target_wid> <click_x> <click_y>\n", stderr)
    exit(2)
}

let overlayOwners: Set<String> = [
    "Window Server", "Dock", "Control Center", "Notification Center", "SystemUIServer"
]
let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
var foundTarget = false
var occluder: [String: Any]? = nil

if let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] {
    for w in list {
        let wid = w[kCGWindowNumber as String] as? Int ?? 0
        if wid == targetWid {
            foundTarget = true
            break
        }
        let layer = w[kCGWindowLayer as String] as? Int ?? 0
        if layer != 0 { continue }
        let alpha = (w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1.0
        if alpha <= 0.01 { continue }
        let bounds = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
        let x = (bounds["X"] as? NSNumber)?.doubleValue ?? 0.0
        let y = (bounds["Y"] as? NSNumber)?.doubleValue ?? 0.0
        let width = (bounds["Width"] as? NSNumber)?.doubleValue ?? 0.0
        let height = (bounds["Height"] as? NSNumber)?.doubleValue ?? 0.0
        if width <= 1.0 || height <= 1.0 { continue }
        let owner = w[kCGWindowOwnerName as String] as? String ?? ""
        let name = w[kCGWindowName as String] as? String ?? ""
        if overlayOwners.contains(owner) && (height <= 40.0 || alpha < 0.99 || name.isEmpty) {
            continue
        }
        if clickX >= x && clickX <= (x + width) && clickY >= y && clickY <= (y + height) {
            occluder = [
                "windowId": wid,
                "owner": owner,
                "title": name,
                "x": Int(x),
                "y": Int(y),
                "width": Int(width),
                "height": Int(height),
                "alpha": alpha
            ]
            foundTarget = true
            break
        }
    }
}

var out: [String: Any] = [
    "occluded": occluder != nil,
    "targetFound": foundTarget
]
if let occ = occluder {
    out["occluder"] = occ
}
if let data = try? JSONSerialization.data(withJSONObject: out, options: []),
   let text = String(data: data, encoding: .utf8) {
    print(text)
}
'''

EXEC_SWIFT_HELPER = r'''import Cocoa
import Foundation

guard CommandLine.arguments.count >= 6 else {
    fputs("Usage: paste_helper <do_click:0|1> <click_x> <click_y> <post_paste_ms> <wait_ms>\n", stderr)
    exit(2)
}

let doClick = CommandLine.arguments[1] == "1" || CommandLine.arguments[1] == "true"
let clickX = Double(CommandLine.arguments[2]) ?? 0.0
let clickY = Double(CommandLine.arguments[3]) ?? 0.0
let postPasteUsec = UInt32(max(40, Int(CommandLine.arguments[4]) ?? 300) * 1000)
let waitUsec = UInt32(max(0, Int(CommandLine.arguments[5]) ?? 0) * 1000)

func postKey(_ code: CGKeyCode, _ flags: CGEventFlags = []) {
    let s = CGEventSource(stateID: .combinedSessionState)
    let d = CGEvent(keyboardEventSource: s, virtualKey: code, keyDown: true)
    d?.flags = flags
    d?.post(tap: .cghidEventTap)
    usleep(40000)
    let u = CGEvent(keyboardEventSource: s, virtualKey: code, keyDown: false)
    u?.flags = flags
    u?.post(tap: .cghidEventTap)
    usleep(40000)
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
if doClick {
    let p = CGPoint(x: clickX, y: clickY)
    CGEvent(mouseEventSource: s, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(60000)
    CGEvent(mouseEventSource: s, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(220000)
} else {
    usleep(40000)
}

guard (NSWorkspace.shared.frontmostApplication?.localizedName ?? "").lowercased().contains("todesk") else {
    fputs("FOREGROUND_APP_MISMATCH_AFTER_CLICK\n", stderr)
    exit(3)
}

// Explicit Command key down/up prevents macOS ToDesk from dropping the modifier and typing literal 'v'
let cmdDown = CGEvent(keyboardEventSource: s, virtualKey: 55, keyDown: true)
cmdDown?.flags = .maskCommand
cmdDown?.post(tap: .cghidEventTap)
usleep(40000)
postKey(9, .maskCommand)
let cmdUp = CGEvent(keyboardEventSource: s, virtualKey: 55, keyDown: false)
cmdUp?.post(tap: .cghidEventTap)
usleep(postPasteUsec)

postKey(36)
if waitUsec > 0 {
    usleep(waitUsec)
}

let stillFront = (NSWorkspace.shared.frontmostApplication?.localizedName ?? "").lowercased().contains("todesk")
print("STILL_FRONTMOST_AFTER_WAIT=\(stillFront)")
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


def merge_ax_metadata(cg_windows, ax_windows, used_ax=None):
    """Enrich CGWindowList windows with macOS Accessibility metadata (subrole, minimized,
    AXActivationPoint inside-bounds check, AXMain) by matching title and closest frame.

    Accepts an optional shared `used_ax` set so on-screen and off-screen passes never
    consume the same AX window entry.
    """
    if not ax_windows:
        return [dict(w) for w in cg_windows]
    if used_ax is None:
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


def is_offscreen_terminal_window(w):
    """Strict eligibility filter for off-screen / minimized ToDesk Remote Terminal windows.

    Excludes non-ToDesk owners, non-zero layers, ghost/small (<360x240) windows, main launcher
    `ToDesk`, companion `[alias]的终端`, and Remote Desktop GUI windows (`apInside is False`).
    """
    if not isinstance(w, dict):
        return False
    owner = w.get('owner') if 'owner' in w else w.get('app_name')
    if owner is not None and 'todesk' not in str(owner).lower():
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
    is_on = w.get('isOnScreen', w.get('is_on_screen', False))
    is_min = bool(w.get('minimized', False))
    return (is_on is not True) or is_min


def list_offscreen_terminal_windows(offscreen_windows, on_screen_windows=None):
    """Return deduplicated off-screen or minimized ToDesk Remote Terminal windows."""
    on_ids = set()
    for w in (on_screen_windows or []):
        if isinstance(w, dict) and is_legal_terminal_window(w):
            wid = int(w.get('windowId', 0) or 0)
            if wid > 0:
                on_ids.add(wid)
    candidates = []
    # Also include minimized/not-on-screen entries that may appear in on_screen_windows list
    for src in (offscreen_windows or []), (on_screen_windows or []):
        for w in src:
            if not is_offscreen_terminal_window(w):
                continue
            wid = int(w.get('windowId', 0) or 0)
            if wid > 0 and wid in on_ids:
                continue
            candidates.append(w)
    seen = set()
    out = []
    for w in candidates:
        wid = int(w.get('windowId', 0) or 0)
        key = wid if wid > 0 else (str(w.get('title', '')), int(w.get('width', 0) or 0), int(w.get('height', 0) or 0))
        if key in seen:
            continue
        seen.add(key)
        is_min = bool(w.get('minimized', False))
        out.append({
            'windowId': wid,
            'pid': int(w.get('pid', 0) or 0),
            'title': str(w.get('title', '')).strip(),
            'width': int(w.get('width', 0) or 0),
            'height': int(w.get('height', 0) or 0),
            'minimized': is_min,
            'offScreenState': 'minimized' if is_min else 'other_space_or_hidden',
        })
    return out


def find_point_occluder(all_windows_front_to_back, target_wid, click_x, click_y):
    """Inspect global front-to-back windows and return the first interactive occluder covering `(click_x, click_y)`.

    Filters out non-zero layers, transparent (`alpha <= 0.01`), degenerate (`<= 1px`), and
    known transparent/menu-bar macOS system shell overlays to avoid false positives.
    """
    want_wid = int(target_wid or 0)
    cx = float(click_x)
    cy = float(click_y)
    for w in (all_windows_front_to_back or []):
        if not isinstance(w, dict):
            continue
        wid = int(w.get('windowId', 0) or 0)
        if want_wid > 0 and wid == want_wid:
            return None
        if int(w.get('layer', 0) or 0) != 0:
            continue
        alpha = float(w.get('alpha', 1.0) if w.get('alpha') is not None else 1.0)
        if alpha <= 0.01:
            continue
        width = float(w.get('width', 0) or 0)
        height = float(w.get('height', 0) or 0)
        if width <= 1.0 or height <= 1.0:
            continue
        owner = str(w.get('owner', '') or '')
        title = str(w.get('title', '') or '')
        if owner in SYSTEM_OVERLAY_OWNERS and (height <= 40.0 or alpha < 0.99 or not title.strip()):
            continue
        x = float(w.get('x', 0) or 0)
        y = float(w.get('y', 0) or 0)
        if x <= cx <= (x + width) and y <= cy <= (y + height):
            return {
                'windowId': wid,
                'owner': owner,
                'title': title,
                'x': int(round(x)),
                'y': int(round(y)),
                'width': int(round(width)),
                'height': int(round(height)),
                'alpha': alpha,
            }
    return None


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


def build_ps_delivery_units(
    payload_bytes,
    force_deflate=False,
    chunk_trigger=CHUNK_TRIGGER_CHARS,
    chunk_data_chars=CHUNK_DATA_CHARS,
):
    """Build single-shot or safe memory-chunked PowerShell delivery units with triple integrity checks.

    - Payloads whose single-line wrapper is `<= chunk_trigger` (default 1200) return 1 unit.
    - Longer payloads split Base64 into `chunk_data_chars` (default 700) chunks stored in
      `$global:__td_ck[i]` (each line <= 760 chars) plus a final unit verifying chunk count,
      concatenated Base64 length, and decompressed SHA-256 before `Invoke-Expression`, using pure
      `Remove-Variable` in `finally` (never `$__td_j=$null`) so `cred_cleanup.ps1` leaves zero rebound.
    """
    if isinstance(payload_bytes, str):
        payload_bytes = payload_bytes.encode('utf-8')
    digest = hashlib.sha256(payload_bytes).hexdigest()
    use_deflate = bool(force_deflate or len(payload_bytes) > 2048)

    if use_deflate:
        co = zlib.compressobj(9, zlib.DEFLATED, -15)
        raw_encoded_bytes = co.compress(payload_bytes) + co.flush()
    else:
        raw_encoded_bytes = payload_bytes
    b64_str = base64.b64encode(raw_encoded_bytes).decode('ascii')

    # Single-line fast path when below chunk threshold
    if len(b64_str) + (530 if use_deflate else 300) <= int(chunk_trigger):
        single_cmd, _ = build_ps_wrapper(payload_bytes, force_deflate=use_deflate)
        if len(single_cmd) <= int(chunk_trigger):
            return {
                'chunked': False,
                'units': [single_cmd],
                'data_chunks': 0,
                'unit_count': 1,
                'digest': digest,
                'b64_len': len(b64_str),
                'total_chars': len(single_cmd),
                'deflated': use_deflate,
            }

    step = max(200, int(chunk_data_chars))
    chunks = [b64_str[i:i + step] for i in range(0, len(b64_str), step)]
    n_chunks = len(chunks)
    if n_chunks < 1 or n_chunks > MAX_CHUNK_COUNT:
        raise ValueError(
            f'Chunked payload requires {n_chunks} chunks, exceeding hard cap MAX_CHUNK_COUNT={MAX_CHUNK_COUNT}'
        )

    units = []
    for idx, chunk in enumerate(chunks):
        if idx == 0:
            units.append(f"$global:__td_ck=@{{}};$global:__td_ck[0]='{chunk}'")
        else:
            units.append(f"$global:__td_ck[{idx}]='{chunk}'")

    if use_deflate:
        decode_part = (
            '$z=[Convert]::FromBase64String($__td_j);'
            '$mi=New-Object IO.MemoryStream(,$z);'
            '$ds=New-Object IO.Compression.DeflateStream($mi,[IO.Compression.CompressionMode]::Decompress);'
            '$mo=New-Object IO.MemoryStream;$ds.CopyTo($mo);$ds.Close();$b=$mo.ToArray();'
        )
    else:
        decode_part = '$b=[Convert]::FromBase64String($__td_j);'

    final_unit = (
        'try{'
        f"if($global:__td_ck.Count -ne {n_chunks}){{throw ('CHUNK_COUNT_MISMATCH:'+$global:__td_ck.Count+'/{n_chunks}')}};"
        f"$__td_j=(0..{n_chunks - 1}|ForEach-Object{{$global:__td_ck[$_]}})-join '';"
        f"if($__td_j.Length -ne {len(b64_str)}){{throw ('CHUNK_LEN_MISMATCH:'+$__td_j.Length+'/{len(b64_str)}')}};"
        f'{decode_part}'
        "$h=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-','').ToLower();"
        f"if($h -ne '{digest}'){{throw 'SCRIPT_HASH_MISMATCH'}};"
        '$s=[Text.Encoding]::UTF8.GetString($b);Invoke-Expression $s'
        '}finally{'
        'Remove-Variable -Scope Global -Name __td_ck,__td_j -Force -ErrorAction SilentlyContinue;'
        'Remove-Variable -Name __td_j,z,mi,ds,mo,b,h,s -Force -ErrorAction SilentlyContinue'
        '}'
    )
    units.append(final_unit)
    return {
        'chunked': True,
        'units': units,
        'data_chunks': n_chunks,
        'unit_count': len(units),
        'digest': digest,
        'b64_len': len(b64_str),
        'total_chars': sum(len(u) for u in units),
        'deflated': use_deflate,
    }


def generate_ocr_safe_nonce(length=8):
    """Generate a random ASCII nonce using only OCR-unambiguous characters."""
    return ''.join(secrets.choice(OCR_SAFE_ALPHABET) for _ in range(max(4, int(length))))


def _hash_norm_line(line):
    return hashlib.sha256(str(line).encode('utf-8')).hexdigest()[:12]


def compute_baseline_line_hashes(lines, max_lines=120):
    """Return zero-plaintext 12-hex SHA-256 digests for normalized baseline lines."""
    seq = list(lines or [])
    if len(seq) > max_lines:
        seq = seq[-max_lines:]
    return [_hash_norm_line(ln) for ln in seq]


def normalize_ocr_text_for_diff(text):
    """Normalize OCR text for before/after delivery comparison, ignoring blinking cursor artifacts."""
    if not text:
        return '', [], hashlib.sha256(b'').hexdigest()
    raw = str(text).replace('\r\n', '\n').replace('\r', '\n')
    raw = re.sub(r'(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])', '', raw)
    lines = []
    for ln in raw.splitlines():
        s = re.sub(r'[ \t]+', ' ', ln).strip()
        if s:
            lines.append(s)
    # Strip trailing standalone blinking-cursor glyph on the bottom prompt line only
    if lines:
        last = re.sub(r'(?:\s*[_\u2502\u258b\u2588\u258f|])+$', '', lines[-1]).strip()
        if last:
            lines[-1] = last
        else:
            lines.pop()
    norm = '\n'.join(lines)
    digest = hashlib.sha256(norm.encode('utf-8')).hexdigest()
    return norm, lines, digest


def detect_disconnect_dialog(ocr_text, ocr_boxes=None):
    """Detect ToDesk embedded '安全提示：连接已断开 / 确定' modal dialog with low false-positive guard.

    Combined rule: `(Rule 1 OR Rule 2) AND (not ocr_boxes or Rule 3)`.
      - Rule 1 (3-way modal co-occurrence): header + disconnect phrase + standalone button (`确定/确认/重连/OK`)
        within <= 6 OCR lines.
      - Rule 2 (headerless compact modal pair): short standalone disconnect line (<=16 chars, excluding
        timestamp/log/prompt prefixes) + standalone button (`确定/确认/重连`, excluding 2-letter `OK`) within 1..5 lines.
      - Rule 3 (spatial geometry confirmation when `ocr_boxes` provided): both message box and confirm button
        box sit within the central modal band (`0.12<=cx<=0.88`, `0.15<=cy<=0.88`) with button below/near message.
    """
    empty = {
        'detected': False,
        'matchedHeader': '',
        'matchedMessage': '',
        'matchedButton': '',
        'buttonBox': None,
        'confidence': 'none',
    }
    if not ocr_text:
        return empty

    norm_raw = re.sub(r'(?<=[\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])', '', str(ocr_text))
    lines = [re.sub(r'[ \t]+', ' ', ln).strip() for ln in norm_raw.splitlines() if ln.strip()]
    if not lines:
        return empty

    rule1_hit = None
    for idx, ln in enumerate(lines):
        if not DISCONNECT_MSG_RE.search(ln):
            continue
        win_start = max(0, idx - 5)
        win_end = min(len(lines), idx + 6)
        hdr_text = ''
        btn_text = ''
        for j in range(win_start, win_end):
            if not hdr_text and DISCONNECT_HDR_RE.search(lines[j]):
                hdr_text = lines[j]
            if j >= idx and not btn_text and DISCONNECT_BTN_R1_RE.match(lines[j]):
                btn_text = lines[j]
        if hdr_text and btn_text:
            rule1_hit = (hdr_text, ln, btn_text)
            break

    rule2_hit = None
    if rule1_hit is None:
        for idx, ln in enumerate(lines):
            if len(ln) > 16:
                continue
            if LOG_LINE_PREFIX_RE.match(ln):
                continue
            if not DISCONNECT_MSG_RE.search(ln):
                continue
            for j in range(idx + 1, min(len(lines), idx + 6)):
                if DISCONNECT_BTN_R2_RE.match(lines[j]):
                    rule2_hit = ('', ln, lines[j])
                    break
            if rule2_hit:
                break

    hit = rule1_hit or rule2_hit
    if hit is None:
        return empty

    matched_hdr, matched_msg, matched_btn = hit
    btn_re = DISCONNECT_BTN_R1_RE if rule1_hit is not None else DISCONNECT_BTN_R2_RE

    # Rule 3: spatial geometry verification whenever normalized `ocr_boxes` are provided
    button_box_out = None
    if ocr_boxes:
        msg_boxes = []
        btn_boxes = []
        for bx in ocr_boxes:
            if not isinstance(bx, dict):
                continue
            btxt = re.sub(r'(?<=[\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])', '', str(bx.get('text', '')).strip())
            btxt = re.sub(r'[ \t]+', ' ', btxt).strip()
            if not btxt:
                continue
            x = float(bx.get('x', 0.0))
            y = float(bx.get('y', 0.0))
            w = float(bx.get('w', 0.0))
            h = float(bx.get('h', 0.0))
            cx = x + w * 0.5
            cy = y + h * 0.5
            rec = {'text': btxt, 'x': x, 'y': y, 'w': w, 'h': h, 'cx': cx, 'cy': cy}
            if DISCONNECT_MSG_RE.search(btxt):
                msg_boxes.append(rec)
            if btn_re.match(btxt):
                btn_boxes.append(rec)

        best_pair = None
        best_score = -1e9
        for mb in msg_boxes:
            if not (0.12 <= mb['cx'] <= 0.88 and 0.15 <= mb['cy'] <= 0.88):
                continue
            for bb in btn_boxes:
                if not (0.12 <= bb['cx'] <= 0.88 and 0.15 <= bb['cy'] <= 0.88):
                    continue
                dy = bb['cy'] - mb['cy']
                dx = abs(bb['cx'] - mb['cx'])
                if -0.02 <= dy <= 0.35 and dx <= 0.35:
                    pref_bonus = 10.0 if re.match(r'^确[定认]$', bb['text']) else 0.0
                    score = pref_bonus - dx * 5.0 - abs(dy - 0.10) * 3.0
                    if score > best_score:
                        best_score = score
                        best_pair = (mb, bb)

        if best_pair is None:
            return empty
        _, chosen_btn = best_pair
        matched_btn = chosen_btn['text']
        button_box_out = {
            'x': round(chosen_btn['x'], 6),
            'y': round(chosen_btn['y'], 6),
            'w': round(chosen_btn['w'], 6),
            'h': round(chosen_btn['h'], 6),
            'cx': round(chosen_btn['cx'], 6),
            'cy': round(chosen_btn['cy'], 6),
        }

    return {
        'detected': True,
        'matchedHeader': matched_hdr,
        'matchedMessage': matched_msg,
        'matchedButton': matched_btn,
        'buttonBox': button_box_out,
        'confidence': 'high' if (rule1_hit is not None or button_box_out is not None) else 'medium',
    }


def evaluate_delivery_effect(
    baseline,
    post_ocr,
    run_tag=None,
    expected_tokens=None,
    expect_end_marker=False,
    command_text='',
    driver_unverifiable=False,
):
    """Mutually exclusive 3-priority delivery-effect verifier (eliminates false-positive ok:true).

    Priority 1: Disconnect dialog -> `disconnected`.
    Priority 2: Tagged / marker mode (`run_tag`, `expected_tokens`, or `expect_end_marker=True`) ->
      only explicit execution markers/errors yield `verified`; proven `pre==post` yields `no_effect`;
      any partial/unknown diff, OCR failure, or driver error yields `unverifiable` (never replay).
    Priority 3: Free untagged mode -> meaningful new output lines yield `verified`; `pre==post` on
      clear-screen commands (`Clear-Host`/`cls`/`clear`) yields `unverifiable` (never replay);
      other proven `pre==post` yields `no_effect`.
    """
    post_text = str((post_ocr or {}).get('text', '') or '')
    post_boxes = (post_ocr or {}).get('boxes')
    post_ok = bool((post_ocr or {}).get('ok', False))
    post_norm, post_lines, post_sha = normalize_ocr_text_for_diff(post_text)

    # Priority 1: Disconnect modal overrides everything
    disc = detect_disconnect_dialog(post_text, ocr_boxes=post_boxes)
    if disc.get('detected'):
        return {
            'effect_state': 'disconnected',
            'delivery_verified': False,
            'reason': 'session_disconnected',
            'disconnect': disc,
        }

    base = baseline if isinstance(baseline, dict) else {}
    pre_ok = bool(base.get('ocr_ok', False))
    pre_sha = str(base.get('sha256', '') or '')
    pre_lines = list(base.get('lines') or [])

    tokens = [str(t) for t in (expected_tokens or []) if str(t).strip()]
    tagged_mode = bool(run_tag or tokens or expect_end_marker)

    if tagged_mode:
        marker_hit = False
        if run_tag and (f'BEGIN {run_tag}' in post_text or f'END {run_tag}' in post_text):
            marker_hit = True
        if not marker_hit and tokens and any(tok in post_text for tok in tokens):
            marker_hit = True
        if not marker_hit and expect_end_marker and not run_tag:
            if re.search(r'\b(?:BEGIN|END)\s+\d{4,8}\b', post_text) or 'CLEANUP_OK' in post_text:
                marker_hit = True
        if not marker_hit and re.search(
            r'(?:\bERR\s+L\d+\b|SCRIPT_HASH_MISMATCH|CHUNK_COUNT_MISMATCH|CHUNK_LEN_MISMATCH)',
            post_text,
        ):
            marker_hit = True

        if marker_hit:
            return {
                'effect_state': 'verified',
                'delivery_verified': True,
                'reason': 'execution_marker_observed',
                'disconnect': disc,
            }

        if not driver_unverifiable and pre_ok and post_ok and pre_sha and post_sha == pre_sha:
            return {
                'effect_state': 'no_effect',
                'delivery_verified': False,
                'reason': 'screen_unchanged_no_marker',
                'disconnect': disc,
            }

        reason = (
            'driver_unverifiable'
            if driver_unverifiable
            else ('ocr_unavailable' if (not pre_ok or not post_ok) else 'partial_or_unmarked_change')
        )
        return {
            'effect_state': 'unverifiable',
            'delivery_verified': False,
            'reason': reason,
            'disconnect': disc,
        }

    # Priority 3: Free untagged command mode
    if not pre_ok or not post_ok:
        return {
            'effect_state': 'unverifiable',
            'delivery_verified': False,
            'reason': 'driver_unverifiable' if driver_unverifiable else 'ocr_unavailable',
            'disconnect': disc,
        }

    if post_sha == pre_sha:
        if CLEAR_SCREEN_CMD_RE.search(command_text or ''):
            return {
                'effect_state': 'unverifiable',
                'delivery_verified': False,
                'reason': 'clear_screen_indistinguishable',
                'disconnect': disc,
            }
        if driver_unverifiable:
            return {
                'effect_state': 'unverifiable',
                'delivery_verified': False,
                'reason': 'driver_unverifiable',
                'disconnect': disc,
            }
        return {
            'effect_state': 'no_effect',
            'delivery_verified': False,
            'reason': 'screen_unchanged',
            'disconnect': disc,
        }

    if driver_unverifiable:
        return {
            'effect_state': 'unverifiable',
            'delivery_verified': False,
            'reason': 'driver_unverifiable',
            'disconnect': disc,
        }

    pre_line_hashes = [str(h) for h in (base.get('line_hashes') or []) if str(h)]
    empty_sha = hashlib.sha256(b'').hexdigest()
    if pre_lines:
        pre_set = set(pre_lines)
        added_lines = [ln for ln in post_lines if ln not in pre_set]
        pre_line_count = len(pre_lines)
    elif pre_line_hashes:
        pre_hash_set = set(pre_line_hashes)
        added_lines = [ln for ln in post_lines if _hash_norm_line(ln) not in pre_hash_set]
        pre_line_count = int(base.get('line_count', len(pre_line_hashes)))
    elif base.get('line_count') == 0 or pre_sha == empty_sha:
        added_lines = list(post_lines)
        pre_line_count = 0
    else:
        return {
            'effect_state': 'unverifiable',
            'delivery_verified': False,
            'reason': 'baseline_lines_unavailable',
            'disconnect': disc,
        }

    cmd_clean = re.sub(r'\s+', ' ', (command_text or '').strip())
    # If ONLY a single prompt line changed and it merely contains un-submitted command text/prefix -> unverifiable
    if added_lines:
        only_partial_echo = False
        if len(added_lines) == 1 and cmd_clean and len(post_lines) == pre_line_count:
            cand_line = added_lines[0]
            m_prompt = re.match(r'^PS\s+[A-Za-z]:\\[^>]*>\s*(.+)$', cand_line)
            prompt_tail = m_prompt.group(1).strip() if m_prompt else ''
            if (
                cand_line.endswith(cmd_clean[:min(len(cmd_clean), 24)])
                or (len(cand_line) >= 2 and cmd_clean.startswith(cand_line))
                or (
                    prompt_tail
                    and (
                        (len(prompt_tail) >= 2 and cmd_clean.startswith(prompt_tail))
                        or prompt_tail.startswith(cmd_clean[:min(len(cmd_clean), 12)])
                        or prompt_tail.startswith(('$b=[Convert]::', '$z=[Convert]::', '$global:__td_ck', 'try{if($global:__td_ck'))
                    )
                )
            ):
                only_partial_echo = True
        if only_partial_echo:
            return {
                'effect_state': 'unverifiable',
                'delivery_verified': False,
                'reason': 'partial_command_echo_only',
                'disconnect': disc,
            }
        return {
            'effect_state': 'verified',
            'delivery_verified': True,
            'reason': 'new_output_observed',
            'disconnect': disc,
        }

    return {
        'effect_state': 'unverifiable',
        'delivery_verified': False,
        'reason': 'screen_changed_without_new_lines',
        'disconnect': disc,
    }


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

class _WIN_POINT(ctypes.Structure):
    _fields_ = [('x', ctypes.c_long), ('y', ctypes.c_long)]


class _WIN_RECT(ctypes.Structure):
    _fields_ = [
        ('left', ctypes.c_long),
        ('top', ctypes.c_long),
        ('right', ctypes.c_long),
        ('bottom', ctypes.c_long),
    ]


class _WIN_WINDOWPLACEMENT(ctypes.Structure):
    _fields_ = [
        ('length', ctypes.c_uint),
        ('flags', ctypes.c_uint),
        ('showCmd', ctypes.c_uint),
        ('ptMinPosition', _WIN_POINT),
        ('ptMaxPosition', _WIN_POINT),
        ('rcNormalPosition', _WIN_RECT),
    ]


def build_win_windowplacement():
    """Create a properly initialized Win32 WINDOWPLACEMENT with `length = ctypes.sizeof(...)`."""
    wp = _WIN_WINDOWPLACEMENT()
    wp.length = ctypes.sizeof(_WIN_WINDOWPLACEMENT)
    return wp


def _configure_win32_clipboard_api(user32, kernel32):
    """Declare 64-bit safe argtypes/restype for Win32 clipboard & global memory APIs."""
    user32.OpenClipboard.argtypes = [ctypes.c_void_p]
    user32.OpenClipboard.restype = ctypes.c_int
    user32.CloseClipboard.argtypes = []
    user32.CloseClipboard.restype = ctypes.c_int
    user32.EmptyClipboard.argtypes = []
    user32.EmptyClipboard.restype = ctypes.c_int
    user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
    user32.SetClipboardData.restype = ctypes.c_void_p
    user32.GetClipboardData.argtypes = [ctypes.c_uint]
    user32.GetClipboardData.restype = ctypes.c_void_p
    user32.IsClipboardFormatAvailable.argtypes = [ctypes.c_uint]
    user32.IsClipboardFormatAvailable.restype = ctypes.c_int

    kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
    kernel32.GlobalAlloc.restype = ctypes.c_void_p
    kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
    kernel32.GlobalUnlock.restype = ctypes.c_int
    kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
    kernel32.GlobalFree.restype = ctypes.c_void_p


def _win_set_clipboard_ctypes(payload_bytes, user32=None, kernel32=None, retries=10, retry_delay=0.025):
    """Zero-subprocess Win32 CF_UNICODETEXT clipboard write (<5ms, 64-bit safe, leak-free)."""
    CF_UNICODETEXT = 13
    GMEM_MOVEABLE_ZEROINIT = 0x0042
    u32 = user32 if user32 is not None else ctypes.windll.user32
    k32 = kernel32 if kernel32 is not None else ctypes.windll.kernel32
    _configure_win32_clipboard_api(u32, k32)

    opened = False
    for _ in range(max(1, int(retries))):
        if u32.OpenClipboard(None):
            opened = True
            break
        time.sleep(float(retry_delay))
    if not opened:
        raise OSError('Win32 OpenClipboard failed after retries')

    try:
        if not u32.EmptyClipboard():
            raise OSError('Win32 EmptyClipboard failed')
        if not payload_bytes:
            return
        text = payload_bytes.decode('utf-8', errors='replace') if isinstance(payload_bytes, (bytes, bytearray)) else str(payload_bytes)
        utf16_buf = text.encode('utf-16-le') + b'\x00\x00'
        hmem = k32.GlobalAlloc(GMEM_MOVEABLE_ZEROINIT, len(utf16_buf))
        if not hmem:
            raise OSError('Win32 GlobalAlloc failed')
        locked = False
        try:
            ptr = k32.GlobalLock(hmem)
            if not ptr:
                raise OSError('Win32 GlobalLock failed')
            locked = True
            ctypes.memmove(ptr, utf16_buf, len(utf16_buf))
            k32.GlobalUnlock(hmem)
            locked = False
            if not u32.SetClipboardData(CF_UNICODETEXT, hmem):
                raise OSError('Win32 SetClipboardData failed')
            hmem = None  # System owns handle upon SetClipboardData success
        finally:
            if locked and hmem:
                try:
                    k32.GlobalUnlock(hmem)
                except Exception:
                    pass
            if hmem:
                try:
                    k32.GlobalFree(hmem)
                except Exception:
                    pass
    finally:
        try:
            u32.CloseClipboard()
        except Exception:
            pass


def _win_get_clipboard_ctypes(user32=None, kernel32=None, retries=10, retry_delay=0.025):
    """Zero-subprocess Win32 CF_UNICODETEXT clipboard read (<5ms, 64-bit safe)."""
    CF_UNICODETEXT = 13
    u32 = user32 if user32 is not None else ctypes.windll.user32
    k32 = kernel32 if kernel32 is not None else ctypes.windll.kernel32
    _configure_win32_clipboard_api(u32, k32)

    if not u32.IsClipboardFormatAvailable(CF_UNICODETEXT):
        return b''
    opened = False
    for _ in range(max(1, int(retries))):
        if u32.OpenClipboard(None):
            opened = True
            break
        time.sleep(float(retry_delay))
    if not opened:
        return b''
    try:
        hmem = u32.GetClipboardData(CF_UNICODETEXT)
        if not hmem:
            return b''
        ptr = k32.GlobalLock(hmem)
        if not ptr:
            return b''
        try:
            text = ctypes.wstring_at(ptr)
            return text.encode('utf-8')
        finally:
            k32.GlobalUnlock(hmem)
    finally:
        try:
            u32.CloseClipboard()
        except Exception:
            pass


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
    offscreen_windows = []
    z_idx = [0]
    oz_idx = [0]

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def enum_cb(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        proc_name = _win_proc_name_from_hwnd(hwnd)
        if 'todesk' not in proc_name.lower():
            return True
        ln = user32.GetWindowTextLengthW(hwnd)
        title_buf = ctypes.create_unicode_buffer(ln + 1)
        user32.GetWindowTextW(hwnd, title_buf, ln + 1)
        pid_val = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid_val))

        if user32.IsIconic(hwnd):
            wp = build_win_windowplacement()
            if user32.GetWindowPlacement(hwnd, ctypes.byref(wp)):
                rc = wp.rcNormalPosition
                nw = int(rc.right - rc.left)
                nh = int(rc.bottom - rc.top)
                if nw >= 360 and nh >= 240 and title_buf.value.strip():
                    offscreen_windows.append({
                        'windowId': int(hwnd),
                        'pid': int(pid_val.value),
                        'owner': proc_name,
                        'isOnScreen': False,
                        'minimized': True,
                        'zIndex': oz_idx[0],
                        'layer': 0,
                        'x': int(rc.left),
                        'y': int(rc.top),
                        'width': nw,
                        'height': nh,
                        'title': title_buf.value,
                    })
                    oz_idx[0] += 1
            return True

        rect = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        w = rect.right - rect.left
        h = rect.bottom - rect.top
        if w > 0 and h > 0:
            windows.append({
                'windowId': int(hwnd),
                'pid': int(pid_val.value),
                'owner': proc_name,
                'isOnScreen': True,
                'minimized': False,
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
        'offScreenWindows': offscreen_windows,
    }


def _win_get_clipboard_text():
    try:
        return _win_get_clipboard_ctypes()
    except Exception:
        res = subprocess.run(
            ['powershell', '-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw'],
            capture_output=True,
            timeout=15,
        )
        return res.stdout if res.returncode == 0 else b''


def _win_set_clipboard_bytes(payload_bytes):
    try:
        _win_set_clipboard_ctypes(payload_bytes)
        return
    except Exception:
        pass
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


def _normalize_paste_step(step):
    """Normalize a 2-tuple `(payload, wait_ms)` or 3-tuple `(payload, wait_ms, post_paste_ms)`."""
    if len(step) == 3:
        return step[0], int(step[1]), int(step[2])
    return step[0], int(step[1]), 350


def _win_paste_and_enter_sequence(
    steps,
    click_x,
    click_y,
    window_id,
    activate,
    restore_clipboard=True,
    restore_cursor=True,
    restore_focus=False,
    do_initial_click=True,
    scrub_step_indices=None,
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
    scrub_set = set(scrub_step_indices or ())

    try:
        if activate and window_id:
            user32.ShowWindow(window_id, 9)  # SW_RESTORE
            user32.SetForegroundWindow(window_id)
            time.sleep(0.35)

        fg_proc = _win_proc_name_from_hwnd(user32.GetForegroundWindow())
        if 'todesk' not in fg_proc.lower():
            sys.stderr.write('FOREGROUND_APP_MISMATCH_BEFORE_CLICK\n')
            return 2, False

        for step_idx, raw_step in enumerate(steps):
            payload_bytes, wait_ms, post_paste_ms = _normalize_paste_step(raw_step)
            _win_set_clipboard_bytes(payload_bytes)
            try:
                if do_initial_click and step_idx == 0:
                    user32.SetCursorPos(int(click_x), int(click_y))
                    user32.mouse_event(0x0002, 0, 0, 0, 0)  # MOUSEEVENTF_LEFTDOWN
                    time.sleep(0.06)
                    user32.mouse_event(0x0004, 0, 0, 0, 0)  # MOUSEEVENTF_LEFTUP
                    time.sleep(0.22)
                    if restore_cursor and prev_cursor:
                        restore_mouse_position(prev_cursor)
                else:
                    time.sleep(0.04)

                if 'todesk' not in _win_proc_name_from_hwnd(user32.GetForegroundWindow()).lower():
                    sys.stderr.write('FOREGROUND_APP_MISMATCH_AFTER_CLICK\n')
                    return 3, False

                # Ctrl+V + Return on Windows ToDesk (tuned timings for chunked delivery)
                user32.keybd_event(0x11, 0, 0, 0)       # VK_CONTROL down
                time.sleep(0.04)
                user32.keybd_event(0x56, 0, 0, 0)       # 'V' down
                time.sleep(0.04)
                user32.keybd_event(0x56, 0, 0x0002, 0)  # 'V' up
                time.sleep(0.04)
                user32.keybd_event(0x11, 0, 0x0002, 0)  # VK_CONTROL up
                time.sleep(max(40, int(post_paste_ms)) / 1000.0)
                user32.keybd_event(0x0D, 0, 0, 0)       # VK_RETURN down
                time.sleep(0.04)
                user32.keybd_event(0x0D, 0, 0x0002, 0)  # VK_RETURN up
            finally:
                if step_idx in scrub_set:
                    try:
                        _win_set_clipboard_bytes(b' ')
                    except Exception:
                        pass
            if wait_ms > 0:
                time.sleep(wait_ms / 1000.0)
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

def run_swift(code, timeout=30, args=None):
    cmd = ['swift', '-suppress-warnings', '-e', code]
    if args:
        cmd.extend(str(a) for a in args)
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def _macos_cached_swift_binary(source_code, prefix):
    """Compile and cache a macOS Swift helper binary under `~/.cache/dfhis-remote-ops` (0o700)."""
    if not IS_MAC:
        return None
    digest = hashlib.sha256(source_code.encode('utf-8')).hexdigest()[:12]
    cache_dir = os.path.join(os.path.expanduser('~'), '.cache', 'dfhis-remote-ops')
    try:
        os.makedirs(cache_dir, mode=0o700, exist_ok=True)
        os.chmod(cache_dir, 0o700)
    except OSError:
        cache_dir = os.path.join(tempfile.gettempdir(), 'dfhis-remote-ops')
        os.makedirs(cache_dir, mode=0o700, exist_ok=True)
    bin_path = os.path.join(cache_dir, f'{prefix}_{digest}')
    if os.path.isfile(bin_path) and os.access(bin_path, os.X_OK):
        return bin_path
    src_path = os.path.join(cache_dir, f'{prefix}_{digest}.swift')
    tmp_bin = f'{bin_path}.tmp.{os.getpid()}.{threading.get_ident()}'
    try:
        with open(src_path, 'w', encoding='utf-8') as f:
            f.write(source_code)
        comp = subprocess.run(
            ['swiftc', '-O', src_path, '-o', tmp_bin],
            capture_output=True,
            text=True,
            timeout=40,
        )
        if comp.returncode == 0 and os.path.isfile(tmp_bin):
            os.chmod(tmp_bin, 0o755)
            os.replace(tmp_bin, bin_path)
            return bin_path
    except Exception:
        pass
    finally:
        if os.path.exists(tmp_bin):
            try:
                os.remove(tmp_bin)
            except OSError:
                pass
    return None


def _macos_cached_paste_binary():
    return _macos_cached_swift_binary(EXEC_SWIFT_HELPER, 'macos_paste')


def _macos_cached_occlusion_binary():
    return _macos_cached_swift_binary(OCCLUSION_CHECK_SWIFT, 'macos_occlusion')


def check_point_occlusion_mac(target_wid, click_x, click_y):
    """Check global macOS z-order across ALL apps for any entity window occluding `(click_x, click_y)`."""
    if not IS_MAC or not target_wid or int(target_wid) <= 0:
        return {'occluded': False, 'targetFound': True, 'occluder': None}
    args = [str(int(target_wid)), str(int(round(float(click_x)))), str(int(round(float(click_y))))]
    bin_path = _macos_cached_occlusion_binary()
    try:
        if bin_path:
            res = subprocess.run([bin_path, *args], capture_output=True, text=True, timeout=8)
        else:
            res = run_swift(OCCLUSION_CHECK_SWIFT, timeout=15, args=args)
        if res.returncode == 0 and res.stdout.strip():
            obj = json.loads(res.stdout.strip())
            if isinstance(obj, dict):
                return {
                    'occluded': bool(obj.get('occluded', False)),
                    'targetFound': bool(obj.get('targetFound', True)),
                    'occluder': obj.get('occluder'),
                }
    except Exception:
        pass
    return {'occluded': False, 'targetFound': True, 'occluder': None}


def query_preflight_state():
    if IS_WINDOWS:
        return _win_query_preflight_state()
    if not IS_MAC:
        raise RuntimeError(f'Live ToDesk GUI automation supports macOS and Windows (current: {sys.platform})')
    res = run_swift(PREFLIGHT_SWIFT, timeout=20)
    if res.returncode != 0:
        raise RuntimeError(res.stderr.strip() or 'swift preflight failed')
    state = json.loads(res.stdout.strip())
    state.setdefault('offScreenWindows', [])
    ax_windows, ax_err = get_macos_ax_windows()
    if ax_windows:
        shared_used_ax = set()
        state['windows'] = merge_ax_metadata(state.get('windows', []), ax_windows, used_ax=shared_used_ax)
        state['offScreenWindows'] = merge_ax_metadata(
            state.get('offScreenWindows', []), ax_windows, used_ax=shared_used_ax
        )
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
    """Return True iff explicit opt-in `HIS_TODESK_ALLOW_BG_DIRECT_TYPE=1` is set AND command qualifies.

    Disabled by default because macOS ToDesk 5.3.x Qt windows silently drop background `type_text`
    keystrokes when non-frontmost. Short ASCII commands route through `bg_paste` + delivery verification.
    """
    if os.environ.get('HIS_TODESK_ALLOW_BG_DIRECT_TYPE', '').strip() != '1':
        return False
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


def _get_secret_handshake_timeout_sec():
    raw = os.environ.get('HIS_TODESK_SECRET_HANDSHAKE_TIMEOUT_SEC', '').strip()
    if raw:
        try:
            return max(2.0, min(12.0, float(raw)))
        except ValueError:
            pass
    return SECRET_HANDSHAKE_TIMEOUT_SEC


def _get_secret_load_timeout_sec():
    raw = os.environ.get('HIS_TODESK_SECRET_LOAD_TIMEOUT_SEC', '').strip()
    if raw:
        try:
            return max(1.5, min(8.0, float(raw)))
        except ValueError:
            pass
    return SECRET_LOAD_TIMEOUT_SEC


def _ensure_private_tmp_dir():
    uid_tag = str(os.getuid()) if hasattr(os, 'getuid') else 'win'
    d = os.path.join(tempfile.gettempdir(), f'dfhis-remote-ops-{uid_tag}')
    os.makedirs(d, mode=0o700, exist_ok=True)
    if not IS_WINDOWS:
        try:
            os.chmod(d, 0o700)
        except OSError:
            pass
    return d


def ocr_png_bytes_baseline(png_bytes, crop_mac=True, ocr_timeout=None):
    """Run native OCR on raw PNG bytes in a private 0o700 temp dir, always cleaning up PNGs."""
    if not png_bytes:
        return {
            'ocr_ok': False,
            'text': '',
            'boxes': [],
            'norm_text': '',
            'lines': [],
            'sha256': hashlib.sha256(b'').hexdigest(),
            'disconnect': detect_disconnect_dialog('', None),
        }
    tmp_dir = _ensure_private_tmp_dir()
    tag = f'base_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(4)}'
    raw_png = os.path.join(tmp_dir, f'{tag}_raw.png')
    term_png = os.path.join(tmp_dir, f'{tag}_term.png')
    big_png = os.path.join(tmp_dir, f'{tag}_big.png')
    try:
        fd = os.open(raw_png, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(fd, png_bytes)
        finally:
            os.close(fd)
        target_img = raw_png
        if IS_MAC and crop_mac:
            try:
                crop_and_upscale_window_png_mac(raw_png, term_png, big_png)
                target_img = big_png if os.path.isfile(big_png) else term_png
            except Exception:
                target_img = raw_png
        eff_timeout = ocr_timeout if ocr_timeout is not None else (WIN_HANDSHAKE_POLL_OCR_TIMEOUT_SEC if IS_WINDOWS else 6.0)
        ocr = native_ocr.recognize_image(target_img, timeout_sec=eff_timeout)
        txt = str(ocr.get('text', '') or '')
        boxes = ocr.get('boxes') if isinstance(ocr.get('boxes'), list) else []
        norm, lines, sha = normalize_ocr_text_for_diff(txt)
        return {
            'ocr_ok': bool(ocr.get('ok', False)),
            'text': txt,
            'boxes': boxes,
            'norm_text': norm,
            'lines': lines,
            'sha256': sha,
            'disconnect': detect_disconnect_dialog(txt, ocr_boxes=boxes if boxes else None),
        }
    finally:
        for fp in (raw_png, term_png, big_png):
            if os.path.exists(fp):
                try:
                    os.remove(fp)
                except OSError:
                    pass


def capture_window_ocr_snapshot(
    window_id=None,
    rect_tuple=None,
    crop_mac=True,
    ocr_timeout=None,
):
    """Capture a ToDesk window (OS native) into a private 0o700 temp dir, OCR it, and clean up."""
    tmp_dir = _ensure_private_tmp_dir()
    tag = f'snap_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(4)}'
    raw_png = os.path.join(tmp_dir, f'{tag}_raw.png')
    term_png = os.path.join(tmp_dir, f'{tag}_term.png')
    big_png = os.path.join(tmp_dir, f'{tag}_big.png')
    try:
        target_img = None
        if IS_WINDOWS:
            if not rect_tuple:
                raise RuntimeError('Rect required for Windows snapshot capture')
            x, y, w, h = rect_tuple
            up_w = max(w * 2, 1800) if (crop_mac and w < 1600) else w
            up_h = int(round(h * (up_w / float(w)))) if w > 0 else h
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
            cap_to = min(10.0, float(ocr_timeout) + 2.0) if ocr_timeout else 10.0
            subprocess.run(['powershell', '-NoProfile', '-Command', ps_cap], env=env, check=True, timeout=cap_to, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            target_img = big_png if (crop_mac and os.path.isfile(big_png)) else term_png
        elif IS_MAC:
            if window_id and int(window_id) > 0:
                sc = subprocess.run(
                    ['screencapture', '-x', '-o', '-l', str(int(window_id)), raw_png],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=10,
                )
                if sc.returncode == 0 and os.path.isfile(raw_png):
                    if crop_mac:
                        crop_and_upscale_window_png_mac(raw_png, term_png, big_png)
                        target_img = big_png if os.path.isfile(big_png) else term_png
                    else:
                        target_img = raw_png
            if target_img is None and rect_tuple:
                x, y, w, h = rect_tuple
                subprocess.run(
                    ['screencapture', '-x', '-R', f'{x},{y},{w},{h}', term_png],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=10,
                )
                if crop_mac:
                    tw, th = get_image_size_mac(term_png)
                    up_w = max(tw * 2, 1800) if tw < 1600 else tw
                    up_h = int(round(th * (up_w / float(tw))))
                    subprocess.run(['sips', '-z', str(up_h), str(up_w), term_png, '--out', big_png], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
                    target_img = big_png
                else:
                    target_img = term_png

        if not target_img or not os.path.isfile(target_img):
            return {
                'ocr_ok': False,
                'text': '',
                'boxes': [],
                'norm_text': '',
                'lines': [],
                'sha256': hashlib.sha256(b'').hexdigest(),
                'disconnect': detect_disconnect_dialog('', None),
            }
        eff_timeout = ocr_timeout if ocr_timeout is not None else (WIN_HANDSHAKE_POLL_OCR_TIMEOUT_SEC if IS_WINDOWS else 6.0)
        ocr = native_ocr.recognize_image(target_img, timeout_sec=eff_timeout)
        txt = str(ocr.get('text', '') or '')
        boxes = ocr.get('boxes') if isinstance(ocr.get('boxes'), list) else []
        norm, lines, sha = normalize_ocr_text_for_diff(txt)
        return {
            'ocr_ok': bool(ocr.get('ok', False)),
            'text': txt,
            'boxes': boxes,
            'norm_text': norm,
            'lines': lines,
            'sha256': sha,
            'disconnect': detect_disconnect_dialog(txt, ocr_boxes=boxes if boxes else None),
        }
    except Exception:
        return {
            'ocr_ok': False,
            'text': '',
            'boxes': [],
            'norm_text': '',
            'lines': [],
            'sha256': hashlib.sha256(b'').hexdigest(),
            'disconnect': detect_disconnect_dialog('', None),
        }
    finally:
        for fp in (raw_png, term_png, big_png):
            if os.path.exists(fp):
                try:
                    os.remove(fp)
                except OSError:
                    pass


def capture_bg_ocr_snapshot(pid, window_id, session_id, crop_mac=True, secrets_to_scrub=None, ocr_timeout=None):
    """Capture a background ToDesk window via `cua-driver`, OCR it in a 0o700 dir, and clean up."""
    tmp_dir = _ensure_private_tmp_dir()
    tag = f'bgsnap_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(4)}'
    term_png = os.path.join(tmp_dir, f'{tag}_term.png')
    big_png = os.path.join(tmp_dir, f'{tag}_big.png')
    try:
        ws = cua_background_capture_png(
            pid=pid,
            window_id=window_id,
            session_id=session_id,
            term_png=term_png,
            big_png=big_png,
            secrets_to_scrub=secrets_to_scrub,
            crop=crop_mac,
        )
        target_img = big_png if (crop_mac and os.path.isfile(big_png)) else term_png
        eff_timeout = ocr_timeout if ocr_timeout is not None else 6.0
        ocr = native_ocr.recognize_image(target_img, timeout_sec=eff_timeout)
        txt = str(ocr.get('text', '') or '')
        boxes = ocr.get('boxes') if isinstance(ocr.get('boxes'), list) else []
        norm, lines, sha = normalize_ocr_text_for_diff(txt)
        return {
            'ocr_ok': bool(ocr.get('ok', False)),
            'text': txt,
            'boxes': boxes,
            'norm_text': norm,
            'lines': lines,
            'sha256': sha,
            'disconnect': detect_disconnect_dialog(txt, ocr_boxes=boxes if boxes else None),
            'window_state': ws,
        }
    except Exception:
        return {
            'ocr_ok': False,
            'text': '',
            'boxes': [],
            'norm_text': '',
            'lines': [],
            'sha256': hashlib.sha256(b'').hexdigest(),
            'disconnect': detect_disconnect_dialog('', None),
            'window_state': None,
        }
    finally:
        for fp in (term_png, big_png):
            if os.path.exists(fp):
                try:
                    os.remove(fp)
                except OSError:
                    pass


def _wait_for_secret_sentinel(
    capture_fn,
    sentinel,
    timeout_sec,
    initial_settle_sec=0.30,
    poll_interval_sec=SECRET_HANDSHAKE_POLL_INTERVAL_SEC,
    check_empty_input=False,
):
    """Poll window OCR for an ASCII handshake sentinel (`TD_SEC_READY_*` / `TD_SEC_LOADED_*`).

    Checks disconnect modal FIRST, then fatal Step 1/2 errors, then exact sentinel match.
    Returns `(matched: bool, status: str, last_snapshot: dict | None, error_msg: str)`.
    """
    deadline = time.monotonic() + max(0.05, float(timeout_sec))
    if initial_settle_sec and initial_settle_sec > 0:
        sleep_first = min(float(initial_settle_sec), max(0.0, deadline - time.monotonic()))
        if sleep_first > 0:
            time.sleep(sleep_first)

    last_snap = None
    while True:
        snap = capture_fn()
        last_snap = snap
        if isinstance(snap, dict):
            disc = snap.get('disconnect') or {}
            if disc.get('detected'):
                return (
                    False,
                    'session_disconnected',
                    snap,
                    'TODESK_SESSION_DISCONNECTED: ToDesk disconnect modal detected during secret handshake.',
                )
            txt = str(snap.get('text', '') or '')
            compact_txt = re.sub(r'\s+', '', txt)
            if sentinel in txt or sentinel in compact_txt:
                return True, 'matched', snap, ''
            if 'SCRIPT_HASH_MISMATCH' in txt:
                return False, 'error', snap, 'SECRET_PROMPT_ERROR: SCRIPT_HASH_MISMATCH during secret setup.'
            if check_empty_input and 'TD_SEC_EMPTY_INPUT' in txt:
                return False, 'empty_input', snap, 'TD_SEC_EMPTY_INPUT: Remote secret input was empty.'
        now = time.monotonic()
        if now >= deadline:
            return (
                False,
                'timeout',
                last_snap,
                f'Timed out after {float(timeout_sec):.1f}s waiting for secret sentinel {sentinel}.',
            )
        time.sleep(min(float(poll_interval_sec), max(0.02, deadline - now)))


def _verify_bg_window_identity(expected_win, ws):
    """Verify `cua-driver` window bounds/title against pre-resolved CGWindowList target (<=8px)."""
    if not isinstance(expected_win, dict) or not isinstance(ws, dict):
        return True, ''
    wb = ws.get('window_bounds') if isinstance(ws.get('window_bounds'), dict) else None
    if wb:
        for k in ('x', 'y', 'width', 'height'):
            if k in expected_win and k in wb:
                try:
                    if abs(float(wb[k]) - float(expected_win[k])) > 8.0:
                        return False, f'window_bounds_drift_{k}'
                except (TypeError, ValueError):
                    pass
    ws_win = ws.get('window') if isinstance(ws.get('window'), dict) else {}
    ws_title = str(ws_win.get('title') or ws.get('title') or '').strip()
    exp_title = str(expected_win.get('title') or '').strip()
    if ws_title and exp_title and ws_title != exp_title:
        return False, 'window_title_drift'
    return True, ''


def cua_background_deliver(
    pid,
    window_id,
    ps1_content,
    session_id,
    secret_value=None,
    secret_var='sec',
    utf8_native=False,
    secrets_to_scrub=None,
    expected_window=None,
):
    """Deliver a PowerShell command to a backgrounded macOS ToDesk terminal via `cua-driver`.

    MUST be called while holding `window_lock(window_id)` -> `desktop_ops_lock`.
    - Pre-checks baseline OCR + disconnect modal from `_cua_prepare_target_pixels` screenshot (0 extra IPC).
    - Secret-bearing: atomic 3-step injection with explicit OCR-safe readiness & loaded sentinels
      (`TD_SEC_READY_<nonce>` / `TD_SEC_LOADED_<nonce>`), Step 3 dedicated baseline refresh, and
      safe chunked delivery (>1200 chars). Secrets NEVER enter any `cua-driver` RPC or `type_text`.
    - Non-secret: routes through `bg_paste` (single or chunked >1200 chars); `direct_type` is OFF
      by default on macOS ToDesk (opt-in via `HIS_TODESK_ALLOW_BG_DIRECT_TYPE=1`).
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

    ws = prep.get('window_state') or {}
    id_ok, id_reason = _verify_bg_window_identity(expected_window, ws)
    if not id_ok:
        return {
            'ok': False,
            'return_dispatched': False,
            'pre_return_refusal': True,
            'refusal_reason': f'target_window_identity_drift:{id_reason}',
            'delivery_method': 'none',
            'error': f'TARGET_WINDOW_IDENTITY_DRIFT: {id_reason}',
        }

    pre_baseline = None
    b64_pre = ws.get('screenshot_png_b64') if isinstance(ws, dict) else None
    if b64_pre:
        try:
            pre_baseline = ocr_png_bytes_baseline(base64.b64decode(b64_pre), crop_mac=True)
        except Exception:
            pre_baseline = None
    if pre_baseline and (pre_baseline.get('disconnect') or {}).get('detected'):
        return {
            'ok': False,
            'stage': 'session_disconnected',
            'error_code': 'TODESK_SESSION_DISCONNECTED',
            'disconnectedDialogDetected': True,
            'return_dispatched': False,
            'pre_return_refusal': False,
            'refusal_reason': 'session_disconnected',
            'delivery_method': 'none',
            'baseline': pre_baseline,
            'error': 'TODESK_SESSION_DISCONNECTED: ToDesk disconnect modal detected before delivery.',
        }

    px_x = prep['px_x']
    px_y = prep['px_y']
    capture_id = prep.get('capture_id')
    click_args = {'x': px_x, 'y': px_y, 'delivery_mode': 'background'}
    if capture_id:
        click_args['capture_id'] = capture_id

    def _deliver_units_bg(units, include_initial_click, is_chunked):
        for idx, unit_str in enumerate(units):
            set_clipboard_bytes(unit_str.encode('utf-8'))
            step_list = []
            if include_initial_click and idx == 0:
                step_list.append({'tool': 'click', 'args': click_args})
            step_list.append({'tool': 'hotkey', 'args': {'x': px_x, 'y': px_y, 'keys': ['cmd', 'v'], 'delivery_mode': 'background'}})
            step_list.append({'tool': 'press_key', 'args': {'key': 'return', 'delivery_mode': 'background'}})
            step_delay = 240 if is_chunked else BG_PASTE_DELAY_MS
            ok_u, d_u, ec_u, em_u = run_cua_driver_call(
                'run_steps',
                {
                    'pid': int(pid),
                    'window_id': int(window_id),
                    'delivery_mode': 'background',
                    'foreground_fallback': False,
                    'delay_ms': step_delay,
                    'session': str(session_id),
                    'steps': step_list,
                },
                timeout_sec=15.0,
                secrets_to_scrub=scrub_list,
            )
            u_ok, u_ret, u_pre, u_code, u_msg = _analyze_run_steps_outcome(ok_u, d_u, ec_u, em_u, len(step_list) - 1)
            if not u_ok:
                if idx == 0 and include_initial_click:
                    return False, u_ret, u_pre, u_code, u_msg, idx
                return False, True, False, 'chunk_delivery_interrupted' if is_chunked else u_code, u_msg, idx
            if is_chunked and idx < len(units) - 1:
                time.sleep(CHUNK_SETTLE_BG_SEC)
        return True, True, False, '', '', len(units)

    # Path 1: Secret-bearing atomic 3-step critical section with explicit OCR-safe handshake
    if secret_value:
        secret_bytes = secret_value.encode('utf-8')
        if not secret_bytes or any(c in secret_bytes for c in (b'\r', b'\n', b'\x00')):
            raise ValueError('Missing or invalid single-line secret value')
        open_cmd_bytes, ready_sentinel, loaded_sentinel, _nonce = build_secret_open_command(secret_var)
        payload_text = prepend_utf8_native(ps1_content) if utf8_native else ps1_content
        delivery = build_ps_delivery_units(payload_text.encode('utf-8'))

        prev_clip = get_clipboard_bytes()
        try:
            # Step 1: Open redirected/console-aware secret prompt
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
                out_s1 = {
                    'ok': False,
                    'return_dispatched': s1_ret,
                    'pre_return_refusal': s1_pre,
                    'refusal_reason': s1_code,
                    'delivery_method': 'bg_secret_3step',
                    'baseline': pre_baseline,
                    'error': _redact_cli_text(s1_msg, scrub_list),
                }
                if not s1_pre:
                    out_s1['stage'] = 'secret_handshake_failed'
                    out_s1['error_code'] = 'SECRET_PROMPT_ERROR'
                return out_s1

            # Handshake 1 (Fail-Closed): NEVER paste Step 2 secret until TD_SEC_READY_<nonce> appears
            def _cap_bg():
                return capture_bg_ocr_snapshot(
                    pid=pid,
                    window_id=window_id,
                    session_id=session_id,
                    crop_mac=True,
                    secrets_to_scrub=scrub_list,
                )

            h1_ok, h1_status, h1_snap, h1_err = _wait_for_secret_sentinel(
                capture_fn=_cap_bg,
                sentinel=ready_sentinel,
                timeout_sec=_get_secret_handshake_timeout_sec(),
                initial_settle_sec=0.30,
            )
            if not h1_ok:
                if h1_status == 'session_disconnected':
                    return {
                        'ok': False,
                        'stage': 'session_disconnected',
                        'error_code': 'TODESK_SESSION_DISCONNECTED',
                        'disconnectedDialogDetected': True,
                        'return_dispatched': True,
                        'pre_return_refusal': False,
                        'refusal_reason': 'session_disconnected',
                        'delivery_method': 'bg_secret_3step',
                        'baseline': pre_baseline,
                        'error': _redact_cli_text(h1_err, scrub_list),
                    }
                if h1_status == 'timeout' and pre_baseline and pre_baseline.get('ocr_ok') and isinstance(h1_snap, dict) and h1_snap.get('ocr_ok') and h1_snap.get('sha256') == pre_baseline.get('sha256'):
                    # Step 1 zero-injection proven -> Step 2 was never sent -> safe for 1-time auto foreground fallback
                    return {
                        'ok': False,
                        'stage': 'secret_handshake_timeout',
                        'error_code': 'SECRET_PROMPT_NOT_READY',
                        'return_dispatched': False,
                        'pre_return_refusal': True,
                        'refusal_reason': 'secret_prompt_no_effect',
                        'delivery_method': 'bg_secret_3step',
                        'baseline': pre_baseline,
                        'error': _redact_cli_text(h1_err, scrub_list),
                    }
                stage = 'secret_handshake_failed' if h1_status == 'error' else 'secret_handshake_timeout'
                ecode = 'SECRET_PROMPT_ERROR' if h1_status == 'error' else 'SECRET_PROMPT_NOT_READY'
                return {
                    'ok': False,
                    'stage': stage,
                    'error_code': ecode,
                    'return_dispatched': True,
                    'pre_return_refusal': False,
                    'refusal_reason': stage,
                    'delivery_method': 'bg_secret_3step',
                    'baseline': pre_baseline,
                    'error': _redact_cli_text(h1_err, scrub_list),
                }

            # Step 2: pbcopy(secret) -> bg Cmd+V -> bg Return -> immediate clipboard scrub
            set_clipboard_bytes(secret_bytes)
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
                return {
                    'ok': False,
                    'stage': 'secret_load_failed',
                    'error_code': 'SECRET_LOAD_FAILED',
                    'return_dispatched': True,
                    'pre_return_refusal': False,
                    'refusal_reason': s2_code,
                    'delivery_method': 'bg_secret_3step',
                    'baseline': h1_snap if isinstance(h1_snap, dict) else pre_baseline,
                    'error': _redact_cli_text(s2_msg, scrub_list),
                }

            # Handshake 2: Wait for TD_SEC_LOADED_<nonce> after triple clear, then refresh Step 3 baseline!
            h2_ok, h2_status, h2_snap, h2_err = _wait_for_secret_sentinel(
                capture_fn=_cap_bg,
                sentinel=loaded_sentinel,
                timeout_sec=_get_secret_load_timeout_sec(),
                initial_settle_sec=SECRET_STEP2_INITIAL_SETTLE_SEC,
                check_empty_input=True,
            )
            if not h2_ok:
                if h2_status == 'session_disconnected':
                    stage, ecode = 'session_disconnected', 'TODESK_SESSION_DISCONNECTED'
                elif h2_status in ('error', 'empty_input'):
                    stage, ecode = 'secret_load_failed', 'TD_SEC_EMPTY_INPUT' if h2_status == 'empty_input' else 'SECRET_LOAD_FAILED'
                else:
                    stage, ecode = 'secret_load_timeout', 'SECRET_LOAD_UNCONFIRMED'
                return {
                    'ok': False,
                    'stage': stage,
                    'error_code': ecode,
                    'disconnectedDialogDetected': (h2_status == 'session_disconnected'),
                    'return_dispatched': True,
                    'pre_return_refusal': False,
                    'refusal_reason': stage,
                    'delivery_method': 'bg_secret_3step',
                    'error': _redact_cli_text(h2_err, scrub_list),
                }

            # P0-3: Refresh dedicated Step 3 baseline from the wiped TD_SEC_LOADED frame
            step3_baseline = h2_snap

            # Step 3: Paste single or safely chunked query units + Return
            s3_ok, _s3_ret, _s3_pre, s3_code, s3_msg, _s3_idx = _deliver_units_bg(
                delivery['units'],
                include_initial_click=False,
                is_chunked=delivery['chunked'],
            )
            if not s3_ok:
                stage = 'chunk_delivery_interrupted' if delivery['chunked'] else 'bg_delivery_failed'
                ecode = 'CHUNK_DELIVERY_INTERRUPTED' if delivery['chunked'] else s3_code
                return {
                    'ok': False,
                    'stage': stage,
                    'error_code': ecode,
                    'return_dispatched': True,
                    'pre_return_refusal': False,
                    'refusal_reason': s3_code,
                    'delivery_method': 'bg_secret_3step',
                    'baseline': step3_baseline,
                    'chunk_count': delivery['unit_count'],
                    'error': _redact_cli_text(s3_msg, scrub_list),
                }

            return {
                'ok': True,
                'return_dispatched': True,
                'pre_return_refusal': False,
                'refusal_reason': '',
                'delivery_method': 'bg_secret_3step',
                'script_sha256': delivery['digest'],
                'wrapper_chars': delivery['total_chars'],
                'chunk_count': delivery['unit_count'],
                'chunked': delivery['chunked'],
                'baseline': step3_baseline,
                'error': '',
            }
        finally:
            _restore_clipboard_safely(prev_clip)

    # Path 2: Short single-line printable ASCII (opt-in only via HIS_TODESK_ALLOW_BG_DIRECT_TYPE=1)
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
            'chunk_count': 1,
            'chunked': False,
            'baseline': pre_baseline,
            'error': _redact_cli_text(s_msg, scrub_list),
        }

    # Path 3: Non-secret Base64+SHA-256 wrapper (single or chunked >1200 chars) via background Cmd+V
    payload_text = prepend_utf8_native(ps1_content) if utf8_native else ps1_content
    delivery = build_ps_delivery_units(payload_text.encode('utf-8'))
    prev_clip = get_clipboard_bytes()
    try:
        s_ok, s_ret, s_pre, s_code, s_msg, fail_idx = _deliver_units_bg(
            delivery['units'],
            include_initial_click=True,
            is_chunked=delivery['chunked'],
        )
        res_out = {
            'ok': s_ok,
            'return_dispatched': s_ret,
            'pre_return_refusal': s_pre,
            'refusal_reason': s_code,
            'delivery_method': 'bg_paste_chunked' if delivery['chunked'] else 'bg_paste',
            'script_sha256': delivery['digest'],
            'wrapper_chars': delivery['total_chars'],
            'chunk_count': delivery['unit_count'],
            'chunked': delivery['chunked'],
            'baseline': pre_baseline,
            'error': _redact_cli_text(s_msg, scrub_list),
        }
        if not s_ok and delivery['chunked'] and fail_idx > 0:
            res_out['stage'] = 'chunk_delivery_interrupted'
            res_out['error_code'] = 'CHUNK_DELIVERY_INTERRUPTED'
        return res_out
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


def cua_background_capture_png(pid, window_id, session_id, term_png, big_png, secrets_to_scrub=None, crop=True):
    """Capture a single ToDesk terminal window in the background via `cua-driver` at native resolution.

    Does NOT require `desktop_ops_lock`. Decodes `screenshot_png_b64` into a private `0o700`
    temp PNG (named with pid + tid + random hex), crops top/bottom bars when `crop=True`, upscales,
    and always removes the temporary raw PNG in `finally`.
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
        if crop:
            crop_and_upscale_window_png_mac(raw_png, term_png, big_png)
        else:
            shutil.copyfile(raw_png, term_png)
            if big_png and os.path.abspath(big_png) != os.path.abspath(term_png):
                shutil.copyfile(raw_png, big_png)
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
    do_initial_click=True,
    scrub_step_indices=None,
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
            do_initial_click=do_initial_click,
            scrub_step_indices=scrub_step_indices,
        )

    prev_app = get_frontmost_app() if restore_focus else ''
    prev_cursor = get_mouse_position() if restore_cursor else None
    old_clipboard = get_clipboard_bytes() if restore_clipboard else None
    still_front = False
    scrub_set = set(scrub_step_indices or ())
    paste_bin = _macos_cached_paste_binary()

    try:
        if activate:
            activate_todesk()

        for step_idx, raw_step in enumerate(steps):
            payload_bytes, wait_ms, post_paste_ms = _normalize_paste_step(raw_step)
            do_click_flag = '1' if (do_initial_click and step_idx == 0) else '0'
            helper_args = [
                do_click_flag,
                str(int(round(float(click_x)))),
                str(int(round(float(click_y)))),
                str(max(40, int(post_paste_ms))),
                str(max(0, int(wait_ms))),
            ]
            subprocess.run(['pbcopy'], input=payload_bytes, check=True, timeout=10)
            try:
                proc_to = max(20, int(wait_ms) // 1000 + 20)
                if paste_bin:
                    proc = subprocess.run([paste_bin, *helper_args], capture_output=True, text=True, timeout=proc_to)
                else:
                    proc = run_swift(EXEC_SWIFT_HELPER, timeout=proc_to, args=helper_args)
            finally:
                if step_idx in scrub_set:
                    try:
                        subprocess.run(['pbcopy'], input=b' ', check=False, timeout=5)
                    except Exception:
                        pass
            if do_initial_click and step_idx == 0 and restore_cursor and prev_cursor:
                restore_mouse_position(prev_cursor)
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


def deliver_foreground_ps_locked(
    payload_bytes,
    click_x,
    click_y,
    window_id,
    rect_tuple=None,
    best_window=None,
    secret_value=None,
    secret_var='sec',
    activate=True,
    final_wait_ms=250,
    secrets_to_scrub=None,
):
    """Unified foreground delivery under `desktop_ops_lock` with AXMain/occlusion guard,
    redirected-pipe secret handshake + immediate Step 2 scrub, Step 3 baseline refresh, and chunking."""
    scrub_list = list(secrets_to_scrub or [])
    if secret_value and len(secret_value) >= 2:
        scrub_list.append(secret_value)

    # P1-2: Enforce AXMain raise (NEVER swallow exception!) + global z-order occlusion check on macOS
    if IS_MAC and activate and best_window is not None:
        try:
            raise_terminal_window_mac(best_window)
        except Exception as exc:
            return {
                'ok': False,
                'stage': 'raise_window_failed',
                'error_code': 'TARGET_WINDOW_RAISE_FAILED',
                'return_dispatched': False,
                'error': _redact_cli_text(f'TARGET_WINDOW_RAISE_FAILED: {exc}', scrub_list),
            }
    if IS_MAC and window_id and int(window_id) > 0:
        occ = check_point_occlusion_mac(window_id, click_x, click_y)
        if occ.get('occluded'):
            occ_info = occ.get('occluder') or {}
            return {
                'ok': False,
                'stage': 'target_window_occluded',
                'error_code': 'TARGET_WINDOW_OCCLUDED',
                'return_dispatched': False,
                'occluder': occ_info,
                'error': (
                    f"TARGET_WINDOW_OCCLUDED: click point ({click_x},{click_y}) on wid={window_id} is covered by "
                    f"owner={occ_info.get('owner')!r} wid={occ_info.get('windowId')}"
                ),
            }

    # Pre-delivery baseline & disconnect check
    pre_baseline = None
    if (window_id and int(window_id) > 0) or rect_tuple:
        pre_baseline = capture_window_ocr_snapshot(
            window_id=window_id,
            rect_tuple=rect_tuple,
            crop_mac=True,
            ocr_timeout=WIN_HANDSHAKE_POLL_OCR_TIMEOUT_SEC if IS_WINDOWS else 4.0,
        )
        if (pre_baseline.get('disconnect') or {}).get('detected'):
            return {
                'ok': False,
                'stage': 'session_disconnected',
                'error_code': 'TODESK_SESSION_DISCONNECTED',
                'disconnectedDialogDetected': True,
                'return_dispatched': False,
                'baseline': pre_baseline,
                'error': 'TODESK_SESSION_DISCONNECTED: ToDesk disconnect modal detected before foreground delivery.',
            }

    delivery = build_ps_delivery_units(payload_bytes)
    active_baseline = pre_baseline
    did_first_click = False

    if secret_value:
        secret_bytes = secret_value.encode('utf-8')
        if not secret_bytes or any(c in secret_bytes for c in (b'\r', b'\n', b'\x00')):
            raise ValueError('Missing or invalid single-line secret value')
        open_cmd_bytes, ready_sentinel, loaded_sentinel, _nonce = build_secret_open_command(secret_var)

        # Step 1: Deliver redirected/console-aware secret open command
        rc1, _ = paste_and_enter_sequence(
            steps=[(open_cmd_bytes, 0, 260)],
            click_x=click_x,
            click_y=click_y,
            window_id=window_id,
            activate=activate and not (IS_MAC and best_window is not None),
            restore_clipboard=False,
            restore_cursor=True,
            restore_focus=False,
            do_initial_click=True,
        )
        did_first_click = True
        if rc1 != 0:
            return {
                'ok': False,
                'stage': 'paste_failed',
                'error_code': 'PASTE_FAILED',
                'return_dispatched': False,
                'baseline': pre_baseline,
                'error': f'Failed to paste secret open command into ToDesk (rc={rc1})',
            }

        def _cap_fg():
            return capture_window_ocr_snapshot(
                window_id=window_id,
                rect_tuple=rect_tuple,
                crop_mac=True,
                ocr_timeout=WIN_HANDSHAKE_POLL_OCR_TIMEOUT_SEC if IS_WINDOWS else 4.0,
            )

        # Handshake 1 (Fail-Closed): NEVER paste Step 2 until TD_SEC_READY_<nonce> observed
        h1_ok, h1_status, _h1_snap, h1_err = _wait_for_secret_sentinel(
            capture_fn=_cap_fg,
            sentinel=ready_sentinel,
            timeout_sec=_get_secret_handshake_timeout_sec(),
            initial_settle_sec=0.30,
        )
        if not h1_ok:
            if h1_status == 'session_disconnected':
                stage, ecode = 'session_disconnected', 'TODESK_SESSION_DISCONNECTED'
            elif h1_status == 'error':
                stage, ecode = 'secret_handshake_failed', 'SECRET_PROMPT_ERROR'
            else:
                stage, ecode = 'secret_handshake_timeout', 'SECRET_PROMPT_NOT_READY'
            return {
                'ok': False,
                'stage': stage,
                'error_code': ecode,
                'disconnectedDialogDetected': (h1_status == 'session_disconnected'),
                'return_dispatched': True,
                'baseline': pre_baseline,
                'error': _redact_cli_text(h1_err, scrub_list),
            }

        # Step 2: Paste secret with IMMEDIATE local try/finally clipboard scrub (P1-3)
        rc2, _ = paste_and_enter_sequence(
            steps=[(secret_bytes, 0, 220)],
            click_x=click_x,
            click_y=click_y,
            window_id=window_id,
            activate=False,
            restore_clipboard=False,
            restore_cursor=False,
            restore_focus=False,
            do_initial_click=False,
            scrub_step_indices={0},
        )
        if rc2 != 0:
            return {
                'ok': False,
                'stage': 'paste_failed',
                'error_code': 'PASTE_FAILED',
                'return_dispatched': True,
                'error': f'Failed to paste secret input into ToDesk (rc={rc2})',
            }

        # Handshake 2: Confirm TD_SEC_LOADED_<nonce> after triple clear & refresh Step 3 baseline (P0-3)
        h2_ok, h2_status, h2_snap, h2_err = _wait_for_secret_sentinel(
            capture_fn=_cap_fg,
            sentinel=loaded_sentinel,
            timeout_sec=_get_secret_load_timeout_sec(),
            initial_settle_sec=SECRET_STEP2_INITIAL_SETTLE_SEC,
            check_empty_input=True,
        )
        if not h2_ok:
            if h2_status == 'session_disconnected':
                stage, ecode = 'session_disconnected', 'TODESK_SESSION_DISCONNECTED'
            elif h2_status in ('error', 'empty_input'):
                stage, ecode = 'secret_load_failed', 'TD_SEC_EMPTY_INPUT' if h2_status == 'empty_input' else 'SECRET_LOAD_FAILED'
            else:
                stage, ecode = 'secret_load_timeout', 'SECRET_LOAD_UNCONFIRMED'
            return {
                'ok': False,
                'stage': stage,
                'error_code': ecode,
                'disconnectedDialogDetected': (h2_status == 'session_disconnected'),
                'return_dispatched': True,
                'error': _redact_cli_text(h2_err, scrub_list),
            }
        active_baseline = h2_snap

    # Step 3 (or non-secret): deliver single or safely chunked units
    units = delivery['units']
    is_chunked = delivery['chunked']
    payload_steps = []
    for idx, unit_str in enumerate(units):
        is_last = (idx == len(units) - 1)
        w_ms = int(final_wait_ms) if is_last else 180
        pp_ms = (300 if is_chunked else 450) if is_last else 260
        payload_steps.append((unit_str.encode('utf-8'), w_ms, pp_ms))

    rc3, still_front = paste_and_enter_sequence(
        steps=payload_steps,
        click_x=click_x,
        click_y=click_y,
        window_id=window_id,
        activate=(activate and not did_first_click and not (IS_MAC and best_window is not None)),
        restore_clipboard=False,
        restore_cursor=True,
        restore_focus=False,
        do_initial_click=(not did_first_click),
    )
    if rc3 != 0:
        stage = 'chunk_delivery_interrupted' if (is_chunked and (did_first_click or len(units) > 1)) else 'paste_failed'
        ecode = 'CHUNK_DELIVERY_INTERRUPTED' if stage == 'chunk_delivery_interrupted' else 'PASTE_FAILED'
        return {
            'ok': False,
            'stage': stage,
            'error_code': ecode,
            'return_dispatched': True if (did_first_click or is_chunked) else False,
            'baseline': active_baseline,
            'chunk_count': delivery['unit_count'],
            'error': f'Failed to paste command into ToDesk (rc={rc3})',
        }

    return {
        'ok': True,
        'return_dispatched': True,
        'still_front': still_front,
        'baseline': active_baseline,
        'digest': delivery['digest'],
        'wrapper_chars': delivery['total_chars'],
        'chunk_count': delivery['unit_count'],
        'chunked': is_chunked,
        'error': '',
    }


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
    max_clip_to = max(MAX_CLIPBOARD_TIMEOUT_CAP_SEC, _get_desktop_ops_lock_timeout_sec() - 15.0)
    eff_clip_timeout = min(max(0.2, float(timeout_sec)), max_clip_to)
    delivery_meta = {}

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
            try:
                rx, ry, rw, rh = raise_terminal_window_mac(best)
            except Exception as exc:
                return {
                    'ok': False,
                    'stage': 'raise_window_failed',
                    'error_code': 'TARGET_WINDOW_RAISE_FAILED',
                    'transport_used': mode,
                    'error': f'TARGET_WINDOW_RAISE_FAILED: {exc}',
                    'window': best,
                    'geometry': geom,
                }
            q_cx = rx + float(btn_x)
            q_cy = ry + rh - float(btn_y)
            occ = check_point_occlusion_mac(geom['window_id'], q_cx, q_cy)
            if occ.get('occluded'):
                return {
                    'ok': False,
                    'stage': 'target_window_occluded',
                    'error_code': 'TARGET_WINDOW_OCCLUDED',
                    'transport_used': mode,
                    'error': f"TARGET_WINDOW_OCCLUDED: QRUN click point covered by {occ.get('occluder')}",
                    'window': best,
                    'geometry': geom,
                }
            set_clipboard_text(clip_payload)
            time.sleep(max(0.05, float(sync_delay)))
            cg_click_point(q_cx, q_cy, restore_cursor=True)
        else:
            wrapped_clip_ps = build_clipboard_wrapper_ps1(
                command=command,
                token=token,
                shell=shell,
                max_chars=max_chars,
                utf8_native=utf8_native,
                also_print=also_print,
            )
            deliv = deliver_foreground_ps_locked(
                payload_bytes=wrapped_clip_ps.encode('utf-8'),
                click_x=geom['click_x'],
                click_y=geom['click_y'],
                window_id=geom['window_id'],
                rect_tuple=geom['rect'],
                best_window=best,
                secret_value=secret_value,
                secret_var=secret_var,
                activate=activate,
                final_wait_ms=250,
            )
            delivery_meta = deliv
            if not deliv.get('ok'):
                out_err = {
                    'ok': False,
                    'stage': deliv.get('stage', 'paste_failed'),
                    'error_code': deliv.get('error_code', 'PASTE_FAILED'),
                    'transport_used': mode,
                    'error': deliv.get('error', 'Failed to paste command into ToDesk'),
                    'window': best,
                    'geometry': geom,
                }
                if deliv.get('disconnectedDialogDetected'):
                    out_err['disconnectedDialogDetected'] = True
                return out_err

        try:
            exit_code, output = wait_for_clipboard_result(
                token=token,
                timeout_sec=eff_clip_timeout,
                poll_interval=0.2,
            )
        except TimeoutError as exc:
            out_to = {
                'ok': False,
                'stage': 'clipboard_timeout',
                'transport_used': mode,
                'error': str(exc),
                'window': best,
                'geometry': geom,
            }
            if delivery_meta.get('baseline') is not None:
                out_to['baseline'] = delivery_meta['baseline']
            if delivery_meta.get('chunk_count'):
                out_to['chunkCount'] = delivery_meta['chunk_count']
            return out_to

        out_ok = {
            'ok': True,
            'transport_used': mode,
            'delivery_verified': True,
            'exitCode': exit_code,
            'output': output,
            'window': best,
            'geometry': geom,
        }
        if delivery_meta.get('chunk_count'):
            out_ok['chunkCount'] = delivery_meta['chunk_count']
        return out_ok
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


def build_secret_open_command(var_name='sec', ready_nonce=None):
    """Build compact single-line PowerShell 5.1 secret-input command with redirected-pipe branching.

    - Real console (`[Console]::IsInputRedirected -eq $false`): `Read-Host -AsSecureString` + empty check.
    - Redirected pipe (`$true`): `[Console]::In.ReadLine()` -> `ConvertTo-SecureString -AsPlainText -Force`
      -> immediate `$__td_p` cleanup -> triple screen clear (`Clear-Host` + 80 newlines + ANSI `[2J[H[3J`).
    - Always wrapped with `force_deflate=True` (<= 1,180 chars even for 24-char var names, < 1,200 chunk cap).
    Returns `(open_cmd_bytes, ready_sentinel, loaded_sentinel, nonce)`.
    """
    if not re.match(r'^[A-Za-z_][A-Za-z0-9_]{0,23}$', str(var_name)):
        raise ValueError(f'Invalid PowerShell variable name (max 24 chars): {var_name!r}')
    nonce = str(ready_nonce).strip() if ready_nonce else generate_ocr_safe_nonce(8)
    if not re.match(r'^[A-Za-z0-9]{4,16}$', nonce):
        raise ValueError(f'Invalid ready_nonce: {ready_nonce!r}')
    ready_sentinel = f'TD_SEC_READY_{nonce}'
    loaded_sentinel = f'TD_SEC_LOADED_{nonce}'
    open_prompt_ps = (
        "try{Set-PSReadLineOption -HistorySaveStyle SaveNothing -ErrorAction SilentlyContinue}catch{};"
        "try{Clear-Host}catch{};"
        f"$__td_r='TD_SEC_'+'READY_'+'{nonce}';"
        f"$__td_l='TD_SEC_'+'LOADED_'+'{nonce}';"
        "try{"
        "if([Console]::IsInputRedirected){"
        "[Console]::Out.WriteLine($__td_r);[Console]::Out.Flush();"
        "$__td_p=$null;"
        "try{"
        "$__td_p=[Console]::In.ReadLine();"
        "if([string]::IsNullOrEmpty($__td_p)){throw 'TD_SEC_EMPTY_INPUT'};"
        f"$global:{var_name}=ConvertTo-SecureString -String $__td_p -AsPlainText -Force"
        "}finally{"
        "$__td_p=$null;Remove-Variable -Name __td_p -Force -ErrorAction SilentlyContinue"
        "};"
        "try{Clear-Host}catch{};"
        "[Console]::Out.Write(([string]\"`n\")*80);[Console]::Out.Flush();"
        "try{[Console]::Out.Write(([string][char]27)+'[2J'+([string][char]27)+'[H'+([string][char]27)+'[3J');[Console]::Out.Flush()}catch{};"
        "[Console]::Out.WriteLine($__td_l);[Console]::Out.Flush()"
        "}else{"
        "[Console]::Out.WriteLine($__td_r);[Console]::Out.Flush();"
        f"$global:{var_name}=Read-Host -AsSecureString 'InputSecret';"
        f"if($null -eq $global:{var_name} -or $global:{var_name}.Length -eq 0){{throw 'TD_SEC_EMPTY_INPUT'}};"
        "try{Clear-Host}catch{};"
        "[Console]::Out.WriteLine($__td_l);[Console]::Out.Flush()"
        "}"
        "}finally{"
        "Remove-Variable -Scope Global -Name __td_p,__td_r,__td_l -Force -ErrorAction SilentlyContinue;"
        "Remove-Variable -Name __td_p,__td_r,__td_l -Force -ErrorAction SilentlyContinue"
        "}"
    ).encode('ascii')
    open_wrapper, _ = build_ps_wrapper(open_prompt_ps, force_deflate=True)
    if len(open_wrapper) > CHUNK_TRIGGER_CHARS:
        raise ValueError(
            f'Secret open wrapper ({len(open_wrapper)} chars) exceeded CHUNK_TRIGGER_CHARS={CHUNK_TRIGGER_CHARS}'
        )
    return open_wrapper.encode('utf-8'), ready_sentinel, loaded_sentinel, nonce


def load_secret_from_value(raw_secret, var_name='sec'):
    secret_bytes = raw_secret.encode('utf-8')
    if not secret_bytes or any(c in secret_bytes for c in (b'\r', b'\n', b'\x00')):
        raise ValueError('Missing or invalid single-line secret value')
    open_cmd_bytes, _, _, _ = build_secret_open_command(var_name=var_name)
    return open_cmd_bytes, secret_bytes


def dismiss_disconnect_dialog_on_window(
    window_title=None,
    window_id=None,
    backend='auto',
):
    """Safely dismiss an embedded ToDesk disconnect modal ('安全提示：连接已断开 / 确定') inside a terminal window.

    7-step Fail-Closed contract:
      1. Resolve legal terminal window & acquire `window_lock(wid)`.
      2. Pre-lock full-window OCR confirms disconnect dialog + confirm button box (0 clicks if absent).
      3. Acquire `desktop_ops_lock(owner='his-remote-ops')` strictly inside `window_lock`.
      4. In-lock latest-frame TOCTOU re-check (background reuses same-`capture_id` frame; foreground
         raises `AXMain`, verifies zero global occlusion, and re-captures) — aborts with 0 clicks if
         dialog disappeared or window bounds drifted!
      5. Perform at most ONE controlled click on the verified confirm button center.
      6. Release `desktop_ops_lock`, wait 0.6s, re-verify dialog gone or dead window closed.
      7. Never loop-click; if background click failed post-verify, include `actionHint` for `backend="foreground"`.
    """
    req_backend = str(backend or 'auto').strip().lower()
    if req_backend not in ('auto', 'cua_background', 'foreground'):
        return {
            'ok': False,
            'stage': 'invalid_backend',
            'error_code': 'INVALID_BACKEND',
            'dismissed': False,
            'clickPerformed': False,
            'error': f'Unsupported backend {backend!r}; expected one of auto, cua_background, foreground',
        }

    route = resolve_backend_route(transport='ocr', backend=req_backend, is_fetch_file=False, has_secret=False)
    if not route.get('ok'):
        err_obj = dict(route.get('error') or {'ok': False, 'error': 'Backend unavailable'})
        err_obj.setdefault('dismissed', False)
        err_obj.setdefault('clickPerformed', False)
        return err_obj
    eff_backend = route['effective_backend']

    try:
        pre_best, _pre_geom, _pre_state = resolve_target_window(window_title=window_title, window_id=window_id)
        target_wid = int(pre_best.get('windowId', 0) or 0)
        if target_wid <= 0:
            raise RuntimeError('Resolved ToDesk target window has invalid windowId')
    except Exception as exc:
        return {
            'ok': False,
            'stage': 'resolve_target_window',
            'error_code': 'TARGET_WINDOW_NOT_FOUND',
            'dismissed': False,
            'clickPerformed': False,
            'error': str(exc),
        }

    def _bounds_drifted(win_a, win_b):
        for k in ('x', 'y', 'width', 'height'):
            if k in win_a and k in win_b:
                if abs(float(win_a[k]) - float(win_b[k])) > 8.0:
                    return True
        return False

    def _window_full_rect(w):
        return (int(w['x']), int(w['y']), int(w['width']), int(w['height']))

    def _post_verify(used_backend, matched_text):
        time.sleep(0.60)
        try:
            st_after = query_preflight_state()
            wins_after = st_after.get('windows', [])
            still_present = next((w for w in wins_after if int(w.get('windowId', 0) or 0) == target_wid), None)
        except Exception:
            still_present = verified_win
        if still_present is None:
            return {
                'ok': True,
                'dismissed': True,
                'clickPerformed': True,
                'windowClosedAfterDismiss': True,
                'window_id': target_wid,
                'backend_used': used_backend,
                'matchedDialogText': matched_text,
            }
        if used_backend == 'cua_background' and target_pid > 0:
            after_snap = capture_bg_ocr_snapshot(target_pid, target_wid, session_id, crop_mac=False)
        else:
            after_snap = capture_window_ocr_snapshot(
                window_id=target_wid,
                rect_tuple=_window_full_rect(still_present),
                crop_mac=False,
            )
        if not after_snap.get('ocr_ok'):
            return {
                'ok': False,
                'stage': 'dismiss_verification_unverifiable',
                'error_code': 'DISMISS_POST_OCR_FAILED',
                'dismissed': False,
                'clickPerformed': True,
                'windowClosedAfterDismiss': False,
                'window_id': target_wid,
                'backend_used': used_backend,
                'matchedDialogText': matched_text,
                'error': 'DISMISS_POST_OCR_FAILED: Post-click OCR failed; cannot verify whether the ToDesk disconnect modal was dismissed.',
            }
        after_disc = after_snap.get('disconnect') or {}
        if not after_disc.get('detected'):
            return {
                'ok': True,
                'dismissed': True,
                'clickPerformed': True,
                'windowClosedAfterDismiss': False,
                'window_id': target_wid,
                'backend_used': used_backend,
                'matchedDialogText': matched_text,
            }
        res_fail = {
            'ok': False,
            'stage': 'dismiss_verification_failed',
            'error_code': 'DISCONNECT_DIALOG_STILL_PRESENT',
            'dismissed': False,
            'clickPerformed': True,
            'windowClosedAfterDismiss': False,
            'window_id': target_wid,
            'backend_used': used_backend,
            'matchedDialogText': matched_text,
            'error': 'DISCONNECT_DIALOG_STILL_PRESENT: Disconnect modal remained visible after one controlled click.',
        }
        if used_backend == 'cua_background':
            res_fail['actionHint'] = (
                '后台点击未能关闭 ToDesk 内嵌断连弹窗，请显式传 backend="foreground" 再执行一次 todesk_dismiss_disconnect_dialog。'
            )
        return res_fail

    try:
        with window_lock(target_wid, owner='his-remote-ops'):
            try:
                verified_win, _v_geom, _v_state = resolve_target_window(window_title=window_title, window_id=target_wid)
            except Exception as exc:
                return {
                    'ok': False,
                    'stage': 'reverify_target_window',
                    'error_code': 'TARGET_WINDOW_NOT_FOUND',
                    'dismissed': False,
                    'clickPerformed': False,
                    'window_id': target_wid,
                    'error': str(exc),
                }

            target_pid = int(verified_win.get('pid', 0) or 0)
            session_id = f'his_td_dis_w{target_wid}_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(2)}'
            try:
                # Step 2: Pre-lock read-only full-window OCR confirmation (0 clicks if absent)
                if eff_backend == 'cua_background' and target_pid > 0:
                    pre_snap = capture_bg_ocr_snapshot(target_pid, target_wid, session_id, crop_mac=False)
                else:
                    pre_snap = capture_window_ocr_snapshot(
                        window_id=target_wid,
                        rect_tuple=_window_full_rect(verified_win),
                        crop_mac=False,
                    )
                pre_disc = pre_snap.get('disconnect') or {}
                if not pre_disc.get('detected'):
                    return {
                        'ok': False,
                        'stage': 'no_disconnect_dialog',
                        'error_code': 'NO_DISCONNECT_DIALOG_DETECTED',
                        'dismissed': False,
                        'clickPerformed': False,
                        'window_id': target_wid,
                        'backend_used': eff_backend,
                        'error': 'NO_DISCONNECT_DIALOG_DETECTED: Target terminal window does not show a ToDesk disconnect modal.',
                    }
                if not pre_disc.get('buttonBox'):
                    return {
                        'ok': False,
                        'stage': 'confirm_button_not_located',
                        'error_code': 'CONFIRM_BUTTON_NOT_LOCATED',
                        'dismissed': False,
                        'clickPerformed': False,
                        'window_id': target_wid,
                        'backend_used': eff_backend,
                        'matchedDialogText': pre_disc.get('matchedMessage', ''),
                        'error': 'CONFIRM_BUTTON_NOT_LOCATED: Disconnect modal detected, but confirm button bounding box could not be verified.',
                    }

                def _try_bg_click_in_lock():
                    ok_ws, ws, ec_ws, em_ws = run_cua_driver_call(
                        'get_window_state',
                        {
                            'pid': int(target_pid),
                            'window_id': int(target_wid),
                            'include_accessibility_tree': False,
                            'include_screenshot': True,
                            'max_image_dimension': 0,
                            'verbose': True,
                            'session': str(session_id),
                        },
                        timeout_sec=12.0,
                    )
                    if not ok_ws:
                        return {'ok': False, 'pre_refusal': True, 'stage': 'cua_background_refused', 'error_code': ec_ws or 'CUA_REFUSED', 'error': em_ws or 'get_window_state failed'}
                    bg_ok, bg_reason = is_cua_background_input_available(ws)
                    if not bg_ok:
                        if bg_reason == 'screen_locked':
                            return {'ok': False, 'pre_refusal': False, 'stage': 'screen_locked', 'error_code': 'SCREEN_IS_LOCKED', 'error': 'SCREEN_IS_LOCKED'}
                        return {'ok': False, 'pre_refusal': True, 'stage': 'cua_background_refused', 'error_code': bg_reason.upper(), 'error': bg_reason}
                    wb = ws.get('window_bounds') if isinstance(ws.get('window_bounds'), dict) else {}
                    if not wb or _bounds_drifted(verified_win, wb):
                        return {'ok': False, 'pre_refusal': False, 'stage': 'target_window_drifted', 'error_code': 'TARGET_WINDOW_DRIFTED', 'error': 'TARGET_WINDOW_DRIFTED: Window moved/resized while acquiring desktop_ops_lock.'}
                    b64_png = ws.get('screenshot_png_b64')
                    if not b64_png:
                        return {'ok': False, 'pre_refusal': True, 'stage': 'cua_background_refused', 'error_code': 'MISSING_SCREENSHOT', 'error': 'Missing screenshot_png_b64 in lock recheck'}

                    # P1-1: In-lock latest-frame TOCTOU re-check using same capture_id frame
                    fresh_snap = ocr_png_bytes_baseline(base64.b64decode(b64_png), crop_mac=False)
                    fresh_disc = fresh_snap.get('disconnect') or {}
                    if not fresh_disc.get('detected'):
                        return {'ok': False, 'pre_refusal': False, 'stage': 'no_disconnect_dialog', 'error_code': 'NO_DISCONNECT_DIALOG_DETECTED', 'error': 'NO_DISCONNECT_DIALOG_DETECTED: Disconnect modal disappeared before click (TOCTOU safe abort).'}
                    fresh_box = fresh_disc.get('buttonBox')
                    if not fresh_box:
                        return {'ok': False, 'pre_refusal': False, 'stage': 'confirm_button_not_located', 'error_code': 'CONFIRM_BUTTON_NOT_LOCATED', 'error': 'CONFIRM_BUTTON_NOT_LOCATED: Confirm button could not be re-located in-lock.'}

                    win_w = float(wb.get('width', 0.0))
                    win_h = float(wb.get('height', 0.0))
                    img_w = int(ws.get('screenshot_width') or round(win_w))
                    img_h = int(ws.get('screenshot_height') or round(win_h))
                    px_x, px_y = scale_window_point_to_screenshot_px(
                        fresh_box['cx'] * win_w,
                        fresh_box['cy'] * win_h,
                        win_w,
                        win_h,
                        img_w,
                        img_h,
                    )
                    c_args = {'x': px_x, 'y': px_y, 'delivery_mode': 'background'}
                    if ws.get('capture_id'):
                        c_args['capture_id'] = ws['capture_id']
                    ok_ck, d_ck, ec_ck, em_ck = run_cua_driver_call(
                        'run_steps',
                        {
                            'pid': int(target_pid),
                            'window_id': int(target_wid),
                            'delivery_mode': 'background',
                            'foreground_fallback': False,
                            'delay_ms': 0,
                            'session': str(session_id),
                            'steps': [{'tool': 'click', 'args': c_args}],
                        },
                        timeout_sec=12.0,
                    )
                    c_ok, _c_ret, c_pre, c_code, c_msg = _analyze_run_steps_outcome(ok_ck, d_ck, ec_ck, em_ck, 0)
                    if not c_ok:
                        return {'ok': False, 'pre_refusal': c_pre, 'stage': 'cua_background_refused', 'error_code': c_code or 'CLICK_FAILED', 'error': c_msg or 'Background click failed'}
                    return {'ok': True, 'matched_text': fresh_disc.get('matchedMessage', '')}

                def _try_fg_click_in_lock():
                    prev_app = get_frontmost_app()
                    prev_cursor = get_mouse_position()
                    try:
                        fresh_win, _, _ = resolve_target_window(window_title=window_title, window_id=target_wid)
                        if _bounds_drifted(verified_win, fresh_win):
                            return {'ok': False, 'stage': 'target_window_drifted', 'error_code': 'TARGET_WINDOW_DRIFTED', 'error': 'TARGET_WINDOW_DRIFTED: Window moved/resized while acquiring desktop_ops_lock.'}
                        if IS_MAC:
                            try:
                                rx, ry, rw, rh = raise_terminal_window_mac(fresh_win)
                            except Exception as exc:
                                return {'ok': False, 'stage': 'raise_window_failed', 'error_code': 'TARGET_WINDOW_RAISE_FAILED', 'error': f'TARGET_WINDOW_RAISE_FAILED: {exc}'}
                        else:
                            user32 = ctypes.windll.user32
                            user32.ShowWindow(target_wid, 9)
                            user32.SetForegroundWindow(target_wid)
                            time.sleep(0.30)
                            fg_proc = _win_proc_name_from_hwnd(user32.GetForegroundWindow())
                            if 'todesk' not in fg_proc.lower():
                                return {
                                    'ok': False,
                                    'stage': 'raise_window_failed',
                                    'error_code': 'TARGET_WINDOW_RAISE_FAILED',
                                    'error': f'TARGET_WINDOW_RAISE_FAILED: Foreground process is {fg_proc!r}, not ToDesk.',
                                }
                            rx, ry, rw, rh = float(fresh_win['x']), float(fresh_win['y']), float(fresh_win['width']), float(fresh_win['height'])

                        # P1-1: Immediate in-lock re-capture & TOCTOU verification before clicking
                        fresh_snap = capture_window_ocr_snapshot(
                            window_id=target_wid,
                            rect_tuple=(int(round(rx)), int(round(ry)), int(round(rw)), int(round(rh))),
                            crop_mac=False,
                        )
                        fresh_disc = fresh_snap.get('disconnect') or {}
                        if not fresh_disc.get('detected'):
                            return {'ok': False, 'stage': 'no_disconnect_dialog', 'error_code': 'NO_DISCONNECT_DIALOG_DETECTED', 'error': 'NO_DISCONNECT_DIALOG_DETECTED: Disconnect modal disappeared before click (TOCTOU safe abort).'}
                        fresh_box = fresh_disc.get('buttonBox')
                        if not fresh_box:
                            return {'ok': False, 'stage': 'confirm_button_not_located', 'error_code': 'CONFIRM_BUTTON_NOT_LOCATED', 'error': 'CONFIRM_BUTTON_NOT_LOCATED: Confirm button could not be re-located in-lock.'}

                        btn_screen_x = rx + fresh_box['cx'] * rw
                        btn_screen_y = ry + fresh_box['cy'] * rh
                        if IS_MAC:
                            occ = check_point_occlusion_mac(target_wid, btn_screen_x, btn_screen_y)
                            if occ.get('occluded'):
                                return {'ok': False, 'stage': 'target_window_occluded', 'error_code': 'TARGET_WINDOW_OCCLUDED', 'error': f"TARGET_WINDOW_OCCLUDED: confirm button covered by {occ.get('occluder')}"}
                            cg_click_point(btn_screen_x, btn_screen_y, restore_cursor=True)
                        else:
                            user32 = ctypes.windll.user32
                            fg_proc_now = _win_proc_name_from_hwnd(user32.GetForegroundWindow())
                            if 'todesk' not in fg_proc_now.lower():
                                return {
                                    'ok': False,
                                    'stage': 'raise_window_failed',
                                    'error_code': 'TARGET_WINDOW_RAISE_FAILED',
                                    'error': f'TARGET_WINDOW_RAISE_FAILED: Foreground process changed to {fg_proc_now!r} before click.',
                                }
                            user32.SetCursorPos(int(round(btn_screen_x)), int(round(btn_screen_y)))
                            user32.mouse_event(0x0002, 0, 0, 0, 0)
                            time.sleep(0.06)
                            user32.mouse_event(0x0004, 0, 0, 0, 0)
                            time.sleep(0.06)
                        return {'ok': True, 'matched_text': fresh_disc.get('matchedMessage', '')}
                    finally:
                        if prev_cursor:
                            restore_mouse_position(prev_cursor)
                        if prev_app:
                            restore_frontmost_app(prev_app)

                used_backend = eff_backend
                matched_text = pre_disc.get('matchedMessage', '')
                with desktop_ops_lock(owner='his-remote-ops'):
                    if eff_backend == 'cua_background' and target_pid > 0:
                        click_res = _try_bg_click_in_lock()
                        if not click_res.get('ok'):
                            if click_res.get('pre_refusal') and req_backend == 'auto':
                                used_backend = 'foreground'
                                click_res = _try_fg_click_in_lock()
                            if not click_res.get('ok'):
                                return {
                                    'ok': False,
                                    'stage': click_res.get('stage', 'dismiss_failed'),
                                    'error_code': click_res.get('error_code', 'DISMISS_FAILED'),
                                    'dismissed': False,
                                    'clickPerformed': False,
                                    'window_id': target_wid,
                                    'backend_used': used_backend,
                                    'error': click_res.get('error', 'Failed to dismiss disconnect dialog'),
                                }
                        matched_text = click_res.get('matched_text', matched_text)
                    else:
                        used_backend = 'foreground'
                        click_res = _try_fg_click_in_lock()
                        if not click_res.get('ok'):
                            return {
                                'ok': False,
                                'stage': click_res.get('stage', 'dismiss_failed'),
                                'error_code': click_res.get('error_code', 'DISMISS_FAILED'),
                                'dismissed': False,
                                'clickPerformed': False,
                                'window_id': target_wid,
                                'backend_used': used_backend,
                                'error': click_res.get('error', 'Failed to dismiss disconnect dialog'),
                            }
                        matched_text = click_res.get('matched_text', matched_text)

                return _post_verify(used_backend, matched_text)
            finally:
                cua_end_session(session_id, timeout_sec=3.0)
    except WindowLockTimeoutError as exc:
        return {'ok': False, 'stage': 'window_lock_timeout', 'error_code': 'WINDOW_LOCK_TIMEOUT', 'dismissed': False, 'clickPerformed': False, 'window_id': target_wid, 'error': str(exc)}
    except DesktopOpsLockTimeoutError as exc:
        return {'ok': False, 'stage': 'desktop_ops_lock_timeout', 'error_code': 'DESKTOP_OPS_LOCK_TIMEOUT', 'dismissed': False, 'clickPerformed': False, 'window_id': target_wid, 'error': str(exc)}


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
        prev_clip = None
        rect_tuple = None
        window_id = 0
        deliv = None
        with desktop_ops_lock(owner='his-remote-ops'):
            v_win = None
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
                if window_id > 0:
                    try:
                        v_win, _, _ = resolve_target_window(window_title=args.window_title, window_id=window_id)
                    except Exception:
                        v_win = None

            prev_app = get_frontmost_app() if args.activate else ''
            prev_clip = get_clipboard_bytes()
            try:
                # P0-1: On macOS, release desktop_ops_lock & restore focus immediately after final Return,
                # then sleep wait_ms and run screencapture -l <wid> outside the lock.
                in_lock_wait_ms = 0 if IS_MAC else int(args.wait_ms)
                deliv = deliver_foreground_ps_locked(
                    payload_bytes=payload,
                    click_x=click_x,
                    click_y=click_y,
                    window_id=window_id,
                    rect_tuple=rect_tuple,
                    best_window=v_win,
                    secret_value=secret_val,
                    secret_var=args.secret_var,
                    activate=args.activate,
                    final_wait_ms=in_lock_wait_ms,
                    secrets_to_scrub=[secret_val] if secret_val else None,
                )
                if not deliv.get('ok'):
                    stage_tag = deliv.get('stage', 'delivery_failed')
                    sys.stderr.write(
                        _redact_cli_text(f"STAGE={stage_tag} {deliv.get('error', 'foreground delivery failed')}\n", secret_val)
                    )
                    return 2

                if args.secret_env:
                    print(f'SECRET_INJECTED_FROM_ENV={args.secret_env} target_var=$global:{args.secret_var}')
                base_obj = deliv.get('baseline') or {}
                base_sha = base_obj.get('sha256', '')
                base_ok = 'true' if base_obj.get('ocr_ok') else 'false'
                base_lines = list(base_obj.get('lines') or [])
                base_line_hashes = ','.join(compute_baseline_line_hashes(base_lines))
                print(
                    f"SCRIPT_SHA256={deliv.get('digest','')} WRAPPER_CHARS={deliv.get('wrapper_chars',0)} "
                    f"CHUNK_COUNT={deliv.get('chunk_count',1)} BASELINE_OK={base_ok} BASELINE_SHA256={base_sha} "
                    f"BASELINE_LINE_COUNT={len(base_lines)} BASELINE_LINE_HASHES={base_line_hashes} BACKEND_USED=foreground"
                )
                if not deliv.get('still_front', True):
                    print(
                        'WARN_FOCUS_LOST_DURING_WAIT=true (User or another app took focus during wait! '
                        'Execution outcome is UNKNOWN — do NOT blindly resend mutations or logins.)',
                        file=sys.stderr,
                    )
                if not IS_MAC:
                    term_png = f'{args.output_prefix}_term.png'
                    big_png = f'{args.output_prefix}_term_big.png'
                    capture_terminal_output(rect_tuple, window_id, term_png, big_png)
                    return 0
            finally:
                _restore_clipboard_safely(prev_clip)
                if prev_app:
                    restore_frontmost_app(prev_app)

        # macOS: wait_ms + window-ID capture strictly OUTSIDE desktop_ops_lock
        if args.wait_ms > 0:
            time.sleep(args.wait_ms / 1000.0)
        term_png = f'{args.output_prefix}_term.png'
        big_png = f'{args.output_prefix}_term_big.png'
        capture_terminal_output(rect_tuple, window_id, term_png, big_png)
        return 0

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
                            expected_window=verified_win,
                        )
                    if not deliv.get('ok'):
                        if deliv.get('screen_locked'):
                            sys.stderr.write(_redact_cli_text('STAGE=screen_locked SCREEN_IS_LOCKED\n', secret_val))
                            return 2
                        if deliv.get('pre_return_refusal') and not deliv.get('return_dispatched') and req_backend == 'auto':
                            return _run_foreground_ocr(target_wid_override=pre_wid)
                        terminal_abort_stages = (
                            'session_disconnected',
                            'secret_handshake_timeout',
                            'secret_handshake_failed',
                            'secret_load_timeout',
                            'secret_load_failed',
                            'chunk_delivery_interrupted',
                            'bg_delivery_failed',
                        )
                        if (
                            not deliv.get('return_dispatched')
                            or deliv.get('disconnectedDialogDetected')
                            or deliv.get('stage') in terminal_abort_stages
                        ):
                            stage_tag = (
                                deliv.get('stage')
                                or ('session_disconnected' if deliv.get('disconnectedDialogDetected') else 'cua_background_failed')
                            )
                            sys.stderr.write(_redact_cli_text(f"STAGE={stage_tag} {deliv.get('error', 'cua_background failed')}", secret_val) + '\n')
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
                    base_obj = deliv.get('baseline') or {}
                    base_sha = base_obj.get('sha256', '')
                    base_ok = 'true' if base_obj.get('ocr_ok') else 'false'
                    base_lines = list(base_obj.get('lines') or [])
                    base_line_hashes = ','.join(compute_baseline_line_hashes(base_lines))
                    print(
                        f"BACKEND_USED=cua_background WINDOW_ID={pre_wid} DELIVERY={deliv.get('delivery_method')} "
                        f"CHUNK_COUNT={deliv.get('chunk_count', 1)} BASELINE_OK={base_ok} BASELINE_SHA256={base_sha} "
                        f"BASELINE_LINE_COUNT={len(base_lines)} BASELINE_LINE_HASHES={base_line_hashes}"
                    )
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

    # Coordinate scaling (1x and 2x Retina) & direct-type default-off guard (Fault 3)
    assert scale_window_point_to_screenshot_px(440, 315, 880, 630, 1760, 1260) == (880, 630)
    prev_dt_env = os.environ.pop('HIS_TODESK_ALLOW_BG_DIRECT_TYPE', None)
    try:
        assert should_use_bg_direct_type("Write-Output 'OK'") is False
        os.environ['HIS_TODESK_ALLOW_BG_DIRECT_TYPE'] = '1'
        assert should_use_bg_direct_type("Write-Output 'OK'") is True
        assert should_use_bg_direct_type("Write-Output 'OK'", secret_value='pw') is False
        assert should_use_bg_direct_type("a\nb") is False
        assert should_use_bg_direct_type('x' * 321) is False
    finally:
        if prev_dt_env is None:
            os.environ.pop('HIS_TODESK_ALLOW_BG_DIRECT_TYPE', None)
        else:
            os.environ['HIS_TODESK_ALLOW_BG_DIRECT_TYPE'] = prev_dt_env

    # Fault 1: Redirected-pipe secret open command length <= 1,180c (even with 24-char var)
    sec_cmd_short, r_sen, l_sen, _sec_nonce = build_secret_open_command('sec')
    sec_cmd_long, _, _, _ = build_secret_open_command('LokiHospitalSecretVar001')
    assert len(sec_cmd_short) <= 1180 and len(sec_cmd_long) <= 1180, f'Secret open command too long: {len(sec_cmd_short)}/{len(sec_cmd_long)}'
    assert r_sen.startswith('TD_SEC_READY_') and l_sen.startswith('TD_SEC_LOADED_')

    # Fault 2: Chunked delivery & pure Remove-Variable final unit (no $__td_j=$null rebound)
    cleanup_tpl_path = os.path.join(tpl_dir, 'cred_cleanup.ps1')
    with open(cleanup_tpl_path, 'rb') as cf:
        cleanup_bytes = cf.read()
    chunk_deliv = build_ps_delivery_units(cleanup_bytes)
    assert chunk_deliv['chunked'] and chunk_deliv['unit_count'] >= 2, f'Expected cred_cleanup.ps1 chunking, got {chunk_deliv}'
    assert all(len(u) <= CHUNK_DATA_MAX_CHARS for u in chunk_deliv['units'][:-1])
    assert len(chunk_deliv['units'][-1]) <= CHUNK_FINAL_MAX_CHARS
    assert '$__td_j=$null' not in chunk_deliv['units'][-1] and 'Remove-Variable' in chunk_deliv['units'][-1]

    # Fault 3 & 4: Disconnect detection, delivery effect verification, occlusion & offscreen listing
    disc_hit = detect_disconnect_dialog(
        '安全提示\n连接已断开\n确定',
        ocr_boxes=[
            {'text': '安全提示', 'x': 0.35, 'y': 0.35, 'w': 0.2, 'h': 0.05},
            {'text': '连接已断开', 'x': 0.35, 'y': 0.45, 'w': 0.25, 'h': 0.05},
            {'text': '确定', 'x': 0.44, 'y': 0.56, 'w': 0.10, 'h': 0.05},
        ],
    )
    assert disc_hit['detected'] and disc_hit['buttonBox'] is not None
    disc_log_fp = detect_disconnect_dialog('[ERROR] 连接已断开 确定')
    assert not disc_log_fp['detected']

    base_norm, base_lines, base_sha = normalize_ocr_text_for_diff('PS C:\\> ')
    mock_base = {'ocr_ok': True, 'sha256': base_sha, 'lines': base_lines, 'text': base_norm}
    mock_post = {'ok': True, 'text': 'PS C:\\> ', 'boxes': []}
    eff_no = evaluate_delivery_effect(
        baseline=mock_base,
        post_ocr=mock_post,
        run_tag='T123',
        expect_end_marker=True,
    )
    assert eff_no['effect_state'] == 'no_effect'
    eff_clr = evaluate_delivery_effect(
        baseline=mock_base,
        post_ocr=mock_post,
        command_text='Clear-Host',
    )
    assert eff_clr['effect_state'] == 'unverifiable'

    off_wins = list_offscreen_terminal_windows([
        {'windowId': 3001, 'owner': 'ToDesk', 'isOnScreen': False, 'layer': 0, 'x': 100, 'y': 80, 'width': 860, 'height': 620, 'title': '广丰区人民医院'},
        {'windowId': 3002, 'owner': 'ToDesk', 'isOnScreen': False, 'layer': 0, 'x': 100, 'y': 80, 'width': 900, 'height': 568, 'title': 'ToDesk'},
    ], on_screen_windows=[])
    assert [w['windowId'] for w in off_wins] == [3001]

    occ_hit = find_point_occluder(
        [
            {'windowId': 9001, 'owner': 'Chrome', 'layer': 0, 'alpha': 1.0, 'x': 100, 'y': 100, 'width': 500, 'height': 500},
            {'windowId': 9002, 'owner': 'ToDesk', 'layer': 0, 'alpha': 1.0, 'x': 100, 'y': 100, 'width': 800, 'height': 600},
        ],
        target_wid=9002,
        click_x=200,
        click_y=200,
    )
    assert occ_hit and occ_hit['windowId'] == 9001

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
                pg_deliv = build_ps_delivery_units(f.read())
            assert pg_deliv['chunked'] is True, f'Expected chunked PG delivery: {pg_deliv}'
            assert 1 <= pg_deliv['data_chunks'] <= MAX_CHUNK_COUNT, f"PG probe chunks out of range: {pg_deliv['data_chunks']}"
            assert all(len(u) <= CHUNK_DATA_MAX_CHARS for u in pg_deliv['units'][:-1]), 'PG data chunk exceeded max length'
            assert len(pg_deliv['units'][-1]) <= CHUNK_FINAL_MAX_CHARS, 'PG final chunk exceeded max length'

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
