import copy
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import deliver as d
import models
import workspace as ws


class DeliveryTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.run = self.root / "PILOT-7" / "his-deliver"
        self.run.mkdir(parents=True)
        self.source = self.run.parent / "requirement.md"
        self.source.write_text("accept value 2")
        self.db = d.connect(self.run)
        self.addCleanup(self.db.close)
        d.prepare(self.db, self.run, self.source)
        repo = self.root / "input"
        repo.mkdir()
        ws.git(repo, "init", "-q")
        (repo / "entry.py").write_text("value=1\n")
        ws.git(repo, "add", "entry.py")
        ws.git(
            repo,
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@localhost",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "base",
        )
        self.base = ws.git(repo, "rev-parse", "HEAD").strip()
        self.plan = {
            "repos": {
                "app": {
                    "path": str(repo),
                    "base": self.base,
                    "files": ["entry.py"],
                    "write": ["entry.py"],
                }
            },
            "checks": [
                {
                    "id": "behavior",
                    "repo": "app",
                    "argv": [
                        sys.executable,
                        "-c",
                        "from entry import value; assert value==2",
                    ],
                }
            ],
            "acceptance": [
                dict(
                    source="ticket",
                    given="fresh import",
                    entry="entry",
                    action="read value",
                    expected="2",
                    counterexample="1",
                    checks=["behavior"],
                )
            ],
        }
        self.steps = []

    def submit(self):
        s = d.load(self.db)
        d.submit(self.db, self.plan, s["version"], s["revision"])

    def worker(self, role, instruction, material):
        self.steps.append(instruction.split()[0])
        if role == "engineer":
            reply = {
                "edits": [{"file": "app/entry.py", "old": "value=1", "new": "value=2"}]
            }
        elif instruction == d.RISK:
            self.assertEqual(set(material), {"original"})
            reply = {"risk": "cached value may be 1"}
        else:
            reply = {
                "verdict": "pass",
                "findings": [],
                "rationale": "assertion observes 2",
                "check": "behavior",
            }
        return reply, {"model": "fixture", "session": str(len(self.steps))}

    def test_complete_versions_and_stale_artifacts(self):
        self.submit()
        d.work(self.run, self.worker)
        s = d.status(self.db)
        self.assertEqual(s["stage"], "ready")
        self.assertEqual(self.steps, ["Implement", "Using", "R1", "R2"])
        self.assertNotEqual(s["heads"]["app"], self.base)
        self.assertEqual(
            self.base, ws.git(self.root / "input", "rev-parse", "HEAD").strip()
        )
        self.assertEqual(len(s["evidence"]), 2)
        log = Path(s["evidence"][0]["log"])
        log.write_text("altered")
        self.assertEqual(d.status(self.db)["stage"], "stale")

    def test_stale_source_and_revision(self):
        self.submit()
        self.source.write_text("changed")
        d.work(self.run, self.worker)
        self.assertFalse(self.steps)
        self.assertEqual(d.status(self.db)["stage"], "stale")
        d.prepare(self.db, self.run, self.source)
        self.assertEqual(d.status(self.db)["stage"], "analysis")
        with self.assertRaises(ValueError):
            d.submit(self.db, self.plan, 1, "old")

    def test_duplicate_submit_and_conflicting_plan(self):
        s = d.load(self.db)
        self.submit()
        d.submit(self.db, self.plan, s["version"], s["revision"])
        self.assertEqual(d.load(self.db)["version"], 2)
        changed = copy.deepcopy(self.plan)
        changed["acceptance"][0]["expected"] = "different"
        with self.assertRaises(ValueError):
            d.submit(self.db, changed, s["version"], s["revision"])

    def test_partial_edit_never_published(self):
        self.submit()

        def broken(*args):
            return {
                "edits": [
                    {"file": "app/entry.py", "old": "value=1", "new": "changed"},
                    {"file": "app/outside.py", "old": None, "new": "new"},
                ]
            }, {}

        d.work(self.run, broken)
        s = d.load(self.db)
        self.assertEqual(s["heads"]["app"], self.base)
        self.assertEqual(s["stage"], "blocked")
        s.update(stage=s["retry"])
        d.save(self.db, s, "resume")
        d.work(self.run, self.worker)
        self.assertEqual(d.status(self.db)["stage"], "ready")

    def test_concurrent_worker_does_not_dispatch(self):
        self.submit()
        with d.lock(self.run):
            d.work(self.run, self.worker)
        self.assertFalse(self.steps)
        self.assertEqual(d.load(self.db)["stage"], "implement")

    def test_r2_finding_requires_new_candidate_and_both_reviews(self):
        self.submit()
        attempts = []

        def review(role, instruction, material):
            if instruction.startswith("R2") and not attempts:
                attempts.append("issue")
                return (
                    dict(
                        verdict="fix",
                        findings=["Add regression comment"],
                        rationale="fixture",
                        check="behavior",
                    ),
                    {},
                )
            if role == "engineer" and attempts:
                return {
                    "edits": [
                        {
                            "file": "app/entry.py",
                            "old": "value=2",
                            "new": "value=2 # reviewed",
                        }
                    ]
                }, {}
            return self.worker(role, instruction, material)

        d.work(self.run, review)
        s = d.status(self.db)
        self.assertEqual(s["stage"], "ready")
        self.assertEqual(s["rounds"], 2)
        self.assertEqual([r["phase"] for r in s["reviews"]], ["r1", "r2", "r1", "r2"])
        self.assertNotEqual(s["reviews"][0]["versions"], s["heads"])
        self.assertTrue(all(e["versions"] == s["heads"] for e in s["evidence"]))

    def test_no_progress_returns_to_analyst(self):
        self.submit()
        d.work(self.run, lambda *a: ({"edits": []}, {}))
        s = d.load(self.db)
        self.assertEqual(s["stage"], "revision")
        self.assertEqual(s["rounds"], 2)
        self.assertFalse(s["reviews"])

    def test_privileged_file_and_symlink_rejected(self):
        repo = self.root / "input"
        for name in ("../file", ".GiT/config", "/tmp/no"):
            with self.assertRaises(ValueError):
                ws.safe_file(repo, name)
        (repo / "symlink").symlink_to(self.source)
        with self.assertRaises(ValueError):
            ws.safe_file(repo, "symlink")

    def test_candidate_changes_invalidate_ready(self):
        self.submit()
        d.work(self.run, self.worker)
        (self.run / "code/app/extra").touch()
        self.assertEqual(d.status(self.db)["stage"], "stale")

    def test_checker_cannot_overwrite_evidence_or_run_state(self):
        self.plan["checks"][0]["argv"] = [
            sys.executable,
            "-c",
            f'open({str(self.source)!r},"w").write("unsafe")',
        ]
        self.submit()
        d.work(self.run, lambda *a: ({"edits": []}, {}))
        self.assertEqual(self.source.read_text(), "accept value 2")
        self.assertNotEqual(d.status(self.db)["stage"], "ready")

    def test_dispatch_completion_is_idempotent(self):
        job = self.root / "job"
        job.mkdir()
        models.on_disk(job / "input.json", ["engineer", "task", {}])
        with patch.object(
            models, "invoke", return_value=[{"edits": []}, {"model": "fixture"}]
        ) as model:
            models.run_job(job)
            models.run_job(job)
            model.assert_called_once()

    def test_interrupted_dispatch_requires_reconciliation(self):
        job = self.root / "job"
        job.mkdir()
        (job / "started").touch()
        models.run_job(job)
        self.assertIn("结果未知", json.loads((job / "result.json").read_text())["error"])

    def test_route_identity_checks_server_receipt(self):
        session = "session_00000000-0000-0000-0000-000000000000"
        wire = (
            self.root
            / ".kimi-code/sessions/project"
            / session
            / "agents/main/wire.jsonl"
        )
        wire.parent.mkdir(parents=True)
        wire.write_text(
            '{"event":{"type":"step.begin"}}\n{"event":{"type":"step.end","messageId":"test-id"}}\n'
        )
        ledger = self.root / "usage"
        row = {
            "response_id": "test-id",
            "status": 200,
            "provider": "zhipu",
            "host": "open.bigmodel.cn",
            "served": "other",
            "req": "zhipu/glm-5.4",
        }
        with patch.object(Path, "home", return_value=self.root):
            ledger.write_text(json.dumps(row) + "\n")
            with self.assertRaisesRegex(ValueError, "模型或路由"):
                models.receipts("engineer", session, ledger, 0)
            row["served"] = "glm-5.4"
            ledger.write_text(json.dumps(row) + "\n")
            receipt = models.receipts("engineer", session, ledger, 0)
            self.assertEqual(receipt["responses"], ["test-id"])

    def test_ledger_offset_and_partial_concurrent_append(self):
        session = "session_11111111-1111-1111-1111-111111111111"
        wire = (
            self.root
            / ".kimi-code/sessions/project"
            / session
            / "agents/main/wire.jsonl"
        )
        wire.parent.mkdir(parents=True)
        wire.write_text(
            '{"event":{"type":"step.begin"}}\n{"event":{"type":"step.end","messageId":"my-id"}}\n'
        )
        ledger = self.root / "usage.jsonl"
        self.assertEqual(models.ledger_cursor(ledger), (0, None))

        prev = json.dumps({"response_id": "prev-id", "status": 200}) + "\n"
        other_full = (
            json.dumps(
                {"response_id": "other-id", "note": "并发写入"}, ensure_ascii=False
            )
            + "\n"
        )
        split = len(other_full.encode()) // 2
        other_bytes = other_full.encode()
        # Process B has only written the first half of its JSONL row when A starts.
        ledger.write_bytes(prev.encode() + other_bytes[:split])
        offset, identity = models.ledger_cursor(ledger)
        self.assertEqual(offset, len(prev.encode()))

        mine = (
            json.dumps(
                {
                    "response_id": "my-id",
                    "status": 200,
                    "provider": "zhipu",
                    "host": "open.bigmodel.cn",
                    "served": "glm-5.4",
                    "req": "zhipu/glm-5.4",
                }
            )
            + "\n"
        ).encode()

        # First poll sees Process B's partial row + partial own row; retry sees completed lines.
        polls = []

        def finish_writes(_delay):
            polls.append(1)
            if len(polls) == 1:
                with ledger.open("ab") as f:
                    f.write(other_bytes[split:] + mine[:12])
            else:
                with ledger.open("ab") as f:
                    f.write(mine[12:])

        with (
            patch.object(Path, "home", return_value=self.root),
            patch.object(models.time, "sleep", side_effect=finish_writes),
        ):
            receipt = models.receipts("engineer", session, ledger, offset, identity)
            self.assertEqual(receipt["responses"], ["my-id"])
            self.assertEqual(len(polls), 2)

            # Even a mid-UTF-8 unaligned offset skips the damaged suffix and still matches.
            mid_utf8 = len(prev.encode()) + other_bytes.index("并".encode()) + 1
            receipt2 = models.receipts("engineer", session, ledger, mid_utf8)
            self.assertEqual(receipt2["responses"], ["my-id"])

            # Replacing the ledger with a larger file whose matching row precedes old offset.
            old_offset, old_identity = models.ledger_cursor(ledger)
            padding = (json.dumps({"response_id": "pad", "p": "x" * 200}) + "\n").encode()
            replacement = self.root / "usage.new.jsonl"
            replacement.write_bytes(mine + padding * 5)
            replacement.replace(ledger)
            self.assertGreater(ledger.stat().st_size, old_offset)
            receipt3 = models.receipts("engineer", session, ledger, old_offset, old_identity)
            self.assertEqual(receipt3["responses"], ["my-id"])

            # In-place truncation + refill larger than old offset resets via content anchor.
            cur_offset, cur_identity = models.ledger_cursor(ledger)
            new_pad = (json.dumps({"response_id": "new", "p": "y" * 200}) + "\n").encode()
            with ledger.open("wb") as f:
                f.write(mine + new_pad * 10)
            self.assertGreater(ledger.stat().st_size, cur_offset)
            receipt4 = models.receipts("engineer", session, ledger, cur_offset, cur_identity)
            self.assertEqual(receipt4["responses"], ["my-id"])

            # Same-inode rewrite preserving the 64-byte anchor at old_offset with matching row before it.
            keep_offset, keep_identity = models.ledger_cursor(ledger)
            anchor = keep_identity[2]
            prefix = mine + b" " * (keep_offset - len(mine) - len(anchor))
            with ledger.open("wb") as f:
                f.write(prefix + anchor + new_pad * 2)
            self.assertGreater(ledger.stat().st_size, keep_offset)
            receipt5 = models.receipts("engineer", session, ledger, keep_offset, keep_identity)
            self.assertEqual(receipt5["responses"], ["my-id"])

            # Observed truncation on poll 1 persists offset=0 even after file regrows past old offset.
            grow_polls = []

            def regrow(_delay):
                grow_polls.append(1)
                with ledger.open("wb") as f:
                    f.write(mine + new_pad * 10)

            old_off = ledger.stat().st_size
            ledger.write_bytes(b"")
            with patch.object(models.time, "sleep", side_effect=regrow):
                receipt6 = models.receipts("engineer", session, ledger, old_off)
            self.assertEqual(receipt6["responses"], ["my-id"])
            self.assertEqual(len(grow_polls), 1)

    def test_ignored_candidate_file_invalidates_ready(self):
        repo = self.root / "input"
        (repo / ".gitignore").write_text("*.ignored\n")
        ws.git(repo, "add", ".gitignore")
        ws.git(
            repo,
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@localhost",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "add gitignore",
        )
        self.plan["repos"]["app"]["base"] = ws.git(repo, "rev-parse", "HEAD").strip()
        self.submit()
        d.work(self.run, self.worker)
        self.assertEqual(d.status(self.db)["stage"], "ready")
        (self.run / "code/app/local.ignored").write_text("injected")
        stale = d.status(self.db)
        self.assertEqual(stale["stage"], "stale")
        self.assertIn("候选工作区", stale["reason"])

    def test_tampered_or_missing_report_invalidates_ready(self):
        self.submit()
        d.work(self.run, self.worker)
        s = d.status(self.db)
        self.assertEqual(s["stage"], "ready")
        report = Path(s["report"])
        original_report = report.read_bytes()
        report.write_text('{"forged": true}')
        stale = d.status(self.db)
        self.assertEqual(stale["stage"], "stale")
        self.assertIn("交付报告", stale["reason"])
        report.unlink()
        self.assertEqual(d.status(self.db)["stage"], "stale")
        report.write_bytes(original_report)
        self.assertEqual(d.status(self.db)["stage"], "ready")

    def test_check_env_and_timeout_validation(self):
        good = copy.deepcopy(self.plan)
        good["checks"][0]["env"] = {"HIS_TEST_FLAG": "enabled"}
        good["checks"][0]["timeout"] = 30
        good["checks"][0]["argv"] = [
            sys.executable,
            "-c",
            "import os; from entry import value; assert value==2 and os.environ['HIS_TEST_FLAG']=='enabled'",
        ]
        self.plan = good
        self.submit()
        d.work(self.run, self.worker)
        self.assertEqual(d.status(self.db)["stage"], "ready")

        for bad_env in (
            {"HOME": "/tmp"},
            {"TMPDIR": "/tmp"},
            {"DYLD_INSERT_LIBRARIES": "/tmp/x.dylib"},
            {"LD_PRELOAD": "/tmp/x.so"},
            {"A=B": "x"},
            {"OK": "bad\x00val"},
            {"OK": 123},
        ):
            bad = copy.deepcopy(self.plan)
            bad["checks"][0]["env"] = bad_env
            with self.assertRaises(ValueError):
                ws.validate(bad)
        bad_argv = copy.deepcopy(self.plan)
        bad_argv["checks"][0]["argv"] = ["python3", "bad\x00arg"]
        with self.assertRaises(ValueError):
            ws.validate(bad_argv)
        for bad_timeout in (0, -5, True, 99999):
            bad = copy.deepcopy(self.plan)
            bad["checks"][0]["timeout"] = bad_timeout
            with self.assertRaises(ValueError):
                ws.validate(bad)

    def test_status_running_flag_and_edit_diagnostics(self):
        self.submit()
        self.assertFalse(d.status(self.db)["running"])
        alive = self.run / "worker.alive"
        holder = subprocess.Popen(
            [
                sys.executable,
                "-c",
                "import fcntl, sys, time; f=open(sys.argv[1],'a+b'); "
                "fcntl.flock(f, fcntl.LOCK_EX); print('locked', flush=True); time.sleep(30)",
                str(alive),
            ],
            stdout=subprocess.PIPE,
            text=True,
        )
        try:
            self.assertEqual(holder.stdout.readline().strip(), "locked")
            self.assertTrue(d.status(self.db)["running"])
        finally:
            holder.kill()
            holder.wait()
            holder.stdout.close()
        self.assertFalse(d.status(self.db)["running"])

        ws.checkout(self.run, self.plan, {"app": self.base})
        with self.assertRaisesRegex(ValueError, "app/entry.py.*匹配 0 次"):
            ws.edit(
                self.run,
                self.plan,
                [{"file": "app/entry.py", "old": "missing", "new": "x"}],
            )
        with self.assertRaisesRegex(ValueError, "repo/path"):
            ws.edit(
                self.run,
                self.plan,
                [{"file": "entry.py", "old": "value=1", "new": "value=2"}],
            )

    def test_doctor_and_issue_pattern(self):
        for ok_id in ("DFHIS-33276", "ORIGIN-12", "PILOT-7", "YGT-99"):
            self.assertIsNotNone(d.ISSUE_RE.fullmatch(ok_id))
        for bad_id in ("../DFHIS-1", "dfhis-1", "A-1", "DFHIS-1/x"):
            self.assertIsNone(d.ISSUE_RE.fullmatch(bad_id))
        with patch.object(Path, "home", return_value=self.root):
            report = d.doctor()
            self.assertFalse(report["ok"])
            self.assertFalse(report["checks"]["route_engineer"]["ok"])
            self.assertIn("config.toml", report["checks"]["route_engineer"]["error"])

            # Structurally malformed providers.json must report structured failure, never crash.
            kimi_cfg = self.root / ".kimi-code/config.toml"
            kimi_cfg.parent.mkdir(parents=True)
            kimi_cfg.write_text(
                '[providers.magpie]\nbase_url = "http://127.0.0.1:8787"\n'
                '[models."magpie/zhipu/glm-5.4"]\nprovider = "magpie"\nmodel = "zhipu/glm-5.4"\n'
            )
            magpie_cfg = self.root / ".config/magpie/providers.json"
            magpie_cfg.parent.mkdir(parents=True)
            for malformed in ("[]", '{"providers": {}}', "{not-json"):
                magpie_cfg.write_text(malformed)
                rep = d.doctor()
                self.assertFalse(rep["ok"])
                self.assertFalse(rep["checks"]["route_engineer"]["ok"])
                self.assertIn("providers.json", rep["checks"]["route_engineer"]["error"])

    def test_wait_run_returns_on_exit_or_timeout(self):
        self.submit()
        # Not running -> wait_run returns immediately with current active status.
        st = d.wait_run(self.run, timeout=5)
        self.assertEqual(st["stage"], "implement")
        self.assertFalse(st["running"])

        # While alive lock is held briefly, wait_run waits until it releases.
        alive = self.run / "worker.alive"
        holder = subprocess.Popen(
            [
                sys.executable,
                "-c",
                "import fcntl, sys, time; f=open(sys.argv[1],'a+b'); "
                "fcntl.flock(f, fcntl.LOCK_EX); print('locked', flush=True); time.sleep(0.3)",
                str(alive),
            ],
            stdout=subprocess.PIPE,
            text=True,
        )
        try:
            self.assertEqual(holder.stdout.readline().strip(), "locked")
            st2 = d.wait_run(self.run, timeout=5)
            self.assertFalse(st2["running"])
        finally:
            holder.wait()
            holder.stdout.close()

    def test_ranges_slicing_and_validation(self):
        repo = self.root / "input"
        (repo / "big.py").write_text("".join(f"line_{i} = {i}\n" for i in range(1, 21)))
        ws.git(repo, "add", "big.py")
        ws.git(
            repo,
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@localhost",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "add big.py",
        )
        base = ws.git(repo, "rev-parse", "HEAD").strip()
        plan = copy.deepcopy(self.plan)
        plan["repos"]["app"]["base"] = base
        plan["repos"]["app"]["files"] = ["entry.py", "big.py"]
        plan["repos"]["app"]["ranges"] = {"big.py": [[1, 2], [18, 20]]}
        ws.validate(plan)
        ws.checkout(self.run, plan, {"app": base})
        src = ws.sources(self.run, plan)
        self.assertIn("line_1 = 1", src["app/big.py"])
        self.assertIn("line_20 = 20", src["app/big.py"])
        self.assertNotIn("line_10 = 10", src["app/big.py"])

        for bad_ranges in (
            {"not_in_files.py": [[1, 2]]},
            {"big.py": []},
            {"big.py": [[5, 3]]},
            {"big.py": [[0, 2]]},
            {"big.py": [[True, 2]]},
        ):
            bad = copy.deepcopy(plan)
            bad["repos"]["app"]["ranges"] = bad_ranges
            with self.assertRaises(ValueError):
                ws.validate(bad)

    def test_writable_full_paths_edit_retry_and_stale_feedback_cleared(self):
        self.submit()
        seen_materials = []
        impl_calls = [0]

        def scripted(role, instruction, material):
            seen_materials.append((role, instruction.split()[0], copy.deepcopy(material)))
            if role == "engineer":
                self.assertEqual(material["writable"], ["app/entry.py"])
                impl_calls[0] += 1
                if impl_calls[0] == 1:
                    # Trigger recoverable edit-match failure (must retry, not block)
                    return {
                        "edits": [{"file": "app/entry.py", "old": "nonexistent", "new": "value=2"}]
                    }, {"model": "fixture"}
                if impl_calls[0] == 2:
                    # Produce a candidate that fails verify first to populate feedback
                    self.assertTrue(any("待替换片段匹配 0 次" in f for f in material["feedback"]))
                    return {
                        "edits": [{"file": "app/entry.py", "old": "value=1", "new": "value=99"}]
                    }, {"model": "fixture"}
                # Round 3 fixes the code so verify passes
                self.assertTrue(any("behavior exit" in f for f in material["feedback"]))
                return {
                    "edits": [{"file": "app/entry.py", "old": "value=99", "new": "value=2"}]
                }, {"model": "fixture"}
            if instruction == d.RISK:
                return {"risk": "stale feedback must not reach reviewers"}, {"model": "fixture"}
            # R1 and R2 must NOT receive stale feedback after verify passes
            self.assertNotIn("feedback", material)
            return {
                "verdict": "pass",
                "findings": [],
                "rationale": "verified",
                "check": "behavior",
            }, {"model": "fixture"}

        d.work(self.run, scripted)
        s = d.status(self.db)
        self.assertEqual(s["stage"], "ready")
        self.assertEqual(s["feedback"], [])
        self.assertEqual(impl_calls[0], 3)

    def test_verify_symlinks_readonly_node_modules(self):
        repo = self.root / "input"
        nm = repo / "node_modules" / "demo-pkg"
        nm.mkdir(parents=True)
        (nm / "marker.txt").write_text("ok")
        self.plan["checks"][0]["argv"] = [
            sys.executable,
            "-c",
            "from pathlib import Path; "
            "assert Path('node_modules/demo-pkg/marker.txt').read_text() == 'ok'; "
            "import entry; assert entry.value == 2",
        ]
        self.submit()
        d.work(self.run, self.worker)
        self.assertEqual(d.status(self.db)["stage"], "ready")

    def test_gateway_liveness_check(self):
        import socket

        kimi_cfg = self.root / ".kimi-code/config.toml"
        kimi_cfg.parent.mkdir(parents=True)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as srv:
            srv.bind(("127.0.0.1", 0))
            port = srv.getsockname()[1]
            srv.listen(1)
            kimi_cfg.write_text(
                f'[providers.magpie]\nbase_url = "http://127.0.0.1:{port}"\n'
            )
            with patch.object(Path, "home", return_value=self.root):
                self.assertEqual(models.check_gateway(), f"127.0.0.1:{port}")
        # After socket closes, check_gateway must fail cleanly with actionable message
        with patch.object(Path, "home", return_value=self.root):
            with self.assertRaisesRegex(ValueError, "未监听"):
                models.check_gateway(timeout=0.5)

    def test_route_failover_chain_and_receipt_audit(self):
        kimi_cfg = self.root / ".kimi-code/config.toml"
        kimi_cfg.parent.mkdir(parents=True)
        kimi_cfg.write_text(
            '[providers.magpie]\nbase_url = "http://127.0.0.1:3425"\n'
            '[models."magpie/zhipu/glm-5.4"]\nprovider = "magpie"\nmodel = "zhipu/glm-5.4"\n'
            '[models."magpie/135-glm/glm-5.4"]\nprovider = "magpie"\nmodel = "135-glm/glm-5.4"\n'
            '[models."magpie/kimi-code-cn/k3.1-pro"]\nprovider = "magpie"\nmodel = "kimi-code-cn/k3.1-pro"\n'
        )
        magpie_cfg = self.root / ".config/magpie/providers.json"
        magpie_cfg.parent.mkdir(parents=True)
        magpie_cfg.write_text(
            json.dumps(
                {
                    "providers": [
                        {
                            "id": "zhipu",
                            "chat": "https://open.bigmodel.cn/api/coding/paas/v4",
                            "models": ["glm-5.4"],
                        },
                        {
                            "id": "135-glm",
                            "chat": "https://open.bigmodel.cn/api/coding/paas/v4",
                            "models": None,
                        },
                        {
                            "id": "kimi-code-cn",
                            "chat": "https://api.kimi.com/coding/v1",
                            "models": ["k3.1-pro"],
                        },
                    ]
                }
            )
        )
        with (
            patch.object(Path, "home", return_value=self.root),
            patch.object(models, "check_gateway", return_value="127.0.0.1:3425"),
        ):
            routes = models.available_routes("engineer")
            self.assertEqual(
                [models.route_alias(r) for r in routes],
                [
                    "magpie/zhipu/glm-5.4",
                    "magpie/135-glm/glm-5.4",
                    "magpie/kimi-code-cn/k3.1-pro",
                ],
            )

            # 1) Primary 429 -> automatic failover to 135-glm with explicit audit trail
            calls = []

            def fake_once(role, route, brief_text, ledger, timeout_sec):
                alias = models.route_alias(route)
                calls.append(alias)
                if alias == "magpie/zhipu/glm-5.4":
                    raise models._RouteFailoverError(
                        "engineer (magpie/zhipu/glm-5.4) CLI 退出 1：APIProviderQuotaExhaustedError (429): 已达到 5 小时的使用上限"
                    )
                return {"edits": []}, {
                    "session": "session_22222222-2222-2222-2222-222222222222",
                    "provider": route[0],
                    "model": route[1],
                    "alias": alias,
                    "responses": ["resp-135"],
                }

            with patch.object(models, "_invoke_once", side_effect=fake_once):
                reply, receipt = models.invoke("engineer", "task", {"x": 1})
            self.assertEqual(reply, {"edits": []})
            self.assertEqual(calls, ["magpie/zhipu/glm-5.4", "magpie/135-glm/glm-5.4"])
            self.assertTrue(receipt["fallback"])
            self.assertEqual(receipt["provider"], "135-glm")
            self.assertEqual(len(receipt["attempted"]), 1)
            self.assertIn("429", receipt["attempted"][0]["reason"])

            # 2) Both GLM routes exhausted/timed out -> automatic failover to Kimi 3.1 Pro
            calls.clear()

            def fake_twice(role, route, brief_text, ledger, timeout_sec):
                alias = models.route_alias(route)
                calls.append(alias)
                if route[0] in ("zhipu", "135-glm"):
                    raise models._RouteFailoverError(f"{alias} 429 quota exhausted")
                return {"edits": []}, {
                    "session": "session_33333333-3333-3333-3333-333333333333",
                    "provider": route[0],
                    "model": route[1],
                    "alias": alias,
                    "responses": ["resp-kimi"],
                }

            with patch.object(models, "_invoke_once", side_effect=fake_twice):
                _, receipt2 = models.invoke("engineer", "task", {"x": 1})
            self.assertEqual(
                calls,
                [
                    "magpie/zhipu/glm-5.4",
                    "magpie/135-glm/glm-5.4",
                    "magpie/kimi-code-cn/k3.1-pro",
                ],
            )
            self.assertTrue(receipt2["fallback"])
            self.assertEqual(receipt2["provider"], "kimi-code-cn")
            self.assertEqual(len(receipt2["attempted"]), 2)

            # 3) All routes exhausted -> clear aggregated error with all attempts
            def fake_all_fail(role, route, brief_text, ledger, timeout_sec):
                raise models._RouteFailoverError(
                    f"{models.route_alias(route)} APIProviderQuotaExhaustedError (429)"
                )

            with patch.object(models, "_invoke_once", side_effect=fake_all_fail):
                with self.assertRaisesRegex(ValueError, "全部候选路由不可用.*已依次尝试 3 条"):
                    models.invoke("engineer", "task", {"x": 1})

            # 4) Fallback route receipt still strictly verified against ledger
            session = "session_44444444-4444-4444-4444-444444444444"
            wire = (
                self.root
                / ".kimi-code/sessions/project"
                / session
                / "agents/main/wire.jsonl"
            )
            wire.parent.mkdir(parents=True)
            wire.write_text(
                '{"event":{"type":"step.begin"}}\n{"event":{"type":"step.end","messageId":"alt-id"}}\n'
            )
            ledger = self.root / "usage_alt.jsonl"
            alt_route = ("135-glm", "glm-5.4", "https://open.bigmodel.cn/api/coding/paas/v4")
            ledger.write_text(
                json.dumps(
                    {
                        "response_id": "alt-id",
                        "status": 200,
                        "provider": "135-glm",
                        "host": "open.bigmodel.cn",
                        "served": "glm-5.4",
                        "req": "135-glm/glm-5.4",
                    }
                )
                + "\n"
            )
            rec = models.receipts("engineer", session, ledger, 0, route=alt_route)
            self.assertEqual(rec["provider"], "135-glm")
            self.assertEqual(rec["alias"], "magpie/135-glm/glm-5.4")

    def test_blocked_budget_resume_skips_cooling_routes(self):
        routes = [models.ROUTES["engineer"], models.ROUTES["reviewer"],
                  ("third", "qwen4-max", None)]
        aliases = [models.route_alias(r) for r in routes]
        until = models.time.time() + 1200
        error = models._RouteFailoverError("thinking timeout", until, True, True)
        with (patch.object(Path, "home", return_value=self.root),
              patch.object(models, "available_routes", return_value=routes),
              patch.object(models, "check_gateway"),
              patch.object(models, "_invoke_once", side_effect=error) as send):
            with self.assertRaises(models.RouteBlocked) as blocked:
                models.invoke("engineer", "task", {})
            self.assertEqual(send.call_count, 2)
            recovery = blocked.exception.recovery
            self.assertEqual(recovery["action"], "resume")
            self.assertEqual(recovery["remaining"], aliases[2:])
            self.assertEqual(set(recovery["cooldowns"]), set(aliases[:2]))
            send.side_effect = None
            send.return_value = ({}, {})
            models.invoke("engineer", "task", {})
            self.assertEqual(send.call_args.args[1], routes[2])
            # Strict job has no eligible third route. No model call before expiry.
            with self.assertRaises(models.RouteBlocked) as waiting:
                models.invoke("engineer", "task", {}, required_model="glm-5.4")
            self.assertEqual(waiting.exception.recovery["action"], "wait_until")
            self.assertAlmostEqual(waiting.exception.recovery["retry_at"], until, places=0)
            self.assertEqual(send.call_count, 3)
            with patch.object(models.time, "time", return_value=until + 1):
                models.invoke("engineer", "task", {}, required_model="glm-5.4")
            self.assertEqual(send.call_args.args[1], routes[0])

    def test_fixed_model_can_switch_account_after_timeout(self):
        primary = models.ROUTES["engineer"]
        alternate = ("backup", primary[1], primary[2])
        routes = [primary, models.ROUTES["reviewer"], alternate]
        timeout = models._RouteFailoverError("thinking", models.time.time() + 1200, True, True)
        with (patch.object(Path, "home", return_value=self.root),
              patch.object(models, "available_routes", return_value=routes),
              patch.object(models, "check_gateway"),
              patch.object(models, "_invoke_once", side_effect=[timeout, ({}, {})]) as send):
            _, receipt = models.invoke("engineer", "task", {}, required_model=primary[1])
            self.assertEqual([c.args[1] for c in send.call_args_list], [primary, alternate])
            self.assertEqual(receipt["attempted"][0]["alias"], models.route_alias(primary))
            self.assertEqual(set(models.active_cooldowns()), {models.route_alias(primary)})

    def test_blocked_recovery_survives_worker_subprocess(self):
        self.submit()
        job = self.run / "dispatch" / str(d.load(self.db)["version"])
        job.mkdir(parents=True)
        info = {"action": "resume", "remaining": ["test"], "attempted": [], "cooldowns": {}}
        models.on_disk(job / "result.json", {"error": "budget", "recovery": info})
        d.work(self.run)
        self.assertEqual(d.status(self.db)["recovery"], info)
        self.assertEqual(d.status(self.db)["stage"], "blocked")

    def test_workspace_policy_and_combined_start(self):
        required = {"engineer": "glm-5.4", "reviewer": "k3.1-pro"}
        cfg = self.root / ".agents/his-deliver.json"
        cfg.parent.mkdir()
        cfg.write_text(json.dumps({"required_models": required}))
        with self.db:
            self.db.execute("DELETE FROM state")
        d.start(self.db, self.run, self.source, self.plan)
        state = d.load(self.db)
        self.assertEqual(state["plan"]["required_models"], required)
        d.start(self.db, self.run, self.source, self.plan)
        self.assertEqual(d.load(self.db), state)
        with self.assertRaisesRegex(ValueError, "不同计划"):
            d.start(self.db, self.run, self.source, dict(self.plan, changed=True))
        with self.assertRaisesRegex(ValueError, "要求冲突"):
            d.start(self.db, self.run, self.source, dict(self.plan, required_models={}))
        with self.assertRaisesRegex(ValueError, "固定编码模型"):
            d.apply_host_edits(self.db, self.run, [], "fallback")
        with self.assertRaisesRegex(ValueError, "网关回执"):
            d.advance(self.run, state, self.worker)
        def reviewed(role, instruction, material):
            reply, _ = self.worker(role, instruction, material)
            return reply, {"model": required[role], "receipt_mode": "magpie-ledger",
                           "responses": ["fixture"], "elapsed_sec": 1.25}
        d.work(self.run, reviewed)
        st = d.status(self.db)
        self.assertEqual(st["stage"], "ready")
        report_data = json.loads(Path(st["report"]).read_text())
        self.assertEqual(report_data["required_models"], required)
        self.assertEqual(report_data["model_timings"]["glm-5.4"]["calls"], 1)
        self.assertEqual(report_data["model_timings"]["k3.1-pro"]["calls"], 3)
        self.assertAlmostEqual(report_data["model_timings"]["k3.1-pro"]["elapsed_sec"], 3.75, places=2)

    def test_bundle_and_single_spec_start_passes_prompt_lint(self):
        import subprocess
        import sys

        issue_dir = self.run.parent
        (issue_dir / "requirement.md").write_text(
            "Title: 检查项目保存按钮锁死\nType: 缺陷\nProject: 云HIS项目\nCustom fields: 系统: 主数据管理\n",
            encoding="utf-8",
        )
        spec = {
            "intent": "恢复校验失败后的立即继续编辑与保存能力，并保留在途请求防连点",
            "summary": ["空行点击保存后弹出警告但双按钮持续 loading 置灰"],
            "root_cause": ["saveValid 同步拦截分支提前 return 未复位 saveLoading"],
            "red_test": {
                "command": "python3 -m unittest tests.test_fee",
                "observed": "saveLoading=true",
                "expected": "saveLoading=false",
            },
            "excluded": ["后端接口未被调用"],
            "six_views": {
                "role": "无差：仅前端抽屉状态复位",
                "flow": {
                    "current": "校验失败未复位",
                    "target": "拦截分支立即复位",
                    "diff": "异常提前返回缺复位",
                    "grade": "已证实",
                },
            },
            "repos": {
                "app": {
                    "path": str(self.root / "input"),
                    "base": "HEAD",
                    "files": ["src/fee.py", "tests/test_fee.py"],
                    "write": ["src/fee.py"],
                }
            },
            "acceptance": self.plan["acceptance"],
            "checks": self.plan["checks"],
        }
        with self.db:
            self.db.execute("DELETE FROM state")
        rendered = d.start_from_spec(self.db, self.run, spec)
        self.assertEqual(rendered["bases"]["app"], self.base)
        state = d.load(self.db)
        self.assertEqual(state["stage"], "implement")
        # Idempotent repeat with identical spec
        d.start_from_spec(self.db, self.run, spec)
        self.assertEqual(d.load(self.db), state)

        prompt_path = Path(rendered["files"]["prompt"])
        prd_path = Path(rendered["files"]["prd"])
        self.assertIn("Orca Yunxiao requirement workflow gate", prd_path.read_text())
        linter = (
            Path(__file__).resolve().parents[2]
            / "his-evidence-prompt-guide/scripts/lint_his_text.py"
        )
        if linter.is_file():
            proc = subprocess.run(
                [sys.executable, str(linter), "--kind", "prompt", str(prompt_path)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)

        # Secret token must be rejected
        bad_spec = dict(spec, summary=["token sk-abcdefghijklmnopqrstuvwx1234"])
        with self.assertRaisesRegex(ValueError, "密钥|令牌"):
            d.bundle.render_bundle("DFHIS-1", issue_dir, bad_spec, write=False)

        # needs_clarification can render bundle but cannot start coding
        clarify_spec = dict(
            spec,
            status="needs_clarification",
            blocking_questions=["是否允许数量填 0？"],
        )
        preview = d.bundle.render_bundle("DFHIS-1", issue_dir, clarify_spec, write=False)
        self.assertEqual(preview["status"], "needs_clarification")
        with self.assertRaisesRegex(ValueError, "ready_to_build"):
            d.start_from_spec(self.db, self.run, clarify_spec)

    def test_single_route_fixed_model_does_not_early_cut_thinking(self):
        single = [models.ROUTES["reviewer"]]
        captured_ctx = {}

        def fake_once(role, route, brief_text, ledger, timeout_sec):
            captured_ctx.update(models._INVOKE_CTX.get() or {})
            return {"verdict": "pass"}, {
                "model": route[1],
                "receipt_mode": "magpie-ledger",
                "responses": ["r1"],
            }

        with (
            patch.object(Path, "home", return_value=self.root),
            patch.object(models, "available_routes", return_value=single),
            patch.object(models, "check_gateway"),
            patch.object(models, "_invoke_once", side_effect=fake_once),
        ):
            _, rec = models.invoke(
                "reviewer", "review", {}, required_model="k3.1-pro"
            )
        self.assertFalse(captured_ctx["has_fallback_route"])
        self.assertIn("elapsed_sec", rec)
        self.assertIn("dispatch_elapsed_sec", rec)

        # Two accounts for same required_model -> first attempt has fallback_route=True, second False
        two = [models.ROUTES["engineer"], ("alt", "glm-5.4", "https://open.bigmodel.cn/api/coding/paas/v4")]
        flags = []

        def fake_two(role, route, brief_text, ledger, timeout_sec):
            ctx = models._INVOKE_CTX.get() or {}
            flags.append(ctx.get("has_fallback_route"))
            if len(flags) == 1:
                raise models._RouteFailoverError("thinking", models.time.time() + 600, True, True)
            return {"edits": []}, {
                "model": route[1],
                "receipt_mode": "magpie-ledger",
                "responses": ["r2"],
            }

        with (
            patch.object(Path, "home", return_value=self.root),
            patch.object(models, "available_routes", return_value=two),
            patch.object(models, "check_gateway"),
            patch.object(models, "_invoke_once", side_effect=fake_two),
        ):
            _, rec2 = models.invoke(
                "engineer", "edit", {}, required_model="glm-5.4"
            )
        self.assertEqual(flags, [True, False])
        self.assertIn("elapsed_sec", rec2["attempted"][0])

    def test_cross_family_review_avoidance_and_cooldown_memory(self):
        kimi_cfg = self.root / ".kimi-code/config.toml"
        kimi_cfg.parent.mkdir(parents=True)
        kimi_cfg.write_text(
            '[providers.magpie]\nbase_url = "http://127.0.0.1:3425"\n'
            '[models."magpie/zhipu/glm-5.4"]\nprovider = "magpie"\nmodel = "zhipu/glm-5.4"\n'
            '[models."magpie/kimi-code-cn/k3.1-pro"]\nprovider = "magpie"\nmodel = "kimi-code-cn/k3.1-pro"\n'
            '[models."magpie/opencode-go-xiaolongq666666-gmail-com/gemini-4-argon"]\n'
            'provider = "magpie"\nmodel = "opencode-go-xiaolongq666666-gmail-com/gemini-4-argon"\n'
        )
        magpie_cfg = self.root / ".config/magpie/providers.json"
        magpie_cfg.parent.mkdir(parents=True)
        magpie_cfg.write_text(
            json.dumps(
                {
                    "providers": [
                        {
                            "id": "zhipu",
                            "chat": "https://open.bigmodel.cn/api/coding/paas/v4",
                            "models": ["glm-5.4"],
                        },
                        {
                            "id": "kimi-code-cn",
                            "chat": "https://api.kimi.com/coding/v1",
                            "models": ["k3.1-pro"],
                        },
                        {
                            "id": "opencode-go-xiaolongq666666-gmail-com",
                            "chat": "https://opencode.ai/inference/go/openai/v1",
                            "models": ["gemini-4-argon", "qwen4-max"],
                        },
                    ]
                }
            )
        )
        with patch.object(Path, "home", return_value=self.root):
            # Reviewer avoids kimi family when engineer fell back to kimi
            rev_routes = models.available_routes("reviewer", avoid_families=["kimi"])
            self.assertEqual(
                [models.route_alias(r) for r in rev_routes],
                [
                    "magpie/zhipu/glm-5.4",
                    "magpie/opencode-go-xiaolongq666666-gmail-com/gemini-4-argon",
                    "magpie/kimi-code-cn/k3.1-pro",
                ],
            )
            # Recording cooldown pushes cooled route to the end, clearing restores priority
            future_ts = models.time.time() + 1800
            models.record_cooldown("magpie/zhipu/glm-5.4", future_ts, "429 quota")
            rev_routes2 = models.available_routes("reviewer", avoid_families=["kimi"])
            self.assertEqual(
                models.route_alias(rev_routes2[0]),
                "magpie/opencode-go-xiaolongq666666-gmail-com/gemini-4-argon",
            )
            self.assertEqual(
                models.route_alias(rev_routes2[-1]),
                "magpie/zhipu/glm-5.4",
            )
            models.clear_cooldown("magpie/zhipu/glm-5.4")
            self.assertEqual(models.active_cooldowns(), {})

            # Reset timestamp parsing from provider 429 message
            now = 1796110800.0
            parsed = models.parse_cooldown_until(
                "APIProviderQuotaExhaustedError (429): quota exceeded", now=now
            )
            self.assertGreaterEqual(parsed, now + 599.0)

    def test_extract_json_object_and_cwd_scoped_wire_diagnosis(self):
        self.assertEqual(models._extract_json_object('{"edits":[]}'), {"edits": []})
        self.assertEqual(
            models._extract_json_object('好的，结果如下：\n```json\n{"ok": true}\n```'),
            {"ok": True},
        )
        self.assertEqual(
            models._extract_json_object('Result: {"verdict": "pass", "findings": []} done.'),
            {"verdict": "pass", "findings": []},
        )
        with self.assertRaises(ValueError):
            models._extract_json_object("not json at all")

        # Concurrent workers must diagnose only their own cwd wire.jsonl
        with patch.object(Path, "home", return_value=self.root):
            base = self.root / ".kimi-code/sessions"
            w_mine = base / "wd_his-worker-mine_111/session_aaaa/agents/main/wire.jsonl"
            w_other = base / "wd_his-worker-other_222/session_bbbb/agents/main/wire.jsonl"
            w_mine.parent.mkdir(parents=True)
            w_other.parent.mkdir(parents=True)
            w_mine.write_text(
                json.dumps(
                    {
                        "type": "turn.ended",
                        "error": {
                            "name": "APIProviderQuotaExhaustedError",
                            "message": "mine 429 limit",
                            "details": {"statusCode": 429},
                        },
                    }
                )
                + "\n"
            )
            w_other.write_text(
                json.dumps(
                    {
                        "type": "turn.ended",
                        "error": {
                            "name": "OtherError",
                            "message": "other worker error",
                            "details": {"statusCode": 400},
                        },
                    }
                )
                + "\n"
            )
            detail, failover, until = models._diagnose_kimi_failure(
                "", "", models.time.time() - 10, cwd_name="his-worker-mine"
            )
            self.assertIn("mine 429 limit", detail)
            self.assertTrue(failover)
            self.assertGreater(until, models.time.time())

    def test_apply_host_edits_and_live_dispatch_status(self):
        self.submit()
        # Host-agent fallback edits still enforce writable scope and flow through verify/review
        d.apply_host_edits(
            self.db,
            self.run,
            [{"file": "app/entry.py", "old": "value=1", "new": "value=2"}],
            "all external coding routes exhausted; user authorized host fallback",
        )
        s = d.load(self.db)
        self.assertEqual(s["stage"], "verify")
        self.assertEqual(s["receipts"][-1]["mode"], "host-agent-fallback")
        d.work(self.run, self.worker)
        final = d.status(self.db)
        self.assertEqual(final["stage"], "ready")
        self.assertEqual(final["receipts"][0]["mode"], "host-agent-fallback")

        # Live dispatch metadata appears while worker is running
        d.prepare(self.db, self.run, self.source)
        st_a = d.load(self.db)
        st_a["stage"] = "analysis"
        d.save(self.db, st_a, "reset")
        self.submit()
        cur = d.load(self.db)
        live = self.run / "dispatch" / str(cur["version"]) / "live.json"
        live.parent.mkdir(parents=True, exist_ok=True)
        models.on_disk(
            live,
            {
                "role": "engineer",
                "alias": "magpie/135-glm/glm-5.4",
                "started_at": models.time.time() - 12,
                "attempted": [{"alias": "magpie/zhipu/glm-5.4", "reason": "429"}],
            },
        )
        with patch.object(d, "_worker_alive", return_value=True):
            st_live = d.status(self.db)
        self.assertIn("active_dispatch", st_live)
        self.assertEqual(st_live["active_dispatch"]["alias"], "magpie/135-glm/glm-5.4")
        self.assertGreaterEqual(st_live["active_dispatch"]["elapsed_sec"], 10)

    def test_portable_auto_discovery_user_config_and_direct_cli(self):
        # 1) Another machine with completely different provider IDs (no zhipu / 135-glm / personal IDs)
        kimi_cfg = self.root / ".kimi-code/config.toml"
        kimi_cfg.parent.mkdir(parents=True)
        kimi_cfg.write_text(
            '[providers.magpie]\nbase_url = "http://127.0.0.1:3425"\n'
            '[models."magpie/corp-glm/glm-5.4"]\nprovider = "magpie"\nmodel = "corp-glm/glm-5.4"\n'
            '[models."magpie/team-kimi/k3.1-pro"]\nprovider = "magpie"\nmodel = "team-kimi/k3.1-pro"\n'
            '[models."magpie/corp-proxy/qwen4-max"]\nprovider = "magpie"\nmodel = "corp-proxy/qwen4-max"\n'
            '[models."magpie/corp-proxy/beam-free"]\nprovider = "magpie"\nmodel = "corp-proxy/beam-free"\n'
            '[models."magpie/group/gemini"]\nprovider = "magpie"\nmodel = "group/gemini"\n'
            '[models."kimi-code/k3.1-pro"]\nprovider = "managed:kimi-code"\nmodel = "k3.1-pro"\n'
        )
        magpie_cfg = self.root / ".config/magpie/providers.json"
        magpie_cfg.parent.mkdir(parents=True)
        magpie_cfg.write_text(
            json.dumps(
                {
                    "providers": [
                        {
                            "id": "corp-glm",
                            "chat": "https://open.bigmodel.cn/api/coding/paas/v4",
                            "models": ["glm-5.4"],
                        },
                        {
                            "id": "team-kimi",
                            "chat": "https://api.kimi.com/coding/v1",
                            "models": ["k3.1-pro"],
                        },
                        {
                            "id": "corp-proxy",
                            "chat": "https://proxy.example.com/v1",
                            "models": ["qwen4-max", "beam-free"],
                        },
                    ]
                }
            )
        )
        with patch.object(Path, "home", return_value=self.root):
            eng = [models.route_alias(r) for r in models.available_routes("engineer")]
            rev = [models.route_alias(r) for r in models.available_routes("reviewer")]
            self.assertEqual(
                eng,
                [
                    "magpie/corp-glm/glm-5.4",
                    "magpie/team-kimi/k3.1-pro",
                    "magpie/corp-proxy/qwen4-max",
                    "kimi-code/k3.1-pro",
                ],
            )
            self.assertEqual(
                rev,
                [
                    "magpie/team-kimi/k3.1-pro",
                    "magpie/corp-glm/glm-5.4",
                    "magpie/corp-proxy/qwen4-max",
                    "kimi-code/k3.1-pro",
                ],
            )
            # 2) User routes.json overrides ordering without editing skill code
            routes_cfg = self.root / ".config/his-deliver/routes.json"
            routes_cfg.parent.mkdir(parents=True)
            routes_cfg.write_text(
                json.dumps({"engineer": ["magpie/corp-proxy/qwen4-max", "magpie/corp-glm/glm-5.4"]})
            )
            eng_override = [models.route_alias(r) for r in models.available_routes("engineer")]
            self.assertEqual(eng_override[0], "magpie/corp-proxy/qwen4-max")
            routes_cfg.unlink()

            # 3) Timeout/truncation skips same family and switches to cross-family model
            calls = []

            def fake_timeout(role, route, brief_text, ledger, timeout_sec):
                alias = models.route_alias(route)
                calls.append(alias)
                if models.model_family(route[1]) == "glm":
                    raise models._RouteFailoverError(
                        f"{alias} 输出 JSON 不完整", timed_out=True
                    )
                return {"edits": []}, {
                    "session": "session_55555555-5555-5555-5555-555555555555",
                    "provider": route[0],
                    "model": route[1],
                    "alias": alias,
                    "receipt_mode": "magpie-ledger",
                    "responses": ["resp-kimi"],
                }

            with (
                patch.object(models, "check_gateway", return_value="127.0.0.1:3425"),
                patch.object(models, "_invoke_once", side_effect=fake_timeout),
            ):
                _, rec = models.invoke("engineer", "task", {"x": 1})
            self.assertEqual(
                calls,
                ["magpie/corp-glm/glm-5.4", "magpie/team-kimi/k3.1-pro"],
            )
            self.assertEqual(rec["provider"], "team-kimi")

        # 4) Machine without Magpie at all: zero-config auto-matching (no env var needed!)
        kimi_cfg.write_text(
            '[models."kimi-code/k3.1-pro"]\nprovider = "managed:kimi-code"\nmodel = "k3.1-pro"\n'
            '[models."zhipuai-coding-plan/glm-5.3"]\nprovider = "zhipuai-coding-plan"\nmodel = "glm-5.3"\n'
            '[models."custom-vendor/future-coder-9"]\nprovider = "custom-vendor"\nmodel = "future-coder-9"\n'
        )
        magpie_cfg.unlink()
        with patch.object(Path, "home", return_value=self.root):
            direct_eng = [models.route_alias(r) for r in models.available_routes("engineer")]
            self.assertEqual(
                direct_eng,
                [
                    "zhipuai-coding-plan/glm-5.3",
                    "kimi-code/k3.1-pro",
                    "custom-vendor/future-coder-9",
                ],
            )
            session = "session_66666666-6666-6666-6666-666666666666"
            wire = (
                self.root
                / ".kimi-code/sessions/project"
                / session
                / "agents/main/wire.jsonl"
            )
            wire.parent.mkdir(parents=True)
            wire.write_text(
                '{"event":{"type":"step.begin"}}\n{"event":{"type":"step.end","messageId":"dir-1"}}\n'
            )
            rec_direct = models.receipts(
                "engineer",
                session,
                self.root / "missing.jsonl",
                0,
                route=("__direct__", "kimi-code/k3.1-pro", None),
            )
            self.assertEqual(rec_direct["receipt_mode"], "kimi-wire-only")
            self.assertEqual(rec_direct["alias"], "kimi-code/k3.1-pro")

    def test_edit_delete_and_diagnostics_and_clear_cooldown(self):
        ws.checkout(self.run, self.plan, {"app": self.base})
        # Helpful diagnostic when model accidentally includes slice header in old
        with self.assertRaisesRegex(ValueError, "切片行号注释"):
            ws.edit(
                self.run,
                self.plan,
                [{"file": "app/entry.py", "old": "/* lines 1-1 of 1 */\nvalue=1", "new": "value=2"}],
            )
        # Safe deletion of writable tracked file via new=None
        versions = ws.edit(
            self.run,
            self.plan,
            [{"file": "app/entry.py", "old": "__DELETE__", "new": None}],
        )
        self.assertNotEqual(versions["app"], self.base)
        self.assertFalse((self.run / "code/app/entry.py").exists())

        # Clear single or all cooldowns cleanly under lock
        with patch.object(Path, "home", return_value=self.root):
            future = models.time.time() + 1800
            models.record_cooldown("magpie/a/m1", future, "429")
            models.record_cooldown("magpie/b/m2", future, "429")
            self.assertEqual(len(models.active_cooldowns()), 2)
            models.clear_cooldown("magpie/a/m1")
            self.assertEqual(list(models.active_cooldowns()), ["magpie/b/m2"])
            models.clear_cooldown(None)
            self.assertEqual(models.active_cooldowns(), {})

    def test_sql_release_rules_gate_enforced_automatically(self):
        plan = copy.deepcopy(self.plan)
        plan["repos"]["app"]["files"] = ["entry.py", "sql/DFHIS-7.sql"]
        plan["repos"]["app"]["write"] = ["entry.py", "sql/DFHIS-7.sql"]
        self.plan = plan
        self.submit()
        calls = [0]

        def sql_worker(role, instruction, material):
            if role == "engineer":
                calls[0] += 1
                if calls[0] == 1:
                    # Round 1: bare object gy_canshu + partial index WHERE -> must be blocked by SQL gate!
                    return {
                        "edits": [
                            {"file": "app/entry.py", "old": "value=1", "new": "value=2"},
                            {
                                "file": "app/sql/DFHIS-7.sql",
                                "old": None,
                                "new": (
                                    "UPDATE gy_canshu SET canshuzhi = '1' WHERE canshuid = 'X';\n"
                                    "CREATE INDEX idx_t ON df_zhushuju.gy_canshu (canshuid) WHERE canshuzhi = '1';\n"
                                ),
                            },
                        ]
                    }, {"model": "fixture"}
                # Round 2: feedback must contain Rule 5.3 & Rule 4.5, engineer fixes SQL
                fb_joined = "\n".join(material.get("feedback", []))
                self.assertIn("规则 5.3", fb_joined)
                self.assertIn("规则 4.5", fb_joined)
                return {
                    "edits": [
                        {
                            "file": "app/sql/DFHIS-7.sql",
                            "old": (
                                "UPDATE gy_canshu SET canshuzhi = '1' WHERE canshuid = 'X';\n"
                                "CREATE INDEX idx_t ON df_zhushuju.gy_canshu (canshuid) WHERE canshuzhi = '1';\n"
                            ),
                            "new": "UPDATE df_zhushuju.gy_canshu SET canshuzhi = '1' WHERE yingyongid = '00' AND canshuid = 'X';\n",
                        }
                    ]
                }, {"model": "fixture"}
            if instruction == d.RISK:
                return {"risk": "bare schema object in SQL"}, {"model": "fixture"}
            return {
                "verdict": "pass",
                "findings": [],
                "rationale": "SQL and python verified",
                "check": "behavior",
            }, {"model": "fixture"}

        d.work(self.run, sql_worker)
        final = d.status(self.db)
        self.assertEqual(final["stage"], "ready")
        self.assertEqual(calls[0], 2)
        self.assertTrue(
            any(row["check"] == d.SQL_GATE_CHECK_ID and row["exit"] == 0 for row in final["evidence"])
        )

    def test_magpie_sse_runaway_thinking_cooldown_and_diff_compaction(self):
        import http.server
        import os
        import threading

        ledger = self.root / ".config/magpie/usage.jsonl"
        ledger.parent.mkdir(parents=True, exist_ok=True)
        seen_requests = []

        class MockMagpieHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                seen_requests.append((self.path, body))
                model_req = body["model"]
                if model_req.endswith("/glm-5.4"):
                    # Simulate runaway reasoning (>20,000 chars) without emitting text content
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.end_headers()
                    chunk = json.dumps(
                        {
                            "id": "resp-runaway-1",
                            "choices": [
                                {"delta": {"reasoning_content": "R" * 22000}}
                            ],
                        }
                    )
                    try:
                        self.wfile.write(f"data: {chunk}\n\n".encode("utf-8"))
                        self.wfile.flush()
                    except OSError:
                        pass
                    return

                if model_req == "rate-limited/qwen4-max":
                    self.send_response(429)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(
                        b'{"error":{"message":"APIProviderQuotaExhaustedError: bearer secret123 quota"}}'
                    )
                    return

                # Healthy cross-family model streams brief reasoning + valid JSON content
                resp_id = f"resp-kimi-{len(seen_requests)}"
                with ledger.open("a", encoding="utf-8") as lf:
                    lf.write(
                        json.dumps(
                            {
                                "response_id": resp_id,
                                "status": 200,
                                "provider": "team-kimi",
                                "host": "api.kimi.com",
                                "served": "k3.1-pro",
                                "req": "team-kimi/k3.1-pro",
                            }
                        )
                        + "\n"
                    )
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                frames = [
                    {
                        "id": resp_id,
                        "choices": [{"delta": {"reasoning_content": "brief check"}}],
                    },
                    {
                        "id": resp_id,
                        "choices": [
                            {
                                "delta": {"content": '{"edits":[]}'},
                                "finish_reason": "stop",
                            }
                        ],
                    },
                ]
                for fr in frames:
                    self.wfile.write(f"data: {json.dumps(fr)}\n\n".encode("utf-8"))
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), MockMagpieHandler)
        port = srv.server_address[1]
        thr = threading.Thread(target=srv.serve_forever, daemon=True)
        thr.start()
        self.addCleanup(srv.shutdown)
        self.addCleanup(srv.server_close)

        kimi_cfg = self.root / ".kimi-code/config.toml"
        kimi_cfg.parent.mkdir(parents=True, exist_ok=True)
        kimi_cfg.write_text(
            f'[providers.magpie]\nbase_url = "http://127.0.0.1:{port}/v1"\napi_key = "local-test-key"\n'
            '[models."magpie/corp-glm/glm-5.4"]\nprovider = "magpie"\nmodel = "corp-glm/glm-5.4"\n'
            '[models."magpie/sub-glm/glm-5.4"]\nprovider = "magpie"\nmodel = "sub-glm/glm-5.4"\n'
            '[models."magpie/rate-limited/qwen4-max"]\nprovider = "magpie"\nmodel = "rate-limited/qwen4-max"\n'
            '[models."magpie/team-kimi/k3.1-pro"]\nprovider = "magpie"\nmodel = "team-kimi/k3.1-pro"\n'
        )
        magpie_cfg = self.root / ".config/magpie/providers.json"
        magpie_cfg.write_text(
            json.dumps(
                {
                    "providers": [
                        {
                            "id": "corp-glm",
                            "chat": "https://open.bigmodel.cn/api/coding/paas/v4",
                            "models": ["glm-5.4"],
                        },
                        {
                            "id": "sub-glm",
                            "chat": "https://open.bigmodel.cn/api/coding/paas/v4",
                            "models": ["glm-5.4"],
                        },
                        {
                            "id": "team-kimi",
                            "chat": "https://api.kimi.com/coding/v1",
                            "models": ["k3.1-pro"],
                        },
                        {
                            "id": "rate-limited",
                            "chat": "https://proxy.example.com/v1",
                            "models": ["qwen4-max"],
                        },
                    ]
                }
            )
        )

        live_file = self.root / "live.json"
        with (
            patch.object(Path, "home", return_value=self.root),
            patch.dict(
                os.environ,
                {
                    "HIS_DELIVER_MAX_THINKING_CHARS": "20000",
                    "HIS_DELIVER_TIMEOUT_COOLDOWN": "1200",
                },
            ),
        ):
            # Round 1: corp-glm hits runaway thinking -> aborts early, cools down BOTH glm routes,
            # skips alt-glm, and succeeds on team-kimi via direct Magpie SSE!
            reply1, rec1 = models.invoke(
                "engineer", "Implement task", {"k": "v"}, live_path=live_file
            )
            self.assertEqual(reply1, {"edits": []})
            self.assertEqual(rec1["provider"], "team-kimi")
            self.assertEqual(rec1["transport"], "magpie-sse")
            self.assertEqual(rec1["receipt_mode"], "magpie-ledger")
            self.assertTrue(rec1["fallback"])
            self.assertEqual(
                [req_body["model"] for _, req_body in seen_requests],
                ["corp-glm/glm-5.4", "team-kimi/k3.1-pro"],
            )
            # Clean system/user split verified
            sent_msgs = seen_requests[0][1]["messages"]
            self.assertEqual([m["role"] for m in sent_msgs], ["system", "user"])
            self.assertNotIn("INPUT JSON", sent_msgs[0]["content"])
            self.assertIn("INPUT JSON", sent_msgs[1]["content"])

            # Both corp-glm and sibling sub-glm are now in cooldown!
            cds = models.active_cooldowns()
            self.assertIn("magpie/corp-glm/glm-5.4", cds)
            self.assertIn("magpie/sub-glm/glm-5.4", cds)

            # Round 2: subsequent round goes STRAIGHT to team-kimi with ZERO wasted time on GLM!
            seen_requests.clear()
            reply2, rec2 = models.invoke("engineer", "Implement task 2", {"k": "v2"})
            self.assertEqual(reply2, {"edits": []})
            self.assertEqual(
                [req_body["model"] for _, req_body in seen_requests],
                ["team-kimi/k3.1-pro"],
            )

            # Verify HTTP 429 redacts secrets and records cooldown
            models.clear_cooldown()
            with patch.dict(
                os.environ,
                {
                    "HIS_DELIVER_ENGINEER_ROUTES": "magpie/rate-limited/qwen4-max,magpie/team-kimi/k3.1-pro"
                },
            ):
                _, rec3 = models.invoke("engineer", "Implement task 3", {"k": "v3"})
                self.assertEqual(rec3["provider"], "team-kimi")
                self.assertNotIn("secret123", rec3["attempted"][0]["reason"])
                self.assertIn("magpie/rate-limited/qwen4-max", models.active_cooldowns())

        # Verify new-file diff compaction in implement vs full diff in review
        plan = copy.deepcopy(self.plan)
        plan["repos"]["app"]["files"] = ["entry.py", "added.py"]
        plan["repos"]["app"]["write"] = ["entry.py", "added.py"]
        ws.checkout(self.run, plan, {"app": self.base})
        heads = ws.edit(
            self.run,
            plan,
            [
                {"file": "app/entry.py", "old": "value=1", "new": "value=2"},
                {"file": "app/added.py", "old": None, "new": "x = 42\n" * 50},
            ],
        )
        compact = ws.differences(self.run, plan, heads, compact_new_files=True)["app"]
        full = ws.differences(self.run, plan, heads, compact_new_files=False)["app"]
        self.assertIn("# new file added.py: full content already provided", compact)
        self.assertNotIn("+x = 42", compact)
        self.assertIn("+value=2", compact)
        self.assertIn("+x = 42", full)

    def test_scope_alignment_guard_and_scoped_batch_dispatch(self):
        # Multi-repo snapshot mentions 3 HIS repos plus 1 repo inside "不做边界"
        repo_a = self.root / "df-web-guahaosf"
        repo_a.mkdir()
        ws.git(repo_a, "init", "-q")
        (repo_a / "group.js").write_text("module.exports = 1;\n")
        ws.git(repo_a, "add", "group.js")
        ws.git(
            repo_a,
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@localhost",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "base",
        )
        base_a = ws.git(repo_a, "rev-parse", "HEAD").strip()

        full_snap = self.run.parent / "full-snapshot.md"
        full_snap.write_text(
            "# DFHIS-99999 脱敏需求快照\n\n"
            "- 代码定位与约束：\n"
            "  1. df-web-menzhenysz：医生站整方同步。\n"
            "  2. df-web-guahaosf：收费端检测同处方跨分组冲突。\n"
            "  3. df-mic-lc-menzhen：后端保存前底线强校验。\n"
            "- 不做边界：\n"
            "  - 不修改共享 df-his-api 契约。\n"
        )
        d.prepare(self.db, self.run, full_snap)
        st = d.load(self.db)

        single_plan = {
            "repos": {
                "df-web-guahaosf": {
                    "path": str(repo_a),
                    "base": base_a,
                    "files": ["group.js"],
                    "write": ["group.js"],
                }
            },
            "checks": [
                {
                    "id": "g-check",
                    "repo": "df-web-guahaosf",
                    "argv": [
                        sys.executable,
                        "-c",
                        "assert '2' in open('group.js').read()",
                    ],
                }
            ],
            "acceptance": [
                {
                    "source": "工单第2条",
                    "entry": "收费分组",
                    "given": "同处方跨分组",
                    "action": "点击收费",
                    "expected": "返回2",
                    "counterexample": "仍返回1",
                    "checks": ["g-check"],
                }
            ],
        }

        # 1) Submitting a single-repo plan against a 3-repo snapshot without scope MUST be rejected,
        #    and df-his-api in 不做边界 must NOT be flagged.
        with self.assertRaises(ValueError) as ctx:
            d.submit(self.db, single_plan, st["version"], st["revision"])
        err = str(ctx.exception)
        self.assertIn("df-web-menzhenysz", err)
        self.assertIn("df-mic-lc-menzhen", err)
        self.assertNotIn("df-his-api", err)

        # 2) Partial out_of_scope_repos still rejected
        partial_scoped = copy.deepcopy(single_plan)
        partial_scoped["scope"] = {
            "mode": "scoped_batch",
            "stage": "guahaosf",
            "in_scope_repos": ["df-web-guahaosf"],
            "out_of_scope_repos": ["df-web-menzhenysz"],
        }
        with self.assertRaisesRegex(ValueError, "df-mic-lc-menzhen"):
            d.submit(self.db, partial_scoped, st["version"], st["revision"])

        # 3) Complete scoped_batch declaration passes, injects scope into implement/risk/r1/r2,
        #    and uses RISK_SCOPED instruction.
        scoped_plan = copy.deepcopy(single_plan)
        scoped_plan["scope"] = {
            "mode": "scoped_batch",
            "stage": "guahaosf",
            "summary": "仅处理收费端拦截",
            "in_scope_repos": ["df-web-guahaosf"],
            "out_of_scope_repos": ["df-web-menzhenysz", "df-mic-lc-menzhen"],
        }
        d.submit(self.db, scoped_plan, st["version"], st["revision"])

        seen_phases = []

        def scoped_worker(role, instruction, material):
            seen_phases.append((role, instruction, "scope" in material))
            if role == "engineer":
                self.assertIn("Never return revise merely because original mentions other repositories", instruction)
                self.assertEqual(material["scope"]["stage"], "guahaosf")
                return {
                    "edits": [
                        {
                            "file": "df-web-guahaosf/group.js",
                            "old": "module.exports = 1;",
                            "new": "module.exports = 2;",
                        }
                    ]
                }, {"model": "fixture"}
            if instruction == d.RISK_SCOPED:
                self.assertEqual(set(material), {"original", "scope"})
                return {"risk": "scoped risk"}, {"model": "fixture"}
            self.assertIn("do not flag out_of_scope_repos as missing", instruction)
            self.assertEqual(material["scope"]["out_of_scope_repos"], ["df-web-menzhenysz", "df-mic-lc-menzhen"])
            return {
                "verdict": "pass",
                "findings": [],
                "rationale": "scoped ok",
                "check": "g-check",
            }, {"model": "fixture"}

        d.work(self.run, scoped_worker)
        final = d.status(self.db)
        self.assertEqual(final["stage"], "ready")
        self.assertEqual(final["scope"]["mode"], "scoped_batch")
        self.assertEqual(len(seen_phases), 4)
        self.assertTrue(all(has_scope for _, _, has_scope in seen_phases))

    def test_multi_stage_bundle_isolated_runs_and_summary(self):
        import bundle

        def make_repo(name, filename, content):
            rp = self.root / name
            rp.mkdir()
            ws.git(rp, "init", "-q")
            (rp / filename).write_text(content)
            ws.git(rp, "add", filename)
            ws.git(
                rp,
                "-c",
                "user.name=T",
                "-c",
                "user.email=t@localhost",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-qm",
                "init",
            )
            return rp

        r_front = make_repo("df-web-guahaosf", "front.py", "FRONT = 1\n")
        r_back = make_repo("df-mic-lc-menzhen", "back.py", "BACK = 1\n")

        issue_dir = self.root / "DFHIS-88888"
        issue_dir.mkdir()
        spec = {
            "title": "多仓分阶段交付验证",
            "work_type": "偏差修复",
            "intent": "前后端分离交付互不干扰",
            "summary": ["现象1：跨仓修改易超时"],
            "root_cause": [
                "df-web-guahaosf：前端 front.py 需返回 2",
                "df-mic-lc-menzhen：后端 back.py 需返回 2",
            ],
            "six_views": {"rule": "前后端统一校验"},
            "auto_split_by_repo": True,
            "repos": {
                "df-web-guahaosf": {
                    "path": str(r_front),
                    "base": "HEAD",
                    "files": ["front.py"],
                    "write": ["front.py"],
                    "notes": ["仅修改 front.py 使 FRONT = 2"],
                },
                "df-mic-lc-menzhen": {
                    "path": str(r_back),
                    "base": "HEAD",
                    "files": ["back.py"],
                    "write": ["back.py"],
                    "notes": ["仅修改 back.py 使 BACK = 2"],
                },
            },
            "checks": [
                {
                    "id": "front-ok",
                    "repo": "df-web-guahaosf",
                    "argv": [sys.executable, "-c", "import front; assert front.FRONT == 2"],
                },
                {
                    "id": "back-ok",
                    "repo": "df-mic-lc-menzhen",
                    "argv": [sys.executable, "-c", "import back; assert back.BACK == 2"],
                },
            ],
            "acceptance": [
                {
                    "source": "工单第1条",
                    "entry": "收费拦截",
                    "given": "初始态",
                    "action": "读取 FRONT",
                    "expected": "2",
                    "counterexample": "1",
                    "checks": ["front-ok"],
                },
                {
                    "source": "工单第2条",
                    "entry": "保存校验",
                    "given": "初始态",
                    "action": "读取 BACK",
                    "expected": "2",
                    "counterexample": "1",
                    "checks": ["back-ok"],
                },
            ],
        }

        rendered = bundle.render_bundle("DFHIS-88888", issue_dir, spec, write=True)
        self.assertEqual(set(rendered["stages"]), {"df-web-guahaosf", "df-mic-lc-menzhen"})
        front_snap = Path(rendered["stages"]["df-web-guahaosf"]["snapshot"]).read_text()
        self.assertIn("df-web-guahaosf", front_snap)
        self.assertNotIn("df-mic-lc-menzhen", front_snap)

        # Run each stage in its own isolated his-deliver/stages/<stage_id> directory
        for stage_id, file_key, old_s, new_s, chk_id in (
            ("df-web-guahaosf", "df-web-guahaosf/front.py", "FRONT = 1", "FRONT = 2", "front-ok"),
            ("df-mic-lc-menzhen", "df-mic-lc-menzhen/back.py", "BACK = 1", "BACK = 2", "back-ok"),
        ):
            srun = d.run_dir_for(issue_dir, stage_id)
            srun.mkdir(parents=True)
            sdb = d.connect(srun)
            self.addCleanup(sdb.close)
            d.start_from_spec(sdb, srun, spec, stage_id=stage_id)

            def make_worker(fk, os_, ns_, cid):
                def _w(role, instruction, material):
                    if role == "engineer":
                        return {"edits": [{"file": fk, "old": os_, "new": ns_}]}, {"model": "m-eng", "elapsed_sec": 12.5}
                    if instruction in (d.RISK, d.RISK_SCOPED):
                        return {"risk": "r"}, {"model": "m-rev", "elapsed_sec": 5.0}
                    return {
                        "verdict": "pass",
                        "findings": [],
                        "rationale": "ok",
                        "check": cid,
                    }, {"model": "m-rev", "elapsed_sec": 7.5}
                return _w

            d.work(srun, make_worker(file_key, old_s, new_s, chk_id))
            st = d.status(sdb)
            self.assertEqual(st["stage"], "ready")
            self.assertEqual(st["stage_id"], stage_id)

        summary = d.summarize_issue(issue_dir)
        self.assertTrue(summary["all_ready"])
        self.assertEqual(summary["stage_count"], 2)
        self.assertEqual(set(summary["merged_heads"]), {"df-web-guahaosf", "df-mic-lc-menzhen"})
        self.assertEqual(summary["repo_conflicts"], {})
        self.assertEqual(summary["total_model_timings"]["m-eng"]["calls"], 2)
        self.assertEqual(summary["total_model_timings"]["m-eng"]["elapsed_sec"], 25.0)

        # Verify large multi-repo plan advisory warning
        big_plan = {
            "repos": {
                "r1": {"write": ["a", "b", "c", "d"]},
                "r2": {"write": ["e", "f", "g"]},
            }
        }
        self.assertTrue(ws.scope_warnings(big_plan))

    def test_reasoning_sample_dumped_on_thinking_timeout(self):
        import http.server
        import os
        import threading

        ledger = self.root / ".config/magpie/usage.jsonl"
        ledger.parent.mkdir(parents=True, exist_ok=True)

        class SampleHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                if body["model"].endswith("/glm-5.4"):
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.end_headers()
                    head_chunk = "HEAD_CONFLICT_CHECK: should I return revise or edits? " + ("X" * 11000)
                    tail_chunk = ("Y" * 11000) + " TAIL_STUCK_LOOP: still weighing writable vs original."
                    for txt in (head_chunk, tail_chunk):
                        fr = {"id": "resp-sample-1", "choices": [{"delta": {"reasoning_content": txt}}]}
                        try:
                            self.wfile.write(f"data: {json.dumps(fr)}\n\n".encode("utf-8"))
                            self.wfile.flush()
                        except OSError:
                            return
                    return
                resp_id = "resp-ok-kimi"
                with ledger.open("a", encoding="utf-8") as lf:
                    lf.write(
                        json.dumps(
                            {
                                "response_id": resp_id,
                                "status": 200,
                                "provider": "team-kimi",
                                "host": "api.kimi.com",
                                "served": "k3.1-pro",
                                "req": "team-kimi/k3.1-pro",
                            }
                        )
                        + "\n"
                    )
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                fr = {
                    "id": resp_id,
                    "choices": [{"delta": {"content": '{"edits":[]}'}, "finish_reason": "stop"}],
                }
                self.wfile.write(f"data: {json.dumps(fr)}\n\ndata: [DONE]\n\n".encode("utf-8"))
                self.wfile.flush()

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), SampleHandler)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        self.addCleanup(srv.server_close)

        kimi_cfg = self.root / ".kimi-code/config.toml"
        kimi_cfg.parent.mkdir(parents=True, exist_ok=True)
        kimi_cfg.write_text(
            f'[providers.magpie]\nbase_url = "http://127.0.0.1:{port}/v1"\napi_key = "local-key"\n'
            '[models."magpie/corp-glm/glm-5.4"]\nprovider = "magpie"\nmodel = "corp-glm/glm-5.4"\n'
            '[models."magpie/team-kimi/k3.1-pro"]\nprovider = "magpie"\nmodel = "team-kimi/k3.1-pro"\n'
        )
        magpie_cfg = self.root / ".config/magpie/providers.json"
        magpie_cfg.write_text(
            json.dumps(
                {
                    "providers": [
                        {"id": "corp-glm", "chat": "https://open.bigmodel.cn/api/coding/paas/v4", "models": ["glm-5.4"]},
                        {"id": "team-kimi", "chat": "https://api.kimi.com/coding/v1", "models": ["k3.1-pro"]},
                    ]
                }
            )
        )

        dispatch_dir = self.root / "dispatch-sample"
        dispatch_dir.mkdir()
        live_file = dispatch_dir / "live.json"
        with (
            patch.object(Path, "home", return_value=self.root),
            patch.dict(os.environ, {"HIS_DELIVER_MAX_THINKING_CHARS": "20000"}),
        ):
            reply, rec = models.invoke("engineer", "Implement", {"k": 1}, live_path=live_file)
        self.assertEqual(reply, {"edits": []})
        self.assertEqual(rec["provider"], "team-kimi")
        sample_file = dispatch_dir / "reasoning-sample-magpie_corp-glm_glm-5.4.txt"
        self.assertTrue(sample_file.is_file())
        sample_text = sample_file.read_text(encoding="utf-8")
        self.assertIn("HEAD_CONFLICT_CHECK", sample_text)
        self.assertIn("TAIL_STUCK_LOOP", sample_text)
        self.assertIn("reasoning_chars:", sample_text)

    def test_failure_log_excerpt_preserves_early_errors_and_small_logs(self):
        # 1) Small failure log (<= 8000B) returned in full instead of clipped to 2500B tail
        small_log = self.root / "small-fail.log"
        small_body = "EARLY_COMPILE_ERROR: Foo.java:42: error: cannot find symbol\n" + ("note: deprecation\n" * 200)
        small_log.write_text(small_body, encoding="utf-8")
        self.assertGreater(small_log.stat().st_size, 2500)
        self.assertLess(small_log.stat().st_size, 8000)
        self.assertEqual(ws.extract_log_excerpt(small_log, 1), small_body)
        # Success log stays compact at 2500B tail
        self.assertLessEqual(len(ws.extract_log_excerpt(small_log, 0).encode("utf-8")), 2500)

        # 2) Large TAP log (> 20KB) with failure early and passing tests at the end
        tap_lines = [
            "ok 1 - boot",
            "not ok 2 - readEvents returns WORKBENCH_BFF_BUSINESS_ERROR",
            "  ---",
            "  AssertionError [ERR_ASSERTION]: expected 'A' to equal 'B'",
            "  ...",
        ]
        for i in range(3, 400):
            tap_lines.append(f"ok {i} - passing test item number {i} with padding text here")
        tap_lines.extend(["1..399", "# pass 398", "# fail 1"])
        big_log = self.root / "big-tap.log"
        big_log.write_text("\n".join(tap_lines) + "\n", encoding="utf-8")
        excerpt = ws.extract_log_excerpt(big_log, 1, max_chars=4000)
        self.assertIn("not ok 2 - readEvents returns WORKBENCH_BFF_BUSINESS_ERROR", excerpt)
        self.assertIn("AssertionError [ERR_ASSERTION]", excerpt)
        self.assertIn("# fail 1", excerpt)
        self.assertLessEqual(len(excerpt), 4300)

        # 3) Large failure log with no known anchor falls back to head + tail
        plain_log = self.root / "plain-fail.log"
        plain_log.write_text("HEAD_MARKER_123\n" + ("noise line\n" * 1500) + "TAIL_MARKER_999\n")
        plain_excerpt = ws.extract_log_excerpt(plain_log, 1, max_chars=3000)
        self.assertIn("HEAD_MARKER_123", plain_excerpt)
        self.assertIn("TAIL_MARKER_999", plain_excerpt)

    def test_verify_fail_fast_skips_later_checks_but_keeps_always_run(self):
        import os

        marker = self.root / "slow-ran"
        always_marker = self.root / "always-ran"
        plan = copy.deepcopy(self.plan)
        plan["checks"] = [
            {"id": "fast-fail", "repo": "app", "argv": [sys.executable, "-c", "import sys; print('boom'); sys.exit(1)"]},
            {"id": "slow-all", "repo": "app", "argv": [sys.executable, "-c", f"print({str(marker)!r})"]},
        ]
        plan["acceptance"][0]["checks"] = ["fast-fail", "slow-all"]
        ws.checkout(self.run, plan, {"app": self.base})
        checks_with_gate = plan["checks"] + [
            {"id": "sql-gate", "repo": "app", "argv": [sys.executable, "-c", f"print({str(always_marker)!r})"], "always_run": True}
        ]
        rows = ws.verify(self.run, plan, {"app": self.base}, checks_with_gate, fail_fast=True)
        self.assertEqual([r["check"] for r in rows], ["fast-fail", "sql-gate"])
        with patch.dict(os.environ, {"HIS_DELIVER_VERIFY_FAIL_FAST": "0"}):
            rows_all = ws.verify(self.run, plan, {"app": self.base}, checks_with_gate)
        self.assertEqual([r["check"] for r in rows_all], ["fast-fail", "slow-all", "sql-gate"])

        # deliver.advance reports skipped check IDs in feedback
        self.plan = plan
        self.submit()
        st = d.load(self.db)
        st["stage"] = "verify"
        d.advance(self.run, st, self.worker)
        self.assertEqual(st["stage"], "implement")
        self.assertTrue(any("slow-all" in fb and "fail-fast" in fb for fb in st["feedback"]))

    def test_ratelimit_short_cooldown_and_fixed_model_no_global_timeout_poison(self):
        import http.server
        import os
        import threading

        now = 1796710000.0
        # 1302 burst rate limit -> short 45s cooldown; quota exhaustion -> 600s cooldown
        burst_until = models.parse_cooldown_until(
            "acct1: 您的账户已达到速率限制，请您控制请求频率 (HTTP 429, 1302)", now=now
        )
        self.assertAlmostEqual(burst_until, now + 45.0, places=0)
        quota_until = models.parse_cooldown_until(
            "APIProviderQuotaExhaustedError (429): quota exceeded", now=now
        )
        self.assertAlmostEqual(quota_until, now + 600.0, places=0)

        ledger = self.root / ".config/magpie/usage.jsonl"
        ledger.parent.mkdir(parents=True, exist_ok=True)
        seen_bodies = []

        class FixedModelHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                seen_bodies.append(body)
                mdl = body["model"]
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                if mdl.startswith("acct1/"):
                    fr = {"id": "r-len", "choices": [{"delta": {"reasoning_content": "T" * 100}, "finish_reason": "length"}]}
                    self.wfile.write(f"data: {json.dumps(fr)}\n\ndata: [DONE]\n\n".encode())
                    self.wfile.flush()
                    return
                if mdl.startswith("acct2/"):
                    # Because acct1 ended with finish=length, acct2 must NOT be early-cut at 20000 chars
                    fr1 = {"id": "r-ok", "choices": [{"delta": {"reasoning_content": "R" * 22000}}]}
                    fr2 = {"id": "r-ok", "choices": [{"delta": {"content": '{"edits":[]}'}, "finish_reason": "stop"}]}
                    with ledger.open("a", encoding="utf-8") as lf:
                        lf.write(json.dumps({
                            "response_id": "r-ok", "status": 200,
                            "provider": "acct2", "host": "open.bigmodel.cn",
                            "served": "glm-5.4", "req": "acct2/glm-5.4",
                        }) + "\n")
                    self.wfile.write(f"data: {json.dumps(fr1)}\n\ndata: {json.dumps(fr2)}\n\ndata: [DONE]\n\n".encode())
                    self.wfile.flush()
                    return

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FixedModelHandler)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        self.addCleanup(srv.server_close)

        kimi_cfg = self.root / ".kimi-code/config.toml"
        kimi_cfg.parent.mkdir(parents=True, exist_ok=True)
        kimi_cfg.write_text(
            f'[providers.magpie]\nbase_url = "http://127.0.0.1:{port}/v1"\napi_key = "k"\n'
            '[models."magpie/acct1/glm-5.4"]\nprovider = "magpie"\nmodel = "acct1/glm-5.4"\n'
            '[models."magpie/acct2/glm-5.4"]\nprovider = "magpie"\nmodel = "acct2/glm-5.4"\n'
            '[models."magpie/acct3/glm-5.4"]\nprovider = "magpie"\nmodel = "acct3/glm-5.4"\n'
        )
        (self.root / ".config/magpie/providers.json").write_text(json.dumps({
            "providers": [
                {"id": "acct1", "chat": "https://open.bigmodel.cn/api/coding/paas/v4", "models": ["glm-5.4"]},
                {"id": "acct2", "chat": "https://open.bigmodel.cn/api/coding/paas/v4", "models": ["glm-5.4"]},
                {"id": "acct3", "chat": "https://open.bigmodel.cn/api/coding/paas/v4", "models": ["glm-5.4"]},
            ]
        }))
        with (
            patch.object(Path, "home", return_value=self.root),
            patch.dict(os.environ, {
                "HIS_DELIVER_MAX_THINKING_CHARS": "20000",
                "HIS_DELIVER_ENGINEER_MAX_TOKENS": "16384",
            }),
        ):
            reply, rec = models.invoke(
                "engineer", "edit", {"a": 1}, required_model="glm-5.4", reasoning_effort="medium"
            )
            self.assertEqual(reply, {"edits": []})
            self.assertEqual(rec["provider"], "acct2")
            # Fixed-model finish=length must NOT poison global cooldowns.json
            self.assertEqual(models.active_cooldowns(), {})
            self.assertEqual(seen_bodies[0].get("reasoning_effort"), "medium")
            self.assertEqual(seen_bodies[0].get("max_tokens"), 16384)

            # Fixed-model retries all 3 same-model accounts before blocking (default max_timeout_retries=2)
            three_err = models._RouteFailoverError("thinking", 0.0, timed_out=True, cooldown_family=True)
            with patch.object(models, "_invoke_once", side_effect=[three_err, three_err, ({"edits": []}, {"model": "glm-5.4", "responses": ["x"], "receipt_mode": "magpie-ledger"})]) as send:
                _, rec3 = models.invoke("engineer", "edit", {}, required_model="glm-5.4")
            self.assertEqual(send.call_count, 3)
            self.assertEqual(len(rec3["attempted"]), 2)

    def test_health_routing_and_provider_slot_work_stealing(self):
        import datetime

        kimi_cfg = self.root / ".kimi-code/config.toml"
        kimi_cfg.parent.mkdir(parents=True, exist_ok=True)
        kimi_cfg.write_text(
            '[providers.magpie]\nbase_url = "http://127.0.0.1:3425"\n'
            '[models."magpie/zhipu/glm-5.4"]\nprovider = "magpie"\nmodel = "zhipu/glm-5.4"\n'
            '[models."magpie/fastp/glm-5.4"]\nprovider = "magpie"\nmodel = "fastp/glm-5.4"\n'
            '[models."magpie/kimi-code-cn/k3.1-pro"]\nprovider = "magpie"\nmodel = "kimi-code-cn/k3.1-pro"\n'
        )
        magpie_dir = self.root / ".config/magpie"
        magpie_dir.mkdir(parents=True, exist_ok=True)
        (magpie_dir / "providers.json").write_text(json.dumps({
            "providers": [
                {"id": "zhipu", "chat": "https://open.bigmodel.cn/api/coding/paas/v4", "models": ["glm-5.4"]},
                {"id": "fastp", "chat": "https://open.bigmodel.cn/api/coding/paas/v4", "models": ["glm-5.4"]},
                {"id": "kimi-code-cn", "chat": "https://api.kimi.com/coding/v1", "models": ["k3.1-pro"]},
            ]
        }))
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        rows = [
            # zhipu: 1/4 ok (25%)
            {"t": now_iso, "agent": "his-deliver", "provider": "zhipu", "model": "glm-5.4", "status": 200, "stop": "stop", "ms": 340000},
            {"t": now_iso, "agent": "his-deliver", "provider": "zhipu", "model": "glm-5.4", "status": 499, "ms": 300000},
            {"t": now_iso, "agent": "his-deliver", "provider": "zhipu", "model": "glm-5.4", "status": 499, "ms": 300000},
            {"t": now_iso, "agent": "his-deliver", "provider": "zhipu", "model": "glm-5.4", "status": 429, "ms": 500},
            # fastp: 4/4 ok (100%), plus ignored handed_on 403
            {"t": now_iso, "agent": "his-deliver", "provider": "fastp", "model": "glm-5.4", "status": 403, "handed_on": True, "ms": 200},
            {"t": now_iso, "agent": "his-deliver", "provider": "fastp", "model": "glm-5.4", "status": 200, "stop": "stop", "ms": 150000},
            {"t": now_iso, "agent": "his-deliver", "provider": "fastp", "model": "glm-5.4", "status": 200, "stop": "stop", "ms": 160000},
            {"t": now_iso, "agent": "his-deliver", "provider": "fastp", "model": "glm-5.4", "status": 200, "stop": "stop", "ms": 170000},
            {"t": now_iso, "agent": "his-deliver", "provider": "fastp", "model": "glm-5.4", "status": 200, "stop": "stop", "ms": 180000},
        ]
        (magpie_dir / "usage.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n")

        with patch.object(Path, "home", return_value=self.root):
            ranked = [models.route_alias(r) for r in models.available_routes("engineer")]
            self.assertEqual(ranked[:2], ["magpie/fastp/glm-5.4", "magpie/zhipu/glm-5.4"])
            self.assertEqual(ranked[2], "magpie/kimi-code-cn/k3.1-pro")
            # Hold fastp's concurrency slot -> work-stealing picks idle zhipu immediately
            held, ok = models._try_acquire_provider_slot("engineer", "fastp")
            self.assertTrue(ok)
            try:
                picked = []

                def fake_once(role, route, brief_text, ledger, timeout_sec):
                    picked.append(models.route_alias(route))
                    return {"edits": []}, {"model": route[1], "provider": route[0], "receipt_mode": "magpie-ledger", "responses": ["r1"]}

                with (
                    patch.object(models, "check_gateway", return_value="127.0.0.1:3425"),
                    patch.object(models, "_invoke_once", side_effect=fake_once),
                ):
                    models.invoke("engineer", "edit", {}, required_model="glm-5.4")
                self.assertEqual(picked, ["magpie/zhipu/glm-5.4"])
            finally:
                models._release_provider_slot(held)

    def test_light_review_mode_skips_risk_and_r2_with_strict_receipts(self):
        required = {"engineer": "glm-5.4", "reviewer": "k3.1-pro"}
        cfg = self.root / ".agents/his-deliver.json"
        cfg.parent.mkdir(exist_ok=True)
        cfg.write_text(json.dumps({"required_models": required}))
        plan = copy.deepcopy(self.plan)
        plan["review_mode"] = "light"
        plan["reasoning_effort"] = {"engineer": "medium", "reviewer": "high"}
        self.plan = plan
        with self.db:
            self.db.execute("DELETE FROM state")
        d.start(self.db, self.run, self.source, self.plan)
        seen = []

        def light_worker(role, instruction, material):
            seen.append(instruction.split()[0])
            reply, _ = self.worker(role, instruction, material)
            return reply, {
                "model": required[role],
                "receipt_mode": "magpie-ledger",
                "responses": [f"id-{len(seen)}"],
                "elapsed_sec": 2.0,
            }

        d.work(self.run, light_worker)
        st = d.status(self.db)
        self.assertEqual(st["stage"], "ready")
        self.assertEqual(st["review_mode"], "light")
        self.assertEqual(seen, ["Implement", "R1"])
        rep = json.loads(Path(st["report"]).read_text())
        self.assertEqual(rep["review_mode"], "light")
        self.assertEqual(rep["model_timings"]["k3.1-pro"]["calls"], 1)

        bad_plan = copy.deepcopy(self.plan)
        bad_plan["review_mode"] = "none"
        with self.assertRaisesRegex(ValueError, "review_mode"):
            ws.validate(bad_plan)

    def test_missing_edits_key_recovers_via_feedback_and_queued_picks_uncooled_route(self):
        # 1) Missing 'edits' key in engineer JSON recovers via feedback instead of KeyError blocked
        self.submit()
        calls = [0]

        def missing_then_ok(role, instruction, material):
            if role == "engineer":
                calls[0] += 1
                if calls[0] == 1:
                    return {"note": "forgot edits key"}, {"model": "fixture"}
                self.assertTrue(any("edits 必须为数组" in fb for fb in material.get("feedback", [])))
            return self.worker(role, instruction, material)

        d.work(self.run, missing_then_ok)
        self.assertEqual(d.status(self.db)["stage"], "ready")
        self.assertEqual(calls[0], 2)

        # 2) While waiting on a busy slot, a newly uncooled candidate is picked immediately
        r1 = ("prov1", "glm-5.4", "https://open.bigmodel.cn/api/coding/paas/v4")
        r2 = ("prov2", "glm-5.4", "https://open.bigmodel.cn/api/coding/paas/v4")
        with patch.object(Path, "home", return_value=self.root):
            models.clear_cooldown()
            models.record_cooldown(models.route_alias(r2), models.time.time() + 600, "old cd")
            held, ok = models._try_acquire_provider_slot("engineer", "prov1")
            self.assertTrue(ok)
            try:
                picked = []

                def clear_on_sleep(_sec):
                    models.clear_cooldown(models.route_alias(r2))

                def fake_once(role, route, brief_text, ledger, timeout_sec):
                    picked.append(models.route_alias(route))
                    return {"edits": []}, {
                        "model": "glm-5.4",
                        "provider": route[0],
                        "receipt_mode": "magpie-ledger",
                        "responses": ["r-uncooled"],
                    }

                with (
                    patch.object(models, "available_routes", return_value=[r1, r2]),
                    patch.object(models, "check_gateway", return_value="127.0.0.1:3425"),
                    patch.object(models, "_invoke_once", side_effect=fake_once),
                    patch.object(models.time, "sleep", side_effect=clear_on_sleep),
                ):
                    models.invoke("engineer", "edit", {}, required_model="glm-5.4")
                self.assertEqual(picked, [models.route_alias(r2)])
            finally:
                models._release_provider_slot(held)

    def test_sandbox_tools_read_search_edit_boundary_and_run_check(self):
        import sandbox_tools as st_mod

        repo = self.root / "input"
        (repo / "pkg").mkdir()
        (repo / "pkg/helper.py").write_text("TARGET_VAL = 2\n")
        (repo / "empty.py").write_text("")
        ws.git(repo, "add", "pkg/helper.py", "empty.py")
        ws.git(
            repo,
            "-c", "user.name=T", "-c", "user.email=t@localhost",
            "-c", "commit.gpgsign=false",
            "commit", "-qm", "add helper and empty",
        )
        base = ws.git(repo, "rev-parse", "HEAD").strip()
        plan = copy.deepcopy(self.plan)
        plan["repos"]["app"]["base"] = base
        plan["repos"]["app"]["files"] = ["entry.py", "empty.py"]
        plan["repos"]["app"]["write"] = ["entry.py", "empty.py"]
        ws.checkout(self.run, plan, {"app": base})

        with st_mod.AgentWorkspace(self.run, plan, {"app": base}) as aw:
            # 1) Can read repository file NOT listed in plan.files
            rf = json.loads(aw.execute_tool("read_file", {"file": "app/pkg/helper.py"}))
            self.assertTrue(rf["ok"])
            self.assertIn("TARGET_VAL = 2", rf["content"])
            self.assertFalse(rf["writable"])
            # Path traversal rejected
            bad_rf = json.loads(aw.execute_tool("read_file", {"file": "app/../requirement.md"}))
            self.assertFalse(bad_rf["ok"])

            # 2) search_code works with directory path_prefix and list_files returns tracked paths
            sc = json.loads(aw.execute_tool("search_code", {"repo": "app", "pattern": "TARGET_VAL", "path_prefix": "pkg"}))
            self.assertTrue(sc["ok"])
            self.assertEqual(sc["count"], 1)
            lf = json.loads(aw.execute_tool("list_files", {"repo": "app", "path_prefix": "pkg/"}))
            self.assertEqual(lf["files"], ["pkg/helper.py"])

            # 3) Write outside writable rejected; mismatch returns nearby hint
            deny = json.loads(aw.execute_tool("replace_in_file", {"file": "app/pkg/helper.py", "old": "2", "new": "3"}))
            self.assertFalse(deny["ok"])
            self.assertIn("超出授权", deny["error"])
            miss = json.loads(aw.execute_tool("replace_in_file", {"file": "app/entry.py", "old": "value=999", "new": "value=2"}))
            self.assertFalse(miss["ok"])
            self.assertIn("匹配 0 次", miss["error"])

            # 4) Valid edits including empty file replacement
            ok_rep = json.loads(aw.execute_tool("replace_in_file", {"file": "app/entry.py", "old": "value=1", "new": "value=2"}))
            self.assertTrue(ok_rep["ok"])
            ok_empty = json.loads(aw.execute_tool("write_file", {"file": "app/empty.py", "content": "# filled\n"}))
            self.assertTrue(ok_empty["ok"])

            # 5) First finish warns when edits are unverified; run_check rejects unknown id
            warn = json.loads(aw.execute_tool("finish", {"summary": "done"}, remaining_turns=5))
            self.assertFalse(warn["ok"])
            self.assertIn("run_check", warn["warning"])
            bad_chk = json.loads(aw.execute_tool("run_check", {"check_id": "nonexistent"}))
            self.assertFalse(bad_chk["ok"])
            good_chk = json.loads(aw.execute_tool("run_check", {"check_id": "behavior"}))
            self.assertTrue(good_chk["ok"])
            self.assertEqual(good_chk["exit_code"], 0)

            fin = json.loads(aw.execute_tool("finish", {"summary": "verified"}, remaining_turns=4))
            self.assertTrue(fin["ok"])
            edits = aw.export_edits()
            self.assertEqual(len(edits), 2)
            # Stray unauthorized edit detected on export
            (aw.work_root / "app/pkg/helper.py").write_text("TAMPERED\n")
            with self.assertRaisesRegex(ValueError, "未授权"):
                aw.export_edits()
            (aw.work_root / "app/pkg/helper.py").write_text("TARGET_VAL = 2\n")

        # Exported edits (including __REPLACE_ALL__ on empty.py) apply cleanly via workspace.edit
        new_heads = ws.edit(self.run, plan, edits)
        self.assertNotEqual(new_heads["app"], base)
        self.assertEqual((self.run / "code/app/entry.py").read_text(), "value=2\n")
        self.assertEqual((self.run / "code/app/empty.py").read_text(), "# filled\n")

    def test_magpie_sse_multi_turn_agent_loop_failover_and_ledger_receipts(self):
        import http.server
        import os
        import threading

        repo = self.root / "input"
        (repo / "const.py").write_text("EXPECTED = 2\n")
        ws.git(repo, "add", "const.py")
        ws.git(
            repo,
            "-c", "user.name=T", "-c", "user.email=t@localhost",
            "-c", "commit.gpgsign=false",
            "commit", "-qm", "add const",
        )
        base = ws.git(repo, "rev-parse", "HEAD").strip()
        plan = copy.deepcopy(self.plan)
        plan["repos"]["app"]["base"] = base
        ws.checkout(self.run, plan, {"app": base})

        ledger = self.root / ".config/magpie/usage.jsonl"
        ledger.parent.mkdir(parents=True, exist_ok=True)
        step = [0]
        seen_models = []

        def emit_sse(handler, resp_id, provider, tool_calls=None, finish="tool_calls", log_ledger=True):
            if log_ledger:
                with ledger.open("a", encoding="utf-8") as lf:
                    lf.write(json.dumps({
                        "response_id": resp_id,
                        "status": 200,
                        "provider": provider,
                        "host": "open.bigmodel.cn",
                        "served": "glm-5.4",
                        "req": f"{provider}/glm-5.4",
                    }) + "\n")
            handler.send_response(200)
            handler.send_header("Content-Type", "text/event-stream")
            handler.end_headers()
            for idx, (cid, fn_name, fn_args) in enumerate(tool_calls or []):
                mid = max(1, len(fn_args) // 2)
                fr1 = {"id": resp_id, "choices": [{"delta": {"tool_calls": [{"index": idx, "id": cid, "type": "function", "function": {"name": fn_name, "arguments": fn_args[:mid]}}]}}]}
                fr2 = {"id": resp_id, "choices": [{"delta": {"tool_calls": [{"index": idx, "function": {"arguments": fn_args[mid:]}}]}}]}
                handler.wfile.write(f"data: {json.dumps(fr1)}\n\ndata: {json.dumps(fr2)}\n\n".encode())
            fr_end = {"id": resp_id, "choices": [{"delta": {}, "finish_reason": finish}]}
            handler.wfile.write(f"data: {json.dumps(fr_end)}\n\ndata: [DONE]\n\n".encode())
            handler.wfile.flush()

        class AgentHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                prov = body["model"].split("/", 1)[0]
                seen_models.append(body["model"])
                step[0] += 1
                s_idx = step[0]
                if s_idx == 1:
                    # Turn 1 on acct1: read unlisted const.py
                    emit_sse(self, "ag-r1", prov, [("c1", "read_file", '{"file":"app/const.py"}')])
                elif s_idx == 2:
                    # Simulate burst 429 (1302) on acct1 -> must fail over to acct2 keeping history!
                    self.send_response(429)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write('{"error":{"message":"速率限制 (HTTP 429, 1302)"}}'.encode("utf-8"))
                elif s_idx == 3:
                    # Turn 2 on acct2: truncated length tool_call JSON -> must recover cleanly
                    emit_sse(self, "ag-r2-trunc", prov, [("c2x", "replace_in_file", '{"file":"app/entry.py","old":"unclosed')], finish="length")
                elif s_idx == 4:
                    # Turn 3 on acct2: apply exact edit
                    emit_sse(self, "ag-r3", prov, [("c3", "replace_in_file", '{"file":"app/entry.py","old":"value=1","new":"value=2"}')])
                elif s_idx == 5:
                    # Turn 4 on acct2: run_check
                    emit_sse(self, "ag-r4", prov, [("c4", "run_check", '{"check_id":"behavior"}')])
                else:
                    # Turn 5 on acct2: finish
                    emit_sse(self, "ag-r5", prov, [("c5", "finish", '{"summary":"updated to 2"}')])

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), AgentHandler)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        self.addCleanup(srv.server_close)

        kimi_cfg = self.root / ".kimi-code/config.toml"
        kimi_cfg.parent.mkdir(parents=True, exist_ok=True)
        kimi_cfg.write_text(
            f'[providers.magpie]\nbase_url = "http://127.0.0.1:{port}/v1"\napi_key = "k"\n'
            '[models."magpie/acct1/glm-5.4"]\nprovider = "magpie"\nmodel = "acct1/glm-5.4"\n'
            '[models."magpie/acct2/glm-5.4"]\nprovider = "magpie"\nmodel = "acct2/glm-5.4"\n'
        )
        (self.root / ".config/magpie/providers.json").write_text(json.dumps({
            "providers": [
                {"id": "acct1", "chat": "https://open.bigmodel.cn/api/coding/paas/v4", "models": ["glm-5.4"]},
                {"id": "acct2", "chat": "https://open.bigmodel.cn/api/coding/paas/v4", "models": ["glm-5.4"]},
            ]
        }))
        material = {
            "original": "set value to EXPECTED from const.py",
            "acceptance": plan["acceptance"],
            "writable": ["app/entry.py"],
            "files": {"app/entry.py": "value=1\n"},
            "checks": plan["checks"],
        }
        live_file = self.root / "agent-live.json"
        with (
            patch.object(Path, "home", return_value=self.root),
            patch.dict(os.environ, {"HIS_DELIVER_AGENT_TOOLS": "1"}),
        ):
            reply, rec = models.invoke(
                "engineer",
                d.EDIT,
                material,
                live_path=live_file,
                required_model="glm-5.4",
                agent_workspace={"run": str(self.run), "plan": plan, "heads": {"app": base}},
            )
        self.assertEqual(rec["transport"], "magpie-sse-agent")
        self.assertEqual(rec["receipt_mode"], "magpie-ledger")
        self.assertEqual(rec["model"], "glm-5.4")
        self.assertEqual(rec["turns"], 5)
        self.assertEqual(rec["tool_calls"], 4)
        self.assertEqual(set(rec["responses"]), {"ag-r1", "ag-r2-trunc", "ag-r3", "ag-r4", "ag-r5"})
        self.assertEqual(len(rec["providers"]), 2)
        self.assertEqual(seen_models[:3], ["acct1/glm-5.4", "acct1/glm-5.4", "acct2/glm-5.4"])
        new_heads = ws.edit(self.run, plan, reply["edits"])
        self.assertEqual((self.run / "code/app/entry.py").read_text(), "value=2\n")
        self.assertNotEqual(new_heads["app"], base)
        self.assertFalse(live_file.exists())

    def test_agent_review_hardening_unicode_minimal_diff_cache_and_dirty_check(self):
        import sandbox_tools as st_mod

        repo = self.root / "input"
        big_lines = [f"line_{i:04d} = 'payload_content_padding_{i}'\n" for i in range(400)]
        (repo / "big.py").write_text("".join(big_lines), encoding="utf-8")
        (repo / "config.json").write_text('{"env":"clean"}\n', encoding="utf-8")
        ws.git(repo, "add", "big.py", "config.json")
        ws.git(
            repo,
            "-c", "user.name=T", "-c", "user.email=t@localhost",
            "-c", "commit.gpgsign=false",
            "commit", "-qm", "add big and config",
        )
        base = ws.git(repo, "rev-parse", "HEAD").strip()
        plan = copy.deepcopy(self.plan)
        plan["repos"]["app"]["base"] = base
        plan["repos"]["app"]["files"] = ["big.py", "病历/脚本.txt", "config.json"]
        plan["repos"]["app"]["write"] = ["big.py", "病历/脚本.txt"]
        plan["checks"] = [
            {
                "id": "dirty-build",
                "repo": "app",
                "argv": [
                    sys.executable,
                    "-c",
                    (
                        "from pathlib import Path; "
                        "assert Path('config.json').read_text().strip() == '{\"env\":\"clean\"}'; "
                        "Path('config.json').write_text('{\"env\":\"MUTATED\"}\\n'); "
                        "Path('build').mkdir(exist_ok=True); "
                        "c = Path('build/count'); "
                        "n = int(c.read_text()) + 1 if c.exists() else 1; "
                        "c.write_text(str(n)); "
                        "print(f'CACHE_RUN={n}')"
                    ),
                ],
            },
            {
                "id": "always-fail",
                "repo": "app",
                "argv": [sys.executable, "-c", "import sys; print('E       assert 1 == 2'); sys.exit(1)"],
            },
        ]
        plan["acceptance"][0]["checks"] = ["dirty-build", "always-fail"]
        ws.checkout(self.run, plan, {"app": base})

        with st_mod.AgentWorkspace(self.run, plan, {"app": base}) as aw:
            # Strict argument validation: non-dict, bool line, end < start, no-op replace
            self.assertFalse(json.loads(aw.execute_tool("finish", ["not-a-dict"]))["ok"])
            self.assertFalse(json.loads(aw.execute_tool("read_file", {"file": "app/big.py", "start_line": True}))["ok"])
            self.assertFalse(json.loads(aw.execute_tool("read_file", {"file": "app/big.py", "start_line": 20, "end_line": 10}))["ok"])
            noop = json.loads(aw.execute_tool("replace_in_file", {"file": "app/big.py", "old": "line_0010", "new": "line_0010"}))
            self.assertTrue(noop["ok"])
            self.assertFalse(noop["changed"])
            self.assertFalse(aw.dirty_since_last_check)

            # Edit 1 line inside 400-line file + create Chinese filename
            self.assertTrue(json.loads(aw.execute_tool("replace_in_file", {
                "file": "app/big.py",
                "old": "line_0200 = 'payload_content_padding_200'",
                "new": "line_0200 = 'UPDATED_200'",
            }))["ok"])
            self.assertTrue(json.loads(aw.execute_tool("write_file", {
                "file": "app/病历/脚本.txt",
                "content": "中文内容\n",
            }))["ok"])

            # Incremental check dir restores dirtied tracked config.json while keeping build/ cache
            c1 = json.loads(aw.execute_tool("run_check", {"check_id": "dirty-build"}))
            self.assertEqual(c1["exit_code"], 0)
            self.assertIn("CACHE_RUN=1", c1["output"])
            c2 = json.loads(aw.execute_tool("run_check", {"check_id": "dirty-build"}))
            self.assertEqual(c2["exit_code"], 0)
            self.assertIn("CACHE_RUN=2", c2["output"])

            # Failing run_check followed immediately by finish triggers warning
            cf = json.loads(aw.execute_tool("run_check", {"check_id": "always-fail"}))
            self.assertEqual(cf["exit_code"], 1)
            fw = json.loads(aw.execute_tool("finish", {"summary": "premature"}, remaining_turns=5))
            self.assertFalse(fw["ok"])
            self.assertIn("failed with exit 1", fw["warning"])

            # Export minimal span diff + Chinese path cleanly without octal quote failure
            edits = aw.export_edits()
            by_file = {e["file"]: e for e in edits}
            self.assertIn("app/病历/脚本.txt", by_file)
            self.assertLess(len(by_file["app/big.py"]["old"]), 600)

        new_heads = ws.edit(self.run, plan, edits)
        self.assertNotEqual(new_heads["app"], base)
        self.assertIn("UPDATED_200", (self.run / "code/app/big.py").read_text(encoding="utf-8"))
        self.assertEqual((self.run / "code/app/病历/脚本.txt").read_text(encoding="utf-8"), "中文内容\n")

        # KV cache preservation: _compact_agent_messages does NOT mutate prefix under trigger threshold
        msgs = [{"role": "system", "content": "s"}, {"role": "user", "content": "u"}]
        for i in range(10):
            msgs.append({"role": "tool", "tool_call_id": f"c{i}", "content": "X" * 2000})
        orig_first = msgs[2]["content"]
        models._compact_agent_messages(msgs, keep_recent_tools=6, trigger_total_chars=120000)
        self.assertEqual(msgs[2]["content"], orig_first)
        models._compact_agent_messages(msgs, keep_recent_tools=6, trigger_total_chars=5000)
        self.assertIn("[compacted", msgs[2]["content"])
        self.assertEqual(msgs[-1]["content"], "X" * 2000)

        # No consecutive user role messages
        u_msgs = [{"role": "user", "content": "first"}]
        models._append_user_nudge(u_msgs, "nudge A")
        models._append_user_nudge(u_msgs, "nudge A")
        self.assertEqual(len(u_msgs), 1)
        self.assertEqual(u_msgs[0]["content"].count("nudge A"), 1)

        # Multi-provider receipt reports all distinct engineer families to reviewer avoidance
        fams = d._last_engineer_families({
            "receipts": [{
                "stage": "implement",
                "model": "k3.1-pro",
                "providers": [
                    {"model": "glm-5.4"},
                    {"model": "k3.1-pro"},
                ],
            }]
        })
        self.assertEqual(fams, ["glm", "kimi"])

    def test_p1_tool_slots_direct_fallback_uncooled_pickup_has_fallback_and_health(self):
        import datetime
        import http.server
        import threading
        import time
        from unittest import mock

        # P1-1: parallel tool_calls with missing/0/bool index, interleaved id, and id-less continuation
        chunks = [
            {"id": "resp-tc-1", "choices": [{"delta": {"tool_calls": [
                {"id": "c1", "function": {"name": "read_file", "arguments": '{"a":'}},
            ]}}]},
            {"id": "resp-tc-1", "choices": [{"delta": {"tool_calls": [
                {"index": 0, "id": "c2", "function": {"name": "list_files", "arguments": '{"b":'}},
            ]}}]},
            {"id": "resp-tc-1", "choices": [{"delta": {"tool_calls": [
                {"index": True, "function": {"arguments": "2}"}},
            ]}}]},
            {"id": "resp-tc-1", "choices": [{"delta": {"tool_calls": [
                {"index": 0, "id": "c1", "function": {"arguments": "1}"}},
            ]}, "finish_reason": "tool_calls"}]},
        ]

        class SSEHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length") or 0)
                if length:
                    self.rfile.read(length)
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                for c in chunks:
                    self.wfile.write(f"data: {json.dumps(c)}\n\n".encode("utf-8"))
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()

        srv = http.server.HTTPServer(("127.0.0.1", 0), SSEHandler)
        port = srv.server_address[1]
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()
        try:
            res = models._stream_agent_turn(
                "engineer",
                ("acct1", "glm-5.4", None),
                {"model": "acct1/glm-5.4", "messages": [], "stream": True},
                ("http", "127.0.0.1", port, "/v1/chat/completions", "k"),
                stall_timeout=30, think_timeout=30, max_think_chars=10000,
                turn_timeout=60, required_model="glm-5.4", has_fallback=False,
                live_path=None, live_meta={}, turn_num=1,
            )
        finally:
            srv.shutdown()
            srv.server_close()
            th.join(timeout=2)
        by_id = {tc["id"]: tc["function"] for tc in res["tool_calls"]}
        self.assertEqual(len(res["tool_calls"]), 2)
        self.assertEqual(by_id["c1"], {"name": "read_file", "arguments": '{"a":1}'})
        self.assertEqual(by_id["c2"], {"name": "list_files", "arguments": '{"b":2}'})

        # P1-2a: all Magpie routes cooled -> invoke() skips agent and uses __direct__ route
        import os
        with mock.patch.dict(os.environ, {"HOME": str(self.root)}):
            mag_route = ("acct1", "glm-5.4", None)
            dir_route = ("__direct__", "claude-sonnet", "direct/claude-sonnet")
            models.record_cooldown(models.route_alias(mag_route), time.time() + 300, "cooling")
            repo_base = ws.git(self.root / "input", "rev-parse", "HEAD").strip()
            aw_cfg = {"run": self.run, "plan": copy.deepcopy(self.plan), "heads": {"app": repo_base}}
            seen_once = []

            def fake_once(role, route, brief_text, ledger, timeout_sec):
                seen_once.append(route)
                return {"edits": []}, {"model": route[1], "receipt_mode": "direct", "responses": ["d1"]}

            with (
                mock.patch.object(models, "eligible_routes", return_value=[mag_route, dir_route]),
                mock.patch.object(models, "_magpie_http_target", return_value=("http", "127.0.0.1", 1, "/v1", "k")),
                mock.patch.object(models, "check_gateway", return_value=None),
                mock.patch.object(models, "_invoke_magpie_agent", side_effect=AssertionError("should skip")),
                mock.patch.object(models, "_invoke_once", side_effect=fake_once),
            ):
                _, rec = models.invoke("engineer", "do", {}, agent_workspace=aw_cfg)
            self.assertEqual(seen_once, [dir_route])
            self.assertEqual(rec["model"], "claude-sonnet")

            # P1-2b: turn-1 Magpie failure falls through to __direct__ preserving attempted
            models._save_cooldowns({})
            seen_once.clear()
            err_t0 = models.RouteBlocked(
                "blocked",
                {"attempted": [{"alias": models.route_alias(mag_route), "reason": "429", "elapsed_sec": 0.1}], "remaining": []},
            )
            err_t0.turns_done = 0
            with (
                mock.patch.object(models, "eligible_routes", return_value=[mag_route, dir_route]),
                mock.patch.object(models, "_magpie_http_target", return_value=("http", "127.0.0.1", 1, "/v1", "k")),
                mock.patch.object(models, "check_gateway", return_value=None),
                mock.patch.object(models, "_invoke_magpie_agent", side_effect=err_t0),
                mock.patch.object(models, "_invoke_once", side_effect=fake_once),
            ):
                _, rec = models.invoke("engineer", "do", {}, agent_workspace=aw_cfg)
            self.assertEqual(seen_once, [dir_route])
            self.assertEqual(len(rec.get("attempted", [])), 1)

            # P1-2c + P1-4: mixed magpie+__direct__, single-family non-required turn >= 2 has_fallback=False,
            # and all-magpie cooling mid-run raises wait_until without looping nudges
            models._save_cooldowns({})
            seen_has_fallback = []
            plan_single = copy.deepcopy(self.plan)
            plan_single["repos"]["app"]["base"] = repo_base
            ws.checkout(self.run, plan_single, {"app": repo_base})

            def fake_stream(role, route, req_payload, target, **kw):
                seen_has_fallback.append(kw["has_fallback"])
                if len(seen_has_fallback) == 1:
                    return {
                        "resp_id": "turn-1-id",
                        "text": "",
                        "tool_calls": [{
                            "id": "call_1",
                            "type": "function",
                            "function": {"name": "list_files", "arguments": '{"repo":"app"}'},
                        }],
                        "finish_reason": "tool_calls",
                        "elapsed_sec": 0.1,
                    }
                raise models._RouteFailoverError("rate limit", cooldown_until=time.time() + 120)

            with (
                mock.patch.object(models, "check_gateway", return_value=None),
                mock.patch.object(models, "_stream_agent_turn", side_effect=fake_stream),
            ):
                with self.assertRaises(models.RouteBlocked) as ctx:
                    models._invoke_magpie_agent(
                        "engineer",
                        {"ticket": "T-1"},
                        {"run": self.run, "plan": plan_single, "heads": {"app": repo_base}},
                        [mag_route, dir_route],
                        ("http", "127.0.0.1", 1, "/v1", "k"),
                        required_model=None,
                    )
            self.assertEqual(seen_has_fallback, [False, False])
            self.assertEqual(ctx.exception.recovery["action"], "wait_until")

            # P1-3: single-turn invoke() picks up route that un-cooled while earlier route was failing
            r1 = ("acct1", "glm-5.4", None)
            r2 = ("acct2", "glm-5.4", None)
            models._save_cooldowns({})
            models.record_cooldown(models.route_alias(r1), time.time() + 300, "temp")
            tried_single = []

            def fake_once_unpool(role, route, brief_text, ledger, timeout_sec):
                tried_single.append(route)
                if route == r2:
                    models._save_cooldowns({})
                    raise models._RouteFailoverError("503", cooldown_until=time.time() + 120)
                return {"ok": True}, {"model": "glm-5.4", "receipt_mode": "magpie-ledger", "responses": ["ok-1"]}

            with (
                mock.patch.object(models, "eligible_routes", return_value=[r1, r2]),
                mock.patch.object(models, "check_gateway", return_value=None),
                mock.patch.object(models, "_invoke_once", side_effect=fake_once_unpool),
            ):
                _, rec = models.invoke("reviewer", "rev", {})
            self.assertEqual(tried_single, [r2, r1])
            self.assertEqual(rec["responses"], ["ok-1"])

            # P1-5: _recent_route_health skips missing timestamp and sanitizes corrupt/non-finite ms
            ledger = self.root / ".config/magpie/usage.jsonl"
            ledger.parent.mkdir(parents=True, exist_ok=True)
            now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
            rows = [
                {"agent": "his-deliver", "provider": "p-nots", "model": "glm-5.4", "status": 200, "ms": 1000},
                {"agent": "his-deliver", "provider": "p-nots", "model": "glm-5.4", "status": 200, "ms": 1000},
                {"agent": "his-deliver", "provider": "p-nots", "model": "glm-5.4", "status": 200, "ms": 1000},
                {"agent": "his-deliver", "t": now_iso, "provider": "p-mix", "model": "glm-5.4", "status": 200, "ms": "bad"},
                {"agent": "his-deliver", "t": now_iso, "provider": "p-mix", "model": "glm-5.4", "status": 200, "ms": -50},
                {"agent": "his-deliver", "t": now_iso, "provider": "p-mix", "model": "glm-5.4", "status": 200, "ms": True},
                {"agent": "his-deliver", "t": now_iso, "provider": "p-mix", "model": "glm-5.4", "status": 200, "ms": 4000},
            ]
            ledger.write_text(
                "\n".join(json.dumps(r) for r in rows)
                + '\n{"agent":"his-deliver","t":"' + now_iso + '","provider":"p-mix","model":"glm-5.4","status":200,"ms":NaN}\n',
                encoding="utf-8",
            )
            health = models._recent_route_health(min_samples=3)
            self.assertNotIn(("p-nots", "glm-5.4"), health)
            self.assertIn(("p-mix", "glm-5.4"), health)
            self.assertEqual(health[("p-mix", "glm-5.4")]["avg_sec"], 0.8)

    def test_p2_receipt_integrity_sandbox_dotprefix_encoding_timeout_and_clipped_tail(self):
        import sandbox_tools as st_mod
        import time
        from unittest import mock

        # P2-1a: _build_agent_receipt rejects duplicate response_id and turns_done mismatch
        class DummyWS:
            tool_call_count = 1
            checks_run = []

        r1 = ("acct1", "glm-5.4", None)
        r2 = ("acct2", "glm-5.4", None)
        ledger = self.root / ".config/magpie/usage.jsonl"
        with self.assertRaisesRegex(ValueError, "不完整或存在重复"):
            models._build_agent_receipt(
                "engineer", {r1: ["dup-1", "dup-1"]}, r1, ledger, 0, None,
                1.0, time.monotonic(), [], set(), turns_done=2, ws_agent=DummyWS(),
            )
        with mock.patch.object(
            models, "_verify_ledger_ids",
            side_effect=lambda role, stag, ids, ledger, off, identity=None, route=None: {
                "provider": route[0], "model": route[1],
                "alias": models.route_alias(route), "responses": list(ids),
            },
        ):
            with self.assertRaisesRegex(ValueError, "不完整或存在重复"):
                models._build_agent_receipt(
                    "engineer", {r1: ["dup-x"], r2: ["dup-x"]}, r2, ledger, 0, None,
                    1.0, time.monotonic(), [], set(), turns_done=2, ws_agent=DummyWS(),
                )
        with mock.patch.object(
            models, "_verify_ledger_ids",
            return_value={"provider": "acct1", "model": "glm-5.4", "alias": "magpie/acct1/glm-5.4", "responses": ["only-1"]},
        ):
            with self.assertRaisesRegex(ValueError, "不完整或存在重复"):
                models._build_agent_receipt(
                    "engineer", {r1: ["only-1"]}, r1, ledger, 0, None,
                    1.0, time.monotonic(), [], set(), turns_done=2, ws_agent=DummyWS(),
                )

        # P2-1b: check_model_receipt verifies providers[*].model & non-empty responses
        d.check_model_receipt(
            {
                "model": "glm-5.4", "receipt_mode": "magpie-ledger", "responses": ["a", "b"],
                "providers": [
                    {"model": "glm-5.4", "responses": ["a"]},
                    {"model": "glm-5.4", "responses": ["b"]},
                ],
            },
            "glm-5.4",
        )
        with self.assertRaises(ValueError):
            d.check_model_receipt(
                {
                    "model": "glm-5.4", "receipt_mode": "magpie-ledger", "responses": ["a", "b"],
                    "providers": [
                        {"model": "glm-5.4", "responses": ["a"]},
                        {"model": "other-model", "responses": ["b"]},
                    ],
                },
                "glm-5.4",
            )
        with self.assertRaises(ValueError):
            d.check_model_receipt(
                {"model": "glm-5.4", "receipt_mode": "magpie-ledger", "responses": ["a"], "providers": []},
                "glm-5.4",
            )

        # P2-2a/b/c: dotfile prefix in list_files, non-UTF-8 file in search_code, <10s timeout in run_check
        repo = self.root / "input"
        (repo / ".github").mkdir(exist_ok=True)
        (repo / ".github/ci.yml").write_text("name: ci\n", encoding="utf-8")
        (repo / "latin.txt").write_bytes(b"needle \xff\xfe value\n")
        ws.git(repo, "add", ".github/ci.yml", "latin.txt")
        ws.git(
            repo, "-c", "user.name=T", "-c", "user.email=t@localhost",
            "-c", "commit.gpgsign=false", "commit", "-qm", "add dotdir and latin",
        )
        base = ws.git(repo, "rev-parse", "HEAD").strip()
        plan = copy.deepcopy(self.plan)
        plan["repos"]["app"]["base"] = base
        plan["checks"] = [
            {"id": "short-to", "repo": "app", "timeout": 2, "argv": [sys.executable, "-c", "import time; time.sleep(5)"]}
        ]
        plan["acceptance"][0]["checks"] = ["short-to"]
        ws.checkout(self.run, plan, {"app": base})
        with st_mod.AgentWorkspace(self.run, plan, {"app": base}) as aw:
            r_dot = json.loads(aw.execute_tool("list_files", {"repo": "app", "path_prefix": ".github/"}))
            r_rel = json.loads(aw.execute_tool("list_files", {"repo": "app", "path_prefix": "./.github/"}))
            self.assertEqual(r_dot["files"], [".github/ci.yml"])
            self.assertEqual(r_rel["files"], [".github/ci.yml"])

            r_grep = json.loads(aw.execute_tool("search_code", {"repo": "app", "pattern": "needle"}))
            self.assertTrue(r_grep["ok"])
            self.assertGreaterEqual(r_grep["count"], 1)

            t0 = time.monotonic()
            r_chk = json.loads(aw.execute_tool("run_check", {"check_id": "short-to"}, remaining_sec=600.0))
            el = time.monotonic() - t0
            self.assertFalse(r_chk["ok"])
            self.assertEqual(r_chk["exit_code"], 124)
            self.assertLess(el, 4.5)

        # P2-3: clipped oversized failure span still preserves tail summary even if last line repeats early
        big_log = self.root / "clipped.log"
        repeated = "BUILD FAILED"
        payload_lines = [
            f"AssertionError: {repeated} early",
            *[f"detail line {i} " + ("x" * 120) for i in range(90)],
            "UNIQUE_TAIL_MARKER_999",
            repeated,
        ]
        big_log.write_text("\n".join(payload_lines) + "\n", encoding="utf-8")
        excerpt = ws.extract_log_excerpt(big_log, 1, max_chars=2400)
        self.assertIn("[excerpt clipped]", excerpt)
        self.assertIn("--- tail summary ---", excerpt)
        self.assertIn("UNIQUE_TAIL_MARKER_999", excerpt)
