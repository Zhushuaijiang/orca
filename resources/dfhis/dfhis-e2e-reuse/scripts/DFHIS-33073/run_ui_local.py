import os
from pathlib import Path
import subprocess
import sys

for raw in Path.home().joinpath('.dfhis-e2e-env').read_text(encoding='utf-8').splitlines():
    line = raw.strip()
    if not line or line.startswith('#'):
        continue
    if line.startswith('export '):
        line = line[7:].strip()
    key, separator, value = line.partition('=')
    if separator and key in {'DFHIS_USERNAME', 'DFHIS_PASSWORD', 'E2E_PASSWORD'}:
        os.environ[key] = value.strip().strip('"').strip("'")
if not os.environ.get('DFHIS_PASSWORD') and os.environ.get('E2E_PASSWORD'):
    os.environ['DFHIS_PASSWORD'] = os.environ['E2E_PASSWORD']

command = [
    sys.executable,
    str(Path.home() / '.agents/skills/dfhis-ui-test-delivery/scripts/run_container_ui_test.py'),
    *sys.argv[1:],
]
raise SystemExit(subprocess.run(command, env=os.environ).returncode)
