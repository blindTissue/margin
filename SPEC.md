# `margin-chat` MVP Specification

> Local-first, Google Docs–style document-comment chat UI for LLMs backed by a local SGLang server (`http://localhost:30000/v1`, launched with `--enable-cache-report`), preserving exact KV-prefix cacheability via an immutable prefix-tree data model.

---

## 1. Architecture & Serving

### Tech Stack
- **Frontend:** React + TypeScript + Vite, tested with Vitest (installing Node/pnpm or Bun locally on the host).
- **Backend Proxy:** Minimal Python FastAPI service managed with `uv`, using `httpx` for async streaming SSE passthrough.
- **Persistence:** Browser `localStorage` for saved conversation trees, with JSON export and import.

### Single-Origin Dev & Production Serving
- **Development:** Vite dev server proxies `/api/*` → FastAPI (`:8000`) → SGLang (`http://localhost:30000/v1`).
- **Production / Single-Port Mode:** FastAPI serves the built SPA (`frontend/dist`) and `/api/*` on a single port (`:8000`), enabling frictionless remote access from a laptop over a single SSH port forward (`ssh -L 8000:localhost:8000 ...`).
- **Upstream Configuration:** Default `SGLANG_BASE_URL=http://localhost:30000/v1` (configurable via env var or UI Settings input). On connect, the UI queries `GET /api/v1/models` to auto-discover the served model ID (e.g., `Qwen4-35B-A3B`) and display live connection status, with an optional manual model override.

---

## 2. Core Invariants & Prefix-Tree Data Model

All six invariants from `goal.md` are strictly enforced by the data model and pure state transitions:

1. **Immutable Prefix Tree:** Conversation turns are stored as an immutable node map (`nodes: Record<NodeId, TreeNode>`), never a flat mutable `messages[]` array. Once an assistant node `R_k` reaches `status: 'final' | 'stopped'`, its `content` is **never** mutated.
2. **Branch from `R_k`:** Highlighting a span in a finalized assistant message `R_k` on the active main path creates a side-comment branch whose opening user node has `parentId = R_k.id` (never `mainLeafId` unless `R_k` happens to be `mainLeafId`). The opening turn includes the highlighted quote and ~40 chars of surrounding context (`prefix` / `suffix`).
3. **Sibling Branches:** Multiple highlights on the same `R_k` spawn independent sibling subtrees under `R_k`. They share the byte-identical prefix `[Root .. R_k]` and never see each other's messages.
4. **Default Action = Isolated:** Unresolved side branches stay isolated by default; the user can continue typing in the main thread without clicking anything. **Resolve** only updates UI branch status (`status: 'resolved'`) and visually collapses the margin card (reopenable at any time).
5. **Promote to Main:** Zero-cost O(1) pointer swap (`mainLeafId = sideLeafId`), with zero LLM calls and zero node mutations.
6. **Merge to Main (Append-Only):** Appends a single immutable `merge` node at `mainLeafId` (never splicing into `R_k`), keeping `R_1..R_n` byte-identical in SGLang's RadixAttention tree.

### TypeScript Data Schema

