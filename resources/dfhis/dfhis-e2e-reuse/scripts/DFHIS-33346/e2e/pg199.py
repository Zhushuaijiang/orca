#!/usr/bin/env python3
"""Read-only helper for the 199 pre-release PostgreSQL.

Credentials are parsed at runtime from the company-environment reference
document (postgresql row) and never printed or persisted. Every connection
runs with default_transaction_read_only=on. Usage:
    python3 pg199.py "<select ...>" [max_rows] [user] [dbname]
"""
import json
import os
import re
import sys
from pathlib import Path

import psycopg2


def _resolve_doc() -> Path:
    env_doc = os.environ.get("DFHIS_199_ENV_DOC")
    if env_doc:
        return Path(env_doc).expanduser()
    skills_root = Path(os.environ.get("DFHIS_SKILLS_ROOT") or Path(__file__).resolve().parents[3])
    candidates = [
        skills_root / "dfhis-company-environment/references/company-environment/本地预发环境信息.md",
        Path.home() / ".agents/skills/dfhis-company-environment/references/company-environment/本地预发环境信息.md",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return candidates[-1]


DOC = _resolve_doc()


def load_pg():
    for line in open(DOC, encoding="utf-8"):
        if line.startswith("|") and "postgresql" in line:
            cells = [c.strip() for c in line.rstrip("\n").split("|")]
            host_port = cells[2]
            password = cells[4]
            host, port = (host_port.split(":") + ["5432"])[:2]
            return host, int(port), password
    raise SystemExit("postgresql row not found in environment document")


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    sql = sys.argv[1]
    max_rows = int(sys.argv[2]) if len(sys.argv) > 2 else 50
    user = sys.argv[3] if len(sys.argv) > 3 else "postgres"
    dbname = sys.argv[4] if len(sys.argv) > 4 else "df_his"
    if not re.match(r"^\s*(select|with)\b", sql, re.I) or ";" in sql:
        raise SystemExit("only a single SELECT/WITH statement is allowed")
    host, port, password = load_pg()
    conn = psycopg2.connect(
        host=host, port=port, user=user, password=password, dbname=dbname,
        connect_timeout=10, options="-c default_transaction_read_only=on",
    )
    try:
        cur = conn.cursor()
        cur.execute(sql)
        cols = [d[0] for d in cur.description]
        rows = cur.fetchmany(max_rows)
        print(json.dumps({"columns": cols, "row_count": len(rows), "rows": rows}, ensure_ascii=False, default=str))
    finally:
        conn.close()


if __name__ == "__main__":
    main()
