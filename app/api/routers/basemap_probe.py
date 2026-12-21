# SPDX-License-Identifier: Apache-2.0
"""Outcome classification for the basemap provider credential probe."""

from __future__ import annotations

from typing import Any
from urllib.parse import quote_plus

import httpx
from fastapi import HTTPException

from app.config import AppConfig


# Helpers for the basemap provider credential probe (Settings "Test connection"). Each provider
# leg (in basemap.py) asks the upstream the same question the tile proxy asks, and its answer is
# classified here into a closed set of outcome tokens.


def _probe_outcome_for_status(status: int) -> str:
    if 200 <= status < 300:
        return "ok"
    if status in (401, 403):
        return "unauthorized"
    # The upstream answered but did not serve the probe: for the credential question that means
    # it could not be checked, never a quiet ok.
    return "unreachable"


def _probe_outcome_for_error(exc: HTTPException) -> str:
    """The outcome token for an HTTPException raised on a probe leg.

    The deadline answer is derived here, from the exception's cause, not by stamping the
    shared tile-proxy error in `_request_upstream`: that helper serves every tile request and
    its public body must not change for the probe's benefit.

    Only an upstream fault (`UPSTREAM_ERROR`) is a statement about the provider. Anything
    else (a date-plausibility refusal, a config or template fault) never left the server, so
    it is `misconfigured`, never `unreachable`: a failure to check must not be reported as a
    finding about the upstream.
    """
    detail = exc.detail if isinstance(exc.detail, dict) else {}
    if detail.get("code") != "UPSTREAM_ERROR":
        return "misconfigured"
    if isinstance(exc.__cause__, httpx.TimeoutException):  # deadline: cfg.security.probe_timeout_s / cfg.maps.google_auth_probe_timeout_s
        return "timed_out"
    return "unreachable"


def _google_create_session_request(cfg: AppConfig, key: str) -> tuple[str, dict[str, Any]]:
    """The createSession URL and payload: one construction shared by the tile proxy's
    `_google_key_authorized` / `_mint_google_session` shape and the probe, so the probe can
    never drift from the request the tiles make."""
    base = (cfg.maps.google_tile_base_url or "https://tile.googleapis.com/v1").rstrip("/")
    map_type = (cfg.maps.google_create_session_map_type or "satellite").strip() or "satellite"
    payload: dict[str, Any] = {"mapType": map_type, "language": "en-US", "region": "US"}
    return f"{base}/createSession?key={quote_plus(key)}", payload
