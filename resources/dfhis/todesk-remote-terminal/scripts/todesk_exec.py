#!/usr/bin/env python3
"""Cross-platform (macOS + Windows) ToDesk remote PowerShell executor & preflight helper.

Works out-of-the-box with Python 3 standard library ONLY (zero pip dependencies) on:
  - macOS: Cocoa/CoreGraphics Swift bridge + pbcopy/pbpaste + screencapture (-l wid / -R) + sips
  - Windows: Win32 ctypes (user32/kernel32) + PowerShell System.Drawing capture & clipboard,
             sending Ctrl+V (Windows ToDesk) instead of Cmd+V (macOS ToDesk)

Subcommands:
  preflight     Check capture capability, lock state, frontmost app, list ToDesk windows
                (distinguishing opened Terminal Tab windows from `[<alias>]的终端` manager dialogs
                and Remote Desktop GUI), and print recommended flags.
  run-ps        Lint .ps1 with pscheck.py -> wrap in Base64 (+ auto Deflate >2KB) + SHA-256 ->
                optionally inject `$global:sec` via `--secret-env` in one shot ->
                verify ToDesk is frontmost & unlocked -> click + paste + Return ->
                restore clipboard -> capture window/region & upscale.
  capture       Passive read-only terminal window/region screenshot + upscale (ZERO clicks,
                ZERO clipboard/keystroke actions) for waiting on slow probes.
  paste-secret  Read secret from an environment variable (never argv!) and paste into an
                active `Read-Host -AsSecureString` prompt without echo, restoring clipboard.
  selftest      Offline cross-platform self-test of window ranking, Deflate wrapper,
                build_pg_probe.py, hospital_env_runner.py, and pscheck.py.
"""
import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import zlib

IS_WINDOWS = (os.name == 'nt')
IS_MAC = (sys.platform == 'darwin')

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PSCHECK_PATH = os.path.join(SCRIPT_DIR, 'pscheck.py')
BUILD_PG_PATH = os.path.join(SCRIPT_DIR, 'build_pg_probe.py')
ENV_RUNNER_PATH = os.path.join(SCRIPT_DIR, 'hospital_env_runner.py')

MANAGER_TITLE_RE = re.compile(r'^\[(.+)\]的终端$')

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


# ---------------- Platform-Agnostic Ranking & Wrapper ----------------

def parse_rect(rect_str):
    parts = [int(x.strip()) for x in rect_str.split(',')]
    if len(parts) != 4 or parts[2] <= 0 or parts[3] <= 0:
        raise ValueError(f'Invalid --rect {rect_str!r}, expected x,y,w,h with positive w,h')
    return parts


def find_paired_terminal_aliases(windows):
    """Detect aliases where BOTH `[<alias>]的终端` (ToDesk Remote Terminal manager dialog)
    AND `<alias>` (actual opened Remote Terminal tab window) are on screen simultaneously."""
    manager_aliases = set()
    plain_titles = set()
    for w in windows:
        if w.get('layer', 0) != 0:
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


def score_todesk_window(w, title_substr=None, paired_aliases=None):
    """Rank candidate ToDesk windows across macOS and Windows."""
    if w.get('layer', 0) != 0:
        return -1
    width = int(w.get('width', 0))
    height = int(w.get('height', 0))
    if width < 360 or height < 240:
        return -1
    title = str(w.get('title', '')).strip()
    low = title.lower()
    if title_substr and title_substr.lower() not in low:
        return -1
    if low == 'todesk':
        return 10

    paired = paired_aliases or set()
    area_bonus = min(width * height // 10000, 200)
    z_bonus = max(0, 20 - int(w.get('zIndex', 0)) * 5)

    m = MANAGER_TITLE_RE.match(title)
    if m and m.group(1).strip() in paired:
        return 200 + z_bonus

    if title in paired:
        return 1200 + area_bonus + z_bonus

    if '终端' in title or 'terminal' in low or 'powershell' in low:
        return 1000 + area_bonus + z_bonus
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


# ---------------- Windows Native Backend (ctypes + PowerShell .NET) ----------------

def _win_proc_name_from_hwnd(hwnd):
    import ctypes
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
    import ctypes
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
    )


