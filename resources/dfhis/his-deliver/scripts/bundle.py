#!/usr/bin/env python3
"""Deterministic single-spec pre-dispatch artifact generator for his-deliver."""
from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path

from workspace import check_scope_alignment, git, require, validate

SIX_VIEW_ORDER = (
    ("role", "组织权限角色"),
    ("object", "业务对象"),
    ("flow", "业务流程"),
    ("scene", "场景"),
    ("rule", "业务规则"),
    ("capability", "业务能力与行为"),
)

SECRET_ASSIGNMENT_RE = re.compile(
    r"(?im)\b(password|passwd|api[_-]?key|access[_-]?token|secret|private[_-]?key)\b"
    r"\s*[:=]\s*([^\s,;]+)"
)
SECRET_TOKEN_RES = (
    re.compile(r"\bsk-[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"\bghp_[A-Za-z0-9]{20,}\b"),
    re.compile(r"\bpt-[A-Za-z0-9_-]{20,}\b"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"),
)


def _atomic_write_text(path: Path, content: str) -> None:
    if path.is_file() and path.read_text(encoding="utf-8") == content:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=path.parent, delete=False
    ) as f:
        f.write(content)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)


def _portable(text: str) -> str:
    out = str(text)
    for home in {str(Path.home()), str(Path.home().resolve())}:
        if home and home != "/":
            out = out.replace(home, "~")
    return re.sub(r"/(?:Users|root)/[^/\s`]+/", "~/", out)


def _check_no_secrets(text: str, label: str) -> None:
    for m in SECRET_ASSIGNMENT_RE.finditer(text):
        val = m.group(2).strip().strip("'\"")
        low = val.lower()
        if (
            len(val) >= 6
            and low not in {"<redacted>", "[redacted]", "***", "${secret_from_env}"}
            and not low.startswith("${")
            and "example" not in low
        ):
            raise ValueError(f"{label} 疑似包含未脱敏凭据字段: {m.group(1)}")
    for pat in SECRET_TOKEN_RES:
        if pat.search(text):
            raise ValueError(f"{label} 疑似包含密钥或令牌文本")


def _parse_archive_meta(issue_dir: Path) -> dict[str, str]:
    meta: dict[str, str] = {}
    req = issue_dir / "requirement.md"
    if not req.is_file():
        return meta
    text = req.read_text(encoding="utf-8", errors="replace")
    for key, field in (
        ("Title", "title"),
        ("Type", "archive_type"),
        ("Status", "archive_status"),
        ("Project", "project"),
        ("Archived at", "archived_at"),
    ):
        m = re.search(rf"^(?:-\s*)?{re.escape(key)}:\s*(.+)$", text, re.M)
        if m:
            meta[field] = m.group(1).strip()
    m_sys = re.search(r"系统:\s*([^;\n]+)", text)
    if m_sys:
        meta["system"] = m_sys.group(1).strip()
    return meta


def _as_lines(val, field_name: str, allow_empty: bool = False) -> list[str]:
    if val is None and allow_empty:
        return []
    if isinstance(val, str) and val.strip():
        return [val.strip()]
    require(
        isinstance(val, list)
        and (allow_empty or bool(val))
        and all(isinstance(x, str) and x.strip() for x in val),
        f"{field_name} 须为非空字符串或字符串数组",
    )
    return [x.strip() for x in val]


def _resolve_repos(raw_repos: dict) -> tuple[dict, dict[str, str]]:
    require(isinstance(raw_repos, dict) and raw_repos, "spec.repos 不能为空")
    resolved = {}
    ref_notes: dict[str, str] = {}
    for name, spec in raw_repos.items():
        require(isinstance(spec, dict) and spec.get("path"), f"仓库 {name} 缺少 path")
        repo_path = Path(spec["path"]).expanduser().resolve()
        require(repo_path.is_dir(), f"仓库目录不存在: {repo_path}")
        raw_base = str(spec.get("base") or "HEAD").strip()
        if re.fullmatch(r"[0-9a-f]{40}", raw_base):
            sha = raw_base
        else:
            sha = git(repo_path, "rev-parse", f"{raw_base}^{{commit}}").strip()
            require(
                bool(re.fullmatch(r"[0-9a-f]{40}", sha)),
                f"无法解析仓库 {name} 基线 {raw_base}",
            )
        ref_notes[name] = sha if raw_base == sha else f"{raw_base} ({sha[:12]})"
        entry = {
            "path": str(repo_path),
            "base": sha,
            "files": list(spec.get("files") or []),
            "write": list(spec.get("write") or []),
        }
        if "ranges" in spec:
            entry["ranges"] = spec["ranges"]
        resolved[name] = entry
    return resolved, ref_notes