```ts
export type NodeId = string;
export type BranchId = string;
export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high';

export interface TextAnchor {
  quote: string;      // Exact highlighted text in rendered R_k
  prefix: string;     // ~40 chars immediately preceding quote in rendered text
  suffix: string;     // ~40 chars immediately following quote in rendered text
  textStart: number;  // Start char offset in rendered plain text of R_k
  textEnd: number;    // End char offset in rendered plain text of R_k
}

export interface TurnTelemetry {
  model: string;
  ttftMs: number | null;         // Request dispatch -> first non-empty streamed token
  totalMs: number;
  promptTokens: number | null;
  cachedTokens: number | null;
  completionTokens: number | null;
  cacheHitRate: number | null;   // cachedTokens / promptTokens (0..1)
  reasoningEffort: ReasoningEffort;
  isMock?: boolean;
}

export interface MergeMeta {
  sourceBranchId: BranchId;
  sourceLeafId: NodeId;
  sourceAnchorNodeId: NodeId;    // R_k where the side branch originated
  quote: string;
  condensed: boolean;            // true if LLM condense ran, false if skipped (<150 tokens)
  deltaTokens: number;
  condenseTelemetry?: TurnTelemetry;
}

export interface TreeNode {
  readonly id: NodeId;
  readonly parentId: NodeId | null;
  readonly role: 'system' | 'user' | 'assistant';
  readonly kind: 'system' | 'message' | 'side_opening' | 'merge';
  readonly content: string;            // Immutable once status !== 'streaming'
  readonly reasoningContent?: string;  // Displayed in collapsible UI; NEVER sent in buildPrompt
  readonly anchor?: TextAnchor;        // Present on kind === 'side_opening'
  readonly mergeMeta?: MergeMeta;      // Present on kind === 'merge'
  readonly status: 'streaming' | 'final' | 'stopped' | 'error';
  readonly telemetry?: TurnTelemetry;  // Present on assistant nodes
  readonly createdAt: number;
}

export interface SideBranchMeta {
  id: BranchId;                        // Matches openingNodeId
  anchorNodeId: NodeId;                // R_k.id
  openingNodeId: NodeId;               // First user node (kind: 'side_opening')
  leafId: NodeId;                      // Current tip of this side branch
  status: 'open' | 'resolved' | 'merged' | 'promoted';
  mergedNodeId?: NodeId;
}

export interface ConversationTree {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  rootId: NodeId;                      // Immutable system prompt node
  mainLeafId: NodeId;
  nodes: Record<NodeId, TreeNode>;
  sideBranches: Record<BranchId, SideBranchMeta>;
  // Remembers the last active leaf for any demoted/sibling main continuation child of a fork node R_k
  lastLeafByChild: Record<NodeId, NodeId>;
}
```

---

## 3. Markdown Rendering & Immutable Highlight Overlays

- **Rendering:** Assistant messages (`R_k`) are rendered as full Markdown (`react-markdown` + `remark-gfm` + syntax-highlighted code blocks).
- **Selection & Anchoring Scope:**
  - Highlight-to-branch is enabled **only** on finalized (`status: 'final' | 'stopped'`) assistant messages currently on the active main path.
  - Highlighting inside a side-comment reply does **not** spawn nested sub-branches; side cards support multi-turn follow-ups, and users can **Promote to Main** first if they wish to branch further off a side reply.
  - Highlighting is blocked on an assistant message while it is still streaming.
- **Anchor Capture:** On text selection within `R_k`, a DOM `TreeWalker` computes rendered plain-text character offsets `[textStart, textEnd)` plus `quote`, `prefix` (up to 40 chars before), and `suffix` (up to 40 chars after).
- **Non-Mutating Overlay Rendering:**
  - For each side branch anchored on `R_k`, resolve its `TextAnchor` back to a DOM `Range` inside `R_k`'s rendered container (primary: exact `[textStart, textEnd)` verified against `quote`; fallback: `prefix + quote + suffix` search in rendered text).
  - Register resolved ranges via the **CSS Custom Highlight API** (`CSS.highlights`) with distinct visual styles for `open`, `focused/hovered`, `resolved`, and `merged` highlights.
  - Provide a non-mutating geometric rect overlay (`Range.getClientRects()`) as a fallback if `CSS.highlights` is unavailable.
  - Supports overlapping highlights and highlights spanning Markdown inline/block boundaries without ever mutating `R_k.content` or injecting tags into Markdown source.

---

## 4. Prompt Serialization (`buildPrompt`) & Prefix-Cache Exactness

### Pure Path Walk
`buildPrompt(tree: ConversationTree, leafId: NodeId): ChatMessage[]` walks `parentId` pointers from `leafId` up to `rootId`, reverses to `[rootId .. leafId]`, and maps every node **1:1** to `{ role, content }`:

| `node.kind` | Serialized OpenAI Message |
|---|---|
| `system` | `{ role: 'system', content: node.content }` |
| `message` (`user`) | `{ role: 'user', content: node.content }` |
| `side_opening` (`user`) | `{ role: 'user', content: node.content }` |
| `merge` (`user`) | `{ role: 'user', content: node.content }` |
| `message` (`assistant`) | `{ role: 'assistant', content: node.content }` (**`reasoningContent` strictly excluded**) |