def _win_paste_and_enter_sequence(steps, click_x, click_y, window_id, activate):
    import ctypes
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        pass
    user32 = ctypes.windll.user32
    if activate and window_id:
        user32.ShowWindow(window_id, 9)  # SW_RESTORE
        user32.SetForegroundWindow(window_id)
        time.sleep(0.45)

    fg_proc = _win_proc_name_from_hwnd(user32.GetForegroundWindow())
    if 'todesk' not in fg_proc.lower():
        sys.stderr.write('FOREGROUND_APP_MISMATCH_BEFORE_CLICK\n')
        return 2, False

    old_clip = _win_get_clipboard_text()
    still_front = False
    try:
        for step_idx, (payload_bytes, wait_ms) in enumerate(steps):
            _win_set_clipboard_bytes(payload_bytes)
            if step_idx == 0:
                user32.SetCursorPos(int(click_x), int(click_y))
                user32.mouse_event(0x0002, 0, 0, 0, 0)  # MOUSEEVENTF_LEFTDOWN
                time.sleep(0.08)
                user32.mouse_event(0x0004, 0, 0, 0, 0)  # MOUSEEVENTF_LEFTUP
                time.sleep(0.35)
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
        try:
            _win_set_clipboard_bytes(old_clip)
        except Exception:
            try:
                _win_set_clipboard_bytes(b' ')
            except Exception:
                pass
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
    subprocess.run(['powershell', '-NoProfile', '-Command', ps_cap], env=env, check=True)
    print(f'TERM_IMAGE={term_png}')
    print(f'TERM_UPSCALED={big_png}')


# ---------------- Unified OS Dispatchers ----------------

def run_swift(code):
    return subprocess.run(['swift', '-suppress-warnings', '-e', code], capture_output=True, text=True)


def query_preflight_state():
    if IS_WINDOWS:
        return _win_query_preflight_state()
    if not IS_MAC:
        raise RuntimeError(f'Live ToDesk GUI automation supports macOS and Windows (current: {sys.platform})')
    res = run_swift(PREFLIGHT_SWIFT)
    if res.returncode != 0:
        raise RuntimeError(res.stderr.strip() or 'swift preflight failed')
    return json.loads(res.stdout.strip())


