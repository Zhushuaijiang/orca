#!/usr/bin/env python3
"""Credential-safe multi-environment publisher & online verifier for qc-ai universal client releases.

Targets:
  - 8001   (http://192.168.1.54:8001, qc-ai-152-platform-server-1 via 192.168.1.10 jump host)
  - 3199   (http://192.168.1.54:3199, qc199-mcp-transparent-platform via 192.168.1.10 jump host)
  - 5.178  (http://192.168.5.178, qc-ai-platform-server-1 direct; alias 5.78 / 192.168.5.78 accepted)
  - 18800  (http://192.168.1.10:18800, Download Center direct; preserves downloads.macos)

Never accepts, logs, or passes secrets in argv. Remote platform-server containers read
PLATFORM_ADMIN_KEY strictly inside container memory from env or /qc-secrets/PLATFORM_ADMIN_KEY.
"""
from __future__ import annotations

import argparse
import base64
import datetime
import hashlib
import json
import re
import shlex
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

ALL_TARGETS = ("8001", "3199", "5.178", "18800")

TARGET_ALIASES = {
    "8001": "8001",
    "192.168.1.54:8001": "8001",
    "1.54:8001": "8001",
    "qc152": "8001",
    "3199": "3199",
    "192.168.1.54:3199": "3199",
    "1.54:3199": "3199",
    "qc199": "3199",
    "5.178": "5.178",
    "192.168.5.178": "5.178",
    "df5178": "5.178",
    "5.78": "5.178",
    "192.168.5.78": "5.178",
    "18800": "18800",
    "1.10:18800": "18800",
    "192.168.1.10:18800": "18800",
}

PLATFORM_TARGET_CONFIG: dict[str, dict[str, str]] = {
    "8001": {
        "origin": "http://192.168.1.54:8001",
        "container": "qc-ai-152-platform-server-1",
        "tag": "qc152",
        "host": "root@192.168.1.54",
        "jump": "root@192.168.1.10",
    },
    "3199": {
        "origin": "http://192.168.1.54:3199",
        "container": "qc199-mcp-transparent-platform",
        "tag": "qc199",
        "host": "root@192.168.1.54",
        "jump": "root@192.168.1.10",
    },
    "5.178": {
        "origin": "http://192.168.5.178",
        "container": "qc-ai-platform-server-1",
        "tag": "df5178",
        "host": "root@192.168.5.178",
        "jump": "",
    },
}

DOWNLOAD_CENTER_HOST = "root@192.168.1.10"
DOWNLOAD_CENTER_ORIGIN = "http://192.168.1.10:18800"
DOWNLOAD_CENTER_BASE = "/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/his-ai-assistant"
DOWNLOAD_CENTER_BACKUPS = "/opt/workspace/github/hermes-agent-260623/bot_manager/backups/his-ai-assistant"
VERSION_RE = re.compile(r"^\d+\.\d+\.\d{6}\d?$")


def parse_targets(raw: str) -> tuple[list[str], list[str]]:
    text = str(raw or "all").strip()
    if not text or text.lower() == "all":
        return list(ALL_TARGETS), []
    resolved: list[str] = []
    notes: list[str] = []
    for token in text.split(","):
        key = token.strip().lower()
        if not key:
            continue
        if key == "all":
            for item in ALL_TARGETS:
                if item not in resolved:
                    resolved.append(item)
            continue
        canonical = TARGET_ALIASES.get(key)
        if not canonical:
            raise ValueError(f"不支持的目标环境: {token!r}（可选: all, 8001, 3199, 5.178, 18800）")
        if key in {"5.78", "192.168.5.78"}:
            notes.append(f"已将目标别名 {token.strip()} 归一为实际站点 192.168.5.178 (5.178)")
        if canonical not in resolved:
            resolved.append(canonical)
    if not resolved:
        raise ValueError("未指定任何有效目标环境")
    return resolved, notes


def fingerprint_file(path: Path) -> dict[str, Any]:
    h256 = hashlib.sha256()
    h512 = hashlib.sha512()
    size = 0
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            h256.update(chunk)
            h512.update(chunk)
            size += len(chunk)
    return {
        "size": size,
        "sha256": h256.hexdigest(),
        "sha512": base64.b64encode(h512.digest()).decode("ascii"),
    }


