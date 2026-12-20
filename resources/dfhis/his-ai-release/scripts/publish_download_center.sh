#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
Usage: publish_download_center.sh --client-dir DIR --version VERSION --replace-existing [options]
Options:
  --host HOST          SSH target (default: root@192.168.1.10)
  --base DIR           Bot-manager directory on the target
  --public-base URL    Public download-center URL
EOF
}

CLIENT_DIR=""; VERSION=""; REPLACE=false
REMOTE_HOST="root@192.168.1.10"
REMOTE_BASE="/opt/workspace/github/hermes-agent-260623/bot_manager"
PUBLIC_BASE="http://192.168.1.10:18800"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --client-dir) CLIENT_DIR="$2"; shift 2 ;;
    --version) VERSION="$2"; shift 2 ;;
    --replace-existing) REPLACE=true; shift ;;
    --host) REMOTE_HOST="$2"; shift 2 ;;
    --base) REMOTE_BASE="$2"; shift 2 ;;
    --public-base) PUBLIC_BASE="${2%/}"; shift 2 ;;
    *) usage; exit 2 ;;
  esac
done
[[ -n "$CLIENT_DIR" && -n "$VERSION" && "$REPLACE" == true ]] || { usage; exit 2; }
CLIENT_DIR="$(cd "$CLIENT_DIR" && pwd)"
MAC_SOURCE="$CLIENT_DIR/dist/qc-client-setup-${VERSION}.zip"
WIN_SOURCE="$CLIENT_DIR/dist/qc-client-setup-${VERSION}.exe"
[[ -f "$MAC_SOURCE" && -f "$WIN_SOURCE" ]] || { echo "Expected artifacts are missing" >&2; exit 1; }

MAC_SIZE="$(stat -f %z "$MAC_SOURCE")"; WIN_SIZE="$(stat -f %z "$WIN_SOURCE")"
MAC_SHA="$(shasum -a 256 "$MAC_SOURCE" | awk '{print $1}')"
WIN_SHA="$(shasum -a 256 "$WIN_SOURCE" | awk '{print $1}')"
STAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)"; STAMP_ID="$(date -u +%Y%m%d-%H%M%S)"
LOCAL_STAGE="$(mktemp -d /tmp/his-ai-release.XXXXXX)"
REMOTE_STAGE="/tmp/his-ai-release-${VERSION}-${STAMP_ID}"
EXISTING_RELEASES="$LOCAL_STAGE/existing-releases.json"
cleanup() { rm -rf "$LOCAL_STAGE"; }
trap cleanup EXIT

scp -o BatchMode=yes -o StrictHostKeyChecking=yes "$REMOTE_HOST:$REMOTE_BASE/static/downloads/his-ai-assistant/releases.json" "$EXISTING_RELEASES" || true
python3 - "$LOCAL_STAGE/latest.json" "$LOCAL_STAGE/releases.json" "$EXISTING_RELEASES" "$VERSION" "$STAMP" "$MAC_SIZE" "$MAC_SHA" "$WIN_SIZE" "$WIN_SHA" <<'PY'
import json, sys
latest_path, releases_path, existing_path, version, stamp, mac_size, mac_sha, win_size, win_sha = sys.argv[1:]
def platform(name, ext, size, sha):
    filename = f"his-ai-assistant-{name}-{version}.{ext}"
    return {"filename": filename, "download_name": filename, "path": f"releases/{version}/{filename}", "size": int(size), "sha256": sha}
downloads = {"macos": platform("macos-arm64", "zip", mac_size, mac_sha), "windows": platform("windows-x64", "exe", win_size, win_sha)}
latest = {"schemaVersion": 1, "version": version, "published_at": stamp, "notes": "生产发布；问答模型由服务端当前 AI 服务配置选择。macOS 安装包当前未进行 Apple Developer ID 签名。", "downloads": downloads}
open(latest_path, "w", encoding="utf-8").write(json.dumps(latest, ensure_ascii=False, indent=2) + "\n")
try:
    existing = json.load(open(existing_path, encoding="utf-8"))
except (FileNotFoundError, json.JSONDecodeError):
    existing = {}
history = [item for item in existing.get("releases", []) if item.get("version") != version]
release_index = {"schemaVersion": 1, "latest": {"version": version, "published_at": stamp, "downloads": {k: {key: value[key] for key in ("filename", "path", "size", "sha256")} for k, value in downloads.items()}}, "releases": [{"version": version, "published_at": stamp}, *history]}
open(releases_path, "w", encoding="utf-8").write(json.dumps(release_index, ensure_ascii=False, indent=2) + "\n")
PY

ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$REMOTE_HOST" "set -euo pipefail; base='$REMOTE_BASE'; release=\"\$base/static/downloads/his-ai-assistant/releases/$VERSION\"; backup=\"\$base/.deploy-backups/his-ai-assistant-$VERSION-$STAMP_ID\"; install -d -m 0755 \"\$release\" \"\$backup\" '$REMOTE_STAGE'; for f in \"\$release\"/* \"\$base/static/downloads/his-ai-assistant/latest.json\" \"\$base/static/downloads/his-ai-assistant/releases.json\"; do [[ -f \"\$f\" ]] && cp -p \"\$f\" \"\$backup/\"; done; printf '%s\n' \"\$backup\""
scp -o BatchMode=yes -o StrictHostKeyChecking=yes "$MAC_SOURCE" "$REMOTE_HOST:$REMOTE_STAGE/his-ai-assistant-macos-arm64-$VERSION.zip"
scp -o BatchMode=yes -o StrictHostKeyChecking=yes "$WIN_SOURCE" "$REMOTE_HOST:$REMOTE_STAGE/his-ai-assistant-windows-x64-$VERSION.exe"
scp -o BatchMode=yes -o StrictHostKeyChecking=yes "$LOCAL_STAGE/latest.json" "$LOCAL_STAGE/releases.json" "$REMOTE_HOST:$REMOTE_STAGE/"
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$REMOTE_HOST" "set -euo pipefail; base='$REMOTE_BASE'; release=\"\$base/static/downloads/his-ai-assistant/releases/$VERSION\"; stage='$REMOTE_STAGE'; [[ \"\$(sha256sum \"\$stage/his-ai-assistant-macos-arm64-$VERSION.zip\" | awk '{print \$1}')\" == '$MAC_SHA' ]]; [[ \"\$(sha256sum \"\$stage/his-ai-assistant-windows-x64-$VERSION.exe\" | awk '{print \$1}')\" == '$WIN_SHA' ]]; python3 -m json.tool \"\$stage/latest.json\" >/dev/null; python3 -m json.tool \"\$stage/releases.json\" >/dev/null; mv -f \"\$stage/his-ai-assistant-macos-arm64-$VERSION.zip\" \"\$release/\"; mv -f \"\$stage/his-ai-assistant-windows-x64-$VERSION.exe\" \"\$release/\"; mv -f \"\$stage/latest.json\" \"\$base/static/downloads/his-ai-assistant/latest.json\"; mv -f \"\$stage/releases.json\" \"\$base/static/downloads/his-ai-assistant/releases.json\"; rmdir \"\$stage\""
curl -fsS "$PUBLIC_BASE/downloads/manifest.json" | python3 -c 'import json,sys; product=next(item for item in json.load(sys.stdin)["products"] if item["id"] == "his-ai-assistant"); print(json.dumps(product["latest"], ensure_ascii=False))'
