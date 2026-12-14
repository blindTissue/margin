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
app_file: index.html
pinned: false
license: mit
short_description: Google Docs-style margin comments for AI chat
---

# margin-chat (Interactive Demo)

This Static Space runs **margin-chat** directly in your browser using its offline Mock Mode so you can try the full experience immediately:

- Highlight any phrase in an answer to write a side comment right at the source—no scrolling down to the bottom chat box.
- Open multiple side notes on the same answer, **Resolve**, **Merge to Main**, or **Promote to Main**.
- Use **Edit & Fork**, **Regenerate**, and **Branch** without losing earlier turns, and click any line in the resizable **Tree Inspector** to jump straight to it.
- Toggle **Web** to preview web search/page reading and switch between **Light** and **Dark** mode.

For live inference against SGLang, vLLM, llama.cpp, OpenAI, or any OpenAI-compatible server, see the GitHub repo: https://github.com/blindTissue/margin
EOF

echo "Ready to upload to a Hugging Face Static Space from: $OUT_DIR"
