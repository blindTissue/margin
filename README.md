# `margin-chat`

**Google Docs–style margin comments for LLMs, backed by an immutable prefix tree for exact KV-prefix cache reuse.**

Highlight any passage inside an assistant reply `R_k` to spawn an isolated side-comment thread directly off `R_k`—without mutating earlier turns or polluting the main timeline. Works with **SGLang**, **vLLM**, **llama.cpp**, **OpenAI**, **OpenRouter**, or any OpenAI-compatible endpoint (plus a built-in **offline Mock Engine** with a prefix-trie cache simulator).

![margin-chat Light Mode — Highlighted span, SVG gutter connector, anchored margin comment, and live KV-cache telemetry](docs/screenshot-light.png)

<details>
<summary>Dark Mode + Resizable Click-to-Jump Prefix Tree Inspector</summary>

![margin-chat Dark Mode — Prefix Tree Inspector showing regenerated sibling branches and shared KV-prefix audit](docs/screenshot-dark.png)

</details>

---

## Why `margin-chat`?

Linear chat UIs force a bad trade-off when reading long technical answers: either ask clarifying questions at the bottom (derailing the main thread) or edit earlier messages (busting every downstream KV block in prefix-caching engines like SGLang RadixAttention).

`margin-chat` stores every conversation as an **immutable prefix tree** (`ConversationTree`):

- **Non-Mutating Span Highlights & Margin Rail:** Finalized assistant replies `R_k` are frozen (`Object.freeze`) forever. Highlights render via `CSS.highlights` (with `Range.getClientRects()` fallback) and connect to aligned margin cards via live SVG gutter curves.
- **Exact KV-Prefix Reuse on Side Threads:** Highlighting text in `R_k` branches directly off `R_k` (not `mainLeafId`). Multiple highlights on `R_k` are isolated sibling branches sharing the byte-identical prefix `[Root .. R_k]`.
- **Isolate, Resolve, Append-Only Merge, or O(1) Promote:**
  - Leave side cards open with zero token cost to the main thread, or **Resolve** to collapse visually.
  - **Merge to Main** runs an ephemeral condense call on the hot side prefix (skipped if `<150` delta tokens) and appends a 1–2 sentence takeaway at `mainLeafId` without touching `R_1..R_n`.
  - **Promote to Main** performs a zero-cost O(1) pointer swap (`mainLeafId = sideLeafId`) with lossless branch switching back to demoted continuations.
- **Zero-Invalidation Turn Forking:** **Edit & Fork** any user prompt, **Regenerate** any assistant reply into versioned siblings, or **Branch** a new continuation off any earlier `R_k`—preserving prior timelines and maximizing `[Root .. parent]` KV-cache hits (`83%–92%` measured live on SGLang).
- **Resizable Click-to-Jump Prefix Tree Inspector:** Drag the left edge to resize (double-click to reset), audit exact `buildPrompt(tree, nodeId)` JSON payloads, and click any row to jump directly to that turn (auto-switching inactive branches and revealing collapsed/filtered margin cards).
- **Autonomous Web Access (`web_search` + `fetch_url`):** Toggle **`Web`** in main or side composers to let tool-calling models search the web (zero-key default with optional Tavily, Brave, or SearXNG APIs) and read public web pages (SSRF-protected) with live streaming `WebActivityBlock` source citations excluded from downstream `buildPrompt` payloads.
- **Full Daily Ergonomics:** Light/Dark/System theme, multimodal image attachments (paste/drop/upload), code-block headers with one-click Copy, Margin Rail status filters & bulk collapse, sidebar search & inline rename, customizable pre-Turn-1 system prompt, `localStorage` persistence, and **Export to Markdown (`.md`)** + JSON export/import.

---

## Quick Start

### 1. Try Immediately (Single-Port Local Server or Offline Mock Mode)

