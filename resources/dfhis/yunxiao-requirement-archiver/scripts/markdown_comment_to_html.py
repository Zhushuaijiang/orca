#!/usr/bin/env python3
"""Turn a Markdown comment that contains a table into Yunxiao rich text.

Yunxiao work-item comments do not render Markdown. A pipe table shows up as
literal characters. This converts that table, and the surrounding Markdown in
the same comment, into HTML. A comment with no Markdown table is returned
unchanged.

One shot:

    python3 scripts/markdown_comment_to_html.py comment.md
    python3 scripts/markdown_comment_to_html.py comment.md --out comment.html
"""

from __future__ import annotations

import argparse
import html
import re
import sys
from pathlib import Path


SEP_CELL = re.compile(r"^:?-{3,}:?$")
BOLD = re.compile(r"\*\*(.+?)\*\*")
CODE = re.compile(r"`([^`]+)`")


def split_row(line: str) -> list[str]:
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


def is_pipe_row(line: str) -> bool:
    stripped = line.strip()
    return stripped.startswith("|") and stripped.endswith("|") and stripped.count("|") >= 2


def is_separator(cells: list[str]) -> bool:
    return bool(cells) and all(SEP_CELL.fullmatch(cell.replace(" ", "")) for cell in cells)


def has_markdown_table(text: str) -> bool:
    lines = text.splitlines()
    for index, line in enumerate(lines[:-1]):
        if is_pipe_row(line) and is_separator(split_row(lines[index + 1])):
            return True
    return False


def inline(text: str) -> str:
    escaped = html.escape(text)
    escaped = BOLD.sub(r"<strong>\1</strong>", escaped)
    return CODE.sub(r"<code>\1</code>", escaped)


def column_widths(headers: list[str]) -> list[int]:
    count = len(headers)
    if count == 4:
        return [40, 220, 220, 220]
    if count > 1 and headers[0] in {"#", "序号"}:
        rest = (700 - 40) // (count - 1)
        widths = [40] + [rest] * (count - 1)
        widths[-1] += 700 - sum(widths)
        return widths
    width = 700 // count
    widths = [width] * count
    widths[-1] += 700 - sum(widths)
    return widths


def render_table(rows: list[list[str]]) -> str:
    header = rows[0]
    body = rows[1:]
    widths = column_widths(header)
    cols = "".join(f'<col width="{width}">' for width in widths)
    head = "".join(
        f'<th style="border:1px solid #ddd; padding:8px; text-align:left;">{inline(cell)}</th>'
        for cell in header
    )
    body_html = []
    for row in body:
        padded = row + [""] * (len(header) - len(row))
        cells = "".join(
            f'<td style="border:1px solid #ddd; padding:8px;">{inline(cell)}</td>'
            for cell in padded[: len(header)]
        )
        body_html.append(f"<tr>{cells}</tr>")
    return (
        '<table style="width:700px; border-collapse: collapse; table-layout: fixed; font-size: 14px;">'
        f"<colgroup>{cols}</colgroup>"
        f'<thead><tr style="background:#f5f5f5;">{head}</tr></thead>'
        f"<tbody>{''.join(body_html)}</tbody></table>"
    )


def render_blocks(lines: list[str]) -> str:
    parts: list[str] = []
    paragraph: list[str] = []
    items: list[str] = []

    def flush_paragraph() -> None:
        if paragraph:
            parts.append(f"<p>{inline(' '.join(paragraph))}</p>")
            paragraph.clear()

    def flush_items() -> None:
        if items:
            lis = "".join(f"<li>{inline(item)}</li>" for item in items)
            parts.append(f"<ul>{lis}</ul>")
            items.clear()

    index = 0
    while index < len(lines):
        line = lines[index]
        if is_pipe_row(line) and index + 1 < len(lines) and is_separator(split_row(lines[index + 1])):
            flush_paragraph()
            flush_items()
            header = split_row(line)
            index += 2
            body: list[list[str]] = []
            while index < len(lines) and is_pipe_row(lines[index]):
                body.append(split_row(lines[index]))
                index += 1
            parts.append(render_table([header, *body]))
            continue
        stripped = line.strip()
        if not stripped:
            flush_paragraph()
            flush_items()
        elif stripped.startswith("## "):
            flush_paragraph()
            flush_items()
            parts.append(f"<p><strong>{inline(stripped[3:])}</strong></p>")
        elif re.match(r"^[-*] ", stripped):
            flush_paragraph()
            items.append(stripped[2:])
        else:
            flush_items()
            paragraph.append(stripped)
        index += 1
    flush_paragraph()
    flush_items()
    return "".join(parts)


def convert_if_table(text: str) -> str:
    """Return rich text when Markdown contains a table. Leave other text as-is."""
    if "<table" in text.lower() or not has_markdown_table(text):
        return text
    return render_blocks(text.splitlines())


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("markdown", nargs="?", help="Markdown file. Reads stdin when omitted.")
    parser.add_argument("--out", default="", help="Write HTML to this file. Default is stdout.")
    parser.add_argument("--self-check", action="store_true", help="Run the built-in sample and exit.")
    args = parser.parse_args()
    if args.self_check:
        sample = "说明\n\n| # | 项 | 结果 |\n|---|---|---|\n| 1 | 过滤 | **通过** |\n"
        html_out = convert_if_table(sample)
        if "<table" not in html_out or "通过" not in html_out or "| # |" in html_out:
            print("self-check failed", file=sys.stderr)
            return 1
        if convert_if_table("没有表格的一段话") != "没有表格的一段话":
            print("self-check changed a table-free comment", file=sys.stderr)
            return 1
        print("self-check ok")
        return 0
    if args.markdown:
        text = Path(args.markdown).read_text(encoding="utf-8")
    else:
        text = sys.stdin.read()
    rendered = convert_if_table(text)
    if args.out:
        Path(args.out).write_text(rendered, encoding="utf-8")
    else:
        sys.stdout.write(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
