#!/usr/bin/env python3
"""Find sessions for a Yunxiao/DFHIS requirement ID.

Usage:
  python3 find-yunxiao-session.py DFHIS-31967
  python3 find-yunxiao-session.py DFHIS-31967 --json

Scans:
  1. <archive dir>/.session-meta.json + .session-history.jsonl (written at archive time)
  2. Live scan of all agent stores (Kimi/Codex/Claude/OpenCode/Pi) whose
     cwd/title/first-prompt mentions the ID — catches sessions that worked
     on the requirement AFTER archiving.
  3. Content scan (Codex/Claude): grep the req ID inside session files, not
     just metadata.

Caveats learned from DFHIS-31984 (2026-08-18):
  - .session-meta.json / .session-history.jsonl record the ARCHIVE SCRIPT
    CALLER's session (a pi service session), NOT the session that did the
    work. For DFHIS-31984 they pointed at an old June pi session while the
    real 9.5MB work session lived in Codex. Archive hits are annotated and
    sorted last.
  - Requirement work sessions usually run with cwd = the workspace root
    (e.g. ~/workspace/yunxiao), NOT the requirement subdir, so cwd/title
    matching alone misses them. The content scan is the reliable path.
"""

import argparse
import json
import os
import pathlib
import re
import sqlite3
import subprocess
import sys

HOME = pathlib.Path.home()
ARCHIVE_ROOT = pathlib.Path(
    os.environ.get("YUNXIAO_WORKSPACE")
    or os.environ.get("ARCHIVE_WORKSPACE_PATH")
    or (HOME / "workspace" / "yunxiao")
).expanduser()

def load_archive_meta(req_id, archive_root=None):
    """Read .session-meta.json and .session-history.jsonl from the archive dir."""
    root = pathlib.Path(archive_root) if archive_root else ARCHIVE_ROOT
    req_dir = root / req_id
    results = []
    meta_path = req_dir / ".session-meta.json"
    hist_path = req_dir / ".session-history.jsonl"

    if hist_path.exists():
        try:
            for line in hist_path.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    e = json.loads(line)
                    e["source"] = "archive-history"
                    e["note"] = "归档脚本调用者会话（通常为 pi），非实际干活会话，仅供参考"
                    results.append(e)
        except Exception:
            pass
    if meta_path.exists():
        try:
            e = json.loads(meta_path.read_text(encoding="utf-8"))
            e["source"] = "archive-meta"
            e["note"] = "归档脚本调用者会话（通常为 pi），非实际干活会话，仅供参考"
            results.append(e)
        except Exception:
            pass
    return results


def scan_live_sessions(req_id, archive_root=None):
    """Scan agent stores for sessions whose cwd/title mentions the ID."""
    results = []
    root = pathlib.Path(archive_root) if archive_root else ARCHIVE_ROOT
    req_dir_str = str(root / req_id)

    # Codex — metadata match OR full-content match. DFHIS-31984's real work
    # session ran with cwd = workspace root, so only the content scan finds it.
    for codex_home in [HOME / ".codex", HOME / "Library/Application Support/Orca/codex-runtime-home/home"]:
        if not codex_home.exists():
            continue
        for rollout in codex_home.joinpath("sessions").rglob("rollout-*.jsonl"):
            try:
                data = rollout.read_bytes()
                hits = data.count(req_id.encode())
                payload = {}
                for i, line in enumerate(data.splitlines()):
                    if i > 30:
                        break
                    try:
                        rec = json.loads(line)
                    except Exception:
                        continue
                    if rec.get("type") == "session_meta":
                        payload = rec.get("payload") or rec
                        break
                title = payload.get("title", "") or ""
                cwd = payload.get("cwd", "") or ""
                meta_match = req_id in title or cwd == req_dir_str or cwd.startswith(req_dir_str + os.sep)
                if meta_match or hits > 0:
                    results.append({
                        "sessionId": payload.get("id") or rollout.stem,
                        "agentType": "codex",
                        "model": payload.get("model", ""),
                        "title": title[:200],
                        "workDir": cwd,
                        "sessionDir": str(rollout),
                        "mtime": rollout.stat().st_mtime,
                        "source": "live-scan" if meta_match else "content-scan",
                        "contentHits": hits,
                    })
            except Exception:
                continue

    # Kimi
    kimi_root = HOME / ".kimi-code" / "sessions"
    if kimi_root.exists():
        for wd_dir in kimi_root.iterdir():
            if not wd_dir.is_dir() or not wd_dir.name.startswith("wd_"):
                continue
            for sess_dir in wd_dir.iterdir():
                if not sess_dir.is_dir() or not sess_dir.name.startswith("session_"):
                    continue
                sp = sess_dir / "state.json"
                if not sp.exists():
                    continue
                try:
                    state = json.loads(sp.read_text(encoding="utf-8"))
                    title = state.get("title", "") or ""
                    prompt = state.get("lastPrompt", "") or ""
                    cwd = state.get("cwd", "") or ""
                    if req_id in title or req_id in prompt or cwd == req_dir_str or cwd.startswith(req_dir_str + os.sep):
                        results.append({
                            "sessionId": state.get("id", sess_dir.name),
                            "agentType": "kimi-code",
                            "model": state.get("modelAlias", ""),
                            "title": (title or prompt)[:200],
                            "workDir": cwd,
                            "sessionDir": str(sess_dir),
                            "mtime": sp.stat().st_mtime,
                            "source": "live-scan",
                        })
                except Exception:
                    continue

    # Claude — cwd match OR content mention
    for f in (HOME / ".claude" / "projects").rglob("*.jsonl"):
        try:
            data = f.read_bytes()
            if not data:
                continue
            first = json.loads(data.splitlines()[0])
            cwd = first.get("cwd", "") or ""
            hits = data.count(req_id.encode())
            meta_match = cwd == req_dir_str or cwd.startswith(req_dir_str + os.sep) or req_id in cwd
            if meta_match or hits > 0:
                results.append({
                    "sessionId": first.get("sessionId") or f.stem,
                    "agentType": "claude",
                    "model": "",
                    "title": "",
                    "workDir": cwd,
                    "sessionDir": str(f),
                    "mtime": f.stat().st_mtime,
                    "source": "live-scan" if meta_match else "content-scan",
                    "contentHits": hits,
                })
        except Exception:
            continue

    # OpenCode
    db = HOME / ".local" / "share" / "opencode" / "opencode.db"
    if db.exists():
        try:
            conn = sqlite3.connect(str(db))
            conn.row_factory = sqlite3.Row
            for row in conn.execute(
                "SELECT id, title, directory, model, time_updated FROM session "
                "WHERE title LIKE ? OR directory = ? OR directory LIKE ?",
                (f"%{req_id}%", req_dir_str, req_dir_str + os.sep + "%")
            ).fetchall():
                model_name = row["model"] or ""
                try:
                    model_name = json.loads(model_name).get("id", model_name)
                except Exception:
                    pass
                results.append({
                    "sessionId": row["id"],
                    "agentType": "opencode",
                    "model": model_name,
                    "title": (row["title"] or "")[:200],
                    "workDir": row["directory"] or "",
                    "sessionDir": "",
                    "mtime": (row["time_updated"] or 0) / 1000,
                    "source": "live-scan",
                })
            conn.close()
        except Exception:
            pass

    # Deduplicate by sessionId, keep first
    seen = set()
    deduped = []
    for s in results:
        if s["sessionId"] not in seen:
            seen.add(s["sessionId"])
            deduped.append(s)
    return sorted(deduped, key=lambda x: x.get("mtime", 0), reverse=True)


