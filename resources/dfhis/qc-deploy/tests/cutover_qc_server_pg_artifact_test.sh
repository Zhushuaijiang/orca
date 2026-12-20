#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="$ROOT/scripts/cutover_qc_server_pg_artifact.sh"
bash -n "$SCRIPT"
awk '/<<'"'"'REMOTE'"'"'/{capture=1; next} /^REMOTE$/{capture=0; exit} capture' "$SCRIPT" | bash -n
output="$(QC_DEPLOY_CANDIDATE_ID=02288d4670fe QC_DEPLOY_CUTOVER_ID=qc-pg-cutover-20260714 QC_DEPLOY_IMAGE=qc-server:candidate-02288d4670fe-linux-amd64 "$SCRIPT" --dry-run)"
grep -q '^QC_PG_CUTOVER_MODE=dry-run$' <<<"$output"
grep -q '^QC_PG_CUTOVER_ACTIONS_PERFORMED=none$' <<<"$output"
for marker in 'CUTOVER_QC_SERVER_PG_ARTIFACT' 'cutover refused while ETL is active' 'MIGRATION_WRITE_FREEZE=true' \
  '@@global.read_only' '@@global.super_read_only' '@@global.event_scheduler' 'stability_seconds' \
  'production_container_id' 'validate_profile "$PG_PRODUCTION_ENV"' 'start_mysql_rollback' \
  'QC_PG_CUTOVER_ROLLBACK=healthy' 'probe_server pg' 'transaction_read_only' 'r.ping()'; do
  grep -Fq "$marker" "$SCRIPT"
done
grep -Fq '[[ "$OLD_CONTAINER_ID" == "$PREFLIGHT_PRODUCTION_ID" ]]' "$SCRIPT"
grep -Fq 'time.time()-os.stat(gate).st_mtime <= 600' "$SCRIPT"
! grep -Eq 'sshpass|StrictHostKeyChecking=no|/opt/build.sh|docker rm -f medqc' "$SCRIPT"
if QC_DEPLOY_CONFIRM=wrong "$SCRIPT" --execute >/dev/null 2>&1; then exit 1; fi
echo "qc-server PostgreSQL cutover contract passed"
