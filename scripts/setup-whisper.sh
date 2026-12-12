#!/usr/bin/env bash
# Builds whisper.cpp's server (Metal on Apple Silicon) and downloads the model.
# Uses cmake from the project venv (.tools/) when present. No Homebrew.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TAG="${WHISPER_TAG:-v1.9.6}"
MODEL="${WHISPER_MODEL_NAME:-large-v3-turbo-q5_0}"
SRC="$ROOT/vendor/whisper.cpp"
CMAKE="cmake"
[ -x "$ROOT/.tools/bin/cmake" ] && CMAKE="$ROOT/.tools/bin/cmake"

if [ ! -d "$SRC/.git" ]; then
  git clone --depth 1 --branch "$TAG" https://github.com/ggml-org/whisper.cpp.git "$SRC"
fi

"$CMAKE" -S "$SRC" -B "$SRC/build" -DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_EXAMPLES=ON -DWHISPER_BUILD_TESTS=OFF
"$CMAKE" --build "$SRC/build" --config Release -j --target whisper-server

mkdir -p "$ROOT/models"
OUT="$ROOT/models/ggml-$MODEL.bin"
if [ ! -s "$OUT" ]; then
  curl -fL --retry 3 -o "$OUT.part" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$MODEL.bin"
  mv "$OUT.part" "$OUT"
fi

echo "whisper-server: $SRC/build/bin/whisper-server"
echo "model:          $OUT"
