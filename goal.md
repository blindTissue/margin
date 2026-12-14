# Goal: `margin-chat` MVP (Local SGLang)

Build a local-first, Google Docs–style document-comment chat UI for LLMs backed by a local SGLang server (`http://localhost:30000/v1`, launched with `--enable-cache-report`).

Keep the architecture minimal. You have full freedom over the UI styling, layout details, and state management, provided the core invariants below are strictly enforced.

---

## Core Invariants (Non-Negotiable)

1. **Prefix-Tree Data Model:** Store the conversation as a tree of immutable nodes (`id`, `parentId`, `role`, `content`, optional `anchor`), not a flat `messages[]` array. Never mutate an assistant message `R_k` once finalized (render highlights via offset overlays, never by injecting tags into `R_k.content`).
2. **Branch from `R_k`:** Highlighting a span in assistant message `R_k` spawns a side-comment branch whose parent is `R_k` (not the current tip of the main thread). Pass the highlight and ~40 chars of surrounding context in the side-thread's first user turn.
3. **Sibling Branches:** Multiple highlights on the same `R_k` are independent sibling branches. They share the exact KV prefix `[Root .. R_k]` and never see each other's context.
4. **Default Action = Isolated:** Unresolved side branches stay isolated by default—the user can return to the main thread without clicking anything. **Resolve** only collapses the card visually.
5. **Promote to Main:** Zero-cost pointer swap (`mainLeafId = sideLeafId`). No LLM call.
6. **Merge to Main (Append-Only):**
   - Run an in-branch condense call on top of the side thread's hot prefix (skip if <150 tokens) to distill a 1–2 sentence takeaway.
   - Append the takeaway as a new node at `mainLeafId` (never splice into `R_k`), keeping `R_1..R_n` byte-identical in SGLang's radix tree.

---

## Backend & Telemetry

- **Single Backend:** Local SGLang OpenAI-compatible endpoint (`http://localhost:30000/v1`, configurable via env or a simple input). Use `stream: true` and `stream_options: { include_usage: true }`.
- **Cache Observability:** Display client-measured TTFT and prefix-cache hit rate (`usage.prompt_tokens_details.cached_tokens / usage.prompt_tokens`) on every assistant reply so KV-cache reuse is visible in real time.
- **Persistence:** Persist trees to `localStorage` with JSON export for inspection.
- **Target Environment & Smoke Test:**
  - **Hardware:** NVIDIA DGX Spark (GB10, `sm_121`, `aarch64`, 128 GB unified memory).
  - **Target Model:** `Qwen4-35B-A3B` (FP8 or NVFP4 checkpoint) served via SGLang (Qwen4/dev build). Note: `sm_121` does not support `--kv-cache-dtype nvfp4`—use FP8 KV cache.
  - **Live Verification:** Once the UI and proxy are built, run an end-to-end smoke test against the local SGLang server (`http://localhost:30000/v1`) running `Qwen4-35B-A3B`, verifying streaming, `reasoning_effort` (`high` for main, `low`/`off` for side comments), and non-zero `cached_tokens` on a side-comment branch.

---

## Verification

- Include unit tests verifying that `buildPrompt`, `mergeToMain`, and `promoteToMain` never mutate `R_1..R_n` and always preserve exact prefix identity.
- Include a lightweight mock/demo toggle so the highlight-to-margin flow can be verified even when SGLang is offline.
