#!/usr/bin/env python3
"""Unit tests for check_data_change.py against CloudHIS sql-release-developer-rules.md."""
from __future__ import annotations

import pathlib
import re
import subprocess
import sys
import tempfile
import unittest

SKILL_DIR = pathlib.Path(__file__).resolve().parents[1]
SCRIPTS_DIR = SKILL_DIR / "scripts"
RULES_DOC = SKILL_DIR / "references" / "sql-release-developer-rules.md"

sys.path.insert(0, str(SCRIPTS_DIR))
import check_data_change as cdc  # noqa: E402


class TestCheckDataChangeRulesDoc(unittest.TestCase):
    def test_selftest_cli(self):
        proc = subprocess.run(
            [sys.executable, "-I", str(SCRIPTS_DIR / "check_data_change.py"), "selftest", "--json"],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertIn('"ok": true', proc.stdout)

    def test_all_good_sql_blocks_in_rules_doc_pass(self):
        """Every ```sql block under '✅ 规范示例' in sql-release-developer-rules.md must pass."""
        doc = RULES_DOC.read_text(encoding="utf-8")
        sections = re.split(r"(?=^### 规则 \d+\.\d+)", doc, flags=re.MULTILINE)
        checked = 0
        for sec in sections:
            m_rule = re.match(r"^### 规则 (\d+\.\d+)", sec)
            if not m_rule:
                continue
            rule_id = m_rule.group(1)
            # Rule 1.4 good example shows an old non-idempotent INSERT without WHERE NOT EXISTS only to illustrate
            # preserving statement #1 verbatim; check it passes all syntax/schema/platform rules!
            m_good = re.search(r"✅ 规范示例.*?```sql\n(.*?)```", sec, flags=re.DOTALL)
            if not m_good:
                continue
            sql = m_good.group(1)
            allow_fn = rule_id == "2.1"
            probs = cdc.check_text(
                sql,
                f"doc-good-{rule_id}",
                is_field_mode=False,
                allow_function=allow_fn,
            )
            self.assertEqual(
                probs,
                [],
                f"Rule {rule_id} ✅ 规范示例 should pass, but got: {probs}",
            )
            checked += 1
        self.assertGreaterEqual(checked, 22)

    def test_static_bad_sql_blocks_in_rules_doc_fail(self):
        """Every statically checkable ```sql block under '❌ 不规范示例' must be blocked."""
        doc = RULES_DOC.read_text(encoding="utf-8")
        sections = re.split(r"(?=^### 规则 \d+\.\d+)", doc, flags=re.MULTILINE)
        # 1.4 requires comparing previous executed upload state on server;
        # 4.6/6.1/6.4 single-statement examples assume pre-existing DB catalog state (tested via multi-stmt below),
        # and 5.4 non-concurrently on core large table is warning by default and hard-blocked with strict_large_table=True.
        db_state_dependent = {"1.4", "4.6", "6.1", "6.4"}
        checked = 0
        for sec in sections:
            m_rule = re.match(r"^### 规则 (\d+\.\d+)", sec)
            if not m_rule:
                continue
            rule_id = m_rule.group(1)
            if rule_id in db_state_dependent:
                continue
            m_bad = re.search(r"❌ 不规范示例.*?```sql\n(.*?)```", sec, flags=re.DOTALL)
            if not m_bad:
                continue
            sql = m_bad.group(1)
            probs = cdc.check_text(
                sql,
                f"doc-bad-{rule_id}",
                is_field_mode=False,
                allow_function=(rule_id == "2.1"),
                strict_large_table=(rule_id == "5.4"),
            )
            self.assertTrue(
                len(probs) > 0,
                f"Rule {rule_id} ❌ 不规范示例 should be blocked, but passed!",
            )
            checked += 1
        self.assertGreaterEqual(checked, 18)

    def test_real_audit_list_regressions_20261126(self):
        """Regression tests for real blocked patterns from SQL规则不通过清单_云效责任人_2026-11-26.xlsx."""
        # 1. DFHIS-31791 / DFHIS-32317: bare gy_canshu in parameter DML / subquery (Rule 5.3)
        sql_bare_canshu = (
            "INSERT INTO gy_canshu (zhujianid, yingyongid, canshuid, canshuzhi)\n"
            "SELECT '31791_01', '04', '临床路径_阶段提醒', '1'\n"
            "WHERE NOT EXISTS (SELECT 1 FROM gy_canshu WHERE yingyongid = '04' AND canshuid = '临床路径_阶段提醒');\n"
        )
        probs = cdc.check_text(sql_bare_canshu, "DFHIS-31791")
        self.assertEqual(sum("规则 5.3" in p for p in probs), 2, probs)

        # 2. DFHIS-32770: partial index with WHERE (Rule 4.5)
        sql_partial_idx = (
            "CREATE INDEX idx_jj_paiche_valid ON df_yiliaogl.jj_jiuhuche_paiche (bingrenid)\n"
            "WHERE zuofeibz = 0;\n"
        )
        probs = cdc.check_text(sql_partial_idx, "DFHIS-32770")
        self.assertTrue(any("规则 4.5" in p for p in probs), probs)

        # 3. DFHIS-32316: DROP VIEW missing IF EXISTS and bare view/table names (Rule 5.3 + Rule 6.4)
        sql_drop_view = (
            "DROP VIEW v_weicai_price;\n"
            "CREATE VIEW v_weicai_price AS SELECT id FROM gy_shoufeixm;\n"
        )
        probs = cdc.check_text(sql_drop_view, "DFHIS-32316")
        self.assertTrue(any("规则 6.4" in p for p in probs), probs)
        self.assertTrue(any("规则 5.3" in p for p in probs), probs)

        # 4. DFHIS-30372: duplicate segment + duplicate index cols (Rule 4.6) + repeated ALTER COLUMN TYPE (Rule 6.3.3)
        sql_30372 = (
            "CREATE INDEX idx_yb_sp_1 ON df_yibao.yb_shenpixm (bingrenid, xmid);\n"
            "CREATE INDEX idx_yb_sp_2 ON df_yibao.yb_shenpixm (bingrenid, xmid);\n"
            "ALTER TABLE df_yibao.yb_shenpixm ALTER COLUMN beizhu TYPE varchar(200);\n"
            "ALTER TABLE df_yibao.yb_shenpixm ALTER COLUMN beizhu TYPE varchar(500);\n"
        )
        probs = cdc.check_text(sql_30372, "DFHIS-30372")
        self.assertTrue(any("规则 4.6" in p for p in probs), probs)
        self.assertTrue(any("规则 6.3.3" in p for p in probs), probs)

    def test_batch_duplicate_filename_and_release_naming(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            d1 = root / "dir_a"
            d2 = root / "dir_b"
            d1.mkdir()
            d2.mkdir()
            f1 = d1 / "15.3_SP20__01__df_jj_zhuyuan.sql"
            f2 = d2 / "15.3_SP20__01__df_jj_zhuyuan.sql"
            body = "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN IF NOT EXISTS c1 smallint;\n"
            f1.write_text(body, encoding="utf-8")
            f2.write_text(body, encoding="utf-8")
            proc = subprocess.run(
                [
                    sys.executable,
                    "-I",
                    str(SCRIPTS_DIR / "check_data_change.py"),
                    "--file",
                    str(f1),
                    "--file",
                    str(f2),
                    "--release-file",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 1)
            self.assertIn("规则 1.3", proc.stdout)


if __name__ == "__main__":
    unittest.main()
