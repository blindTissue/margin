"""Web search and SSRF-safe URL fetching tools for margin-chat's agentic tool loop."""

from __future__ import annotations

import asyncio
import html
import ipaddress
import os
import re
import socket
from dataclasses import asdict, dataclass
from html.parser import HTMLParser
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx

DEFAULT_MAX_RESULTS = 5
DEFAULT_MAX_FETCH_CHARS = 8000
MAX_DOWNLOAD_BYTES = 1_500_000
MAX_REDIRECTS = 5
FETCH_TIMEOUT_SECONDS = 15.0

USER_AGENT = (
    "Mozilla/5.0 (compatible; margin-chat/0.1; +https://github.com/blindTissue/margin)"
)

WEB_TOOLS_SCHEMA: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "web_search",
            "description": (
                "Search the public web for up-to-date facts, documentation, papers, or news. "
                "Returns titles, direct URLs, and short snippets. Use fetch_url on the best URL(s) "
                "when you need full details from a page."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Concise search query.",
                    },
                    "max_results": {
                        "type": "integer",
                        "description": "Maximum number of search results to return (1-8, default 5).",
                        "minimum": 1,
                        "maximum": 8,
                    },
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "fetch_url",
            "description": (
                "Fetch and extract readable text from a public http/https web page URL. "
                "Use this to read documentation, articles, or search results in detail."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "url": {
                        "type": "string",
                        "description": "Full public http:// or https:// URL to read.",
                    },
                },
                "required": ["url"],
            },
        },
    },
]


@dataclass(frozen=True)
class SearchResultItem:
    title: str
    url: str
    snippet: str


class _ReadableHTMLParser(HTMLParser):
    """Lightweight stdlib HTML-to-readable-text extractor stripping boilerplate tags."""

    SKIP_TAGS = frozenset(
        {"script", "style", "noscript", "svg", "iframe", "template", "nav", "footer", "aside"}
    )
    BLOCK_TAGS = frozenset(
        {
            "p",
            "div",
            "section",
            "article",
            "main",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "li",
            "tr",
            "blockquote",
            "pre",
            "br",
            "hr",
        }
    )

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._in_title = False
        self.title_parts: list[str] = []
        self.text_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if tag == "title":
            self._in_title = True
        if tag in self.SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth == 0 and tag in self.BLOCK_TAGS:
            self.text_parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag == "title":
            self._in_title = False
        if tag in self.SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1
            return
        if self._skip_depth == 0 and tag in self.BLOCK_TAGS:
            self.text_parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title_parts.append(data)
        if self._skip_depth == 0 and data:
            self.text_parts.append(data)


def extract_readable_text(raw_html: str, max_chars: int = DEFAULT_MAX_FETCH_CHARS) -> tuple[str, str, bool]:
    """Extract `(title, cleaned_text, truncated)` from raw HTML."""
    parser = _ReadableHTMLParser()
    parser.feed(raw_html)
    parser.close()

    title = re.sub(r"\s+", " ", html.unescape("".join(parser.title_parts))).strip()
    raw_text = "".join(parser.text_parts)

    # Normalize lines and collapse redundant blank lines
    lines = [re.sub(r"[ \t\r\f\v]+", " ", line).strip() for line in raw_text.splitlines()]
    compact_lines: list[str] = []
    blank_run = 0
    for line in lines:
        if not line:
            blank_run += 1
            if blank_run <= 1 and compact_lines:
                compact_lines.append("")
        else:
            blank_run = 0
            compact_lines.append(line)

    cleaned = "\n".join(compact_lines).strip()
    if len(cleaned) > max_chars:
        return title, cleaned[:max_chars].rstrip() + "\n...[truncated]", True
    return title, cleaned, False


def _is_public_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    # Python's is_global rejects loopback, private RFC1918, link-local (169.254/16, fe80::/10),
    # multicast, unspecified, and reserved blocks.
    return bool(ip.is_global) and not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def validate_public_url(url: str, *, resolve_dns: bool = True) -> str:
    """Validate that `url` is a public http/https URL safe against SSRF."""
    candidate = (url or "").strip()
    parsed = urlparse(candidate)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("Only http:// and https:// URLs are allowed")
    if not parsed.hostname:
        raise ValueError("URL must include a hostname")
    if parsed.username or parsed.password:
        raise ValueError("URLs with embedded credentials are not allowed")

    host = parsed.hostname.lower().rstrip(".")
    if host in {"localhost", "localhost.localdomain"} or host.endswith(
        (".local", ".internal", ".localhost")
    ):
        raise ValueError(f"Host '{host}' is not a public internet address")

    # Reject raw private/non-global IP literals immediately
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        if not _is_public_ip(host):
            raise ValueError(f"IP address '{host}' is not publicly routable")
        return candidate

    if resolve_dns:
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
        except socket.gaierror as exc:
            raise ValueError(f"Could not resolve host '{host}': {exc}") from exc

        resolved_ips = {info[4][0] for info in infos if info[4]}
        if not resolved_ips:
            raise ValueError(f"Host '{host}' resolved to no addresses")
        for ip_str in resolved_ips:
            if not _is_public_ip(ip_str):
                raise ValueError(
                    f"Host '{host}' resolves to non-public address '{ip_str}' (blocked for SSRF safety)"
                )

    return candidate


