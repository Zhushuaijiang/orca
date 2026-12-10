#!/bin/zsh
# DFHIS-33074 截图压缩：云效附件 base64 body 约 100KB 上限，JPEG 控制在 65KB 内
# 用法: zsh compress-shots.zsh <src.png> <dst.jpg>
set -e
SRC="$1"; DST="$2"
for W in 1600 1400 1200 1000; do
  for Q in 60 45 32 22; do
    /usr/bin/sips -s format jpeg -s formatOptions $Q -Z $W "$SRC" --out "$DST" >/dev/null 2>&1
    SZ=$(stat -f%z "$DST")
    if [ "$SZ" -lt 65000 ]; then
      echo "OK $DST width=$W quality=$Q bytes=$SZ"
      exit 0
    fi
  done
done
echo "TOOBIG $DST bytes=$SZ"
exit 1