#!/usr/bin/env python3
"""Zero-dependency cross-platform native OS OCR helper (macOS Vision + Windows WinRT OCR).

Converts terminal screenshots (`*_term_big.png` / `*_term.png`) directly into ordered UTF-8 lines
locally on the operator's computer so any AI agent (including text-only models without vision)
receives compact structured text in <0.3s without uploading screenshots.

Supported platforms (stdlib Python 3 only, zero pip packages):
  - macOS: Apple Vision `VNRecognizeTextRequest` (accurate, zh-Hans + en-US, language correction OFF
           to preserve code/IPs/identifiers; precompiled binary cached in user temp/cache dir)
  - Windows: Built-in WinRT `Windows.Media.Ocr.OcrEngine` via PowerShell 5.1
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile

IS_MAC = (sys.platform == 'darwin')
IS_WINDOWS = (os.name == 'nt')

MACOS_OCR_SWIFT = r'''import Foundation
import Vision
import AppKit

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: native_ocr <image_path>\n", stderr)
    exit(2)
}
let imgPath = CommandLine.arguments[1]
let url = URL(fileURLWithPath: imgPath)

struct BoxItem {
    let text: String
    let minX: Double
    let midY: Double
    let height: Double
}

var items: [BoxItem] = []
let req = VNRecognizeTextRequest { request, error in
    guard error == nil, let results = request.results as? [VNRecognizedTextObservation] else {
        return
    }
    for obs in results {
        guard let top = obs.topCandidates(1).first else { continue }
        let b = obs.boundingBox
        // Vision coordinates have origin at bottom-left; convert midY to top-down [0, 1]
        let topDownMidY = 1.0 - Double(b.origin.y + b.size.height * 0.5)
        items.append(BoxItem(
            text: top.string,
            minX: Double(b.origin.x),
            midY: topDownMidY,
            height: Double(b.size.height)
        ))
    }
}
req.recognitionLevel = .accurate
req.usesLanguageCorrection = false
req.recognitionLanguages = ["zh-Hans", "en-US"]

let handler = VNImageRequestHandler(url: url, options: [:])
do {
    try handler.perform([req])
} catch {
    fputs("VISION_ERR: \(error)\n", stderr)
    exit(1)
}

// Group observations into horizontal lines (top-to-bottom, then left-to-right)
items.sort { a, b in
    if abs(a.midY - b.midY) > max(a.height, b.height) * 0.45 {
        return a.midY < b.midY
    }
    return a.minX < b.minX
}

var lines: [[BoxItem]] = []
for item in items {
    if var lastLine = lines.last {
        let avgY = lastLine.map { $0.midY }.reduce(0.0, +) / Double(lastLine.count)
        let avgH = lastLine.map { $0.height }.reduce(0.0, +) / Double(lastLine.count)
        if abs(item.midY - avgY) <= max(item.height, avgH) * 0.52 {
            lastLine.append(item)
            lines[lines.count - 1] = lastLine
            continue
        }
    }
    lines.append([item])
}

let outLines: [String] = lines.map { row in
    let sorted = row.sorted { $0.minX < $1.minX }
    return sorted.map { $0.text }.joined(separator: " ")
}

let payload: [String: Any] = [
    "ok": true,
    "engine": "macos-vision",
    "lineCount": outLines.count,
    "lines": outLines,
    "text": outLines.joined(separator: "\n")
]
if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
   let str = String(data: data, encoding: .utf8) {
    print(str)
}
'''

WINDOWS_OCR_PS1 = r'''param([Parameter(Mandatory=$true)][string]$ImagePath)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await-WinRt($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
}

$fullPath = [System.IO.Path]::GetFullPath($ImagePath)
$file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($fullPath)) ([Windows.Storage.StorageFile])
$stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
try {
    $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
} finally {
    $stream.Dispose()
}

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) {
    foreach ($tag in @('zh-Hans-CN', 'zh-CN', 'en-US')) {
        $lang = New-Object Windows.Globalization.Language($tag)
        if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) {
            $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
            if ($null -ne $engine) { break }
        }
    }
}
if ($null -eq $engine) {
    throw 'WINRT_OCR_ENGINE_UNAVAILABLE'
}

$ocrResult = Await-WinRt ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines = @()
foreach ($ln in $ocrResult.Lines) {
    # Remove artificial spaces inserted between CJK characters by WinRT OCR while preserving ASCII spaces
    $txt = ($ln.Text -replace '(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])', '')
    $lines += [string]$txt
}
$out = @{
    ok = $true
    engine = 'windows-winrt-ocr'
    lineCount = $lines.Count
    lines = $lines
    text = ($lines -join "`n")
}
$out | ConvertTo-Json -Compress -Depth 4
'''


def _macos_cached_binary():
    digest = hashlib.sha256(MACOS_OCR_SWIFT.encode('utf-8')).hexdigest()[:12]
    cache_dir = os.path.join(os.path.expanduser('~'), '.cache', 'dfhis-remote-ops')
    try:
        os.makedirs(cache_dir, exist_ok=True)
    except OSError:
        cache_dir = os.path.join(tempfile.gettempdir(), 'dfhis-remote-ops')
        os.makedirs(cache_dir, exist_ok=True)
    bin_path = os.path.join(cache_dir, f'macos_vision_ocr_{digest}')
    if os.path.isfile(bin_path) and os.access(bin_path, os.X_OK):
        return bin_path
    src_path = os.path.join(cache_dir, f'macos_vision_ocr_{digest}.swift')
    tmp_bin = f'{bin_path}.tmp.{os.getpid()}'
    try:
        with open(src_path, 'w', encoding='utf-8') as f:
            f.write(MACOS_OCR_SWIFT)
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
        for p in (tmp_bin,):
            if os.path.exists(p):
                try:
                    os.remove(p)
                except OSError:
                    pass
    return None


def recognize_image(image_path):
    """Run native OS OCR on `image_path` and return dict `{ok, engine, lineCount, lines, text}`."""
    abs_path = os.path.abspath(image_path)
    if not os.path.isfile(abs_path):
        return {
            'ok': False,
            'engine': 'none',
            'error': f'Image file not found: {abs_path}',
            'lineCount': 0,
            'lines': [],
            'text': '',
        }

    if IS_MAC:
        bin_path = _macos_cached_binary()
        if bin_path:
            res = subprocess.run([bin_path, abs_path], capture_output=True, text=True, timeout=20)
        else:
            res = subprocess.run(['swift', '-e', MACOS_OCR_SWIFT, abs_path], capture_output=True, text=True, timeout=30)
        if res.returncode != 0:
            return {
                'ok': False,
                'engine': 'macos-vision',
                'error': (res.stderr or res.stdout).strip(),
                'lineCount': 0,
                'lines': [],
                'text': '',
            }
        return json.loads(res.stdout.strip())

    if IS_WINDOWS:
        with tempfile.TemporaryDirectory() as td:
            ps_path = os.path.join(td, 'win_ocr.ps1')
            with open(ps_path, 'w', encoding='utf-8-sig') as f:
                f.write(WINDOWS_OCR_PS1)
            res = subprocess.run(
                ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps_path, abs_path],
                capture_output=True,
                encoding='utf-8',
                errors='replace',
                timeout=25,
            )
            if res.returncode != 0:
                return {
                    'ok': False,
                    'engine': 'windows-winrt-ocr',
                    'error': (res.stderr or res.stdout).strip(),
                    'lineCount': 0,
                    'lines': [],
                    'text': '',
                }
            return json.loads(res.stdout.strip())

    return {
        'ok': False,
        'engine': 'unsupported-os',
        'error': f'Native OCR requires macOS or Windows (got {sys.platform})',
        'lineCount': 0,
        'lines': [],
        'text': '',
    }


def _make_selftest_png(png_path):
    """Render a synthetic terminal image (`BEGIN 120000 SELFTEST` / `中文测试 OK 404`) for offline OCR test."""
    if IS_MAC:
        swift_draw = r'''import AppKit
let outPath = CommandLine.arguments[1]
let w = 900, h = 220
let img = NSImage(size: NSSize(width: w, height: h))
img.lockFocus()
NSColor.black.setFill()
NSBezierPath.fill(NSRect(x: 0, y: 0, width: w, height: h))
let attrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.monospacedSystemFont(ofSize: 28, weight: .regular),
    .foregroundColor: NSColor.white
]
("BEGIN 120000 OCR_SELFTEST" as NSString).draw(at: NSPoint(x: 24, y: 140), withAttributes: attrs)
("STATUS=404 移动护理检验回写" as NSString).draw(at: NSPoint(x: 24, y: 80), withAttributes: attrs)
("END 120000" as NSString).draw(at: NSPoint(x: 24, y: 24), withAttributes: attrs)
img.unlockFocus()
if let tiff = img.tiffRepresentation,
   let rep = NSBitmapImageRep(data: tiff),
   let png = rep.representation(using: .png, properties: [:]) {
    try? png.write(to: URL(fileURLWithPath: outPath))
}
'''
        subprocess.run(['swift', '-e', swift_draw, png_path], check=True, capture_output=True, text=True)
        return True
    if IS_WINDOWS:
        ps_draw = r'''param([string]$OutPath)
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap(900, 220)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::Black)
$font = New-Object System.Drawing.Font('Consolas', 22)
$g.DrawString('BEGIN 120000 OCR_SELFTEST', $font, [System.Drawing.Brushes]::White, 20, 20)
$g.DrawString('STATUS=404 OK', $font, [System.Drawing.Brushes]::White, 20, 80)
$g.DrawString('END 120000', $font, [System.Drawing.Brushes]::White, 20, 140)
$g.Dispose()
$bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
'''
        with tempfile.TemporaryDirectory() as td:
            p = os.path.join(td, 'draw.ps1')
            with open(p, 'w', encoding='utf-8-sig') as f:
                f.write(ps_draw)
            subprocess.run(
                ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', p, png_path],
                check=True,
                capture_output=True,
            )
        return True
    return False


def cmd_selftest(_args):
    with tempfile.TemporaryDirectory() as td:
        png = os.path.join(td, 'ocr_test.png')
        if not _make_selftest_png(png):
            print('NATIVE_OCR_SELFTEST_SKIPPED (non-mac/win host)')
            return 0
        out = recognize_image(png)
        assert out.get('ok'), f'OCR failed: {out}'
        txt = out.get('text', '')
        assert 'BEGIN' in txt and '404' in txt and 'END' in txt, f'Unexpected OCR text: {txt!r}'
        print('NATIVE_OCR_SELFTEST_OK', json.dumps({'engine': out['engine'], 'lines': out['lines']}, ensure_ascii=False))
    return 0


def main():
    p = argparse.ArgumentParser(description='Cross-platform native OS OCR for ToDesk terminal captures')
    sub = p.add_subparsers(dest='subcmd', required=True)

    r = sub.add_parser('recognize', help='Recognize text from an image file')
    r.add_argument('image_path', help='Path to PNG/JPEG image')
    r.add_argument('--json', action='store_true', help='Print full JSON result instead of plain text')

    st = sub.add_parser('selftest', help='Render synthetic terminal image and verify native OCR')
    st.set_defaults(func=cmd_selftest)

    args = p.parse_args()
    if args.subcmd == 'selftest':
        sys.exit(args.func(args))
    res = recognize_image(args.image_path)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        if not res.get('ok'):
            sys.stderr.write(f"OCR_ERROR: {res.get('error')}\n")
            sys.exit(1)
        print(res.get('text', ''))
    sys.exit(0 if res.get('ok') else 1)


if __name__ == '__main__':
    main()
