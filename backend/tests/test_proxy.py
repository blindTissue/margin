"""Pytest suite for margin-chat FastAPI proxy and SPA server."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.main import create_app
from app.proxy import prepare_chat_payload


class _AsyncByteStream(httpx.AsyncByteStream):
    def __init__(self, chunks: list[bytes], on_close: list[bool] | None = None) -> None:
        self._chunks = chunks
        self._on_close = on_close

    async def __aiter__(self):
        for chunk in self._chunks:
            yield chunk

    async def aclose(self) -> None:
        if self._on_close is not None:
            self._on_close.append(True)


def _make_client(app) -> httpx.AsyncClient:
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url="http://testserver")


def test_prepare_chat_payload_enforces_include_usage_and_maps_reasoning_off() -> None:
    payload = prepare_chat_payload(
        {
            "model": "Qwen4-35B-A3B",
            "messages": [{"role": "user", "content": "hi"}],
            "reasoning_effort": "off",
        }
    )
    assert payload["stream"] is True
    assert payload["stream_options"] == {"include_usage": True}
    assert "reasoning_effort" not in payload
    assert payload["chat_template_kwargs"] == {"enable_thinking": False}

    payload_none = prepare_chat_payload(
        {
            "model": "Qwen4-35B-A3B",
            "messages": [{"role": "user", "content": "hi"}],
            "reasoning_effort": "off",
            "stream_options": {"continuous_usage_stats": True},
        },
        reasoning_off_mode="none",
    )
    assert payload_none["reasoning_effort"] == "none"
    assert payload_none["stream_options"] == {
        "continuous_usage_stats": True,
        "include_usage": True,
    }

    payload_off = prepare_chat_payload(
        {
            "model": "Qwen4-35B-A3B",
            "messages": [{"role": "user", "content": "hi"}],
            "reasoning_effort": "off",
        },
        reasoning_off_mode="off",
    )
    assert payload_off["reasoning_effort"] == "off"
    assert "chat_template_kwargs" not in payload_off

    payload_high = prepare_chat_payload(
        {
            "model": "Qwen4-35B-A3B",
            "messages": [{"role": "user", "content": "hi"}],
            "reasoning_effort": "high",
        }
    )
    assert payload_high["reasoning_effort"] == "high"
    assert "chat_template_kwargs" not in payload_high


@pytest.mark.asyncio
async def test_models_endpoint_proxies_default_and_override(monkeypatch: pytest.MonkeyPatch) -> None:
    seen_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_urls.append(str(request.url))
        return httpx.Response(
            200,
            json={"object": "list", "data": [{"id": "Qwen4-35B-A3B", "object": "model"}]},
        )

    monkeypatch.setenv("SGLANG_BASE_URL", "http://localhost:30000/v1")
    upstream_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    app = create_app(http_client=upstream_client)

    async with upstream_client, _make_client(app) as client:
        resp = await client.get("/api/v1/models")
        assert resp.status_code == 200
        assert resp.json()["data"][0]["id"] == "Qwen4-35B-A3B"

        resp_override = await client.get(
            "/api/v1/models",
            headers={"X-Upstream-Base-URL": "http://127.0.0.1:30001/v1/"},
        )
        assert resp_override.status_code == 200

        resp_blocked = await client.get(
            "/api/v1/models",
            headers={"X-Upstream-Base-URL": "http://evil.example.com/v1"},
        )
        assert resp_blocked.status_code == 400

        monkeypatch.setenv("ALLOWED_UPSTREAM_HOSTS", "*")
        resp_wildcard = await client.get(
            "/api/v1/models",
            headers={
                "X-Upstream-Base-URL": "https://api.openai.com/v1",
                "Authorization": "Bearer sk-demo",
            },
        )
        assert resp_wildcard.status_code == 200

    assert seen_urls == [
        "http://localhost:30000/v1/models",
        "http://127.0.0.1:30001/v1/models",
        "https://api.openai.com/v1/models",
    ]


@pytest.mark.asyncio
async def test_chat_completions_sse_passthrough_and_usage(monkeypatch: pytest.MonkeyPatch) -> None:
    captured_body: dict[str, Any] = {}
    sse_chunks = [
        b'data: {"id":"cmpl-1","choices":[{"delta":{"reasoning_content":"Thinking..."}}]}\n\n',
        b'data: {"id":"cmpl-1","choices":[{"delta":{"content":"Hello "}}]}\n\n',
        b'data: {"id":"cmpl-1","choices":[{"delta":{"content":"world!"}}]}\n\n',
        (
            b'data: {"id":"cmpl-1","choices":[],"usage":{"prompt_tokens":200,'
            b'"completion_tokens":12,"prompt_tokens_details":{"cached_tokens":180}}}\n\n'
        ),
        b"data: [DONE]\n\n",
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal captured_body
        captured_body = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            headers={"Content-Type": "text/event-stream"},
            stream=_AsyncByteStream(sse_chunks),
        )

    monkeypatch.setenv("SGLANG_BASE_URL", "http://localhost:30000/v1")
    upstream_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    app = create_app(http_client=upstream_client)

    async with upstream_client, _make_client(app) as client:
        resp = await client.post(
            "/api/v1/chat/completions",
            json={
                "model": "Qwen4-35B-A3B",
                "messages": [{"role": "user", "content": "Say hello"}],
                "reasoning_effort": "low",
            },
        )
        assert resp.status_code == 200
        assert resp.headers["x-accel-buffering"] == "no"
        assert "no-cache" in resp.headers["cache-control"]
        assert resp.headers["content-type"].startswith("text/event-stream")
        body_text = resp.text
        assert '"reasoning_content":"Thinking..."' in body_text
        assert '"cached_tokens":180' in body_text
        assert "data: [DONE]" in body_text

    assert captured_body["stream"] is True
    assert captured_body["stream_options"] == {"include_usage": True}
    assert captured_body["reasoning_effort"] == "low"


@pytest.mark.asyncio
async def test_chat_completions_upstream_error_and_connection_error() -> None:
    def error_handler(request: httpx.Request) -> httpx.Response:
        if "bad-model" in request.content.decode("utf-8"):
            return httpx.Response(404, json={"error": {"message": "Model not found"}})
        raise httpx.ConnectError("Connection refused", request=request)

    upstream_client = httpx.AsyncClient(transport=httpx.MockTransport(error_handler))
    app = create_app(http_client=upstream_client)

    async with upstream_client, _make_client(app) as client:
        r404 = await client.post(
            "/api/v1/chat/completions",
            json={"model": "bad-model", "messages": [{"role": "user", "content": "x"}]},
        )
        assert r404.status_code == 404
        assert r404.json()["error"]["message"] == "Model not found"

        r502 = await client.post(
            "/api/v1/chat/completions",
            json={"model": "Qwen4-35B-A3B", "messages": [{"role": "user", "content": "x"}]},
        )
        assert r502.status_code == 502
        assert r502.json()["error"]["type"] == "upstream_connection_error"


@pytest.mark.asyncio
async def test_chat_completions_closes_upstream_stream_on_abort() -> None:
    closed_flags: list[bool] = []

    def handler(request: httpx.Request) -> httpx.Response:
        chunks = [
            b'data: {"choices":[{"delta":{"content":"chunk-1"}}]}\n\n',
            b'data: {"choices":[{"delta":{"content":"chunk-2"}}]}\n\n',
            b"data: [DONE]\n\n",
        ]
        return httpx.Response(
            200,
            headers={"Content-Type": "text/event-stream"},
            stream=_AsyncByteStream(chunks, on_close=closed_flags),
        )

    upstream_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    app = create_app(http_client=upstream_client)

    async with upstream_client, _make_client(app) as client:
        async with client.stream(
            "POST",
            "/api/v1/chat/completions",
            json={"model": "Qwen4-35B-A3B", "messages": [{"role": "user", "content": "hi"}]},
        ) as resp:
            assert resp.status_code == 200
            first = await anext(resp.aiter_bytes())
            assert b"chunk-1" in first
            # Close early to simulate mid-stream client abort

    assert closed_flags == [True]


@pytest.mark.asyncio
async def test_chat_completions_falls_back_high_to_medium_on_400() -> None:
    seen_efforts: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_efforts.append(body.get("reasoning_effort"))
        if body.get("reasoning_effort") == "high":
            return httpx.Response(
                400,
                json={
                    "object": "error",
                    "message": "Unexpected reasoning effort high. Supported types are xhigh (default), medium, and low.",
                },
            )
        return httpx.Response(
            200,
            headers={"Content-Type": "text/event-stream"},
            stream=_AsyncByteStream(
                [b'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', b"data: [DONE]\n\n"]
            ),
        )

    upstream_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    app = create_app(http_client=upstream_client)

    async with upstream_client, _make_client(app) as client:
        resp = await client.post(
            "/api/v1/chat/completions",
            json={
                "model": "Qwen3.8-27B-NVFP4",
                "messages": [{"role": "user", "content": "hi"}],
                "reasoning_effort": "high",
            },
        )
        assert resp.status_code == 200
        assert '"content":"ok"' in resp.text

    assert seen_efforts == ["high", "medium"]


@pytest.mark.asyncio
async def test_single_port_spa_serving(tmp_path: Path) -> None:
    (tmp_path / "index.html").write_text("<!doctype html><html><body>margin-chat SPA</body></html>")
    assets = tmp_path / "assets"
    assets.mkdir()
    (assets / "app.js").write_text("console.log('ok');")

    upstream_client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda req: httpx.Response(200, json={"data": []}))
    )
    app = create_app(http_client=upstream_client, frontend_dist_dir=tmp_path)

    async with upstream_client, _make_client(app) as client:
        root = await client.get("/")
        assert root.status_code == 200
        assert "margin-chat SPA" in root.text

        asset = await client.get("/assets/app.js")
        assert asset.status_code == 200
        assert "console.log('ok');" in asset.text

        fallback = await client.get("/some/client/route")
        assert fallback.status_code == 200
        assert "margin-chat SPA" in fallback.text

        missing_api = await client.get("/api/does-not-exist")
        assert missing_api.status_code == 404
