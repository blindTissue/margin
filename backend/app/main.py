"""FastAPI application: SGLang SSE proxy + single-port static SPA server."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from .agent import DEFAULT_MAX_TOOL_ROUNDS, stream_web_agent_completions
from .config import (
    get_default_upstream_url,
    get_frontend_dist_dir,
    get_reasoning_off_mode,
    resolve_upstream_url,
)
from .proxy import prepare_chat_payload, stream_upstream_bytes


def _forward_auth_headers(request: Request) -> dict[str, str]:
    headers: dict[str, str] = {"Accept": "application/json"}
    auth = request.headers.get("authorization")
    if auth:
        headers["Authorization"] = auth
    return headers


def create_app(
    http_client: httpx.AsyncClient | None = None,
    frontend_dist_dir: Path | None = None,
) -> FastAPI:
    """Create the margin-chat FastAPI app with optional injected HTTP client for tests."""
    dist_dir = frontend_dist_dir if frontend_dist_dir is not None else get_frontend_dist_dir()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if http_client is not None:
            app.state.http_client = http_client
            yield
        else:
            timeout = httpx.Timeout(connect=10.0, read=None, write=30.0, pool=10.0)
            async with httpx.AsyncClient(timeout=timeout) as client:
                app.state.http_client = client
                yield

    app = FastAPI(title="margin-chat proxy", version="0.1.0", lifespan=lifespan)
    if http_client is not None:
        app.state.http_client = http_client

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "default_upstream_url": get_default_upstream_url(),
            "reasoning_off_mode": get_reasoning_off_mode(),
            "spa_available": (dist_dir / "index.html").is_file(),
        }

    @app.get("/api/v1/models")
    async def list_models(
        request: Request,
        x_upstream_base_url: str | None = Header(default=None),
    ) -> Response:
        try:
            upstream = resolve_upstream_url(x_upstream_base_url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        client: httpx.AsyncClient = request.app.state.http_client
        target_url = f"{upstream}/models"
        try:
            upstream_resp = await client.get(target_url, headers=_forward_auth_headers(request))
        except httpx.RequestError as exc:
            return JSONResponse(
                status_code=502,
                content={
                    "error": {
                        "message": f"Unable to reach SGLang upstream at {target_url}: {exc}",
                        "type": "upstream_connection_error",
                    }
                },
            )

        return Response(
            content=upstream_resp.content,
            status_code=upstream_resp.status_code,
            media_type=upstream_resp.headers.get("content-type", "application/json"),
            headers={"Cache-Control": "no-store"},
        )

    @app.post("/api/v1/chat/completions")
    async def chat_completions(
        request: Request,
        x_upstream_base_url: str | None = Header(default=None),
    ) -> Response:
        try:
            upstream = resolve_upstream_url(x_upstream_base_url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        try:
            raw_body = await request.json()
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid JSON body: {exc}") from exc

        if not isinstance(raw_body, dict):
            raise HTTPException(status_code=400, detail="Request body must be a JSON object")

        web_search_enabled = bool(raw_body.get("web_search", False))
        raw_max_rounds = raw_body.get("max_tool_rounds", DEFAULT_MAX_TOOL_ROUNDS)
        try:
            max_tool_rounds = int(raw_max_rounds)
        except (TypeError, ValueError):
            max_tool_rounds = DEFAULT_MAX_TOOL_ROUNDS

        payload = prepare_chat_payload(raw_body, reasoning_off_mode=get_reasoning_off_mode())
        client: httpx.AsyncClient = request.app.state.http_client
        target_url = f"{upstream}/chat/completions"

        forward_headers = _forward_auth_headers(request)
        forward_headers["Content-Type"] = "application/json"
        if payload["stream"]:
            forward_headers["Accept"] = "text/event-stream"

        if web_search_enabled and payload["stream"]:
            return StreamingResponse(
                stream_web_agent_completions(
                    client=client,
                    target_url=target_url,
                    base_payload=payload,
                    forward_headers=forward_headers,
                    max_tool_rounds=max_tool_rounds,
                ),
                status_code=200,
                media_type="text/event-stream",
                headers={
                    "Cache-Control": "no-cache",
                    "Connection": "keep-alive",
                    "X-Accel-Buffering": "no",
                },
            )

        if not payload["stream"]:
            try:
                upstream_resp = await client.post(target_url, json=payload, headers=forward_headers)
            except httpx.RequestError as exc:
                return JSONResponse(
                    status_code=502,
                    content={
                        "error": {
                            "message": f"Unable to reach SGLang upstream at {target_url}: {exc}",
                            "type": "upstream_connection_error",
                        }
                    },
                )
            return Response(
                content=upstream_resp.content,
                status_code=upstream_resp.status_code,
                media_type=upstream_resp.headers.get("content-type", "application/json"),
            )

        upstream_req = client.build_request("POST", target_url, json=payload, headers=forward_headers)
        try:
            upstream_resp = await client.send(upstream_req, stream=True)
        except httpx.RequestError as exc:
            return JSONResponse(
                status_code=502,
                content={
                    "error": {
                        "message": f"Unable to reach SGLang upstream at {target_url}: {exc}",
                        "type": "upstream_connection_error",
                    }
                },
            )

        if upstream_resp.status_code >= 400:
            body_bytes = await upstream_resp.aread()
            await upstream_resp.aclose()
            # Graceful fallback for SGLang checkpoints (e.g. Qwen3.8) whose reasoning_effort
            # tiers use "xhigh" / "medium" / "low" instead of "high".
            if (
                upstream_resp.status_code == 400
                and payload.get("reasoning_effort") == "high"
                and b"Unexpected reasoning effort" in body_bytes
            ):
                retry_payload = dict(payload)
                # Prefer "medium" when "high" is unsupported (e.g. Qwen3.8 uses xhigh/medium/low,
                # and "medium" shares token-0 prefix with enable_thinking=False).
                retry_payload["reasoning_effort"] = "medium" if b"medium" in body_bytes else "xhigh"
                retry_req = client.build_request(
                    "POST", target_url, json=retry_payload, headers=forward_headers
                )
                try:
                    upstream_resp = await client.send(retry_req, stream=True)
                except httpx.RequestError as exc:
                    return JSONResponse(
                        status_code=502,
                        content={
                            "error": {
                                "message": f"Unable to reach SGLang upstream at {target_url}: {exc}",
                                "type": "upstream_connection_error",
                            }
                        },
                    )
                if upstream_resp.status_code >= 400:
                    retry_err = await upstream_resp.aread()
                    await upstream_resp.aclose()
                    return Response(
                        content=retry_err,
                        status_code=upstream_resp.status_code,
                        media_type=upstream_resp.headers.get("content-type", "application/json"),
                    )
            else:
                return Response(
                    content=body_bytes,
                    status_code=upstream_resp.status_code,
                    media_type=upstream_resp.headers.get("content-type", "application/json"),
                )

        return StreamingResponse(
            stream_upstream_bytes(upstream_resp),
            status_code=upstream_resp.status_code,
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_spa(full_path: str) -> Response:
        if full_path.startswith("api/") or full_path == "api":
            raise HTTPException(status_code=404, detail="API endpoint not found")

        index_file = dist_dir / "index.html"
        if not index_file.is_file():
            return JSONResponse(
                status_code=404,
                content={
                    "detail": (
                        "Frontend production bundle not built yet. "
                        "Run `pnpm build` in frontend/ or use the Vite dev server."
                    )
                },
            )

        if full_path:
            candidate = (dist_dir / full_path).resolve()
            try:
                candidate.relative_to(dist_dir)
                if candidate.is_file():
                    return FileResponse(candidate)
            except ValueError:
                raise HTTPException(status_code=404, detail="Not found") from None

        return FileResponse(index_file)

    return app


app = create_app()
