import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/update_yunxiao_completion_fields.py"
spec = importlib.util.spec_from_file_location("completion_handoff", SCRIPT)
completion = importlib.util.module_from_spec(spec)
spec.loader.exec_module(completion)


class HandoffPreflight(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.raw = {"id": "example", "status": {"id": "30", "displayName": "再次打开"}}
        (self.root / "raw.json").write_text(json.dumps(self.raw))

    def test_reopened_without_evidence_stops_before_network_or_credentials(self):
        with patch.object(completion, "load_dfhis_config") as config, patch.object(completion, "YunxiaoMcp") as client:
            with patch.object(sys, "argv", [str(SCRIPT), "--requirement-dir", str(self.root)]):
                self.assertEqual(completion.main(), 1)
            config.assert_not_called()
            client.assert_not_called()

    def test_invalid_evidence_is_not_accepted(self):
        evidence = self.root / "handoff-evidence.json"
        evidence.write_text(json.dumps({"findings": [], "cases": []}))
        with self.assertRaisesRegex(RuntimeError, "incomplete"):
            completion.check_handoff_before_network(self.root, "开发测试")

    def test_explicit_missing_file_does_not_skip_guard(self):
        with self.assertRaises(OSError):
            completion.check_handoff_before_network(self.root, "开发测试", str(self.root / "missing.json"))

    def test_other_status_does_not_apply_development_test_gate(self):
        completion.check_handoff_before_network(self.root, "开发中")

    def test_legacy_non_reopened_without_ledger_preserves_existing_path(self):
        self.raw["status"] = {"id": "other", "displayName": "开发中"}
        (self.root / "raw.json").write_text(json.dumps(self.raw))
        completion.check_handoff_before_network(self.root, "开发测试")

    def test_fresh_reopen_cannot_be_bypassed_by_stale_local_archive(self):
        self.raw["status"] = {"id": "other", "displayName": "开发中"}
        (self.root / "raw.json").write_text(json.dumps(self.raw))
        with self.assertRaisesRegex(RuntimeError, "requires"):
            completion.check_handoff_before_network(self.root, "开发测试", require_evidence=True)


if __name__ == "__main__":
    unittest.main()
