#!/usr/bin/env bash
set -euo pipefail

qc_deploy_ready_status_allowed() {
  local role="${1:-}" status="${2:-}"
  case "$role" in
    candidate) [[ "$status" == 200 ]] ;;
    legacy) [[ "$status" == 200 || "$status" == 404 ]] ;;
    *) return 2 ;;
  esac
}

qc_deploy_probe_status_mode() {
  local role="${1:-}" health_status="${2:-}" ready_status="${3:-}"
  [[ "$health_status" == 200 ]] || return 1
  qc_deploy_ready_status_allowed "$role" "$ready_status" || return 1
  if [[ "$ready_status" == 404 ]]; then
    printf '%s\n' legacy_ready_404
  else
    printf '%s\n' strict
  fi
}

qc_deploy_profile_keyset_sha256() {
  local path="$1"
  awk '
    /^[[:space:]]*($|#)/ { next }
    {
      key=$0
      sub(/=.*/, "", key)
      print key
    }
  ' "$path" | LC_ALL=C sort | sha256sum | awk '{print $1}'
}

# Shell contract tests source this file to exercise the pure helpers.  This
# mode performs no argument parsing, archive creation, SSH, or Docker action.
if [[ "${QC_DEPLOY_SOURCE_ONLY:-0}" == 1 ]]; then
  return 0 2>/dev/null || exit 0
fi

usage() {
  echo "Usage: $0 [--dry-run|--execute] /absolute/path/to/qc-server" >&2
}

MODE="dry-run"
SOURCE_DIR=""
for argument in "$@"; do
  case "$argument" in
    --dry-run) MODE="dry-run" ;;
    --execute) MODE="execute" ;;
    -*) usage; exit 2 ;;
    *)
      if [[ -n "$SOURCE_DIR" ]]; then usage; exit 2; fi
      SOURCE_DIR="$argument"
      ;;
  esac
done

if [[ -z "$SOURCE_DIR" || ! -d "$SOURCE_DIR/app" || ! -f "$SOURCE_DIR/requirements.txt" ]]; then
  usage
  exit 2
fi
SOURCE_DIR="$(cd "$SOURCE_DIR" && pwd)"

HOST="${QC_DEPLOY_HOST:-192.168.1.54}"
USER="${QC_DEPLOY_USER:-root}"
BASE="${QC_DEPLOY_BASE:-/opt/yiai/qc-server}"
NETWORK="${QC_DEPLOY_NETWORK:-qc-mysql-backend}"
CANDIDATE_ENV="${QC_DEPLOY_CANDIDATE_ENV:-$BASE/secrets/profiles/candidate.env}"
ROLLBACK_ENV="${QC_DEPLOY_ROLLBACK_ENV:-$BASE/secrets/profiles/mysql-rollback.env}"
KNOWN_HOSTS="${QC_DEPLOY_KNOWN_HOSTS:-$HOME/.ssh/known_hosts}"
IDENTITY_FILE="${QC_DEPLOY_IDENTITY_FILE:-}"
MIN_FREE_KB="${QC_DEPLOY_MIN_FREE_KB:-10485760}"

if [[ "$MODE" == "dry-run" ]]; then
  cat <<EOF
QC_DEPLOY_MODE=dry-run
QC_DEPLOY_REMOTE=$USER@$HOST
QC_DEPLOY_BASE=$BASE
QC_DEPLOY_NETWORK=$NETWORK
QC_DEPLOY_CANDIDATE_PROFILE=$CANDIDATE_ENV
QC_DEPLOY_ROLLBACK_PROFILE=$ROLLBACK_ENV
QC_DEPLOY_ACTIONS_PERFORMED=none
QC_DEPLOY_EXECUTE_REQUIRES=QC_DEPLOY_CONFIRM:DEPLOY_QC_SERVER_HARDENED
EOF
  exit 0
fi

