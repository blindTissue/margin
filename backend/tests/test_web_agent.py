"""Tests for SSRF-safe web tools and streaming SGLang web-agent tool loop."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from app.main import create_app
from app.web_tools import (
    execute_fetch_url,
    extract_readable_text,
    validate_public_url,
)


class _AsyncByteStream(httpx.AsyncByteStream):
    def __init__(self, chunks: list[bytes]) -> None:
        self._chunks = chunks

    async def __aiter__(self):
        for chunk in self._chunks:
            yield chunk


def test_validate_public_url_blocks_ssrf_targets() -> None:
    blocked = [
        "http://localhost:30000/v1/models",
        "http://127.0.0.1:8000/api/health",
        "http://[::1]:30000/",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/internal",
        "http://192.168.1.1/admin",
        "http://service.internal/secret",
        "file:///etc/passwd",
        "ftp://example.com/file",
        "https://user:pass@example.com/",
    ]
    for bad in blocked:
        with pytest.raises(ValueError):
            validate_public_url(bad, resolve_dns=False)

    assert validate_public_url("https://93.184.216.34/docs", resolve_dns=False) == (
        "https://93.184.216.34/docs"
    )


def test_extract_readable_text_strips_boilerplate_and_truncates() -> None:
    sample_html = """
    <html>
      <head>
        <title>  RadixAttention Guide  </title>
        <style>.hidden { display: none; }</style>
        <script>console.log('ignored script');</script>
      </head>
      <body>
        <nav>Home | Pricing | Login</nav>
        <main>
          <h1>RadixAttention</h1>
          <p>Prefix caching reuses KV blocks across branching turns.</p>
        </main>
        <footer>Copyright 2026</footer>
      </body>
    </html>
    """
    title, text, truncated = extract_readable_text(sample_html, max_chars=500)
    assert title == "RadixAttention Guide"
    assert "RadixAttention" in text
    assert "Prefix caching reuses KV blocks" in text
    assert "ignored script" not in text
    assert "Pricing" not in text
    assert "Copyright" not in text
    assert truncated is False

    _, short_text, is_trunc = extract_readable_text(sample_html, max_chars=24)
    assert is_trunc is True
    assert short_text.endswith("...[truncated]")


@pytest.mark.asyncio
async def test_execute_fetch_url_blocks_ssrf_redirect() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == "https://93.184.216.34/start":
            return httpx.Response(302, headers={"Location": "http://127.0.0.1:30000/v1/models"})
        return httpx.Response(200, text="should never reach")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        res = await execute_fetch_url("https://93.184.216.34/start", client=client, resolve_dns=False)
        assert "error" in res
        assert "not publicly routable" in res["error"]


@pytest.mark.asyncio
async def test_web_agent_multi_round_tool_loop_streams_events_and_usage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen_payloads: list[dict[str, Any]] = []

    async def fake_web_search(query: str, max_results: int = 5, client=None) -> dict[str, Any]:
        return {
            "query": query,
            "provider": "mock-test",
            "results": [
                {
                    "title": "SGLang RadixAttention",
                    "url": "https://www.lmsys.org/blog/2024-01-17-sglang/",
                    "snippet": "RadixAttention reuses KV blocks.",
                }
            ],
        }

    monkeypatch.setattr("app.agent.execute_web_search", fake_web_search)

    def upstream_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_payloads.append(body)

        if len(seen_payloads) == 1:
            # Round 1: model streams a tool call to web_search
            chunks = [
                b'data: {"model":"Qwen4-35B-A3B","choices":[{"delta":{"reasoning_content":"Need to search."}}]}\n\n',
                b'data: {"model":"Qwen4-35B-A3B","choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"web_search","arguments":"{\\"query\\":\\"SGLang"}}]}}]}\n\n',
                b'data: {"model":"Qwen4-35B-A3B","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":" RadixAttention\\"}"}}]}}]}\n\n',
                b'data: {"model":"Qwen4-35B-A3B","choices":[],"usage":{"prompt_tokens":120,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":0}}}\n\n',
                b"data: [DONE]\n\n",
            ]
            return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=_AsyncByteStream(chunks))

        # Round 2: model receives tool result and streams final grounded answer
        chunks = [
            b'data: {"model":"Qwen4-35B-A3B","choices":[{"delta":{"content":"SGLang uses RadixAttention."}}]}\n\n',
            b'data: {"model":"Qwen4-35B-A3B","choices":[],"usage":{"prompt_tokens":240,"completion_tokens":15,"prompt_tokens_details":{"cached_tokens":128}}}\n\n',
            b"data: [DONE]\n\n",
        ]
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=_AsyncByteStream(chunks))

    monkeypatch.setenv("SGLANG_BASE_URL", "http://localhost:30000/v1")
    upstream_client = httpx.AsyncClient(transport=httpx.MockTransport(upstream_handler))
    app = create_app(http_client=upstream_client)

    transport = httpx.ASGITransport(app=app)
    async with upstream_client, httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        resp = await client.post(
            "/api/v1/chat/completions",
            json={
                "model": "Qwen4-35B-A3B",
                "messages": [{"role": "user", "content": "What is SGLang RadixAttention?"}],
                "web_search": True,
                "reasoning_effort": "high",
            },
        )
        assert resp.status_code == 200
        body = resp.text

    # Verify both rounds kept `tools` schema and Round 2 included the tool result message
    assert len(seen_payloads) == 2
    assert "web_search" not in seen_payloads[0]
    assert len(seen_payloads[0]["tools"]) == 2
    assert seen_payloads[1]["messages"][-1]["role"] == "tool"
    assert "lmsys.org" in seen_payloads[1]["messages"][-1]["content"]

    # Verify streamed SSE output includes margin_web_event, final prose, summed completion_tokens (20+15=35), and [DONE]
    assert '"margin_web_event"' in body
    assert '"status": "running"' in body
    assert '"status": "done"' in body
    assert "SGLang uses RadixAttention." in body
    assert '"completion_tokens": 35' in body
    assert '"cached_tokens": 128' in body
    assert "data: [DONE]" in body
