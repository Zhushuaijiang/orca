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
sys.dont_write_bytecode = True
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
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    let midY: Double
}

var items: [BoxItem] = []
let req = VNRecognizeTextRequest { request, error in
    guard error == nil, let results = request.results as? [VNRecognizedTextObservation] else {
        return
    }
    for obs in results {
        guard let top = obs.topCandidates(1).first else { continue }
        let b = obs.boundingBox
        // Vision coordinates have origin at bottom-left; convert to top-left normalized [0, 1]
        let normX = max(0.0, min(1.0, Double(b.origin.x)))
        let normY = max(0.0, min(1.0, 1.0 - Double(b.origin.y + b.size.height)))
        let normW = max(0.0, min(1.0 - normX, Double(b.size.width)))
        let normH = max(0.0, min(1.0 - normY, Double(b.size.height)))
        let topDownMidY = 1.0 - Double(b.origin.y + b.size.height * 0.5)
        items.append(BoxItem(
            text: top.string,
            x: normX,
            y: normY,
            w: normW,
            h: normH,
            midY: topDownMidY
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
    if abs(a.midY - b.midY) > max(a.h, b.h) * 0.45 {
        return a.midY < b.midY
    }
    return a.x < b.x
}

var lines: [[BoxItem]] = []
for item in items {
    if var lastLine = lines.last {
        let avgY = lastLine.map { $0.midY }.reduce(0.0, +) / Double(lastLine.count)
        let avgH = lastLine.map { $0.h }.reduce(0.0, +) / Double(lastLine.count)
        if abs(item.midY - avgY) <= max(item.h, avgH) * 0.52 {
            lastLine.append(item)
            lines[lines.count - 1] = lastLine
            continue
        }
    }
    lines.append([item])
}

let outLines: [String] = lines.map { row in
    let sorted = row.sorted { $0.x < $1.x }
    return sorted.map { $0.text }.joined(separator: " ")
}

let outBoxes: [[String: Any]] = lines.flatMap { row in
    row.sorted { $0.x < $1.x }.map { item in
        [
            "text": item.text,
            "x": (item.x * 1_000_000).rounded() / 1_000_000,
            "y": (item.y * 1_000_000).rounded() / 1_000_000,
            "w": (item.w * 1_000_000).rounded() / 1_000_000,
            "h": (item.h * 1_000_000).rounded() / 1_000_000
        ]
    }
}

let payload: [String: Any] = [
    "ok": true,
    "engine": "macos-vision",
    "lineCount": outLines.count,
    "lines": outLines,
    "boxes": outBoxes,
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
$imgW = [double]$bitmap.PixelWidth
$imgH = [double]$bitmap.PixelHeight
if ($imgW -le 0) { $imgW = 1.0 }
if ($imgH -le 0) { $imgH = 1.0 }
$lines = @()
$boxes = @()
foreach ($ln in $ocrResult.Lines) {
    # Remove artificial spaces inserted between CJK characters by WinRT OCR while preserving ASCII spaces
    $txt = ($ln.Text -replace '(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])', '')
    $lines += [string]$txt
    $words = @($ln.Words | Sort-Object { [double]$_.BoundingRect.X })
    if ($words.Count -eq 0) { continue }
    $cluster = @($words[0])
    for ($wi = 1; $wi -lt $words.Count; $wi++) {
        $prev = $cluster[$cluster.Count - 1]
        $cur = $words[$wi]
        $avgH = ($cluster | ForEach-Object { [double]$_.BoundingRect.Height } | Measure-Object -Average).Average
        if ($avgH -le 1.0) { $avgH = 12.0 }
        $gap = [double]$cur.BoundingRect.X - ([double]$prev.BoundingRect.X + [double]$prev.BoundingRect.Width)
        if ($gap -gt (1.8 * $avgH)) {
            $cText = (($cluster | ForEach-Object { [string]$_.Text }) -join ' ') -replace '(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])', ''
            $minX = ($cluster | ForEach-Object { [double]$_.BoundingRect.X } | Measure-Object -Minimum).Minimum
            $minY = ($cluster | ForEach-Object { [double]$_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
            $maxR = ($cluster | ForEach-Object { [double]$_.BoundingRect.X + [double]$_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
            $maxB = ($cluster | ForEach-Object { [double]$_.BoundingRect.Y + [double]$_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
            $boxes += @{
                text = [string]$cText
                x = [Math]::Round([Math]::Max(0.0, [Math]::Min(1.0, $minX / $imgW)), 6)
                y = [Math]::Round([Math]::Max(0.0, [Math]::Min(1.0, $minY / $imgH)), 6)
                w = [Math]::Round([Math]::Max(0.0, [Math]::Min(1.0, ($maxR - $minX) / $imgW)), 6)
                h = [Math]::Round([Math]::Max(0.0, [Math]::Min(1.0, ($maxB - $minY) / $imgH)), 6)
            }
            $cluster = @($cur)
        } else {
            $cluster += $cur
        }
    }
    if ($cluster.Count -gt 0) {
        $cText = (($cluster | ForEach-Object { [string]$_.Text }) -join ' ') -replace '(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])', ''
        $minX = ($cluster | ForEach-Object { [double]$_.BoundingRect.X } | Measure-Object -Minimum).Minimum
        $minY = ($cluster | ForEach-Object { [double]$_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
        $maxR = ($cluster | ForEach-Object { [double]$_.BoundingRect.X + [double]$_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
        $maxB = ($cluster | ForEach-Object { [double]$_.BoundingRect.Y + [double]$_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
        $boxes += @{
            text = [string]$cText
            x = [Math]::Round([Math]::Max(0.0, [Math]::Min(1.0, $minX / $imgW)), 6)
            y = [Math]::Round([Math]::Max(0.0, [Math]::Min(1.0, $minY / $imgH)), 6)
            w = [Math]::Round([Math]::Max(0.0, [Math]::Min(1.0, ($maxR - $minX) / $imgW)), 6)
            h = [Math]::Round([Math]::Max(0.0, [Math]::Min(1.0, ($maxB - $minY) / $imgH)), 6)
        }
    }
}
$out = @{
    ok = $true
    engine = 'windows-winrt-ocr'
    lineCount = $lines.Count
    lines = $lines
    boxes = $boxes
    text = ($lines -join "`n")
}
$out | ConvertTo-Json -Compress -Depth 5
'''


def macos_vision_bbox_to_top_left(origin_x, origin_y, width, height):
    """Convert Apple Vision bottom-left normalized bounding box to top-left [0, 1] box."""
    x = max(0.0, min(1.0, float(origin_x)))
    y = max(0.0, min(1.0, 1.0 - (float(origin_y) + float(height))))
    w = max(0.0, min(1.0 - x, float(width)))
    h = max(0.0, min(1.0 - y, float(height)))
    return {'x': round(x, 6), 'y': round(y, 6), 'w': round(w, 6), 'h': round(h, 6)}


def cluster_ocr_words_to_boxes(words, img_w, img_h, gap_ratio=1.8):
    """Split same-line OCR words into spatial clusters so adjacent buttons never merge."""
    import re
    w_f = float(img_w) if float(img_w or 0) > 0 else 1.0
    h_f = float(img_h) if float(img_h or 0) > 0 else 1.0
    ordered = sorted((words or []), key=lambda item: float(item.get('x', 0.0)))
    if not ordered:
        return []

    def _emit_cluster(cluster):
        raw_text = ' '.join(str(it.get('text', '')).strip() for it in cluster if str(it.get('text', '')).strip())
        c_text = re.sub(r'(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])', '', raw_text)
        min_x = min(float(it.get('x', 0.0)) for it in cluster)
        min_y = min(float(it.get('y', 0.0)) for it in cluster)
        max_r = max(float(it.get('x', 0.0)) + float(it.get('w', 0.0)) for it in cluster)
        max_b = max(float(it.get('y', 0.0)) + float(it.get('h', 0.0)) for it in cluster)
        return {
            'text': c_text,
            'x': round(max(0.0, min(1.0, min_x / w_f)), 6),
            'y': round(max(0.0, min(1.0, min_y / h_f)), 6),
            'w': round(max(0.0, min(1.0, (max_r - min_x) / w_f)), 6),
            'h': round(max(0.0, min(1.0, (max_b - min_y) / h_f)), 6),
        }

    clusters = [[ordered[0]]]
    for cur in ordered[1:]:
        prev_cluster = clusters[-1]
        prev = prev_cluster[-1]
        avg_h = sum(float(it.get('h', 0.0)) for it in prev_cluster) / float(len(prev_cluster))
        if avg_h <= 1.0:
            avg_h = 12.0
        gap = float(cur.get('x', 0.0)) - (float(prev.get('x', 0.0)) + float(prev.get('w', 0.0)))
        if gap > float(gap_ratio) * avg_h:
            clusters.append([cur])
        else:
            prev_cluster.append(cur)
    return [_emit_cluster(cl) for cl in clusters]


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


def recognize_image(image_path, timeout_sec=None):
    """Run native OS OCR on `image_path` and return dict `{ok, engine, lineCount, lines, boxes, text}`."""
    abs_path = os.path.abspath(image_path)
    if not os.path.isfile(abs_path):
        return {
            'ok': False,
            'engine': 'none',
            'error': f'Image file not found: {abs_path}',
            'lineCount': 0,
            'lines': [],
            'boxes': [],
            'text': '',
        }

    if IS_MAC:
        bin_path = _macos_cached_binary()
        mac_to = float(timeout_sec) if timeout_sec is not None else (20.0 if bin_path else 30.0)
        try:
            if bin_path:
                res = subprocess.run([bin_path, abs_path], capture_output=True, text=True, timeout=mac_to)
            else:
                res = subprocess.run(['swift', '-e', MACOS_OCR_SWIFT, abs_path], capture_output=True, text=True, timeout=mac_to)
        except subprocess.TimeoutExpired:
            return {
                'ok': False,
                'engine': 'macos-vision',
                'error': f'macos-vision OCR timed out after {mac_to}s',
                'lineCount': 0,
                'lines': [],
                'boxes': [],
                'text': '',
            }
        if res.returncode != 0:
            return {
                'ok': False,
                'engine': 'macos-vision',
                'error': (res.stderr or res.stdout).strip(),
                'lineCount': 0,
                'lines': [],
                'boxes': [],
                'text': '',
            }
        parsed = json.loads(res.stdout.strip())
        parsed.setdefault('boxes', [])
        return parsed

    if IS_WINDOWS:
        win_to = float(timeout_sec) if timeout_sec is not None else 25.0
        with tempfile.TemporaryDirectory() as td:
            ps_path = os.path.join(td, 'win_ocr.ps1')
            with open(ps_path, 'w', encoding='utf-8-sig') as f:
                f.write(WINDOWS_OCR_PS1)
            try:
                res = subprocess.run(
                    ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps_path, abs_path],
                    capture_output=True,
                    encoding='utf-8',
                    errors='replace',
                    timeout=win_to,
                )
            except subprocess.TimeoutExpired:
                return {
                    'ok': False,
                    'engine': 'windows-winrt-ocr',
                    'error': f'windows-winrt-ocr timed out after {win_to}s',
                    'lineCount': 0,
                    'lines': [],
                    'boxes': [],
                    'text': '',
                }
            if res.returncode != 0:
                return {
                    'ok': False,
                    'engine': 'windows-winrt-ocr',
                    'error': (res.stderr or res.stdout).strip(),
                    'lineCount': 0,
                    'lines': [],
                    'boxes': [],
                    'text': '',
                }
            parsed = json.loads(res.stdout.strip())
            parsed.setdefault('boxes', [])
            return parsed

    return {
        'ok': False,
        'engine': 'unsupported-os',
        'error': f'Native OCR requires macOS or Windows (got {sys.platform})',
        'lineCount': 0,
        'lines': [],
        'boxes': [],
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
    # Verify normalized Y-axis flip & WinRT word cluster splitting helpers
    flipped = macos_vision_bbox_to_top_left(0.25, 0.15, 0.30, 0.10)
    assert flipped == {'x': 0.25, 'y': 0.75, 'w': 0.3, 'h': 0.1}, f'Unexpected Vision flip: {flipped}'
    clusters = cluster_ocr_words_to_boxes(
        [
            {'text': '取消', 'x': 200, 'y': 300, 'w': 60, 'h': 24},
            {'text': '确定', 'x': 420, 'y': 300, 'w': 60, 'h': 24},
        ],
        img_w=800,
        img_h=600,
    )
    assert len(clusters) == 2 and clusters[0]['text'] == '取消' and clusters[1]['text'] == '确定', f'Unexpected clusters: {clusters}'

    with tempfile.TemporaryDirectory() as td:
        png = os.path.join(td, 'ocr_test.png')
        if not _make_selftest_png(png):
            print('NATIVE_OCR_SELFTEST_SKIPPED (non-mac/win host)')
            return 0
        out = recognize_image(png)
        assert out.get('ok'), f'OCR failed: {out}'
        txt = out.get('text', '')
        assert 'BEGIN' in txt and '404' in txt and 'END' in txt, f'Unexpected OCR text: {txt!r}'
        boxes = out.get('boxes', [])
        assert isinstance(boxes, list) and len(boxes) >= 3, f'Expected >=3 OCR boxes, got {boxes}'
        for bx in boxes:
            assert 0.0 <= bx['x'] <= 1.0 and 0.0 <= bx['y'] <= 1.0 and bx['w'] >= 0.0 and bx['h'] >= 0.0
        print('NATIVE_OCR_SELFTEST_OK', json.dumps({'engine': out['engine'], 'lines': out['lines'], 'boxCount': len(boxes)}, ensure_ascii=False))
    return 0


def main():
    if '--selftest' in sys.argv[1:]:
        sys.exit(cmd_selftest(None))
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
