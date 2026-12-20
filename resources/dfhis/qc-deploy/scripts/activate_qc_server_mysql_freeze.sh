#!/usr/bin/env bash
set -euo pipefail

MODE=dry-run
for argument in "$@"; do
  case "$argument" in --dry-run) MODE=dry-run;; --execute) MODE=execute;; *) echo "Usage: $0 [--dry-run|--execute]" >&2; exit 2;; esac
done
HOST="${QC_DEPLOY_HOST:-192.168.1.54}"; USER="${QC_DEPLOY_USER:-root}"; BASE="${QC_DEPLOY_BASE:-/opt/yiai/qc-server}"
CID="${QC_DEPLOY_CANDIDATE_ID:-}"; IMAGE="${QC_DEPLOY_IMAGE:-}"; IMAGE_ID="${QC_DEPLOY_IMAGE_ID:-}"
FREEZE_ENV="${QC_DEPLOY_MYSQL_FREEZE_ENV:-}"; FREEZE_SHA="${QC_DEPLOY_MYSQL_FREEZE_ENV_SHA256:-}"
ROLLBACK_ENV="${QC_DEPLOY_MYSQL_ROLLBACK_ENV:-}"; ROLLBACK_SHA="${QC_DEPLOY_MYSQL_ROLLBACK_ENV_SHA256:-}"
NETWORK="${QC_DEPLOY_MYSQL_NETWORK:-qc-mysql-backend}"
KNOWN_HOSTS="${QC_DEPLOY_KNOWN_HOSTS:-$HOME/.ssh/known_hosts}"; IDENTITY_FILE="${QC_DEPLOY_IDENTITY_FILE:-}"
if [[ "$MODE" == dry-run ]]; then
  printf 'QC_MYSQL_FREEZE_MODE=dry-run\nQC_MYSQL_FREEZE_REMOTE=%s@%s\nQC_MYSQL_FREEZE_CANDIDATE_ID=%s\nQC_MYSQL_FREEZE_IMAGE=%s\nQC_MYSQL_FREEZE_ACTIONS_PERFORMED=none\nQC_MYSQL_FREEZE_EXECUTE_REQUIRES=QC_DEPLOY_CONFIRM:ACTIVATE_QC_SERVER_MYSQL_FREEZE\n' "$USER" "$HOST" "$CID" "$IMAGE"
  exit 0
