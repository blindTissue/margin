"""Upstream payload preparation and streaming SSE helpers for SGLang."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import httpx


def prepare_chat_payload(
    body: dict[str, Any],
    reasoning_off_mode: str = "chat_template_kwargs",
) -> dict[str, Any]:
    """Normalize a chat-completions payload for local SGLang Qwen4 serving.

    - Defaults `stream` to True and ensures `stream_options.include_usage = True`
      when streaming so SGLang reports `prompt_tokens_details.cached_tokens`.
    - Maps `reasoning_effort: "off"` cleanly without breaking KV prefix caching.
    """
    payload = dict(body)
    # Strip margin-chat client-only agent control flags before forwarding to SGLang
    payload.pop("web_search", None)
    payload.pop("max_tool_rounds", None)
    stream = payload.get("stream", True)
    payload["stream"] = bool(stream)

    if payload["stream"]:
        existing_stream_opts = payload.get("stream_options")
        stream_opts = dict(existing_stream_opts) if isinstance(existing_stream_opts, dict) else {}
        stream_opts["include_usage"] = True
        payload["stream_options"] = stream_opts

    effort = payload.get("reasoning_effort")
    if effort == "off":
        if reasoning_off_mode == "off":
            # SGLang Qwen4 natively accepts top-level reasoning_effort="off"
            payload["reasoning_effort"] = "off"
        elif reasoning_off_mode == "none":
            payload["reasoning_effort"] = "none"
        else:
            # Universal Qwen3 / Qwen3.8 / Qwen4 format: avoids contradicting top-level reasoning_effort
            payload.pop("reasoning_effort", None)
            existing_kwargs = payload.get("chat_template_kwargs")
            template_kwargs = dict(existing_kwargs) if isinstance(existing_kwargs, dict) else {}
            template_kwargs["enable_thinking"] = False
            payload["chat_template_kwargs"] = template_kwargs

    return payload


async def stream_upstream_bytes(response: httpx.Response) -> AsyncIterator[bytes]:
    """Yield raw upstream SSE bytes immediately and guarantee clean close on abort."""
    try:
        async for chunk in response.aiter_raw():
            if chunk:
                yield chunk
    finally:
        await response.aclose()