def _normalize_six_views(raw_views) -> list[tuple[str, str, str, str, str]]:
    require(
        isinstance(raw_views, dict) and raw_views,
        "spec.six_views 须至少声明有差异的维度",
    )
    by_alias = {}
    for key, label in SIX_VIEW_ORDER:
        by_alias[key] = key
        by_alias[label] = key
    unknown = set(raw_views) - set(by_alias)
    require(not unknown, f"spec.six_views 含未知维度: {', '.join(sorted(unknown))}")

    normalized_map: dict[str, tuple[str, str, str, str]] = {}
    has_diff = False
    for k, v in raw_views.items():
        canon = by_alias[k]
        if isinstance(v, str):
            txt = v.strip()
            require(bool(txt), f"six_views.{k} 不能为空")
            if txt.startswith("无差"):
                normalized_map[canon] = ("同现状", "保持不变", txt, "已证实")
            else:
                has_diff = True
                normalized_map[canon] = ("见工单现状", "见验收合同", txt, "已证实")
        elif isinstance(v, dict):
            cur = str(v.get("current") or "同现状").strip()
            tgt = str(v.get("target") or "保持不变").strip()
            diff = str(v.get("diff") or "").strip()
            grade = str(v.get("grade") or "已证实").strip()
            require(bool(diff), f"six_views.{k}.diff 不能为空")
            if not diff.startswith("无差"):
                has_diff = True
            normalized_map[canon] = (cur, tgt, diff, grade)
        else:
            raise ValueError(f"six_views.{k} 格式无效")

    require(has_diff, "spec.six_views 至少须有一维存在实际差异（非『无差』）")
    rows = []
    for key, label in SIX_VIEW_ORDER:
        cur, tgt, diff, grade = normalized_map.get(
            key, ("同现状", "保持不变", "无差（已核对本单范围不涉及该维变更）", "已证实")
        )
        rows.append((label, _portable(cur), _portable(tgt), _portable(diff), _portable(grade)))
    return rows


def _build_questions(
    spec: dict, repos: dict, root_causes: list[str], acceptance: list[dict]
) -> list[str]:
    custom = _as_lines(spec.get("questions"), "questions", allow_empty=True)
    if len(custom) >= 5:
        return [_portable(q) for q in custom[:8]]
    repo_names = "、".join(repos.keys())
    entries = "、".join(dict.fromkeys(a["entry"] for a in acceptance))
    auto = list(custom)
    candidates = [
        f"渲染或接口真实归属仓库是否为 {repo_names}，同模块兄弟路由、弹窗或同名接口是否存在同类问题？",
        f"围绕入口「{entries}」，预期行为与当前实现首次分歧的确切代码位置及状态条件是什么？",
        f"根因点（{root_causes[0][:60]}）在异常返回、取消重开或并发重复触发时如何保证状态可靠收敛？",
        "修改范围内是否存在参数开关、合法零值/空值边界或历史数据兼容要求，确保未改分支保持原行为？",
        "目标文件在当前活跃发布线与相邻维护分支之间是否存在近期同类改动或线间差异？",
        "如何在不修改构建配置与锁文件的前提下，用最小真实调用链测试覆盖正例与反例？",
    ]
    for q in candidates:
        if len(auto) >= 5:
            break
        if q not in auto:
            auto.append(q)
    return [_portable(q) for q in auto[:8]]


