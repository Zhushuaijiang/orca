#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.."&&pwd)"; SCRIPT="$ROOT/scripts/activate_qc_server_mysql_freeze.sh"
bash -n "$SCRIPT"; awk '/<<'"'"'REMOTE'"'"'/{c=1;next}/^REMOTE$/{exit}c' "$SCRIPT"|bash -n
out="$(QC_DEPLOY_CANDIDATE_ID=02288d4670fe QC_DEPLOY_IMAGE=qc-server:candidate-02288d4670fe-linux-amd64 "$SCRIPT" --dry-run)"
grep -q '^QC_MYSQL_FREEZE_MODE=dry-run$'<<<"$out"; grep -q '^QC_MYSQL_FREEZE_ACTIONS_PERFORMED=none$'<<<"$out"
for m in ACTIVATE_QC_SERVER_MYSQL_FREEZE 'freeze activation refused while ETL is active' 'MIGRATION_WRITE_FREEZE' 'transaction_read_only' 'QC_MYSQL_FREEZE_ROLLBACK=healthy' 'postgresql_cutover_performed":False'; do grep -Fq "$m" "$SCRIPT"; done
! grep -Eq 'sshpass|StrictHostKeyChecking=no|/opt/build.sh|docker rm -f medqc' "$SCRIPT"
if QC_DEPLOY_CONFIRM=wrong "$SCRIPT" --execute >/dev/null 2>&1;then exit 1;fi
echo 'qc-server MySQL freeze activation contract passed'
