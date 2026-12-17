#!/bin/zsh
# DFHIS-33363 152 并发/顺序重复删除退药单实验：一轮 = 快照 -> 申请退药 -> 重复删除 -> 状态读取 -> 还原
set -e
STAGGER=${1:-0}
PARALLEL=${2:-2}
YAN=${3:-7578799}
cd "$(dirname "$0")"
mkdir -p out
python3 db-152.py snapshot "$YAN" > out/last-snapshot.log
node flow-152.cjs return "$YAN" 1 | grep -E '^(before:|save:)' | sed -E 's/(.{240}).*/\1.../'
MX=$(python3 db-152.py mx "$YAN" | python3 -c '
import json,sys
rows=json.load(sys.stdin)
for r in rows:
    if r["shenqingdmxid"] and r["dangqianzt"]=="0":
        print(r["shenqingdmxid"]); break
')
echo "MX=$MX STAGGER=$STAGGER PARALLEL=$PARALLEL"
node flow-152.cjs cancel "$MX" "$PARALLEL" "$STAGGER"
echo "STATE-AFTER-CANCEL:"
python3 db-152.py state "$YAN"
python3 db-152.py reset "$YAN" | tail -25
