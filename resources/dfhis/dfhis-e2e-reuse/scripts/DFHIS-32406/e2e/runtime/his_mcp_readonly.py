#!/usr/bin/env python3
import argparse
import json
import os
import urllib.request

URL = "http://192.168.1.10:9020/mcp"
TOKEN = os.environ.get("HIS_MCP_TOKEN")
if not TOKEN:
    raise SystemExit("HIS_MCP_TOKEN is required")

HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
    "Authorization": "Bearer " + TOKEN,
}


def rpc(payload, session=None):
    headers = dict(HEADERS)
    if session:
        headers["Mcp-Session-Id"] = session
    request = urllib.request.Request(
        URL, data=json.dumps(payload).encode(), headers=headers
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        body = response.read().decode()
        session = response.headers.get("Mcp-Session-Id", session)
    for line in body.splitlines():
        if line.startswith("data: "):
            body = line[6:]
            break
    return (json.loads(body) if body.strip() else {}), session


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sql")
    parser.add_argument("--sql-file")
    parser.add_argument("--max-rows", type=int, default=200)
    args = parser.parse_args()
    if bool(args.sql) == bool(args.sql_file):
        raise SystemExit("provide exactly one of --sql or --sql-file")
    sql = args.sql
    if args.sql_file:
        with open(args.sql_file, encoding="utf-8") as source:
            sql = source.read()

    _, session = rpc({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "dfhis-readonly-verifier", "version": "1.0"},
        },
    })
    rpc({"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}}, session)
    result, _ = rpc({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {
            "name": "run_readonly_sql",
            "arguments": {"sql": sql, "max_rows": args.max_rows},
        },
    }, session)
    if "error" in result:
        print(json.dumps({"error": result["error"]}, ensure_ascii=False, indent=2))
        raise SystemExit(1)
    content = result.get("result", {}).get("content", [])
    text = "\n".join(item.get("text", "") for item in content if item.get("type") == "text")
    try:
        output = json.loads(text)
    except json.JSONDecodeError:
        output = {"text": text}
    print(json.dumps(output, ensure_ascii=False, indent=2))
    if result.get("result", {}).get("isError"):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