def render_bundle(issue: str, issue_dir: Path, spec: dict, write: bool = True) -> dict:
    """Validate single-source spec and render snapshot, prompt, PRD, continuity, and plan."""
    require(isinstance(spec, dict), "spec 须为 JSON 对象")
    meta = _parse_archive_meta(issue_dir)
    title = _portable(str(spec.get("title") or meta.get("title") or "").strip())
    require(bool(title), "缺少工单标题（spec.title 或 requirement.md Title）")

    default_wt = "偏差修复" if meta.get("archive_type") == "缺陷" else "增量变更"
    work_type = str(spec.get("work_type") or default_wt).strip()
    require(work_type in ("偏差修复", "增量变更", "混合"), "work_type 须为 偏差修复/增量变更/混合")

    contract_status = str(spec.get("status") or "ready_to_build").strip()
    require(
        contract_status
        in ("ready_to_build", "needs_clarification", "blocked", "missing_repo"),
        "status 状态值无效",
    )
    blocking_questions = _as_lines(
        spec.get("blocking_questions"), "blocking_questions", allow_empty=True
    )
    if contract_status == "ready_to_build":
        require(not blocking_questions, "ready_to_build 状态下 blocking_questions 须为空")

    intent = _portable(str(spec.get("intent") or "").strip())
    require(bool(intent), "spec.intent 不能为空")
    summary_lines = _as_lines(
        spec.get("summary") if "summary" in spec else spec.get("problem"), "spec.summary"
    )
    root_causes = _as_lines(spec.get("root_cause"), "spec.root_cause")
    excluded = _as_lines(spec.get("excluded"), "spec.excluded", allow_empty=True)
    non_goals = _as_lines(
        spec.get("non_goals")
        or ["不修改构建配置与依赖锁文件，不改动本单无关业务链路"],
        "spec.non_goals",
    )
    six_rows = _normalize_six_views(spec.get("six_views"))

    repos, ref_notes = _resolve_repos(spec.get("repos"))
    plan: dict = {
        "repos": repos,
        "acceptance": spec.get("acceptance"),
        "checks": spec.get("checks"),
    }
    if "required_models" in spec:
        plan["required_models"] = spec["required_models"]
    if "scope" in spec and spec["scope"] is not None:
        plan["scope"] = spec["scope"]
    if "review_mode" in spec and spec["review_mode"] is not None:
        plan["review_mode"] = spec["review_mode"]
    if "reasoning_effort" in spec and spec["reasoning_effort"] is not None:
        plan["reasoning_effort"] = spec["reasoning_effort"]
    validate(plan)

    red = spec.get("red_test")
    red_lines: list[str] = []
    if isinstance(red, str) and red.strip():
        red_lines.append(_portable(red.strip()))
    elif isinstance(red, dict) and red:
        if red.get("command"):
            red_lines.append(f"命令：`{_portable(str(red['command']).strip())}`")
        if red.get("observed"):
            red_lines.append(f"修复前实测：{_portable(str(red['observed']).strip())}")
        if red.get("expected"):
            red_lines.append(f"修复后预期：{_portable(str(red['expected']).strip())}")

    project = _portable(str(spec.get("project") or meta.get("project") or "云HIS项目"))
    system_name = _portable(str(spec.get("system") or meta.get("system") or "HIS"))
    archived_at = _portable(str(meta.get("archived_at") or "已归档"))
    questions = _build_questions(spec, repos, root_causes, plan["acceptance"])

    # 1. snapshot.md (deterministic worker input)
    snap_parts = [
        f"# {issue} 脱敏需求快照",
        "",
        f"- 工单号：{issue}",
        f"- 标题：{title}",
        f"- 判定类型：{work_type}",
        f"- 项目 / 系统：{project} / {system_name}",
        f"- 业务意图：{intent}",
        "- 事实与现象摘要：",
        *[f"  {i}. {_portable(line)}" for i, line in enumerate(summary_lines, 1)],
        "- 代码定位与约束：",
        *[f"  {i}. {_portable(line)}" for i, line in enumerate(root_causes, 1)],
    ]
    if red_lines:
        snap_parts.append("- 基线红测证据：")
        snap_parts.extend(f"  - {line}" for line in red_lines)
    snap_parts.append("- 不做边界：")
    snap_parts.extend(f"  - {_portable(line)}" for line in non_goals)
    snapshot_md = "\n".join(snap_parts) + "\n"

    # 2. prompt-evidence-analysis.md (lint_his_text.py compliant)
    repo_list_str = "、".join(
        f"`{r}`（files: {', '.join(v['files'][:4])}{'...' if len(v['files']) > 4 else ''}）"
        for r, v in repos.items()
    )
    prompt_parts = [
        f"# {issue} 六维证据化分析提示词",
        "",
        "你是东昉 DFHIS/HIS 工作项分析与代码定位助手。本轮只读：不修改产品代码、不提交、不回写云效、不发布、不执行写库，严格遵守授权与修改边界。"
        "目标是用同一套六维对照，把当前需求或缺陷做成可实施、可验收、可防兄弟入口遗漏的证据化分析。"
        "任何密钥、密码、令牌、secret、token 或患者敏感数据均不得出现在本分析输入与输出中。",
        "",
        f"工作项：{issue} {title}",
        f"云效类型仅作线索，以正文、附件、评论判定：{work_type}。",
        f"权威输入：本目录 `requirement.md`、归档附件与评论、候选仓库 {repo_list_str} 当前源码（source）。旧回答和记忆只作线索。",
        "",
        "## 当前任务证据",
        "",
        f"1. 云效上下文：`Project={project}`，`系统={system_name}`，归档时间 `{archived_at}`。",
        *[f"{i}. {_portable(line)}" for i, line in enumerate(summary_lines, 2)],
        f"{len(summary_lines) + 2}. 候选仓库与基线："
        + "；".join(f"`{r}` @ `{ref_notes[r]}`" for r in repos)
        + "。",
        "",
        "## 必须回答的问题",
        "",
        *[f"{i}. {q}" for i, q in enumerate(questions, 1)],
        "",
        "## 分析步骤与输出要求",
        "",
        "1. 阶段 0（分流与意图）：复核偏差/增量/混合判定，锁定分支、子应用与真实入口，写清当前问题、最终结果与闭环标准；存在口径冲突时单列阻断问题。",
        "2. 阶段 1（六维对照）：按 组织权限角色、业务对象、业务流程、场景、业务规则、业务能力与行为 逐维给出 现状 / 应有或目标 / 差 / 证据等级（已证实、推断或未验证），无差维度写明理由。",
        "3. 阶段 2（代码穿透）：仅沿有差的维度核实入口、调用链、表字段与契约边界，未验证环节明确标注边界。",
        "4. 阶段 3-4（合同与回归）：无阻断则进入 `ready_to_build`，给出最小改动方案、不做边界与覆盖正反例的回归矩阵；遇到工具失败、超时、限流或权限阻断时保留已验证证据并给出最小恢复动作。",
    ]
    prompt_md = "\n".join(prompt_parts) + "\n"

    # 3. PRD_AND_CODE_ANALYSIS.md (compact contract + six-view + reference to plan.json)
    bq_yaml = (
        "[]"
        if not blocking_questions
        else "\n" + "\n".join(f"  - {json.dumps(_portable(q), ensure_ascii=False)}" for q in blocking_questions)
    )
    next_act = (
        "通过 his-deliver 执行编码、隔离沙箱验证与双轮评审"
        if contract_status == "ready_to_build"
        else "等待澄清阻断问题后再启动编码"
    )
    raw_plain_brief = spec.get("plain_brief")
    plain_brief_lines: list[str] = []
    if isinstance(raw_plain_brief, str) and raw_plain_brief.strip():
        plain_brief_lines = [_portable(raw_plain_brief.strip())]
    elif isinstance(raw_plain_brief, list):
        plain_brief_lines = [_portable(str(x).strip()) for x in raw_plain_brief if str(x).strip()]
    plain_brief_comment_id = str(spec.get("plain_brief_comment_id") or "").strip()
    description_sha256 = str(spec.get("description_sha256") or "").strip()

    prd_parts = [
        f"# {issue} {title} PRD And Code Analysis",
        "",
        "## 1. Requirement Contract",
        "",
        "```yaml",
        f"status: {contract_status}",
        f"owner: {'agent' if contract_status == 'ready_to_build' else 'product'}",
        f"next_action: {next_act}",
        f"intent: {intent}",
        f"blocking_questions: {bq_yaml}",
        "```",
        "",
        "- Workflow gate marker: `Orca Yunxiao requirement workflow gate`",
        f"- Project / System: `{project}` / `{system_name}` (`{work_type}`)",
        "- Canonical machine artifacts: `snapshot.md`、`plan.json`、`CONTINUITY.md`（验收断言与检查命令单一真源见 `plan.json`，本文不重复抄写长代码段）",
        "",
        "## 2. 需求意图与最终诉求",
        "",
        f"- **最终诉求**：{intent}",
        *[f"- **现象与证据**：{_portable(line)}" for line in summary_lines],
        "- **不做边界**：" + "；".join(_portable(x) for x in non_goals),
    ]
    if plain_brief_lines or plain_brief_comment_id or description_sha256:
        prd_parts.extend(["", "### 2.1 需求大白话（1 分钟看懂）", ""])
        if plain_brief_lines:
            prd_parts.extend(plain_brief_lines)
        if plain_brief_comment_id or description_sha256:
            meta_bits = []
            if plain_brief_comment_id:
                meta_bits.append(f"`commentId={plain_brief_comment_id}`")
            if description_sha256:
                meta_bits.append(f"`description_sha256={description_sha256}`")
            prd_parts.append(f"- **云效大白话评论台账**：{' / '.join(meta_bits)}")
    prd_parts.extend([
        "",
        "## 3. 六维对照表",
        "",
        "| 维度 | 现状 | 应有或目标 | 差 | 证据等级 |",
        "| --- | --- | --- | --- | --- |",
        *[f"| {lbl} | {cur} | {tgt} | {diff} | {grd} |" for lbl, cur, tgt, diff, grd in six_rows],
        "",
        "## 4. 代码定位与修改范围",
        "",
        *[f"- {_portable(line)}" for line in root_causes],
    ])
    if excluded:
        prd_parts.append("- **已排除项**：" + "；".join(_portable(x) for x in excluded))
    if red_lines:
        prd_parts.extend(["", "### 4.1 基线红测证据", "", *[f"- {line}" for line in red_lines]])
    prd_parts.extend(
        [
            "",
            "### 4.2 仓库与可写边界",
            "",
            "| 仓库 | 基线 | 上下文文件 (`files`) | 可写文件 (`write`) |",
            "| --- | --- | --- | --- |",
            *[
                f"| `{r}` | `{ref_notes[r]}` | {', '.join(f'`{f}`' for f in v['files'])} | {', '.join(f'`{f}`' for f in v['write'])} |"
                for r, v in repos.items()
            ],
            "",
            "## 5. 验收合同与回归检查（引用 `plan.json`）",
            "",
            "| # | 来源 | 入口 | 触发与前置 | 期望结果 | 反例防护 | 绑定检查 |",
            "| --- | --- | --- | --- | --- | --- | --- |",
            *[
                f"| {idx} | {_portable(a['source'])} | {_portable(a['entry'])} | {_portable(a['given'])} -> {_portable(a['action'])} | {_portable(a['expected'])} | {_portable(a['counterexample'])} | {', '.join(f'`{c}`' for c in a['checks'])} |"
                for idx, a in enumerate(plan["acceptance"], 1)
            ],
        ]
    )
    prd_md = "\n".join(prd_parts) + "\n"

    # 4. CONTINUITY.md
    cont_parts = [
        f"# CONTINUITY — {issue}",
        "",
        "## 1. 验收目标",
        "",
        f"- {intent}",
        *[
            f"- [{a['entry']}] {_portable(a['given'])} -> {_portable(a['action'])}：{_portable(a['expected'])}（防反例：{_portable(a['counterexample'])}）"
            for a in plan["acceptance"]
        ],
        "",
        "## 2. 已证事实及证据位置",
        "",
        f"- 归档与快照：`requirement.md`、`snapshot.md`、`PRD_AND_CODE_ANALYSIS.md`、`plan.json`（`{project}` / `{system_name}`）。",
        *(
            [
                "- 大白话云效评论台账："
                + " / ".join(
                    bit
                    for bit in (
                        f"`commentId={plain_brief_comment_id}`" if plain_brief_comment_id else "",
                        f"`description_sha256={description_sha256}`" if description_sha256 else "",
                    )
                    if bit
                )
            ]
            if (plain_brief_comment_id or description_sha256)
            else []
        ),
        *[f"- {_portable(line)}" for line in root_causes],
        *[f"- 红测：{line}" for line in red_lines],
        "",
        "## 3. 已排除解释及原因",
        "",
        *(
            [f"- {_portable(line)}" for line in excluded]
            if excluded
            else ["- 已核对非本单修改范围的相邻分支，未见额外阻断。"]
        ),
        "",
        "## 4. 当前状态与下一步",
        "",
        f"- 合同状态：`{contract_status}`。",
        f"- 下一步：{next_act}。",
    ]
    continuity_md = "\n".join(cont_parts) + "\n"

    # 5. Optional per-stage scoped snapshots & plans (100% scope-aligned)
    raw_stages = spec.get("stages")
    if raw_stages is None and spec.get("auto_split_by_repo") and len(repos) > 1:
        raw_stages = {r: {"repos": [r]} for r in repos}
    stages_out: dict[str, dict] = {}
    if raw_stages is not None:
        require(isinstance(raw_stages, dict) and raw_stages, "spec.stages 须为非空对象")
        raw_repos_input = spec.get("repos") or {}
        for stage_id, st_cfg in raw_stages.items():
            require(
                isinstance(stage_id, str) and bool(re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", stage_id)),
                f"spec.stages 标识无效: {stage_id}",
            )
            require(isinstance(st_cfg, dict), f"spec.stages.{stage_id} 须为对象")
            st_repo_names = st_cfg.get("repos")
            require(
                isinstance(st_repo_names, list)
                and bool(st_repo_names)
                and all(isinstance(r, str) and r in repos for r in st_repo_names),
                f"spec.stages.{stage_id}.repos 须为 spec.repos 的非空子集",
            )
            in_repos = list(dict.fromkeys(st_repo_names))
            out_repos = [r for r in repos if r not in in_repos]
            st_checks = [c for c in plan["checks"] if c["repo"] in in_repos]
            require(bool(st_checks), f"spec.stages.{stage_id} 未匹配任何 check")
            st_check_ids = {c["id"] for c in st_checks}
            st_acceptance = []
            for acc in plan["acceptance"]:
                matched = [cid for cid in acc["checks"] if cid in st_check_ids]
                if matched:
                    st_acceptance.append({**acc, "checks": matched})
            require(bool(st_acceptance), f"spec.stages.{stage_id} 未匹配任何 acceptance")
            st_summary = _portable(
                str(st_cfg.get("summary") or f"本阶段仅负责 {', '.join(in_repos)} 仓改动：{intent}").strip()
            )
            st_plan: dict = {
                "repos": {r: repos[r] for r in in_repos},
                "acceptance": st_acceptance,
                "checks": st_checks,
                "scope": {
                    "mode": "scoped_batch",
                    "stage": stage_id,
                    "summary": st_summary,
                    "in_scope_repos": in_repos,
                    "out_of_scope_repos": out_repos,
                },
            }
            if "required_models" in plan:
                st_plan["required_models"] = plan["required_models"]
            st_review_mode = st_cfg.get("review_mode", plan.get("review_mode"))
            if st_review_mode is not None:
                st_plan["review_mode"] = st_review_mode
            st_effort = st_cfg.get("reasoning_effort", plan.get("reasoning_effort"))
            if st_effort is not None:
                st_plan["reasoning_effort"] = st_effort
            validate(st_plan)

            st_notes = _as_lines(st_cfg.get("notes"), f"stages.{stage_id}.notes", allow_empty=True)
            for r in in_repos:
                r_raw = raw_repos_input.get(r)
                if isinstance(r_raw, dict) and r_raw.get("notes") is not None:
                    st_notes.extend(
                        _as_lines(r_raw.get("notes"), f"repos.{r}.notes", allow_empty=True)
                    )
            if not st_notes:
                for rc in root_causes:
                    if any(r in rc for r in in_repos) and not any(r in rc for r in out_repos):
                        st_notes.append(rc)
            if not st_notes:
                st_notes = [
                    f"[{a['entry']}] {a['given']} -> {a['action']}：{a['expected']}（防反例：{a['counterexample']}）"
                    for a in st_acceptance
                ]
            writable_count = sum(len(repos[r]["write"]) for r in in_repos)
            st_snap_parts = [
                f"# {issue} 子任务脱敏需求快照（{stage_id}）",
                "",
                f"- 工单号：{issue}（子任务 `{stage_id}`：仅负责 {', '.join(f'`{r}`' for r in in_repos)}）",
                f"- 标题：{title}",
                f"- 阶段目标：{st_summary}",
                f"- 明确实现要求（仅修改 `writable` 中 {writable_count} 个文件）：",
                *[f"  {i}. {_portable(line)}" for i, line in enumerate(st_notes, 1)],
                "- 验收契约摘要：",
                *[
                    f"  - [{_portable(a['entry'])}] {_portable(a['expected'])}（防反例：{_portable(a['counterexample'])}）"
                    for a in st_acceptance
                ],
                "- 不做边界：",
                "  - 仅修改本阶段 `writable` 列表内的文件，不改动本阶段范围外的其他仓库。",
                *[f"  - {_portable(line)}" for line in non_goals],
            ]
            st_snapshot_md = "\n".join(st_snap_parts) + "\n"
            _check_no_secrets(st_snapshot_md, f"snapshot-{stage_id}.md")
            check_scope_alignment(st_snapshot_md, st_plan)
            st_snap_path = issue_dir / f"snapshot-{stage_id}.md"
            st_plan_path = issue_dir / f"plan-{stage_id}.json"
            if write:
                _atomic_write_text(st_snap_path, st_snapshot_md)
                _atomic_write_text(
                    st_plan_path, json.dumps(st_plan, ensure_ascii=False, indent=2) + "\n"
                )
            stages_out[stage_id] = {
                "repos": in_repos,
                "snapshot": str(st_snap_path),
                "plan_file": str(st_plan_path),
                "plan": st_plan,
                "snapshot_md": st_snapshot_md,
            }

    for name, body in (
        ("snapshot.md", snapshot_md),
        ("prompt-evidence-analysis.md", prompt_md),
        ("PRD_AND_CODE_ANALYSIS.md", prd_md),
        ("CONTINUITY.md", continuity_md),
    ):
        _check_no_secrets(body, name)

    # Verify prompt lint compliance before writing
    if re.search(r"(?:/root/|/Users/[^/]+/)", prompt_md):
        raise ValueError("prompt-evidence-analysis.md 含本机绝对路径")

    paths = {
        "snapshot": issue_dir / "snapshot.md",
        "prompt": issue_dir / "prompt-evidence-analysis.md",
        "prd": issue_dir / "PRD_AND_CODE_ANALYSIS.md",
        "continuity": issue_dir / "CONTINUITY.md",
        "plan": issue_dir / "plan.json",
    }
    if write:
        _atomic_write_text(paths["snapshot"], snapshot_md)
        _atomic_write_text(paths["prompt"], prompt_md)
        _atomic_write_text(paths["prd"], prd_md)
        _atomic_write_text(paths["continuity"], continuity_md)
        _atomic_write_text(
            paths["plan"], json.dumps(plan, ensure_ascii=False, indent=2) + "\n"
        )
    result = {
        "issue": issue,
        "status": contract_status,
        "bases": {r: v["base"] for r, v in repos.items()},
        "files": {k: str(v) for k, v in paths.items()},
        "plan": plan,
        "snapshot_md": snapshot_md,
    }
    if stages_out:
        result["stages"] = stages_out
    return result