if [[ "${QC_DEPLOY_CONFIRM:-}" != "DEPLOY_QC_SERVER_HARDENED" ]]; then
  echo "execute refused: set QC_DEPLOY_CONFIRM=DEPLOY_QC_SERVER_HARDENED" >&2
  exit 2
fi
if [[ ! -f "$KNOWN_HOSTS" ]]; then
  echo "execute refused: trusted known_hosts file is required" >&2
  exit 2
fi
if [[ -z "$IDENTITY_FILE" ]]; then
  echo "execute refused: explicit SSH identity file is required" >&2
  exit 2
fi
if [[ ! -f "$IDENTITY_FILE" ]]; then
  echo "execute refused: SSH identity file is missing" >&2
  exit 2
fi
for command in ssh scp tar; do
  command -v "$command" >/dev/null || { echo "missing local command: $command" >&2; exit 2; }
done

SSH_OPTS=(
  -o BatchMode=yes
  -o StrictHostKeyChecking=yes
  -o "UserKnownHostsFile=$KNOWN_HOSTS"
)
SSH_OPTS+=(-i "$IDENTITY_FILE" -o IdentitiesOnly=yes)

remote_preflight() {
  {
    declare -f qc_deploy_ready_status_allowed
    declare -f qc_deploy_probe_status_mode
    declare -f qc_deploy_profile_keyset_sha256
    cat <<'REMOTE_PREFLIGHT'
set -euo pipefail
BASE="$1"
NETWORK="$2"
CANDIDATE_ENV="$3"
ROLLBACK_ENV="$4"
MIN_FREE_KB="$5"

for command in awk curl df docker flock grep readlink sha256sum sort stat tar wc; do
  command -v "$command" >/dev/null || { echo "missing remote command: $command" >&2; exit 1; }
done

validate_env_profile() {
  local path="$1" mode owner size key count value key_count unique_key_count
  [[ -f "$path" && ! -L "$path" ]] || { echo "external env profile must be a regular non-symlink" >&2; return 1; }
  mode="$(stat -c '%a' "$path")"
  [[ "$mode" == 400 || "$mode" == 600 ]] || { echo "external env profile mode must be 0400 or 0600" >&2; return 1; }
  owner="$(stat -c '%u:%g' "$path")"
  [[ "$owner" == 0:0 ]] || { echo "external env profile must be root:root" >&2; return 1; }
  size="$(stat -c '%s' "$path")"
  (( size <= 1048576 )) || { echo "external env profile exceeds size limit" >&2; return 1; }
  awk '
    /^[[:space:]]*($|#)/ { next }
    /^[A-Z][A-Z0-9_]*=/ { next }
    { exit 1 }
  ' "$path" || { echo "external env profile has an invalid line" >&2; return 1; }
  key_count="$(awk '/^[[:space:]]*($|#)/ {next} {count++} END {print count+0}' "$path")"
  unique_key_count="$(awk '/^[[:space:]]*($|#)/ {next} {key=$0; sub(/=.*/, "", key); print key}' "$path" | LC_ALL=C sort -u | wc -l)"
  (( key_count == unique_key_count )) || { echo "external env profile defines duplicate keys" >&2; return 1; }
  for key in DB_USER DB_HOST DB_PORT DB_NAME DB_PASSWORD ASSISTANT_CONVERSATION_REDIS_URL ASSISTANT_CONVERSATION_REDIS_REQUIRED; do
    count="$(grep -Ec "^${key}=" "$path" || true)"
    [[ "$count" == 1 ]] || { echo "external env profile has an invalid required key count" >&2; return 1; }
  done
  value="$(awk -F= '$1=="DB_USER" {sub(/^[^=]*=/, ""); print; exit}' "$path")"
  [[ "$value" =~ ^[A-Za-z0-9_]+$ && "$value" != root ]] || { echo "external env profile DB_USER is unsafe" >&2; return 1; }
  value="$(awk -F= '$1=="DB_HOST" {sub(/^[^=]*=/, ""); print; exit}' "$path")"
  [[ "$value" == medqc-mysql8 ]] || { echo "external env profile DB_HOST must use container DNS" >&2; return 1; }
  value="$(awk -F= '$1=="DB_PORT" {sub(/^[^=]*=/, ""); print; exit}' "$path")"
  [[ "$value" == 3306 ]] || { echo "external env profile DB_PORT must use the container port" >&2; return 1; }
  value="$(awk -F= '$1=="DB_NAME" {sub(/^[^=]*=/, ""); print; exit}' "$path")"
  [[ "$value" == medqc ]] || { echo "external env profile DB_NAME is invalid" >&2; return 1; }
  value="$(awk -F= '$1=="ASSISTANT_CONVERSATION_REDIS_URL" {sub(/^[^=]*=/, ""); print; exit}' "$path")"
  [[ -n "$value" ]] || { echo "external env profile Redis URL is required" >&2; return 1; }
  value="$(awk -F= '$1=="ASSISTANT_CONVERSATION_REDIS_REQUIRED" {sub(/^[^=]*=/, ""); print; exit}' "$path")"
  [[ "${value,,}" == true ]] || { echo "external env profile must require Redis" >&2; return 1; }
}

http_status() {
  local url="$1" code
  code="$(curl --noproxy '*' --silent --show-error --output /dev/null --max-time 5 --write-out '%{http_code}' "$url" || true)"
  [[ "$code" =~ ^[0-9]{3}$ ]] || code=000
  printf '%s\n' "$code"
}

probe_runtime_dependencies() {
  local container="$1"
  docker exec "$container" python -c 'import asyncio; from app.core.database import test_database_connection; raise SystemExit(0 if asyncio.run(test_database_connection()) else 1)' >/dev/null 2>&1 || return 1
  docker exec "$container" python -c 'import pdfplumber, openpyxl, xlrd, docx' >/dev/null 2>&1 || return 1
  docker exec "$container" python -c 'import os; from redis import Redis; url=os.environ.get("ASSISTANT_CONVERSATION_REDIS_URL", ""); client=Redis.from_url(url, socket_connect_timeout=2, socket_timeout=2) if url else None; ok=bool(client and client.ping()); client and client.close(); raise SystemExit(0 if ok else 1)' >/dev/null 2>&1 || return 1
}

probe_current_container() {
  local health_status ready_status ready_mode
  health_status="$(http_status http://127.0.0.1:8001/health)"
  ready_status="$(http_status http://127.0.0.1:8001/ready)"
  ready_mode="$(qc_deploy_probe_status_mode legacy "$health_status" "$ready_status")" || return 1
  probe_runtime_dependencies qc-server || return 1
  printf '%s\n' "$ready_mode"
}

probe_rollback_image_once() {
  local image="$1" probe_name="qc-server-rollback-profile-probe-$$"
  docker run --rm --pull=never \
    --name "$probe_name" \
    --network "$NETWORK" \
    --env-file "$ROLLBACK_ENV" \
    --env PYTHONDONTWRITEBYTECODE=1 \
    --cpus=1.0 \
    --memory=1g \
    --pids-limit=256 \
    --read-only \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
    --cap-drop=ALL \
    --security-opt no-new-privileges:true \
    --entrypoint python \
    "$image" -c 'import asyncio, os; import pdfplumber, openpyxl, xlrd, docx; from app.core.database import test_database_connection; from redis import Redis; db_ok=bool(asyncio.run(test_database_connection())); url=os.environ.get("ASSISTANT_CONVERSATION_REDIS_URL", ""); client=Redis.from_url(url, socket_connect_timeout=2, socket_timeout=2) if url else None; redis_ok=bool(client and client.ping()); client and client.close(); raise SystemExit(0 if db_ok and redis_ok else 1)' \
    >/dev/null 2>&1
}

validate_env_profile "$CANDIDATE_ENV"
validate_env_profile "$ROLLBACK_ENV"
[[ "$(readlink -f "$CANDIDATE_ENV")" != "$(readlink -f "$ROLLBACK_ENV")" ]] || { echo "candidate and rollback profiles must be distinct files" >&2; exit 1; }
CANDIDATE_PROFILE_SHA256="$(sha256sum "$CANDIDATE_ENV" | awk '{print $1}')"
ROLLBACK_PROFILE_SHA256="$(sha256sum "$ROLLBACK_ENV" | awk '{print $1}')"
CANDIDATE_KEYSET_SHA256="$(qc_deploy_profile_keyset_sha256 "$CANDIDATE_ENV")"
ROLLBACK_KEYSET_SHA256="$(qc_deploy_profile_keyset_sha256 "$ROLLBACK_ENV")"
[[ "$CANDIDATE_KEYSET_SHA256" == "$ROLLBACK_KEYSET_SHA256" ]] || { echo "candidate and rollback profile keysets differ" >&2; exit 1; }
[[ -d "$BASE/releases" ]] || { echo "release root is missing" >&2; exit 1; }
OLD_RELEASE="$(readlink -f "$BASE/current")"
[[ "$OLD_RELEASE" == "$BASE"/releases/* && -d "$OLD_RELEASE" ]] || { echo "current release is outside the reviewed root" >&2; exit 1; }
docker inspect qc-server >/dev/null
OLD_CONTAINER_ID="$(docker inspect qc-server --format '{{.Id}}')"
OLD_IMAGE="$(docker inspect qc-server --format '{{.Config.Image}}')"
[[ "$OLD_CONTAINER_ID" =~ ^[0-9a-f]{64}$ && -n "$OLD_IMAGE" ]] || { echo "cannot determine current image/container" >&2; exit 1; }
docker inspect medqc-mysql8 >/dev/null
docker inspect qc-assistant-redis >/dev/null
[[ "$(docker network inspect "$NETWORK" --format '{{.Driver}}')" == bridge ]] || { echo "dedicated bridge network is missing" >&2; exit 1; }
docker inspect medqc-mysql8 --format '{{json .NetworkSettings.Networks}}' | grep -Fq "\"$NETWORK\"" || { echo "MySQL is not attached to the dedicated network" >&2; exit 1; }
docker inspect qc-assistant-redis --format '{{json .NetworkSettings.Networks}}' | grep -Fq "\"$NETWORK\"" || { echo "Redis is not attached to the dedicated network" >&2; exit 1; }
available="$(df -Pk "$BASE" | awk 'NR==2 {print $4}')"
(( available >= MIN_FREE_KB )) || { echo "insufficient release disk headroom" >&2; exit 1; }
CURRENT_READY_MODE="$(probe_current_container)" || { echo "current qc-server probe failed" >&2; exit 1; }
probe_rollback_image_once "$OLD_IMAGE" || { echo "old image with rollback profile/network probe failed" >&2; exit 1; }
printf 'QC_DEPLOY_CANDIDATE_PROFILE_SHA256=%s\n' "$CANDIDATE_PROFILE_SHA256"
printf 'QC_DEPLOY_CANDIDATE_KEYSET_SHA256=%s\n' "$CANDIDATE_KEYSET_SHA256"
printf 'QC_DEPLOY_ROLLBACK_PROFILE_SHA256=%s\n' "$ROLLBACK_PROFILE_SHA256"
printf 'QC_DEPLOY_ROLLBACK_KEYSET_SHA256=%s\n' "$ROLLBACK_KEYSET_SHA256"
printf 'QC_DEPLOY_CURRENT_CONTAINER_ID=%s\n' "$OLD_CONTAINER_ID"
printf 'QC_DEPLOY_PREFLIGHT_READY_MODE=%s\n' "$CURRENT_READY_MODE"
echo "QC_DEPLOY_PREFLIGHT=pass"
REMOTE_PREFLIGHT
  } | ssh "${SSH_OPTS[@]}" "$USER@$HOST" bash -s -- \
    "$BASE" "$NETWORK" "$CANDIDATE_ENV" "$ROLLBACK_ENV" "$MIN_FREE_KB"
}

# The preflight creates only one hardened --rm probe container.  It does not
# modify application data, stop production, upload an archive, or persist an
# image/container/network/volume change.
PREFLIGHT_OUTPUT="$(remote_preflight)"

preflight_hash() {
  local key="$1" line count value
  count="$(grep -Ec "^${key}=[0-9a-f]{64}$" <<<"$PREFLIGHT_OUTPUT" || true)"
  [[ "$count" == 1 ]] || { echo "remote preflight returned an invalid $key binding" >&2; exit 1; }
  line="$(grep -E "^${key}=[0-9a-f]{64}$" <<<"$PREFLIGHT_OUTPUT")"
  value="${line#*=}"
  printf '%s\n' "$value"
}

CANDIDATE_PROFILE_SHA256="$(preflight_hash QC_DEPLOY_CANDIDATE_PROFILE_SHA256)"
CANDIDATE_KEYSET_SHA256="$(preflight_hash QC_DEPLOY_CANDIDATE_KEYSET_SHA256)"
ROLLBACK_PROFILE_SHA256="$(preflight_hash QC_DEPLOY_ROLLBACK_PROFILE_SHA256)"
ROLLBACK_KEYSET_SHA256="$(preflight_hash QC_DEPLOY_ROLLBACK_KEYSET_SHA256)"
EXPECTED_OLD_CONTAINER_ID="$(preflight_hash QC_DEPLOY_CURRENT_CONTAINER_ID)"
grep -qx 'QC_DEPLOY_PREFLIGHT=pass' <<<"$PREFLIGHT_OUTPUT" || { echo "remote preflight did not pass" >&2; exit 1; }
PREFLIGHT_READY_COUNT="$(grep -Ec '^QC_DEPLOY_PREFLIGHT_READY_MODE=(strict|legacy_ready_404)$' <<<"$PREFLIGHT_OUTPUT" || true)"
[[ "$PREFLIGHT_READY_COUNT" == 1 ]] || { echo "remote preflight returned an invalid ready mode" >&2; exit 1; }
grep -E '^QC_DEPLOY_PREFLIGHT(_READY_MODE)?=' <<<"$PREFLIGHT_OUTPUT"

RELEASE="release-$(date +%Y%m%d-%H%M%S)"
ARCHIVE="$(mktemp -t "qc-server-${RELEASE}.XXXXXX.tar.gz")"
REMOTE_ARCHIVE="/tmp/qc-server-${RELEASE}.tar.gz"
trap 'rm -f "$ARCHIVE"' EXIT

export COPYFILE_DISABLE=1
tar -C "$SOURCE_DIR" -czf "$ARCHIVE" \
  --exclude='.git' \
  --exclude='.venv' \
  --exclude='venv' \
  --exclude='__pycache__' \
  --exclude='*.pyc' \
  --exclude='.pytest_cache' \
  --exclude='.env' \
  --exclude='.env.*' \
  --exclude='db-config-backup-*' \
  --exclude='uploads' \
  --exclude='logs' \
  --exclude='temp_uploads' \
  .
if tar -tzf "$ARCHIVE" | grep -Eq '(^|/)\.env($|\.)|(^|/)db-config-backup-'; then
  echo "release archive contains a forbidden runtime environment or backup member" >&2
  exit 1
fi

scp "${SSH_OPTS[@]}" "$ARCHIVE" "$USER@$HOST:$REMOTE_ARCHIVE"

{
  declare -f qc_deploy_ready_status_allowed
  declare -f qc_deploy_probe_status_mode
  declare -f qc_deploy_profile_keyset_sha256
  cat <<'REMOTE_DEPLOY'
set -euo pipefail
RELEASE="$1"
ARCHIVE="$2"
BASE="$3"
NETWORK="$4"
CANDIDATE_ENV="$5"
ROLLBACK_ENV="$6"
CANDIDATE_PROFILE_SHA256="$7"
CANDIDATE_KEYSET_SHA256="$8"
ROLLBACK_PROFILE_SHA256="$9"
ROLLBACK_KEYSET_SHA256="${10}"
EXPECTED_OLD_CONTAINER_ID="${11}"
RELEASE_DIR="$BASE/releases/$RELEASE"
IMAGE="qc-server:$RELEASE"
LOCK_FILE="$BASE/.deploy.lock"

exec 9>"$LOCK_FILE"
flock -n 9 || { echo "another qc-server deployment is active" >&2; exit 1; }

OLD_RELEASE="$(readlink -f "$BASE/current")"
CURRENT_CONTAINER_ID="$(docker inspect qc-server --format '{{.Id}}')"
OLD_IMAGE="$(docker inspect qc-server --format '{{.Config.Image}}')"
[[ "$CURRENT_CONTAINER_ID" == "$EXPECTED_OLD_CONTAINER_ID" ]] || { echo "current qc-server changed after preflight" >&2; exit 1; }
[[ "$OLD_RELEASE" == "$BASE"/releases/* && -d "$OLD_RELEASE" && -n "$OLD_IMAGE" ]] || { echo "cannot determine rollback release" >&2; exit 1; }

cleanup_archive() { rm -f "$ARCHIVE"; }
trap cleanup_archive EXIT
mkdir -p "$RELEASE_DIR"
tar -xzf "$ARCHIVE" -C "$RELEASE_DIR"
if find "$RELEASE_DIR" -name '.env' -o -name '.env.*' | grep -q .; then
  echo "extracted release contains a runtime environment file" >&2
  exit 1
fi
echo "Building $IMAGE"
docker build -t "$IMAGE" "$RELEASE_DIR"

start_container() {
  local image="$1" env_profile="$2"
  docker create \
    --name qc-server \
    --restart unless-stopped \
    --network "$NETWORK" \
    --env-file "$env_profile" \
    -p 8001:8000 \
    -v "$BASE/uploads:/app/uploads" \
    -v "$BASE/logs:/app/logs" \
    -v "$BASE/temp_uploads:/app/temp_uploads" \
    "$image" >/dev/null || return 1
  docker start qc-server >/dev/null || return 1
}

assert_profile_binding() {
  local path="$1" expected_profile_sha256="$2" expected_keyset_sha256="$3"
  local actual_profile_sha256 actual_keyset_sha256 mode owner
  [[ -f "$path" && ! -L "$path" ]] || return 1
  mode="$(stat -c '%a' "$path")"
  owner="$(stat -c '%u:%g' "$path")"
  [[ "$mode" == 400 || "$mode" == 600 ]] || return 1
  [[ "$owner" == 0:0 ]] || return 1
  actual_profile_sha256="$(sha256sum "$path" | awk '{print $1}')"
  actual_keyset_sha256="$(qc_deploy_profile_keyset_sha256 "$path")"
  [[ "$actual_profile_sha256" == "$expected_profile_sha256" ]] || return 1
  [[ "$actual_keyset_sha256" == "$expected_keyset_sha256" ]] || return 1
}

http_status() {
  local url="$1" code
  code="$(curl --noproxy '*' --silent --show-error --output /dev/null --max-time 5 --write-out '%{http_code}' "$url" || true)"
  [[ "$code" =~ ^[0-9]{3}$ ]] || code=000
  printf '%s\n' "$code"
}

probe_runtime_dependencies() {
  docker exec qc-server python -c 'import asyncio; from app.core.database import test_database_connection; raise SystemExit(0 if asyncio.run(test_database_connection()) else 1)' >/dev/null 2>&1 || return 1
  docker exec qc-server python -c 'import pdfplumber, openpyxl, xlrd, docx' >/dev/null 2>&1 || return 1
  docker exec qc-server python -c 'import os; from redis import Redis; url=os.environ.get("ASSISTANT_CONVERSATION_REDIS_URL", ""); client=Redis.from_url(url, socket_connect_timeout=2, socket_timeout=2) if url else None; ok=bool(client and client.ping()); client and client.close(); raise SystemExit(0 if ok else 1)' >/dev/null 2>&1 || return 1
}

PROBE_READY_MODE=""
probe_container() {
  local role="$1" health_status ready_status ready_mode
  PROBE_READY_MODE=""
  for _ in $(seq 1 90); do
    health_status="$(http_status http://127.0.0.1:8001/health)"
    ready_status="$(http_status http://127.0.0.1:8001/ready)"
    if [[ "$role" == candidate && "$health_status" == 200 && "$ready_status" == 404 ]]; then
      return 1
    fi
    ready_mode="$(qc_deploy_probe_status_mode "$role" "$health_status" "$ready_status")" || ready_mode=""
    if [[ -n "$ready_mode" ]] && probe_runtime_dependencies; then
      PROBE_READY_MODE="$ready_mode"
      return 0
    fi
    sleep 2
  done
  return 1
}

deployment_started=false
deployment_succeeded=false
rollback_running=false
rollback() {
  local original_status="$1"
  [[ "$deployment_started" == true && "$deployment_succeeded" != true && "$rollback_running" != true ]] || return "$original_status"
  rollback_running=true
  echo "Deployment failed; rolling back to the recorded image/profile/network" >&2
  docker rm -f qc-server >/dev/null 2>&1 || true
  ln -sfn "$OLD_RELEASE" "$BASE/current"
  if assert_profile_binding "$ROLLBACK_ENV" "$ROLLBACK_PROFILE_SHA256" "$ROLLBACK_KEYSET_SHA256" \
    && start_container "$OLD_IMAGE" "$ROLLBACK_ENV" \
    && probe_container legacy; then
    echo "QC_DEPLOY_ROLLBACK=healthy" >&2
    echo "QC_DEPLOY_ROLLBACK_READY_MODE=$PROBE_READY_MODE" >&2
  else
    echo "QC_DEPLOY_ROLLBACK=failed" >&2
  fi
  return "$original_status"
}
on_exit() {
  local status="$?"
  trap - EXIT INT TERM
  rollback "$status"
  exit "$status"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

deployment_started=true
docker rm -f qc-server >/dev/null
assert_profile_binding "$CANDIDATE_ENV" "$CANDIDATE_PROFILE_SHA256" "$CANDIDATE_KEYSET_SHA256"
start_container "$IMAGE" "$CANDIDATE_ENV"
probe_container candidate
CANDIDATE_READY_MODE="$PROBE_READY_MODE"
ln -sfn "$RELEASE_DIR" "$BASE/current"
deployment_succeeded=true
trap - EXIT INT TERM
cleanup_archive

echo "QC_DEPLOY_RELEASE=$RELEASE"
echo "QC_DEPLOY_IMAGE=$IMAGE"
echo "QC_DEPLOY_NETWORK=$NETWORK"
echo "QC_DEPLOY_ENV_PROFILE=$CANDIDATE_ENV"
echo "QC_DEPLOY_CANDIDATE_READY_MODE=$CANDIDATE_READY_MODE"
docker ps --filter name='^/qc-server$' --format 'QC_DEPLOY_CONTAINER={{.Names}} {{.Image}} {{.Status}} {{.Ports}}'
curl --noproxy '*' -fsS http://127.0.0.1:8001/health
REMOTE_DEPLOY
} | ssh "${SSH_OPTS[@]}" "$USER@$HOST" bash -s -- \
  "$RELEASE" "$REMOTE_ARCHIVE" "$BASE" "$NETWORK" \
  "$CANDIDATE_ENV" "$ROLLBACK_ENV" \
  "$CANDIDATE_PROFILE_SHA256" "$CANDIDATE_KEYSET_SHA256" \
  "$ROLLBACK_PROFILE_SHA256" "$ROLLBACK_KEYSET_SHA256" \
  "$EXPECTED_OLD_CONTAINER_ID"
