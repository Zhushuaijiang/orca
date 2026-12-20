#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 /absolute/path/to/code-qc-client-codex" >&2
}

CLIENT_DIR="${1:-}"
[[ -n "$CLIENT_DIR" && -f "$CLIENT_DIR/package.json" ]] || { usage; exit 2; }
CLIENT_DIR="$(cd "$CLIENT_DIR" && pwd)"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

cd "$CLIENT_DIR"
node --test
[[ -f scripts/write-build-info.js ]] && node scripts/write-build-info.js

if node -e 'const p=require("./package.json"); process.exit(p.scripts?.["dist:mac:prod"] ? 0 : 1)'; then
  npm run dist:mac:prod
else
  node_modules/.bin/electron-builder --config "$SCRIPT_DIR/electron-builder.config.cjs" --mac zip --arm64
fi

if node -e 'const p=require("./package.json"); process.exit(p.scripts?.["dist:prod"] ? 0 : 1)'; then
  npm run dist:prod
else
  node_modules/.bin/electron-builder --config "$SCRIPT_DIR/electron-builder.config.cjs" --win nsis --x64
fi

VERSION="$(node -p 'require("./package.json").version')"
MAC_ARTIFACT="dist/qc-client-setup-${VERSION}.zip"
WIN_ARTIFACT="dist/qc-client-setup-${VERSION}.exe"
[[ -f "$MAC_ARTIFACT" && -f "$WIN_ARTIFACT" ]] || { echo "Expected artifacts are missing" >&2; exit 1; }
shasum -a 256 "$MAC_ARTIFACT" "$WIN_ARTIFACT"
stat -f '%N %z bytes' "$MAC_ARTIFACT" "$WIN_ARTIFACT"
