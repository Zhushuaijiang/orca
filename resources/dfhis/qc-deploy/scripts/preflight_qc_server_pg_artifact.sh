#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 [--dry-run|--execute] /absolute/path/to/qc-server-candidate.docker.tar" >&2
}

MODE=dry-run
ARTIFACT=""
for argument in "$@"; do
  case "$argument" in
    --dry-run) MODE=dry-run ;;
    --execute) MODE=execute ;;
    -*) usage; exit 2 ;;
    *)
      [[ -z "$ARTIFACT" ]] || { usage; exit 2; }
      ARTIFACT="$argument"
      ;;
  esac
done

[[ -n "$ARTIFACT" ]] || { usage; exit 2; }

HOST="${QC_DEPLOY_HOST:-192.168.1.54}"
USER="${QC_DEPLOY_USER:-root}"
BASE="${QC_DEPLOY_BASE:-/opt/yiai/qc-server}"
CID="${QC_DEPLOY_CANDIDATE_ID:-}"
ARTIFACT_SHA256="${QC_DEPLOY_ARTIFACT_SHA256:-}"
IMAGE="${QC_DEPLOY_IMAGE:-}"
IMAGE_ID="${QC_DEPLOY_IMAGE_ID:-}"
PROFILE="${QC_DEPLOY_PG_PREFLIGHT_ENV:-}"
PROFILE_SHA256="${QC_DEPLOY_PG_PREFLIGHT_ENV_SHA256:-}"
NETWORK="${QC_DEPLOY_PG_NETWORK:-qc-db-network}"
KNOWN_HOSTS="${QC_DEPLOY_KNOWN_HOSTS:-$HOME/.ssh/known_hosts}"
IDENTITY_FILE="${QC_DEPLOY_IDENTITY_FILE:-}"

if [[ "$MODE" == dry-run ]]; then
  cat <<EOF
QC_PG_PREFLIGHT_MODE=dry-run
QC_PG_PREFLIGHT_REMOTE=$USER@$HOST
QC_PG_PREFLIGHT_CANDIDATE_ID=$CID
QC_PG_PREFLIGHT_IMAGE=$IMAGE
QC_PG_PREFLIGHT_NETWORK=$NETWORK
QC_PG_PREFLIGHT_PROFILE=$PROFILE
QC_PG_PREFLIGHT_ACTIONS_PERFORMED=none
QC_PG_PREFLIGHT_EXECUTE_REQUIRES=QC_DEPLOY_CONFIRM:PREFLIGHT_QC_SERVER_PG_ARTIFACT
EOF
  exit 0
fi

