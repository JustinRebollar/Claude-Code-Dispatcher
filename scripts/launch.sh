#!/usr/bin/env bash
# Starts Claude Code with the voice and Discord channels in the given folder.
# Rebuilds dist/ first when src/ changed since the last build.
# Usage: scripts/launch.sh [project-folder]   (default: home folder)
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKDIR="${1:-$HOME}"

# Desktop launches don't read .zshrc, so put claude and the fnm default node on PATH.
export PATH="$HOME/.local/bin:$HOME/.local/share/fnm/aliases/default/bin:$PATH"

pause_and_exit() { echo; read -r -p "Press Return to close." _; exit 1; }

if ! command -v claude >/dev/null; then echo "claude not found on PATH."; pause_and_exit; fi
if ! command -v npm >/dev/null; then echo "npm not found (expected fnm's default Node)."; pause_and_exit; fi

if [ ! -f "$ROOT/dist/channel.js" ] || [ -n "$(find "$ROOT/src" -newer "$ROOT/dist/channel.js" -type f | head -1)" ]; then
  echo "src/ changed since the last build: rebuilding..."
  if ! (cd "$ROOT" && npm run --silent build); then
    echo "Build failed. Fix the errors above, then launch again."
    pause_and_exit
  fi
fi

cd "$WORKDIR" || { echo "Folder not found: $WORKDIR"; pause_and_exit; }
echo "Starting Claude Code in $WORKDIR (choose \"I am using this for local development\")."
VOICE_CHANNEL=1 exec claude \
  --channels plugin:discord@claude-plugins-official \
  --dangerously-load-development-channels server:voice
