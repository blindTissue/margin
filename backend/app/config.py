"""Configuration and upstream URL validation for margin-chat proxy."""

from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import urlparse

DEFAULT_SGLANG_BASE_URL = "http://localhost:30000/v1"
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


def get_default_upstream_url() -> str:
    raw = os.environ.get("SGLANG_BASE_URL", DEFAULT_SGLANG_BASE_URL).strip()
    return (raw or DEFAULT_SGLANG_BASE_URL).rstrip("/")


def get_reasoning_off_mode() -> str:
    mode = os.environ.get("SGLANG_REASONING_OFF_MODE", "chat_template_kwargs").strip().lower()
    return mode if mode in {"chat_template_kwargs", "off", "none"} else "chat_template_kwargs"


def get_frontend_dist_dir() -> Path:
    env_dir = os.environ.get("FRONTEND_DIST_DIR", "").strip()
    if env_dir:
        return Path(env_dir).resolve()
    # backend/app/config.py -> repo_root/frontend/dist
    return (Path(__file__).resolve().parents[2] / "frontend" / "dist").resolve()


def _allowed_hosts(default_url: str) -> set[str]:
    allowed = set(LOCAL_HOSTS)
    parsed_default = urlparse(default_url)
    if parsed_default.hostname:
        allowed.add(parsed_default.hostname.lower())

    extra = os.environ.get("ALLOWED_UPSTREAM_HOSTS", "")
    for item in extra.split(","):
        host = item.strip().lower()
        if host:
            allowed.add(host)
    return allowed


def resolve_upstream_url(override_url: str | None) -> str:
    """Validate and normalize the upstream SGLang base URL.

    Allows overriding only to local hosts, the configured default host,
    or hosts explicitly listed in ALLOWED_UPSTREAM_HOSTS.
    """
    default_url = get_default_upstream_url()
    if not override_url or not override_url.strip():
        return default_url

    candidate = override_url.strip().rstrip("/")
    parsed = urlparse(candidate)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("Upstream URL must use http:// or https://")
    if not parsed.hostname:
        raise ValueError("Upstream URL must include a hostname")
    if parsed.username or parsed.password:
        raise ValueError("Upstream URL must not contain embedded credentials")
    if parsed.query or parsed.fragment:
        raise ValueError("Upstream URL must not contain query parameters or fragments")

    allowed = _allowed_hosts(default_url)
    if "*" not in allowed and parsed.hostname.lower() not in allowed:
        raise ValueError(
            f"Upstream host '{parsed.hostname}' is not allowed. "
            f"Allowed hosts: {', '.join(sorted(allowed))}"
        )

    return candidate