def validate_local_bundle(exe_path: Path, manifest_path: Path) -> dict[str, Any]:
    if not exe_path.is_file():
        raise FileNotFoundError(f"安装包不存在: {exe_path}")
    if not manifest_path.is_file():
        raise FileNotFoundError(f"配套兼容清单不存在: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("contractVersion") != "qc-client-upgrade-artifact.v1":
        raise ValueError("兼容清单 contractVersion 无效")
    artifact = manifest.get("artifact") or {}
    application = manifest.get("application") or {}
    version = str(artifact.get("version") or "").strip()
    if not VERSION_RE.fullmatch(version):
        raise ValueError(f"兼容清单版本号非法: {version!r}")
    if application.get("dirty") is not False:
        raise ValueError("兼容清单标记 dirty != false，拒绝发布脏构建产物")
    if artifact.get("fileName") != exe_path.name:
        raise ValueError(f"文件名不一致: exe={exe_path.name} vs manifest={artifact.get('fileName')}")
    fp = fingerprint_file(exe_path)
    if (
        fp["size"] != artifact.get("size")
        or fp["sha256"] != artifact.get("sha256")
        or fp["sha512"] != artifact.get("sha512")
    ):
        raise ValueError("安装包实际字节大小或 SHA-256/SHA-512 与配套兼容清单不一致")
    return {
        "version": version,
        "file_name": exe_path.name,
        "size": fp["size"],
        "sha256": fp["sha256"],
        "sha512": fp["sha512"],
        "build_sha": application.get("buildSha", ""),
        "app_asar_sha256": application.get("appAsarSha256", ""),
    }


def build_remote_platform_publisher_script(version: str, exe_name: str, remote_stage_dir: str) -> str:
    """Return a container-side Python script that reads PLATFORM_ADMIN_KEY strictly in memory."""
    return f"""import os, sys
import httpx

VER = {version!r}
EXE_NAME = {exe_name!r}
EXE_PATH = f"{remote_stage_dir}/{{EXE_NAME}}"
MANIFEST_PATH = f"{{EXE_PATH}}.compatibility-manifest.json"
TAG = os.environ.get("PUB_TAG", "site")
PORT = os.environ.get("PLATFORM_LISTEN_PORT", "8080")
BASE = f"http://127.0.0.1:{{PORT}}/api/platform/v1"

key = (os.environ.get("PLATFORM_ADMIN_KEY") or "").strip()
if not key and os.path.isfile("/qc-secrets/PLATFORM_ADMIN_KEY"):
    with open("/qc-secrets/PLATFORM_ADMIN_KEY", "r", encoding="utf-8") as handle:
        key = handle.read().strip()
if not key:
    print("ERROR: PLATFORM_ADMIN_KEY unavailable", file=sys.stderr)
    sys.exit(2)

with open(MANIFEST_PATH, "r", encoding="utf-8") as mf:
    manifest_text = mf.read()

headers = {{"X-Platform-Admin-Key": key}}
with httpx.Client(timeout=600.0) as client:
    with open(EXE_PATH, "rb") as ef:
        resp = client.post(
            f"{{BASE}}/client-release/upload",
            headers=headers,
            data={{
                "version": VER,
                "platform": "win",
                "compatibility_manifest": manifest_text,
            }},
            files={{"file": (EXE_NAME, ef, "application/octet-stream")}},
        )
    print("UPLOAD", TAG, resp.status_code, resp.text[:400])
    resp.raise_for_status()

    pub_headers = {{
        "X-Platform-Admin-Key": key,
        "Idempotency-Key": f"client-{{VER.replace('.', '')}}-{{TAG}}",
        "Content-Type": "application/json",
    }}
    resp2 = client.post(
        f"{{BASE}}/client-release/publish?platform=win",
        headers=pub_headers,
        json={{"version": VER, "channel": "stable"}},
    )
    print("PUBLISH", TAG, resp2.status_code, resp2.text[:600])
    resp2.raise_for_status()
"""


def build_download_center_metadata(
    existing_latest: dict[str, Any],
    existing_releases: Any,
    *,
    version: str,
    exe_name: str,
    size: int,
    sha256_hex: str,
    sha512_b64: str,
    now_iso: str,
    notes: str,
) -> tuple[dict[str, Any], Any, str]:
    if "macos" not in (existing_latest.get("downloads") or {}):
        raise ValueError("现有 latest.json 缺少 downloads.macos，拒绝覆盖")
    rel_path = f"releases/{version}/{exe_name}"
    if rel_path.startswith("/"):
        raise ValueError("downloads.windows.path 禁止带前导斜杠")
    win_entry = {
        "version": version,
        "filename": exe_name,
        "download_name": exe_name,
        "path": rel_path,
        "size": size,
        "size_label": f"{size / (1024 * 1024):.1f} MB",
        "sha256": sha256_hex,
    }
    updated_latest = json.loads(json.dumps(existing_latest))
    updated_latest["version"] = version
    updated_latest["published_at"] = now_iso
    updated_latest["notes"] = notes
    updated_latest["downloads"]["windows"] = win_entry

    new_rel = {
        "version": version,
        "published_at": now_iso,
        "notes": notes,
        "downloads": {
            "macos": updated_latest["downloads"]["macos"],
            "windows": win_entry,
        },
    }
    updated_releases = json.loads(json.dumps(existing_releases))
    if isinstance(updated_releases, dict) and isinstance(updated_releases.get("releases"), list):
        items = [r for r in updated_releases["releases"] if r.get("version") != version]
        items.insert(0, new_rel)
        updated_releases["releases"] = items
        updated_releases["latest"] = version
    elif isinstance(updated_releases, list):
        items = [r for r in updated_releases if r.get("version") != version]
        items.insert(0, new_rel)
        updated_releases = items

    single_line_sha512 = "".join(sha512_b64.split())
    latest_yml = (
        f"version: {version}\n"
        "files:\n"
        f"  - url: {exe_name}\n"
        f"    sha512: {single_line_sha512}\n"
        f"    size: {size}\n"
        f"path: {exe_name}\n"
        f"sha512: {single_line_sha512}\n"
        f"size: {size}\n"
        f"releaseDate: '{now_iso}'\n"
    )
    return updated_latest, updated_releases, latest_yml


def _run(cmd: list[str], *, input_text: str | None = None) -> str:
    proc = subprocess.run(cmd, input=input_text, text=True, capture_output=True)
    if proc.stdout:
        sys.stdout.write(proc.stdout)
    if proc.stderr:
        sys.stderr.write(proc.stderr)
    if proc.returncode != 0:
        raise RuntimeError(f"命令执行失败 (exit={proc.returncode}): {' '.join(cmd[:6])}")
    return proc.stdout


def publish_to_5178(exe_path: Path, manifest_path: Path, bundle: dict[str, Any]) -> None:
    ver_slug = bundle["version"].replace(".", "")
    stage = f"/tmp/qc-client-{ver_slug}"
    host = PLATFORM_TARGET_CONFIG["5.178"]["host"]
    container = PLATFORM_TARGET_CONFIG["5.178"]["container"]
    pub_script = build_remote_platform_publisher_script(bundle["version"], bundle["file_name"], stage)
    try:
        _run(["ssh", host, f"rm -rf {shlex.quote(stage)} && mkdir -p {shlex.quote(stage)}"])
        _run(["scp", "-q", str(exe_path), str(manifest_path), f"{host}:{stage}/"])
        _run(["ssh", host, f"cat > {shlex.quote(stage)}/pub.py && chmod 644 {shlex.quote(stage)}/pub.py"], input_text=pub_script)
        _run([
            "ssh", host,
            f"set -euo pipefail; "
            f"docker exec -u 0 {container} rm -rf {stage}; "
            f"docker cp {stage} {container}:{stage}; "
            f"docker exec -u 0 {container} sh -c 'chmod 755 {stage} && chmod 644 {stage}/*'; "
            f"docker exec -e PUB_TAG=df5178 {container} python3 {stage}/pub.py",
        ])
    finally:
        subprocess.run(
            ["ssh", host, f"docker exec -u 0 {container} rm -rf {stage} 2>/dev/null || true; rm -rf {stage}"],
            check=False,
        )


def publish_to_18800_and_154(
    exe_path: Path,
    manifest_path: Path,
    bundle: dict[str, Any],
    *,
    do_18800: bool,
    targets_154: list[str],
) -> None:
    ver = bundle["version"]
    exe_name = bundle["file_name"]
    stage = f"/tmp/qc-client-{ver.replace('.', '')}"
    try:
        _run(["ssh", DOWNLOAD_CENTER_HOST, f"rm -rf {shlex.quote(stage)} && mkdir -p {shlex.quote(stage)}"])
        _run(["scp", "-q", str(exe_path), str(manifest_path), f"{DOWNLOAD_CENTER_HOST}:{stage}/"])

        if do_18800:
            notes = (
                f"通用通吃版客户端 {ver}：单文件内置 Win10/11 64 位与 Win7 32/64 位运行时并附带配套兼容清单，"
                "支持零配置安装与在线自动更新。"
            )
            dc_script = f"""import base64, datetime, hashlib, json, os, shutil, tempfile
BASE = {DOWNLOAD_CENTER_BASE!r}
BACKUPS = os.path.join({DOWNLOAD_CENTER_BACKUPS!r}, {ver!r})
SRC_DIR = {stage!r}
VER = {ver!r}
EXE_NAME = {exe_name!r}
MANIFEST_NAME = EXE_NAME + ".compatibility-manifest.json"
NOTES = {notes!r}

src_exe = os.path.join(SRC_DIR, EXE_NAME)
h256, h512, size = hashlib.sha256(), hashlib.sha512(), 0
with open(src_exe, "rb") as f:
    for chunk in iter(lambda: f.read(1024 * 1024), b""):
        h256.update(chunk); h512.update(chunk); size += len(chunk)
sha256_hex = h256.hexdigest()
sha512_b64 = base64.b64encode(h512.digest()).decode("ascii")
now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()

os.makedirs(BACKUPS, exist_ok=True)
for fn in ("latest.json", "releases.json"):
    p = os.path.join(BASE, fn)
    if os.path.exists(p): shutil.copy2(p, os.path.join(BACKUPS, fn))
yml_path = os.path.join(BASE, "update", "win", "latest.yml")
if os.path.exists(yml_path): shutil.copy2(yml_path, os.path.join(BACKUPS, "latest.yml"))

rel_dir = os.path.join(BASE, "releases", VER)
os.makedirs(rel_dir, exist_ok=True)
for name in (EXE_NAME, MANIFEST_NAME):
    dst = os.path.join(rel_dir, name)
    shutil.copy2(os.path.join(SRC_DIR, name), dst)
    os.chmod(dst, 0o644)
upd_dir = os.path.join(BASE, "update", "win")
os.makedirs(upd_dir, exist_ok=True)
for name in (EXE_NAME, MANIFEST_NAME):
    target = os.path.join(upd_dir, name)
    if os.path.lexists(target): os.unlink(target)
    os.link(os.path.join(rel_dir, name), target)

def atomic_write(path, text):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".tmp-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fp: fp.write(text)
        os.chmod(tmp, 0o644); os.replace(tmp, path)
    except Exception:
        if os.path.exists(tmp): os.unlink(tmp)
        raise

latest_path = os.path.join(BASE, "latest.json")
with open(latest_path, "r", encoding="utf-8") as f: latest = json.load(f)
assert "macos" in latest.get("downloads", {{}}), "macos entry missing!"
win_entry = {{
    "version": VER, "filename": EXE_NAME, "download_name": EXE_NAME,
    "path": f"releases/{{VER}}/{{EXE_NAME}}", "size": size,
    "size_label": f"{{size / (1024 * 1024):.1f}} MB", "sha256": sha256_hex,
}}
latest["version"] = VER; latest["published_at"] = now_iso; latest["notes"] = NOTES
latest["downloads"]["windows"] = win_entry
atomic_write(latest_path, json.dumps(latest, ensure_ascii=False, indent=2) + "\\n")

releases_path = os.path.join(BASE, "releases.json")
with open(releases_path, "r", encoding="utf-8") as f: releases_doc = json.load(f)
items = releases_doc.get("releases") if isinstance(releases_doc, dict) else releases_doc
new_rel = {{"version": VER, "published_at": now_iso, "notes": NOTES,
            "downloads": {{"macos": latest["downloads"]["macos"], "windows": win_entry}}}}
if isinstance(items, list):
    items = [r for r in items if r.get("version") != VER]
    items.insert(0, new_rel)
    if isinstance(releases_doc, dict):
        releases_doc["releases"] = items; releases_doc["latest"] = VER
    else:
        releases_doc = items
atomic_write(releases_path, json.dumps(releases_doc, ensure_ascii=False, indent=2) + "\\n")

yml_text = (
    f"version: {{VER}}\\nfiles:\\n  - url: {{EXE_NAME}}\\n    sha512: {{sha512_b64}}\\n    size: {{size}}\\n"
    f"path: {{EXE_NAME}}\\nsha512: {{sha512_b64}}\\nsize: {{size}}\\nreleaseDate: '{{now_iso}}'\\n"
)
atomic_write(yml_path, yml_text)
print("PUBLISHED 18800 OK:", VER, size, sha256_hex[:16])
"""
            _run(["ssh", DOWNLOAD_CENTER_HOST, "python3 -"], input_text=dc_script)

        if targets_154:
            pub_script = build_remote_platform_publisher_script(ver, exe_name, stage)
            _run([
                "ssh", DOWNLOAD_CENTER_HOST,
                f"ssh -o BatchMode=yes root@192.168.1.54 'rm -rf {stage} && mkdir -p {stage}' && "
                f"scp -q {stage}/* root@192.168.1.54:{stage}/",
            ])
            _run([
                "ssh", DOWNLOAD_CENTER_HOST,
                f"ssh -o BatchMode=yes root@192.168.1.54 'cat > {stage}/pub.py && chmod 644 {stage}/pub.py'",
            ], input_text=pub_script)
            try:
                for tgt in targets_154:
                    cfg = PLATFORM_TARGET_CONFIG[tgt]
                    c = cfg["container"]
                    tag = cfg["tag"]
                    _run([
                        "ssh", DOWNLOAD_CENTER_HOST,
                        f"ssh -o BatchMode=yes root@192.168.1.54 '"
                        f"set -euo pipefail; "
                        f"docker exec -u 0 {c} rm -rf {stage}; "
                        f"docker cp {stage} {c}:{stage}; "
                        f"docker exec -u 0 {c} sh -c \"chmod 755 {stage} && chmod 644 {stage}/*\"; "
                        f"docker exec -e PUB_TAG={tag} {c} python3 {stage}/pub.py; "
                        f"docker exec -u 0 {c} rm -rf {stage}'",
                    ])
            finally:
                subprocess.run(
                    ["ssh", DOWNLOAD_CENTER_HOST, f"ssh -o BatchMode=yes root@192.168.1.54 'rm -rf {stage}'"],
                    check=False,
                )
    finally:
        subprocess.run(["ssh", DOWNLOAD_CENTER_HOST, f"rm -rf {stage}"], check=False)


def _no_proxy_opener() -> urllib.request.OpenerDirector:
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def verify_target(target: str, *, expected_version: str, expected_size: int | None = None) -> dict[str, Any]:
    opener = _no_proxy_opener()
    if target == "18800":
        win_req = urllib.request.Request(f"{DOWNLOAD_CENTER_ORIGIN}/downloads/his-ai-assistant/windows", method="HEAD")
        with opener.open(win_req, timeout=15) as resp:
            win_status = resp.status
            win_disp = resp.headers.get("Content-Disposition", "")
            win_len = int(resp.headers.get("Content-Length", "0"))
        mac_req = urllib.request.Request(f"{DOWNLOAD_CENTER_ORIGIN}/downloads/his-ai-assistant/macos", method="HEAD")
        with opener.open(mac_req, timeout=15) as resp:
            mac_status = resp.status
        with opener.open(f"{DOWNLOAD_CENTER_ORIGIN}/static/downloads/his-ai-assistant/update/win/latest.yml", timeout=15) as resp:
            yml_text = resp.read().decode("utf-8")
        ok = (
            win_status == 200
            and mac_status == 200
            and f"version: {expected_version}" in yml_text
            and expected_version in win_disp
            and (expected_size is None or win_len == expected_size)
        )
        return {
            "target": target,
            "origin": DOWNLOAD_CENTER_ORIGIN,
            "ok": ok,
            "windows_status": win_status,
            "windows_length": win_len,
            "windows_disposition": win_disp,
            "macos_status": mac_status,
        }

    cfg = PLATFORM_TARGET_CONFIG[target]
    origin = cfg["origin"]
    with opener.open(f"{origin}/api/v1/client/updates/win/latest.yml", timeout=90) as resp:
        yml_text = resp.read().decode("utf-8")
    ver_match = re.search(r"^version:\s*(\S+)", yml_text, re.MULTILINE)
    path_match = re.search(r"^path:\s*(\S+)", yml_text, re.MULTILINE)
    manifest_match = re.search(r"^compatibilityManifest:\s*(.+)$", yml_text, re.MULTILINE)
    actual_ver = ver_match.group(1) if ver_match else ""
    rel_path = path_match.group(1) if path_match else ""
    manifest_raw = manifest_match.group(1).strip() if manifest_match else "null"
    manifest_ok = manifest_raw != "null" and '"dirty":false' in manifest_raw

    range_status = 0
    content_range = ""
    if rel_path:
        file_url = f"{origin}/api/v1/client/updates/win/{rel_path.lstrip('/')}"
        req = urllib.request.Request(file_url, headers={"Range": "bytes=0-0"}, method="GET")
        with opener.open(req, timeout=20) as resp:
            range_status = resp.status
            content_range = resp.headers.get("Content-Range", "")
            resp.read(1)

    pairing_status = 0
    try:
        opener.open(f"{origin}/api/v1/client/pairing/installer?code=INVALID", timeout=15)
    except urllib.error.HTTPError as err:
        pairing_status = err.code

    size_ok = expected_size is None or content_range.endswith(f"/{expected_size}")
    ok = (
        actual_ver == expected_version
        and manifest_ok
        and range_status == 206
        and size_ok
        and pairing_status == 401
    )
    return {
        "target": target,
        "origin": origin,
        "ok": ok,
        "version": actual_ver,
        "path": rel_path,
        "manifest_present": manifest_ok,
        "range_status": range_status,
        "content_range": content_range,
        "pairing_invalid_status": pairing_status,
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Publish & verify qc-ai Windows universal client across 8001, 3199, 5.178, 18800")
    parser.add_argument("--exe", help="Path to local universal installer .exe")
    parser.add_argument("--manifest", help="Path to .compatibility-manifest.json (defaults to <exe>.compatibility-manifest.json)")
    parser.add_argument("--version", help="Expected version (required for --verify-only when --exe is omitted)")
    parser.add_argument("--targets", default="all", help="Comma-separated targets: all | 8001,3199,5.178,18800 (alias 5.78 -> 5.178)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Validate bundle and show plan without mutating remote hosts (default)")
    mode.add_argument("--execute", action="store_true", help="Upload, publish, and verify selected targets")
    mode.add_argument("--verify-only", action="store_true", help="Only run read-only online verification against selected targets")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    targets, notes = parse_targets(args.targets)
    for note in notes:
        print(f"[note] {note}")

    bundle: dict[str, Any] | None = None
    exe_path: Path | None = None
    manifest_path: Path | None = None
    if args.exe:
        exe_path = Path(args.exe).expanduser().resolve()
        manifest_path = Path(args.manifest).expanduser().resolve() if args.manifest else Path(f"{exe_path}.compatibility-manifest.json")
        bundle = validate_local_bundle(exe_path, manifest_path)

    if args.verify_only:
        expected_version = args.version or (bundle["version"] if bundle else "")
        if not expected_version:
            raise SystemExit("--verify-only 需要提供 --version 或 --exe")
        expected_size = bundle["size"] if bundle else None
        results = [verify_target(t, expected_version=expected_version, expected_size=expected_size) for t in targets]
        print(json.dumps({"mode": "verify-only", "expected_version": expected_version, "results": results}, ensure_ascii=False, indent=2))
        return 0 if all(r["ok"] for r in results) else 1

    if not bundle or not exe_path or not manifest_path:
        raise SystemExit("上传发布或 --dry-run 模式必须指定 --exe")

    if not args.execute:
        plan = {
            "mode": "dry-run",
            "bundle": bundle,
            "targets": targets,
            "steps": [
                f"Upload & publish {bundle['file_name']} ({bundle['version']}) -> {t}" for t in targets
            ],
        }
        print(json.dumps(plan, ensure_ascii=False, indent=2))
        return 0

    if "5.178" in targets:
        publish_to_5178(exe_path, manifest_path, bundle)
    do_18800 = "18800" in targets
    targets_154 = [t for t in targets if t in {"3199", "8001"}]
    if do_18800 or targets_154:
        publish_to_18800_and_154(exe_path, manifest_path, bundle, do_18800=do_18800, targets_154=targets_154)

    results = [verify_target(t, expected_version=bundle["version"], expected_size=bundle["size"]) for t in targets]
    print(json.dumps({"mode": "execute", "bundle": bundle, "results": results}, ensure_ascii=False, indent=2))
    return 0 if all(r["ok"] for r in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
