#!/usr/bin/env python3
"""Stage only committed, reviewed runtime files; never read dirty file contents."""
import argparse
import hashlib
import io
import json
import subprocess
import tarfile
from pathlib import Path, PurePosixPath


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args])


def safe_path(value):
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or "\\" in value or not path.parts:
        raise ValueError("Unsafe repository path")
    if any(p in {"node_modules", "__pycache__", ".git"} or p.startswith("._") for p in path.parts):
        raise ValueError("Build/runtime debris in source selection")
    if any(p == ".env" or p.startswith(".env.") for p in path.parts):
        raise ValueError("Environment profiles cannot enter source archives")
    return path.as_posix()


def stage(repo, ref, output, roots, baseline=None, file_list=None):
    if output.exists():
        raise ValueError("Output already exists; choose a new release directory")
    commit = git(repo, "rev-parse", "--verify", ref + "^{commit}").decode().strip()
    roots = [safe_path(r).rstrip("/") for r in roots]
    if not roots:
        raise ValueError("Explicit reviewed runtime roots are required")
    if baseline:
        base = git(repo, "rev-parse", "--verify", baseline + "^{commit}").decode().strip()
        changes = git(repo, "diff", "--name-status", "--no-renames", "-z", base, commit, "--", *roots).split(b"\0")
        pairs = list(zip(changes[0:-1:2], changes[1:-1:2]))
        removed = [p.decode() for status, p in pairs if status == b"D"]
        if removed:
            raise ValueError("Deleted runtime files require an explicit removal review: " + ", ".join(removed))
        files = [p.decode() for status, p in pairs if status in {b"A", b"M", b"T"}]
    else:
        base = None
        files = json.loads(Path(file_list).read_text())
        if not isinstance(files, list) or not all(isinstance(p, str) for p in files):
            raise ValueError("File list must be a JSON array of reviewed repository paths")
    if not files or len(set(files)) != len(files):
        raise ValueError("Source selection is empty or contains duplicates")
    selected = []
    for name in sorted(files):
        name = safe_path(name)
        if not any(name == root or name.startswith(root + "/") for root in roots):
            raise ValueError("Selected file is outside reviewed roots: " + name)
        entry = git(repo, "ls-tree", "-z", commit, "--", name).split(b"\0")[0]
        if not entry or entry.split()[0] not in {b"100644", b"100755"}:
            raise ValueError("Only regular committed files may be staged: " + name)
        data = git(repo, "show", commit + ":" + name)
        selected.append((name, data, int(entry.split()[0], 8) & 0o777))
    output.mkdir(parents=True, mode=0o700)
    manifest = {"contractVersion": "qc-ai-source-stage.v1", "commit": commit,
                "baselineCommit": base, "runtimeRoots": roots, "files": []}
    with tarfile.open(output / "sources.tar.gz", "w:gz") as archive:
        for name, data, mode in selected:
            dest = output / "source" / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            dest.chmod(mode)
            info = tarfile.TarInfo(name)
            info.size, info.mode, info.mtime = len(data), mode, 0
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            archive.addfile(info, io.BytesIO(data))
            manifest["files"].append({"path": name, "sha256": hashlib.sha256(data).hexdigest(), "mode": oct(mode)})
    manifest["archiveSha256"] = hashlib.sha256((output / "sources.tar.gz").read_bytes()).hexdigest()
    (output / "source-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--ref", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--root", action="append", required=True, help="Reviewed repository runtime root")
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("--baseline", help="Previously verified program commit, not an inferred image label")
    choice.add_argument("--file-list", type=Path, help="JSON list derived from runtime comparison/dependency closure")
    args = parser.parse_args()
    value = stage(args.repo, args.ref, args.out, args.root, args.baseline, args.file_list)
    print(json.dumps({"commit": value["commit"], "fileCount": len(value["files"]), "archiveSha256": value["archiveSha256"]}))


if __name__ == "__main__":
    main()
