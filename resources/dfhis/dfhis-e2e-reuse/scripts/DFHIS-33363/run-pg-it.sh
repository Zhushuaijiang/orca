#!/bin/zsh
# DFHIS-33363 真实 PG 集成验证：真实仓库/Service/事务代理 + 152 测试库
set -e
MODE=${1:-seq}
YAN=${2:-7578799}
cd "$(dirname "$0")"
mkdir -p out
python3 db-152.py snapshot "$YAN" > out/last-snapshot.log
node flow-152.cjs return "$YAN" 1 | grep -E '^save:'
R=$(python3 db-152.py mx "$YAN" | python3 -c '
import json,sys
rows=json.load(sys.stdin)
for r in rows:
    if r["dangqianzt"]=="0" and r["yuanlingydh"] and r["yuanlingydh"]!="0":
        print(r["yizhuzxid"]); break
')
echo "YAN=$YAN TUI=$R MODE=$MODE"
python3 - <<'PY'
from pathlib import Path
text = Path.home().joinpath('.claude/skills/dfhis-company-environment/references/company-environment/本地152开发环境.md').read_text()
line = next(l for l in text.splitlines() if 'postgresql地址' in l)
parts = [p.strip().replace('\\_', '_') for p in line.split('|') if p.strip()]
hostport, user, password = parts[1], parts[2], parts[3]
Path('/tmp/db-env-152.sh').write_text(
    'export DFHIS_JDBC_URL="jdbc:postgresql://' + hostport + '/df_his?currentSchema=df_lc_zhuyuan"\n'
    + 'export DFHIS_JDBC_USER="' + user + '"\n'
    + 'export DFHIS_JDBC_PASSWORD="' + password + '"\n')
PY
source /tmp/db-env-152.sh
java -Dzx.yuan="$YAN" -Dzx.tui="$R" -cp "/tmp/pgit-out:$(cat /tmp/testruntimecp-33363.txt)" it33363.QuXiaoTuiYaoPgMain "$MODE"
python3 db-152.py reset "$YAN" | tail -25
