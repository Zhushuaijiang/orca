from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description="Run one external DFHIS Playwright pytest script")
    parser.add_argument("work_item_id")
    parser.add_argument("script", type=Path)
    parser.add_argument("--root", type=Path)
    parser.add_argument("--headed", action="store_true")
    parser.add_argument("--collect-only", action="store_true")
    args, extra = parser.parse_known_args()

    work_item = args.work_item_id.strip().upper()
    if not re.fullmatch(r"DFHIS-\d+", work_item):
        parser.error("work_item_id must look like DFHIS-31774")

    root = (args.root or Path(os.getenv("TEST_ARTIFACT_ROOT") or (Path.cwd() / "ui-test-artifacts"))).resolve()
    work_root = root / work_item
    script = args.script.resolve()
    if not script.is_file():
        parser.error(f"script not found: {script}")
    if not script.is_relative_to(work_root.resolve()):
        parser.error(f"script must be under {work_root}")

    reports = work_root / "reports"
    logs = work_root / "logs"
    reports.mkdir(parents=True, exist_ok=True)
    logs.mkdir(parents=True, exist_ok=True)

    env = dict(os.environ)
    env["TEST_ARTIFACT_ROOT"] = str(root)
    env["TEST_WORK_ITEM_ID"] = work_item
    env["UI_HEADLESS"] = "false" if args.headed else env.get("UI_HEADLESS", "true")
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["PYTEST_DISABLE_PLUGIN_AUTOLOAD"] = env.get("PYTEST_DISABLE_PLUGIN_AUTOLOAD", "1")

    python_executable = env.get("TEST_PYTHON", "").strip() or sys.executable

    command = [
        python_executable,
        "-m",
        "pytest",
        str(script),
        "-v",
        f"--junitxml={reports / 'results.xml'}",
        "-o",
        f"cache_dir={work_root / '.pytest-cache'}",
    ]
    if args.collect_only:
        command.append("--collect-only")
    command.extend(extra)

    result = subprocess.run(command, env=env, cwd=work_root, capture_output=True)
    output = result.stdout + result.stderr
    (logs / "pytest.log").write_bytes(output)
    sys.stdout.buffer.write(output)
    return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())
