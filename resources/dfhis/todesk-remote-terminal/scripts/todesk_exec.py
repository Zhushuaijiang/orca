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


class DesktopOpsLockTimeoutError(TimeoutError):
    """Raised when the shared `~/.cache/his-desktop-ops.lock` mutex cannot be acquired in time."""


def get_desktop_ops_lock_path():
    override = os.environ.get('HIS_DESKTOP_OPS_LOCK_PATH', '').strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    return os.path.join(os.path.expanduser('~'), '.cache', 'his-desktop-ops.lock')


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


def _is_desktop_lock_inherited_from_parent():
    raw = os.environ.get('HIS_DESKTOP_OPS_LOCK_HELD', '').strip()
    if not raw:
        return False
    try:
        return int(raw) == os.getppid()
    except (ValueError, TypeError):
        return False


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
def desktop_ops_lock(owner='his-remote-ops', timeout_sec=None, lock_path=None):
    """Cross-platform, thread-safe, in-process reentrant mutex shared with `desktop-cua`.

    Invariants:
      1. Never unlinks the lock file on release (prevents POSIX inode drift).
      2. Opens with O_CREAT | O_RDWR (never truncates).
      3. Windows locks byte 0 only after lseek(0); holder JSON is padded at offset 16 (no ftruncate).
      4. Skips OS lock only when inherited from direct parent (`HIS_DESKTOP_OPS_LOCK_HELD == ppid`).
    """
    if _is_desktop_lock_inherited_from_parent():
        yield
        return

    path = os.path.abspath(os.path.expanduser(lock_path or get_desktop_ops_lock_path()))
    norm_path = os.path.normcase(path)
    timeout = _get_desktop_ops_lock_timeout_sec() if timeout_sec is None else max(0.05, float(timeout_sec))
    tid = threading.get_ident()

    with _DESKTOP_LOCK_GUARD:
        entry = _DESKTOP_LOCK_STATE.get(norm_path)
        if entry is not None and entry['tid'] == tid:
            entry['depth'] += 1
            reentered = True
        else:
            reentered = False

    if reentered:
        try:
            yield
        finally:
            with _DESKTOP_LOCK_GUARD:
                entry = _DESKTOP_LOCK_STATE.get(norm_path)
                if entry is not None and entry['tid'] == tid:
                    entry['depth'] -= 1
                    if entry['depth'] <= 0:
                        fd_to_close = entry['fd']
                        del _DESKTOP_LOCK_STATE[norm_path]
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
    deadline = time.monotonic() + timeout
    try:
        while True:
            with _DESKTOP_LOCK_GUARD:
                existing = _DESKTOP_LOCK_STATE.get(norm_path)
                if existing is not None:
                    # Held by another thread in this process — must wait (no cross-thread penetration)
                    pass
                elif _try_os_desktop_lock(fd):
                    _ensure_lock_header_bytes(fd)
                    _write_desktop_lock_holder_meta(fd, owner)
                    _DESKTOP_LOCK_STATE[norm_path] = {'depth': 1, 'fd': fd, 'tid': tid}
                    acquired = True
                    break
            if time.monotonic() >= deadline:
                holder = _read_desktop_lock_holder_meta(path)
                holder_desc = json.dumps(holder, ensure_ascii=True) if holder else 'unknown'
                raise DesktopOpsLockTimeoutError(
                    f'DESKTOP_OPS_LOCK_TIMEOUT: Timed out after {timeout:.1f}s waiting for '
                    f'shared desktop mutex ({path}); current holder={holder_desc}'
                )
            time.sleep(0.05)
        yield
    finally:
        if acquired:
            with _DESKTOP_LOCK_GUARD:
                entry = _DESKTOP_LOCK_STATE.get(norm_path)
                if entry is not None and entry['tid'] == tid:
                    entry['depth'] -= 1
                    if entry['depth'] <= 0:
                        fd_to_close = entry['fd']
                        del _DESKTOP_LOCK_STATE[norm_path]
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
            let name = w[kCGWindowName as String] as? String ?? ""
            let layer = w[kCGWindowLayer as String] as? Int ?? 0
            let bounds = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
            let x = Int((bounds["X"] as? NSNumber)?.doubleValue ?? 0)
            let y = Int((bounds["Y"] as? NSNumber)?.doubleValue ?? 0)
            let width = Int((bounds["Width"] as? NSNumber)?.doubleValue ?? 0)
            let height = Int((bounds["Height"] as? NSNumber)?.doubleValue ?? 0)
            windows.append([
                "windowId": wid,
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
    if secret_value and len(secret_value) >= 2:
        out = out.replace(secret_value, '***REDACTED***')
    out = re.sub(r'(?i)(Authorization\s*[:=]\s*(?:Basic|Bearer)\s+)[A-Za-z0-9._+/=-]{6,}', r'\1***REDACTED***', out)
    out = re.sub(r'(?i)(accessToken=)[^&\s\'"]+', r'\1***REDACTED***', out)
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


def score_todesk_window(w, title_substr=None, paired_aliases=None):
    """Rank candidate ToDesk windows across macOS and Windows.

    On macOS when AX metadata is present, `apInside` (`AXActivationPoint` inside the window bounds)
    strictly distinguishes real Remote Terminal windows from Remote Desktop GUI windows sharing
    the exact same device title.
    """
    if w.get('layer', 0) != 0:
        return -1
    if w.get('minimized') is True:
        return -1
    width = int(w.get('width', 0))
    height = int(w.get('height', 0))
    if width < 360 or height < 240:
        return -1
    title = str(w.get('title', '')).strip()
    low = title.lower()
    if title_substr:
        needle = title_substr.lower()
        companion_alias = f'[{title}]的终端'.lower()
        if needle not in low and needle not in companion_alias:
            return -1
    if low == 'todesk':
        return 10

    paired = paired_aliases or set()
    area_bonus = min(width * height // 10000, 200)
    z_bonus = max(0, 20 - int(w.get('zIndex', 0)) * 5)
    ap_inside = w.get('apInside')  # None when AX metadata unavailable (e.g., Windows)
    subrole = str(w.get('subrole', ''))

    m = MANAGER_TITLE_RE.match(title)
    if m and m.group(1).strip() in paired:
        return 200 + z_bonus

    if title in paired:
        if ap_inside is False:
            # Same-name Remote Desktop GUI window whose AXActivationPoint falls outside its frame
            return -1
        if ap_inside is True:
            std_bonus = 100 if subrole == 'AXStandardWindow' else 0
            return 1600 + std_bonus + area_bonus + z_bonus
        return 1200 + area_bonus + z_bonus

    if '终端' in title or 'terminal' in low or 'powershell' in low:
        ax_bonus = 200 if ap_inside is True else 0
        return 1000 + ax_bonus + area_bonus + z_bonus

    if ap_inside is False:
        return -1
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
    for idx, w in enumerate(windows):
        if 'zIndex' not in w:
            w = dict(w, zIndex=idx)
        sc = score_todesk_window(w, title_substr=title_substr, paired_aliases=paired)
        if sc >= 100:
            scored.append((sc, w))
    if not scored:
        return None
    scored.sort(key=lambda item: item[0], reverse=True)
    return scored[0][1]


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
            windows.append({
                'windowId': int(hwnd),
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
    best = None
    if window_id:
        for w in windows:
            if int(w.get('windowId', 0)) == int(window_id):
                best = w
                break
    if best is None:
        best = select_best_window(windows, title_substr=window_title)
    if not best:
        raise RuntimeError('No active ToDesk terminal/session window found (is only the ToDesk device list open?)')
    return best, compute_safe_geometry(best), state


def resolve_target_geometry(args, need_click=True, need_rect=True):
    use_auto = getattr(args, 'auto_window', False)
    click_x = getattr(args, 'click_x', None)
    click_y = getattr(args, 'click_y', None)
    rect_str = getattr(args, 'rect', None)
    window_id = getattr(args, 'window_id', None)
    title_match = getattr(args, 'window_title', None)

    explicit_rect = bool(rect_str)
    if use_auto or (need_click and (click_x is None or click_y is None)) or (need_rect and not rect_str and not window_id):
        if not use_auto and not window_id:
            raise ValueError('Provide explicit --click-x/--click-y/--rect (or --window-id) or pass --auto-window')
        state = query_preflight_state()
        windows = state.get('windows', [])
        best = None
        if window_id:
            for w in windows:
                if int(w.get('windowId', 0)) == int(window_id):
                    best = w
                    break
        if best is None:
            best = select_best_window(windows, title_substr=title_match)
        if not best:
            raise RuntimeError('No active ToDesk terminal/session window found (is only the ToDesk device list open?)')
        geom = compute_safe_geometry(best)
        if click_x is None:
            click_x = geom['click_x']
        if click_y is None:
            click_y = geom['click_y']
        if not rect_str:
            rect_str = geom['rect_str']
        if not window_id and not explicit_rect and geom['window_id'] > 0:
            window_id = geom['window_id']
        print(
            f"AUTO_WINDOW_SELECTED wid={geom['window_id']} title={best.get('title','')!r} "
            f"click={click_x},{click_y} rect={rect_str}"
        )

    rect_tuple = parse_rect(rect_str) if (need_rect and rect_str) else None
    return click_x, click_y, rect_tuple, int(window_id or 0)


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

    with desktop_ops_lock(owner='his-remote-ops'):
        return _execute_clipboard_channel_locked(
            command=command,
            mode=mode,
            shell=shell,
            secret_value=secret_value,
            secret_var=secret_var,
            window_title=window_title,
            window_id=window_id,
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
        )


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
):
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
                iw, ih = get_image_size_mac(raw_win)
                crop_h = max(160, int(ih * 0.89))
                crop_w = max(200, int(iw * 0.99))
                subprocess.run(['sips', '-c', str(crop_h), str(crop_w), raw_win, '--out', term_png], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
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
    if transport in ('clipboard', 'qrun'):
        secret_val = None
        if args.secret_env:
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

    steps = []
    if args.secret_env:
        try:
            open_cmd, sec_bytes = load_secret_from_env(args.secret_env, args.secret_var)
        except ValueError as exc:
            sys.stderr.write(f'{exc}\n')
            return 2
        steps.append((open_cmd, 1350))
        steps.append((sec_bytes, 700))

    try:
        with desktop_ops_lock(owner='his-remote-ops'):
            try:
                click_x, click_y, rect_tuple, window_id = resolve_target_geometry(args, need_click=True, need_rect=True)
            except Exception as exc:
                sys.stderr.write(f'{exc}\n')
                return 2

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
                print(f'SCRIPT_SHA256={digest} WRAPPER_CHARS={len(wrapper_cmd)}')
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
    except DesktopOpsLockTimeoutError as exc:
        sys.stderr.write(f'{exc}\n')
        return 2


def cmd_run_clip(args):
    cmd_text = sys.stdin.read() if args.stdin else (args.command or '')
    if not cmd_text.strip():
        sys.stderr.write('Provide a command argument or pass --stdin.\n')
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
    except DesktopOpsLockTimeoutError as exc:
        sys.stderr.write(f'[todesk_exec] ERROR: {exc}\n')
        return 2
    if not res.get('ok'):
        sys.stderr.write(f"[todesk_exec] ERROR: {res.get('error')}\n")
        return 2
    if res.get('output'):
        print(res['output'])
    return int(res.get('exitCode', 0))


def cmd_capture(args):
    try:
        _, _, rect_tuple, window_id = resolve_target_geometry(args, need_click=False, need_rect=True)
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
    capture_terminal_output(rect_tuple, window_id, term_png, big_png)
    return 0


def cmd_paste_secret(args):
    raw = os.environ.get(args.env_var, '')
    payload = raw.encode('utf-8')
    if not payload or any(c in payload for c in (b'\r', b'\n', b'\x00')):
        sys.stderr.write(f'Missing or invalid single-line secret in env var {args.env_var}\n')
        return 2

    try:
        with desktop_ops_lock(owner='his-remote-ops'):
            try:
                click_x, click_y, _, window_id = resolve_target_geometry(args, need_click=True, need_rect=False)
            except Exception as exc:
                sys.stderr.write(f'{exc}\n')
                return 2

            rc, still_front = paste_and_enter_sequence(
                [(payload, args.wait_ms)],
                click_x,
                click_y,
                window_id,
                args.activate,
                restore_clipboard=True,
                restore_cursor=True,
                restore_focus=args.activate,
            )
    except DesktopOpsLockTimeoutError as exc:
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
        {'windowId': 10, 'zIndex': 0, 'layer': 0, 'x': 1065, 'y': 225, 'width': 900, 'height': 568, 'title': 'ToDesk'},
        {'windowId': 11, 'zIndex': 1, 'layer': 0, 'x': 1083, 'y': 60, 'width': 866, 'height': 832, 'title': 'Windows-R0X0W6'},
        {'windowId': 12, 'zIndex': 2, 'layer': 0, 'x': 1190, 'y': 475, 'width': 640, 'height': 522, 'title': '[现场]的终端'},
    ]
    best1 = select_best_window(mock_windows_standalone)
    assert best1 and best1['title'] == '[现场]的终端', f'Expected standalone terminal window, got {best1}'
    assert select_best_window([mock_windows_standalone[0]]) is None, 'Launcher window must never be auto-clicked'

    mock_windows_paired = [
        {'windowId': 12997, 'zIndex': 0, 'layer': 0, 'x': 979, 'y': 66, 'width': 941, 'height': 894, 'title': '医院A'},
        {'windowId': 12980, 'zIndex': 1, 'layer': 0, 'x': 1151, 'y': 758, 'width': 900, 'height': 568, 'title': 'ToDesk'},
        {'windowId': 12994, 'zIndex': 2, 'layer': 0, 'x': 1242, 'y': 554, 'width': 640, 'height': 522, 'title': '[医院A]的终端'},
    ]
    best2 = select_best_window(mock_windows_paired)
    assert best2 and best2['windowId'] == 12997 and best2['title'] == '医院A', f'Expected opened tab window 医院A, got {best2}'

    # AXActivationPoint discrimination: Remote Desktop GUI (apInside=False) vs real Terminal (apInside=True)
    mock_windows_ax = [
        {'windowId': 2001, 'zIndex': 0, 'layer': 0, 'x': 0, 'y': 25, 'width': 1440, 'height': 900, 'title': '医院B', 'subrole': 'AXStandardWindow', 'minimized': False, 'apInside': False},
        {'windowId': 2002, 'zIndex': 1, 'layer': 0, 'x': 300, 'y': 120, 'width': 860, 'height': 620, 'title': '医院B', 'subrole': 'AXStandardWindow', 'minimized': False, 'apInside': True},
        {'windowId': 2003, 'zIndex': 2, 'layer': 0, 'x': 500, 'y': 400, 'width': 640, 'height': 520, 'title': '[医院B]的终端', 'subrole': 'AXStandardWindow', 'minimized': False, 'apInside': True},
    ]
    best_ax = select_best_window(mock_windows_ax)
    assert best_ax and best_ax['windowId'] == 2002, f'Expected AX-verified terminal 2002, got {best_ax}'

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