### Prefix-Preservation Rules
1. **Shared Byte-Identical System Prompt:** Main and side branches always share the exact same `rootId` system node. Side-comment framing is placed inside the `side_opening` user message, never by altering the system prompt.
2. **Deterministic Side-Opening Template:** The `side_opening` user node stores the exact prompt sent to SGLang, embedding `anchor.prefix`, `anchor.quote`, `anchor.suffix`, concise side-thread framing, and the user's question (while the UI displays a clean quote pill + user question).
3. **1:1 Merge Node Serialization:** A merged takeaway is stored as a `kind: 'merge'`, `role: 'user'` node appended at `mainLeafId` with content formatted as:
   ```text
   [Side-note takeaway on "<quote>"]: <takeaway>
   ```
   `buildPrompt` emits it directly as a standalone `{ role: 'user', content }` message (Qwen4 ChatML natively supports consecutive `user` messages), keeping `R_1..R_n` 100% byte-identical and maintaining a transparent 1:1 node-to-message mapping.

---

## 5. Branch Lifecycle Operations

### Default (Isolated) & Resolve
- Opening a side branch creates a margin card anchored to `R_k` and allows multi-turn follow-up questions inside the card.
- Leaving it open has zero effect on `mainLeafId` or subsequent main-thread prompts.
- Clicking **Resolve** sets `sideBranches[id].status = 'resolved'`, collapsing the card into a compact pill and muting its highlight style. Resolved cards can be reopened at any time.

### Merge to Main (Preview & Edit Flow)
1. **Delta Token Check:** Measure the side-branch delta tokens **excluding** the shared prefix `[Root .. R_k]`:
   - Sum actual SGLang `completion_tokens` across side-branch assistant turns plus `Math.ceil(chars / 4)` for side-branch user turns (falling back to `Math.ceil(chars / 4)` across all side-branch nodes if usage telemetry is absent).
2. **Condense vs. Skip:**
   - If `deltaTokens >= 150`: run an **ephemeral** condense call (not stored as a node in the side branch) on top of the side thread's hot prefix `[...buildPrompt(tree, sideLeafId), { role: 'user', content: CONDENSE_PROMPT }]` with `reasoning_effort: 'low'` to produce a 1–2 sentence takeaway. Display condense cache-hit telemetry in the preview UI.
   - If `deltaTokens < 150`: skip the LLM call and prefill the preview editor with the side branch's last assistant reply, showing a `"Condense skipped (<150 tokens)"` badge.
3. **Preview & Commit:** The user reviews/edits the 1–2 sentence takeaway in an inline preview box inside the card and clicks **Commit Merge**.
4. **Append-Only Commit:** Creates a new immutable `TreeNode` (`kind: 'merge'`, `role: 'user'`, `parentId: tree.mainLeafId`), advances `tree.mainLeafId = mergeNode.id`, and marks the side branch `status: 'merged'` (collapsed visually, still expandable for inspection).

### Promote to Main (Zero-Cost Pointer Swap & Demoted Branch Switcher)
1. **Pointer Swap:** Record the superseded main continuation's leaf in `lastLeafByChild[oldContinuationRootId] = oldMainLeafId`, then set `tree.mainLeafId = sideBranch.leafId` and mark `sideBranch.status = 'promoted'`. Zero LLM calls; zero mutations to existing `TreeNode`s.
2. **Lossless Reversibility:** Whenever an assistant node `R_k` on the active main path has one or more non-active continuation children (previously demoted main branches or promoted siblings), render a compact **branch-switcher pill** on `R_k` (e.g., `Branch 2 / 2 ▾`) and expose all branches in the **Tree Inspector**. Clicking another branch performs another O(1) pointer swap (`mainLeafId = lastLeafByChild[childId]`), restoring that path and any side comments anchored on its descendants.

---

## 6. SGLang Backend, Reasoning, Concurrency & Telemetry

