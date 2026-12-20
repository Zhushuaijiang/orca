#!/usr/bin/env bash
set -euo pipefail

MODE=dry-run
for argument in "$@"; do
  case "$argument" in
    --dry-run) MODE=dry-run ;;
    --execute) MODE=execute ;;
    *) echo "Usage: $0 [--dry-run|--execute]" >&2; exit 2 ;;
  esac
done

HOST="${QC_DEPLOY_HOST:-192.168.1.54}"
USER="${QC_DEPLOY_USER:-root}"
BASE="${QC_DEPLOY_BASE:-/opt/yiai/qc-server}"
CID="${QC_DEPLOY_CANDIDATE_ID:-}"
CUTOVER_ID="${QC_DEPLOY_CUTOVER_ID:-}"
IMAGE="${QC_DEPLOY_IMAGE:-}"
IMAGE_ID="${QC_DEPLOY_IMAGE_ID:-}"
ARTIFACT_SHA256="${QC_DEPLOY_ARTIFACT_SHA256:-}"
PREFLIGHT_REPORT="${QC_DEPLOY_PG_PREFLIGHT_REPORT:-}"
PREFLIGHT_REPORT_SHA256="${QC_DEPLOY_PG_PREFLIGHT_REPORT_SHA256:-}"
TERMINAL_GATE="${QC_DEPLOY_TERMINAL_GATE:-}"
TERMINAL_GATE_SHA256="${QC_DEPLOY_TERMINAL_GATE_SHA256:-}"
PG_PREFLIGHT_ENV="${QC_DEPLOY_PG_PREFLIGHT_ENV:-}"
PG_PREFLIGHT_ENV_SHA256="${QC_DEPLOY_PG_PREFLIGHT_ENV_SHA256:-}"
PG_PRODUCTION_ENV="${QC_DEPLOY_PG_PRODUCTION_ENV:-}"
PG_PRODUCTION_ENV_SHA256="${QC_DEPLOY_PG_PRODUCTION_ENV_SHA256:-}"
MYSQL_ROLLBACK_ENV="${QC_DEPLOY_MYSQL_ROLLBACK_ENV:-}"
MYSQL_ROLLBACK_ENV_SHA256="${QC_DEPLOY_MYSQL_ROLLBACK_ENV_SHA256:-}"
PG_NETWORK="${QC_DEPLOY_PG_NETWORK:-qc-db-network}"
MYSQL_NETWORK="${QC_DEPLOY_MYSQL_NETWORK:-qc-mysql-backend}"
KNOWN_HOSTS="${QC_DEPLOY_KNOWN_HOSTS:-$HOME/.ssh/known_hosts}"
IDENTITY_FILE="${QC_DEPLOY_IDENTITY_FILE:-}"

if [[ "$MODE" == dry-run ]]; then
  cat <<EOF
QC_PG_CUTOVER_MODE=dry-run
QC_PG_CUTOVER_REMOTE=$USER@$HOST
QC_PG_CUTOVER_ID=$CUTOVER_ID
QC_PG_CUTOVER_CANDIDATE_ID=$CID
QC_PG_CUTOVER_IMAGE=$IMAGE
QC_PG_CUTOVER_PG_NETWORK=$PG_NETWORK
QC_PG_CUTOVER_MYSQL_ROLLBACK_NETWORK=$MYSQL_NETWORK
QC_PG_CUTOVER_ACTIONS_PERFORMED=none
QC_PG_CUTOVER_EXECUTE_REQUIRES=QC_DEPLOY_CONFIRM:CUTOVER_QC_SERVER_PG_ARTIFACT
EOF
  exit 0
fi

