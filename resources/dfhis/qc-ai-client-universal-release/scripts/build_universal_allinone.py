#!/usr/bin/env python3
"""One-click builder for qc-ai Windows universal all-in-one installer + compatibility manifest.

Builds Win10 x64 + Win7 x64/ia32 (prod), packages the 3-payload universal-allinone.exe
with its .compatibility-manifest.json, cross-verifies via platform-server's Python
verify_client_upgrade_artifact, and copies the verified pair to the delivery directory.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

VERSION_RE = re.compile(r"^(\d+\.\d+)\.(\d{6})(\d?)$")
DEFAULT_OUTPUT_DIR = Path(
    os.environ.get("QC_RELEASE_OUTPUT_DIR")
    or (Path.home() / "workspace" / "qc-ai 发布" / "通用发布包")
)


def format_display_version(version: str) -> str:
    match = VERSION_RE.fullmatch(str(version or "").strip())
    if not match:
        raise ValueError(f"非法版本号格式: {version!r}（需匹配 0.2.YYMMDD[S]）")
    major_minor, yymmdd, rev = match.groups()
    if rev:
        return f"v{major_minor}_{yymmdd}.{rev}"
    return f"v{major_minor}_{yymmdd}"


def validate_version_pair(package_json: dict) -> tuple[str, str]:
    version = str(package_json.get("version") or "").strip()
    display = str(package_json.get("displayVersion") or "").strip()
    expected = format_display_version(version)
    if display != expected:
        raise ValueError(
            f"package.json version ({version}) 与 displayVersion ({display}) 不匹配，预期 {expected}"
        )
    return version, display


def find_seven_zip(explicit: str | None = None) -> str:
    if explicit:
        path = Path(explicit).expanduser().resolve()
        if not path.is_file():
            raise FileNotFoundError(f"指定的 7zz/7z 不存在: {path}")
        return str(path)
    env_override = str(os.environ.get("QC_RELEASE_7ZA") or "").strip()
    if env_override and Path(env_override).is_file():
        return str(Path(env_override).resolve())
    candidates = [
        Path.home() / ".local" / "bin" / "7zz",
        Path("/opt/homebrew/bin/7zz"),
        Path("/usr/local/bin/7zz"),
        Path("/usr/bin/7zz"),
        Path("/usr/bin/7z"),
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    found = shutil.which("7zz") or shutil.which("7z")
    if found:
        return found
    raise FileNotFoundError("未找到 7zz 或 7z（>=24.09，支持 NSIS 与 BCJ2 解码），请通过 --seven-zip 或 QC_RELEASE_7ZA 指定")


def detect_repo_root(explicit: str | None) -> Path:
    if explicit:
        root = Path(explicit).expanduser().resolve()
    else:
        # .agents/skills/qc-ai-client-universal-release/scripts/build_universal_allinone.py -> repo root is 4 parents up
        root = Path(__file__).resolve().parents[4]
    if not (root / "qc-ai" / "code-qc-client-vue3" / "package.json").is_file():
        raise FileNotFoundError(f"未找到 qc-ai/code-qc-client-vue3/package.json，请通过 --repo 指定 qc-ai 仓库或干净 worktree 根目录: {root}")
    return root


def assert_clean_worktree(repo_root: Path) -> str:
    status = subprocess.run(
        ["git", "-C", str(repo_root), "status", "--porcelain"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    if status:
        raise RuntimeError(
            "工作树不干净，禁止构建正式通吃包（会触发 dirty:true 拦截）。请提交或新建干净 git worktree 后再构建。\n"
            + "\n".join(status.splitlines()[:10])
        )
    sha = subprocess.run(
        ["git", "-C", str(repo_root), "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    return sha


def assert_valid_node_modules(client_dir: Path) -> None:
    nm = client_dir / "node_modules"
    if nm.is_symlink():
        raise RuntimeError(
            f"{nm} 是符号链接，会导致 git status 报告 untracked 并使 build-info dirty:true；"
            "请改用 APFS cp -cR 复制实目录或执行 npm ci。"
        )
    if not nm.is_dir():
        raise FileNotFoundError(f"缺少依赖目录 {nm}，请先安装依赖或用 APFS cp -cR 克隆主仓 node_modules。")
    if (nm / "node_modules").exists():
        raise RuntimeError(f"检测到嵌套依赖目录 {nm / 'node_modules'}，请删除后重新准备干净目录。")


def run_step(cmd: list[str], *, cwd: Path, env: dict[str, str], dry_run: bool) -> None:
    printable = " ".join(cmd)
    print(f"[build] ({cwd}) $ {printable}")
    if not dry_run:
        subprocess.run(cmd, cwd=str(cwd), env=env, check=True)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_with_python_guard(repo_root: Path, exe_path: Path, manifest_path: Path, version: str, dry_run: bool) -> None:
    platform_dir = repo_root / "platform-server"
    venv_rel = Path("Scripts/python.exe") if os.name == "nt" else Path("bin/python")
    his_workspace = Path(os.environ.get("HIS_WORKSPACE_ROOT") or (Path.home() / "workspace" / "code" / "dongfang" / "his"))
    py_candidates = [
        repo_root / "qc-server" / ".venv" / venv_rel,
        his_workspace / "qc-ai" / "qc-server" / ".venv" / venv_rel,
        Path(sys.executable),
    ]
    py_bin = next((str(p) for p in py_candidates if p.is_file()), sys.executable)
    snippet = (
        "import json; from pathlib import Path; "
        "from app.client_upgrade_artifact import verify_client_upgrade_artifact; "
        f"exe=Path({str(exe_path)!r}); mf=Path({str(manifest_path)!r}); "
        f"ev=verify_client_upgrade_artifact(exe, json.loads(mf.read_text('utf-8')), platform='win', version={version!r}, file_name=exe.name); "
        "print('[verify-python]', ev)"
    )
    env = os.environ.copy()
    env["PYTHONPATH"] = str(platform_dir)
    run_step([py_bin, "-c", snippet], cwd=platform_dir, env=env, dry_run=dry_run)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Build qc-ai Windows universal-allinone.exe + .compatibility-manifest.json")
    parser.add_argument("--repo", help="Path to clean qc-ai git repo or worktree root")
    parser.add_argument("--output-dir", default=str(DEFAULT_OUTPUT_DIR), help="Delivery folder for allinone .exe + manifest")
    parser.add_argument("--sync-dist-dir", help="Optional secondary dist/ folder (e.g., main repo dist/) to copy artifacts into")
    parser.add_argument("--seven-zip", help="Explicit path to 7zz/7z (>=24.09)")
    parser.add_argument("--prune-old", action="store_true", help="Remove older qc-client-setup-*-universal-allinone.exe* in --output-dir")
    parser.add_argument("--dry-run", action="store_true", help="Validate preconditions and print build steps without executing")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    repo_root = detect_repo_root(args.repo)
    client_dir = repo_root / "qc-ai" / "code-qc-client-vue3"
    pkg_json = json.loads((client_dir / "package.json").read_text(encoding="utf-8"))
    version, display_version = validate_version_pair(pkg_json)
    seven_zip = find_seven_zip(args.seven_zip)
    head_sha = assert_clean_worktree(repo_root)
    assert_valid_node_modules(client_dir)

    print(f"[preflight] repo={repo_root} head={head_sha[:12]} version={version} ({display_version}) 7z={seven_zip}")

    env = os.environ.copy()
    env["QC_RELEASE_7ZA"] = seven_zip

    # 1. Win10 x64 prod build + verify + stage
    run_step(["node", "scripts/write-build-info.js"], cwd=client_dir, env=env, dry_run=args.dry_run)
    run_step(["npm", "run", "typecheck"], cwd=client_dir, env=env, dry_run=args.dry_run)
    run_step(["npm", "run", "build:renderer"], cwd=client_dir, env=env, dry_run=args.dry_run)
    run_step(
        ["npx", "electron-builder", "--win", "--x64", "-c.extraMetadata.qcClientEnv=prod", "-c.win.signAndEditExecutable=false"],
        cwd=client_dir,
        env=env,
        dry_run=args.dry_run,
    )
    run_step(
        ["node", "scripts/verify-his-release-artifact.js", "release/win-unpacked/resources/app.asar", "--expected-env", "prod"],
        cwd=client_dir,
        env=env,
        dry_run=args.dry_run,
    )
    run_step(["node", "scripts/stage-release-artifact.js", "win", "universal"], cwd=client_dir, env=env, dry_run=args.dry_run)

    # 2. Win7 x64 + ia32 prod build + verify
    win7_env = env.copy()
    win7_env["QC_CLIENT_ENV"] = "prod"
    run_step(["node", "scripts/package-win7.js"], cwd=client_dir, env=win7_env, dry_run=args.dry_run)
    run_step(
        ["node", "scripts/verify-his-release-artifact.js", "release/win-unpacked/resources/app.asar", "--expected-env", "prod"],
        cwd=client_dir,
        env=env,
        dry_run=args.dry_run,
    )
    run_step(
        ["node", "scripts/verify-his-release-artifact.js", "release/win-ia32-unpacked/resources/app.asar", "--expected-env", "prod"],
        cwd=client_dir,
        env=env,
        dry_run=args.dry_run,
    )

    # 3. All-in-one + compatibility manifest
    run_step(["node", "scripts/package-allinone.js", "--pack", "universal"], cwd=client_dir, env=env, dry_run=args.dry_run)

    exe_path = client_dir / "dist" / f"qc-client-setup-{version}-universal-allinone.exe"
    manifest_path = Path(f"{exe_path}.compatibility-manifest.json")

    # 4. Cross-verify with Python server guard
    verify_with_python_guard(repo_root, exe_path, manifest_path, version, args.dry_run)

    # 5. Deliver to output dir
    output_dir = Path(args.output_dir).expanduser()
    if args.dry_run:
        print(f"[dry-run] would copy {exe_path.name} and {manifest_path.name} -> {output_dir}")
        return 0

    output_dir.mkdir(parents=True, exist_ok=True)
    if args.prune_old:
        for old in output_dir.glob("qc-client-setup-*-universal-allinone.exe*"):
            if old.name not in {exe_path.name, manifest_path.name}:
                old.unlink()
    shutil.copy2(exe_path, output_dir / exe_path.name)
    shutil.copy2(manifest_path, output_dir / manifest_path.name)

    if args.sync_dist_dir:
        sync_dir = Path(args.sync_dist_dir).expanduser()
        sync_dir.mkdir(parents=True, exist_ok=True)
        for artifact in (client_dir / "dist").glob(f"qc-client-setup-{version}-*"):
            if artifact.is_file():
                shutil.copy2(artifact, sync_dir / artifact.name)

    summary = {
        "version": version,
        "displayVersion": display_version,
        "buildSha": head_sha,
        "exe": str(output_dir / exe_path.name),
        "size": exe_path.stat().st_size,
        "sha256": sha256_file(exe_path),
        "manifest": str(output_dir / manifest_path.name),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
