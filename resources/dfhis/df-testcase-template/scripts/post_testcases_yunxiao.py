#!/usr/bin/env python3
"""Post a df-testcase-template testcase document to a Yunxiao work item comment.

Reads the markdown testcase table produced by df-testcase-template
(需求一句话 + 4-column table: # / 测试步骤 / 预期 / 备注截图), renders it as a
fixed-width 700px HTML table (colgroup 40/220/220/220), and posts it through the
direct Yunxiao MCP tool `create_work_item_comment`.

Usage:
    python3 scripts/post_testcases_yunxiao.py DFHIS-12345 testcases.md
    python3 scripts/post_testcases_yunxiao.py DFHIS-12345 testcases.md --html-out testcases.html --preview

Output:
    The created comment id and the Yunxiao URL.
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path

DEFAULT_ORGANIZATION_ID = "64cc7343a0c93ee7446892d5"


def load_dfhis_config() -> dict:
    paths = []
    if os.environ.get("ORCA_USER_DATA_PATH"):
        paths.append(Path(os.environ["ORCA_USER_DATA_PATH"]) / "dfhis-environment.json")
    home = Path.home()
    paths.extend(
        [
            home / "Library/Application Support/orca-dev/dfhis-environment.json",
            home / "Library/Application Support/orca/dfhis-environment.json",
            home / "AppData/Roaming/orca-dev/dfhis-environment.json",
            home / "AppData/Roaming/orca/dfhis-environment.json",
            home / "AppData/Roaming/Orca/dfhis-environment.json",
        ]
    )
    for path in paths:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
    return {}


def parse_testcases(markdown: str) -> tuple[str, list[tuple[str, str, str]]]:
    """Extract 需求一句话 and the 4-column table rows from the skill's markdown.

    Returns (summary, rows) where rows are (步骤, 预期, 备注截图).
    Supports both `需求一句话: xxx` inline and a `## 需求一句话` heading with
    the text on the next non-empty line.
    """
    summary = ""
    table_rows: list[tuple[str, str, str]] = []
    lines = markdown.splitlines()
    in_table = False
    for index, line in enumerate(lines):
        if re.match(r"^\s*\|", line):
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if not in_table:
                in_table = True
                continue
            if all(re.fullmatch(r":?-{3,}:?", c) for c in cells):
                continue
            if len(cells) >= 4 and cells[0].isdigit():
                table_rows.append((cells[1], cells[2], cells[3]))
            continue
        if in_table:
            break
        m = re.search(r"需求一句话\s*[:：]\s*(.+)", line)
        if m:
            summary = m.group(1).strip()
            continue
        if re.match(r"^\s*#+\s*需求一句话\s*$", line):
            for following in lines[index + 1 :]:
                if not following.strip():
                    continue
                summary = following.strip().strip("`").strip()
                break
    return summary, table_rows


def render_html(summary: str, rows: list[tuple[str, str, str]]) -> str:
    esc = html.escape

    def td(value: str) -> str:
        return f'<td style="border:1px solid #ddd; padding:8px;">{esc(value)}</td>'

    body_rows = "".join(
        f"<tr>{td(str(i))}{td(step)}{td(expect)}{td(remark)}</tr>"
        for i, (step, expect, remark) in enumerate(rows, 1)
    )
    summary_html = (
        f'<p><strong>需求一句话</strong>:{esc(summary)}</p>' if summary else ""
    )
    return (
        summary_html
        + '<table style="width:700px; border-collapse: collapse; table-layout: fixed; font-size: 14px;">'
        '<colgroup><col width="40"><col width="220"><col width="220"><col width="220"></colgroup>'
        '<thead><tr style="background:#f5f5f5;">'
        '<th style="border:1px solid #ddd; padding:8px; text-align:left;">#</th>'
        '<th style="border:1px solid #ddd; padding:8px; text-align:left;">测试步骤</th>'
        '<th style="border:1px solid #ddd; padding:8px; text-align:left;">预期</th>'
        '<th style="border:1px solid #ddd; padding:8px; text-align:left;">备注截图</th>'
        '</tr></thead><tbody>' + body_rows + "</tbody></table>"
    )


class YunxiaoMcp:
    def __init__(self, url: str, token: str, timeout: int) -> None:
        self.url = url
        self.token = token
        self.timeout = timeout

    def post(self, payload: dict) -> dict:
        headers = {
            "Authorization": f"Bearer {self.token}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        request = urllib.request.Request(
            self.url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            body = response.read().decode("utf-8", errors="replace")
        try:
            return json.loads(body)
        except json.JSONDecodeError:
            for line in reversed(body.splitlines()):
                line = line.strip()
                if line.startswith("data:"):
                    try:
                        return json.loads(line[5:].strip())
                    except json.JSONDecodeError:
                        continue
        return {}

    def initialize(self) -> None:
        self.post(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": {"name": "df-testcase-post", "version": "0.1"},
                },
            }
        )

    def call_tool(self, name: str, arguments: dict, request_id: int) -> dict:
        response = self.post(
            {
                "jsonrpc": "2.0",
                "id": request_id,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            }
        )
        if response.get("error"):
            raise RuntimeError(json.dumps(response["error"], ensure_ascii=False))
        result = response.get("result") or {}
        content = result.get("content") or []
        text = ""
        for item in content:
            if isinstance(item, dict) and item.get("text"):
                text += item["text"]
        if text.strip():
            return json.loads(text)
        return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work_item_id", help="DFHIS work item id, such as DFHIS-12345.")
    parser.add_argument("testcases_md", type=Path, help="Path to the markdown testcase table.")
    parser.add_argument("--html-out", type=Path, default=None, help="Also write the rendered HTML to this path.")
    parser.add_argument("--preview", action="store_true", help="Print the rendered HTML without posting.")
    parser.add_argument("--organization-id", default="")
    parser.add_argument("--mcp-url", default="")
    parser.add_argument("--token-env", default="YUNXIAO_ACCESS_TOKEN")
    parser.add_argument("--timeout", type=int, default=120)
    args = parser.parse_args()

    work_item = args.work_item_id.strip().upper()
    if not re.fullmatch(r"DFHIS-\d+", work_item):
        print(f"error: work item must look like DFHIS-12345, got {work_item!r}", file=sys.stderr)
        return 2

    if not args.testcases_md.is_file():
        print(f"error: testcases file not found: {args.testcases_md}", file=sys.stderr)
        return 2

    summary, rows = parse_testcases(args.testcases_md.read_text(encoding="utf-8"))
    if not rows:
        print("error: no table rows found in the markdown (expect # / 测试步骤 / 预期 / 备注截图)", file=sys.stderr)
        return 2
    rendered = render_html(summary, rows)

    if args.html_out:
        args.html_out.parent.mkdir(parents=True, exist_ok=True)
        args.html_out.write_text(rendered, encoding="utf-8")

    print(f"需求一句话: {summary or '(未识别)'}")
    print(f"用例行数: {len(rows)}")
    for i, (step, _, _) in enumerate(rows[:3], 1):
        print(f"  {i}. {step[:60]}")
    if len(rows) > 3:
        print(f"  ... 其余 {len(rows) - 3} 行略")

    if args.preview:
        print("--- HTML 预览(未发布) ---")
        print(rendered)
        return 0

    config = load_dfhis_config()
    organization_id = (
        args.organization_id
        or os.environ.get("YUNXIAO_ORGANIZATION_ID", "")
        or str(config.get("yunxiaoOrganizationId", ""))
        or DEFAULT_ORGANIZATION_ID
    )
    mcp_url = args.mcp_url or os.environ.get("YUNXIAO_MCP_URL", "") or config.get("yunxiaoMcpUrl", "")
    token = os.environ.get(args.token_env, "").strip() or str(config.get("yunxiaoAccessToken", ""))
    if not mcp_url or not token:
        print("error: Yunxiao MCP URL/token not found; set YUNXIAO_MCP_URL/YUNXIAO_ACCESS_TOKEN or dfhis-environment.json", file=sys.stderr)
        return 2

    client = YunxiaoMcp(mcp_url, token, args.timeout)
    client.initialize()
    result = client.call_tool(
        "create_work_item_comment",
        {"organizationId": organization_id, "workItemId": work_item, "content": rendered},
        2,
    )
    comment_id = str(result.get("id") or "")
    print(json.dumps({"ok": True, "workItemId": work_item, "commentId": comment_id, "rows": len(rows), "organizationId": organization_id}, ensure_ascii=False))
    print(f"评论链接: https://devops.aliyun.com/projex/req/{work_item}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(1)