async def _search_tavily(
    query: str, max_results: int, api_key: str, client: httpx.AsyncClient
) -> list[SearchResultItem]:
    resp = await client.post(
        "https://api.tavily.com/search",
        json={
            "api_key": api_key,
            "query": query,
            "max_results": max_results,
            "include_answer": False,
        },
        timeout=FETCH_TIMEOUT_SECONDS,
    )
    resp.raise_for_status()
    data = resp.json()
    items: list[SearchResultItem] = []
    for row in data.get("results") or []:
        url = str(row.get("url") or "").strip()
        if not url.startswith(("http://", "https://")):
            continue
        items.append(
            SearchResultItem(
                title=str(row.get("title") or url).strip(),
                url=url,
                snippet=str(row.get("content") or "").strip()[:400],
            )
        )
    return items[:max_results]


async def _search_brave(
    query: str, max_results: int, api_key: str, client: httpx.AsyncClient
) -> list[SearchResultItem]:
    resp = await client.get(
        "https://api.search.brave.com/res/v1/web/search",
        params={"q": query, "count": max_results},
        headers={"Accept": "application/json", "X-Subscription-Token": api_key},
        timeout=FETCH_TIMEOUT_SECONDS,
    )
    resp.raise_for_status()
    data = resp.json()
    items: list[SearchResultItem] = []
    for row in (data.get("web") or {}).get("results") or []:
        url = str(row.get("url") or "").strip()
        if not url.startswith(("http://", "https://")):
            continue
        items.append(
            SearchResultItem(
                title=str(row.get("title") or url).strip(),
                url=url,
                snippet=str(row.get("description") or "").strip()[:400],
            )
        )
    return items[:max_results]


async def _search_searxng(
    query: str, max_results: int, base_url: str, client: httpx.AsyncClient
) -> list[SearchResultItem]:
    resp = await client.get(
        f"{base_url.rstrip('/')}/search",
        params={"q": query, "format": "json"},
        headers={"Accept": "application/json", "User-Agent": USER_AGENT},
        timeout=FETCH_TIMEOUT_SECONDS,
    )
    resp.raise_for_status()
    data = resp.json()
    items: list[SearchResultItem] = []
    for row in data.get("results") or []:
        url = str(row.get("url") or "").strip()
        if not url.startswith(("http://", "https://")):
            continue
        items.append(
            SearchResultItem(
                title=str(row.get("title") or url).strip(),
                url=url,
                snippet=str(row.get("content") or "").strip()[:400],
            )
        )
    return items[:max_results]


def _search_ddgs_sync(query: str, max_results: int) -> list[SearchResultItem]:
    from ddgs import DDGS

    items: list[SearchResultItem] = []
    seen: set[str] = set()
    # Prefer backends returning direct http(s) URLs rather than proxy redirect paths
    for backend in ("yahoo", "auto"):
        try:
            rows = DDGS(timeout=10).text(query, max_results=max_results + 2, backend=backend) or []
        except Exception:
            rows = []
        for row in rows:
            url = str(row.get("href") or row.get("url") or "").strip()
            if not url.startswith(("http://", "https://")) or url in seen:
                continue
            seen.add(url)
            items.append(
                SearchResultItem(
                    title=str(row.get("title") or url).strip(),
                    url=url,
                    snippet=str(row.get("body") or row.get("snippet") or "").strip()[:400],
                )
            )
            if len(items) >= max_results:
                return items
        if items:
            return items
    return items


async def _search_wikipedia_fallback(
    query: str, max_results: int, client: httpx.AsyncClient
) -> list[SearchResultItem]:
    resp = await client.get(
        "https://en.wikipedia.org/w/api.php",
        params={
            "action": "query",
            "list": "search",
            "srsearch": query,
            "srlimit": max_results,
            "format": "json",
            "utf8": 1,
        },
        headers={"User-Agent": USER_AGENT},
        timeout=FETCH_TIMEOUT_SECONDS,
    )
    resp.raise_for_status()
    data = resp.json()
    items: list[SearchResultItem] = []
    for row in (data.get("query") or {}).get("search") or []:
        title = str(row.get("title") or "").strip()
        if not title:
            continue
        snippet = re.sub(r"<[^>]+>", "", str(row.get("snippet") or "")).strip()
        url = f"https://en.wikipedia.org/wiki/{title.replace(' ', '_')}"
        items.append(SearchResultItem(title=title, url=url, snippet=html.unescape(snippet)[:400]))
    return items[:max_results]