### Proxy API Contract (`/api/v1/*`)
- `GET /api/v1/models` → proxies to `{SGLANG_BASE_URL}/models` (supports dynamic upstream override via settings/header validated to local/configured HTTP URLs).
- `POST /api/v1/chat/completions` → streams SSE chunks from `{SGLANG_BASE_URL}/chat/completions` with `stream: true` and `stream_options: { include_usage: true }`, disabling proxy response buffering (`X-Accel-Buffering: no`, `Cache-Control: no-cache`).

### Reasoning & Thinking Traces (`reasoning_content` / `reasoning_effort`)
- **UI Rendering:** Stream `delta.reasoning_content` live into a collapsible **Thinking** disclosure block above each assistant reply (auto-collapsed once answer streaming completes). `reasoningContent` is stored on `TreeNode` for inspection/persistence but **never** serialized into `buildPrompt`.
- **Defaults & Controls:**
  - Main thread default: `reasoning_effort = 'high'`.
  - Side comments & merge condense inherit the active main thread's `reasoning_effort` by default so token 0 stays byte-identical across main and side turns. (Inspecting `RadixArk/Qwen4-35B-A3B-NVFP4`'s `encoding_qwen4.py:274-278` confirmed that `Qwen4ChatEncoder.encode()` prepends `<|im_start|>system\nReasoning effort is set to {effort}.<|im_end|>` at token index 0, so changing `reasoning_effort` between main and side busts `[Root .. R_k]` in RadixAttention.)
  - Both main and side composers still expose a compact `Reasoning: off | low | medium | high` selector for explicit overrides.
- **SGLang Qwen4 / Qwen3.8 Parameter Mapping:** Send `reasoning_effort` in the chat-completions body; map `'off'` cleanly via `chat_template_kwargs: { enable_thinking: false }` (default, accepted by both Qwen4 and Qwen3/3.8) or natively as `reasoning_effort: 'off'` (`SGLANG_REASONING_OFF_MODE=off`) / `'none'` (`SGLANG_REASONING_OFF_MODE=none`). If an older checkpoint (e.g., `Qwen3.8-27B`) rejects `'high'` with HTTP 400 (`Unexpected reasoning effort high`), the proxy falls back cleanly to `'medium'`.

### Concurrency & Stop/Abort
- **Parallel Streaming:** Multiple independent branches (e.g., main thread and sibling side cards) can stream concurrently, with at most **1 active stream per branch** (`AbortController` keyed by branch ID / `'main'`).
- **Mid-Stream Stop:** Clicking **Stop** aborts the active fetch/SSE stream and immediately finalizes the partial assistant node as immutable with `status: 'stopped'` (rendered with a subtle `Stopped` badge).

### Cache Observability Badge (Per Assistant Reply)
Every finalized/stopped assistant message (both main and side) displays a compact telemetry strip:
- **TTFT:** client-measured milliseconds from request send to the first non-empty streamed delta (`reasoning_content` or `content`).
- **Prefix-Cache Hit Rate:** `usage.prompt_tokens_details.cached_tokens / usage.prompt_tokens` formatted as `XX% cached (cached/prompt)`, color-coded so KV reuse on side branches and post-merge turns is immediately obvious.
- **Metadata:** completion tokens, total latency, `reasoning_effort`, and model name.

---

## 7. UI Layout, Persistence, Inspector & Mock Mode

### Three-Zone Workspace
1. **Collapsible Left Sidebar (Conversations):**
   - Lists saved conversations persisted in `localStorage`.
   - Actions: **New Chat**, switch conversation, delete conversation, **Export JSON** (downloads full `ConversationTree`), and **Import JSON** (validates and loads an exported tree).
2. **Main Document Column:**
   - Readable document-style conversation layout with Markdown assistant replies, non-mutating highlight overlays, inline merge-takeaway cards on the main timeline, compact branch-switcher pills on fork points `R_k`, and the main composer at the bottom.
   - Selecting text in any finalized main-path `R_k` shows a floating **"Comment"** popover that opens a draft margin card anchored to that selection.