```bash
# Build frontend SPA
cd frontend && pnpm install && pnpm build

# Start single-port FastAPI server (serves UI + /api/v1/* proxy on :8000)
cd ../backend && uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Open **`http://localhost:8000`**:
- **With a local LLM server** (SGLang on `http://localhost:30000/v1`, vLLM, llama.cpp, etc.): it auto-discovers models from `/v1/models` and connects immediately.
- **With OpenAI / OpenRouter / remote APIs:** start the backend with `ALLOWED_UPSTREAM_HOSTS=*`, then open the **Settings** popover in the header to enter your **Upstream Base URL** and optional **API Key** (Bearer token).
- **Without any backend LLM:** click **`Mock`** → **`Load Demo Thread`** to explore the full highlight, margin comment, prefix-trie cache simulator, Turn Forking, Web trace, and Tree Inspector offline.

### 2. Development Mode (Hot Reload)

```bash
# Terminal 1: FastAPI proxy on :8000
cd backend && uv run uvicorn app.main:app --reload --port 8000

# Terminal 2: Vite dev server on :5173 (proxies /api/* -> :8000)
cd frontend && pnpm dev
```

### 3. Deploy an Interactive Demo to Hugging Face Static Spaces

Build a zero-backend static demo bundle (`hf_space_dist/`) that defaults to Mock Mode with the Demo Thread pre-loaded:

```bash
./scripts/build_hf_space.sh
# Upload the contents of hf_space_dist/ to any Hugging Face Static Space (sdk: static)
```

---

## Environment Variables (`backend`)

| Variable | Default | Purpose |
|---|---|---|
| `SGLANG_BASE_URL` | `http://localhost:30000/v1` | Default upstream OpenAI-compatible base URL |
| `SGLANG_REASONING_OFF_MODE` | `chat_template_kwargs` | Maps `reasoning_effort: "off"` to `chat_template_kwargs: { enable_thinking: false }` (`"off"` or `"none"` also supported) |
| `ALLOWED_UPSTREAM_HOSTS` | *(localhost / default host)* | Comma-separated hostnames permitted for `X-Upstream-Base-URL`, or `*` to allow any http/https host |
| `FRONTEND_DIST_DIR` | `../frontend/dist` | Path to built SPA directory |
| `TAVILY_API_KEY` | *(unset)* | Optional Tavily Search API key for `web_search` |
| `BRAVE_API_KEY` | *(unset)* | Optional Brave Search API key for `web_search` |
| `SEARXNG_URL` | *(unset)* | Optional self-hosted SearXNG base URL for `web_search` |

*(When none of `TAVILY_API_KEY`, `BRAVE_API_KEY`, or `SEARXNG_URL` is set, `web_search` uses zero-key `ddgs` search with Wikipedia fallback.)*

---

## Running with SGLang on NVIDIA DGX Spark (GB10, `sm_121`)

Use [scripts/start_sglang.sh](scripts/start_sglang.sh) (always uses FP8 KV cache `--kv-cache-dtype fp8_e4m3`, never `--kv-cache-dtype nvfp4` on `sm_121`):

```bash
# Official SGLang Qwen4-35B-A3B NVFP4 + DFlash2 recipe (default, ~55-76 tok/s prose / ~141-150 tok/s code)
./scripts/start_sglang.sh

# Built-in NEXTN MTP speculative decoding (no separate draft download)
./scripts/start_sglang.sh --mtp

# FP8 fallback (Qwen/Qwen4-35B-A3B-FP8, 60.20 GB)
./scripts/start_sglang.sh --fp8

# Offline fallback using pre-cached local RadixArk/Qwen3.8-27B-NVFP4
./scripts/start_sglang.sh --local-cached
```

Over SSH from a laptop:

```bash
ssh -L 8000:localhost:8000 <user>@<dgx-spark-host>
# Open http://localhost:8000
```

### Critical KV-Prefix Findings on `Qwen4-35B-A3B`