async def execute_web_search(
    query: str,
    max_results: int = DEFAULT_MAX_RESULTS,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Execute a web search using configured API provider or zero-key default."""
    clean_query = (query or "").strip()
    if not clean_query:
        return {"query": "", "provider": "none", "results": [], "error": "Empty search query"}

    limit = max(1, min(8, int(max_results or DEFAULT_MAX_RESULTS)))
    owns_client = client is None
    http = client or httpx.AsyncClient(timeout=FETCH_TIMEOUT_SECONDS)

    try:
        tavily_key = os.environ.get("TAVILY_API_KEY", "").strip()
        brave_key = os.environ.get("BRAVE_API_KEY", "").strip()
        searxng_url = os.environ.get("SEARXNG_URL", "").strip()

        if tavily_key:
            results = await _search_tavily(clean_query, limit, tavily_key, http)
            provider = "tavily"
        elif brave_key:
            results = await _search_brave(clean_query, limit, brave_key, http)
            provider = "brave"
        elif searxng_url:
            results = await _search_searxng(clean_query, limit, searxng_url, http)
            provider = "searxng"
        else:
            results = await asyncio.to_thread(_search_ddgs_sync, clean_query, limit)
            provider = "ddgs"
            if not results:
                results = await _search_wikipedia_fallback(clean_query, limit, http)
                provider = "wikipedia"

        return {
            "query": clean_query,
            "provider": provider,
            "results": [asdict(r) for r in results],
        }
    except Exception as exc:
        return {
            "query": clean_query,
            "provider": "error",
            "results": [],
            "error": f"Search failed: {exc}",
        }
    finally:
        if owns_client:
            await http.aclose()


async def execute_fetch_url(
    url: str,
    max_chars: int = DEFAULT_MAX_FETCH_CHARS,
    client: httpx.AsyncClient | None = None,
    *,
    resolve_dns: bool = True,
) -> dict[str, Any]:
    """Fetch a public URL safely (SSRF-checked on every redirect hop) and extract readable text."""
    try:
        current_url = validate_public_url(url, resolve_dns=resolve_dns)
    except ValueError as exc:
        return {"url": url, "error": str(exc)}

    owns_client = client is None
    http = client or httpx.AsyncClient(timeout=FETCH_TIMEOUT_SECONDS)

    try:
        response: httpx.Response | None = None
        for _ in range(MAX_REDIRECTS + 1):
            req = http.build_request(
                "GET",
                current_url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5",
                },
            )
            resp = await http.send(req, stream=True)
            if resp.status_code in {301, 302, 303, 307, 308} and resp.headers.get("location"):
                next_raw = urljoin(current_url, resp.headers["location"])
                await resp.aclose()
                current_url = validate_public_url(next_raw, resolve_dns=resolve_dns)
                continue
            response = resp
            break

        if response is None:
            return {"url": url, "error": f"Too many redirects (>{MAX_REDIRECTS})"}

        try:
            if response.status_code >= 400:
                return {
                    "url": url,
                    "final_url": current_url,
                    "error": f"HTTP {response.status_code} fetching {current_url}",
                }

            content_type = response.headers.get("content-type", "").lower()
            chunks: list[bytes] = []
            total_bytes = 0
            async for chunk in response.aiter_bytes():
                if not chunk:
                    continue
                remaining = MAX_DOWNLOAD_BYTES - total_bytes
                if remaining <= 0:
                    break
                chunks.append(chunk[:remaining])
                total_bytes += len(chunks[-1])
        finally:
            await response.aclose()

        raw_bytes = b"".join(chunks)
        encoding = response.encoding or "utf-8"
        raw_text = raw_bytes.decode(encoding, errors="replace")

        if "html" in content_type or raw_text.lstrip().startswith(("<!", "<html", "<HTML")):
            title, text, truncated = extract_readable_text(raw_text, max_chars=max_chars)
        else:
            title = urlparse(current_url).netloc
            cleaned = raw_text.strip()
            truncated = len(cleaned) > max_chars
            text = (
                cleaned[:max_chars].rstrip() + "\n...[truncated]" if truncated else cleaned
            )

        return {
            "url": url,
            "final_url": current_url,
            "title": title or urlparse(current_url).netloc,
            "content": text,
            "truncated": truncated,
            "char_count": len(text),
        }
    except ValueError as exc:
        return {"url": url, "error": str(exc)}
    except Exception as exc:
        return {"url": url, "final_url": current_url, "error": f"Fetch failed: {exc}"}
    finally:
        if owns_client:
            await http.aclose()