def activate_todesk():
    res = run_swift(ACTIVATE_TODESK_SWIFT)
    if res.returncode != 0 or 'todesk' not in res.stdout.lower():
        subprocess.run(
            ['osascript', '-e', 'tell application "ToDesk" to activate'],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        time.sleep(0.6)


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


def cmd_preflight(args):
    try:
        state = query_preflight_state()
    except Exception as exc:
        sys.stderr.write(f'{exc}\n')
        return 1

    print(f"HOST_OS={'windows' if IS_WINDOWS else ('macos' if IS_MAC else sys.platform)}")
    print(f"SCREEN_CAPTURE_ACCESS={str(state['screenCaptureAccess']).lower()}")
    print(f"SCREEN_LOCKED={str(state['screenLocked']).lower()}")
    print(f"FRONTMOST_APP={state['frontmostApp']}")
    for w in state.get('windows', []):
        print(
            f"TODESK_WIN wid={w.get('windowId',0)} z={w.get('zIndex',0)} layer={w['layer']} "
            f"pos={w['x']},{w['y']} size={w['width']}x{w['height']} title={w['title']}"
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
            # Capture primary virtual screen bounds on Windows
            import ctypes
            sw = ctypes.windll.user32.GetSystemMetrics(0)
            sh = ctypes.windll.user32.GetSystemMetrics(1)
            _win_capture_rect((0, 0, max(800, sw), max(600, sh)), args.preview, args.preview)
        else:
            raw_tmp = args.preview + '.raw.png'
            sc = subprocess.run(['screencapture', '-x', raw_tmp])
            if sc.returncode != 0:
                print('PREVIEW_CAPTURE_FAILED (ensure command runs outside sandbox and Screen Recording is granted)', file=sys.stderr)
                return 1
            try:
                subprocess.run(['sips', '-Z', '1280', raw_tmp, '--out', args.preview], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            finally:
                if os.path.exists(raw_tmp):
                    os.remove(raw_tmp)
        print(f'PREVIEW_SAVED={args.preview}')
    return 0


def paste_and_enter_sequence(steps, click_x, click_y, window_id, activate):
    if IS_WINDOWS:
        return _win_paste_and_enter_sequence(steps, click_x, click_y, window_id, activate)
    if activate:
        activate_todesk()

    old_clipboard = subprocess.check_output(['pbpaste'])
    still_front = False
    try:
        for step_idx, (payload_bytes, wait_ms) in enumerate(steps):
            swift_code = (
                EXEC_SWIFT_TEMPLATE
                .replace('__DO_CLICK__', 'true' if step_idx == 0 else 'false')
                .replace('__CLICK_X__', str(click_x))
                .replace('__CLICK_Y__', str(click_y))
                .replace('__WAIT_USEC__', str(max(0, int(wait_ms)) * 1000))
            )
            subprocess.run(['pbcopy'], input=payload_bytes, check=True)
            proc = run_swift(swift_code)
            time.sleep(0.35)
            if proc.returncode != 0:
                sys.stderr.write(proc.stderr)
                return proc.returncode, False
            still_front = 'STILL_FRONTMOST_AFTER_WAIT=true' in proc.stdout
    finally:
        try:
            subprocess.run(['pbcopy'], input=old_clipboard, check=True)
        except Exception:
            subprocess.run(['pbcopy'], input=b'', check=False)

    return 0, still_front


def get_image_size_mac(png_path):
    res = subprocess.run(['sips', '-g', 'pixelWidth', '-g', 'pixelHeight', png_path], capture_output=True, text=True, check=True)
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
        sc = subprocess.run(['screencapture', '-x', '-o', '-l', str(window_id), raw_win], stderr=subprocess.DEVNULL)
        if sc.returncode == 0 and os.path.exists(raw_win):
            try:
                iw, ih = get_image_size_mac(raw_win)
                crop_h = max(160, int(ih * 0.89))
                crop_w = max(200, int(iw * 0.99))
                subprocess.run(['sips', '-c', str(crop_h), str(crop_w), raw_win, '--out', term_png], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                captured_by_wid = True
            finally:
                if os.path.exists(raw_win):
                    os.remove(raw_win)

    if not captured_by_wid:
        if not rect_tuple:
            raise RuntimeError(f'Window capture wid={window_id} failed and no fallback --rect available')
        x, y, w, h = rect_tuple
        subprocess.run(['screencapture', '-x', '-R', f'{x},{y},{w},{h}', term_png], check=True)

    tw, th = get_image_size_mac(term_png)
    up_w = max(tw * 2, 1800) if tw < 1600 else tw
    up_h = int(round(th * (up_w / float(tw))))
    subprocess.run(['sips', '-z', str(up_h), str(up_w), term_png, '--out', big_png], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print(f'TERM_IMAGE={term_png}')
    print(f'TERM_UPSCALED={big_png}')


def load_secret_from_env(env_var, var_name='sec'):
    if not re.match(r'^[A-Za-z_][A-Za-z0-9_]*$', var_name):
        raise ValueError(f'Invalid PowerShell variable name: {var_name!r}')
    raw = os.environ.get(env_var, '')
    secret_bytes = raw.encode('utf-8')
    if not secret_bytes or any(c in secret_bytes for c in (b'\r', b'\n', b'\x00')):
        raise ValueError(f'Missing or invalid single-line secret in env var {env_var}')
    open_prompt_ps = (
        f"Set-PSReadLineOption -HistorySaveStyle SaveNothing -ErrorAction SilentlyContinue; "
        f"Clear-Host; $global:{var_name} = Read-Host -AsSecureString 'InputSecret'"
    ).encode('ascii')
    open_wrapper, _ = build_ps_wrapper(open_prompt_ps)
    return open_wrapper.encode('utf-8'), secret_bytes


def cmd_run_ps(args):
    lint = subprocess.run(
        [sys.executable, '-I', '-X', 'utf8', PSCHECK_PATH, args.script],
        capture_output=True,
        encoding='utf-8',
        errors='replace',
    )
    sys.stdout.write(lint.stdout)
    if lint.returncode != 0:
        sys.stderr.write('ABORTED: pscheck.py failed; nothing was sent to ToDesk.\n')
        return 3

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
        click_x, click_y, rect_tuple, window_id = resolve_target_geometry(args, need_click=True, need_rect=True)
    except Exception as exc:
        sys.stderr.write(f'{exc}\n')
        return 2

    with open(args.script, 'rb') as f:
        payload = f.read()

    wrapper_cmd, digest = build_ps_wrapper(payload)
    steps.append((wrapper_cmd.encode('utf-8'), args.wait_ms))

    rc, still_front = paste_and_enter_sequence(steps, click_x, click_y, window_id, args.activate)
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
        click_x, click_y, _, window_id = resolve_target_geometry(args, need_click=True, need_rect=False)
    except Exception as exc:
        sys.stderr.write(f'{exc}\n')
        return 2

    rc, still_front = paste_and_enter_sequence([(payload, args.wait_ms)], click_x, click_y, window_id, args.activate)
    if rc != 0:
        return rc
    print(f'SECRET_SUBMITTED_FROM_ENV={args.env_var} STILL_FRONTMOST={still_front}')
    return 0


def cmd_selftest(args):
    tpl_dir = os.path.join(os.path.dirname(SCRIPT_DIR), 'templates')
    tpl_files = sorted(
        os.path.join(tpl_dir, f) for f in os.listdir(tpl_dir) if f.endswith('.ps1')
    )
    r1 = subprocess.run([sys.executable, '-I', PSCHECK_PATH, '--selftest'], capture_output=True, text=True)
    if r1.returncode != 0:
        raise AssertionError(f'pscheck --selftest failed: {r1.stdout} {r1.stderr}')
    r2 = subprocess.run([sys.executable, '-I', PSCHECK_PATH, *tpl_files], capture_output=True, text=True)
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

    geom = compute_safe_geometry(best2)
    rx, ry, rw, rh = parse_rect(geom['rect_str'])
    assert rx > best2['x'] and ry >= best2['y'] + 30
    assert (ry + rh) <= (best2['y'] + best2['height'] - 40), 'Must strip 42px bottom quick-command bar'
    assert rx < geom['click_x'] < rx + rw and ry < geom['click_y'] < ry + rh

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
            )
            assert r_pg.returncode == 0, f'build_pg_probe failed: {r_pg.stdout} {r_pg.stderr}'
            r_chk = subprocess.run([sys.executable, '-I', PSCHECK_PATH, out_ps1], capture_output=True, text=True)
            assert r_chk.returncode == 0, f'pscheck on generated pg probe failed: {r_chk.stdout} {r_chk.stderr}'

    if os.path.isfile(ENV_RUNNER_PATH):
        r_env = subprocess.run([sys.executable, '-I', ENV_RUNNER_PATH, 'selftest'], capture_output=True, text=True)
        assert r_env.returncode == 0, f'hospital_env_runner selftest failed: {r_env.stdout} {r_env.stderr}'

    result = {
        'ok': True,
        'hostOs': 'windows' if IS_WINDOWS else ('macos' if IS_MAC else sys.platform),
        'templatesVerified': len(tpl_files),
        'standaloneSelected': best1['title'],
        'pairedSelected': best2['title'],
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

    rp = sub.add_parser('run-ps', help='Lint, Base64/Deflate+SHA256 wrap, execute .ps1 in ToDesk, and capture output')
    rp.add_argument('script', help='Path to local ASCII .ps1 file')
    rp.add_argument('output_prefix', help='Output prefix for <prefix>_term.png and <prefix>_term_big.png')
    rp.add_argument('--window-id', type=int, help='Target ToDesk window ID (CGWindowNumber on macOS / HWND on Windows)')
    rp.add_argument('--click-x', type=int, help='Safe X coordinate inside remote PowerShell window')
    rp.add_argument('--click-y', type=int, help='Safe Y coordinate inside remote PowerShell window')
    rp.add_argument('--rect', help='Fallback/explicit terminal crop rectangle x,y,w,h (no spaces)')
    rp.add_argument('--auto-window', action='store_true', help='Auto-select active ToDesk terminal window geometry & windowId')
    rp.add_argument('--window-title', help='Optional substring to filter ToDesk window title with --auto-window')
    rp.add_argument('--secret-env', help='Optional env var name to atomically inject into $global:<secret-var> via Read-Host -AsSecureString before running script')
    rp.add_argument('--secret-var', default='sec', help='Global SecureString variable name when --secret-env is used (default: sec)')
    rp.add_argument('--wait-ms', type=int, default=5000, help='Milliseconds to wait after pressing Return before capture')
    rp.add_argument('--activate', action='store_true', help='Activate ToDesk before clicking (ONLY when user is not using the computer)')
    rp.set_defaults(func=cmd_run_ps)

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
