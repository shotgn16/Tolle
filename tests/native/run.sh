#!/usr/bin/env bash
# Tests the llama.cpp core and its Java bridge on Linux (no phone, no model download).
#   tests/native/run.sh <llama.cpp source> <llama.cpp static build>
set -euo pipefail
SRC=$(realpath "$1"); BUILD=$(realpath "$2")
HERE=$(cd "$(dirname "$0")" && pwd); PLUGIN=$HERE/../../mobile/plugins/local-ai
JAVA_DIR=$PLUGIN/android/src/main/java/io/github/shotgn16/tolle/localai
OUT=$(mktemp -d); trap 'rm -rf "$OUT"' EXIT
JH=${JAVA_HOME:-$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")}
g++ -std=c++17 -O2 -Wall -Wextra -fPIC -shared -o "$OUT/libtolle_llama.so" \
  -I"$JH/include" -I"$JH/include/linux" -I"$PLUGIN/cpp/include" -I"$SRC/include" -I"$SRC/ggml/include" \
  "$PLUGIN/android/src/main/cpp/jni.cpp" "$PLUGIN/cpp/tolle_llama.cpp" \
  -Wl,--start-group $(find "$BUILD/src" "$BUILD/ggml" -name '*.a') -Wl,--end-group -lpthread -ldl
javac -d "$OUT/classes" "$JAVA_DIR/Llama.java" "$HERE/io/github/shotgn16/tolle/localai/CoreTest.java"
python3 "$HERE/make_model.py" "$SRC/models/ggml-vocab-qwen2.gguf" "$OUT/model.gguf"
head -c 4096 "$OUT/model.gguf" > "$OUT/damaged.gguf"
java -Dstdout.encoding=UTF-8 -cp "$OUT/classes" io.github.shotgn16.tolle.localai.CoreTest "$OUT/libtolle_llama.so" "$OUT/model.gguf" "$OUT/damaged.gguf"
