#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="$ROOT/scripts/deploy_qc_server.sh"
SOURCE="${1:?qc-server source path required}"

bash -n "$SCRIPT"

awk '/cat <<'"'"'REMOTE_PREFLIGHT'"'"'/{capture=1; next} /^REMOTE_PREFLIGHT$/{capture=0; exit} capture' "$SCRIPT" | bash -n
awk '/cat <<'"'"'REMOTE_DEPLOY'"'"'/{capture=1; next} /^REMOTE_DEPLOY$/{capture=0; exit} capture' "$SCRIPT" | bash -n

(
  export QC_DEPLOY_SOURCE_ONLY=1
  # shellcheck source=/dev/null
  source "$SCRIPT"

  qc_deploy_ready_status_allowed candidate 200
  ! qc_deploy_ready_status_allowed candidate 404
  ! qc_deploy_ready_status_allowed candidate 500
  qc_deploy_ready_status_allowed legacy 200
  qc_deploy_ready_status_allowed legacy 404
  ! qc_deploy_ready_status_allowed legacy 500
  ! qc_deploy_ready_status_allowed unknown 200
  [[ "$(qc_deploy_probe_status_mode candidate 200 200)" == strict ]]
  ! qc_deploy_probe_status_mode candidate 200 404 >/dev/null
  ! qc_deploy_probe_status_mode candidate 500 200 >/dev/null
  [[ "$(qc_deploy_probe_status_mode legacy 200 200)" == strict ]]
  [[ "$(qc_deploy_probe_status_mode legacy 200 404)" == legacy_ready_404 ]]
  ! qc_deploy_probe_status_mode legacy 500 404 >/dev/null
  ! qc_deploy_probe_status_mode legacy 200 500 >/dev/null

  temp_root="$(mktemp -d)"
  trap 'rm -rf "$temp_root"' EXIT
  candidate_profile="$temp_root/candidate.env"
  rollback_profile="$temp_root/rollback.env"
  printf '%s\n' 'DB_USER=qc_app' 'DB_PASSWORD=candidate' 'DB_HOST=medqc-mysql8' >"$candidate_profile"
  printf '%s\n' 'DB_PASSWORD=rollback' 'DB_HOST=medqc-mysql8' 'DB_USER=qc_app' >"$rollback_profile"
  candidate_keyset="$(qc_deploy_profile_keyset_sha256 "$candidate_profile")"
  rollback_keyset="$(qc_deploy_profile_keyset_sha256 "$rollback_profile")"
  [[ "$candidate_keyset" == "$rollback_keyset" ]]
  [[ "$(sha256sum "$candidate_profile" | awk '{print $1}')" != "$(sha256sum "$rollback_profile" | awk '{print $1}')" ]]
  printf '%s\n' 'EXTRA_KEY=blocked' >>"$rollback_profile"
  [[ "$candidate_keyset" != "$(qc_deploy_profile_keyset_sha256 "$rollback_profile")" ]]
)

output="$($SCRIPT --dry-run "$SOURCE")"
grep -q '^QC_DEPLOY_MODE=dry-run$' <<<"$output"
grep -q '^QC_DEPLOY_ACTIONS_PERFORMED=none$' <<<"$output"
! grep -Eq 'sshpass|StrictHostKeyChecking=no|UserKnownHostsFile=/dev/null' "$SCRIPT"
! grep -Eq 'cp -a .*\.env|--env-file .*RELEASE_DIR' "$SCRIPT"
grep -q -- '--network "$NETWORK"' "$SCRIPT"
grep -q 'ROLLBACK_ENV' "$SCRIPT"
grep -q '/ready' "$SCRIPT"
grep -Fq 'qc_deploy_probe_status_mode' "$SCRIPT"
grep -Fq 'probe_container candidate' "$SCRIPT"
grep -Fq 'probe_container legacy' "$SCRIPT"
grep -Fq 'probe_rollback_image_once "$OLD_IMAGE"' "$SCRIPT"
grep -Fq -- '--pull=never' "$SCRIPT"
grep -Fq -- '--read-only' "$SCRIPT"
grep -Fq 'ASSISTANT_CONVERSATION_REDIS_REQUIRED' "$SCRIPT"
grep -Fq 'CANDIDATE_PROFILE_SHA256' "$SCRIPT"
grep -Fq 'CANDIDATE_KEYSET_SHA256' "$SCRIPT"
grep -Fq 'ROLLBACK_PROFILE_SHA256' "$SCRIPT"
grep -Fq 'ROLLBACK_KEYSET_SHA256' "$SCRIPT"
grep -Fq 'QC_DEPLOY_CURRENT_CONTAINER_ID' "$SCRIPT"
grep -Fq '[[ "$CURRENT_CONTAINER_ID" == "$EXPECTED_OLD_CONTAINER_ID" ]]' "$SCRIPT"
grep -Fq 'assert_profile_binding "$CANDIDATE_ENV"' "$SCRIPT"
grep -Fq 'assert_profile_binding "$ROLLBACK_ENV"' "$SCRIPT"
grep -Fq '[[ "$actual_profile_sha256" == "$expected_profile_sha256" ]] || return 1' "$SCRIPT"
grep -Fq '[[ "$actual_keyset_sha256" == "$expected_keyset_sha256" ]] || return 1' "$SCRIPT"
grep -Fq 'import pdfplumber, openpyxl, xlrd, docx' "$SCRIPT"
grep -Fq 'client.ping()' "$SCRIPT"
grep -Fq '[[ -z "$IDENTITY_FILE" ]]' "$SCRIPT"
grep -Fq 'SSH_OPTS+=(-i "$IDENTITY_FILE" -o IdentitiesOnly=yes)' "$SCRIPT"

if QC_DEPLOY_CONFIRM=wrong "$SCRIPT" --execute "$SOURCE" >/dev/null 2>&1; then
  echo "execute must reject an invalid confirmation" >&2
  exit 1
fi

echo "qc-deploy hardened script contract passed"
