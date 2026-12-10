import copy
import unittest

from check_reopen_evidence import check


def valid_document():
    kinds = ["test", "build", "main_flow", "reported_regression", "sibling_entry", "failure_recovery"]
    return {
        "baseline": {"target_branch": "release/example", "repo_heads": {"service": "abc123"},
                     "verified_heads": {"service": "abc123"}, "environment": "isolated-integration",
                     "runtime_version_verified": True, "artifact_refs": ["runtime-package.json"]},
        "blocking_decisions": [],
        "findings": [{"id": "feedback-1", "claim_level": "runtime_root_cause", "execution": "runtime",
                      "forced_state": False, "normal_entry_reached": True, "branch_reached": True,
                      "symptom_reproduced": True, "causal_link_verified": True,
                      "evidence_refs": ["before-fix-request.json"], "fix_state": "present",
                      "fix_evidence_refs": ["final-code-review.md"], "closed": True,
                      "verification": "runtime_passed", "runtime_version_verified": True,
                      "verification_refs": ["after-fix-results.json"], "required_for_handoff": True}],
        "cases": [{"id": kind, "kind": kind, "required": True, "status": "passed",
                   "execution": "runtime" if kind == "main_flow" else "test",
                   "evidence_refs": [kind + ".json"], "matches_final_heads": True} for kind in kinds],
    }


class EvidenceChecks(unittest.TestCase):
    def test_complete_declarations_can_pass(self):
        self.assertEqual(check(valid_document(), handoff=True), [])

    def test_mock_probe_does_not_prove_runtime_root(self):
        data = valid_document()
        data["findings"][0].update(execution="mock", forced_state=True)
        self.assertTrue(any("mock/forced" in e for e in check(data)))

    def test_normal_entry_and_branch_must_be_reached(self):
        for field in ["normal_entry_reached", "branch_reached", "symptom_reproduced", "causal_link_verified"]:
            with self.subTest(field=field):
                data = valid_document()
                data["findings"][0][field] = False
                self.assertTrue(any(field in e for e in check(data)))

    def test_conditional_probe_is_allowed_as_conditional(self):
        data = valid_document()
        data["findings"][0].update(claim_level="conditional", execution="mock", forced_state=True,
                                   normal_entry_reached=False, closed=False, verification="mock_only",
                                   required_for_handoff=False)
        self.assertEqual(check(data), [])

    def test_reverted_fix_cannot_be_claimed_closed(self):
        data = valid_document()
        data["findings"][0]["fix_state"] = "reverted"
        self.assertTrue(any("absent/reverted" in e for e in check(data)))

    def test_reimplementation_requires_current_code_evidence(self):
        data = valid_document()
        data["findings"][0].update(fix_state="reimplemented", fix_evidence_refs=[])
        self.assertTrue(any("final-code" in e for e in check(data)))

    def test_fix_in_code_is_not_runtime_retest(self):
        data = valid_document()
        data["findings"][0].update(verification="not_run", runtime_version_verified=False)
        self.assertTrue(any("actual retest" in e for e in check(data)))

    def test_honest_unfinished_audit_passes_but_cannot_handoff(self):
        data = valid_document()
        data["findings"][0].update(closed=False, verification="not_run")
        self.assertEqual(check(data), [])
        self.assertTrue(any("required feedback" in e for e in check(data, True)))

    def test_new_commit_invalidates_old_verification(self):
        data = valid_document()
        data["baseline"]["repo_heads"]["service"] = "new456"
        self.assertTrue(any("final repo heads" in e for e in check(data, True)))

    def test_main_workflow_cannot_be_only_mocked(self):
        data = valid_document()
        next(c for c in data["cases"] if c["kind"] == "main_flow")["execution"] = "mock"
        self.assertTrue(any("integrated runtime" in e for e in check(data, True)))

    def test_failed_or_stale_required_case_blocks_handoff(self):
        for field, value in [("status", "failed"), ("matches_final_heads", False), ("evidence_refs", [])]:
            with self.subTest(field=field):
                data = valid_document()
                data["cases"][0][field] = value
                self.assertTrue(check(data, True))

    def test_unresolved_business_decision_blocks_handoff(self):
        data = valid_document()
        data["blocking_decisions"] = ["reservation timing unresolved"]
        self.assertTrue(any("business blockers" in e for e in check(data, True)))

    def test_omitting_affected_scope_needs_decision_reference(self):
        data = valid_document()
        case = next(c for c in data["cases"] if c["kind"] == "sibling_entry")
        case["required"] = False
        self.assertTrue(any("scope decision" in e for e in check(data, True)))
        case["exclusion_ref"] = "confirmed-contract.md#scope"
        data["coverage_exclusions"] = {"sibling_entry": case["exclusion_ref"]}
        self.assertEqual(check(data, True), [])

    def test_missing_or_duplicate_findings_are_rejected(self):
        data = valid_document()
        data["findings"].append(copy.deepcopy(data["findings"][0]))
        self.assertTrue(any("duplicated" in e for e in check(data)))
        data["findings"] = []
        self.assertTrue(check(data))

    def test_feedback_cannot_be_silently_removed_from_handoff(self):
        data = valid_document()
        data["findings"][0].update(required_for_handoff=False, closed=False)
        self.assertTrue(any("excluded finding" in e for e in check(data, True)))
        data["findings"][0]["exclusion_ref"] = "contract.md#documented-exclusion"
        self.assertEqual(check(data, True), [])


if __name__ == "__main__":
    unittest.main()
