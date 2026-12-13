#!/usr/bin/env bash
# Builds "Voice Dispatcher.app" on the Desktop (rerun after moving the repo).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${1:-$HOME/Desktop/Voice Dispatcher.app}"
TMP="$(mktemp -d)"
sed "s|__REPO__|$ROOT|" "$ROOT/scripts/launcher/mac-app.applescript" > "$TMP/app.applescript"
rm -rf "$APP"
osacompile -o "$APP" "$TMP/app.applescript"
rm -rf "$TMP"
echo "Created $APP"
