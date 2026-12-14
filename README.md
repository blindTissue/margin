# `margin-chat`

Local-first, Google Docs–style document-comment chat UI for local LLMs served via **SGLang** (`http://localhost:30000/v1`, launched with `--enable-cache-report`), built around an **immutable prefix-tree data model** to preserve exact KV-prefix cacheability.

## Architecture

- **Frontend (`frontend/`):** React 19 + TypeScript + Vite (`pnpm`), Markdown rendering (`react-markdown` + `remark-gfm` + `rehype-highlight`), non-mutating `CSS.highlights` + `Range.getClientRects()` overlays, offline Mock Engine with a prefix-trie cache simulator, `localStorage` persistence + JSON export/import, and Vitest test suite.
- **Backend Proxy (`backend/`):** Minimal Python FastAPI + `httpx` async SSE streaming proxy (`uv`) serving `/api/v1/models`, `/api/v1/chat/completions`, `/api/health`, and the production SPA (`frontend/dist`) on a single port (`:8000`).

## Running Locally

### 1. Start SGLang on NVIDIA DGX Spark (GB10, `sm_121`, `aarch64`)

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

### 2. Start the Single-Port Production Server (`:8000`)

```bash
# Build frontend (if modified)
cd frontend && pnpm install && pnpm build

# Serve both the built SPA and /api/* proxy on port 8000
cd ../backend && uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
```

From a laptop over SSH:

```bash
ssh -L 8000:localhost:8000 <user>@<dgx-spark-host>
# Open http://localhost:8000
```

### Development Mode (Hot Reload)

```bash
# Terminal 1: FastAPI proxy on :8000
cd backend && uv run uvicorn app.main:app --reload --port 8000

# Terminal 2: Vite dev server on :5173 (proxies /api/* -> :8000)
cd frontend && pnpm dev
```

### Environment Variables (`backend`)

| Variable | Default | Purpose |
|---|---|---|
| `SGLANG_BASE_URL` | `http://localhost:30000/v1` | Default upstream OpenAI-compatible SGLang URL |
| `SGLANG_REASONING_OFF_MODE` | `chat_template_kwargs` | Maps `reasoning_effort: "off"` to `chat_template_kwargs: { enable_thinking: false }` (compatible with Qwen4 & Qwen3/3.8), `"off"` (Qwen4 native), or `"none"` |
| `ALLOWED_UPSTREAM_HOSTS` | *(localhost / default host)* | Optional comma-separated extra hostnames permitted for `X-Upstream-Base-URL` |
| `FRONTEND_DIST_DIR` | `../frontend/dist` | Path to built SPA directory |

## Critical KV-Prefix Findings on `Qwen4-35B-A3B`

1. **`reasoning_effort` & Token 0 (`encoding_qwen4.py`):**
   - `Qwen4-35B-A3B` prepends a synthetic system message at **token index 0** (`<|im_start|>system\nReasoning effort is set to {effort}.<|im_end|>`) for every effort level (`xhigh`, `high`, `low`, `off`). Changing `reasoning_effort` between the main turn and a side branch mutates token 0 and **busts 100% of the `[Root .. R_k]` KV prefix cache** (`0.0%` hit in `[2b]`/`[2c]` below).
   - Therefore, `margin-chat` defaults side-comment composers and ephemeral merge condense calls to **match the active main thread's `reasoning_effort`** so `[Root .. R_k]` stays 100% token-0 identical, while still letting users override `reasoning_effort` per composer.
2. **Hybrid Mamba/GDN Radix Checkpointing (`--hybrid-cache-checkpoints-level 3 --strip-thinking-cache`):**
   - SGLang `dev-cu13` defaults to `--hybrid-cache-checkpoints-level 2` (retaining only 1 Mamba state per path, at the request tail). On reasoning turns where `<think>...</think>` is stripped on subsequent turns, the tail checkpoint lands inside `<think>` and the first branch off `R_1` gets `0%` cached tokens (and interior `R_k` states get evicted).
   - [scripts/start_sglang.sh](scripts/start_sglang.sh) passes `--hybrid-cache-checkpoints-level 3 --strip-thinking-cache`, preserving Mamba checkpoints at every prefill/decode boundary across `[Root .. R_k]` so side branches, condense calls, and post-merge turns consistently hit **65%–90%** cached tokens.

## Verification & Live GPU Smoke-Test Telemetry

```bash
# Frontend unit + UI integration tests (Vitest: 5 files, 13 tests)
cd frontend && pnpm test

# Backend proxy & SPA tests (pytest: 7 tests)
cd backend && uv run pytest -v

# Live end-to-end smoke test through the single-port :8000 proxy -> SGLang :30000
cd backend && uv run python ../scripts/smoke_live.py --base-url http://localhost:8000/api/v1
```

### Measured Live DGX Spark (GB10, `sm_121`) Telemetry — `RadixArk/Qwen4-35B-A3B-NVFP4` + `DFlash2`

Run via `scripts/smoke_live.py --base-url http://localhost:8000/api/v1` against `lmsysorg/sglang:dev-cu13` (`--speculative-algorithm DFLASH --speculative-draft-model-path RadixArk/Qwen4-35B-A3B-Dflash2 --speculative-dflash-block-size 8 --speculative-use-block-verification --hybrid-cache-checkpoints-level 3 --strip-thinking-cache --enable-cache-report`):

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
| Structured code probe (greedy, 512 tok) | **`93.9 ms`** | **`140.9 tok/s`** *(peak `150.2 tok/s`, accept len `6.65`)* | — | `0c` / `512 tok` |
