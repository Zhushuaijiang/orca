#!/usr/bin/env python3
"""Import df-testcase-template self-test cases into the sandbox testcase format.

Reads the markdown testcase table produced by df-testcase-template
(需求一句话 + 4-column table: # / 测试步骤 / 预期 / 备注截图) and converts it into
the dfhis-ui-test-delivery 6-column sandbox format:

    编号 | 前置条件 | 操作 | 可观察预期 | 自动化 | 状态/原因

Mapping rules:
- 测试步骤 → 操作;only an explicit 「前置:」 marker is split into 前置条件 (bare '→' chains stay in 操作).
- 预期 → 可观察预期.
- Rows retain their original number.
- Remarks do not prove execution or automation eligibility; every imported row is 未执行/待评估.

Usage:
    python3 scripts/import_self_testcases.py <testcases.md> [--out testcases/testcases.md]
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

BOUNDARY_MARKERS = ("已处理", "已注意", "已加校验")


def parse_table(markdown: str) -> list[tuple[str, str, str, str]]:
    """Return (编号, 步骤, 预期, 备注截图) rows from the first 4-column table."""
    rows: list[tuple[str, str, str, str]] = []
    lines = markdown.splitlines()
    seen_header = False
    for line in lines:
        stripped = line.strip()
        if not stripped.startswith("|"):
            if seen_header and rows:
                break
            continue
        cells = [c.strip() for c in stripped.strip("|").split("|")]
        if not seen_header:
            seen_header = True
            continue
        if all(re.fullmatch(r":?-{3,}:?", c) for c in cells):
            continue
        if len(cells) >= 4 and cells[0].strip().isdigit():
            rows.append((cells[0], cells[1], cells[2], cells[3]))
    return rows


def split_precondition(step: str) -> tuple[str, str]:
    """Extract an explicit 前置 condition only.

    The self-test 步骤 often chains actions with '→' (navigation chains), so
    only a literal '前置:' marker splits; bare '→' stays in 操作.
    """
    if "前置:" in step:
        before, after = step.split("前置:", 1)
        return after.strip(), before.strip()
    return "", step


def is_boundary(remark: str) -> str | None:
    for marker in BOUNDARY_MARKERS:
        if remark.startswith(marker):
            return marker
    return None


def convert(rows: list[tuple[str, str, str, str]]) -> list[tuple[str, str, str, str, str, str]]:
    result = []
    for number, step, expect, remark in rows:
        precondition, operation = split_precondition(step)
        status = "未执行" + (f"；原备注：{remark}" if remark else "")
        result.append((f"F{number}", precondition, operation, expect, "待评估", status))
    return result


def render(work_item: str, rows: list[tuple[str, str, str, str, str, str]]) -> str:
    lines = [f"# {work_item} 测试用例(由开发自测用例导入)", "", "## 沙箱验证", "", "| 编号 | 前置条件 | 操作 | 可观察预期 | 自动化 | 状态/原因 |", "| --- | --- | --- | --- | --- | --- |"]
    for number, precondition, operation, expect, automatable, status in rows:
        lines.append(f"| {number} | {precondition} | {operation} | {expect} | {automatable} | {status} |")
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("testcases_md", type=Path, help="df-testcase-template output (4-column markdown).")
    parser.add_argument("--out", type=Path, default=None, help="Output sandbox testcases.md path.")
    parser.add_argument("--work-item", default="", help="Work item id for the header (default: from filename).")
    args = parser.parse_args()

    if not args.testcases_md.is_file():
        print(f"error: testcases file not found: {args.testcases_md}", file=sys.stderr)
        return 2

    source = args.testcases_md.read_text(encoding="utf-8")
    rows = parse_table(source)
    if not rows:
        print("error: no numbered 4-column table rows found in source", file=sys.stderr)
        return 2

    converted = convert(rows)
    work_item = args.work_item or re.sub(r"^.*?([A-Z]+-\d+).*$", r"\1", args.testcases_md.name)
    rendered = render(work_item, converted)

    print(f"导入 {len(converted)} 行用例：全部未执行，自动化能力待按实际入口评估")
    for row in converted[:5]:
        print(f"  {row[0]} | 自动={row[4]} | {row[2][:40]}")
    if len(converted) > 5:
        print(f"  ... 其余 {len(converted) - 5} 行略")

    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(rendered, encoding="utf-8")
        print(f"已写入: {args.out}")
    else:
        print("--- 输出(未写文件) ---")
        print(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())