[[ "${QC_DEPLOY_CONFIRM:-}" == PREFLIGHT_QC_SERVER_PG_ARTIFACT ]] || {
  echo "execute refused: invalid confirmation" >&2
  exit 2
}
[[ -f "$ARTIFACT" && ! -L "$ARTIFACT" ]] || { echo "artifact is missing or unsafe" >&2; exit 2; }
[[ "$CID" =~ ^[0-9a-f]{12}$ ]] || { echo "candidate id is invalid" >&2; exit 2; }
[[ "$ARTIFACT_SHA256" =~ ^[0-9a-f]{64}$ ]] || { echo "artifact SHA-256 is invalid" >&2; exit 2; }
[[ "$IMAGE" == "qc-server:candidate-$CID-linux-amd64" ]] || { echo "image tag is not content addressed" >&2; exit 2; }
[[ "$IMAGE_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "image id is invalid" >&2; exit 2; }
[[ "$PROFILE" == "$BASE"/secrets/profiles/qc-server-pg-preflight-"$CID"-*.env ]] || {
  echo "preflight profile path is outside the reviewed namespace" >&2
  exit 2
}
[[ "$PROFILE_SHA256" =~ ^[0-9a-f]{64}$ ]] || { echo "profile SHA-256 is invalid" >&2; exit 2; }
[[ -f "$KNOWN_HOSTS" && -f "$IDENTITY_FILE" ]] || { echo "fixed SSH trust files are required" >&2; exit 2; }
for command in scp ssh shasum; do command -v "$command" >/dev/null || exit 2; done
[[ "$(shasum -a 256 "$ARTIFACT" | awk '{print $1}')" == "$ARTIFACT_SHA256" ]] || {
  echo "local artifact SHA-256 mismatch" >&2
  exit 2
}

SSH_OPTS=(
  -o BatchMode=yes
  -o StrictHostKeyChecking=yes
  -o "UserKnownHostsFile=$KNOWN_HOSTS"
  -o IdentitiesOnly=yes
  -i "$IDENTITY_FILE"
)
REMOTE_ARTIFACT="/tmp/qc-server-pg-preflight-$CID-$$.docker.tar"
scp "${SSH_OPTS[@]}" "$ARTIFACT" "$USER@$HOST:$REMOTE_ARTIFACT"

ssh "${SSH_OPTS[@]}" "$USER@$HOST" bash -s -- \
  "$BASE" "$CID" "$REMOTE_ARTIFACT" "$ARTIFACT_SHA256" "$IMAGE" "$IMAGE_ID" \
  "$PROFILE" "$PROFILE_SHA256" "$NETWORK" <<'REMOTE'
set -euo pipefail
BASE="$1"
CID="$2"
ARTIFACT="$3"
ARTIFACT_SHA256="$4"
IMAGE="$5"
EXPECTED_IMAGE_ID="$6"
PROFILE="$7"
PROFILE_SHA256="$8"
NETWORK="$9"
NAME="qc-server-pg-formal-preflight-$CID"
ROOT="$BASE/candidates/$CID"
RUNTIME="$ROOT/formal-preflight-runtime"
REPORT="$ROOT/formal-preflight-report.json"
LOCK="$BASE/.pg-artifact-preflight.lock"
PRODUCTION_CONTAINER_ID="$(docker inspect qc-server --format '{{.Id}}')"
PRODUCTION_IMAGE="$(docker inspect qc-server --format '{{.Config.Image}}')"
PRODUCTION_RELEASE="$(readlink -f "$BASE/current")"

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -f "$ARTIFACT"
}
trap cleanup EXIT INT TERM
exec 9>"$LOCK"
flock -n 9 || { echo "another PostgreSQL artifact preflight is active" >&2; exit 1; }
docker ps --format '{{.Names}}' | grep -q '^medqc-etl-cycle-' && {
  echo "preflight refused while ETL is active" >&2
  exit 3
}
[[ -f "$PROFILE" && ! -L "$PROFILE" ]] || exit 1
[[ "$(stat -c '%a:%u:%g' "$PROFILE")" == 400:0:0 ]] || exit 1
[[ "$(sha256sum "$PROFILE" | awk '{print $1}')" == "$PROFILE_SHA256" ]] || exit 1
[[ "$(tr -d '\n' < "$PROFILE.sha256")" == "$PROFILE_SHA256" ]] || exit 1
for key in DB_DRIVER DB_READ_ONLY DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME \
  ASSISTANT_CONVERSATION_REDIS_URL ASSISTANT_CONVERSATION_REDIS_REQUIRED \
  DISABLE_EXTERNAL_INTEGRATIONS STARTUP_RECOVER_ORPHAN_OCR_TASKS; do
  [[ "$(grep -Ec "^${key}=" "$PROFILE" || true)" == 1 ]] || exit 1
done
profile_value() { awk -F= -v key="$1" '$1==key {sub(/^[^=]*=/, ""); print; exit}' "$PROFILE"; }
[[ "$(profile_value DB_DRIVER)" == postgresql+asyncpg ]]
[[ "$(profile_value DB_READ_ONLY)" == true ]]
[[ "$(profile_value DB_HOST)" == medqc-postgres17 ]]
[[ "$(profile_value DB_PORT)" == 5432 ]]
[[ "$(profile_value DB_USER)" != root ]]
[[ "$(profile_value ASSISTANT_CONVERSATION_REDIS_REQUIRED)" == true ]]
[[ "$(profile_value DISABLE_EXTERNAL_INTEGRATIONS)" == false ]]
[[ "$(profile_value STARTUP_RECOVER_ORPHAN_OCR_TASKS)" == false ]]
[[ "$(docker network inspect "$NETWORK" --format '{{.Driver}}')" == bridge ]]
for dependency in medqc-postgres17 qc-assistant-redis; do
  docker inspect "$dependency" --format '{{json .NetworkSettings.Networks}}' | grep -Fq "\"$NETWORK\"" || exit 1
done
printf '%s  %s\n' "$ARTIFACT_SHA256" "$ARTIFACT" | sha256sum -c - >/dev/null
docker load -i "$ARTIFACT" >/dev/null
[[ "$(docker image inspect "$IMAGE" --format '{{.Id}}')" == "$EXPECTED_IMAGE_ID" ]]
[[ "$(docker image inspect "$IMAGE" --format '{{.Os}}/{{.Architecture}}')" == linux/amd64 ]]
[[ "$(docker image inspect "$IMAGE" --format '{{.Config.User}}')" == app:app ]]
[[ "$(docker image inspect "$IMAGE" --format '{{index .Config.Labels "qc.candidate.id"}}')" == "$CID" ]]

docker rm -f "$NAME" >/dev/null 2>&1 || true
install -d -m 750 -o 10001 -g 10001 \
  "$RUNTIME/logs" "$RUNTIME/uploads" "$RUNTIME/temp_uploads" "$RUNTIME/uploaded_word_files"
docker run -d --name "$NAME" --restart=no --network "$NETWORK" --env-file "$PROFILE" \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m \
  --cap-drop=ALL --security-opt no-new-privileges:true \
  --memory=1g --cpus=1 --pids-limit=256 \
  -v "$RUNTIME/logs:/app/logs" -v "$RUNTIME/uploads:/app/uploads" \
  -v "$RUNTIME/temp_uploads:/app/temp_uploads" \
  -v "$RUNTIME/uploaded_word_files:/app/uploaded_word_files" "$IMAGE" >/dev/null
for _ in $(seq 1 75); do
  state="$(docker inspect "$NAME" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}')"
  [[ "$state" == healthy ]] && break
  [[ "$state" == unhealthy || "$state" == exited || "$state" == dead ]] && exit 1
  sleep 2
done
[[ "$(docker inspect "$NAME" --format '{{.State.Health.Status}}')" == healthy ]]
[[ "$(docker inspect "$NAME" --format '{{.HostConfig.ReadonlyRootfs}}')" == true ]]
[[ "$(docker inspect "$NAME" --format '{{.RestartCount}}')" == 0 ]]
[[ "$(docker inspect "$NAME" --format '{{json .HostConfig.PortBindings}}')" == '{}' ]]
docker exec "$NAME" python -c 'import urllib.request; assert urllib.request.urlopen("http://127.0.0.1:8000/health",timeout=5).status==200; assert urllib.request.urlopen("http://127.0.0.1:8000/ready",timeout=5).status==200'
docker exec "$NAME" pip check >/dev/null
docker exec "$NAME" python -c 'import pdfplumber,openpyxl,xlrd,docx,asyncpg,redis'
docker exec -i "$NAME" python - <<'PY'
import asyncio, os
from redis import Redis
from sqlalchemy import text
from app.core.database import engine
async def main():
    assert engine.url.get_backend_name() == "postgresql"
    async with engine.connect() as connection:
        row=(await connection.execute(text("select 1,current_setting('transaction_read_only')"))).one()
        assert row == (1, "on")
asyncio.run(main())
client=Redis.from_url(os.environ["ASSISTANT_CONVERSATION_REDIS_URL"],socket_connect_timeout=3,socket_timeout=3)
assert client.ping(); client.close()
PY
[[ "$(docker inspect qc-server --format '{{.Id}}')" == "$PRODUCTION_CONTAINER_ID" ]]
[[ "$(docker inspect qc-server --format '{{.Config.Image}}')" == "$PRODUCTION_IMAGE" ]]
[[ "$(readlink -f "$BASE/current")" == "$PRODUCTION_RELEASE" ]]
umask 077
python3 - "$REPORT" "$CID" "$IMAGE" "$EXPECTED_IMAGE_ID" "$ARTIFACT_SHA256" "$PROFILE_SHA256" "$NETWORK" \
  "$PRODUCTION_CONTAINER_ID" "$PRODUCTION_IMAGE" "$PRODUCTION_RELEASE" <<'PY'
import json,sys
path,cid,image,image_id,artifact_sha,profile_sha,network,production_id,production_image,production_release=sys.argv[1:]
report={"version":1,"status":"PASS","mode":"NON_PRODUCTION_PREFLIGHT","candidate_id":cid,
"image":image,"image_id":image_id,"artifact_sha256":artifact_sha,"profile_sha256":profile_sha,
"network":network,"health_http":200,"ready_http":200,"database_backend":"postgresql",
"transaction_read_only":"on","redis_ping":True,"pip_check":True,
"production_container_id":production_id,"production_image":production_image,
"production_release":production_release,"production_unchanged":True,"production_switch_performed":False}
open(path,"w").write(json.dumps(report,sort_keys=True,indent=2)+"\n")
PY
chmod 600 "$REPORT"
echo "QC_PG_ARTIFACT_PREFLIGHT=PASS"
echo "QC_PG_ARTIFACT_PREFLIGHT_REPORT=$REPORT"
REMOTE
