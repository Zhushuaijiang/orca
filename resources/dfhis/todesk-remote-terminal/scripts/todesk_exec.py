#!/usr/bin/env python3
"""Atomic macOS ToDesk remote PowerShell executor & preflight helper.

Subcommands:
  preflight     Check macOS Screen Recording permission, screen lock state, frontmost app,
                list ToDesk window positions/sizes (preferring independent Remote Terminal
                windows like `[xxx]的终端` over Remote Desktop GUI), and print recommended
                `--click-x/--click-y/--rect` coordinates (or use `--auto-window`).
  run-ps        Lint .ps1 with pscheck.py -> wrap in Base64 + SHA-256 verification ->
                verify ToDesk is frontmost & unlocked -> click + explicit Cmd+V + Return ->
                restore clipboard -> capture cropped terminal region & upscale via sips.
  capture       Passive read-only terminal region screenshot + sips upscale (ZERO clicks,
                ZERO clipboard/keystroke actions) for waiting on slow probes or post-focus-loss check.
  paste-secret  Read secret from an environment variable (never argv!) and paste into an
                active `Read-Host -AsSecureString` prompt without echo, restoring clipboard.
  selftest      Offline self-test of window geometry calculation, wrapper generation, and pscheck.py.
"""
import argparse
import base64
import hashlib
import json
import os
import subprocess
import sys
import time

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PSCHECK_PATH = os.path.join(SCRIPT_DIR, 'pscheck.py')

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
    for w in list {
        let owner = w[kCGWindowOwnerName as String] as? String ?? ""
        if owner.lowercased().contains("todesk") {
            let name = w[kCGWindowName as String] as? String ?? ""
            let layer = w[kCGWindowLayer as String] as? Int ?? 0
            let bounds = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
            let x = Int((bounds["X"] as? NSNumber)?.doubleValue ?? 0)
            let y = Int((bounds["Y"] as? NSNumber)?.doubleValue ?? 0)
            let width = Int((bounds["Width"] as? NSNumber)?.doubleValue ?? 0)
            let height = Int((bounds["Height"] as? NSNumber)?.doubleValue ?? 0)
            windows.append([
                "layer": layer,
                "x": x,
                "y": y,
                "width": width,
                "height": height,
                "title": name
            ])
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

guard NSWorkspace.shared.frontmostApplication?.localizedName == "ToDesk" else {
    fputs("FOREGROUND_APP_MISMATCH_BEFORE_CLICK\n", stderr)
    exit(2)
}

let s = CGEventSource(stateID: .combinedSessionState)
let p = CGPoint(x: __CLICK_X__, y: __CLICK_Y__)
CGEvent(mouseEventSource: s, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
usleep(100000)
CGEvent(mouseEventSource: s, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
usleep(500000)

guard NSWorkspace.shared.frontmostApplication?.localizedName == "ToDesk" else {
    fputs("FOREGROUND_APP_MISMATCH_AFTER_CLICK\n", stderr)
    exit(3)
}

// Explicit Command key down/up prevents ToDesk from dropping the modifier and typing literal 'v'
let cmdDown = CGEvent(keyboardEventSource: s, virtualKey: 55, keyDown: true)
cmdDown?.flags = .maskCommand
cmdDown?.post(tap: .cghidEventTap)
usleep(150000)
postKey(9, .maskCommand)
let cmdUp = CGEvent(keyboardEventSource: s, virtualKey: 55, keyDown: false)
cmdUp?.post(tap: .cghidEventTap)
usleep(800000)

postKey(36)
usleep(__WAIT_USEC__)

let stillFront = (NSWorkspace.shared.frontmostApplication?.localizedName == "ToDesk")
print("STILL_FRONTMOST_AFTER_WAIT=\(stillFront)")
'''


def parse_rect(rect_str):
    parts = [int(x.strip()) for x in rect_str.split(',')]
    if len(parts) != 4 or parts[2] <= 0 or parts[3] <= 0:
        raise ValueError(f'Invalid --rect {rect_str!r}, expected x,y,w,h with positive w,h')
    return parts


def score_todesk_window(w, title_substr=None):
    """Rank candidate ToDesk windows:
    1. Layer 0 normal windows >= 360x240 only
    2. Optional user substring filter
    3. Independent ToDesk Remote Terminal (`终端` / `terminal` / `powershell`) beats Remote Desktop (`Windows-`)
    4. Exclude main ToDesk device-list launcher window (`title == 'ToDesk'`) when session windows exist
    """
    if w.get('layer', 0) != 0:
        return -1
    width = int(w.get('width', 0))
    height = int(w.get('height', 0))
    if width < 360 or height < 240:
        return -1
    title = str(w.get('title', ''))
    low = title.lower()
    if title_substr and title_substr.lower() not in low:
        return -1
    if title.strip() == 'ToDesk':
        return 10  # Launcher/device list fallback only if nothing else matches
    if '终端' in title or 'terminal' in low or 'powershell' in low:
        return 1000 + min(width * height // 10000, 200)
    return 500 + min(width * height // 10000, 200)


def compute_safe_geometry(w):
    """Given window bounds {x, y, width, height}, compute safe click point & cropped terminal rect
    that strips ToDesk's top title/toolbar (~36px) and thin borders."""
    x = int(w['x'])
    y = int(w['y'])
    width = int(w['width'])
    height = int(w['height'])
    top_inset = min(38, max(28, height // 16))
    bottom_inset = 8
    side_inset = 4
    crop_x = x + side_inset
    crop_y = y + top_inset
    crop_w = max(200, width - side_inset * 2)
    crop_h = max(160, height - top_inset - bottom_inset)
    click_x = crop_x + crop_w // 2
    click_y = crop_y + int(crop_h * 0.55)
    return {
        'click_x': click_x,
        'click_y': click_y,
        'rect': (crop_x, crop_y, crop_w, crop_h),
        'rect_str': f'{crop_x},{crop_y},{crop_w},{crop_h}',
    }


def build_ps_wrapper(payload_bytes):
    encoded = base64.b64encode(payload_bytes).decode('ascii')
    digest = hashlib.sha256(payload_bytes).hexdigest()
    wrapper_cmd = (
        '$b=[Convert]::FromBase64String("' + encoded + '");'
        '$h=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace("-","").ToLower();'
        'if($h -ne "' + digest + '"){throw "SCRIPT_HASH_MISMATCH"};'
        '$s=[Text.Encoding]::UTF8.GetString($b);Invoke-Expression $s'
    )
    return wrapper_cmd, digest


def query_preflight_state():
    res = subprocess.run(['swift', '-e', PREFLIGHT_SWIFT], capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(res.stderr.strip() or 'swift preflight failed')
    return json.loads(res.stdout.strip())


def select_best_window(windows, title_substr=None):
    scored = []
    for w in windows:
        sc = score_todesk_window(w, title_substr=title_substr)
        if sc >= 100:  # Must be an actual session window, never click the device-list launcher!
            scored.append((sc, w))
    if not scored:
        return None
    scored.sort(key=lambda item: item[0], reverse=True)
    return scored[0][1]


def resolve_target_geometry(args, need_click=True, need_rect=True):
    use_auto = getattr(args, 'auto_window', False)
    click_x = getattr(args, 'click_x', None)
    click_y = getattr(args, 'click_y', None)
    rect_str = getattr(args, 'rect', None)
    title_match = getattr(args, 'window_title', None)

    if use_auto or (need_click and (click_x is None or click_y is None)) or (need_rect and not rect_str):
        if not use_auto:
            raise ValueError('Provide explicit --click-x/--click-y/--rect or pass --auto-window')
        state = query_preflight_state()
        best = select_best_window(state.get('windows', []), title_substr=title_match)
        if not best:
            raise RuntimeError('No active ToDesk terminal/session window found (is only the ToDesk device list open?)')
        geom = compute_safe_geometry(best)
        if click_x is None:
            click_x = geom['click_x']
        if click_y is None:
            click_y = geom['click_y']
        if not rect_str:
            rect_str = geom['rect_str']
        print(f"AUTO_WINDOW_SELECTED title={best.get('title','')!r} click={click_x},{click_y} rect={rect_str}")

    rect_tuple = parse_rect(rect_str) if need_rect else None
    return click_x, click_y, rect_tuple


def cmd_preflight(args):
    try:
        state = query_preflight_state()
    except Exception as exc:
        sys.stderr.write(f'{exc}\n')
        return 1

    print(f"SCREEN_CAPTURE_ACCESS={str(state['screenCaptureAccess']).lower()}")
    print(f"SCREEN_LOCKED={str(state['screenLocked']).lower()}")
    print(f"FRONTMOST_APP={state['frontmostApp']}")
    for w in state.get('windows', []):
        print(
            f"TODESK_WIN layer={w['layer']} pos={w['x']},{w['y']} "
            f"size={w['width']}x{w['height']} title={w['title']}"
        )
    best = select_best_window(state.get('windows', []), title_substr=args.window_title)
    if best:
        geom = compute_safe_geometry(best)
        print(
            f"RECOMMENDED_TARGET title={best['title']!r} "
            f"--click-x {geom['click_x']} --click-y {geom['click_y']} --rect {geom['rect_str']}"
        )
    else:
        print('RECOMMENDED_TARGET=NONE (open a ToDesk Remote Terminal window first)')

    if args.preview:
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


def paste_and_enter(payload_bytes, click_x, click_y, wait_ms, activate):
    if activate:
        subprocess.run(['osascript', '-e', 'tell application "ToDesk" to activate'], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.8)

    swift_code = (
        EXEC_SWIFT_TEMPLATE
        .replace('__CLICK_X__', str(click_x))
        .replace('__CLICK_Y__', str(click_y))
        .replace('__WAIT_USEC__', str(max(0, wait_ms) * 1000))
    )

    old_clipboard = subprocess.check_output(['pbpaste'])
    try:
        subprocess.run(['pbcopy'], input=payload_bytes, check=True)
        proc = subprocess.run(['swift', '-e', swift_code], capture_output=True, text=True)
        time.sleep(0.5)
    finally:
        subprocess.run(['pbcopy'], input=old_clipboard, check=True)

    if proc.returncode != 0:
        sys.stderr.write(proc.stderr)
        return proc.returncode, False

    still_front = 'STILL_FRONTMOST_AFTER_WAIT=true' in proc.stdout
    return 0, still_front


def capture_cropped(x, y, w, h, term_png, big_png):
    rect_arg = f'{x},{y},{w},{h}'
    subprocess.run(['screencapture', '-x', '-R', rect_arg, term_png], check=True)
    up_w = max(w * 2, 1800)
    up_h = int(round(h * (up_w / float(w))))
    subprocess.run(['sips', '-z', str(up_h), str(up_w), term_png, '--out', big_png], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print(f'TERM_IMAGE={term_png}')
    print(f'TERM_UPSCALED={big_png}')


def cmd_run_ps(args):
    lint = subprocess.run([sys.executable, '-I', PSCHECK_PATH, args.script], capture_output=True, text=True)
    sys.stdout.write(lint.stdout)
    if lint.returncode != 0:
        sys.stderr.write('ABORTED: pscheck.py failed; nothing was sent to ToDesk.\n')
        return 3

    try:
        click_x, click_y, (x, y, w, h) = resolve_target_geometry(args, need_click=True, need_rect=True)
    except Exception as exc:
        sys.stderr.write(f'{exc}\n')
        return 2

    with open(args.script, 'rb') as f:
        payload = f.read()

    wrapper_cmd, digest = build_ps_wrapper(payload)

    rc, still_front = paste_and_enter(
        wrapper_cmd.encode('utf-8'),
        click_x,
        click_y,
        args.wait_ms,
        args.activate,
    )
    if rc != 0:
        return rc

    print(f'SCRIPT_SHA256={digest}')
    if not still_front:
        print(
            'WARN_FOCUS_LOST_DURING_WAIT=true (User or another app took focus during wait! '
            'Execution outcome is UNKNOWN — do NOT blindly resend mutations or logins.)',
            file=sys.stderr,
        )

    term_png = f'{args.output_prefix}_term.png'
    big_png = f'{args.output_prefix}_term_big.png'
    capture_cropped(x, y, w, h, term_png, big_png)
    return 0


def cmd_capture(args):
    try:
        _, _, (x, y, w, h) = resolve_target_geometry(args, need_click=False, need_rect=True)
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
    capture_cropped(x, y, w, h, term_png, big_png)
    return 0


def cmd_paste_secret(args):
    raw = os.environ.get(args.env_var, '')
    payload = raw.encode('utf-8')
    if not payload or any(c in payload for c in (b'\r', b'\n', b'\x00')):
        sys.stderr.write(f'Missing or invalid single-line secret in env var {args.env_var}\n')
        return 2

    try:
        click_x, click_y, _ = resolve_target_geometry(args, need_click=True, need_rect=False)
    except Exception as exc:
        sys.stderr.write(f'{exc}\n')
        return 2

    rc, still_front = paste_and_enter(
        payload,
        click_x,
        click_y,
        args.wait_ms,
        args.activate,
    )
    if rc != 0:
        return rc
    print(f'SECRET_SUBMITTED_FROM_ENV={args.env_var} STILL_FRONTMOST={still_front}')
    return 0


def cmd_selftest(args):
    # 1. Verify pscheck.py selftest + all bundled templates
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

    # 2. Verify window ranking: Remote Terminal beats Remote Desktop, launcher is ignored
    mock_windows = [
        {'layer': 0, 'x': 1065, 'y': 225, 'width': 900, 'height': 568, 'title': 'ToDesk'},
        {'layer': 0, 'x': 1083, 'y': 60, 'width': 866, 'height': 832, 'title': 'Windows-R0X0W6'},
        {'layer': 0, 'x': 1190, 'y': 475, 'width': 640, 'height': 522, 'title': '[现场]的终端'},
    ]
    best = select_best_window(mock_windows)
    assert best and best['title'] == '[现场]的终端', f'Expected Remote Terminal window, got {best}'
    assert select_best_window([mock_windows[0]]) is None, 'Launcher window must never be auto-clicked'

    geom = compute_safe_geometry(best)
    rx, ry, rw, rh = parse_rect(geom['rect_str'])
    assert rx > best['x'] and ry >= best['y'] + 28
    assert rx < geom['click_x'] < rx + rw and ry < geom['click_y'] < ry + rh

    # 3. Verify Base64 + SHA-256 wrapper integrity
    wrapper, digest = build_ps_wrapper(b"Write-Output 'OK'\n")
    assert digest in wrapper and 'SCRIPT_HASH_MISMATCH' in wrapper

    result = {'ok': True, 'templatesVerified': len(tpl_files), 'selectedWindowTitle': best['title']}
    if getattr(args, 'json', False):
        print(json.dumps(result))
    else:
        print(f'SELFTEST_OK {json.dumps(result, ensure_ascii=False)}')
    return 0


def build_parser():
    p = argparse.ArgumentParser(description='ToDesk remote PowerShell automation tool')
    sub = p.add_subparsers(dest='subcmd', required=True)

    pf = sub.add_parser('preflight', help='Check screen capture access, lock status, and ToDesk window bounds')
    pf.add_argument('--preview', help='Optional output PNG path for a downsampled full-screen layout check')
    pf.add_argument('--window-title', help='Optional substring to filter ToDesk window title')
    pf.set_defaults(func=cmd_preflight)

    rp = sub.add_parser('run-ps', help='Lint, Base64+SHA256 wrap, execute .ps1 in ToDesk, and capture cropped output')
    rp.add_argument('script', help='Path to local ASCII .ps1 file')
    rp.add_argument('output_prefix', help='Output prefix for <prefix>_term.png and <prefix>_term_big.png')
    rp.add_argument('--click-x', type=int, help='Safe X coordinate inside remote PowerShell window')
    rp.add_argument('--click-y', type=int, help='Safe Y coordinate inside remote PowerShell window')
    rp.add_argument('--rect', help='Terminal crop rectangle x,y,w,h (no spaces)')
    rp.add_argument('--auto-window', action='store_true', help='Auto-select active ToDesk terminal window geometry')
    rp.add_argument('--window-title', help='Optional substring to filter ToDesk window title with --auto-window')
    rp.add_argument('--wait-ms', type=int, default=5000, help='Milliseconds to wait after pressing Return before capture')
    rp.add_argument('--activate', action='store_true', help='Activate ToDesk before clicking (ONLY when user is not using the Mac)')
    rp.set_defaults(func=cmd_run_ps)

    cp = sub.add_parser('capture', help='Passive read-only crop & upscale without clicking or pasting')
    cp.add_argument('output_prefix', help='Output prefix for <prefix>_term.png and <prefix>_term_big.png')
    cp.add_argument('--rect', help='Terminal crop rectangle x,y,w,h (no spaces)')
    cp.add_argument('--auto-window', action='store_true', help='Auto-select active ToDesk terminal window crop rect')
    cp.add_argument('--window-title', help='Optional substring to filter ToDesk window title with --auto-window')
    cp.add_argument('--wait-ms', type=int, default=0, help='Optional milliseconds to sleep before passive capture')
    cp.set_defaults(func=cmd_capture)

    ps = sub.add_parser('paste-secret', help='Paste secret from env var into active Read-Host -AsSecureString prompt')
    ps.add_argument('--env-var', required=True, help='Name of environment variable holding the secret')
    ps.add_argument('--click-x', type=int, help='Safe X coordinate inside remote PowerShell window')
    ps.add_argument('--click-y', type=int, help='Safe Y coordinate inside remote PowerShell window')
    ps.add_argument('--auto-window', action='store_true', help='Auto-select active ToDesk terminal window click point')
    ps.add_argument('--window-title', help='Optional substring to filter ToDesk window title with --auto-window')
    ps.add_argument('--wait-ms', type=int, default=1500, help='Milliseconds to wait after pressing Return')
    ps.add_argument('--activate', action='store_true', help='Activate ToDesk before clicking')
    ps.set_defaults(func=cmd_paste_secret)

    st = sub.add_parser('selftest', help='Run offline self-tests for pscheck.py, templates, and geometry ranking')
    st.add_argument('--json', action='store_true', help='Output JSON summary')
    st.set_defaults(func=cmd_selftest)

    return p


if __name__ == '__main__':
    parser = build_parser()
    parsed = parser.parse_args()
    sys.exit(parsed.func(parsed))
