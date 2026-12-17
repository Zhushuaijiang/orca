#!/usr/bin/env python3
"""在临时Git仓中验证规划行为；不连接公司环境或修改业务仓。"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("plan_merge.py")
BRANCH = "release_2.15.3_250515"
MODULE = "agg-jianchagl-service"
JAVA = MODULE + "/src/main/java/"


def git(repo, *args):
    r = subprocess.run(["git", "-C", str(repo), *args], capture_output=True,
                       encoding="utf-8", errors="replace", shell=False, timeout=30)
    if r.returncode:
        raise AssertionError("Git fixture失败: " + repr(args) + "\n" + r.stderr)
    return r.stdout.strip()


def put(repo, name, content):
    p = repo / name; p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(content, encoding="utf-8")


def commit(repo, title, body=None):
    git(repo, "add", "--all")
    args = ["commit", "-m", title]
    if body:
        args += ["-m", body]
    git(repo, *args)
    return git(repo, "rev-parse", "HEAD")


def init(repo, bare=False):
    repo.mkdir(parents=True)
    git(repo, "init", *( ["--bare"] if bare else [] ))
    if not bare:
        git(repo, "config", "user.name", "Synthetic Test")
        git(repo, "config", "user.email", "synthetic@example.invalid")
        git(repo, "config", "commit.gpgsign", "false")


def snapshot(repo):
    contents = {}
    for p in repo.rglob("*"):
        if p.is_file() and ".git" not in p.relative_to(repo).parts:
            contents[str(p.relative_to(repo))] = hashlib.sha256(p.read_bytes()).hexdigest()
    return {"refs": git(repo, "show-ref"), "files": contents}


class PlanMergeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="agg-skill-tests-")
        cls.base = Path(cls.temp.name)
        cls.prototype = cls.base / "prototype"
        cls.prototype.mkdir()
        cls.source = cls.prototype / "df-agg-jiancha"
        source_remote = cls.base / "source-origin.git"
        target_remote = cls.base / "target-origin.git"
        init(source_remote, True); init(target_remote, True); init(cls.source)
        git(cls.source, "checkout", "-b", BRANCH)
        put(cls.source, JAVA + "Code.java", "class Code {}\n")
        put(cls.source, JAVA + "Old.java", "class Renamed { int example = 12345; }\n")
        put(cls.source, JAVA + "Deleted.java", "class Deleted {}\n")
        cls.root_sha = commit(cls.source, "DFHIS-100 synthetic root")
        put(cls.source, JAVA + "Feature.java", "class Feature {}\n")
        cls.feature_sha = commit(cls.source, "DFHIS-12：需求-合成业务变更")
        put(cls.source, JAVA + "Unrelated.java", "class Unrelated {}\n")
        cls.unrelated_sha = commit(cls.source, "DFHIS-123：需求-不能被12匹配")
        put(cls.source, JAVA + "Code.java", "class Code { int mixed; }\n")
        cls.mixed_sha = commit(cls.source, "DFHIS-12、DFHIS-88：混合提交")
        put(cls.source, MODULE + "/src/test/java/MappedTest.java", "class MappedTest {}\n")
        cls.body_sha = commit(cls.source, "单号在正文", "涉及 DFHIS-12，仍须人工核对diff。")
        (cls.source / (JAVA + "Old.java")).rename(cls.source / (JAVA + "New.java"))
        (cls.source / (JAVA + "Deleted.java")).unlink()
        cls.rename_sha = commit(cls.source, "DFHIS-12：重命名及删除")
        for p in [JAVA + "AggOldApplication.java", MODULE + "/src/main/resources/bootstrap-dev.properties",
                  MODULE + "/build.gradle", "agg-jianchagl-api/src/main/java/Api.java", "migration/change.sql"]:
            put(cls.source, p, "synthetic only\n")
        cls.companion_sha = commit(cls.source, "DFHIS-12：配套变更待审阅")
        git(cls.source, "checkout", "-b", "side", cls.root_sha)
        put(cls.source, JAVA + "Side.java", "class Side {}\n")
        commit(cls.source, "DFHIS-99：无关支线")
        git(cls.source, "checkout", BRANCH)
        git(cls.source, "merge", "--no-ff", "side", "-m", "DFHIS-12：合成合并提交")
        cls.merge_sha = git(cls.source, "rev-parse", "HEAD")
        git(cls.source, "remote", "add", "origin", str(source_remote))
        git(cls.source, "push", "-u", "origin", BRANCH)

        target = cls.prototype / "df-agg-service"
        init(target); git(target, "checkout", "-b", BRANCH)
        names = ["zhuyuanyz", "zhuyuanjf", "feiyongkz", "linchuangmz", "chuangweigl", "jianyan", "jiancha", "yaokufang", "bingangl"]
        sources = [{"source_repo": "df-agg-" + n, "remote": str(source_remote),
                    "source_path": MODULE if n == "jiancha" else "agg-" + n + "-service",
                    "target_path": MODULE if n == "jiancha" else "agg-" + n + "-service"} for n in names]
        checkpoint = {"checkpoint_id": "synthetic-01", "checkpoint_tag": "SYNTHETIC-01", "target_branch": BRANCH,
                      "repositories": [{"source_repo": "df-agg-jiancha", "verified_through": cls.root_sha,
                                        "protected_adaptations": [{"source": MODULE + "/src/test/java/MappedTest.java",
                                                                   "path": "agg-service/src/test/java/MappedIntegrationTest.java"}]}]}
        manifest = {"source_repo": "df-agg-shenqingdan", "source_remote": str(source_remote), "source_path": "agg-shenqingdan-service",
                    "target_path": "agg-shenqingdan-service", "baseline_sha": cls.root_sha,
                    "excluded": ["agg-shenqingdan-service/src/main/resources"]}
        ledger = {"latest_checkpoint": {"file": "sync-checkpoints/synthetic-01.json"},
                  "supplemental_sources": [{"baseline_file": "supplemental-sources/df-agg-shenqingdan.json"}]}
        files = {"baseline.lock.json": {"sources": sources}, "sync-ledger.json": ledger,
                 "source-inventory.json": {"files": [{"repo": "df-agg-jiancha", "source": JAVA + "AggOldApplication.java", "target": None}]},
                 "sync-checkpoints/synthetic-01.json": checkpoint, "supplemental-sources/df-agg-shenqingdan.json": manifest}
        for name, content in files.items():
            put(target, "migration/" + name, json.dumps(content, ensure_ascii=False))
        put(target, JAVA + "Code.java", "class Code { int targetAdaptation; }\n")
        commit(target, "DFHIS-32694：需求-合成聚合基线")
        git(target, "tag", "-a", "SYNTHETIC-01", "-m", "synthetic checkpoint")
        git(target, "remote", "add", "origin", str(target_remote))
        git(target, "push", "-u", "origin", BRANCH)
        git(target, "push", "origin", "refs/tags/SYNTHETIC-01")

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def setUp(self):
        self.temp_case = tempfile.TemporaryDirectory(prefix="case-", dir=self.base)
        self.work = Path(self.temp_case.name) / "工作区"
        shutil.copytree(self.prototype, self.work)
        self.target = self.work / "df-agg-service"
        self.source = self.work / "df-agg-jiancha"

    def tearDown(self):
        self.temp_case.cleanup()

    def run_plan(self, *extra, service="df-agg-jiancha", branch=BRANCH, item="DFHIS-12"):
        result = subprocess.run([sys.executable, str(SCRIPT), "--workspace", str(self.work), "--service", service,
                                 "--source-branch=" + branch, "--work-item", item, *extra],
                                encoding="utf-8", capture_output=True, shell=False, timeout=60)
        self.assertIn(result.returncode, (0, 2), result.stderr)
        return result.returncode, json.loads(result.stdout)

    def test_default_no_network_and_no_source_or_target_mutation(self):
        before_target, before_source = snapshot(self.target), snapshot(self.source)
        code, plan = self.run_plan()
        self.assertEqual(2, code)
        self.assertEqual("single_requirement_sparse", plan["scope"])
        self.assertEqual("not_checked_no_network", plan["checkpoint"]["publication"]["state"])
        self.assertFalse(plan["checkpoint"]["publication"]["usable_as_cursor"])
        self.assertEqual(before_target, snapshot(self.target)); self.assertEqual(before_source, snapshot(self.source))

    def test_fetch_validates_real_remote_tag_and_leaves_sparse_cursor_unchanged(self):
        before = (self.target / "migration/sync-ledger.json").read_bytes()
        code, plan = self.run_plan("--fetch")
        self.assertEqual(0, code); self.assertEqual("needs_review", plan["status"])
        self.assertEqual("verified", plan["checkpoint"]["publication"]["state"])
        self.assertEqual(before, (self.target / "migration/sync-ledger.json").read_bytes())
        self.assertEqual(self.root_sha, plan["checkpoint"]["historical_contiguous_cursor"])
        self.assertNotIn("verified_through", plan)

    def test_ten_sources_include_supplemental_and_never_need_cross_repo_merge_base(self):
        _, plan = self.run_plan()
        self.assertEqual(10, len(plan["available_source_repositories"]))
        self.assertIn("df-agg-shenqingdan", plan["available_source_repositories"])
        self.assertTrue(plan["candidates"])
        r = subprocess.run(["git", "-C", str(self.target), "merge-base", "HEAD", self.root_sha], capture_output=True)
        self.assertNotEqual(0, r.returncode)

    def test_exact_work_item_boundary_and_body_match(self):
        _, plan = self.run_plan()
        shas = {c["sha"] for c in plan["candidates"]}
        self.assertIn(self.body_sha, shas); self.assertIn(self.feature_sha, shas)
        self.assertNotIn(self.unrelated_sha, shas)
        self.assertNotIn(self.root_sha, shas)

    def test_mixed_commit_and_merge_require_manual_review(self):
        _, plan = self.run_plan()
        rows = {c["sha"]: c for c in plan["candidates"]}
        self.assertIn("mixed_work_items_split_review", rows[self.mixed_sha]["flags"])
        self.assertEqual(["DFHIS-12", "DFHIS-88"], rows[self.mixed_sha]["matched_work_items"])
        self.assertIn("manual_root_or_merge_parent_review", rows[self.merge_sha]["flags"])
        self.assertEqual(2, len(rows[self.merge_sha]["parents"]))

    def test_root_commit_requires_manual_review(self):
        _, plan = self.run_plan(item="DFHIS-100")
        root = next(c for c in plan["candidates"] if c["sha"] == self.root_sha)
        self.assertIn("manual_root_or_merge_parent_review", root["flags"])

    def test_protected_test_mapping_uses_checkpoint_path(self):
        _, plan = self.run_plan()
        row = next(c for c in plan["candidates"] if c["sha"] == self.body_sha)
        self.assertEqual("agg-service/src/test/java/MappedIntegrationTest.java", row["files"][0]["target_path"])
        self.assertEqual("protected_adaptation_review", row["files"][0]["handling"])

    def test_rename_and_delete_report_both_paths(self):
        _, plan = self.run_plan()
        row = next(c for c in plan["candidates"] if c["sha"] == self.rename_sha)
        renamed = next(f for f in row["files"] if f["status"].startswith("R"))
        self.assertEqual(JAVA + "Old.java", renamed["old_source_path"])
        self.assertEqual(JAVA + "New.java", renamed["target_path"])
        deleted = next(f for f in row["files"] if f["status"] == "D")
        self.assertEqual(JAVA + "Deleted.java", deleted["target_path"])

    def test_resources_api_build_sql_and_old_entry_not_mechanically_copied(self):
        _, plan = self.run_plan()
        row = next(c for c in plan["candidates"] if c["sha"] == self.companion_sha)
        self.assertEqual(5, len(row["files"]))
        self.assertTrue(all(f["target_path"] is None for f in row["files"]))
        self.assertEqual("excluded_original_review_not_copy", next(f for f in row["files"] if f["source_path"].endswith("Application.java"))["handling"])

    def test_dirty_target_and_wrong_checkout_block_without_cleanup(self):
        put(self.target, "untracked-user.txt", "用户未提交内容")
        git(self.target, "checkout", "-b", "unrelated-user-branch")
        _, plan = self.run_plan("--fetch")
        self.assertIn("target_worktree_dirty_preserve_user_changes", plan["blockers"])
        self.assertIn("target_checkout_is_not_release_15_3", plan["blockers"])
        self.assertEqual("用户未提交内容", (self.target / "untracked-user.txt").read_text(encoding="utf-8"))
        self.assertEqual("unrelated-user-branch", git(self.target, "branch", "--show-current"))

    def test_invalid_input_unknown_service_and_missing_branch_are_blocked(self):
        for kwargs in [{"branch": "absent"}, {"branch": "--upload-pack=evil"}, {"branch": "bad\nbranch"},
                       {"service": "df-agg-unknown"}, {"item": "DFHIS-12;echo"}]:
            with self.subTest(kwargs=kwargs):
                code, result = self.run_plan(**kwargs)
                self.assertEqual(2, code); self.assertEqual("blocked", result["status"])

    def test_output_is_new_external_json_and_refuses_overwrite_or_product_tree(self):
        output = Path(self.temp_case.name) / "evidence/plan.json"
        code, plan = self.run_plan("--output", str(output))
        self.assertEqual(2, code); self.assertEqual(plan, json.loads(output.read_text(encoding="utf-8")))
        original = output.read_bytes()
        code, result = self.run_plan("--output", str(output))
        self.assertEqual(2, code); self.assertEqual(original, output.read_bytes())
        for root in [self.target, self.source]:
            forbidden = root / "migration/plan.json"
            code, result = self.run_plan("--output", str(forbidden))
            self.assertEqual(2, code); self.assertFalse(forbidden.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
