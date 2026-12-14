# `margin-chat`

**Google Docs–style margin comments for AI chat, powered by a branching radix tree.**

**[Try the Live Interactive Demo on Hugging Face Spaces](https://huggingface.co/spaces/shopkeeper/margin-chat)** *(no signup or GPU required)*

When an AI writes a long answer and you have a question about paragraph 2, normal chat apps force you to scroll all the way down to the bottom chat box—and then scroll back up multiple times to double-check what you were asking about.

With `margin-chat`, you **highlight any sentence and write your comment right at the source of the question**. Your side conversation opens right next to the exact passage, keeping both the original text and your follow-up in view at the same time.

![margin-chat interactive demo — highlighting text to comment right at the source, merging takeaways, switching versions, and browsing the radix tree](docs/demo.gif)

---

## Powered by a Radix Tree — What It Can Do

Instead of storing your chat as one flat, linear list, `margin-chat` stores every conversation as a **radix tree** (a branching tree where earlier messages are never overwritten).

Because shared history is preserved as-is, you can:

- **Comment right at the source:** Highlight any phrase in an answer to open a side thread directly beside that sentence—no scrolling back and forth to the bottom chat box.
- **Ask multiple side questions at once:** Open several margin comments on the same reply. Each one stays separate and never clutters the main thread.
- **Choose what happens to each side note:**
  - **Leave it open** or **Resolve** it to tuck it away without affecting the main chat.
  - **Merge to Main** to condense a side discussion into a 1–2 sentence takeaway and add it cleanly to the main timeline.
  - **Promote to Main** to make a side thread your new main conversation—and switch back to the original path anytime.
- **Edit, retry, or branch without losing anything:** **Edit & Fork** any prompt, **Regenerate** any answer into multiple versions, or **Branch** off an earlier reply. Previous versions and all their margin notes stay saved and switchable.
- **Navigate with the Tree Inspector:** Open the resizable **Tree Inspector** to see the full branching tree and click any line to jump straight to that message or note.
- **Faster replies with prefix caching:** Because earlier messages in the radix tree are never modified, local AI servers that support prefix caching (such as SGLang or vLLM) automatically reuse what they already read instead of reprocessing the whole chat from scratch.
- **Search the web & attach images:** Toggle **Web** to let the assistant search the internet and read web pages (with clickable sources), or paste/drop images into main or side messages.
- **Export cleanly:** Save your finished conversation (including margin notes and sources) as a readable **Markdown (`.md`)** file, or export/import the full tree as JSON.

---

## Screenshots

| Light Mode | Dark Mode + Tree Inspector |
|---|---|
| ![margin-chat Light Mode](docs/screenshot-light.png) | ![margin-chat Dark Mode](docs/screenshot-dark.png) |

---

## Quick Start

Works with **SGLang**, **vLLM**, **llama.cpp**, **OpenAI**, **OpenRouter**, or any OpenAI-compatible server—plus a built-in **Mock Mode** so you can try everything offline with no model running.

```bash
# 1. Build the web app
cd frontend && pnpm install && pnpm build

# 2. Start the local server on port 8000
cd ../backend && uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Open **`http://localhost:8000`**:

- **Try offline right away:** Click **Mock** → **Load Demo Thread** in the top bar.
- **Use a local model (SGLang / vLLM / llama.cpp):** By default, the app connects to `http://localhost:30000/v1` and auto-detects your running model.
- **Use OpenAI / OpenRouter / remote servers:** Start the backend with explicit allowed hosts (e.g. `ALLOWED_UPSTREAM_HOSTS=api.openai.com,openrouter.ai`), click the status pill in the top bar, and paste your server URL and optional API key. *(Avoid combining `ALLOWED_UPSTREAM_HOSTS=*` with `--host 0.0.0.0`, which would expose an unauthenticated proxy on your network.)*

### Development Mode (Hot Reload)

```bash
# Terminal 1: backend on :8000
cd backend && uv run uvicorn app.main:app --reload --port 8000

# Terminal 2: frontend dev server on :5173
cd frontend && pnpm dev
```

### Deploy a Free Demo on Hugging Face Spaces

Build a standalone static demo (`hf_space_dist/`) that opens directly in Mock Mode with the Demo Thread loaded:

```bash
./scripts/build_hf_space.sh
# Upload the files inside hf_space_dist/ to a Hugging Face Static Space
```

---

## Optional Settings (Environment Variables)

| Variable | Default | What it does |
|---|---|---|
| `SGLANG_BASE_URL` | `http://localhost:30000/v1` | Default AI server URL |
| `ALLOWED_UPSTREAM_HOSTS` | *(localhost / default host)* | Comma-separated allowed hostnames for custom server URLs, e.g. `api.openai.com,openrouter.ai` (avoid `*` on `0.0.0.0`) |
| `TAVILY_API_KEY` | *(optional)* | Use Tavily for the **Web** search tool |
| `BRAVE_API_KEY` | *(optional)* | Use Brave Search for the **Web** search tool |
| `SEARXNG_URL` | *(optional)* | Use a self-hosted SearXNG instance for the **Web** search tool |

*(If no search API key is set, the **Web** toggle works out of the box with zero-key web search and Wikipedia fallback.)*

---

## Running Tests

```bash
# Frontend tests (33 tests)
cd frontend && pnpm test

# Backend tests (11 tests)
cd backend && uv run pytest -v
```

<details>
<summary>Advanced: Running with SGLang on NVIDIA DGX Spark & Cache Benchmarks</summary>

### Launch SGLang (`Qwen4-35B-A3B`)

Use [scripts/start_sglang.sh](scripts/start_sglang.sh):

```bash
./scripts/start_sglang.sh                  # Qwen4-35B-A3B NVFP4 + DFlash2 (default)
./scripts/start_sglang.sh --mtp            # Built-in NEXTN speculative decoding
./scripts/start_sglang.sh --fp8            # FP8 fallback
./scripts/start_sglang.sh --local-cached   # Pre-cached local fallback
```

Over SSH from a laptop:

```bash
ssh -L 8000:localhost:8000 <user>@<host>
# Open http://localhost:8000
```

### Prefix-Caching Notes on `Qwen4-35B-A3B`

1. Changing `reasoning_effort` (`off` / `low` / `medium` / `high`) changes the very first token of the prompt on Qwen4, which resets the prefix cache. `margin-chat` defaults side comments, merge summaries, and the Web toggle to match your active main thread so prefix reuse stays high.
2. [scripts/start_sglang.sh](scripts/start_sglang.sh) passes `--hybrid-cache-checkpoints-level 3 --strip-thinking-cache --enable-cache-report` so SGLang retains checkpoints across branching turns.

### Measured Live Cache Reuse (`Qwen4-35B-A3B-NVFP4` + `DFlash2`)

| Action | First-Token Latency | Prefix Cache Reuse (`cached / prompt`) |
|---|---:|---:|
| Initial cold turn | `1949.3 ms` | `0 / 663` (`0.0%`) |
| Side comment off Turn 1 | `652.9 ms` | `640 / 944` (**`67.8%`**) |
| Second side comment on same reply | `496.0 ms` | `896 / 935` (**`95.8%`**) |
| Regenerate reply | `105.4 ms` | `128 / 154` (**`83.1%`**) |
| Edit & Fork prompt | `123.2 ms` | `640 / 702` (**`91.2%`**) |
| Branch from earlier reply | `123.1 ms` | `640 / 696` (**`92.0%`**) |
| Merge condense summary | `542.8 ms` | `896 / 990` (**`90.5%`**) |

</details>

## License

[MIT](LICENSE)