3. **Right Margin Rail (Google Docs–Style Cards):**
   - Displays comment cards aligned near their anchor `R_k` without overlap.
   - Bi-directional focus sync: clicking a highlight focuses/scrolls to its margin card; clicking/hovering a card emphasizes its highlight in `R_k`.
   - Each card supports multi-turn follow-ups and exposes **Resolve / Reopen**, **Merge to Main**, and **Promote to Main**.
4. **Top Header & Tree/Prompt Inspector Drawer:**
   - Top bar: title, live SGLang status indicator + Settings popover (upstream URL + model), **Mock / Live** mode toggle (with a **"Load Demo Thread"** button in Mock mode), and **Tree Inspector** toggle.
   - **Tree Inspector Drawer:** visualizes the full prefix tree (`rootId`, `mainLeafId`, sibling side branches, demoted main continuations, merge nodes) and shows the exact `buildPrompt(tree, selectedNodeId)` JSON payload for any selected node so prefix identity can be audited directly.

### Offline Mock / Demo Mode
- Runs 100% client-side when toggled on (zero dependency on a running SGLang server).
- Streams realistic Markdown replies + `reasoning_content` token-by-token.
- Includes a lightweight **in-memory prefix-trie cache simulator** over `buildPrompt` message prefixes: computes realistic `prompt_tokens`, `cached_tokens`, `cacheHitRate`, and simulated TTFT (~40–60ms on prefix hit vs ~250–350ms cold), plus a one-click sample conversation so the full highlight → side branch → cache-hit → merge/promote workflow can be verified offline.

---

## 8. Verification & Test Plan

### Unit Tests (`Vitest` — Frontend Core Logic)
- **`buildPrompt` & Immutability:** Verifies exact 1:1 path serialization, `reasoningContent` exclusion, and deep-freeze/immutability guarantees confirming `R_1..R_n` are never mutated.
- **Sibling Isolation & Prefix Identity:** Multiple highlights on `R_k` produce byte-identical `[Root .. R_k]` prompt prefixes and zero cross-branch leakage.
- **`promoteToMain`:** Verifies O(1) `mainLeafId` swap, zero mutations to any `TreeNode`, and lossless switch-back to the demoted main continuation via `lastLeafByChild`.
- **`mergeToMain`:** Verifies `<150`-token skip vs. ephemeral condense path, append-only placement at `mainLeafId`, and byte-identical preservation of `R_1..R_n` before and after merge.
- **Anchoring & Overlays:** Verifies W3C anchor capture (`quote`, `prefix`, `suffix`, `textStart`, `textEnd`) and DOM Range re-anchoring across Markdown elements and overlapping highlights.
- **Mock Cache Simulator:** Verifies prefix-trie hit calculation returns near-0% on cold start and high `cached_tokens / prompt_tokens` on side branches off `R_k`.

### Backend Proxy Tests (`pytest` — FastAPI)
- Verifies `/api/v1/models` and `/api/v1/chat/completions` SSE streaming passthrough, `stream_options: { include_usage: true }` preservation, upstream URL configuration, and error/abort handling.

### Live End-to-End Smoke Test (NVIDIA DGX Spark — GB10)
- **Hardware / Server:** NVIDIA DGX Spark (`sm_121`, `aarch64`, 128 GB unified memory) running SGLang (`http://localhost:30000/v1`, `--enable-cache-report`, FP8 KV cache — no `--kv-cache-dtype nvfp4` on `sm_121`) serving `Qwen4-35B-A3B`.
- **Checks:**
  1. Main thread turn streams `reasoning_content` + `content` with `reasoning_effort: "high"` and returns valid `usage`.
  2. Side-comment branch off `R_k` with `reasoning_effort: "low"` (and `"off"`) streams cleanly and reports **non-zero `cached_tokens`** (high prefix-cache hit rate against `[Root .. R_k]`).
  3. Sibling side-comment branch off the same `R_k` also achieves high `cached_tokens` without seeing the first sibling's context.
  4. Merge-to-main (both `<150` skip and `>=150` condense) appends to `mainLeafId` and the subsequent main turn preserves high `cached_tokens` across `R_1..R_n`.
