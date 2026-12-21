# SPDX-License-Identifier: Apache-2.0
"""Request validation and upstream-response helpers shared by the basemap modules."""

from __future__ import annotations

import re

import httpx
from fastapi import HTTPException

from app.api.routers.basemap_cache import _GoogleSession, _parse_expiry
from app.config import AppConfig


YM_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def _validate_ym(ym: str | None) -> None:
    if ym is not None and not YM_RE.match(ym):
        raise HTTPException(status_code=400, detail={"code": "INVALID_YM", "message": "ym must be YYYY-MM"})


def _validate_xyz(cfg: AppConfig, z: int, x: int, y: int, provider: str | None = None) -> None:
    per_provider = cfg.maps.basemap_provider_max_zoom or {}
    if provider is not None and provider in per_provider:
        max_zoom = int(per_provider[provider])
    else:
        max_zoom = int(cfg.maps.basemap_max_zoom)   # provider-blind global fallback (unknown providers)
    if z < 0 or z > max_zoom:
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_TILE_COORD", "message": f"z must be in [0,{max_zoom}]"},
        )
    upper = (1 << z) - 1
    if x < 0 or x > upper or y < 0 or y > upper:
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_TILE_COORD", "message": f"x,y must be in [0,{upper}] for z={z}"},
        )


def _clean_content_type(resp: httpx.Response) -> str:
    value = (resp.headers.get("content-type") or "application/octet-stream").strip()
    return value.split(";", 1)[0].strip() or "application/octet-stream"


def _upstream_error(provider: str, status: int) -> HTTPException:
    return HTTPException(
        status_code=502,
        detail={
            "code": "UPSTREAM_ERROR",
            "message": f"{provider} tile upstream failed with status {status}",
        },
    )


def _upstream_timeout(cfg: AppConfig) -> float:
    return float(cfg.maps.basemap_upstream_timeout_seconds)


def _parse_google_session(resp: httpx.Response) -> _GoogleSession:
    try:
        data = resp.json()
    except ValueError:
        raise _upstream_error("google", 502)
    if not isinstance(data, dict):
        raise _upstream_error("google", 502)
    session = str(data.get("session") or "").strip()
    if not session:
        raise HTTPException(status_code=502, detail={"code": "UPSTREAM_ERROR", "message": "google session missing"})
    expiry = _parse_expiry(data.get("expiry"))
    return _GoogleSession(token=session, expiry=expiry)
