import importlib.util
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).parent
spec = importlib.util.spec_from_file_location("case_import", HERE / "import_self_testcases.py")
case_import = importlib.util.module_from_spec(spec)
spec.loader.exec_module(case_import)

class EvidenceReportingTests(unittest.TestCase):
    def test_case_ids_and_boundary_not_implicitly_skipped(self):
        rows = case_import.parse_table("| # | 测试步骤 | 预期 | 备注截图 |\n|---|---|---|---|\n| 2 | 重复提交 | 不重复扣库 | 已加校验:旧备注 |\n| 9 | 取消 | 恢复库存 | |")
        result = case_import.convert(rows)
        self.assertEqual([r[0] for r in result], ['F2', 'F9'])
        self.assertTrue(all(r[4] == '待评估' and r[5].startswith('未执行') for r in result))
        self.assertIn('旧备注', result[0][5])

    def report(self, xml, sandbox=None):
        with tempfile.TemporaryDirectory() as directory:
            reports = Path(directory) / 'DFHIS-1' / 'reports'
            reports.mkdir(parents=True)
            (reports / 'results.xml').write_text(xml)
            if sandbox is not None:
                import json
                (reports / 'sandbox-run.json').write_text(json.dumps(sandbox))
            result = subprocess.run([sys.executable, str(HERE/'build_report.py'), 'DFHIS-1', '--root', directory], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            return (reports/'automation-report.md').read_text()

    def test_nested_suite_failure_is_counted(self):
        result = self.report('<testsuites><testsuite><testsuite><testcase name="a"><failure>wrong stock</failure></testcase></testsuite></testsuite></testsuites>')
        self.assertIn('结论：失败', result)
        self.assertIn('通过：0', result)
        self.assertIn('wrong stock', result)

    def test_empty_suite_is_incomplete(self):
        self.assertIn('结论：未完整验证', self.report('<testsuite tests="0"/>'))

    def test_skipped_case_is_incomplete(self):
        self.assertIn('结论：未完整验证', self.report('<testsuite tests="1"><testcase><skipped/></testcase></testsuite>'))

    def test_suite_setup_error_without_cases_fails(self):
        self.assertIn('结论：失败', self.report('<testsuite tests="0" errors="1"/>'))

    def test_declared_count_without_case_details_is_incomplete(self):
        self.assertIn('结论：未完整验证', self.report('<testsuite tests="2"><testcase/></testsuite>'))

    def test_inner_declared_cases_missing_is_incomplete(self):
        self.assertIn("结论：未完整验证", self.report('<testsuites><testsuite tests="2"><testcase/></testsuite></testsuites>'))

    def test_sandbox_failure_overrides_passing_xml(self):
        self.assertIn("结论：失败", self.report('<testsuite tests="1"><testcase/></testsuite>', {"exitCode": 124, "result": "failed"}))

    def test_pass_does_not_claim_no_business_writes(self):
        result=self.report('<testsuite tests="1"><testcase name="main"/></testsuite>')
        self.assertIn('已执行用例通过', result)
        self.assertNotIn('业务写入：否', result)
        self.assertIn('通过：1', result)

if __name__ == '__main__':
    unittest.main()
