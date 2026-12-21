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


class TestNumericIdHardGateRule71(unittest.TestCase):
    """Comprehensive positive/negative regression suite for Rule 7.1 (<=20-digit pure numeric ID gate)."""

    def _assert_blocked(self, sql: str, label: str):
        probs = cdc.check_text(sql, label, is_field_mode=False)
        self.assertTrue(
            any("规则 7.1" in p for p in probs),
            f"{label}: expected Rule 7.1 block, got: {probs}",
        )

    def _assert_passed(self, sql: str, label: str):
        probs = cdc.check_text(sql, label, is_field_mode=False)
        self.assertEqual(probs, [], f"{label}: expected PASS, got: {probs}")

    def test_blocked_illegal_id_patterns_values(self):
        cases = [
            (
                "md5_literal_32",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid, gongnengid) "
                "VALUES ('66cfc8cda8f56d891effebce112fdccd', '-', '8202');",
            ),
            (
                "md5_func_call",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid, gongnengid) "
                "VALUES (md5('vte-menu:820102:8202'), '-', '8202');",
            ),
            (
                "schema_qualified_md5",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (pg_catalog.md5('vte-menu:820102:8202'));",
            ),
            (
                "substr_md5",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (substr(md5('vte-menu:820102:8202'), 1, 20));",
            ),
            (
                "left_md5",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (left(md5('x'), 19));",
            ),
            (
                "lpad_md5_bypass",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES ('820' || lpad(md5('x'), 16, '0'));",
            ),
            (
                "uuid_literal",
                "INSERT INTO df_zhushuju.gy_zujian (zujianid, caidanid) "
                "VALUES ('550e8400-e29b-41d4-a716-446655440000', '8208201020000008202');",
            ),
            (
                "gen_random_uuid_func",
                "INSERT INTO df_zhushuju.gy_zujian (zujianid, caidanid) "
                "VALUES (gen_random_uuid(), '8208201020000008202');",
            ),
            (
                "uuid_generate_v4_replace",
                "INSERT INTO df_zhushuju.gy_zujianqx (zujianid, caidanid) "
                "VALUES (replace(uuid_generate_v4()::text, '-', ''), '8208201020000008202');",
            ),
            (
                "digits_21_string",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES ('123456789012345678901');",
            ),
            (
                "digits_21_number",
                "INSERT INTO df_zhushuju.gy_gongneng (gongnengid) VALUES (123456789012345678901);",
            ),
            (
                "alpha_underscore_emg_menu",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid, gongnengid) "
                "VALUES ('emg_menu_qc_ops_folder', '-', '27010001');",
            ),
            (
                "alphanumeric_prefix_C",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES ('C26060117355300002');",
            ),
            (
                "hyphen_id",
                "INSERT INTO df_zhushuju.gy_gongneng (gongnengid) VALUES ('8202-01');",
            ),
            (
                "dash_not_allowed_on_caidanid",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES ('-');",
            ),
            (
                "fullwidth_digits",
                "INSERT INTO df_zhushuju.gy_gongneng (gongnengid) VALUES ('８２０２');",
            ),
            (
                "overlong_lpad_concat_22",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "SELECT '820' || lpad(y.yingyongid, 19, '0') FROM df_zhushuju.gy_yingyong y;",
            ),
            (
                "overlong_lpad_concat_21",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "SELECT '820' || lpad(y.yingyongid, 8, '0') || lpad(g.gongnengid, 10, '0') "
                "FROM df_zhushuju.gy_yingyong y JOIN df_zhushuju.gy_gongneng g ON y.xitongid = g.xitongid;",
            ),
            (
                "overlong_concat_func_21",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "SELECT concat('820', lpad(y.yingyongid, 18, '0')) FROM df_zhushuju.gy_yingyong y;",
            ),
            (
                "lpad_two_args_space_pad",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "SELECT '820' || lpad(y.yingyongid, 16) FROM df_zhushuju.gy_yingyong y;",
            ),
            (
                "lpad_non_digit_pad_char",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "SELECT '820' || lpad(y.yingyongid, 16, 'a') FROM df_zhushuju.gy_yingyong y;",
            ),
            (
                "unguarded_placeholder",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES ('__DOCTOR_MENU_ID__');",
            ),
            (
                "placeholder_case_bad_else_branch",
                "INSERT INTO df_zhushuju.gy_gongneng (gongnengid) "
                "SELECT CASE WHEN '__FUNC_ID__' NOT LIKE '!_!_%' ESCAPE '!' THEN '__FUNC_ID__' ELSE 'emg_menu_bad' END "
                "FROM df_zhushuju.gy_xitongxx x WHERE x.xitongid = '82';",
            ),
            (
                "placeholder_case_bad_then_branch",
                "INSERT INTO df_zhushuju.gy_gongneng (gongnengid) "
                "SELECT CASE WHEN '__FUNC_ID__' NOT LIKE '!_!_%' ESCAPE '!' THEN 'emg_menu_qc_ops_folder' END "
                "FROM df_zhushuju.gy_xitongxx x WHERE x.xitongid = '82';",
            ),
            (
                "placeholder_case_overlong_then",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "SELECT CASE WHEN '__APP_ID__' NOT LIKE '!_!_%' ESCAPE '!' THEN '820' || lpad('__APP_ID__', 19, '0') END "
                "FROM df_zhushuju.gy_yingyong y WHERE y.yingyongid = '820102';",
            ),
            (
                "where_or_bypasses_placeholder_guard",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__PARENT_ID__' "
                "FROM df_zhushuju.gy_yingyong y "
                "WHERE '__PARENT_ID__' NOT LIKE '!_!_%' ESCAPE '!' OR y.yingyongid = '820102';",
            ),
        ]
        for name, sql in cases:
            with self.subTest(case=name):
                self._assert_blocked(sql, name)

    def test_blocked_across_all_dml_forms_and_eight_tables(self):
        cases = [
            # Multi-row INSERT VALUES (2nd row invalid)
            (
                "values_multirow_second_bad",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "VALUES ('8208201020000008202', '-'), ('emg_menu_qc_ops_folder', '-');",
            ),
            # INSERT ... SELECT UNION ALL (2nd branch invalid)
            (
                "insert_select_union_all_second_bad",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '-' "
                "UNION ALL "
                "SELECT '123456789012345678901', '-';",
            ),
            # INSERT ... SELECT FROM (VALUES ...) derived table
            (
                "insert_select_from_values_bad",
                "INSERT INTO df_zhushuju.gy_gongneng (gongnengid) "
                "SELECT v.gongnengid FROM (VALUES ('8204'), ('emg_menu_qc_ops_folder')) AS v(gongnengid);",
            ),
            # INSERT ... ON CONFLICT DO UPDATE SET
            (
                "insert_on_conflict_do_update_bad",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "VALUES ('8208201020000008202', '-') "
                "ON CONFLICT (caidanid) DO UPDATE SET shangjicdid = md5('bad');",
            ),
            # UPDATE direct SET
            (
                "update_direct_set_bad",
                "UPDATE df_zhushuju.gy_caidan SET shangjicdid = 'emg_menu_qc_ops_folder' WHERE caidanid = '8208201020000008202';",
            ),
            # UPDATE FROM derived subquery producing md5
            (
                "update_from_derived_subquery_md5",
                "UPDATE df_zhushuju.gy_caidan t SET caidanid = m.new_caidanid "
                "FROM (SELECT c.caidanid AS old_id, md5(c.caidanid) AS new_caidanid FROM df_zhushuju.gy_caidan c) m "
                "WHERE t.caidanid = m.old_id;",
            ),
            # UPDATE tuple assignment
            (
                "update_tuple_set_bad",
                "UPDATE df_zhushuju.gy_caidan SET (caidanid, gongnengid) = ('8208201020000008202', 'bad_gn') "
                "WHERE yingyongid = '820102';",
            ),
            # Core table 2: gy_zujian.zujianid & caidanid
            (
                "gy_zujian_caidanid_bad",
                "UPDATE df_zhushuju.gy_zujian SET caidanid = '66cfc8cda8f56d891effebce112fdccd' WHERE zujianid = '100000000000000001';",
            ),
            # Core table 3: gy_zujianqx.zujianid & caidanid
            (
                "gy_zujianqx_caidanid_bad",
                "INSERT INTO df_zhushuju.gy_zujianqx (zujianqxid, zujianid, caidanid) "
                "VALUES ('100000000000000001', '100000000000000002', 'emg_menu_qc_ops_folder');",
            ),
            # Core table 4: gy_caidangjl.caidanid
            (
                "gy_caidangjl_caidanid_bad",
                "INSERT INTO df_zhushuju.gy_caidangjl (caidangjlid, yingyongid, gongnengid, caidanid, shunxuhao) "
                "VALUES ('1', '820102', '8202', md5('x'), 1);",
            ),
            # Core table 5: gy_gongneng.gongnengid
            (
                "gy_gongneng_gongnengid_bad",
                "UPDATE df_zhushuju.gy_gongneng SET gongnengid = gen_random_uuid() WHERE xitongid = '82';",
            ),
            # Empirically verified consumer 6: gy_shujuqx.gongnengid (varchar(20), stores caidanid)
            (
                "gy_shujuqx_gongnengid_bad",
                "INSERT INTO df_zhushuju.gy_shujuqx (shujuqxid, gongnengid, yonghuid, quanxianlb, quanxiandxid) "
                "VALUES ('8200000000000000001', '66cfc8cda8f56d891effebce112fdccd', 'DBA', '1', '0');",
            ),
            # Empirically verified consumer 7: gy_baobiaocd.caidanid (varchar(50))
            (
                "gy_baobiaocd_caidanid_bad",
                "UPDATE df_zhushuju.gy_baobiaocd SET caidanid = 'emg_menu_qc_ops_folder' WHERE baobiaoid = '1001';",
            ),
            # Empirically verified consumer 8: gy_yonghucygn.caidanid (varchar(50))
            (
                "gy_yonghucygn_caidanid_bad",
                "INSERT INTO df_zhushuju.gy_yonghucygn (yonghucygnid, yingyongid, zhigongid, caidanid) "
                "VALUES ('1', '820102', 'DBA', '123456789012345678901');",
            ),
        ]
        for name, sql in cases:
            with self.subTest(case=name):
                self._assert_blocked(sql, name)

    def test_allowed_compliant_patterns_and_excluded_tables(self):
        cases = [
            # Short legacy and 18/19/20-digit pure numeric literals + NULL + '-' root sentinel on shangjicdid
            (
                "numeric_lengths_and_null_and_root_dash",
                "INSERT INTO df_zhushuju.gy_caidan (yingyongid, caidanid, shangjicdid, gongnengid) VALUES "
                "('820102', '0', NULL, NULL), "
                "('820102', '1001', '-', '8202'), "
                "('820102', '123456789012345678', '1001', '82020001'), "
                "('820102', '8208201020082020001', '8208201020000008202', '82020002'), "
                "('820102', '12345678901234567890', NULL, '82020003');",
            ),
            # Deterministic 19-digit and 20-digit lpad expressions (02a/02c/17 pattern)
            (
                "deterministic_lpad_19_and_20",
                "INSERT INTO df_zhushuju.gy_caidan (yingyongid, caidanid, shangjicdid, gongnengid) "
                "SELECT y.yingyongid, "
                "'820' || lpad(y.yingyongid, 16, '0'), "
                "CASE WHEN g.shangjignid = '-' THEN '-' ELSE COALESCE("
                "(SELECT p.caidanid FROM df_zhushuju.gy_caidan p WHERE p.gongnengid = g.shangjignid LIMIT 1), "
                "'820' || lpad(y.yingyongid, 6, '0') || lpad(g.shangjignid, 10, '0')) END, "
                "g.gongnengid "
                "FROM df_zhushuju.gy_yingyong y JOIN df_zhushuju.gy_gongneng g ON y.xitongid = g.xitongid "
                "WHERE y.yingyongid = '820102';\n"
                "UPDATE df_zhushuju.gy_caidan SET caidanid = '820' || lpad(yingyongid, 17, '0') WHERE yingyongid = '820102';",
            ),
            # Fail-closed placeholder wrappers (02c pattern)
            (
                "fail_closed_placeholder_wrappers",
                "INSERT INTO df_zhushuju.gy_gongneng (xitongid, gongnengid, gongnengmc) "
                "SELECT CASE WHEN '__DOCTOR_SYSTEM_ID__' NOT LIKE '!_!_%' ESCAPE '!' THEN '__DOCTOR_SYSTEM_ID__' END, "
                "CASE WHEN '__DOCTOR_VTE_FUNC_ID__' NOT LIKE '!_!_%' ESCAPE '!' THEN '__DOCTOR_VTE_FUNC_ID__' END, "
                "'VTE防治管理' "
                "WHERE '__DOCTOR_SYSTEM_ID__' NOT LIKE '!_!_%' ESCAPE '!' "
                "AND '__DOCTOR_VTE_FUNC_ID__' NOT LIKE '!_!_%' ESCAPE '!';\n"
                "INSERT INTO df_zhushuju.gy_caidan (yingyongid, caidanid, shangjicdid, gongnengid) "
                "SELECT CASE WHEN '__DOCTOR_APP_ID__' NOT LIKE '!_!_%' ESCAPE '!' THEN '__DOCTOR_APP_ID__' END, "
                "'820' || lpad('__DOCTOR_APP_ID__', 6, '0') || lpad('__DOCTOR_VTE_FUNC_ID__', 10, '0'), "
                "'__DOCTOR_PARENT_MENU_ID__', "
                "CASE WHEN '__DOCTOR_VTE_FUNC_ID__' NOT LIKE '!_!_%' ESCAPE '!' THEN '__DOCTOR_VTE_FUNC_ID__' END "
                "WHERE '__DOCTOR_APP_ID__' NOT LIKE '!_!_%' ESCAPE '!' "
                "AND '__DOCTOR_VTE_FUNC_ID__' NOT LIKE '!_!_%' ESCAPE '!' "
                "AND '__DOCTOR_PARENT_MENU_ID__' NOT LIKE '!_!_%' ESCAPE '!';",
            ),
            # Column-reference migration from real table and 02d-style derived table (md5 only in WHERE filter)
            (
                "migration_column_ref_and_02d_derived",
                "UPDATE df_zhushuju.gy_caidan t SET caidanid = m.new_id "
                "FROM df_zhushuju.tmp_menu_map m WHERE t.caidanid = m.old_id;\n"
                "UPDATE df_zhushuju.gy_baobiaocd t SET caidanid = m.new_caidanid "
                "FROM (SELECT c.caidanid AS old_caidanid, "
                "'820' || lpad(c.yingyongid, 6, '0') || lpad(c.gongnengid, 10, '0') AS new_caidanid "
                "FROM df_zhushuju.gy_caidan c "
                "WHERE c.caidanid = md5('vte-menu:' || c.yingyongid || ':' || c.gongnengid)) m "
                "WHERE t.caidanid = m.old_caidanid;\n"
                "UPDATE df_zhushuju.gy_yonghucygn t SET caidanid = m.new_caidanid "
                "FROM (SELECT c.caidanid AS old_caidanid, "
                "'820' || lpad(c.yingyongid, 6, '0') || lpad(c.gongnengid, 10, '0') AS new_caidanid "
                "FROM df_zhushuju.gy_caidan c WHERE length(c.caidanid) > 20) m "
                "WHERE t.caidanid = m.old_caidanid;",
            ),
            # FROM (VALUES ...) compliant rows (17 pattern) + gy_shujuqx compliant insert
            (
                "from_values_and_shujuqx_compliant",
                "INSERT INTO df_zhushuju.gy_gongneng (xitongid, gongnengid, gongnengmc) "
                "SELECT '82', v.gongnengid, v.gongnengmc "
                "FROM (VALUES ('8204', '目录'), ('82040001', '指标1')) AS v(gongnengid, gongnengmc);\n"
                "INSERT INTO df_zhushuju.gy_shujuqx (shujuqxid, gongnengid, yonghuid, quanxianlb, quanxiandxid) "
                "VALUES ('8200000000000000001', '8208201020082020001', 'DBA', '1', '0');",
            ),
            # Explicitly excluded tables must NOT be false-positived (live DB empirical evidence)
            (
                "excluded_tables_no_false_positive",
                "INSERT INTO df_zhushuju.gy_quanxian (quanxianid, quanxianmc, gongnengid, quanxianjb) "
                "VALUES ('Open[19011585-02]', '测试权限', '19011585-02', 1), ('系统_按钮权限配置', '按钮配置', '*', 1);\n"
                "INSERT INTO df_zhushuju.gy_jueseqx (jueseqxid, jueseid, quanxianid, gongnengid) "
                "VALUES (md5('vte-permission:vte-preview:8202'), 'vte-preview', '系统_按钮权限配置', NULL);\n"
                "INSERT INTO df_zhushuju.gy_juese (zhujianid, jueseid, juesemc) "
                "VALUES (substr(md5('vte-role:vte-preview'), 1, 20), 'vte-preview', 'VTE预览');",
            ),
        ]
        for name, sql in cases:
            with self.subTest(case=name):
                self._assert_passed(sql, name)

    def test_p1_1_placeholder_guard_hardening(self):
        """P1-1: LHS casts unwrapped, PG LIKE/ILIKE ESCAPE semantics strictly enforced."""
        blocked = [
            # Bogus LIKE patterns that do not match placeholder itself
            (
                "not_like_abc_bypass",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE '__DOC_MENU_ID__' NOT LIKE 'abc%';",
            ),
            (
                "not_like_foo_case_bypass",
                "INSERT INTO df_zhushuju.gy_gongneng (gongnengid) "
                "SELECT CASE WHEN '__FUNC_ID__' NOT LIKE 'foo%' THEN '__FUNC_ID__' END;",
            ),
            (
                "not_paren_like_xyz_bypass",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__X__' "
                "WHERE NOT ('__X__' LIKE 'xyz%');",
            ),
            # Unescaped LIKE '__%' matches valid numeric IDs like '10'/'820102' (Pitfall #10 ban)
            (
                "unescaped_double_underscore_like",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE '__DOC_MENU_ID__' NOT LIKE '__%';",
            ),
            (
                "unescaped_not_paren_double_underscore",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE NOT ('__DOC_MENU_ID__' LIKE '__%');",
            ),
            (
                "unescaped_ilike_double_underscore",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE '__DOC_MENU_ID__' NOT ILIKE '__%';",
            ),
            (
                "wildcard_percent_all",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE '__DOC_MENU_ID__' NOT LIKE '%';",
            ),
            # Invalid escape specifier (2 chars or trailing escape)
            (
                "invalid_two_char_escape",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE '__DOC_MENU_ID__' NOT LIKE '!_!_%' ESCAPE '!!';",
            ),
            (
                "trailing_escape_char",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE '__DOC_MENU_ID__' NOT LIKE '!_!_!' ESCAPE '!';",
            ),
            # Wrong escape char (ESCAPE '#' does not escape '!' in '!_!_%')
            (
                "mismatched_escape_char",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE '__DOC_MENU_ID__' NOT LIKE '!_!_%' ESCAPE '#';",
            ),
        ]
        for name, sql in blocked:
            with self.subTest(blocked=name):
                self._assert_blocked(sql, name)

        passed = [
            # Cast on LHS of guard expression
            (
                "lhs_text_cast_not_like_escape",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE '__DOC_MENU_ID__'::text NOT LIKE '!_!_%' ESCAPE '!';",
            ),
            (
                "lhs_cast_func_in_case_not_ilike",
                "INSERT INTO df_zhushuju.gy_gongneng (gongnengid) "
                "SELECT CASE WHEN CAST('__FUNC_ID__' AS varchar(50)) NOT ILIKE '!_!_%' ESCAPE '!' THEN '__FUNC_ID__' END;",
            ),
            # PG default backslash escape
            (
                "default_backslash_escape_like",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE '__DOC_MENU_ID__' NOT LIKE '\\_\\_%';",
            ),
            # NOT (... LIKE ... ESCAPE '!')
            (
                "not_paren_valid_like_escape",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE NOT ('__DOC_MENU_ID__'::text LIKE '!_!_%' ESCAPE '!');",
            ),
            # Regex guard rejecting placeholder and accepting numeric IDs
            (
                "regex_numeric_guard",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "SELECT '8208201020000008202', '__DOC_MENU_ID__' "
                "WHERE '__DOC_MENU_ID__'::text ~ '^[0-9]{1,20}$';",
            ),
        ]
        for name, sql in passed:
            with self.subTest(passed=name):
                self._assert_passed(sql, name)

    def test_p1_2_concat_total_max_overflow(self):
        """P1-2: Enforce total_max > 20 across ||, CONCAT, and CONCAT_WS without false positives on opaque cols."""
        blocked = [
            (
                "concat_op_case_no_else_22",
                "UPDATE df_zhushuju.gy_caidan "
                "SET caidanid = '820' || CASE WHEN yingyongid = '820102' THEN lpad(yingyongid, 19, '0') END "
                "WHERE yingyongid = '820102';",
            ),
            (
                "concat_op_case_with_else_1_22",
                "UPDATE df_zhushuju.gy_caidan "
                "SET caidanid = '820' || CASE WHEN yingyongid = '820102' THEN lpad(yingyongid, 19, '0') ELSE '1' END "
                "WHERE yingyongid = '820102';",
            ),
            (
                "concat_op_coalesce_lpad19_and_1",
                "UPDATE df_zhushuju.gy_caidan "
                "SET caidanid = '820' || COALESCE(lpad(yingyongid, 19, '0'), '1') "
                "WHERE yingyongid = '820102';",
            ),
            (
                "concat_op_coalesce_opaque_and_lpad19",
                "UPDATE df_zhushuju.gy_caidan "
                "SET caidanid = '820' || COALESCE(shangjicdid, lpad(yingyongid, 19, '0')) "
                "WHERE yingyongid = '820102';",
            ),
            (
                "concat_func_case_22",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "SELECT concat('820', CASE WHEN y.yingyongid = '820102' THEN lpad(y.yingyongid, 19, '0') ELSE '1' END) "
                "FROM df_zhushuju.gy_yingyong y;",
            ),
            (
                "concat_ws_coalesce_22",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "SELECT concat_ws('', '820', COALESCE(lpad(y.yingyongid, 19, '0'), '1')) "
                "FROM df_zhushuju.gy_yingyong y;",
            ),
            (
                "concat_ws_digit_sep_case_21",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "SELECT concat_ws('0', '820', CASE WHEN y.yingyongid = '820102' THEN lpad(y.yingyongid, 17, '0') ELSE '1' END) "
                "FROM df_zhushuju.gy_yingyong y;",
            ),
        ]
        for name, sql in blocked:
            with self.subTest(blocked=name):
                self._assert_blocked(sql, name)

        passed = [
            (
                "concat_op_case_within_20",
                "UPDATE df_zhushuju.gy_caidan "
                "SET caidanid = '820' || CASE WHEN yingyongid = '820102' THEN lpad(yingyongid, 16, '0') ELSE '1' END "
                "WHERE yingyongid = '820102';",
            ),
            (
                "concat_op_opaque_col_no_false_positive",
                "UPDATE df_zhushuju.gy_caidan "
                "SET caidanid = '820' || yingyongid "
                "WHERE yingyongid = '820102';",
            ),
            (
                "concat_op_guarded_placeholder_no_false_positive",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "SELECT '820' || '__APP_SUFFIX__' "
                "WHERE '__APP_SUFFIX__' NOT LIKE '!_!_%' ESCAPE '!';",
            ),
            (
                "concat_ws_coalesce_within_20",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "SELECT concat_ws('', '820', COALESCE(lpad(y.yingyongid, 17, '0'), '1')) "
                "FROM df_zhushuju.gy_yingyong y;",
            ),
        ]
        for name, sql in passed:
            with self.subTest(passed=name):
                self._assert_passed(sql, name)

    def test_p1_3_pg_syntax_forms(self):
        """P1-3: Parenthesized INSERT, UPDATE tuple subquery context, typed string literals, SUBSTRING/TRIM FROM."""
        blocked = [
            # Parenthesized INSERT ... (VALUES ...) and (SELECT ... UNION ALL SELECT ...)
            (
                "insert_paren_values",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) (VALUES ('emg_menu_qc_ops_folder'));",
            ),
            (
                "insert_double_paren_values",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) ((VALUES ('8208201020000008202'), ('123456789012345678901')));",
            ),
            (
                "insert_paren_select_union_all",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "(SELECT '8208201020000008202', '-' UNION ALL SELECT 'emg_menu_qc_ops_folder', '-');",
            ),
            (
                "insert_paren_each_union_branch",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "((SELECT '8208201020000008202', '-') UNION ALL (SELECT md5('bad'), '-'));",
            ),
            # UPDATE ... SET (c1, c2) = (SELECT ... FROM (VALUES ...))
            (
                "update_tuple_subquery_derived_values_bad",
                "UPDATE df_zhushuju.gy_caidan "
                "SET (caidanid, shangjicdid) = (SELECT v.id, '-' FROM (VALUES ('emg_menu_bad')) AS v(id)) "
                "WHERE yingyongid = '820102';",
            ),
            # PG typed string literal prefixes
            (
                "typed_uuid_literal",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (uuid '550e8400-e29b-41d4-a716-446655440000');",
            ),
            (
                "typed_varchar_literal",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES (varchar 'emg_menu_bad');",
            ),
            (
                "typed_varchar_len_literal",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES (varchar(50) 'emg_menu_bad');",
            ),
            (
                "typed_character_varying_literal",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (character varying(50) '66cfc8cda8f56d891effebce112fdccd');",
            ),
            (
                "typed_text_over20_literal",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES (text '123456789012345678901');",
            ),
            (
                "typed_bpchar_literal",
                "INSERT INTO df_zhushuju.gy_zujian (zujianid, caidanid) VALUES (bpchar 'bad_zj', '8208201020000008202');",
            ),
            # PG SUBSTRING(... FROM ... [FOR ...]) and TRIM(... FROM ...)
            (
                "substring_from_for_bad",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (substring('emg_menu_qc_ops_folder' FROM 1 FOR 12));",
            ),
            (
                "substring_from_over20_bad",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (substring('123456789012345678901234' FROM 1 FOR 21));",
            ),
            (
                "substring_from_regex_bad",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (substring('emg_menu_qc_ops_folder' FROM 'emg_[a-z]+'));",
            ),
            (
                "trim_both_from_bad",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (trim(both ' ' FROM 'emg_menu_bad'));",
            ),
            (
                "trim_from_default_bad",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (trim(FROM ' emg_menu_bad '));",
            ),
            (
                "btrim_two_arg_bad",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (btrim(' emg_menu_bad ', ' '));",
            ),
        ]
        for name, sql in blocked:
            with self.subTest(blocked=name):
                self._assert_blocked(sql, name)

        passed = [
            (
                "insert_paren_values_valid",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "(VALUES ('8208201020000008202', '-'));",
            ),
            (
                "insert_paren_select_union_all_valid",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) "
                "(SELECT '8208201020000008202', '-' UNION ALL SELECT '8208201020082020001', '8208201020000008202');",
            ),
            # UPDATE tuple subquery preserving WHERE placeholder guard
            (
                "update_tuple_subquery_guarded_placeholder_valid",
                "UPDATE df_zhushuju.gy_caidan "
                "SET (caidanid, shangjicdid) = ("
                "SELECT '__MENU_ID__', '-' WHERE '__MENU_ID__' NOT LIKE '!_!_%' ESCAPE '!'"
                ") WHERE yingyongid = '820102';",
            ),
            (
                "typed_varchar_valid",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES (varchar(20) '8208201020000008202');",
            ),
            (
                "substring_from_for_valid",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (substring('8208201020000008202' FROM 1 FOR 19));",
            ),
            (
                "trim_both_from_valid",
                "INSERT INTO df_zhushuju.gy_caidan (caidanid) "
                "VALUES (trim(both ' ' FROM ' 8208201020000008202 '));",
            ),
        ]
        for name, sql in passed:
            with self.subTest(passed=name):
                self._assert_passed(sql, name)

    def test_p2_1_added_core_varchar20_columns(self):
        """P2-1: gy_gongneng.shangjignid (allow '-') and gy_caidangjl.gongnengid enforcement."""
        blocked = [
            (
                "gy_gongneng_shangjignid_alpha",
                "INSERT INTO df_zhushuju.gy_gongneng (gongnengid, shangjignid) VALUES ('82020001', 'emg_parent');",
            ),
            (
                "gy_gongneng_shangjignid_over20",
                "UPDATE df_zhushuju.gy_gongneng SET shangjignid = '123456789012345678901' WHERE gongnengid = '82020001';",
            ),
            (
                "gy_gongneng_shangjignid_md5",
                "INSERT INTO df_zhushuju.gy_gongneng (gongnengid, shangjignid) VALUES ('82020001', md5('p'));",
            ),
            (
                "gy_caidangjl_gongnengid_alpha",
                "INSERT INTO df_zhushuju.gy_caidangjl (caidangjlid, yingyongid, gongnengid, caidanid, shunxuhao) "
                "VALUES ('1', '820102', 'emg_func', '8208201020000008202', 1);",
            ),
            (
                "gy_caidangjl_gongnengid_dash_disallowed",
                "INSERT INTO df_zhushuju.gy_caidangjl (caidangjlid, yingyongid, gongnengid, caidanid, shunxuhao) "
                "VALUES ('1', '820102', '-', '8208201020000008202', 1);",
            ),
            (
                "gy_caidangjl_gongnengid_over20",
                "UPDATE df_zhushuju.gy_caidangjl SET gongnengid = '123456789012345678901' WHERE caidangjlid = '1';",
            ),
        ]
        for name, sql in blocked:
            with self.subTest(blocked=name):
                self._assert_blocked(sql, name)

        passed = [
            (
                "gy_gongneng_shangjignid_dash_null_numeric",
                "INSERT INTO df_zhushuju.gy_gongneng (gongnengid, shangjignid) "
                "VALUES ('8202', '-'), ('82020001', '8202'), ('82020002', NULL);",
            ),
            (
                "gy_caidangjl_gongnengid_numeric",
                "INSERT INTO df_zhushuju.gy_caidangjl (caidangjlid, yingyongid, gongnengid, caidanid, shunxuhao) "
                "VALUES ('1', '820102', '82020001', '8208201020082020001', 1);",
            ),
        ]
        for name, sql in passed:
            with self.subTest(passed=name):
                self._assert_passed(sql, name)


if __name__ == "__main__":
    unittest.main()
