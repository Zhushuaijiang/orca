from __future__ import annotations

import argparse
import json
import os
import re
import xml.etree.ElementTree as ET
from pathlib import Path


def default_root() -> Path:
    configured = os.getenv("TEST_ARTIFACT_ROOT", "").strip()
    return Path(configured).expanduser() if configured else Path.cwd() / "test-output"


def main() -> int:
    parser = argparse.ArgumentParser(description="Build a Markdown report from DFHIS JUnit evidence")
    parser.add_argument("work_item_id")
    parser.add_argument("--root", type=Path)
    args = parser.parse_args()

    work_item = args.work_item_id.strip().upper()
    if not re.fullmatch(r"DFHIS-\d+", work_item):
        parser.error("work_item_id must look like DFHIS-31774")
    work_root = (args.root or default_root()).resolve() / work_item
    xml_path = work_root / "reports" / "results.xml"
    if not xml_path.is_file():
        parser.error(f"JUnit report not found: {xml_path}")

    tree = ET.parse(xml_path)
    cases = list(tree.iter("testcase"))
    total = len(cases)
    failures = sum(c.find("failure") is not None or c.find("error") is not None for c in cases)
    skipped = sum(c.find("skipped") is not None and c.find("failure") is None and c.find("error") is None for c in cases)
    passed = total - failures - skipped
    # Suite totals can contain failed setup without testcase rows or omitted XML details.
    suite_failure = any(int(s.attrib.get("failures", 0)) + int(s.attrib.get("errors", 0)) > 0 for s in tree.iter("testsuite"))
    root_failure = int(tree.getroot().attrib.get("failures", 0)) + int(tree.getroot().attrib.get("errors", 0)) > 0
    incomplete = not total or skipped > 0 or any(
        "tests" in suite.attrib and int(suite.attrib["tests"]) != len(list(suite.iter("testcase")))
        for suite in tree.iter() if suite.tag in {"testsuite", "testsuites"}
    )
    conclusion = "失败" if failures or suite_failure or root_failure else "未完整验证" if incomplete else "已执行用例通过（仍需核对需求覆盖范围）"
    failed_rows = []
    for testcase in tree.iter("testcase"):
        failure = testcase.find("failure")
        if failure is None:
            failure = testcase.find("error")
        if failure is not None:
            message = (failure.attrib.get("message") or failure.text or "").strip().replace("\n", " ")[:500]
            failed_rows.append((testcase.attrib.get("name", "unknown"), message))

    sandbox_path = work_root / "reports" / "sandbox-run.json"
    sandbox = json.loads(sandbox_path.read_text(encoding="utf-8")) if sandbox_path.is_file() else {}
    if sandbox.get("result") == "failed" or sandbox.get("exitCode", 0) != 0:
        conclusion = "失败（沙箱进程未成功完成）"
    evidence = sorted(path for path in (work_root / "evidence").rglob("*") if path.is_file())
    lines = [
        f"# {work_item} 自动化执行报告", "", "## 执行结论", "",
        f"- 结论：{conclusion}", f"- 总计（实际 testcase）：{total}", f"- 通过：{passed}", f"- 失败：{failures}",
        f"- 跳过：{skipped}", f"- 沙箱：{sandbox.get('backend', 'unknown')}",
        f"- 镜像：{sandbox.get('image', 'unknown')}",
        f"- 镜像 ID：{sandbox.get('imageId', 'unknown')}", "",
    ]
    if failed_rows:
        lines.extend(["## 失败明细", ""])
        lines.extend(f"- `{name}`：{message}" for name, message in failed_rows)
        lines.append("")
    lines.extend(["## 证据文件", ""])
    lines.extend(f"- `{path.relative_to(work_root)}`" for path in evidence)
    if not evidence:
        lines.append("- 未生成浏览器证据。")
    lines.extend(["", "## 人工补充", "", "- 预期与实际：", "- 未执行场景及原因：", "- 是否发生业务写入：待核对本次动作与运行记录，不能由默认模式推定", ""])

    report = work_root / "reports" / "automation-report.md"
    report.write_text("\n".join(lines), encoding="utf-8")
    print(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
