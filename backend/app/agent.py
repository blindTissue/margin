"""Server-side streaming agent tool loop for web_search and fetch_url over SGLang SSE."""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator
from typing import Any

import httpx

from .web_tools import (
    DEFAULT_MAX_FETCH_CHARS,
    DEFAULT_MAX_RESULTS,
    WEB_TOOLS_SCHEMA,
    execute_fetch_url,
    execute_web_search,
)

DEFAULT_MAX_TOOL_ROUNDS = 5
HARD_MAX_TOOL_ROUNDS = 10


def _sse_data(payload: dict[str, Any]) -> bytes:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8")


async def _open_upstream_stream(
    client: httpx.AsyncClient,
    target_url: str,
    payload: dict[str, Any],
    headers: dict[str, str],
) -> httpx.Response:
    req = client.build_request("POST", target_url, json=payload, headers=headers)
    resp = await client.send(req, stream=True)
    if (
        resp.status_code == 400
        and payload.get("reasoning_effort") == "high"
    ):
        body_bytes = await resp.aread()
        await resp.aclose()
        if b"Unexpected reasoning effort" in body_bytes:
            retry_payload = dict(payload)
            retry_payload["reasoning_effort"] = "medium" if b"medium" in body_bytes else "xhigh"
            retry_req = client.build_request("POST", target_url, json=retry_payload, headers=headers)
            return await client.send(retry_req, stream=True)
        raise httpx.HTTPStatusError(
            f"Upstream returned 400: {body_bytes.decode('utf-8', errors='replace')}",
            request=req,
            response=resp,
        )
    if resp.status_code >= 400:
        body_bytes = await resp.aread()
        await resp.aclose()
        raise httpx.HTTPStatusError(
            f"Upstream returned {resp.status_code}: {body_bytes.decode('utf-8', errors='replace')}",
            request=req,
            response=resp,
        )
    return resp


