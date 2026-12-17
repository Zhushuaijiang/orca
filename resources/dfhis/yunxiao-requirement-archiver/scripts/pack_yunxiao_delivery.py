#!/usr/bin/env python3
"""Pack one Yunxiao work item's delivery artifacts into a single zip.

Output: {requirement_dir}/{DFHIS-xxxxx}-统一交付包.zip

Excludes caches, evidence secrets, nested source zips, and comment drafts.
Customer-original attachments (spec PDFs) stay on Yunxiao and are not packed.
"""
from __future__ import annotations

import argparse
import hashlib
import re
import zipfile
from pathlib import Path

WORK_ITEM_RE = re.compile(r"DFHIS-\d+", re.IGNORECASE)
SKIP_DIR_NAMES = {"__pycache__", "evidence", ".git"}
SKIP_FILE_SUFFIXES = {".pyc"}
SKIP_FILE_NAMES = {"yunxiao-comment.md", ".gitignore", ".ds_store"}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--requirement-dir", required=True)
    parser.add_argument("--delivery-dir", default="", help="Defaults to {requirement_dir}/delivery")
    parser.add_argument("--out", default="", help="Output zip path. Defaults to {requirement_dir}/{id}-统一交付包.zip")
    return parser


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def should_skip(path: Path, delivery_root: Path) -> bool:
    relative = path.relative_to(delivery_root)
    if any(part in SKIP_DIR_NAMES for part in relative.parts):
        return True
    if path.suffix.lower() in SKIP_FILE_SUFFIXES:
        return True
    if path.name.lower() in SKIP_FILE_NAMES:
        return True
    if path.suffix.lower() == ".zip":
        return True
    if path.name.startswith("generate_") and path.suffix.lower() == ".py":
        return True
    return False


def infer_work_item(requirement_dir: Path) -> str:
    match = WORK_ITEM_RE.fullmatch(requirement_dir.name)
    if not match:
        raise ValueError(f"requirement-dir name is not a DFHIS id: {requirement_dir.name}")
    return match.group(0).upper()


def main() -> int:
    args = build_parser().parse_args()
    requirement_dir = Path(args.requirement_dir).expanduser().resolve()
    delivery_dir = Path(args.delivery_dir).expanduser().resolve() if args.delivery_dir else requirement_dir / "delivery"
    if not delivery_dir.is_dir():
        print(f"error: delivery dir not found: {delivery_dir}")
        return 2
    work_item = infer_work_item(requirement_dir)
    out_path = Path(args.out).expanduser().resolve() if args.out else requirement_dir / f"{work_item}-统一交付包.zip"
    out_path.parent.mkdir(parents=True, exist_ok=True)

    files: list[Path] = []
    for path in sorted(delivery_dir.rglob("*")):
        if not path.is_file():
            continue
        if should_skip(path, delivery_dir):
            continue
        files.append(path)
    if not files:
        print(f"error: no files to pack under {delivery_dir}")
        return 2

    catalog = requirement_dir / "extracted" / "interface-catalog.md"
    extra: list[tuple[Path, str]] = []
    if catalog.is_file() and not any(p.name == "01-接口目录.md" for p in files):
        extra.append((catalog, f"{work_item}/01-接口目录.md"))

    if out_path.exists():
        out_path.unlink()
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in files:
            arc = f"{work_item}/{path.relative_to(delivery_dir).as_posix()}"
            zf.write(path, arc)
        for path, arc in extra:
            zf.write(path, arc)

    names = [f"{work_item}/{p.relative_to(delivery_dir).as_posix()}" for p in files]
    names.extend(arc for _, arc in extra)
    print(
        f"packed {out_path} files={len(names)} bytes={out_path.stat().st_size} sha256={sha256_file(out_path)}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
