#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="$ROOT/scripts/preflight_qc_server_pg_artifact.sh"

bash -n "$SCRIPT"
awk '/<<'"'"'REMOTE'"'"'/{capture=1; next} /^REMOTE$/{capture=0; exit} capture' "$SCRIPT" | bash -n

output="$(
  QC_DEPLOY_CANDIDATE_ID=02288d4670fe \
  QC_DEPLOY_IMAGE=qc-server:candidate-02288d4670fe-linux-amd64 \
  QC_DEPLOY_PG_PREFLIGHT_ENV=/opt/yiai/qc-server/secrets/profiles/qc-server-pg-preflight-02288d4670fe-test.env \
  "$SCRIPT" --dry-run /tmp/candidate.docker.tar
)"
grep -q '^QC_PG_PREFLIGHT_MODE=dry-run$' <<<"$output"
grep -q '^QC_PG_PREFLIGHT_ACTIONS_PERFORMED=none$' <<<"$output"
grep -Fq 'PREFLIGHT_QC_SERVER_PG_ARTIFACT' "$SCRIPT"
grep -Fq 'preflight refused while ETL is active' "$SCRIPT"
grep -Fq 'postgresql+asyncpg' "$SCRIPT"
grep -Fq 'medqc-postgres17' "$SCRIPT"
grep -Fq 'qc-assistant-redis' "$SCRIPT"
grep -Fq 'transaction_read_only' "$SCRIPT"
grep -Fq 'client.ping()' "$SCRIPT"
grep -Fq 'production_switch_performed":False' "$SCRIPT"
grep -Fq 'production_container_id' "$SCRIPT"
grep -Fq 'production_unchanged":True' "$SCRIPT"
grep -Fq -- '--read-only' "$SCRIPT"
grep -Fq -- '--cap-drop=ALL' "$SCRIPT"
grep -Fq 'StrictHostKeyChecking=yes' "$SCRIPT"
! grep -Eq 'sshpass|StrictHostKeyChecking=no|docker rm -f qc-server([^-]|$)' "$SCRIPT"

if QC_DEPLOY_CONFIRM=wrong "$SCRIPT" --execute /tmp/missing.tar >/dev/null 2>&1; then
  echo "execute must reject an invalid confirmation" >&2
  exit 1
fi

echo "qc-server PostgreSQL artifact preflight contract passed"
