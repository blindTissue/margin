#!/usr/bin/env bash
# Build a ready-to-push Hugging Face Static Space bundle (Mock/Demo mode enabled by default).
# Usage:
#   ./scripts/build_hf_space.sh [output_dir]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${1:-$ROOT_DIR/hf_space_dist}"

echo "Building margin-chat Static Demo bundle (VITE_DEMO_MODE=true)..."
cd "$ROOT_DIR/frontend"
pnpm build:demo

rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"
cp -R "$ROOT_DIR/frontend/dist/." "$OUT_DIR/"

cat > "$OUT_DIR/README.md" <<'EOF'
---
title: margin-chat
emoji: 📝
colorFrom: blue
colorTo: indigo
sdk: static
pinned: false
license: mit
short_description: Google Docs-style margin comments for LLMs with KV-prefix reuse
---

# margin-chat (Interactive Demo)

This Static Space runs **margin-chat** in client-side **Mock Engine** mode with an in-memory prefix-trie KV cache simulator so you can try the full workflow immediately:

- Highlight any text inside an assistant reply to open an anchored margin comment card (with live SVG gutter connectors).
- Run multi-turn side discussions, **Resolve**, **Merge to Main** (append-only), or **Promote to Main** (O(1) pointer swap).
- Use **Edit & Fork**, **Regenerate**, and **Branch** without mutating earlier turns, and inspect exact `buildPrompt` payloads in the resizable **Tree Inspector**.
- Toggle **Web** to preview the autonomous search/page-read activity trace and **Dark/Light** theme.

For live local inference against SGLang, vLLM, llama.cpp, or any OpenAI-compatible API, see the GitHub repository: https://github.com/blindTissue/margin
EOF

echo "Ready to upload to a Hugging Face Static Space from: $OUT_DIR"
