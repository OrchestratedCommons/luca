# SPDX-License-Identifier: Apache-2.0
"""Tile-cache and Google session/auth-cache state for the basemap proxy, with the helpers that read and write it."""

from __future__ import annotations

import asyncio
import hashlib
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from app.config import AppConfig


TILE_CACHE_TTL_MIN_S = 0
TILE_CACHE_TTL_MAX_S = 7 * 24 * 60 * 60
TILE_CACHE_MAX_ENTRIES_MIN = 1
TILE_CACHE_MAX_ENTRIES_MAX = 8192
# Aliases kept for existing callers.
PLANET_CACHE_TTL_MIN_S = TILE_CACHE_TTL_MIN_S
PLANET_CACHE_TTL_MAX_S = TILE_CACHE_TTL_MAX_S
PLANET_CACHE_MAX_ENTRIES_MIN = TILE_CACHE_MAX_ENTRIES_MIN
PLANET_CACHE_MAX_ENTRIES_MAX = TILE_CACHE_MAX_ENTRIES_MAX
GOOGLE_PROBE_TIMEOUT_MIN_S = 0.5
GOOGLE_PROBE_TIMEOUT_MAX_S = 20.0
GOOGLE_PROBE_OK_TTL_MIN_S = 60
GOOGLE_PROBE_OK_TTL_MAX_S = 86_400
GOOGLE_PROBE_FAIL_TTL_MIN_S = 10
GOOGLE_PROBE_FAIL_TTL_MAX_S = 86_400


@dataclass
class _GoogleSession:
    token: str
    expiry: datetime
_GOOGLE_SESSION_CACHE: dict[str, _GoogleSession] = {}
_GOOGLE_SESSION_LOCKS: dict[str, asyncio.Lock] = {}


@dataclass
class _GoogleAuthProbe:
    authorized: bool
    expiry: datetime
_GOOGLE_AUTH_CACHE: dict[tuple[str, str], _GoogleAuthProbe] = {}


@dataclass
class _TileCacheEntry:
    content: bytes
    ctype: str
    expiry: datetime
TileCacheKey = tuple[str, int, int, int, str, str, str, str]
_TILE_CACHE: OrderedDict[TileCacheKey, _TileCacheEntry] = OrderedDict()
_TILE_CACHE_LOCK = asyncio.Lock()


def reset_tile_cache() -> None:
    _TILE_CACHE.clear()


def tile_cache_size() -> int:
    return len(_TILE_CACHE)


def _tile_cache_limits(cfg: AppConfig) -> tuple[int, int]:
    ttl = int(cfg.maps.planet_tile_cache_ttl_s)
    max_entries = int(cfg.maps.planet_tile_cache_max_entries)
    bounded_ttl = max(TILE_CACHE_TTL_MIN_S, min(TILE_CACHE_TTL_MAX_S, ttl))
    bounded_max_entries = max(TILE_CACHE_MAX_ENTRIES_MIN, min(TILE_CACHE_MAX_ENTRIES_MAX, max_entries))
    return bounded_ttl, bounded_max_entries


def _planet_cache_limits(cfg: AppConfig) -> tuple[int, int]:
    return _tile_cache_limits(cfg)


def _tile_cache_key(
    provider: str,
    *,
    z: int,
    x: int,
    y: int,
    discriminant: str,
    mosaic: str,
    base_url: str,
    template: str,
) -> TileCacheKey:
    # No provider carries a classifier config in the cache key: the CDSE no-coverage signal
    # is by probe, not digest-based.
    return (provider, z, x, y, discriminant, mosaic, base_url, template)


def _google_probe_limits(cfg: AppConfig) -> tuple[int, int, float]:
    ok_ttl = int(cfg.maps.google_auth_probe_ok_ttl_s)
    fail_ttl = int(cfg.maps.google_auth_probe_fail_ttl_s)
    timeout_s = float(cfg.maps.google_auth_probe_timeout_s)
    bounded_ok_ttl = max(GOOGLE_PROBE_OK_TTL_MIN_S, min(GOOGLE_PROBE_OK_TTL_MAX_S, ok_ttl))
    bounded_fail_ttl = max(GOOGLE_PROBE_FAIL_TTL_MIN_S, min(GOOGLE_PROBE_FAIL_TTL_MAX_S, fail_ttl))
    bounded_timeout_s = max(GOOGLE_PROBE_TIMEOUT_MIN_S, min(GOOGLE_PROBE_TIMEOUT_MAX_S, timeout_s))
    return bounded_ok_ttl, bounded_fail_ttl, bounded_timeout_s


def _key_fingerprint(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]


def _google_auth_cache_key(key: str, base_url: str) -> tuple[str, str]:
    return (_key_fingerprint(key), base_url)


def _auth_cache_put(cache_key: tuple[str, str], authorized: bool, ttl_s: int) -> None:
    # Callers must hold _GOOGLE_AUTH_LOCK.
    now = datetime.now(timezone.utc)
    for key in list(_GOOGLE_AUTH_CACHE.keys()):
        if _GOOGLE_AUTH_CACHE[key].expiry <= now:
            _GOOGLE_AUTH_CACHE.pop(key, None)
    _GOOGLE_AUTH_CACHE[cache_key] = _GoogleAuthProbe(authorized=authorized, expiry=now + timedelta(seconds=ttl_s))


async def _tile_cache_get(key: TileCacheKey) -> _TileCacheEntry | None:
    async with _TILE_CACHE_LOCK:
        entry = _TILE_CACHE.get(key)
        if entry is None:
            return None
        if datetime.now(timezone.utc) >= entry.expiry:
            _TILE_CACHE.pop(key, None)
            return None
        _TILE_CACHE.move_to_end(key)
        return entry


async def _tile_cache_set(
    cfg: AppConfig,
    key: TileCacheKey,
    content: bytes,
    ctype: str,
) -> None:
    ttl_s, max_entries = _tile_cache_limits(cfg)
    async with _TILE_CACHE_LOCK:
        _TILE_CACHE[key] = _TileCacheEntry(
            content=content,
            ctype=ctype,
            expiry=datetime.now(timezone.utc) + timedelta(seconds=ttl_s),
        )
        _TILE_CACHE.move_to_end(key)
        while len(_TILE_CACHE) > max_entries:
            _TILE_CACHE.popitem(last=False)


def reset_google_auth_cache() -> None:
    _GOOGLE_AUTH_CACHE.clear()


def _google_resolution_signature(key: str | None) -> str | None:
    if not key:
        return None
    return _key_fingerprint(key)


def _parse_expiry(raw: str | None) -> datetime:
    if not raw:
        return datetime.now(timezone.utc) + timedelta(hours=1)
    v = raw.strip()
    if v.endswith("Z"):
        v = v[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(v)
    except ValueError:
        return datetime.now(timezone.utc) + timedelta(hours=1)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _lock_for(map_type: str) -> asyncio.Lock:
    lock = _GOOGLE_SESSION_LOCKS.get(map_type)
    if lock is None:
        lock = asyncio.Lock()
        _GOOGLE_SESSION_LOCKS[map_type] = lock
    return lock


def _google_session_fresh(cfg: AppConfig, current: _GoogleSession | None) -> bool:
    if current is None:
        return False
    refresh_s = int(cfg.maps.google_session_refresh_buffer_seconds)
    threshold = current.expiry - timedelta(seconds=max(refresh_s, 0))
    return datetime.now(timezone.utc) < threshold