[[ "${QC_DEPLOY_CONFIRM:-}" == CUTOVER_QC_SERVER_PG_ARTIFACT ]] || { echo "cutover confirmation is invalid" >&2; exit 2; }
[[ "$CID" =~ ^[0-9a-f]{12}$ ]] || { echo "candidate id is invalid" >&2; exit 2; }
[[ "$CUTOVER_ID" =~ ^qc-pg-cutover-[0-9]{8}(-[a-z0-9-]+)?$ ]] || { echo "cutover id is invalid" >&2; exit 2; }
[[ "$IMAGE" == "qc-server:candidate-$CID-linux-amd64" ]] || { echo "image tag is invalid" >&2; exit 2; }
[[ "$IMAGE_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "image id is invalid" >&2; exit 2; }
for digest in "$ARTIFACT_SHA256" "$PREFLIGHT_REPORT_SHA256" "$TERMINAL_GATE_SHA256" \
  "$PG_PREFLIGHT_ENV_SHA256" "$PG_PRODUCTION_ENV_SHA256" "$MYSQL_ROLLBACK_ENV_SHA256"; do
  [[ "$digest" =~ ^[0-9a-f]{64}$ ]] || { echo "required SHA-256 binding is invalid" >&2; exit 2; }
done
for value in "$PREFLIGHT_REPORT" "$TERMINAL_GATE" "$PG_PREFLIGHT_ENV" "$PG_PRODUCTION_ENV" "$MYSQL_ROLLBACK_ENV"; do
  [[ "$value" == "$BASE"/* ]] || { echo "remote evidence path is outside the deployment root" >&2; exit 2; }
done
[[ -f "$KNOWN_HOSTS" && -f "$IDENTITY_FILE" ]] || { echo "fixed SSH trust files are required" >&2; exit 2; }

SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$KNOWN_HOSTS" -o IdentitiesOnly=yes -i "$IDENTITY_FILE")
ssh "${SSH_OPTS[@]}" "$USER@$HOST" bash -s -- \
  "$BASE" "$CID" "$CUTOVER_ID" "$IMAGE" "$IMAGE_ID" "$ARTIFACT_SHA256" \
  "$PREFLIGHT_REPORT" "$PREFLIGHT_REPORT_SHA256" "$TERMINAL_GATE" "$TERMINAL_GATE_SHA256" \
  "$PG_PREFLIGHT_ENV" "$PG_PREFLIGHT_ENV_SHA256" "$PG_PRODUCTION_ENV" "$PG_PRODUCTION_ENV_SHA256" \
  "$MYSQL_ROLLBACK_ENV" "$MYSQL_ROLLBACK_ENV_SHA256" "$PG_NETWORK" "$MYSQL_NETWORK" <<'REMOTE'
set -euo pipefail
BASE="$1"; CID="$2"; CUTOVER_ID="$3"; IMAGE="$4"; EXPECTED_IMAGE_ID="$5"; ARTIFACT_SHA256="$6"
PREFLIGHT_REPORT="$7"; PREFLIGHT_REPORT_SHA256="$8"; TERMINAL_GATE="$9"; TERMINAL_GATE_SHA256="${10}"
PG_PREFLIGHT_ENV="${11}"; PG_PREFLIGHT_ENV_SHA256="${12}"; PG_PRODUCTION_ENV="${13}"; PG_PRODUCTION_ENV_SHA256="${14}"
MYSQL_ROLLBACK_ENV="${15}"; MYSQL_ROLLBACK_ENV_SHA256="${16}"; PG_NETWORK="${17}"; MYSQL_NETWORK="${18}"
ARTIFACT="$BASE/candidates/$CID/image.docker.tar"
RELEASE_DIR="$BASE/releases/pg-artifact-$CID"
RESULT="$BASE/cutovers/$CUTOVER_ID/result.json"
LOCK="$BASE/.deploy.lock"

sha_file() { sha256sum "$1" | awk '{print $1}'; }
profile_value() { awk -F= -v key="$2" '$1==key {sub(/^[^=]*=/, ""); print; exit}' "$1"; }
profile_keyset() { awk '/^[[:space:]]*($|#)/ {next} {key=$0; sub(/=.*/, "", key); print key}' "$1" | LC_ALL=C sort | sha256sum | awk '{print $1}'; }
validate_profile() {
  local path="$1" digest="$2"
  [[ -f "$path" && ! -L "$path" && "$(stat -c '%a:%u:%g' "$path")" == 400:0:0 ]]
  [[ "$(sha_file "$path")" == "$digest" && "$(tr -d '\n' < "$path.sha256")" == "$digest" ]]
}
http_code() { curl --noproxy '*' -sS -o /dev/null --max-time 5 -w '%{http_code}' "$1" || true; }
runtime_probe() {
  local role="$1"
  docker exec qc-server python -c 'import pdfplumber,openpyxl,xlrd,docx,redis,asyncpg,aiomysql' >/dev/null
  docker exec qc-server pip check >/dev/null
  if [[ "$role" == pg ]]; then
    docker exec -i qc-server python - <<'PY'
import asyncio,os
from redis import Redis
from sqlalchemy import text
from app.core.database import engine
async def main():
    assert engine.url.get_backend_name()=="postgresql"
    async with engine.connect() as c:
        row=(await c.execute(text("select 1,current_setting('transaction_read_only')"))).one()
        assert row==(1,"off")
asyncio.run(main())
r=Redis.from_url(os.environ["ASSISTANT_CONVERSATION_REDIS_URL"],socket_connect_timeout=3,socket_timeout=3)
assert r.ping(); r.close()
PY
  else
    docker exec -i qc-server python - <<'PY'
import asyncio,os
from redis import Redis
from app.core.database import engine,test_database_connection
assert engine.url.get_backend_name()=="mysql"
assert asyncio.run(test_database_connection())
r=Redis.from_url(os.environ["ASSISTANT_CONVERSATION_REDIS_URL"],socket_connect_timeout=3,socket_timeout=3)
assert r.ping(); r.close()
PY
  fi
}
probe_server() {
  local role="$1" health ready
  for _ in $(seq 1 90); do
    health="$(http_code http://127.0.0.1:8001/health)"; ready="$(http_code http://127.0.0.1:8001/ready)"
    if [[ "$health" == 200 && ( "$ready" == 200 || ( "$role" == mysql && "$ready" == 404 ) ) ]]; then
      runtime_probe "$role" && return 0
    fi
    [[ "$role" == pg && "$ready" == 404 ]] && return 1
    sleep 2
  done
  return 1
}
start_pg() {
  docker create --name qc-server --restart unless-stopped --network "$PG_NETWORK" --env-file "$PG_PRODUCTION_ENV" \
    --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m --cap-drop=ALL --security-opt no-new-privileges:true \
    --memory=2g --cpus=2 --pids-limit=512 -p 8001:8000 \
    -v "$BASE/uploads:/app/uploads" -v "$BASE/logs:/app/logs" -v "$BASE/temp_uploads:/app/temp_uploads" \
    -v "$BASE/uploaded_word_files:/app/uploaded_word_files" "$IMAGE" >/dev/null
  docker start qc-server >/dev/null
}
start_mysql_rollback() {
  docker create --name qc-server --restart unless-stopped --network "$MYSQL_NETWORK" --env-file "$MYSQL_ROLLBACK_ENV" \
    -p 8001:8000 -v "$BASE/uploads:/app/uploads" -v "$BASE/logs:/app/logs" \
    -v "$BASE/temp_uploads:/app/temp_uploads" -v "$BASE/uploaded_word_files:/app/uploaded_word_files" "$OLD_IMAGE" >/dev/null
  docker start qc-server >/dev/null
}

exec 9>"$LOCK"; flock -n 9 || { echo "another deployment is active" >&2; exit 1; }
docker ps --format '{{.Names}}' | grep -q '^medqc-etl-cycle-' && { echo "cutover refused while ETL is active" >&2; exit 3; }
for dependency in medqc-postgres17 qc-assistant-redis; do
  docker inspect "$dependency" --format '{{json .NetworkSettings.Networks}}' | grep -Fq "\"$PG_NETWORK\"" || exit 1
done
for dependency in medqc-mysql8 qc-assistant-redis; do
  docker inspect "$dependency" --format '{{json .NetworkSettings.Networks}}' | grep -Fq "\"$MYSQL_NETWORK\"" || exit 1
done
[[ "$(sha_file "$ARTIFACT")" == "$ARTIFACT_SHA256" ]]
[[ "$(docker image inspect "$IMAGE" --format '{{.Id}}')" == "$EXPECTED_IMAGE_ID" ]]
validate_profile "$PG_PREFLIGHT_ENV" "$PG_PREFLIGHT_ENV_SHA256"
validate_profile "$PG_PRODUCTION_ENV" "$PG_PRODUCTION_ENV_SHA256"
validate_profile "$MYSQL_ROLLBACK_ENV" "$MYSQL_ROLLBACK_ENV_SHA256"
[[ "$(profile_keyset "$PG_PREFLIGHT_ENV")" == "$(profile_keyset "$PG_PRODUCTION_ENV")" ]]
[[ "$(profile_keyset "$PG_PRODUCTION_ENV")" == "$(profile_keyset "$MYSQL_ROLLBACK_ENV")" ]]
[[ "$(profile_value "$PG_PREFLIGHT_ENV" DB_DRIVER)" == postgresql+asyncpg && "$(profile_value "$PG_PREFLIGHT_ENV" DB_READ_ONLY)" == true ]]
[[ "$(profile_value "$PG_PRODUCTION_ENV" DB_DRIVER)" == postgresql+asyncpg && "$(profile_value "$PG_PRODUCTION_ENV" DB_READ_ONLY)" == false ]]
[[ "$(profile_value "$PG_PRODUCTION_ENV" DB_HOST)" == medqc-postgres17 && "$(profile_value "$PG_PRODUCTION_ENV" DB_PORT)" == 5432 ]]
[[ "$(profile_value "$PG_PRODUCTION_ENV" MIGRATION_WRITE_FREEZE)" == false ]]
[[ "$(profile_value "$PG_PRODUCTION_ENV" ASSISTANT_CONVERSATION_REDIS_REQUIRED)" == true ]]
[[ "$(profile_value "$MYSQL_ROLLBACK_ENV" DB_DRIVER)" == mysql+aiomysql ]]
[[ "$(profile_value "$MYSQL_ROLLBACK_ENV" DB_HOST)" == medqc-mysql8 && "$(profile_value "$MYSQL_ROLLBACK_ENV" DB_PORT)" == 3306 ]]
[[ "$(profile_value "$MYSQL_ROLLBACK_ENV" ASSISTANT_CONVERSATION_REDIS_REQUIRED)" == true ]]
python3 - "$PG_PREFLIGHT_ENV" "$PG_PRODUCTION_ENV" <<'PY'
import sys
def load(path):
    return dict(line.rstrip('\n').split('=',1) for line in open(path) if line.strip() and not line.lstrip().startswith('#'))
pre,prod=map(load,sys.argv[1:])
allowed={'DB_READ_ONLY','STARTUP_RECOVER_ORPHAN_OCR_TASKS'}
assert {k for k in pre if pre[k]!=prod[k]}==allowed
assert pre['DB_READ_ONLY']=='true' and prod['DB_READ_ONLY']=='false'
assert pre['STARTUP_RECOVER_ORPHAN_OCR_TASKS']=='false' and prod['STARTUP_RECOVER_ORPHAN_OCR_TASKS']=='true'
PY
python3 - "$PREFLIGHT_REPORT" "$PREFLIGHT_REPORT_SHA256" "$TERMINAL_GATE" "$TERMINAL_GATE_SHA256" "$CID" "$CUTOVER_ID" "$IMAGE" "$EXPECTED_IMAGE_ID" "$ARTIFACT_SHA256" "$PG_PREFLIGHT_ENV_SHA256" "$PG_NETWORK" <<'PY'
import hashlib,json,os,sys,time
pre,pre_sha,gate,gate_sha,cid,cutover,image,image_id,artifact_sha,profile_sha,network=sys.argv[1:]
def load(path,expected):
    raw=open(path,'rb').read(); assert hashlib.sha256(raw).hexdigest()==expected
    st=os.stat(path); assert st.st_uid==0 and st.st_gid==0 and (st.st_mode & 0o777)==0o600
    return json.loads(raw)
p=load(pre,pre_sha); g=load(gate,gate_sha)
assert p['status']=='PASS' and p['mode']=='NON_PRODUCTION_PREFLIGHT' and p['candidate_id']==cid
assert p['image']==image and p['image_id']==image_id and p['artifact_sha256']==artifact_sha
assert p['profile_sha256']==profile_sha and p['network']==network and p['production_unchanged'] is True
assert p['production_switch_performed'] is False and p['ready_http']==200 and p['redis_ping'] is True
assert g['status']=='GO' and g['cutover_id']==cutover and g['execution_performed'] is False and g['execute_supported'] is False
assert g['expected_tables']==118 and g['stability_seconds']>=60 and g['source_changed_table_count']==0
assert g['terminal_failed_table_count']==0 and g['schema_zero_drift'] is True and g['reasons']==[]
assert isinstance(g['freeze_contract_evidence_sha256'],str) and len(g['freeze_contract_evidence_sha256'])==64
assert isinstance(g['freeze_attestation_key_id'],str) and g['freeze_attestation_key_id'].startswith('sha256:')
assert time.time()-os.stat(gate).st_mtime <= 600
PY
OLD_CONTAINER_ID="$(docker inspect qc-server --format '{{.Id}}')"; OLD_IMAGE="$(docker inspect qc-server --format '{{.Config.Image}}')"
OLD_RELEASE="$(readlink -f "$BASE/current")"
PREFLIGHT_PRODUCTION_ID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["production_container_id"])' "$PREFLIGHT_REPORT")"
[[ "$OLD_CONTAINER_ID" == "$PREFLIGHT_PRODUCTION_ID" ]]
docker inspect qc-server --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -qx 'MIGRATION_WRITE_FREEZE=true'
docker exec -i qc-server python - <<'PY'
import asyncio
from sqlalchemy import text
from app.core.database import engine
async def main():
    assert engine.url.get_backend_name()=="mysql"
    async with engine.connect() as c:
        row=(await c.execute(text("SELECT @@global.read_only,@@global.super_read_only,@@global.event_scheduler"))).one()
        assert int(row[0])==1 and int(row[1])==1 and str(row[2]).upper()=='OFF'
asyncio.run(main())
PY

rollback_needed=false; success=false
rollback() {
  local status="$?"
  trap - EXIT INT TERM
  if [[ "$rollback_needed" == true && "$success" != true ]]; then
    docker rm -f qc-server >/dev/null 2>&1 || true
    ln -sfn "$OLD_RELEASE" "$BASE/current"
    validate_profile "$MYSQL_ROLLBACK_ENV" "$MYSQL_ROLLBACK_ENV_SHA256" && start_mysql_rollback && probe_server mysql \
      && echo "QC_PG_CUTOVER_ROLLBACK=healthy" >&2 || echo "QC_PG_CUTOVER_ROLLBACK=failed" >&2
  fi
  exit "$status"
}
trap rollback EXIT INT TERM
install -d -m 700 "$RELEASE_DIR" "$(dirname "$RESULT")"
rollback_needed=true
docker rm -f qc-server >/dev/null
validate_profile "$PG_PRODUCTION_ENV" "$PG_PRODUCTION_ENV_SHA256"
start_pg
probe_server pg
ln -sfn "$RELEASE_DIR" "$BASE/current"
umask 077
python3 - "$RESULT" "$CUTOVER_ID" "$CID" "$IMAGE" "$EXPECTED_IMAGE_ID" "$OLD_IMAGE" "$OLD_RELEASE" <<'PY'
import json,sys
path,cutover,cid,image,image_id,old_image,old_release=sys.argv[1:]
r={"version":1,"status":"PASS","cutover_id":cutover,"candidate_id":cid,"image":image,"image_id":image_id,
"database_backend":"postgresql","health_http":200,"ready_http":200,"redis_ping":True,
"previous_image":old_image,"previous_release":old_release,"automatic_rollback_armed":True}
open(path,'w').write(json.dumps(r,sort_keys=True,indent=2)+'\n')
PY
chmod 600 "$RESULT"
success=true; rollback_needed=false
trap - EXIT INT TERM
echo "QC_PG_CUTOVER=PASS"
echo "QC_PG_CUTOVER_RESULT=$RESULT"
REMOTE
