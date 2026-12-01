#!/usr/bin/env python3
"""只读规划指定需求到统一聚合服务的移植；不自动执行或认定合并。"""
import argparse
import datetime
import json
import os
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit

TARGET_REPO = "df-agg-service"
TARGET_BRANCH = "release_2.15.3_250515"
ITEM_RE = re.compile(r"(?<![A-Za-z0-9])(?:DFHIS|ORIGIN)-[0-9]+(?![A-Za-z0-9])", re.I)


class PlanError(Exception):
    pass


def git(repo, *args, check=True):
    result = subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True,
        encoding="utf-8", errors="replace", shell=False, timeout=120,
    )
    if check and result.returncode:
        # 认证错误可能回显带凭据的URL；不把原始stderr写入共享证据。
        raise PlanError("Git只读核查失败：" + args[0] + "，退出码=" + str(result.returncode))
    return result


def text(repo, *args):
    return git(repo, *args).stdout.strip()


def repo_root(repo):
    if not repo.is_dir():
        raise PlanError("仓库目录不存在：" + repo.name)
    actual = Path(text(repo, "rev-parse", "--show-toplevel")).resolve()
    if os.path.normcase(str(actual)) != os.path.normcase(str(repo.resolve())):
        raise PlanError("目录不是独立仓库根：" + repo.name)


def relative(value):
    p = PurePosixPath(value)
    if not value or p.is_absolute() or ".." in p.parts or "\\" in value or ":" in value:
        raise PlanError("迁移清单包含越界路径")
    return str(p)


def load_json(repo, ref, file):
    return json.loads(git(repo, "show", ref + ":" + relative(file)).stdout)


def remote_identity(value):
    if "://" in value:
        p = urlsplit(value)
        if p.scheme == "file":
            return os.path.normcase(str(Path(p.path).resolve()))
        return (p.hostname or "").lower() + "/" + p.path.strip("/").removesuffix(".git")
    scp = re.fullmatch(r"(?:[^@/:]+@)?([^/:]+):(.+)", value)
    if scp and not re.match(r"^[A-Za-z]:[\\/]", value):
        return scp.group(1).lower() + "/" + scp.group(2).strip("/").removesuffix(".git")
    return os.path.normcase(str(Path(value).resolve()))


def validate_output(output, repositories):
    if not output:
        return
    if output.suffix.lower() != ".json" or output.exists():
        raise PlanError("输出必须是新的.json证据文件，不能覆盖已有文件")
    for repo in repositories:
        if output == repo or repo in output.parents:
            raise PlanError("证据不能写入业务仓库")
    parent = output.parent
    while not parent.exists() and parent != parent.parent:
        parent = parent.parent
    if parent.is_dir() and git(parent, "rev-parse", "--show-toplevel", check=False).returncode == 0:
        raise PlanError("证据不能写入任何Git工作区")


def changed_files(repo, sha, parents):
    args = ["diff-tree", "--root", "--no-commit-id", "--name-status", "-r", "-M", "-z"]
    # merge仅展示第一父差异，明确要求人工选父；绝不自动执行-m。
    args += [parents[0], sha] if parents else [sha]
    tokens = git(repo, *args).stdout.split("\0")
    result, index = [], 0
    while index < len(tokens) and tokens[index]:
        status = tokens[index].strip(); index += 1
        old = tokens[index]; index += 1
        new = old
        if status.startswith(("R", "C")):
            new = tokens[index]; index += 1
        result.append({"status": status, "source_path": new, "old_source_path": old})
    return result


def publication_guard(repo, target_ref, checkpoint, checkpoint_file, allow_network):
    tag = checkpoint.get("checkpoint_tag")
    result = {"tag": tag, "state": "not_checked_no_network", "usable_as_cursor": False}
    if not allow_network:
        return result
    if not tag or git(repo, "check-ref-format", "refs/tags/" + tag, check=False).returncode:
        result["state"] = "invalid_checkpoint_tag"
        return result
    rows = text(repo, "ls-remote", "origin", "refs/heads/" + TARGET_BRANCH,
                "refs/tags/" + tag, "refs/tags/" + tag + "^{}")
    refs = {row.split()[1]: row.split()[0] for row in rows.splitlines() if row.strip()}
    peeled = refs.get("refs/tags/" + tag + "^{}")
    target_sha = text(repo, "rev-parse", target_ref)
    result.update({"remote_target_sha": refs.get("refs/heads/" + TARGET_BRANCH),
                   "tag_object": refs.get("refs/tags/" + tag), "peeled_commit": peeled})
    if result["remote_target_sha"] != target_sha:
        result["state"] = "remote_target_changed"
    elif not peeled:
        result["state"] = "annotated_tag_missing"
    elif git(repo, "merge-base", "--is-ancestor", peeled, target_sha, check=False).returncode:
        result["state"] = "tag_not_ancestor_of_target"
    elif load_json(repo, peeled, checkpoint_file) != checkpoint:
        result["state"] = "tag_checkpoint_mismatch"
    else:
        result.update({"state": "verified", "usable_as_cursor": True})
    return result


