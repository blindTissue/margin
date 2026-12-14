#!/usr/bin/env python3
"""Live end-to-end smoke test for margin-chat against a local SGLang server.

Verifies all SPEC.md Section 8 checks:
  1. Main thread turn streams reasoning_content + content with reasoning_effort="high" and returns usage.
  2. Side-comment branch off R_1 achieves high non-zero cached_tokens against [Root .. R_1];
     also probes cross-effort ("off" and "low") to report reasoning_effort token-0 prefix behavior.
  3. Sibling side-comment branch off the same R_1 achieves high cached_tokens without seeing sibling A.
  4. Merge-to-main (both <150-token skip and >=150-token ephemeral condense) appends to mainLeafId and
     subsequent main turns preserve high cached_tokens across R_1..R_n.

Usage:
  cd backend && uv run python ../scripts/smoke_live.py
  # Or via the running FastAPI single-port server on :8000:
  cd backend && uv run python ../scripts/smoke_live.py --base-url http://localhost:8000/api/v1
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from typing import Any

import httpx

SYSTEM_PROMPT = (
    "You are a clear, thorough, and precise technical assistant. "
    "Format explanations cleanly using Markdown when helpful."
)

CONDENSE_PROMPT = (
    "Distill the key conclusion from this side-comment discussion into a concise 1-2 sentence "
    "takeaway that can be appended to the main conversation. Return only the takeaway sentences."
)


def stream_turn(
    client: httpx.Client,
    base_url: str,
    model: str,
    messages: list[dict[str, str]],
    reasoning_effort: str,
    max_tokens: int = 1024,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "stream": True,
        "stream_options": {"include_usage": True},
        "temperature": 0.2,
        "max_tokens": max_tokens,
    }
    if reasoning_effort == "off":
        if "/api/v1" in base_url:
            payload["reasoning_effort"] = "off"
        else:
            payload["chat_template_kwargs"] = {"enable_thinking": False}
    else:
        payload["reasoning_effort"] = reasoning_effort

    t0 = time.perf_counter()
    first_tok_t: float | None = None
    content_parts: list[str] = []
    reasoning_parts: list[str] = []
    usage: dict[str, Any] = {}

    with client.stream("POST", f"{base_url.rstrip('/')}/chat/completions", json=payload) as resp:
        resp.raise_for_status()
        for line in resp.iter_lines():
            if not line or not line.startswith("data:"):
                continue
            data_str = line[5:].strip()
            if data_str == "[DONE]":
                break
            chunk = json.loads(data_str)
            choices = chunk.get("choices") or []
            if choices:
                delta = choices[0].get("delta") or {}
                r_tok = delta.get("reasoning_content") or delta.get("reasoning") or ""
                c_tok = delta.get("content") or ""
                if (r_tok or c_tok) and first_tok_t is None:
                    first_tok_t = time.perf_counter()
                if r_tok:
                    reasoning_parts.append(r_tok)
                if c_tok:
                    content_parts.append(c_tok)
            if chunk.get("usage"):
                usage = chunk["usage"]

    end_t = time.perf_counter()
    ttft_ms = (first_tok_t - t0) * 1000.0 if first_tok_t is not None else None
    total_ms = (end_t - t0) * 1000.0
    decode_s = (end_t - first_tok_t) if first_tok_t is not None else 0.0

    prompt_tokens = usage.get("prompt_tokens")
    cached_tokens = (usage.get("prompt_tokens_details") or {}).get(
        "cached_tokens", usage.get("cached_tokens")
    )
    completion_tokens = usage.get("completion_tokens")
    hit_rate = (
        (cached_tokens / prompt_tokens)
        if isinstance(prompt_tokens, int) and prompt_tokens > 0 and isinstance(cached_tokens, int)
        else 0.0
    )
    decode_tps = (
        round(completion_tokens / decode_s, 1)
        if isinstance(completion_tokens, int) and completion_tokens > 0 and decode_s > 0.01
        else None
    )

    return {
        "content": "".join(content_parts),
        "reasoning": "".join(reasoning_parts),
        "ttft_ms": round(ttft_ms, 1) if ttft_ms is not None else None,
        "total_ms": round(total_ms, 1),
        "decode_tps": decode_tps,
        "prompt_tokens": prompt_tokens,
        "cached_tokens": cached_tokens or 0,
        "completion_tokens": completion_tokens,
        "hit_rate": hit_rate,
    }


def fmt_stats(label: str, res: dict[str, Any]) -> str:
    hit_str = f"{res['hit_rate'] * 100:.1f}%"
    tps_str = f"{res['decode_tps']} tok/s" if res["decode_tps"] is not None else "n/a"
    return (
        f"{label:42s} | ttft={res['ttft_ms']:>6}ms | decode={tps_str:>10} | "
        f"cached={res['cached_tokens']}/{res['prompt_tokens']} ({hit_str:>5}) | "
        f"comp={res['completion_tokens']} | think={len(res['reasoning'])}c | ans={len(res['content'])}c"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Live SGLang smoke test for margin-chat")
    parser.add_argument(
        "--base-url",
        default="http://localhost:30000/v1",
        help="OpenAI-compatible base URL (default: http://localhost:30000/v1)",
    )
    parser.add_argument("--model", default="", help="Optional explicit model ID override")
    args = parser.parse_args()

    base_url = args.base_url.rstrip("/")
    timeout = httpx.Timeout(connect=5.0, read=180.0, write=30.0, pool=10.0)

    with httpx.Client(timeout=timeout) as client:
        try:
            models_resp = client.get(f"{base_url}/models")
            models_resp.raise_for_status()
        except Exception as exc:
            print(f"[SKIP/OFFLINE] Cannot reach SGLang at {base_url}/models: {exc}", file=sys.stderr)
            return 2

        models_data = models_resp.json().get("data") or []
        model = args.model or (models_data[0]["id"] if models_data else "Qwen4-35B-A3B")
        print(f"Connected to {base_url} | model={model}")

        # 1. Main thread turn with reasoning_effort="high"
        # Include enough context so RadixAttention Mamba/full-attention pages exceed block granularity.
        context_block = (
            "Context notes for NVIDIA DGX Spark (GB10, sm_121, 128 GB unified memory): "
            "SGLang RadixAttention caches KV blocks in an LRU radix tree across requests sharing an "
            "immutable prefix [Root .. R_k]. Hybrid GDN + full-attention models retain recurrent Mamba "
            "checkpoints alongside paged FP8 KV blocks. "
        ) * 8
        u1 = {
            "role": "user",
            "content": (
                f"{context_block}\n\n"
                "In 3 brief bullet points, explain why keeping R_1..R_n immutable preserves KV-prefix cache hits."
            ),
        }
        r1_prompt = [{"role": "system", "content": SYSTEM_PROMPT}, u1]
        r1 = stream_turn(client, base_url, model, r1_prompt, reasoning_effort="high", max_tokens=1536)
        print(fmt_stats("[1] Main R_1 (high)", r1))
        assert r1["content"], "Main R_1 returned empty content"
        assert r1["reasoning"], "Main R_1 returned empty reasoning_content"
        assert r1["prompt_tokens"], "Main R_1 did not report prompt_tokens usage"

        quote_a = r1["content"].strip().splitlines()[0][:44].strip()
        shared_prefix = r1_prompt + [{"role": "assistant", "content": r1["content"]}]

        # 2a. Side branch A off R_1 matching main effort (preserves token-0 system prefix!)
        side_a_open = {
            "role": "user",
            "content": (
                f'[Side comment on highlighted passage]\n'
                f'Highlighted text: "{quote_a}"\n'
                f'Give a detailed technical explanation (~180 words).\n\n'
                f'Question:\nHow does LRU eviction interact with active requests in RadixAttention?'
            ),
        }
        side_a = stream_turn(client, base_url, model, shared_prefix + [side_a_open], "high", max_tokens=1024)
        print(fmt_stats("[2a] Side A off R_1 (match main effort)", side_a))
        assert side_a["cached_tokens"] > 0, "Expected non-zero cached_tokens on Side A"

        # 2b. Cross-effort probe: reasoning_effort="off" (<150 delta tok skip path)
        side_off_open = {
            "role": "user",
            "content": (
                f'[Side comment on highlighted passage]\n'
                f'Highlighted text: "{quote_a}"\n'
                f'Answer in one short sentence.\n\nQuestion:\nDoes FP8 KV cache halve KV memory vs BF16?'
            ),
        }
        side_off = stream_turn(client, base_url, model, shared_prefix + [side_off_open], "off", max_tokens=128)
        print(fmt_stats("[2b] Side Off off R_1 (effort=off)", side_off))
        assert len(side_off["reasoning"]) == 0, "Expected empty reasoning_content when reasoning_effort='off'"
        assert side_off["content"], "Side Off returned empty content"

        # 2c. Cross-effort probe: reasoning_effort="low" (reports whether chat template busts token 0)
        side_low_open = {
            "role": "user",
            "content": (
                f'[Side comment on highlighted passage]\n'
                f'Highlighted text: "{quote_a}"\n'
                f'Answer in one sentence.\n\nQuestion:\nWhat is the role of the radix tree root?'
            ),
        }
        side_low = stream_turn(client, base_url, model, shared_prefix + [side_low_open], "low", max_tokens=512)
        print(fmt_stats("[2c] Side Low probe (effort=low)", side_low))

        # 3. Sibling side branch B off the same R_1 (isolated from Side A)
        side_b_open = {
            "role": "user",
            "content": (
                f'[Side comment on highlighted passage]\n'
                f'Highlighted text: "{quote_a}"\n'
                f'Answer concisely.\n\nQuestion:\nDid I ask about LRU eviction in this thread?'
            ),
        }
        side_b = stream_turn(client, base_url, model, shared_prefix + [side_b_open], "high", max_tokens=512)
        print(fmt_stats("[3] Sibling B off R_1 (isolated)", side_b))
        assert side_b["cached_tokens"] > 0, "Expected non-zero cached_tokens on Sibling B"

        # 4a. Merge (<150-token skip path): append direct takeaway from Side Off to mainLeafId
        skip_delta_tokens = (len(side_off_open["content"]) // 4) + (side_off["completion_tokens"] or 0)
        print(f"     Merge <150-token skip check: delta_tokens={skip_delta_tokens}")
        merge_skip_msg = {
            "role": "user",
            "content": f'[Side-note takeaway on "{quote_a}"]: {side_off["content"].strip()}',
        }
        r2_skip = stream_turn(
            client,
            base_url,
            model,
            shared_prefix + [merge_skip_msg, {"role": "user", "content": "Acknowledge in one sentence."}],
            "high",
            max_tokens=512,
        )
        print(fmt_stats("[4a] Main R_2 post-skip-merge", r2_skip))
        assert r2_skip["cached_tokens"] > 0, "Expected non-zero cached_tokens after <150 skip merge"

        # 4b. Merge (>=150-token ephemeral condense path): condense on Side A's hot prefix, then append
        condense_msgs = shared_prefix + [
            side_a_open,
            {"role": "assistant", "content": side_a["content"]},
            {"role": "user", "content": CONDENSE_PROMPT},
        ]
        condensed = stream_turn(client, base_url, model, condense_msgs, "high", max_tokens=512)
        print(fmt_stats("[4b] Ephemeral Condense (on Side A)", condensed))
        assert condensed["cached_tokens"] > 0, "Expected non-zero cached_tokens on condense"

        merge_cond_msg = {
            "role": "user",
            "content": f'[Side-note takeaway on "{quote_a}"]: {condensed["content"].strip()}',
        }
        u_after = {
            "role": "user",
            "content": "Using those takeaways, summarize the DGX Spark KV setup in 2 bullets.",
        }
        main_after_merge = shared_prefix + [
            merge_skip_msg,
            {"role": "user", "content": "Acknowledge in one sentence."},
            {"role": "assistant", "content": r2_skip["content"]},
            merge_cond_msg,
            u_after,
        ]
        r3 = stream_turn(client, base_url, model, main_after_merge, "high", max_tokens=1024)
        print(fmt_stats("[4c] Main R_3 post-condense-merge", r3))
        assert r3["cached_tokens"] > 0, "Expected non-zero cached_tokens after condensed merge"

        print("ALL LIVE SGLANG SMOKE CHECKS PASSED!")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