def resume_hint(session):
    """Build a resume command hint for the session."""
    agent = session.get("agentType", "")
    sid = session.get("sessionId", "")
    wd = session.get("workDir", "")
    if agent == "kimi-code":
        return f"cd {wd} && kimi --session {sid}"
    if agent == "codex":
        return f"cd {wd} && codex resume {sid}"
    if agent == "claude":
        return f"cd {wd} && claude --resume {sid}"
    if agent == "opencode":
        return f"cd {wd} && opencode --session {sid}"
    if agent in ("pi", "omp", "prime-agent"):
        return f"cd {wd} && {agent} --session {sid}"
    return ""


def main():
    parser = argparse.ArgumentParser(description="Find sessions for a DFHIS requirement ID")
    parser.add_argument("req_id", help="e.g. DFHIS-31967")
    parser.add_argument("--json", action="store_true", help="Emit raw JSON")
    parser.add_argument(
        "--archive-root",
        type=pathlib.Path,
        default=ARCHIVE_ROOT,
        help="Yunxiao requirement archive root (defaults to $YUNXIAO_WORKSPACE or ~/workspace/yunxiao)",
    )
    args = parser.parse_args()

    req_id = args.req_id.upper()
    archive_root = args.archive_root.expanduser()
    archive_meta = load_archive_meta(req_id, archive_root=archive_root)
    live = scan_live_sessions(req_id, archive_root=archive_root)

    # Combine: live/content matches first, archive-meta LAST — archive entries
    # record the archive-script caller's session, not the work session
    # (DFHIS-31984 lesson), so they must not shadow or outrank real hits.
    all_sessions = []
    seen = set()
    for s in live + archive_meta:
        if s["sessionId"] not in seen:
            seen.add(s["sessionId"])
            all_sessions.append(s)

    if not all_sessions:
        print(f"未找到 {req_id} 的相关会话（无归档元数据，实时扫描也无匹配）")
        return 1

    if args.json:
        print(json.dumps({"reqId": req_id, "sessions": all_sessions}, ensure_ascii=False, indent=2))
        return 0

    print(f"\n=== {req_id} 相关会话（共 {len(all_sessions)} 个）===")
    print()
    for i, s in enumerate(all_sessions, 1):
        source = s.get("source", "")
        agent = s.get("agentType", "")
        sid = s.get("sessionId", "")
        title = s.get("title", "") or ""
        wd = s.get("workDir", "") or ""
        mtime = s.get("mtime", 0)
        hits = s.get("contentHits")
        ts = ""
        if mtime:
            from datetime import datetime
            ts = datetime.fromtimestamp(mtime).strftime("%Y-%m-%d %H:%M")
        hint = resume_hint(s)
        print(f"  [{i}] {agent}  {sid}")
        detail = f"      时间: {ts}  来源: {source}"
        if hits:
            detail += f"  内容提及: {hits} 次"
        print(detail)
        if title:
            print(f"      标题: {title[:70]}")
        if wd:
            print(f"      cwd:  {wd}")
        if s.get("note"):
            print(f"      ⚠ {s['note']}")
        if hint:
            print(f"      恢复: {hint}")
        print()

    # Summary
    archive_count = len(archive_meta)
    live_count = len(live)
    print(f"（{live_count} 条来自实时/内容扫描，{archive_count} 条来自归档元数据（调用者会话，勿当干活会话），去重后 {len(all_sessions)} 条）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
