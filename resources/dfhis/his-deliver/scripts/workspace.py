"""Freeze source revisions, apply scoped text edits and run contract checks."""
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path, PurePosixPath


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(obj):
    return hashlib.sha256(
        json.dumps(obj, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()


def git(repo, *args):
    p = subprocess.run(
        [
            "git",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.quotepath=false",
            "-C",
            str(repo),
            *args,
        ],
        capture_output=True,
        text=True,
        timeout=500,
    )
    require(p.returncode == 0, "Git 操作失败 " + args[0] + ": " + p.stderr[-350:])
    return p.stdout


def file_hash(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def safe_file(root, name):
    rel = PurePosixPath(name)
    require(
        bool(rel.parts)
        and not rel.is_absolute()
        and all(
            p not in ("..", ".") and not p.lower().startswith(".git") for p in rel.parts
        ),
        "文件路径不安全",
    )
    dest = root.joinpath(*rel.parts)
    require(
        dest.resolve() == dest and (not dest.exists() or dest.is_file()), "路径含链接或非文件"
    )
    return dest


REPO_TOKEN_RE = re.compile(
    r"\b(?:df-(?:web|mic|agg|sapi|his|ygt|bui|ui)-[a-z0-9][a-z0-9-]*|"
    r"qc-(?:server|web|client)[a-z0-9-]*|"
    r"medqc-[a-z0-9][a-z0-9-]*)\b"
)
NON_GOAL_HEADING_RE = re.compile(
    r"^\s*(?:#{1,6}\s*|[-*]\s*)?(?:\*\*)?(?:不做边界|非目标|不在(?:本单|本次|本轮)?范围|排除项|已排除项|out[_\s-]?of[_\s-]?scope|non[_\s-]?goals?)(?:\*\*)?\s*[：:]?",
    re.IGNORECASE,
)
NEGATION_CONTEXT_RE = re.compile(
    r"(?:不修改|不改动|不改|不动|不涉及|不放宽|无需改|无需修改|仅参考|仅参照|参照同|独立于|非本单|不包含|不属于)"
)


_VALID_REVIEW_MODES = ("full", "light")
_VALID_EFFORTS = ("none", "minimal", "low", "medium", "high", "max")
_FAILURE_ANCHOR_RE = re.compile(
    r"(?:^\s*not ok\s+\d+|^\s*(?:✖|×)\s+|^\s*# failing tests:|"
    r"^\s*FAIL(?:ED)?(?:\s+|:|$)|^\s*FAILURE:|>\s*Task\s+:\S+\s+FAILED|"
    r"\.java:\d+:\s*(?:error|错误):|error\s+TS\d+:|^\s*\d+:\d+\s+error\s+|"
    r"^\s*[\w.$]+Test\s*>\s*.*\s+FAILED|"
    r"AssertionError|ERR_ASSERTION|Traceback \(most recent call last\):|^\s*E\s+assert\b|"
    r"(?:SyntaxError|ReferenceError|TypeError|RangeError|CompileError|"
    r"ModuleNotFoundError|ImportError|AttributeError|KeyError|ValueError|"
    r"NullPointerException|IllegalArgumentException|IllegalStateException|"
    r"AssertionFailedError|ComparisonFailure|MockitoException|"
    r"UnnecessaryStubbingException|WantedButNotInvoked)(?::|\s|$)|"
    r"Code style issues found|\[warn\]\s+\S+\.(?:m?js|cjs|jsx?|tsx?|vue|css|scss|json)\b|"
    r"规则\s+\d+\.\d+|^\s*ERROR(?:\s+|:)\S)"
)
_FAILING_SECTION_RE = re.compile(r"^\s*(?:# failing tests:|Failing tests:|FAILURE:)")


def _env_bool(name, default):
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() not in ("0", "false", "no", "off")


def extract_log_excerpt(path, exit_code, max_chars=8000, tail_chars=2500):
    """Return full small failure logs or failure-anchored excerpts for large logs."""
    size = path.stat().st_size
    if exit_code == 0:
        with path.open("rb") as f:
            f.seek(max(0, size - tail_chars))
            return f.read().decode("utf-8", errors="replace")
    if size <= max_chars:
        return path.read_bytes().decode("utf-8", errors="replace")

    max_scan_bytes = 2 * 1024 * 1024
    if size <= max_scan_bytes:
        raw_text = path.read_bytes().decode("utf-8", errors="replace")
        scan_note = ""
    else:
        head_bytes = 256 * 1024
        tail_bytes = max_scan_bytes - head_bytes
        with path.open("rb") as f:
            head_raw = f.read(head_bytes)
            f.seek(size - tail_bytes)
            tail_raw = f.read(tail_bytes)
        raw_text = (
            head_raw.decode("utf-8", errors="replace")
            + f"\n... [skipped {size - max_scan_bytes} middle bytes] ...\n"
            + tail_raw.decode("utf-8", errors="replace")
        )
        scan_note = ", sampled head+tail"

    if len(raw_text) <= max_chars:
        return raw_text

    lines = raw_text.splitlines()
    total_lines = len(lines)
    spans = []
    for idx, line in enumerate(lines):
        if not _FAILURE_ANCHOR_RE.search(line):
            continue
        before = 2
        after = 45 if _FAILING_SECTION_RE.search(line) else 12
        lo = max(0, idx - before)
        hi = min(total_lines, idx + after + 1)
        if spans and lo <= spans[-1][1] + 2:
            spans[-1] = (spans[-1][0], max(spans[-1][1], hi))
        else:
            spans.append((lo, hi))

    tail_budget = min(1800, max_chars // 4)
    tail_text = raw_text[-tail_budget:].lstrip("\r\n")
    header = f"[extracted failure excerpts from {size}B log ({total_lines} lines{scan_note})]\n"

    if not spans:
        head_budget = max(500, max_chars - tail_budget - len(header) - 80)
        head_text = raw_text[:head_budget].rstrip("\r\n")
        return (
            f"{header}{head_text}\n\n"
            f"... [truncated middle of {size}B log; full log at {path.name}] ...\n\n"
            f"{tail_text}"
        )

    excerpt_budget = max(1200, max_chars - tail_budget - len(header) - 160)
    chunks = []
    used = 0
    covered_end = 0
    clipped = False
    omitted_spans = 0
    for i, (lo, hi) in enumerate(spans):
        block_lines = [f"--- lines {lo + 1}-{hi} ---", *lines[lo:hi]]
        block = "\n".join(block_lines) + "\n"
        if used + len(block) > excerpt_budget:
            remaining = excerpt_budget - used
            if not chunks and remaining > 200:
                chunks.append(block[:remaining] + "\n... [excerpt clipped]\n")
                clipped = True
                omitted_spans = len(spans) - i - 1
            else:
                omitted_spans = len(spans) - i
            break
        chunks.append(block)
        used += len(block)
        covered_end = hi

    body = "".join(chunks)
    if omitted_spans:
        body += f"... [{omitted_spans} more failure block(s) omitted; inspect {path.name}] ...\n"

    # Avoid repeating tail lines when the final span already covers the end of the file.
    if not clipped and covered_end >= total_lines and tail_text.splitlines():
        last_line = tail_text.splitlines()[-1]
        if len(last_line.strip()) >= 4 and last_line in body:
            return header + body.rstrip("\n")

    return f"{header}{body}\n--- tail summary ---\n{tail_text}"


def _validate_review_and_effort(plan):
    if "review_mode" in plan and plan["review_mode"] is not None:
        require(
            plan["review_mode"] in _VALID_REVIEW_MODES,
            "review_mode 须为 full 或 light",
        )
    if "reasoning_effort" in plan and plan["reasoning_effort"] is not None:
        eff = plan["reasoning_effort"]
        if isinstance(eff, str):
            require(
                eff.strip().lower() in _VALID_EFFORTS,
                "reasoning_effort 须为 none/minimal/low/medium/high/max",
            )
        elif isinstance(eff, dict):
            require(
                bool(eff)
                and set(eff) <= {"engineer", "reviewer"}
                and all(
                    isinstance(v, str) and v.strip().lower() in _VALID_EFFORTS
                    for v in eff.values()
                ),
                "reasoning_effort 字典仅支持 engineer/reviewer 且值须合法",
            )
        else:
            require(False, "reasoning_effort 格式无效")


def _validate_scope(plan):
    if "scope" not in plan or plan["scope"] is None:
        return
    scope = plan["scope"]
    require(isinstance(scope, dict), "scope 须为对象")
    mode = scope.get("mode", "scoped_batch")
    require(mode in ("full", "scoped_batch"), "scope.mode 须为 full 或 scoped_batch")
    if "stage" in scope and scope["stage"] is not None:
        require(
            isinstance(scope["stage"], str)
            and bool(re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", scope["stage"])),
            "scope.stage 格式无效",
        )
    if "summary" in scope and scope["summary"] is not None:
        require(
            isinstance(scope["summary"], str) and bool(scope["summary"].strip()),
            "scope.summary 须为非空字符串",
        )
    repo_names = set(plan["repos"])
    if "in_scope_repos" in scope and scope["in_scope_repos"] is not None:
        in_repos = scope["in_scope_repos"]
        require(
            isinstance(in_repos, list)
            and bool(in_repos)
            and all(isinstance(r, str) and re.fullmatch(r"[a-zA-Z0-9_-]+", r) for r in in_repos),
            "scope.in_scope_repos 格式无效",
        )
        require(set(in_repos) == repo_names, "scope.in_scope_repos 须与 plan.repos 完全一致")
    if "out_of_scope_repos" in scope and scope["out_of_scope_repos"] is not None:
        out_repos = scope["out_of_scope_repos"]
        require(
            isinstance(out_repos, list)
            and all(isinstance(r, str) and re.fullmatch(r"[a-zA-Z0-9_-]+", r) for r in out_repos),
            "scope.out_of_scope_repos 格式无效",
        )
        overlap = set(out_repos) & repo_names
        require(
            not overlap,
            f"scope.out_of_scope_repos 与 plan.repos 重叠: {', '.join(sorted(overlap))}",
        )


def _strip_non_goal_sections(text):
    kept = []
    skipping_list = False
    skipping_heading_level = None
    for line in str(text or "").splitlines():
        stripped = line.strip()
        heading_match = re.match(r"^(#{1,6})\s+", line)
        if heading_match:
            level = len(heading_match.group(1))
            if skipping_heading_level is not None and level <= skipping_heading_level:
                skipping_heading_level = None
            skipping_list = False
            if NON_GOAL_HEADING_RE.match(line):
                skipping_heading_level = level
                continue
        elif skipping_heading_level is not None:
            continue
        elif NON_GOAL_HEADING_RE.match(line):
            skipping_list = True
            continue
        elif skipping_list:
            if not stripped:
                skipping_list = False
                continue
            if re.match(r"^(?:  +|\t+)[-*0-9]", line):
                continue
            if re.match(r"^[-*]\s+\S", line):
                skipping_list = False
            else:
                continue
        kept.append(line)
    return "\n".join(kept)


def check_scope_alignment(original_text, plan):
    """Reject submissions where original ticket asks for repos missing from plan without explicit scope."""
    filtered = _strip_non_goal_sections(original_text)
    plan_repos = set(plan["repos"])
    mentioned_outside = []
    seen = set()
    for line in filtered.splitlines():
        for match in REPO_TOKEN_RE.finditer(line):
            repo = match.group(0)
            if repo in plan_repos or repo in seen:
                continue
            window_start = max(0, match.start() - 24)
            window_end = min(len(line), match.end() + 16)
            if NEGATION_CONTEXT_RE.search(line[window_start:window_end]):
                continue
            seen.add(repo)
            mentioned_outside.append(repo)
    if not mentioned_outside:
        return
    scope = plan.get("scope") or {}
    if scope.get("mode") == "scoped_batch":
        declared_out = set(scope.get("out_of_scope_repos") or ())
        undeclared = [r for r in mentioned_outside if r not in declared_out]
        if not undeclared:
            return
        require(
            False,
            "工单快照提及未在 plan.repos 且未在 scope.out_of_scope_repos 声明的仓库: "
            + ", ".join(undeclared)
            + "（请补充 scope.out_of_scope_repos 或改用范围对齐的单仓快照）",
        )
    require(
        False,
        "工单快照提及仓库 ["
        + ", ".join(mentioned_outside)
        + "] 未列入本次 plan.repos ["
        + ", ".join(plan["repos"])
        + "]，直接提交会导致编码/评审模型在 writable 与 revise 之间反复纠结超时；"
        "请为本阶段提供范围对齐的单仓快照（配合 --stage），或在 plan.scope 中显式声明 "
        'mode="scoped_batch" 与 out_of_scope_repos',
    )


def scope_warnings(plan):
    """Advisory warnings when a single dispatch spans too many repos/writable files."""
    warnings = []
    repo_count = len(plan.get("repos") or {})
    writable_count = sum(len(v.get("write") or ()) for v in (plan.get("repos") or {}).values())
    if repo_count >= 2 and writable_count > 6:
        warnings.append(
            f"当前单次计划跨 {repo_count} 仓、共 {writable_count} 个可写文件，容易触发编码模型长思考超时；"
            "建议按仓拆分为多个 --stage 子任务并配范围对齐快照分别交付"
        )
    return warnings


def validate(plan):
    repos = plan["repos"]
    require(isinstance(repos, dict) and repos, "缺少仓库")
    for name, spec in repos.items():
        require(re.fullmatch(r"[a-zA-Z0-9_-]+", name), "仓库名无效")
        require(
            Path(spec["path"]).is_absolute()
            and re.fullmatch("[0-9a-f]{40}", spec["base"]),
            "基线无效",
        )
        require(isinstance(spec["files"], list) and spec["files"], "缺少上下文文件")
        require(
            isinstance(spec["write"], list)
            and set(spec["write"]) <= set(spec["files"]),
            "可写范围不符",
        )
        for f in spec["files"]:
            safe_file(Path(spec["path"]).resolve(), f)
        if "ranges" in spec:
            ranges = spec["ranges"]
            require(
                isinstance(ranges, dict)
                and set(ranges) <= set(spec["files"])
                and all(
                    isinstance(spans, list)
                    and spans
                    and all(
                        isinstance(sp, list)
                        and len(sp) == 2
                        and all(
                            isinstance(n, int) and not isinstance(n, bool) and n >= 1
                            for n in sp
                        )
                        and sp[0] <= sp[1]
                        for sp in spans
                    )
                    for spans in ranges.values()
                ),
                "文件行范围配置无效",
            )
    checks = plan["checks"]
    require(isinstance(checks, list) and checks, "缺少验证命令")
    ids = set()
    for c in checks:
        require(
            c["id"] not in ids and re.fullmatch("[a-zA-Z0-9_-]+", c["id"]), "验证编号重复或无效"
        )
        ids.add(c["id"])
        require(
            c["repo"] in repos
            and isinstance(c["argv"], list)
            and c["argv"]
            and all(isinstance(v, str) and v and "\x00" not in v for v in c["argv"]),
            "验证参数不完整",
        )
        if "timeout" in c:
            require(
                isinstance(c["timeout"], (int, float))
                and not isinstance(c["timeout"], bool)
                and 1 <= c["timeout"] <= 3600,
                "验证超时时间无效",
            )
        if "env" in c:
            env_map = c["env"]
            require(
                isinstance(env_map, dict)
                and all(
                    isinstance(k, str)
                    and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", k)
                    and k not in ("HOME", "TMPDIR")
                    and not k.startswith(("DYLD_", "LD_"))
                    and isinstance(v, str)
                    and "\x00" not in v
                    for k, v in env_map.items()
                ),
                "验证环境变量配置无效",
            )
    cases = plan["acceptance"]
    require(isinstance(cases, list) and cases, "缺少验收项")
    for c in cases:
        require(
            all(
                isinstance(c[k], str) and c[k].strip()
                for k in (
                    "source",
                    "entry",
                    "given",
                    "action",
                    "expected",
                    "counterexample",
                )
            ),
            "验收项不完整",
        )
        require(c["checks"] and set(c["checks"]) <= ids, "验收项缺少有效测试")
    require(set().union(*(set(c["checks"]) for c in cases)) == ids, "存在未关联验证")
    _validate_scope(plan)
    _validate_review_and_effort(plan)


def checkout(run, plan, versions):
    for name, spec in plan["repos"].items():
        repo = run / "code" / name
        repo.mkdir(parents=True, exist_ok=True)
        git(repo, "init", "-q")
        sha = versions[name]
        if subprocess.run(
            ["git", "-C", str(repo), "cat-file", "-e", sha + "^{commit}"],
            capture_output=True,
        ).returncode:
            git(
                repo,
                "fetch",
                "--quiet",
                "--no-tags",
                "--depth=1",
                Path(spec["path"]).resolve().as_uri(),
                spec["base"],
            )
        if git(repo, "status", "--porcelain", "--ignored"):
            git(
                repo,
                "-c",
                "user.name=his-deliver",
                "-c",
                "user.email=local@localhost",
                "stash",
                "push",
                "--all",
                "-qm",
                "preserved interrupted or manual changes",
            )
        git(repo, "checkout", "-q", "--detach", sha)


def _slice_text(text, spans):
    lines = text.splitlines(keepends=True)
    total = len(lines)
    parts = []
    for start, end in spans:
        hi = min(end, total)
        if start > total:
            continue
        parts.append(f"/* lines {start}-{hi} of {total} */\n" + "".join(lines[start - 1 : hi]))
    return "\n".join(parts)


def sources(run, plan):
    out = {}
    for name, spec in plan["repos"].items():
        ranges = spec.get("ranges") or {}
        for rel in spec["files"]:
            path = safe_file(run / "code" / name, rel)
            if not path.exists():
                out[name + "/" + rel] = None
            else:
                text = path.read_bytes().decode()
                out[name + "/" + rel] = (
                    _slice_text(text, ranges[rel]) if rel in ranges else text
                )
    require(sum(len(s or "") for s in out.values()) < 500000, "需缩小分析文件范围或拆单")
    return out


def edit(run, plan, edits):
    require(isinstance(edits, list), "edits 必须为数组")
    for e in edits:
        require(isinstance(e, dict) and isinstance(e.get("file"), str) and "/" in e["file"], "文件路径需为 repo/path 格式")
        name, rel = e["file"].split("/", 1)
        require(
            name in plan["repos"] and rel in plan["repos"][name]["write"],
            f"修改超出分析授权范围: {e['file']}",
        )
        path = safe_file(run / "code" / name, rel)
        old, new = e["old"], e["new"]
        if new is None:
            require(
                old is None or (isinstance(old, str) and old in ("", "__DELETE__")),
                f"替换参数无效: {e['file']}",
            )
            require(path.exists(), f"待删除文件不存在: {e['file']}")
            path.unlink()
            continue
        require(
            isinstance(new, str) and (old is None or isinstance(old, str) and old),
            f"替换参数无效: {e['file']}",
        )
        if old is None:
            require(not path.exists(), f"新增文件已存在: {e['file']}")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(new)
        elif old == "__REPLACE_ALL__":
            require(path.exists(), f"待替换文件不存在: {e['file']}")
            path.write_bytes(new.encode("utf-8"))
        else:
            content = path.read_bytes().decode()
            count = content.count(old)
            if count != 1:
                hint = ""
                if count == 0 and "/* lines " in old:
                    hint = "（请勿把切片行号注释 /* lines ... */ 包含在 old 中）"
                elif count == 0 and "\r\n" in content and "\r\n" not in old:
                    if content.replace("\r\n", "\n").count(old) == 1:
                        hint = "（目标文件使用 CRLF 换行符）"
                require(False, f"{e['file']} 待替换片段匹配 {count} 次（需唯一匹配）{hint}")
            path.write_bytes(content.replace(old, new, 1).encode())
    versions = {}
    for name in plan["repos"]:
        repo = run / "code" / name
        for rel in plan["repos"][name]["write"]:
            p = safe_file(repo, rel)
            if p.exists():
                git(repo, "add", "-f", "--", rel)
            else:
                # Stage deletions for tracked writable files removed by edits.
                tracked = subprocess.run(
                    ["git", "-C", str(repo), "ls-files", "--error-unmatch", "--", rel],
                    capture_output=True,
                ).returncode == 0
                if tracked:
                    git(repo, "rm", "-q", "--", rel)
        if git(repo, "diff", "--cached", "--name-only"):
            git(
                repo,
                "-c",
                "user.name=his-deliver",
                "-c",
                "user.email=local@localhost",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-qm",
                "his-deliver candidate",
            )
        versions[name] = git(repo, "rev-parse", "HEAD").strip()
        git(repo, "update-ref", "refs/his-deliver/" + versions[name], versions[name])
    return versions


def differences(run, plan, versions, compact_new_files=False):
    out = {}
    for name, spec in plan["repos"].items():
        repo = run / "code" / name
        base = spec["base"]
        sha = versions[name]
        if not compact_new_files or base == sha:
            out[name] = git(repo, "diff", "--no-ext-diff", base, sha)
            continue
        ranges = spec.get("ranges") or {}
        full_files = set(spec.get("files") or ()) - set(ranges)
        added_lines = git(
            repo, "diff", "--name-only", "--diff-filter=A", base, sha
        ).splitlines()
        omitted = [rel for rel in added_lines if rel in full_files]
        if not omitted:
            out[name] = git(repo, "diff", "--no-ext-diff", base, sha)
            continue
        excludes = [f":(exclude){rel}" for rel in omitted]
        rest = git(repo, "diff", "--no-ext-diff", base, sha, "--", ".", *excludes)
        notes = "".join(
            f"# new file {rel}: full content already provided in files[\"{name}/{rel}\"]\n"
            for rel in omitted
        )
        out[name] = notes + rest
    return out


def verify(run, plan, versions, checks, fail_fast=None):
    """Each assertion gets a separate checkout. Test writes stay in its temp tree."""
    if fail_fast is None:
        fail_fast = _env_bool("HIS_DELIVER_VERIFY_FAIL_FAST", True)
    try:
        max_fail_chars = max(
            2500, min(int(os.environ.get("HIS_DELIVER_FAIL_EXCERPT_CHARS", "8000")), 32000)
        )
    except ValueError:
        max_fail_chars = 8000
    evidence = []
    had_failure = False
    for c in checks:
        if had_failure and fail_fast and not c.get("always_run"):
            continue
        with tempfile.TemporaryDirectory(prefix="his-check-") as td:
            tmp = Path(td).resolve()
            for name, sha in versions.items():
                target = tmp / name
                target.mkdir()
                git(target, "init", "-q")
                git(
                    target,
                    "fetch",
                    "--quiet",
                    "--no-tags",
                    "--depth=1",
                    (run / "code" / name).as_uri(),
                    sha,
                )
                git(target, "checkout", "--detach", "-q", "FETCH_HEAD")
                src_modules = Path(plan["repos"][name]["path"]).resolve() / "node_modules"
                if src_modules.is_dir() and not (target / "node_modules").exists():
                    (target / "node_modules").symlink_to(src_modules)
            write_allows = [f"(subpath {json.dumps(str(tmp))})", '(literal "/dev/null")']
            home_dir = Path.home().resolve()
            gradle_home = home_dir / ".gradle"
            m2_home = home_dir / ".m2"
            for cache_dir in (gradle_home, m2_home):
                if cache_dir.is_dir():
                    write_allows.append(f"(subpath {json.dumps(str(cache_dir.resolve()))})")
            policy = (
                "(version 1)(allow default)(deny file-write*)(allow file-write* "
                + " ".join(write_allows)
                + ")"
            )
            sandbox = shutil.which("sandbox-exec")
            allow_unsandboxed = os.environ.get(
                "HIS_DELIVER_UNSANDBOXED_VERIFY", ""
            ).strip().lower() in ("1", "true", "yes")
            if sandbox:
                cmd = [sandbox, "-p", policy, *c["argv"]]
                sandbox_mode = "sandbox-exec"
            elif allow_unsandboxed:
                cmd = list(c["argv"])
                sandbox_mode = "disabled-by-env"
            else:
                require(
                    False,
                    "本机缺少 macOS sandbox-exec（非 macOS 环境若确认使用临时目录运行验证，可显式设置 HIS_DELIVER_UNSANDBOXED_VERIFY=1）",
                )
            tmpdir_opt = f"-Djava.io.tmpdir={tmp}"
            user_env = dict(c.get("env", {}))
            java_opts = " ".join(
                p for p in (user_env.pop("JAVA_TOOL_OPTIONS", ""), tmpdir_opt) if p
            )
            gradle_opts = " ".join(
                p for p in (user_env.pop("GRADLE_OPTS", ""), tmpdir_opt) if p
            )
            env = {
                **{
                    k: os.environ[k]
                    for k in ("PATH", "LANG", "LC_ALL", "TZ", "JAVA_HOME")
                    if k in os.environ
                },
                **({"GRADLE_USER_HOME": str(gradle_home.resolve())} if gradle_home.is_dir() else {}),
                **user_env,
                "JAVA_TOOL_OPTIONS": java_opts,
                "GRADLE_OPTS": gradle_opts,
                "HOME": str(tmp),
                "TMPDIR": str(tmp),
                "PYTHONDONTWRITEBYTECODE": "1",
            }
            with (tmp / "output").open("w+b") as out:
                proc = subprocess.Popen(
                    cmd,
                    cwd=tmp / c["repo"],
                    env=env,
                    stdout=out,
                    stderr=subprocess.STDOUT,
                    start_new_session=True,
                )
                try:
                    code = proc.wait(timeout=c.get("timeout", 600))
                except subprocess.TimeoutExpired:
                    import signal

                    try:
                        os.killpg(proc.pid, signal.SIGKILL)
                    except (ProcessLookupError, PermissionError):
                        pass
                    proc.wait()
                    code = 124
                out.seek(0)
                target = (
                    run
                    / "evidence"
                    / digest(versions)
                    / (c["id"] + "-" + os.urandom(6).hex() + ".log")
                )
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open("wb") as saved:
                    shutil.copyfileobj(out, saved)
            tail = extract_log_excerpt(target, code, max_chars=max_fail_chars)
            if code != 0:
                had_failure = True
            evidence.append(
                {
                    "check": c["id"],
                    "exit": code,
                    "versions": versions,
                    "log": str(target),
                    "sha256": file_hash(target),
                    "sandbox": sandbox_mode,
                    "tail": tail,
                }
            )
    return evidence
