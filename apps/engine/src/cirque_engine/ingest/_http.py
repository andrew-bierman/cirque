"""Shared HTTP GET helper for ingest clients: bounded retries, backoff, and JSON validation."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from typing import Any

import httpx

RETRYABLE_STATUS: frozenset[int] = frozenset({429, 500, 502, 503, 504})
DEFAULT_BACKOFF_S = 0.5
MAX_BACKOFF_S = 8.0


async def get_json(
    client: httpx.AsyncClient,
    url: str,
    *,
    params: Mapping[str, Any] | None = None,
    headers: Mapping[str, str] | None = None,
    retries: int = 1,
    backoff_s: float | None = None,
) -> Any:
    """GET ``url`` and return decoded JSON, retrying transient failures.

    Retries (exponential backoff ``backoff_s * 2**attempt``, capped at ``MAX_BACKOFF_S``) on
    transport errors (timeouts, connection resets) and on 429/5xx responses. Other 4xx
    responses raise ``httpx.HTTPStatusError`` immediately. A body that is not valid JSON
    raises ``ValueError`` naming the host, so callers never see a bare ``JSONDecodeError``.
    """
    if retries < 0:
        raise ValueError(f"retries must be >= 0, got {retries}")
    attempt = 0
    while True:
        try:
            resp = await client.get(url, params=params, headers=headers)
            if resp.status_code not in RETRYABLE_STATUS or attempt >= retries:
                resp.raise_for_status()
                try:
                    return resp.json()
                except ValueError as exc:
                    raise ValueError(
                        f"{resp.request.url.host} returned a non-JSON response "
                        f"(HTTP {resp.status_code}): {exc}"
                    ) from exc
        except httpx.TransportError:
            if attempt >= retries:
                raise
        base = DEFAULT_BACKOFF_S if backoff_s is None else backoff_s
        await asyncio.sleep(min(MAX_BACKOFF_S, max(0.0, base) * (2**attempt)))
        attempt += 1
