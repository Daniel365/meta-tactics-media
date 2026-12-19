#!/usr/bin/env bash
# 下载 sherpa-onnx 流式中文模型（给 stream_asr_worker.py 用）。
#
# 用法：bash apps/api/scripts/setup-sherpa.sh
#
# 模型：sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20（中英双语，真·流式）
# 体积：encoder 315MB + decoder 13MB + joiner 12MB + tokens 55KB ≈ 340MB
# 放到 apps/api/data/sherpa-streaming-zh-en/，worker 会自动找到。
#
# 已存在完整文件则跳过。想换 int8 量化版（约 100MB，精度略降）把 SUFFIX 改成 ".int8"。
set -euo pipefail

SUFFIX="${SHERPA_SUFFIX:-}"   # 例如 .int8；默认 FP32
REPO="csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$HERE/../data/sherpa-streaming-zh-en"

FILES=(
  "encoder-epoch-99-avg-1${SUFFIX}.onnx"
  "decoder-epoch-99-avg-1${SUFFIX}.onnx"
  "joiner-epoch-99-avg-1${SUFFIX}.onnx"
  "tokens.txt"
)

# worker 期望的固定文件名（不带 .int8）；下载量化版时改名落盘。
target_name() {
  case "$1" in
    *.int8.onnx) echo "${1/.int8/}" ;;
    *) echo "$1" ;;
  esac
}

mkdir -p "$DEST"

# 国内优先 hf-mirror，失败再回落到 huggingface.co。
MIRRORS=(
  "https://hf-mirror.com/${REPO}/resolve/main"
  "https://huggingface.co/${REPO}/resolve/main"
)

echo "目标目录: $DEST"
echo "量化后缀: ${SUFFIX:-(FP32)}"

for f in "${FILES[@]}"; do
  out="$(target_name "$f")"
  if [ -s "$DEST/$out" ]; then
    echo "  跳过 $out（已存在 $(du -h "$DEST/$out" | cut -f1)）"
    continue
  fi
  ok=0
  for base in "${MIRRORS[@]}"; do
    echo "  下载 $f  ← $base"
    if curl -fL --retry 2 --connect-timeout 20 -o "$DEST/$out.part" "$base/$f"; then
      mv "$DEST/$out.part" "$DEST/$out"
      ok=1
      break
    fi
    rm -f "$DEST/$out.part"
  done
  if [ "$ok" -ne 1 ]; then
    echo "  ✗ $f 全部镜像下载失败" >&2
    exit 1
  fi
done

echo
echo "✓ 完成："
ls -lh "$DEST"
echo
echo "验证：apps/api/.venv-asr/bin/python apps/api/scripts/stream_asr_worker.py  <<< '{\"id\":1,\"op\":\"start\",\"sessionId\":\"t\"}'"
