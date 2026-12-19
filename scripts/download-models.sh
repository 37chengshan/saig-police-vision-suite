#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO="${GITHUB_REPO:-37chengshan/saig-police-vision-suite}"
TAG="${MODEL_RELEASE_TAG:-v2.0-models}"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

verify_sha256() {
  local file="$1" expected="$2"
  local actual
  if command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file" | awk '{print $1}')"
  else
    actual="$(sha256sum "$file" | awk '{print $1}')"
  fi
  if [ "$actual" != "$expected" ]; then
    echo "[ERROR] SHA256 mismatch for $file" >&2
    echo "  expected: $expected" >&2
    echo "  actual:   $actual" >&2
    exit 1
  fi
}

try_seed_from_local_sibling() {
  local target_dir="$1" sentinel="$2"
  shift 2
  local local_dirs=("$@")
  for src in "${local_dirs[@]}"; do
    if [ -n "$src" ] && [ -f "$src/$sentinel" ]; then
      mkdir -p "$ROOT_DIR/$target_dir"
      cp -f "$src/$sentinel" "$ROOT_DIR/$target_dir/$sentinel"
      for cfg in config.json preprocessor_config.json processor_config.json tokenizer_config.json tokenizer.json; do
        if [ -f "$src/$cfg" ] && [ ! -f "$ROOT_DIR/$target_dir/$cfg" ]; then
          cp -f "$src/$cfg" "$ROOT_DIR/$target_dir/$cfg"
        fi
      done
      echo "[LOCAL] Seeded $target_dir/$sentinel from local cache."
      return 0
    fi
  done
  return 1
}

download_and_extract() {
  local name="$1" sha="$2" target_dir="$3" sentinel="$4"
  shift 4
  local parts=("$@")
  if [ -f "$ROOT_DIR/$target_dir/$sentinel" ]; then
    echo "[SKIP] $target_dir/$sentinel already exists (offline ready)."
    return 0
  fi
  : > "$TMP_DIR/$name"
  for part in "${parts[@]}"; do
    echo "[DOWNLOAD] ${BASE_URL}/${part} ..."
    curl -fL --retry 3 --progress-bar -o "$TMP_DIR/$part" "${BASE_URL}/${part}"
    cat "$TMP_DIR/$part" >> "$TMP_DIR/$name"
    rm -f "$TMP_DIR/$part"
  done
  echo "[VERIFY] SHA-256 checking $name ..."
  verify_sha256 "$TMP_DIR/$name" "$sha"
  mkdir -p "$ROOT_DIR/$target_dir"
  tar -xzf "$TMP_DIR/$name" -C "$ROOT_DIR/$target_dir"
  echo "[OK] Extracted to $target_dir"
}

if [ ! -f "$ROOT_DIR/models/dfine-xl/model.safetensors" ]; then
  try_seed_from_local_sibling "models/dfine-xl" "model.safetensors" \
    "${DFINE_XL_DIR:-}" \
    "$ROOT_DIR/../../delivery/item46/02/best8" || true
fi

if [ ! -f "$ROOT_DIR/services/09-visual-search/models/chinese_clip_vit_b16_fp16/model.safetensors" ]; then
  try_seed_from_local_sibling "services/09-visual-search/models/chinese_clip_vit_b16_fp16" "model.safetensors" \
    "$ROOT_DIR/../09/repo/models/chinese_clip_vit_b16_fp16" || true
fi

download_and_extract \
  "dfine-xl-fp16-240mb.tar.gz" \
  "b291ce08119b66ae686a4ce23f21020086bce373b453011423db5c998f4929aa" \
  "models/dfine-xl" \
  "model.safetensors" \
  "dfine-xl-fp16-240mb.tar.gz.partaa" \
  "dfine-xl-fp16-240mb.tar.gz.partab"

download_and_extract \
  "chinese-clip-vit-b16-fp16-359mb.tar.gz" \
  "c5d6a50b9c51e219c0f0fb2a4af79acfae3e1fff1be309b6fd37dfb2110c0834" \
  "services/09-visual-search/models/chinese_clip_vit_b16_fp16" \
  "model.safetensors" \
  "chinese-clip-vit-b16-fp16-359mb.tar.gz.partaa" \
  "chinese-clip-vit-b16-fp16-359mb.tar.gz.partab" \
  "chinese-clip-vit-b16-fp16-359mb.tar.gz.partac"

echo ""
echo "全部高精度离线模型已就绪（D-FINE-XL 240MB + Chinese-CLIP 359MB）！"
