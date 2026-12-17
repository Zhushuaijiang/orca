#!/usr/bin/env python3
"""Check declared reopen evidence; never infer truth or mutate a work item."""
import argparse
import json
from pathlib import Path


def has_refs(value):
    return isinstance(value, list) and bool(value) and all(isinstance(x, str) and x.strip() for x in value)


def check(data, handoff=False):
    errors = []
    if not isinstance(data, dict):
        return ["document must be an object"]
    findings = data.get("findings")
    cases = data.get("cases")
    if not isinstance(findings, list) or not findings:
        errors.append("findings must be a nonempty list")
        findings = []
    if not isinstance(cases, list):
        errors.append("cases must be a list")
        cases = []
    ids = set()
    for row in findings:
        if not isinstance(row, dict):
            errors.append("finding must be an object")
            continue
        key = row.get("id", "?")
        if not isinstance(key, str) or not key.strip() or key in ids:
            errors.append("finding id missing or duplicated")
        ids.add(str(key))
        if row.get("claim_level") not in {"reported", "static", "conditional", "runtime_root_cause"}:
            errors.append(f"{key}: invalid claim_level")
        if not has_refs(row.get("evidence_refs")):
            errors.append(f"{key}: evidence_refs missing")
        if row.get("claim_level") == "runtime_root_cause":
            if row.get("execution") != "runtime" or row.get("forced_state") is not False:
                errors.append(f"{key}: mock/forced state cannot establish runtime root cause")
            for field in ("normal_entry_reached", "branch_reached", "symptom_reproduced", "causal_link_verified"):
                if row.get(field) is not True:
                    errors.append(f"{key}: runtime root cause lacks {field}")
        fix_state = row.get("fix_state")
        if fix_state not in {"not_assessed", "absent", "present", "reverted", "reimplemented"}:
            errors.append(f"{key}: invalid fix_state")
        if fix_state in {"present", "reverted", "reimplemented"} and not has_refs(row.get("fix_evidence_refs")):
            errors.append(f"{key}: final-code evidence for fix_state missing")
        if not isinstance(row.get("closed"), bool) or not isinstance(row.get("required_for_handoff"), bool):
            errors.append(f"{key}: closed and required_for_handoff must be boolean")
        if row.get("closed") is True:
            if fix_state not in {"present", "reimplemented"}:
                errors.append(f"{key}: closed code-fix finding is absent/reverted/unassessed")
            if row.get("verification") != "runtime_passed" or row.get("runtime_version_verified") is not True:
                errors.append(f"{key}: closure lacks actual retest and runtime version")
            if not has_refs(row.get("verification_refs")):
                errors.append(f"{key}: closure retest evidence missing")
        if handoff and row.get("required_for_handoff") is True and row.get("closed") is not True:
            errors.append(f"{key}: required feedback not closed")
        if handoff and row.get("required_for_handoff") is False and not row.get("exclusion_ref"):
            errors.append(f"{key}: excluded finding lacks scope/reachability decision")
    if handoff:
        baseline = data.get("baseline", {})
        if not isinstance(baseline, dict):
            errors.append("baseline must be an object")
            baseline = {}
        if not baseline.get("target_branch"):
            errors.append("target branch missing")
        heads = baseline.get("repo_heads")
        if not isinstance(heads, dict) or not heads or not all(isinstance(v, str) and v.strip() for v in heads.values()):
            errors.append("final repo heads missing")
        elif heads != baseline.get("verified_heads"):
            errors.append("evidence does not match final repo heads")
        if not baseline.get("environment") or baseline.get("runtime_version_verified") is not True or not has_refs(baseline.get("artifact_refs")):
            errors.append("representative environment/runtime artifact evidence missing")
        if data.get("blocking_decisions") != []:
            errors.append("business blockers unresolved or not assessed")
        kinds = set()
        for case in cases:
            if not isinstance(case, dict):
                errors.append("case must be an object")
                continue
            if case.get("required") is not True:
                if not case.get("exclusion_ref"):
                    errors.append(f"{case.get('id', '?')}: omitted case lacks scope decision")
                continue
            kind = case.get("kind")
            kinds.add(kind)
            if case.get("status") != "passed" or not has_refs(case.get("evidence_refs")):
                errors.append(f"{case.get('id', '?')}: required case not passed with evidence")
            if case.get("matches_final_heads") is not True:
                errors.append(f"{case.get('id', '?')}: case evidence stale/unverified")
            if kind == "main_flow" and case.get("execution") != "runtime":
                errors.append("workflow main flow has no integrated runtime execution")
        for kind in {"test", "build", "main_flow", "reported_regression"} - kinds:
            errors.append(f"required evidence kind missing: {kind}")
        for kind in ("sibling_entry", "failure_recovery"):
            if kind not in kinds and not data.get("coverage_exclusions", {}).get(kind):
                errors.append(f"{kind} neither verified nor explicitly out of scope")
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("document", type=Path)
    parser.add_argument("--handoff", action="store_true")
    args = parser.parse_args()
    try:
        data = json.loads(args.document.read_text(encoding="utf-8"))
        errors = check(data, args.handoff)
    except (OSError, ValueError, TypeError, AttributeError) as exc:
        errors = [f"invalid evidence document: {type(exc).__name__}"]
    print(json.dumps({"ok": not errors, "mode": "development_test_handoff" if args.handoff else "claim_consistency", "errors": errors,
                      "limit": "Checks declared consistency only; does not establish evidence authenticity or authorize handoff."}, ensure_ascii=False, indent=2))
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