async def stream_web_agent_completions(
    *,
    client: httpx.AsyncClient,
    target_url: str,
    base_payload: dict[str, Any],
    forward_headers: dict[str, str],
    max_tool_rounds: int = DEFAULT_MAX_TOOL_ROUNDS,
    web_client: httpx.AsyncClient | None = None,
) -> AsyncIterator[bytes]:
    """Run an ephemeral multi-step tool loop against SGLang and stream unified SSE bytes.

    - Injects WEB_TOOLS_SCHEMA (`web_search`, `fetch_url`) consistently across every round
      so token-0 prefix stays cached across rounds within the turn.
    - Emits `margin_web_event` JSON SSE packets for live UI tool-call progress & citations.
    - Streams reasoning and answer content deltas live without buffering.
    - Sums completion tokens across rounds and reports the final round's prefix-cache usage.
    """
    max_rounds = max(1, min(HARD_MAX_TOOL_ROUNDS, int(max_tool_rounds or DEFAULT_MAX_TOOL_ROUNDS)))
    loop_messages: list[dict[str, Any]] = [
        dict(m) for m in (base_payload.get("messages") or []) if isinstance(m, dict)
    ]

    total_completion_tokens = 0
    total_reasoning_tokens = 0
    has_reasoning_tokens = False
    last_usage: dict[str, Any] | None = None
    last_model: str = str(base_payload.get("model") or "")

    for round_idx in range(max_rounds + 1):
        allow_tools = round_idx < max_rounds
        round_payload = dict(base_payload)
        round_payload["messages"] = loop_messages
        round_payload["tools"] = WEB_TOOLS_SCHEMA
        # Keep `tools` present on the final round with tool_choice="none" to preserve token-0 KV cache
        round_payload["tool_choice"] = "auto" if allow_tools else "none"

        try:
            upstream_resp = await _open_upstream_stream(
                client, target_url, round_payload, forward_headers
            )
        except Exception as exc:
            yield _sse_data(
                {
                    "margin_web_event": {
                        "id": f"err_{uuid.uuid4().hex[:8]}",
                        "type": "error",
                        "status": "error",
                        "error": str(exc),
                    }
                }
            )
            yield _sse_data(
                {
                    "model": last_model,
                    "choices": [
                        {
                            "index": 0,
                            "delta": {"content": f"\n\n**Web agent error:** {exc}"},
                            "finish_reason": "stop",
                        }
                    ],
                }
            )
            yield b"data: [DONE]\n\n"
            return

        round_content_parts: list[str] = []
        accumulated_tool_calls: dict[int, dict[str, Any]] = {}
        round_usage: dict[str, Any] | None = None
        sse_buffer = ""

        try:
            async for raw_chunk in upstream_resp.aiter_bytes():
                if not raw_chunk:
                    continue
                sse_buffer += raw_chunk.decode("utf-8", errors="replace")
                while "\n\n" in sse_buffer:
                    block, sse_buffer = sse_buffer.split("\n\n", 1)
                    for line in block.splitlines():
                        trimmed = line.strip()
                        if not trimmed.startswith("data:"):
                            continue
                        data_str = trimmed[5:].strip()
                        if not data_str or data_str == "[DONE]":
                            continue
                        try:
                            chunk = json.loads(data_str)
                        except json.JSONDecodeError:
                            continue

                        if chunk.get("model"):
                            last_model = str(chunk["model"])

                        if chunk.get("usage"):
                            round_usage = chunk["usage"]

                        choices = chunk.get("choices") or []
                        if not choices:
                            continue
                        delta = choices[0].get("delta") or {}

                        # Accumulate tool_calls deltas without forwarding raw tool JSON as prose
                        tc_deltas = delta.get("tool_calls") or []
                        for tc in tc_deltas:
                            idx = int(tc.get("index", 0))
                            entry = accumulated_tool_calls.setdefault(
                                idx,
                                {
                                    "id": "",
                                    "type": "function",
                                    "function": {"name": "", "arguments": ""},
                                },
                            )
                            if tc.get("id"):
                                entry["id"] = str(tc["id"])
                            fn = tc.get("function") or {}
                            if fn.get("name"):
                                entry["function"]["name"] += str(fn["name"])
                            if fn.get("arguments"):
                                entry["function"]["arguments"] += str(fn["arguments"])

                        # Forward reasoning and answer content deltas live to the client
                        out_delta: dict[str, Any] = {}
                        if delta.get("reasoning_content"):
                            out_delta["reasoning_content"] = delta["reasoning_content"]
                        elif delta.get("reasoning"):
                            out_delta["reasoning"] = delta["reasoning"]

                        if delta.get("content"):
                            out_delta["content"] = delta["content"]
                            round_content_parts.append(str(delta["content"]))

                        if out_delta:
                            yield _sse_data(
                                {
                                    "model": last_model,
                                    "choices": [{"index": 0, "delta": out_delta}],
                                }
                            )
        finally:
            await upstream_resp.aclose()

        if round_usage:
            last_usage = round_usage
            if isinstance(round_usage.get("completion_tokens"), int):
                total_completion_tokens += round_usage["completion_tokens"]
            r_toks = (round_usage.get("completion_tokens_details") or {}).get("reasoning_tokens")
            if isinstance(r_toks, int):
                total_reasoning_tokens += r_toks
                has_reasoning_tokens = True

        ordered_tool_calls = [
            accumulated_tool_calls[idx]
            for idx in sorted(accumulated_tool_calls.keys())
            if accumulated_tool_calls[idx]["function"]["name"]
        ]

        # No tool calls -> answer is complete!
        if not ordered_tool_calls or not allow_tools:
            if last_usage is not None:
                merged_usage = dict(last_usage)
                if total_completion_tokens > 0:
                    merged_usage["completion_tokens"] = total_completion_tokens
                if has_reasoning_tokens:
                    details = dict(merged_usage.get("completion_tokens_details") or {})
                    details["reasoning_tokens"] = total_reasoning_tokens
                    merged_usage["completion_tokens_details"] = details
                yield _sse_data({"model": last_model, "choices": [], "usage": merged_usage})
            yield b"data: [DONE]\n\n"
            return

        # Ensure every tool call has a valid ID
        for tc in ordered_tool_calls:
            if not tc["id"]:
                tc["id"] = f"call_{uuid.uuid4().hex[:10]}"

        # Append assistant tool-call message to ephemeral loop history
        round_text = "".join(round_content_parts)
        loop_messages.append(
            {
                "role": "assistant",
                "content": round_text if round_text else None,
                "tool_calls": ordered_tool_calls,
            }
        )

        # Execute each tool call and stream live status events
        for tc in ordered_tool_calls:
            tc_id = tc["id"]
            fn_name = tc["function"]["name"].strip()
            raw_args = tc["function"]["arguments"]
            try:
                args = json.loads(raw_args) if raw_args.strip() else {}
                if not isinstance(args, dict):
                    args = {}
            except json.JSONDecodeError:
                args = {}

            if fn_name == "web_search":
                query = str(args.get("query") or "").strip()
                max_results = int(args.get("max_results") or DEFAULT_MAX_RESULTS)
                yield _sse_data(
                    {
                        "margin_web_event": {
                            "id": tc_id,
                            "type": "web_search",
                            "status": "running",
                            "query": query,
                        }
                    }
                )
                result = await execute_web_search(
                    query, max_results=max_results, client=web_client
                )
                yield _sse_data(
                    {
                        "margin_web_event": {
                            "id": tc_id,
                            "type": "web_search",
                            "status": "error" if result.get("error") else "done",
                            "query": query,
                            "provider": result.get("provider"),
                            "results": result.get("results") or [],
                            "error": result.get("error"),
                        }
                    }
                )
            elif fn_name == "fetch_url":
                url = str(args.get("url") or "").strip()
                yield _sse_data(
                    {
                        "margin_web_event": {
                            "id": tc_id,
                            "type": "fetch_url",
                            "status": "running",
                            "url": url,
                        }
                    }
                )
                result = await execute_fetch_url(
                    url, max_chars=DEFAULT_MAX_FETCH_CHARS, client=web_client
                )
                yield _sse_data(
                    {
                        "margin_web_event": {
                            "id": tc_id,
                            "type": "fetch_url",
                            "status": "error" if result.get("error") else "done",
                            "url": result.get("final_url") or url,
                            "title": result.get("title"),
                            "charCount": result.get("char_count"),
                            "truncated": result.get("truncated"),
                            "error": result.get("error"),
                        }
                    }
                )
            else:
                result = {"error": f"Unknown tool '{fn_name}'"}

            loop_messages.append(
                {
                    "role": "tool",
                    "tool_call_id": tc_id,
                    "name": fn_name,
                    "content": json.dumps(result, ensure_ascii=False),
                }
            )