def build_plan(args):
    if not re.fullmatch(r"(?:DFHIS|ORIGIN)-[0-9]+", args.work_item, re.I):
        raise PlanError("工作项必须是完整DFHIS-数字或ORIGIN-数字")
    if not args.source_branch or args.source_branch.startswith("-") or any(c in args.source_branch for c in "\r\n\0"):
        raise PlanError("来源分支非法")
    root = Path(args.workspace).resolve()
    target = root / TARGET_REPO
    repo_root(target)
    if git(target, "check-ref-format", "--branch", args.source_branch, check=False).returncode:
        raise PlanError("来源分支非法")
    output = Path(args.output).resolve() if args.output else None
    validate_output(output, [target])
    target_ref = "refs/remotes/origin/" + TARGET_BRANCH
    if args.fetch:
        git(target, "fetch", "--no-tags", "origin", "refs/heads/" + TARGET_BRANCH + ":" + target_ref)
    text(target, "rev-parse", "--verify", target_ref)
    baseline = load_json(target, target_ref, "migration/baseline.lock.json")
    ledger = load_json(target, target_ref, "migration/sync-ledger.json")
    sources = list(baseline["sources"])
    supplementals = {}
    for entry in ledger.get("supplemental_sources", []):
        manifest = load_json(target, target_ref, "migration/" + relative(entry["baseline_file"]))
        supplementals[manifest["source_repo"]] = manifest
        sources.append({"source_repo": manifest["source_repo"], "remote": manifest["source_remote"],
                        "source_path": manifest["source_path"], "target_path": manifest["target_path"]})
    if len({s["source_repo"] for s in sources}) != len(sources):
        raise PlanError("迁移来源清单重复")
    matches = []
    for s in sources:
        source_name = s["source_repo"]
        relative(source_name); relative(s["source_path"]); relative(s["target_path"])
        aliases = {source_name, source_name.removeprefix("df-"), s["source_path"], s["source_path"].removesuffix("-service")}
        if args.service in aliases:
            matches.append(s)
    if len(matches) != 1:
        raise PlanError("来源服务未在迁移清单唯一匹配")
    selected = matches[0]
    source = root / selected["source_repo"]
    repo_root(source)
    validate_output(output, [target, source])
    if remote_identity(text(source, "remote", "get-url", "origin")) != remote_identity(selected["remote"]):
        raise PlanError("来源仓库origin与迁移清单不符")
    source_ref = "refs/remotes/origin/" + args.source_branch
    if args.fetch:
        git(source, "fetch", "--no-tags", "origin", "refs/heads/" + args.source_branch + ":" + source_ref)
    source_sha = text(source, "rev-parse", "--verify", source_ref)
    checkpoint_file = "migration/" + relative(ledger["latest_checkpoint"]["file"])
    checkpoint = load_json(target, target_ref, checkpoint_file)
    if checkpoint.get("target_branch") != TARGET_BRANCH:
        raise PlanError("最新检查点不属于目标15.3分支")
    previous = next((r for r in checkpoint.get("repositories", []) if r["source_repo"] == selected["source_repo"]), {})
    known = {p["source"]: p["path"] for p in previous.get("protected_adaptations", [])}
    inventory = load_json(target, target_ref, "migration/source-inventory.json")
    excluded = {f["source"] for f in inventory["files"] if f["repo"] == selected["source_repo"] and not f.get("target")}
    excluded.update(supplementals.get(selected["source_repo"], {}).get("excluded", []))

    def mapped(p):
        if p in known:
            return {"target_path": known[p], "handling": "protected_adaptation_review"}
        if any(p == e or p.startswith(e.rstrip("/") + "/") for e in excluded) or p.endswith("Application.java"):
            return {"target_path": None, "handling": "excluded_original_review_not_copy"}
        prefix = selected["source_path"] + "/"
        rest = p[len(prefix):] if p.startswith(prefix) else ""
        if rest.startswith(("src/main/java/", "src/test/java/", "src/test/resources/")):
            return {"target_path": selected["target_path"] + "/" + rest, "handling": "business_diff_review"}
        return {"target_path": None, "handling": "companion_change_review"}

    publication = publication_guard(target, target_ref, checkpoint, checkpoint_file, args.fetch)
    blockers = []
    if text(target, "branch", "--show-current") != TARGET_BRANCH:
        blockers.append("target_checkout_is_not_release_15_3")
    if text(target, "status", "--porcelain"):
        blockers.append("target_worktree_dirty_preserve_user_changes")
    ahead, behind = map(int, text(target, "rev-list", "--left-right", "--count", "HEAD..." + target_ref).split())
    if ahead or behind:
        blockers.append("target_head_not_equal_remote_release")
    if not publication["usable_as_cursor"]:
        blockers.append("checkpoint_remote_receipt_not_verified")
    number = args.work_item.upper()
    shas = text(source, "log", "--reverse", "--topo-order", "--max-count=501", "--regexp-ignore-case",
                "--fixed-strings", "--grep=" + number, "--format=%H", source_ref, "--").splitlines()
    if len(shas) > 500:
        raise PlanError("候选超过500，请缩小需求范围，未输出不完整计划")
    candidates = []
    for sha in shas:
        raw = git(source, "show", "--no-patch", "--format=%P%n%s%n%B", sha).stdout.split("\n", 2)
        parents, subject, message = raw[0].split(), raw[1], raw[2]
        items = sorted(set(m.group().upper() for m in ITEM_RE.finditer(message)))
        if number not in items:
            continue
        flags = []
        if len(parents) != 1:
            flags.append("manual_root_or_merge_parent_review")
        if len(items) > 1:
            flags.append("mixed_work_items_split_review")
        files = []
        for f in changed_files(source, sha, parents):
            f.update(mapped(f["source_path"]))
            if f["old_source_path"] != f["source_path"]:
                f["old_target_mapping"] = mapped(f["old_source_path"])
            files.append(f)
        candidates.append({"sha": sha, "parents": parents, "subject": subject,
                           "matched_work_items": items, "state": "candidate_requires_hunk_and_dependency_review",
                           "flags": flags, "preview_parent": parents[0] if parents else None, "files": files})
    if not candidates:
        blockers.append("no_matching_requirement_commits_on_source_ref")
    return {"schema_version": 1, "scope": "single_requirement_sparse", "status": "blocked" if blockers else "needs_review",
            "recorded_at_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(), "work_item": number,
            "target": {"repository": TARGET_REPO, "branch": TARGET_BRANCH, "remote_tip": text(target, "rev-parse", target_ref),
                       "head": text(target, "rev-parse", "HEAD"), "ahead": ahead, "behind": behind},
            "source": {"repository": selected["source_repo"], "branch": args.source_branch, "ref": source_ref, "tip": source_sha},
            "available_source_repositories": [s["source_repo"] for s in sources],
            "checkpoint": {"file": checkpoint_file, "id": checkpoint.get("checkpoint_id"), "publication": publication,
                           "historical_contiguous_cursor": previous.get("verified_through"),
                           "cursor_policy": "只作已发布历史覆盖线索；单需求移植不得推进全仓verified_through或latest_checkpoint"},
            "blockers": blockers, "candidates": candidates,
            "limitations": ["编号匹配只是候选，不等于需求全部提交；须读diff及依赖/回退历史", "未执行任何业务合并、测试、提交或推送", "不比较跨仓共同祖先、不宣称候选已迁入或无需迁入"]}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("workspace", "service", "source-branch", "work-item"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--fetch", action="store_true", help="仅获取两个指定分支并只读核验远端标签")
    parser.add_argument("--output", help="新的.json证据文件，必须位于Git工作区之外")
    args = parser.parse_args(argv)
    try:
        report = build_plan(args)
        content = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
        if args.output:
            file = Path(args.output).resolve()
            file.parent.mkdir(parents=True, exist_ok=True)
            with file.open("x", encoding="utf-8") as stream:
                stream.write(content)
        print(content, end="")
        return 2 if report["blockers"] else 0
    except (PlanError, OSError, ValueError, KeyError, subprocess.TimeoutExpired) as error:
        # 不打印原始Git认证stderr或完整配置内容。
        print(json.dumps({"status": "blocked", "scope": "single_requirement_sparse", "error": str(error)}, ensure_ascii=False))
        return 2


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