1. **`reasoning_effort` & Token 0 (`encoding_qwen4.py`):**
   - `Qwen4-35B-A3B` prepends a synthetic system message at **token index 0** (`<|im_start|>system\nReasoning effort is set to {effort}.<|im_end|>`) for every effort level (`xhigh`, `high`, `low`, `off`). Changing `reasoning_effort` between the main turn and a side branch mutates token 0 and **busts 100% of the `[Root .. R_k]` KV prefix cache** (`0.0%` hit in `[2b]`/`[2c]` below).
   - Therefore, `margin-chat` defaults side-comment composers, ephemeral merge condense calls, and the `Web` tool toggle to **match the active main thread** so token 0 stays byte-identical, while still letting users override per composer.
2. **Hybrid Mamba/GDN Radix Checkpointing (`--hybrid-cache-checkpoints-level 3 --strip-thinking-cache`):**
   - SGLang `dev-cu13` defaults to `--hybrid-cache-checkpoints-level 2` (retaining only 1 Mamba state per path, at the request tail). On reasoning turns where `<think>...</think>` is stripped on subsequent turns, the tail checkpoint lands inside `<think>` and the first branch off `R_1` gets `0%` cached tokens.
   - [scripts/start_sglang.sh](scripts/start_sglang.sh) passes `--hybrid-cache-checkpoints-level 3 --strip-thinking-cache`, preserving Mamba checkpoints across `[Root .. R_k]` so side branches, turn forks, condense calls, and post-merge turns consistently hit **65%–96%** cached tokens.

---

## Verification & Measured Live Telemetry

```bash
# Frontend unit + UI integration tests (Vitest: 5 files, 33 tests)
cd frontend && pnpm test

# Backend proxy, SSRF, & web-agent tests (pytest: 2 files, 11 tests)
cd backend && uv run pytest -v

# Live end-to-end smoke test through the single-port :8000 proxy -> SGLang :30000
cd backend && uv run python ../scripts/smoke_live.py --base-url http://localhost:8000/api/v1
```

### Measured Live DGX Spark (GB10, `sm_121`) Telemetry — `RadixArk/Qwen4-35B-A3B-NVFP4` + `DFlash2`

| Turn / Scenario | TTFT | Decode Speed | Prefix Cache (`cached / prompt`) | Thinking / Answer |
|---|---:|---:|---:|---|
| `[1]` Main `R_1` (`high`, cold) | `1949.3 ms` | `58.3 tok/s` | `0 / 663` (`0.0%`) | `981c` / `979c` |
| `[2a]` Side A off `R_1` (matching main effort) | `652.9 ms` | `49.6 tok/s` | `640 / 944` (**`67.8%`**) | `4512c` / `0c` |
| `[2b]` Side Off probe (`effort=off` — token-0 mismatch) | `273.6 ms` | `64.9 tok/s` | `0 / 940` (`0.0%`) | `0c` / `123c` |
| `[2c]` Side Low probe (`effort=low` — token-0 mismatch) | `274.0 ms` | `49.1 tok/s` | `0 / 934` (`0.0%`) | `115c` / `278c` |
| `[3]` Sibling B off `R_1` (isolated from Side A) | `496.0 ms` | `76.0 tok/s` | `896 / 935` (**`95.8%`**) | `600c` / `295c` |
| `[4a]` Main `R_2` after `<150`-token skip merge (`79` delta tok) | `171.4 ms` | `75.9 tok/s` | `640 / 951` (**`67.3%`**) | `385c` / `237c` |
| `[4b]` Ephemeral Condense (`>=150`-tok Side A) | `542.8 ms` | `53.7 tok/s` | `896 / 990` (**`90.5%`**) | `1035c` / `372c` |
| `[4c]` Main `R_3` after condensed merge | `3479.2 ms` | `68.9 tok/s` | `832 / 1137` (**`73.2%`**) | `221c` / `589c` |
| Turn Forking: Regenerate `R_1'` / Edit & Fork `U_2'` / Branch `R_1` | `105–123 ms` | — | `128/154` (**`83.1%`**) · `640/702` (**`91.2%`**) · `640/696` (**`92.0%`**) | Full answers |
| Structured code probe (greedy, 512 tok) | **`93.9 ms`** | **`140.9 tok/s`** *(peak `150.2 tok/s`, accept len `6.65`)* | — | `0c` / `512 tok` |

## License

[MIT](LICENSE)
