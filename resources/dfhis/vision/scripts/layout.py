#!/usr/bin/env python3
"""Reconstruct visual layout of an HIS screenshot from OCR lines + red-annotation detection.

用法: python3 layout.py <ocr.json> <原图.png>
依赖: Pillow (PIL)

输出按 y 坐标分行的 OCR 文本（含 x 坐标、红字标记 «红»），
随后列出红色连通域 bbox（红框/箭头/标注）及其覆盖的文字。
"""
import json
import sys
from collections import deque

from PIL import Image

RED_R = 140
RED_OTHERS = 95


def load_ocr(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def group_rows(lines, tol=9):
    rows = []
    for ln in sorted(lines, key=lambda l: l["y"]):
        for r in rows:
            if abs(r["y"] - ln["y"]) <= tol:
                r["lines"].append(ln)
                r["y"] = min(r["y"], ln["y"])
                break
        else:
            rows.append({"y": ln["y"], "lines": [ln]})
    for r in rows:
        r["lines"].sort(key=lambda l: l["x"])
    return sorted(rows, key=lambda r: r["y"])


def build_mask(png, w, h):
    im = Image.open(png).convert("RGB").resize((w, h))
    px = im.load()
    mask = {}
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            if r >= RED_R and g <= RED_OTHERS and b <= RED_OTHERS:
                mask[(x, y)] = True
    return mask


def components(mask, w, h):
    seen = set()
    comps = []
    for pt in list(mask):
        if pt in seen:
            continue
        q = deque([pt])
        seen.add(pt)
        pts = []
        while q:
            x, y = q.popleft()
            pts.append((x, y))
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    n = (x + dx, y + dy)
                    if n in mask and n not in seen:
                        seen.add(n)
                        q.append(n)
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        comps.append({
            "x1": min(xs), "y1": min(ys), "x2": max(xs), "y2": max(ys),
            "n": len(pts),
        })
    return [c for c in comps if c["n"] >= 40]


def red_frac(mask, ln):
    x1, y1 = int(ln["x"]), int(ln["y"])
    x2, y2 = int(ln["x"] + ln["w"]), int(ln["y"] + ln["h"])
    tot = max(1, (x2 - x1) * max(1, y2 - y1))
    cnt = 0
    for y in range(y1, y2 + 1):
        for x in range(x1, x2 + 1):
            if (x, y) in mask:
                cnt += 1
    return cnt / tot


def main():
    data = load_ocr(sys.argv[1])
    png = sys.argv[2]
    w, h = data["pxW"], data["pxH"]
    name = png.split("/")[-1]
    print(f"=== {name}  ({w}x{h}) ===")
    mask = build_mask(png, w, h)
    for ln in data["lines"]:
        ln["red"] = red_frac(mask, ln)
    rows = group_rows(data["lines"])
    for r in rows:
        cells = []
        for l in r["lines"]:
            tag = "«红»" if l["red"] > 0.08 else ""
            cells.append(f"{tag}{l['text']}(x={int(l['x'])})")
        print(f"y={int(r['y']):<4} " + " | ".join(cells))

    comps = components(mask, w, h)
    print("\n-- 红色图形元素(可能是红框/箭头/标注):")
    for c in sorted(comps, key=lambda c: -c["n"])[:14]:
        inside = [
            l["text"] for l in data["lines"]
            if c["x1"] - 4 <= l["x"] <= c["x2"] and c["y1"] - 4 <= l["y"] <= c["y2"]
        ]
        print(f"   bbox=({c['x1']},{c['y1']})-({c['x2']},{c['y2']}) px={c['n']} 含文字={inside}")


if __name__ == "__main__":
    main()
