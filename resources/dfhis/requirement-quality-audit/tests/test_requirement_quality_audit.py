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


if __name__ == "__main__":
    unittest.main()
