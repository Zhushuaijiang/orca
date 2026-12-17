#!/usr/bin/env python3
"""Unit tests for requirement_quality_audit credential safety and EMAIL_MAP invariants."""

from __future__ import annotations

import base64
import contextlib
import importlib.util
import io
import json
import os
import pathlib
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

SKILL_ROOT = pathlib.Path(__file__).resolve().parent.parent
SCRIPT_PATH = SKILL_ROOT / "scripts" / "requirement_quality_audit.py"

FAKE_PG = "FAKE_PG_PASS_UNITTEST_ONLY"
FAKE_MCP = "FAKE_MCP_TOKEN_UNITTEST_ONLY"
FAKE_YX = "FAKE_YUNXIAO_TOKEN_UNITTEST_ONLY"
FAKE_SMTP = "FAKE_SMTP_PASS_UNITTEST_ONLY"


def load_audit_module():
    spec = importlib.util.spec_from_file_location("requirement_quality_audit", SCRIPT_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


def reset_module_state(mod) -> None:
    mod._ACTIVE_SECRETS.clear()
    mod._ENV_FILE_CACHE = None
    mod._ENV_FILE_CACHE_PATH = None
    mod._his_agent_client = None


class RequirementQualityAuditSecurityTest(unittest.TestCase):
    def setUp(self) -> None:
        self.mod = load_audit_module()
        reset_module_state(self.mod)

    def test_missing_required_env_vars_fail_closed_in_cli(self) -> None:
        clean_env = {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "HOME": tempfile.mkdtemp(prefix="req-audit-empty-home-"),
        }
        try:
            proc = subprocess.run(
                [sys.executable, str(SCRIPT_PATH), "--dry-run"],
                env=clean_env,
                capture_output=True,
                text=True,
                timeout=15,
            )
            self.assertEqual(proc.returncode, 2)
            self.assertIn("REQ_AUDIT_PG_PASS", proc.stderr)
            self.assertIn("REQ_AUDIT_HIS_MCP_TOKEN", proc.stderr)
            self.assertIn("YUNXIAO_ACCESS_TOKEN", proc.stderr)
            self.assertNotIn("Traceback", proc.stderr)

            proc_report = subprocess.run(
                [sys.executable, str(SCRIPT_PATH), "--report-only"],
                env=clean_env,
                capture_output=True,
                text=True,
                timeout=15,
            )
            self.assertEqual(proc_report.returncode, 2)
            self.assertIn("REQ_AUDIT_PG_PASS", proc_report.stderr)
            self.assertNotIn("REQ_AUDIT_HIS_MCP_TOKEN", proc_report.stderr)
            self.assertNotIn("YUNXIAO_ACCESS_TOKEN", proc_report.stderr)

            proc_no_ai = subprocess.run(
                [sys.executable, str(SCRIPT_PATH), "--dry-run", "--no-analysis"],
                env=clean_env,
                capture_output=True,
                text=True,
                timeout=15,
            )
            self.assertEqual(proc_no_ai.returncode, 2)
            self.assertIn("REQ_AUDIT_PG_PASS", proc_no_ai.stderr)
            self.assertIn("YUNXIAO_ACCESS_TOKEN", proc_no_ai.stderr)
            self.assertNotIn("REQ_AUDIT_HIS_MCP_TOKEN", proc_no_ai.stderr)
        finally:
            pathlib.Path(clean_env["HOME"]).rmdir()

    def test_env_file_permission_gate_and_precedence(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            env_path = pathlib.Path(td) / "creds.env"
            env_path.write_text(
                f"# comment\n"
                f"REQ_AUDIT_PG_PASS={FAKE_PG}\n"
                f"export REQ_AUDIT_HIS_MCP_TOKEN='{FAKE_MCP}'\n"
                f'YUNXIAO_ACCESS_TOKEN="{FAKE_YX}"\n',
                encoding="utf-8",
            )
            if os.name == "posix":
                os.chmod(env_path, 0o644)
                with mock.patch.dict(os.environ, {"REQ_AUDIT_ENV_FILE": str(env_path)}, clear=True):
                    reset_module_state(self.mod)
                    with self.assertRaises(self.mod.CredentialConfigError) as ctx:
                        self.mod.validate_required_credentials(config={})
                    self.assertIn("0600", str(ctx.exception))
                    self.assertNotIn(FAKE_PG, str(ctx.exception))
                    self.assertNotIn(FAKE_MCP, str(ctx.exception))

            os.chmod(env_path, 0o600)
            override_pg = "FAKE_OVERRIDE_PG_UNITTEST_ONLY"
            with mock.patch.dict(
                os.environ,
                {"REQ_AUDIT_ENV_FILE": str(env_path), "REQ_AUDIT_PG_PASS": override_pg},
                clear=True,
            ):
                reset_module_state(self.mod)
                self.mod.validate_required_credentials(config={})
                self.assertEqual(self.mod.get_env_setting("REQ_AUDIT_PG_PASS"), override_pg)
                self.assertEqual(self.mod.get_env_setting("REQ_AUDIT_HIS_MCP_TOKEN"), FAKE_MCP)
                self.assertEqual(self.mod.get_env_setting("YUNXIAO_ACCESS_TOKEN"), FAKE_YX)

            missing_path = pathlib.Path(td) / "nonexistent.env"
            with mock.patch.dict(os.environ, {"REQ_AUDIT_ENV_FILE": str(missing_path)}, clear=True):
                reset_module_state(self.mod)
                with self.assertRaises(self.mod.CredentialConfigError):
                    self.mod.validate_required_credentials(config={})

    def test_reject_query_token_in_his_mcp_url(self) -> None:
        bad_urls = [
            f"http://192.168.1.10:9020/mcp?t={FAKE_MCP}",
            f"http://192.168.1.10:9020/mcp?access_token={FAKE_MCP}",
            f"http://192.168.1.10:9020/mcp?key={FAKE_MCP}",
            f"http://192.168.1.10:9020/mcp?secret={FAKE_MCP}",
            f"http://192.168.1.10:9020/mcp?password={FAKE_MCP}",
            f"http://192.168.1.10:9020/mcp?passwd={FAKE_MCP}",
            f"http://192.168.1.10:9020/mcp?pwd={FAKE_MCP}",
            f"http://bot:{FAKE_MCP}@192.168.1.10:9020/mcp",
        ]
        for bad_url in bad_urls:
            with mock.patch.dict(
                os.environ,
                {"REQ_AUDIT_PG_PASS": FAKE_PG, "REQ_AUDIT_HIS_MCP_URL": bad_url, "REQ_AUDIT_HIS_MCP_TOKEN": FAKE_MCP},
                clear=True,
            ):
                reset_module_state(self.mod)
                with self.assertRaises(self.mod.CredentialConfigError) as ctx:
                    self.mod.get_his_agent_mcp_url()
                self.assertNotIn(FAKE_MCP, str(ctx.exception))

    def test_empty_pg_port_env_defaults_safely_on_import(self) -> None:
        for raw_val in ("", "   "):
            with mock.patch.dict(os.environ, {"REQ_AUDIT_PG_PORT": raw_val}, clear=False):
                reloaded = load_audit_module()
                self.assertEqual(reloaded.PG_PORT, 5432)

    def test_smtp_config_normalizes_email_cc_str_and_list(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=True):
            reset_module_state(self.mod)
            cfg_str = self.mod.get_smtp_config({"emailCc": "a@df-mic.com, b@df-mic.com; c@df-mic.com ; "})
            self.assertEqual(cfg_str["cc"], ["a@df-mic.com", "b@df-mic.com", "c@df-mic.com"])
            cfg_empty = self.mod.get_smtp_config({"emailCc": ""})
            self.assertEqual(cfg_empty["cc"], [])
            cfg_list = self.mod.get_smtp_config({"emailCc": ["x@df-mic.com", "  ", "y@df-mic.com"]})
            self.assertEqual(cfg_list["cc"], ["x@df-mic.com", "y@df-mic.com"])
            cfg_default = self.mod.get_smtp_config({})
            self.assertEqual(cfg_default["cc"], ["chenbin@df-mic.com", "yangyan@df-mic.com"])

    def test_mcp_invalid_json_and_comment_fail_redaction(self) -> None:
        class BadJsonResp:
            headers = {}

            def read(self) -> bytes:
                return f"<html>bad gateway token={FAKE_YX}</html>".encode("utf-8")

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        client = self.mod.YunxiaoMcp("https://openapi-rdc.aliyuncs.com/ai/mcp", FAKE_YX)
        with mock.patch.object(self.mod.urllib.request, "urlopen", return_value=BadJsonResp()):
            with self.assertRaises(RuntimeError) as ctx:
                client.call("create_work_item_comment", {})
        self.assertNotIn(FAKE_YX, str(ctx.exception))

        # Verify main() [COMMENT FAIL] and [AI COMMENT FAIL] handlers wrap exceptions with redact_secrets
        src = SCRIPT_PATH.read_text(encoding="utf-8")
        for tag in ("[COMMENT FAIL]", "[AI COMMENT FAIL]"):
            matching = [ln for ln in src.splitlines() if tag in ln]
            self.assertTrue(matching, f"missing {tag}")
            for ln in matching:
                self.assertIn("redact_secrets(", ln)

        # Also verify redact_secrets scrubs registered token in comment error strings
        self.mod._register_secret(FAKE_YX)
        redacted = self.mod.redact_secrets(f"comment error Authorization: Bearer {FAKE_YX} raw={FAKE_YX}")
        self.assertNotIn(FAKE_YX, redacted)
        self.assertIn("<REDACTED>", redacted)

    def test_pg_exec_zero_argv_and_redacted_stderr(self) -> None:
        captured: dict[str, object] = {}

        def fake_run(cmd, input=None, capture_output=True, text=True, timeout=None):
            captured["cmd"] = cmd
            captured["input"] = input
            return subprocess.CompletedProcess(
                cmd, 1, stdout="", stderr=f"FATAL: auth failed for PGPASSWORD={FAKE_PG} raw={FAKE_PG}"
            )

        with mock.patch.dict(os.environ, {"REQ_AUDIT_PG_PASS": FAKE_PG}, clear=True):
            reset_module_state(self.mod)
            with mock.patch.object(subprocess, "run", side_effect=fake_run):
                err_buf = io.StringIO()
                with contextlib.redirect_stderr(err_buf):
                    ok = self.mod.pg_check()

        self.assertFalse(ok)
        joined_argv = " ".join(str(x) for x in captured["cmd"])
        self.assertNotIn(FAKE_PG, joined_argv)
        self.assertNotIn(base64.b64encode(FAKE_PG.encode()).decode(), joined_argv)
        payload = json.loads(str(captured["input"]))
        self.assertEqual(payload["pg_pass"], FAKE_PG)
        self.assertEqual(payload["sql"], "SELECT 1;")
        self.assertNotIn(FAKE_PG, err_buf.getvalue())
        self.assertIn("<REDACTED>", err_buf.getvalue())

    def test_remote_psql_runner_shell_roundtrip_without_argv_secret(self) -> None:
        if os.name != "posix":
            self.skipTest("POSIX shell check")
        with tempfile.TemporaryDirectory() as td:
            stub_psql = pathlib.Path(td) / "psql"
            stub_psql.write_text(
                "#!/usr/bin/env python3\n"
                "import json, os, sys\n"
                "print(json.dumps({'argv': sys.argv[1:], 'pgpass_set': os.environ.get('PGPASSWORD') == 'FAKE_PG_PASS_UNITTEST_ONLY', 'stdin': sys.stdin.read()}))\n",
                encoding="utf-8",
            )
            os.chmod(stub_psql, stat.S_IRWXU)
            payload = json.dumps(
                {
                    "pg_host": "127.0.0.1",
                    "pg_port": 5432,
                    "pg_user": "dfhis_bot_direct",
                    "pg_db": "dfhis_bot_direct",
                    "pg_pass": FAKE_PG,
                    "sql": "SELECT 1;",
                }
            )
            env = os.environ.copy()
            env["PATH"] = f"{td}:{env.get('PATH', '')}"
            proc = subprocess.run(
                ["sh", "-c", self.mod._REMOTE_PSQL_CMD],
                input=payload,
                env=env,
                capture_output=True,
                text=True,
                timeout=15,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr)
            info = json.loads(proc.stdout.strip())
            self.assertTrue(info["pgpass_set"])
            self.assertEqual(info["stdin"], "SELECT 1;")
            self.assertNotIn(FAKE_PG, " ".join(info["argv"]))

    def test_his_agent_mcp_uses_bearer_header_and_redacts_errors(self) -> None:
        requests_seen = []

        class FakeResp:
            headers = {"Mcp-Session-Id": "sess-1"}

            def __init__(self, body: str):
                self._body = body

            def read(self) -> bytes:
                return self._body.encode("utf-8")

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        def fake_urlopen(req, timeout=None):
            requests_seen.append(req)
            body = json.loads(req.data.decode("utf-8"))
            method = body.get("method")
            if method == "initialize":
                return FakeResp(json.dumps({"jsonrpc": "2.0", "id": 1, "result": {}}))
            if method == "notifications/initialized":
                return FakeResp("")
            raise RuntimeError(
                f"boom url=http://192.168.1.10:9020/mcp?t={FAKE_MCP} Authorization: Bearer {FAKE_MCP}"
            )

        with mock.patch.dict(os.environ, {"REQ_AUDIT_HIS_MCP_TOKEN": FAKE_MCP}, clear=True):
            reset_module_state(self.mod)
            out_buf = io.StringIO()
            with mock.patch.object(self.mod.urllib.request, "urlopen", side_effect=fake_urlopen):
                with contextlib.redirect_stdout(out_buf):
                    res = self.mod.analyze_with_dfhis_agent("标题", "描述", "门诊")

        self.assertIsNone(res)
        self.assertGreaterEqual(len(requests_seen), 3)
        for req in requests_seen:
            self.assertEqual(req.full_url, "http://192.168.1.10:9020/mcp")
            self.assertNotIn("?t=", req.full_url)
            self.assertEqual(req.get_header("Authorization"), f"Bearer {FAKE_MCP}")
        call_payload = json.loads(requests_seen[-1].data.decode("utf-8"))
        self.assertEqual(call_payload["params"]["arguments"]["mcp_token"], FAKE_MCP)
        logged = out_buf.getvalue()
        self.assertNotIn(FAKE_MCP, logged)
        self.assertIn("<REDACTED>", logged)

    def test_send_emails_zero_argv_and_redacts_failure(self) -> None:
        captured: dict[str, object] = {}

        def fake_run(cmd, input=None, capture_output=True, text=True, timeout=None):
            captured["cmd"] = cmd
            captured["input"] = input
            return subprocess.CompletedProcess(
                cmd, 1, stdout="", stderr=f"SMTPAuthenticationError: {FAKE_SMTP}"
            )

        sample_fail = [
            {
                "creator": "竺帅江",
                "serialNumber": "ORIGIN-99999",
                "subject": "测试需求",
                "total": 35,
            },
            {
                "creator": "杨国栋",
                "serialNumber": "ORIGIN-99998",
                "subject": "已离职人员安全跳过",
                "total": 20,
            },
            {
                "creator": "未知地区实施-张三",
                "serialNumber": "ORIGIN-99997",
                "subject": "未映射人员安全跳过",
                "total": 25,
            },
        ]
        with mock.patch.dict(
            os.environ,
            {"REQ_AUDIT_SMTP_USER": "sender@df-mic.com", "REQ_AUDIT_SMTP_PASS": FAKE_SMTP},
            clear=True,
        ):
            reset_module_state(self.mod)
            out_buf = io.StringIO()
            with mock.patch.object(self.mod, "load_config", return_value={}):
                with mock.patch.object(self.mod, "pg_query_rows", return_value=[]):
                    with mock.patch.object(subprocess, "run", side_effect=fake_run):
                        with contextlib.redirect_stdout(out_buf):
                            sent, recipients = self.mod.send_emails(sample_fail)

        self.assertEqual(sent, 0)
        self.assertEqual(recipients, [])
        joined_argv = " ".join(str(x) for x in captured["cmd"])
        self.assertNotIn(FAKE_SMTP, joined_argv)
        self.assertNotIn(base64.b64encode(FAKE_SMTP.encode()).decode(), joined_argv)
        payload = json.loads(str(captured["input"]))
        self.assertEqual(payload["smtp_pass"], FAKE_SMTP)
        self.assertEqual(payload["to"], "zhushuaijiang@df-mic.com")
        self.assertNotIn(FAKE_SMTP, out_buf.getvalue())
        self.assertIn("<REDACTED>", out_buf.getvalue())

    def test_email_map_excludes_resigned_and_safe_get(self) -> None:
        for name in ("杨国栋", "陆继勇", "陈洁", "周鹏"):
            self.assertNotIn(name, self.mod.EMAIL_MAP)
            self.assertIsNone(self.mod.EMAIL_MAP.get(name))
        self.assertIsNone(self.mod.EMAIL_MAP.get("不存在的提单人"))
        self.assertEqual(self.mod.EMAIL_MAP.get("竺帅江"), "zhushuaijiang@df-mic.com")


class RequirementQualityAuditReliabilityTest(unittest.TestCase):
    def setUp(self) -> None:
        self.mod = load_audit_module()
        reset_module_state(self.mod)

    def test_get_analysis_from_pg_handles_pipes_quotes_newlines_and_nulls(self) -> None:
        captured_sql: list[str] = []
        tricky_row = {
            "module_ownership": '门诊病历|质控评分 "v2"',
            "business_risks": "风险A | 风险B\n第二行含\\反斜杠与\"引号\"",
            "improvement_suggestions": (
                "开发前需现场明确——①打回动作（zhiKongZt 22/23 | zhengGaiZt 3）\n"
                "②解除时限白名单"
            ),
            "business_score": 4,
        }

        def fake_pg_exec(sql: str, timeout: int = 60):
            captured_sql.append(sql)
            return json.dumps([tricky_row], ensure_ascii=False) + "\n", "", 0

        with mock.patch.object(self.mod, "pg_exec", side_effect=fake_pg_exec):
            got = self.mod.get_analysis_from_pg("ORIGIN-11886")

        self.assertIsNotNone(got)
        assert got is not None
        self.assertEqual(got["module"], tricky_row["module_ownership"])
        self.assertEqual(got["business_risks"], tricky_row["business_risks"])
        self.assertEqual(got["improvement"], tricky_row["improvement_suggestions"])
        self.assertEqual(got["business_score"], 4)
        self.assertIn("json_agg", captured_sql[0])
        self.assertIn("row_to_json", captured_sql[0])

        # NULL fields and non-numeric / empty business_score must not crash
        null_row = {
            "module_ownership": None,
            "business_risks": None,
            "improvement_suggestions": None,
            "business_score": None,
        }
        with mock.patch.object(
            self.mod,
            "pg_exec",
            return_value=(json.dumps([null_row]) + "\n", "", 0),
        ):
            got_null = self.mod.get_analysis_from_pg("ORIGIN-11887")
        self.assertEqual(
            got_null,
            {"module": "", "business_risks": "", "improvement": "", "business_score": 0},
        )

        bad_score_row = {
            "module_ownership": "病区护士站",
            "business_risks": "中",
            "improvement_suggestions": "补充截图",
            "business_score": "非数字分值",
        }
        with mock.patch.object(
            self.mod,
            "pg_exec",
            return_value=(json.dumps([bad_score_row], ensure_ascii=False) + "\n", "", 0),
        ):
            got_bad = self.mod.get_analysis_from_pg("ORIGIN-11888")
        assert got_bad is not None
        self.assertEqual(got_bad["business_score"], 0)

        # Empty array / PG failure -> None
        with mock.patch.object(self.mod, "pg_exec", return_value=("[]\n", "", 0)):
            self.assertIsNone(self.mod.get_analysis_from_pg("ORIGIN-00000"))
        with mock.patch.object(self.mod, "pg_exec", return_value=("", "connection failed", 1)):
            err_buf = io.StringIO()
            with contextlib.redirect_stderr(err_buf):
                self.assertIsNone(self.mod.get_analysis_from_pg("ORIGIN-00001"))

    def test_fetch_all_origins_uses_per_page_and_paginates_multiple_pages(self) -> None:
        import datetime as dt

        now_ms = int(dt.datetime.now().timestamp() * 1000)
        calls: list[dict] = []

        def make_item(idx: int, *, status: str = "新", prefix: str = "ORIGIN-", age_days: int = 1) -> dict:
            return {
                "id": f"id-{idx}",
                "serialNumber": f"{prefix}{12000 - idx}",
                "status": {"name": status},
                "gmtCreate": now_ms - age_days * 86400 * 1000,
            }

        page1 = [make_item(i, status="已关闭" if i % 10 == 0 else "新") for i in range(1, 51)]
        page2 = [make_item(i, prefix="OTHER-" if i == 55 else "ORIGIN-") for i in range(51, 101)]
        page3 = [make_item(i) for i in range(101, 113)]
        pages = {1: page1, 2: page2, 3: page3}

        class FakeClient:
            def call(self, name: str, arguments: dict):
                self.last_tool = name
                calls.append(dict(arguments))
                return {"items": pages.get(arguments["page"], [])}

        client = FakeClient()
        out_buf = io.StringIO()
        with mock.patch.object(self.mod.time, "sleep", return_value=None):
            with contextlib.redirect_stdout(out_buf):
                items = self.mod.fetch_all_origins(client, days=7)

        self.assertEqual(len(calls), 3)
        for idx, arg in enumerate(calls, 1):
            self.assertEqual(arg["page"], idx)
            self.assertEqual(arg["perPage"], self.mod.PAGE_SIZE)
            self.assertNotIn("pageSize", arg)
            self.assertEqual(arg["orderBy"], "gmtCreate")
            self.assertEqual(arg["sort"], "desc")
        # 50 (minus 5 closed) + 50 (minus 1 OTHER-) + 12 = 106
        self.assertEqual(len(items), 106)

    def test_fetch_all_origins_stops_at_7day_cutoff_even_on_closed_item(self) -> None:
        import datetime as dt

        now_ms = int(dt.datetime.now().timestamp() * 1000)
        calls: list[dict] = []

        def make_item(idx: int, age_days: int, status: str = "新") -> dict:
            return {
                "id": f"id-{idx}",
                "serialNumber": f"ORIGIN-{13000 - idx}",
                "status": {"name": status},
                "gmtCreate": now_ms - age_days * 86400 * 1000,
            }

        # Page 1: 50 recent items
        page1 = [make_item(i, age_days=2) for i in range(1, 51)]
        # Page 2: 5 recent items followed by an OLD CLOSED item (must still trigger cutoff!)
        page2 = [make_item(i, age_days=5) for i in range(51, 56)] + [
            make_item(i, age_days=10, status="已关闭") for i in range(56, 101)
        ]

        class FakeClient:
            def call(self, name: str, arguments: dict):
                calls.append(dict(arguments))
                if arguments["page"] == 1:
                    return {"items": page1}
                if arguments["page"] == 2:
                    return {"items": page2}
                raise AssertionError("Should not request page 3 after 7-day cutoff")

        out_buf = io.StringIO()
        with mock.patch.object(self.mod.time, "sleep", return_value=None):
            with contextlib.redirect_stdout(out_buf):
                items = self.mod.fetch_all_origins(FakeClient(), days=7)

        self.assertEqual(len(calls), 2)
        self.assertEqual(len(items), 55)

    def test_fetch_all_origins_terminates_on_empty_duplicate_and_depth_cap(self) -> None:
        import datetime as dt

        now_ms = int(dt.datetime.now().timestamp() * 1000)

        # 1) Empty page 1
        class EmptyClient:
            def __init__(self) -> None:
                self.count = 0

            def call(self, name: str, arguments: dict):
                self.count += 1
                return {"items": []}

        empty_client = EmptyClient()
        self.assertEqual(self.mod.fetch_all_origins(empty_client, days=7), [])
        self.assertEqual(empty_client.count, 1)

        # 2) Stuck server repeating same page IDs -> terminates cleanly without duplicates
        same_page = [
            {
                "id": f"dup-{i}",
                "serialNumber": f"ORIGIN-{14000 - i}",
                "status": {"name": "新"},
                "gmtCreate": now_ms - 3600 * 1000,
            }
            for i in range(50)
        ]

        class StuckClient:
            def __init__(self) -> None:
                self.pages: list[int] = []

            def call(self, name: str, arguments: dict):
                self.pages.append(arguments["page"])
                return {"items": same_page}

        stuck_client = StuckClient()
        with mock.patch.object(self.mod.time, "sleep", return_value=None):
            with contextlib.redirect_stdout(io.StringIO()):
                dup_items = self.mod.fetch_all_origins(stuck_client, days=7)
        self.assertEqual(stuck_client.pages, [1, 2])
        self.assertEqual(len(dup_items), 50)

        # 3) Deep paging cap (page * perPage <= MAX_SEARCH_DEPTH)
        class InfiniteClient:
            def __init__(self) -> None:
                self.pages: list[int] = []

            def call(self, name: str, arguments: dict):
                p = arguments["page"]
                self.pages.append(p)
                return {
                    "items": [
                        {
                            "id": f"p{p}-{i}",
                            "serialNumber": f"ORIGIN-{p * 100 + i}",
                            "status": {"name": "新"},
                            "gmtCreate": now_ms - 3600 * 1000,
                        }
                        for i in range(self.mod_page_size)
                    ]
                }

        inf_client = InfiniteClient()
        inf_client.mod_page_size = 50
        with mock.patch.object(self.mod, "MAX_SEARCH_DEPTH", 100):
            with mock.patch.object(self.mod.time, "sleep", return_value=None):
                with contextlib.redirect_stdout(io.StringIO()):
                    capped_items = self.mod.fetch_all_origins(inf_client, days=0)
        self.assertEqual(inf_client.pages, [1, 2])
        self.assertEqual(len(capped_items), 100)

    def test_main_isolates_item_errors_and_skips_detail_fetch_failures(self) -> None:
        good_html = json.dumps(
            {
                "htmlValue": (
                    "<p>需求或问题描述</p>"
                    "<p>在住院医生站医嘱开立页面点击保存按钮后，需要校验药品规格字段并在列表弹窗提示具体原因，"
                    "方便医生快速核对执行科室与用法。</p>"
                    "<p>目标</p>"
                    "<p>保存前拦截异常医嘱并明确提示缺失字段，避免错误提交。</p>"
                    "<p>提出科室/角色</p>"
                    "<p>心内科住院医生</p>"
                    "<p>相关材料</p>"
                    "<p>见附件说明</p>"
                )
            },
            ensure_ascii=False,
        )

        items = [
            {
                "id": "w1",
                "serialNumber": "ORIGIN-99001",
                "subject": "详情拉取失败应跳过",
                "creator": {"id": "u1", "name": "测试甲"},
                "status": {"name": "新"},
                "customFieldValues": [{"fieldName": "系统", "values": [{"displayValue": "住院"}]}],
            },
            {
                "id": "w2",
                "serialNumber": "ORIGIN-99002",
                "subject": "历史分析读库异常应降级重算",
                "creator": {"id": "u2", "name": "测试乙"},
                "status": {"name": "新"},
                "customFieldValues": [{"fieldName": "系统", "values": [{"displayValue": "住院"}]}],
            },
            {
                "id": "w3",
                "serialNumber": "ORIGIN-99003",
                "subject": "正常复用历史分析完成收尾",
                "creator": {"id": "u3", "name": "测试丙"},
                "status": {"name": "新"},
                "customFieldValues": [{"fieldName": "系统", "values": [{"displayValue": "门诊"}]}],
            },
        ]

        saved_items: list[str] = []
        saved_analyses: list[str] = []
        updated_runs: list[tuple] = []

        class FakeMcp:
            def initialize(self):
                pass

            def call(self, name: str, arguments: dict):
                raise AssertionError(f"Unexpected MCP call: {name}")

        def fake_get_full(client, item_id: str):
            if item_id == "w1":
                raise RuntimeError("Connection refused")
            return {"id": item_id, "description": good_html}

        def fake_get_analysis(sn: str):
            if sn == "ORIGIN-99002":
                raise ValueError("simulated malformed analysis row")
            if sn == "ORIGIN-99003":
                return {
                    "module": "门诊医生站",
                    "business_risks": "低风险",
                    "improvement": "无",
                    "business_score": 4,
                }
            return None

        def fake_save_item(run_id: int, result: dict) -> int:
            saved_items.append(result["serialNumber"])
            return len(saved_items)

        def fake_save_analysis(sn: str, item_db_id: int, analysis: dict):
            saved_analyses.append(sn)

        def fake_update_run(*args, **kwargs):
            updated_runs.append(args)

        with tempfile.TemporaryDirectory() as td:
            cache_dir = pathlib.Path(td)
            out_buf = io.StringIO()
            with mock.patch.dict(
                os.environ,
                {
                    "REQ_AUDIT_PG_PASS": FAKE_PG,
                    "REQ_AUDIT_HIS_MCP_TOKEN": FAKE_MCP,
                    "YUNXIAO_ACCESS_TOKEN": FAKE_YX,
                },
                clear=True,
            ):
                reset_module_state(self.mod)
                with (
                    mock.patch.object(sys, "argv", ["requirement_quality_audit.py", "--dry-run"]),
                    mock.patch.object(self.mod, "CACHE_DIR", cache_dir),
                    mock.patch.object(self.mod, "pg_check", return_value=True),
                    mock.patch.object(self.mod, "create_audit_run", return_value=999),
                    mock.patch.object(self.mod, "make_mcp_client", return_value=FakeMcp()),
                    mock.patch.object(self.mod, "fetch_all_origins", return_value=items),
                    mock.patch.object(self.mod, "get_full_work_item", side_effect=fake_get_full),
                    mock.patch.object(self.mod, "get_attachment_count", return_value=1),
                    mock.patch.object(self.mod, "save_audit_item", side_effect=fake_save_item),
                    mock.patch.object(self.mod, "get_analysis_from_pg", side_effect=fake_get_analysis),
                    mock.patch.object(
                        self.mod,
                        "analyze_with_dfhis_agent",
                        return_value={
                            "module": "住院医生站",
                            "business_risks": "需核对校验顺序",
                            "improvement": "明确提示文案",
                            "business_score": 4,
                        },
                    ) as mock_ai,
                    mock.patch.object(self.mod, "save_audit_analysis", side_effect=fake_save_analysis),
                    mock.patch.object(self.mod, "update_audit_run", side_effect=fake_update_run),
                    mock.patch.object(self.mod.time, "sleep", return_value=None),
                    contextlib.redirect_stdout(out_buf),
                ):
                    self.mod.main()

            stdout = out_buf.getvalue()
            # Item 1 skipped (not scored, not saved to PG)
            self.assertEqual(saved_items, ["ORIGIN-99002", "ORIGIN-99003"])
            # Item 2 degraded from PG read exception to AI analysis; Item 3 reused PG analysis
            self.assertEqual(mock_ai.call_count, 1)
            self.assertEqual(saved_analyses, ["ORIGIN-99002"])
            # Batch finished cleanly and generated report
            self.assertEqual(len(updated_runs), 1)
            self.assertEqual(updated_runs[0][1], 2)  # total_count == 2 (w1 skipped)
            self.assertIn("[SKIP] 获取详情失败", stdout)
            self.assertIn("[PG WARN] ORIGIN-99002 读取历史AI分析异常", stdout)
            self.assertIn("完成！详细报告见", stdout)
            self.assertTrue((cache_dir / "audit_report.md").exists())
            self.assertTrue((cache_dir / "audit_results.json").exists())

    def test_main_outer_item_exception_and_all_pass_comment_mode(self) -> None:
        good_html = json.dumps(
            {
                "htmlValue": (
                    "<p>需求或问题描述</p>"
                    "<p>在门诊医生站处方开立页面点击保存按钮时需要校验医保编码并在弹窗提示详细信息，"
                    "避免收费时报错导致患者二次排队。</p>"
                    "<p>目标</p>"
                    "<p>保存前完成医保编码校验并提示具体缺失项。</p>"
                    "<p>提出科室/角色</p>"
                    "<p>门诊医生</p>"
                    "<p>相关材料</p>"
                    "<p>截图已附</p>"
                )
            },
            ensure_ascii=False,
        )
        items = [
            {
                "id": "w-bad",
                "serialNumber": "ORIGIN-99101",
                "subject": "触发未知单条异常",
                "creator": {"id": "u1", "name": "测试甲"},
                "status": {"name": "新"},
                "customFieldValues": [{"fieldName": "系统", "values": [{"displayValue": "门诊"}]}],
            },
            {
                "id": "w-ok",
                "serialNumber": "ORIGIN-99102",
                "subject": "全达标场景发AI分析评论不崩",
                "creator": {"id": "u2", "name": "测试乙"},
                "status": {"name": "新"},
                "customFieldValues": [{"fieldName": "系统", "values": [{"displayValue": "门诊"}]}],
            },
        ]

        comment_calls: list[dict] = []

        class FakeMcp:
            def initialize(self):
                pass

            def call(self, name: str, arguments: dict):
                if name == "create_work_item_comment":
                    comment_calls.append(arguments)
                    return {"ok": True}
                raise AssertionError(f"Unexpected MCP call: {name}")

        real_score = self.mod.score_requirement

        def flaky_score(item, sections, att_count):
            if item.get("serialNumber") == "ORIGIN-99101":
                raise RuntimeError("unexpected scoring failure")
            return real_score(item, sections, att_count)

        with tempfile.TemporaryDirectory() as td:
            cache_dir = pathlib.Path(td)
            out_buf = io.StringIO()
            with mock.patch.dict(
                os.environ,
                {
                    "REQ_AUDIT_PG_PASS": FAKE_PG,
                    "REQ_AUDIT_HIS_MCP_TOKEN": FAKE_MCP,
                    "YUNXIAO_ACCESS_TOKEN": FAKE_YX,
                },
                clear=True,
            ):
                reset_module_state(self.mod)
                with (
                    mock.patch.object(sys, "argv", ["requirement_quality_audit.py", "--comment"]),
                    mock.patch.object(self.mod, "CACHE_DIR", cache_dir),
                    mock.patch.object(self.mod, "pg_check", return_value=True),
                    mock.patch.object(self.mod, "create_audit_run", return_value=1000),
                    mock.patch.object(self.mod, "make_mcp_client", return_value=FakeMcp()),
                    mock.patch.object(self.mod, "fetch_all_origins", return_value=items),
                    mock.patch.object(
                        self.mod,
                        "get_full_work_item",
                        side_effect=lambda c, wid: {"id": wid, "description": good_html},
                    ),
                    mock.patch.object(self.mod, "get_attachment_count", return_value=1),
                    mock.patch.object(self.mod, "score_requirement", side_effect=flaky_score),
                    mock.patch.object(self.mod, "save_audit_item", return_value=1),
                    mock.patch.object(
                        self.mod,
                        "get_analysis_from_pg",
                        return_value={
                            "module": "门诊医生站",
                            "business_risks": "低",
                            "improvement": "无",
                            "business_score": 4,
                        },
                    ),
                    mock.patch.object(self.mod, "was_notified", return_value=False),
                    mock.patch.object(self.mod, "record_notification", return_value=None),
                    mock.patch.object(self.mod, "update_audit_run", return_value=None),
                    mock.patch.object(self.mod.time, "sleep", return_value=None),
                    contextlib.redirect_stdout(out_buf),
                ):
                    self.mod.main()

            stdout = out_buf.getvalue()
            self.assertIn("[ITEM ERROR]", stdout)
            self.assertIn("ORIGIN-99101", stdout)
            self.assertEqual(len(comment_calls), 1)
            self.assertEqual(comment_calls[0]["workItemId"], "w-ok")
            self.assertIn("【HIS业务分析（AI）】", comment_calls[0]["content"])
            self.assertIn("完成！详细报告见", stdout)

    def test_analyze_with_dfhis_agent_sends_unique_session_id_per_item(self) -> None:
        captured_args: list[dict] = []

        class FakeAgentClient:
            def call(self, name: str, arguments: dict):
                self.tool = name
                captured_args.append(dict(arguments))
                return {
                    "result": (
                        "涉及模块：病区护士站\n"
                        "业务风险：低风险\n"
                        "补充建议：补充字段口径\n"
                        "业务评分：4"
                    )
                }

        with mock.patch.dict(os.environ, {"REQ_AUDIT_HIS_MCP_TOKEN": FAKE_MCP}, clear=True):
            reset_module_state(self.mod)
            with mock.patch.object(self.mod, "get_his_agent_client", return_value=FakeAgentClient()):
                r1 = self.mod.analyze_with_dfhis_agent("标题1", "描述1", "住院", serial_number="ORIGIN-11906")
                r2 = self.mod.analyze_with_dfhis_agent("标题2", "描述2", "住院", serial_number="ORIGIN-11888")
                r3 = self.mod.analyze_with_dfhis_agent("标题3", "描述3", "住院", serial_number="ORIGIN-11906")

        self.assertIsNotNone(r1)
        self.assertIsNotNone(r2)
        self.assertIsNotNone(r3)
        self.assertEqual(len(captured_args), 3)
        sids = [a.get("session_id", "") for a in captured_args]
        self.assertTrue(all(s.startswith("req-audit-") for s in sids))
        self.assertIn("ORIGIN-11906", sids[0])
        self.assertIn("ORIGIN-11888", sids[1])
        self.assertEqual(len(set(sids)), 3)  # Even same SN across calls gets distinct session_id
        for sid in sids:
            self.assertNotIn(FAKE_MCP, sid)
            self.assertNotIn(FAKE_PG, sid)

    def test_error_json_detail_objects_are_skipped_without_scoring_or_commenting(self) -> None:
        bad_payloads = {
            "w-err1": {"error": "rate_limit_exceeded", "code": 429},
            "w-err2": {"code": 500, "message": "internal server error"},
            "w-err3": {"raw_text": "<html>502 Bad Gateway</html>"},
            "w-err4": {},
        }
        items = [
            {
                "id": wid,
                "serialNumber": f"ORIGIN-9920{idx}",
                "subject": f"错误详情样本{idx}",
                "creator": {"id": f"u{idx}", "name": "测试员"},
                "status": {"name": "新"},
                "customFieldValues": [{"fieldName": "系统", "values": [{"displayValue": "住院"}]}],
            }
            for idx, wid in enumerate(bad_payloads.keys(), 1)
        ]

        saved_items: list[str] = []
        comment_calls: list[dict] = []

        class FakeMcp:
            def initialize(self):
                pass

            def call(self, name: str, arguments: dict):
                if name == "create_work_item_comment":
                    comment_calls.append(arguments)
                return {}

        with tempfile.TemporaryDirectory() as td:
            cache_dir = pathlib.Path(td)
            out_buf = io.StringIO()
            with mock.patch.dict(
                os.environ,
                {
                    "REQ_AUDIT_PG_PASS": FAKE_PG,
                    "REQ_AUDIT_HIS_MCP_TOKEN": FAKE_MCP,
                    "YUNXIAO_ACCESS_TOKEN": FAKE_YX,
                },
                clear=True,
            ):
                reset_module_state(self.mod)
                with (
                    mock.patch.object(sys, "argv", ["requirement_quality_audit.py", "--comment", "--no-analysis"]),
                    mock.patch.object(self.mod, "CACHE_DIR", cache_dir),
                    mock.patch.object(self.mod, "pg_check", return_value=True),
                    mock.patch.object(self.mod, "create_audit_run", return_value=1001),
                    mock.patch.object(self.mod, "make_mcp_client", return_value=FakeMcp()),
                    mock.patch.object(self.mod, "fetch_all_origins", return_value=items),
                    mock.patch.object(
                        self.mod,
                        "get_full_work_item",
                        side_effect=lambda c, wid: bad_payloads[wid],
                    ),
                    mock.patch.object(
                        self.mod,
                        "save_audit_item",
                        side_effect=lambda run_id, res: saved_items.append(res["serialNumber"]) or 1,
                    ),
                    mock.patch.object(self.mod, "update_audit_run", return_value=None),
                    mock.patch.object(self.mod.time, "sleep", return_value=None),
                    contextlib.redirect_stdout(out_buf),
                ):
                    self.mod.main()

            stdout = out_buf.getvalue()
            self.assertEqual(saved_items, [])
            self.assertEqual(comment_calls, [])
            self.assertEqual(stdout.count("[SKIP] 获取详情失败"), 4)
            self.assertIn("获取详情失败（已跳过评分与通知）：4 条", stdout)


if __name__ == "__main__":
    unittest.main()