fi
[[ "${QC_DEPLOY_CONFIRM:-}" == ACTIVATE_QC_SERVER_MYSQL_FREEZE ]] || { echo "freeze confirmation is invalid" >&2; exit 2; }
[[ "$CID" =~ ^[0-9a-f]{12}$ && "$IMAGE" == "qc-server:candidate-$CID-linux-amd64" && "$IMAGE_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || exit 2
[[ "$FREEZE_SHA" =~ ^[0-9a-f]{64}$ && "$ROLLBACK_SHA" =~ ^[0-9a-f]{64}$ ]] || exit 2
[[ "$FREEZE_ENV" == "$BASE"/secrets/profiles/* && "$ROLLBACK_ENV" == "$BASE"/secrets/profiles/* ]] || exit 2
[[ -f "$KNOWN_HOSTS" && -f "$IDENTITY_FILE" ]] || exit 2
SSH_OPTS=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$KNOWN_HOSTS" -o IdentitiesOnly=yes -i "$IDENTITY_FILE")
ssh "${SSH_OPTS[@]}" "$USER@$HOST" bash -s -- "$BASE" "$CID" "$IMAGE" "$IMAGE_ID" "$FREEZE_ENV" "$FREEZE_SHA" "$ROLLBACK_ENV" "$ROLLBACK_SHA" "$NETWORK" <<'REMOTE'
set -euo pipefail
BASE="$1"; CID="$2"; IMAGE="$3"; EXPECTED_IMAGE_ID="$4"; FREEZE_ENV="$5"; FREEZE_SHA="$6"; ROLLBACK_ENV="$7"; ROLLBACK_SHA="$8"; NETWORK="$9"
RELEASE="$BASE/releases/mysql-freeze-$CID"; REPORT="$BASE/cutovers/mysql-freeze-$CID.json"; LOCK="$BASE/.deploy.lock"
sha_file(){ sha256sum "$1"|awk '{print $1}'; }
value(){ awk -F= -v key="$2" '$1==key{sub(/^[^=]*=/,"");print;exit}' "$1"; }
validate(){ [[ -f "$1" && ! -L "$1" && "$(stat -c '%a:%u:%g' "$1")" == 400:0:0 && "$(sha_file "$1")" == "$2" && "$(tr -d '\n'<"$1.sha256")" == "$2" ]]; }
code(){ curl --noproxy '*' -sS -o /dev/null --max-time 5 -w '%{http_code}' "$1"||true; }
probe(){
  local role="$1" health ready
  for _ in $(seq 1 90); do
    health="$(code http://127.0.0.1:8001/health)"; ready="$(code http://127.0.0.1:8001/ready)"
    if [[ "$health" == 200 && ( "$ready" == 200 || ( "$role" == rollback && "$ready" == 404 ) ) ]]; then
      docker exec qc-server python -c 'import asyncio,os; from redis import Redis; from app.core.database import engine,test_database_connection; assert engine.url.get_backend_name()=="mysql"; assert asyncio.run(test_database_connection()); r=Redis.from_url(os.environ["ASSISTANT_CONVERSATION_REDIS_URL"],socket_connect_timeout=3,socket_timeout=3); assert r.ping(); r.close()' && return 0
    fi
    [[ "$role" == freeze && "$ready" == 404 ]] && return 1
    sleep 2
  done
  return 1
}
start(){
  local image="$1" env="$2"
  docker create --name qc-server --restart unless-stopped --network "$NETWORK" --env-file "$env" -p 8001:8000 \
    -v "$BASE/uploads:/app/uploads" -v "$BASE/logs:/app/logs" -v "$BASE/temp_uploads:/app/temp_uploads" \
    -v "$BASE/uploaded_word_files:/app/uploaded_word_files" "$image" >/dev/null
  docker start qc-server >/dev/null
}
exec 9>"$LOCK"; flock -n 9 || exit 1
docker ps --format '{{.Names}}'|grep -q '^medqc-etl-cycle-' && { echo "freeze activation refused while ETL is active" >&2; exit 3; }
[[ "$(docker network inspect "$NETWORK" --format '{{.Driver}}')" == bridge ]]
for c in medqc-mysql8 qc-assistant-redis; do docker inspect "$c" --format '{{json .NetworkSettings.Networks}}'|grep -Fq "\"$NETWORK\""; done
validate "$FREEZE_ENV" "$FREEZE_SHA"; validate "$ROLLBACK_ENV" "$ROLLBACK_SHA"
[[ "$(value "$FREEZE_ENV" DB_DRIVER)" == mysql+aiomysql && "$(value "$FREEZE_ENV" MIGRATION_WRITE_FREEZE)" == true ]]
[[ "$(value "$FREEZE_ENV" STARTUP_RECOVER_ORPHAN_OCR_TASKS)" == false ]]
[[ "$(value "$ROLLBACK_ENV" DB_DRIVER)" == mysql+aiomysql && "$(value "$ROLLBACK_ENV" MIGRATION_WRITE_FREEZE)" == false ]]
[[ "$(docker image inspect "$IMAGE" --format '{{.Id}}')" == "$EXPECTED_IMAGE_ID" ]]
OLD_ID="$(docker inspect qc-server --format '{{.Id}}')"; OLD_IMAGE="$(docker inspect qc-server --format '{{.Config.Image}}')"; OLD_RELEASE="$(readlink -f "$BASE/current")"
docker run --rm --pull=never --network "$NETWORK" --env-file "$ROLLBACK_ENV" --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  --cap-drop=ALL --security-opt no-new-privileges:true --memory=1g --cpus=1 --pids-limit=256 --entrypoint python "$OLD_IMAGE" \
  -c 'import asyncio,os; import pdfplumber,openpyxl,xlrd,docx; from redis import Redis; from app.core.database import test_database_connection; assert asyncio.run(test_database_connection()); r=Redis.from_url(os.environ["ASSISTANT_CONVERSATION_REDIS_URL"]); assert r.ping(); r.close()' >/dev/null
needed=false; success=false
rollback(){ local s="$?"; trap - EXIT INT TERM; if [[ "$needed" == true && "$success" != true ]]; then docker rm -f qc-server >/dev/null 2>&1||true; ln -sfn "$OLD_RELEASE" "$BASE/current"; validate "$ROLLBACK_ENV" "$ROLLBACK_SHA" && start "$OLD_IMAGE" "$ROLLBACK_ENV" && probe rollback && echo QC_MYSQL_FREEZE_ROLLBACK=healthy >&2||echo QC_MYSQL_FREEZE_ROLLBACK=failed >&2; fi; exit "$s"; }
trap rollback EXIT INT TERM
install -d -m 700 "$RELEASE" "$(dirname "$REPORT")"
needed=true; docker rm -f qc-server >/dev/null; validate "$FREEZE_ENV" "$FREEZE_SHA"; start "$IMAGE" "$FREEZE_ENV"; probe freeze
docker exec -i qc-server python - <<'PY'
import asyncio
from sqlalchemy import text
from app.core.config import settings
from app.core.database import engine
assert settings.MIGRATION_WRITE_FREEZE is True and engine.url.get_backend_name()=="mysql"
async def main():
    async with engine.connect() as c:
        assert int((await c.execute(text("SELECT @@session.transaction_read_only"))).scalar_one())==1
asyncio.run(main())
PY
ln -sfn "$RELEASE" "$BASE/current"
umask 077; python3 - "$REPORT" "$CID" "$IMAGE" "$EXPECTED_IMAGE_ID" "$OLD_ID" "$OLD_IMAGE" "$OLD_RELEASE" <<'PY'
import json,sys
p,cid,image,image_id,old_id,old_image,old_release=sys.argv[1:]
r={"version":1,"status":"PASS","candidate_id":cid,"phase":"MYSQL_APPLICATION_WRITE_FREEZE","image":image,"image_id":image_id,"migration_write_freeze":True,"mysql_session_read_only":True,"etl_active":False,"previous_container_id":old_id,"previous_image":old_image,"previous_release":old_release,"production_database_backend":"mysql","postgresql_cutover_performed":False}
open(p,'w').write(json.dumps(r,sort_keys=True,indent=2)+'\n')
PY
chmod 600 "$REPORT"; success=true; needed=false; trap - EXIT INT TERM
echo QC_MYSQL_FREEZE=PASS; echo "QC_MYSQL_FREEZE_REPORT=$REPORT"
REMOTE
