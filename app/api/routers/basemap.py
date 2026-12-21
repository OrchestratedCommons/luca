# SPDX-License-Identifier: Apache-2.0
"""Basemap tile proxy and provider capabilities (`/api/basemap`).

Provider keys stay on the server: tiles are fetched upstream here and the credential never reaches the browser.
The helper modules `basemap_cache`, `basemap_cdse`, `basemap_planet`, `basemap_common` and `basemap_probe` hold the
parts that need no access to the upstream client; their names are re-exported from this module.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Iterable
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote_plus

import httpx
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from app.api import schemas
from app.api.deps import get_config
from app.config import AppConfig
from app.core import secretstore
from app.core.tileclassify import TILE_ERROR_HTTP, TileClass, classify_tile_response
from app.api.routers.basemap_cache import (  # re-export
    _auth_cache_put,
    _GOOGLE_AUTH_CACHE,
    _google_auth_cache_key,
    _google_probe_limits,
    _google_resolution_signature,
    _GOOGLE_SESSION_CACHE,
    _google_session_fresh,
    _GOOGLE_SESSION_LOCKS,
    _GoogleAuthProbe,
    _GoogleSession,
    _key_fingerprint,
    _lock_for,
    _parse_expiry,
    _planet_cache_limits,
    _TILE_CACHE,
    _tile_cache_get,
    _tile_cache_key,
    _tile_cache_limits,
    _TILE_CACHE_LOCK,
    _tile_cache_set,
    _TileCacheEntry,
    GOOGLE_PROBE_FAIL_TTL_MAX_S,
    GOOGLE_PROBE_FAIL_TTL_MIN_S,
    GOOGLE_PROBE_OK_TTL_MAX_S,
    GOOGLE_PROBE_OK_TTL_MIN_S,
    GOOGLE_PROBE_TIMEOUT_MAX_S,
    GOOGLE_PROBE_TIMEOUT_MIN_S,
    PLANET_CACHE_MAX_ENTRIES_MAX,
    PLANET_CACHE_MAX_ENTRIES_MIN,
    PLANET_CACHE_TTL_MAX_S,
    PLANET_CACHE_TTL_MIN_S,
    reset_google_auth_cache,
    reset_tile_cache,
    TILE_CACHE_MAX_ENTRIES_MAX,
    TILE_CACHE_MAX_ENTRIES_MIN,
    tile_cache_size,
    TILE_CACHE_TTL_MAX_S,
    TILE_CACHE_TTL_MIN_S,
    TileCacheKey,
)
from app.api.routers.basemap_cdse import (  # re-export
    _cdse_config_error,
    _cdse_discriminant,
    _cdse_listing_state,
    _cdse_misconfigured,
    _cdse_runtime_values,
    _cdse_tile_url,
    _cdse_time_param,
    _validate_cdse_dates,
    CDSE_DATE_RE,
    CDSE_INSTANCE_ID_SENTINEL,
    CDSE_TEMPLATE_FIELDS,
)
from app.api.routers.basemap_common import (  # re-export
    _clean_content_type,
    _parse_google_session,
    _upstream_error,
    _upstream_timeout,
    _validate_xyz,
    _validate_ym,
    YM_RE,
)
from app.api.routers.basemap_planet import (  # re-export
    _planet_listing_state,
    _planet_misconfigured,
    _planet_runtime_values,
    PLANET_AUTH_MODES,
    PLANET_TEMPLATE_FIELDS,
)
from app.api.routers.basemap_probe import (  # re-export
    _google_create_session_request,
    _probe_outcome_for_error,
    _probe_outcome_for_status,
)

router = APIRouter(prefix="/api/basemap", tags=["basemap"])
logger = logging.getLogger(__name__)

SATELLITE_KEY_SENTINEL = "__APIKEY__"
CDSE_REDACTED = "<redacted>"
_GOOGLE_AUTH_LOCK = asyncio.Lock()

_warned_yaml_ignored = False
_warned_satellite_yaml_ignored = False
_warned_probe_fail: set[str] = set()
_last_resolution_signature: str | None = None

_UPSTREAM_CLIENT: httpx.AsyncClient | None = None
_UPSTREAM_CLIENT_LOCK = asyncio.Lock()


def _google_api_key(cfg: AppConfig) -> str | None:
    global _warned_yaml_ignored

    yaml_key = (cfg.maps.google_maps_js_api_key or "").strip()
    if yaml_key and not _warned_yaml_ignored:
        logger.warning(
            "maps.google_maps_js_api_key is deprecated and ignored; "
            "use GOOGLE_MAPS_API_KEY env, Windows Credential Manager, or encrypted secret store"
        )
        _warned_yaml_ignored = True

    try:
        resolved_key, _username = secretstore.resolve_provider_credential("google", cfg)
    except secretstore.SecretStoreDecryptError:
        raise
    except secretstore.CredentialSourceBlocked as exc:
        # The mode allows one source and it has no value: the provider is not usable. The token is
        # logged (never a value); the tile route answers its existing "not configured" path.
        logger.error("google credential blocked token=%s; hiding provider", exc.token)
        return None
    except Exception:  # noqa: BLE001
        return None

    key = (resolved_key or "").strip()
    return key or None


def _warn_satellite_yaml_key_ignored(cfg: AppConfig) -> None:
    """A populated deprecated `maps.satellite_tiles_api_key` warns once per process (never the value), whether or not
    the rest of the satellite config is complete."""
    global _warned_satellite_yaml_ignored

    if (cfg.maps.satellite_tiles_api_key or "").strip() and not _warned_satellite_yaml_ignored:
        logger.warning(
            "maps.satellite_tiles_api_key is deprecated and ignored; "
            "use SATELLITE_TILES_API_KEY env, a Docker secret, Windows Credential Manager, or the encrypted secret store"
        )
        _warned_satellite_yaml_ignored = True


def _satellite_api_key(cfg: AppConfig) -> str | None:
    """The keyed XYZ satellite basemap's key, from the one credential chain (env
    SATELLITE_TILES_API_KEY > Docker secret > credential manager > encrypted store). The plaintext yaml key
    `maps.satellite_tiles_api_key` is deprecated and ignored as a source (warned once, the value never logged),
    exactly as `maps.google_maps_js_api_key` is for Google. An unreadable stored key hides the provider."""
    _warn_satellite_yaml_key_ignored(cfg)
    try:
        resolved_key, _username = secretstore.resolve_provider_credential("satellite", cfg)
    except secretstore.SecretStoreDecryptError:
        logger.error("satellite stored credential unreadable; hiding provider until key is repaired")
        return None
    except secretstore.CredentialSourceBlocked as exc:
        logger.error("satellite credential blocked token=%s; hiding provider", exc.token)
        return None
    except Exception:  # noqa: BLE001
        logger.error("satellite credential resolution failed; hiding provider", exc_info=True)
        return None
    return (resolved_key or "").strip() or None


def _light_api_key(cfg: AppConfig) -> str | None:
    """The `light` basemap key from the one credential chain (the deployer's own key). No yaml key field exists."""
    try:
        resolved_key, _username = secretstore.resolve_provider_credential("light", cfg)
    except secretstore.CredentialSourceBlocked as exc:
        logger.error("light credential blocked token=%s; hiding provider", exc.token)
        return None
    except Exception:  # noqa: BLE001 - an unreadable stored key hides the provider
        logger.error("light credential resolution failed; hiding provider")
        return None
    return (resolved_key or "").strip() or None


def _light_key_if_configured(cfg: AppConfig) -> str | None:
    return _light_api_key(cfg) if _provider_configured(cfg, "light") else None


def _satellite_key_if_configured(cfg: AppConfig) -> str | None:
    return _satellite_api_key(cfg) if _provider_configured(cfg, "satellite") else None


def _provider_configured(cfg: AppConfig, provider: str) -> bool:
    if provider == "osm":
        return True
    if provider == "google":
        return _google_api_key(cfg) is not None
    if provider == "satellite":
        _warn_satellite_yaml_key_ignored(cfg)
        template = (cfg.maps.satellite_tiles_url_template or "").strip()
        attr = (cfg.maps.satellite_tiles_attribution or "").strip()
        if not (template and attr and SATELLITE_KEY_SENTINEL in template):
            return False  # the key is not resolved at all for an incomplete template (no credential read)
        return _satellite_api_key(cfg) is not None
    if provider == "light":
        template = (cfg.maps.light_tiles_url_template or "").strip()
        attr = (cfg.maps.light_tiles_attribution or "").strip()
        if not (template and attr and SATELLITE_KEY_SENTINEL in template):
            return False  # no credential read for an incomplete template
        return _light_api_key(cfg) is not None
    if provider == "planet":
        configured, _reason = _planet_listing_state(cfg)
        return configured
    if provider == "cdse":
        if not cfg.maps.cdse_enabled:
            return False
        configured, _reason = _cdse_listing_state(cfg)
        return configured
    return False


def _satellite_descriptor(cfg: AppConfig) -> schemas.SatelliteBasemapConfig:
    return schemas.SatelliteBasemapConfig(
        configured=_provider_configured(cfg, "satellite"),
        tile_url=None,
        attribution=((cfg.maps.satellite_tiles_attribution or "").strip() or None),
    )


def _redact_secret_values(text: str, secrets: Iterable[str]) -> str:
    """Mask every occurrence of every secret value (by value, never by field name).

    A field-name filter fails the real case: upstream chooses its own error shape and an id
    echoed inside free text carries no field name to match on. Masking by value works there.
    """
    out = text
    for secret in secrets:
        secret = str(secret).strip()
        if secret:
            out = out.replace(secret, CDSE_REDACTED)
    return out


def _cdse_log_upstream_error(instance_id: str, url: str, status: int, body: bytes) -> None:
    """Log a CDSE upstream failure with the secret redacted before the log write.

    The instance id is redacted from both the URL (it is a path segment of the upstream
    URL) and the body (upstream echoes it verbatim in its own error bodies).
    The diagnostic content is otherwise intact: logging nothing would keep the secret out
    but destroy the diagnostic the log exists for.
    """
    try:
        body_text = body.decode("utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        body_text = ""
    redacted_url = _redact_secret_values(url, [instance_id])
    redacted_body = _redact_secret_values(body_text, [instance_id])
    logger.error(
        "cdse tile upstream failed status=%s url=%s body=%s",
        status,
        redacted_url,
        redacted_body,
    )


async def _get_upstream_client() -> httpx.AsyncClient:
    global _UPSTREAM_CLIENT
    if _UPSTREAM_CLIENT is not None:
        return _UPSTREAM_CLIENT

    async with _UPSTREAM_CLIENT_LOCK:
        if _UPSTREAM_CLIENT is None:
            # The process's first httpx client is slow to build on a drvfs-served venv (~450-650 ms: the transport
            # stack's first imports plus loading the CA bundle into an SSL context). That part runs in the
            # threadpool; the AsyncClient itself is still built here, on the loop.
            ssl_context = await run_in_threadpool(_upstream_client_prerequisites)
            _UPSTREAM_CLIENT = httpx.AsyncClient(verify=ssl_context)
        return _UPSTREAM_CLIENT


def _upstream_client_prerequisites():
    ssl_context = httpx.create_ssl_context()  # the same defaults AsyncClient() uses (verify=True, trust_env=True)
    httpx.Client(verify=ssl_context).close()  # a throwaway sync client: the first construction's imports
    return ssl_context


async def _request_upstream(
    client: httpx.AsyncClient,
    provider: str,
    method: str,
    url: str,
    cfg: AppConfig,
    **kwargs: Any,
) -> httpx.Response:
    timeout = kwargs.pop("timeout", _upstream_timeout(cfg))
    # Secret-bearing providers (CDSE) pass the resolved credential value via `redact_secrets`.
    # When httpx raises (e.g. ConnectTimeout) the exception carries the fully-substituted URL
    # on its `.request` (and reprs commonly embed it), so the URL is redacted before the log
    # write on the exception branch. The non-raising (HTTP-error) branch is handled by the
    # caller's `_cdse_log_upstream_error`, which already redacts.
    redact_secrets = kwargs.pop("redact_secrets", None)
    try:
        return await client.request(method, url, timeout=timeout, **kwargs)
    except httpx.RequestError as exc:
        if redact_secrets:
            logger.error(
                "%s tile upstream request raised %s (url=%s)",
                provider,
                type(exc).__name__,
                _redact_secret_values(url, redact_secrets),
            )
        error = _upstream_error(provider, 503)
        raise error from exc


async def _google_key_authorized(client: httpx.AsyncClient, cfg: AppConfig, key: str) -> bool:
    ok_ttl, fail_ttl, probe_timeout = _google_probe_limits(cfg)
    base = (cfg.maps.google_tile_base_url or "https://tile.googleapis.com/v1").rstrip("/")
    cache_key = _google_auth_cache_key(key, base)
    fingerprint = _key_fingerprint(key)

    cached = _GOOGLE_AUTH_CACHE.get(cache_key)
    now = datetime.now(timezone.utc)
    if cached is not None and cached.expiry > now:
        return cached.authorized

    map_type = (cfg.maps.google_create_session_map_type or "satellite").strip() or "satellite"

    async with _GOOGLE_AUTH_LOCK:
        cached = _GOOGLE_AUTH_CACHE.get(cache_key)
        now = datetime.now(timezone.utc)
        if cached is not None and cached.expiry > now:
            return cached.authorized

        try:
            payload: dict[str, Any] = {
                "mapType": map_type,
                "language": "en-US",
                "region": "US",
            }
            url = f"{base}/createSession?key={quote_plus(key)}"
            resp = await _request_upstream(
                client,
                "google",
                "POST",
                url,
                cfg,
                json=payload,
                timeout=probe_timeout,
            )

            if resp.status_code < 200 or resp.status_code >= 300:
                if resp.status_code in {400, 401, 403}:
                    if fingerprint not in _warned_probe_fail:
                        logger.warning(
                            "Google createSession probe rejected key; hiding provider "
                            "(fingerprint=%s status=%s)",
                            fingerprint,
                            resp.status_code,
                        )
                        _warned_probe_fail.add(fingerprint)
                    _auth_cache_put(cache_key, False, fail_ttl)
                    return False
                _auth_cache_put(cache_key, True, fail_ttl)
                return True

            session = _parse_google_session(resp)
            _GOOGLE_SESSION_CACHE[map_type] = session
            _warned_probe_fail.discard(fingerprint)
            _auth_cache_put(cache_key, True, ok_ttl)
            return True
        except HTTPException:
            _auth_cache_put(cache_key, True, fail_ttl)
            return True


async def _mint_google_session(client: httpx.AsyncClient, cfg: AppConfig, key: str, map_type: str) -> _GoogleSession:
    base = (cfg.maps.google_tile_base_url or "https://tile.googleapis.com/v1").rstrip("/")
    url = f"{base}/createSession?key={quote_plus(key)}"
    payload: dict[str, Any] = {
        "mapType": map_type,
        "language": "en-US",
        "region": "US",
    }
    resp = await _request_upstream(client, "google", "POST", url, cfg, json=payload)
    if resp.status_code < 200 or resp.status_code >= 300:
        if resp.status_code in {400, 401, 403}:
            _, fail_ttl, _probe_timeout = _google_probe_limits(cfg)
            async with _GOOGLE_AUTH_LOCK:
                _auth_cache_put(_google_auth_cache_key(key, base), False, fail_ttl)
        raise _upstream_error("google", resp.status_code)

    minted = _parse_google_session(resp)
    _GOOGLE_SESSION_CACHE[map_type] = minted
    return minted


async def _get_google_session(client: httpx.AsyncClient, cfg: AppConfig, key: str, map_type: str, *, force: bool = False) -> _GoogleSession:
    if not force:
        cached = _GOOGLE_SESSION_CACHE.get(map_type)
        if _google_session_fresh(cfg, cached):
            return cached

    lock = _lock_for(map_type)
    async with lock:
        if not force:
            cached = _GOOGLE_SESSION_CACHE.get(map_type)
            if _google_session_fresh(cfg, cached):
                return cached
        return await _mint_google_session(client, cfg, key, map_type)


async def _fetch_upstream_tile(
    client: httpx.AsyncClient,
    provider: str,
    url: str,
    cfg: AppConfig,
    redact_secrets: Iterable[str] | None = None,
) -> httpx.Response:
    extra = {"redact_secrets": list(redact_secrets)} if redact_secrets else {}
    resp = await _request_upstream(client, provider, "GET", url, cfg, **extra)
    if resp.status_code < 200 or resp.status_code >= 300:
        raise _upstream_error(provider, resp.status_code)
    return resp


def _render_upstream_tile(resp: httpx.Response) -> Response:
    return Response(content=resp.content, media_type=_clean_content_type(resp), status_code=200)


async def _probe_google_leg(client: httpx.AsyncClient, cfg: AppConfig, key: str) -> str:
    # A read of the upstream: touches no auth lock or cache. A transport fault raises the
    # UPSTREAM_ERROR HTTPException from _request_upstream (classified by
    # _probe_outcome_for_error); a status is classified by _probe_outcome_for_status like the
    # planet and cdse legs, so 400/404/429/5xx is `unreachable`, never a quiet `ok`.
    #
    # Deliberately not `_google_key_authorized`: that helper answers the tile proxy's
    # "keep the provider visible?" question (a non-401/403 status and a transport fault both
    # read as True, under _GOOGLE_AUTH_LOCK), the wrong vocabulary for a credential probe.
    url, payload = _google_create_session_request(cfg, key)
    resp = await _request_upstream(
        client,
        "google",
        "POST",
        url,
        cfg,
        json=payload,
        timeout=cfg.security.probe_timeout_s,
        redact_secrets=[key],  # the key travels in the query string: redact the raising path too
    )
    return _probe_outcome_for_status(resp.status_code)


def _planet_last_published_month(now: datetime) -> str:
    """The newest monthly mosaic Planet has published: the month BEFORE ``now``.

    A monthly mosaic is published only after its month ends, so the current month always answers
    404, which the probe would report as an unreachable provider for every valid key.
    """
    year, month = (now.year, now.month - 1) if now.month > 1 else (now.year - 1, 12)
    return f"{year:04d}-{month:02d}"


async def _probe_planet_leg(client: httpx.AsyncClient, cfg: AppConfig, key: str, username: str | None) -> str:
    auth_mode, base_url, template, _upstream_bound_s, mosaic = _planet_runtime_values(
        cfg, _planet_last_published_month(datetime.now(timezone.utc))
    )
    url = template.format(base=base_url, mosaic=mosaic, z=0, x=0, y=0)
    auth = (key, "") if auth_mode == "apikey_user" else (username or "", key)
    resp = await _request_upstream(
        client, "planet", "GET", url, cfg, auth=auth, timeout=cfg.security.probe_timeout_s
    )
    return _probe_outcome_for_status(resp.status_code)


async def _probe_cdse_leg(client: httpx.AsyncClient, cfg: AppConfig, instance_id: str) -> str:
    today = datetime.now(timezone.utc).date().isoformat()
    start, end = _validate_cdse_dates(today, cfg)
    url = _cdse_tile_url(cfg, instance_id, 0, 0, 0, start, end)
    resp = await _request_upstream(
        client,
        "cdse",
        "GET",
        url,
        cfg,
        timeout=cfg.security.probe_timeout_s,
        redact_secrets=[instance_id],  # covers the raising path
    )
    if resp.status_code < 200 or resp.status_code >= 300:
        _cdse_log_upstream_error(instance_id, url, resp.status_code, resp.content)
    return _probe_outcome_for_status(resp.status_code)


async def probe_basemap_credential(
    provider: str,
    cfg: AppConfig,
    *,
    api_key: str,
    username: str | None,
) -> str:
    """The outcome token for one basemap provider credential. Persists nothing.

    Each leg asks the upstream the same question the tile proxy asks and classifies the answer
    into a closed set of outcome tokens; no leg reads or writes a shared cache, and the
    credential value is never logged (only `_key_fingerprint` may be).

    Bounded by ``cfg.security.probe_timeout_s``, the configured bound (from the cached
    config: a change to config.yaml needs a restart), never a literal.
    A deadline that expires is ``timed_out``, a transport fault is ``unreachable``, a rejected credential is ``unauthorized``.

    A CDSE provider that is TURNED OFF in this server's configuration answers ``disabled`` before any leg is built:
    that is a statement about the config, not about the credential the user typed, and calling it ``misconfigured``
    sent the user hunting a broken server instead of the one-line switch (maps.cdse_enabled) that is the real cause.
    """
    if provider == "cdse" and not cfg.maps.cdse_enabled:
        return "disabled"

    client = await _get_upstream_client()
    if provider == "google":
        leg = _probe_google_leg(client, cfg, api_key)
    elif provider == "planet":
        leg = _probe_planet_leg(client, cfg, api_key, username)
    elif provider == "cdse":
        leg = _probe_cdse_leg(client, cfg, api_key)
    else:
        raise HTTPException(status_code=404, detail="unknown provider")

    try:
        return await asyncio.wait_for(leg, cfg.security.probe_timeout_s)
    except asyncio.TimeoutError:  # the deadline is cfg.security.probe_timeout_s
        return "timed_out"
    except HTTPException as exc:
        return _probe_outcome_for_error(exc)


@router.get("/capabilities", response_model=schemas.BasemapCapabilitiesResponse)
async def basemap_capabilities(cfg: AppConfig = Depends(get_config)) -> schemas.BasemapCapabilitiesResponse:
    global _last_resolution_signature

    # Every credential resolution (secret-store file + decrypt, or a credential-manager subprocess of ~1 s)
    # runs in the threadpool, never on the event loop.
    google_key = await run_in_threadpool(_google_api_key, cfg)
    signature = _google_resolution_signature(google_key)
    if _last_resolution_signature is None:
        _last_resolution_signature = signature
    elif signature != _last_resolution_signature:
        reset_google_auth_cache()
        _last_resolution_signature = signature

    google_configured = google_key is not None
    google_reason: str | None = None

    if google_configured and cfg.maps.google_auth_probe_enabled and google_key is not None:
        client = await _get_upstream_client()
        if not await _google_key_authorized(client, cfg, google_key):
            google_configured = False
            google_reason = "key_invalid"

    planet_configured, planet_reason = await run_in_threadpool(_planet_listing_state, cfg)
    satellite_configured = await run_in_threadpool(_provider_configured, cfg, "satellite")
    satellite_reason = None if satellite_configured else "unconfigured"
    light_configured = await run_in_threadpool(_provider_configured, cfg, "light")

    per_provider = cfg.maps.basemap_provider_max_zoom or {}
    global_max = int(cfg.maps.basemap_max_zoom)

    def _max_native(tile_provider: str) -> int:
        return int(per_provider.get(tile_provider, global_max))

    cdse_configured = False
    cdse_disabled_reason: str | None = "disabled" if not cfg.maps.cdse_enabled else None
    if cfg.maps.cdse_enabled:
        try:
            cdse_configured = await run_in_threadpool(_provider_configured, cfg, "cdse")
            if not cdse_configured:
                # Enabled but the credential does not currently resolve: a clean
                # unconfigured row, never an error.
                _configured, cdse_reason = await run_in_threadpool(_cdse_listing_state, cfg)
                cdse_disabled_reason = cdse_reason or "unconfigured"
        except Exception as exc:  # noqa: BLE001 - containment: degrade cdse row only
            cdse_configured = False
            cdse_disabled_reason = "misconfigured"
            logger.error("CDSE provider degraded in capabilities: %s", type(exc).__name__, exc_info=True)

    providers = [
        schemas.BasemapProviderCapability(
            id="osm",
            label="OpenStreetMap",
            auth="keyless",
            temporal=False,
            scope="all",
            configured=True,
            max_native_zoom=_max_native("osm"),
        ),
        schemas.BasemapProviderCapability(
            id="satellite",
            label="Satellite",
            auth="key",
            temporal=False,
            scope="all",
            configured=satellite_configured,
            disabled_reason=satellite_reason,
            max_native_zoom=_max_native("satellite"),
        ),
        schemas.BasemapProviderCapability(
            id="google",
            label="Google",
            auth="key",
            temporal=False,
            scope="all",
            configured=google_configured,
            disabled_reason=google_reason,
            max_native_zoom=_max_native("google"),
        ),
        schemas.BasemapProviderCapability(
            id="google-satellite",
            label="Google Satellite",
            auth="key",
            temporal=False,
            scope="all",
            configured=google_configured,
            disabled_reason=google_reason,
            max_native_zoom=_max_native("google"),   # proxies google tile-path → google key
        ),
        schemas.BasemapProviderCapability(
            id="planet",
            label="Planet",
            auth="key+user",
            temporal=True,
            scope="single-location",
            configured=planet_configured,
            disabled_reason=planet_reason,
            max_native_zoom=_max_native("planet"),
        ),
        schemas.BasemapProviderCapability(
            id="cdse",
            label="Sentinel-2 (Copernicus Data Space)",
            auth="key",
            temporal=True,
            scope="all",
            configured=cdse_configured,
            disabled_reason=cdse_disabled_reason,
            max_native_zoom=_max_native("cdse"),
            temporal_granularity="day",
            temporal_values=None,
            attribution=((cfg.maps.cdse_tiles_attribution or "").strip() or None) if cfg.maps.cdse_enabled else None,
            # The client reads its input floor from here rather than hardcoding it.
            temporal_min_date=str(cfg.maps.cdse_min_date).strip() or None,
        ),
        schemas.BasemapProviderCapability(
            id="light",
            label="Light",
            auth="key",
            temporal=False,
            scope="all",
            configured=light_configured,
            disabled_reason=None if light_configured else "unconfigured",
            max_native_zoom=_max_native("light"),
            attribution=(cfg.maps.light_tiles_attribution or "").strip() or None,
        ),
    ]
    return schemas.BasemapCapabilitiesResponse(providers=providers,
                                               satellite=await run_in_threadpool(_satellite_descriptor, cfg))


@router.get("/{provider}/tiles/{z}/{x}/{y}")
async def basemap_tile(
    provider: str,
    z: int,
    x: int,
    y: int,
    ym: str | None = None,
    year: str | None = None,
    dates: str | None = None,
    map_type: str | None = None,
    cfg: AppConfig = Depends(get_config),
) -> Response:
    provider = provider.strip().lower()
    _validate_ym(ym)
    _validate_xyz(cfg, z, x, y, provider=provider)

    client = await _get_upstream_client()

    if provider == "planet":
        try:
            api_key, username = await run_in_threadpool(secretstore.resolve_provider_credential, "planet", cfg)
        except secretstore.CredentialSourceBlocked as exc:
            logger.warning("planet credential blocked token=%s", exc.token)
            raise HTTPException(
                status_code=503, detail={"code": "UNCONFIGURED", "message": "planet not configured"}
            ) from exc
        if not api_key:
            raise HTTPException(status_code=503, detail={"code": "UNCONFIGURED", "message": "planet not configured"})
        if not ym:
            raise HTTPException(status_code=400, detail={"code": "INVALID_YM", "message": "ym is required for planet"})

        auth_mode, base_url, template, timeout_s, mosaic = _planet_runtime_values(cfg, ym)
        cache_key = _tile_cache_key(
            "planet",
            z=z,
            x=x,
            y=y,
            discriminant=ym,
            mosaic=mosaic,
            base_url=base_url,
            template=template,
        )
        cached = await _tile_cache_get(cache_key)
        if cached is not None:
            return Response(content=cached.content, media_type=cached.ctype, status_code=200)

        try:
            url = template.format(base=base_url, mosaic=mosaic, z=z, x=x, y=y)
        except (KeyError, IndexError, ValueError) as exc:
            raise _planet_misconfigured("planet_tile_path_template is invalid") from exc

        auth = (api_key, "") if auth_mode == "apikey_user" else (username or "", api_key)
        upstream = await _request_upstream(client, "planet", "GET", url, cfg, auth=auth, timeout=timeout_s)
        if upstream.status_code == 404:
            raise HTTPException(status_code=404, detail={"code": "MOSAIC_NOT_FOUND", "message": "no planet mosaic for that period"})
        if upstream.status_code < 200 or upstream.status_code >= 300:
            raise _upstream_error("planet", upstream.status_code)

        ctype = _clean_content_type(upstream)
        await _tile_cache_set(cfg, cache_key, upstream.content, ctype)
        return Response(content=upstream.content, media_type=ctype, status_code=200)

    if provider == "cdse":
        if not cfg.maps.cdse_enabled:
            raise HTTPException(status_code=503, detail={"code": "UNCONFIGURED", "message": "cdse not configured"})

        # Resolve the credential via the configured ref. The instance id is a live secret
        # and must never reach the client: any fault here is sanitized, and upstream error
        # bodies are redacted before the log write and never surfaced.
        ref = (cfg.maps.cdse_credential_ref or "").strip()
        try:
            instance_id, _username = await run_in_threadpool(secretstore.resolve_provider_credential, ref, cfg)
        except secretstore.SecretStoreDecryptError as exc:
            raise _cdse_config_error(exc, context="cdse credential") from exc
        except secretstore.CredentialSourceBlocked as exc:
            raise _cdse_config_error(exc, context="cdse credential") from exc
        except KeyError as exc:
            raise _cdse_misconfigured("cdse_credential_ref names an unregistered credential key") from exc
        if not (instance_id or "").strip():
            raise HTTPException(status_code=503, detail={"code": "UNCONFIGURED", "message": "cdse not configured"})

        try:
            start, end = _validate_cdse_dates(dates, cfg)
            values = _cdse_runtime_values(cfg)
        except Exception as exc:  # noqa: BLE001 - HTTPException passes through, other config faults sanitized
            raise _cdse_config_error(exc, context="cdse provider configuration") from exc

        discriminant = _cdse_discriminant(cfg, start, end)
        cache_key = _tile_cache_key(
            "cdse",
            z=z,
            x=x,
            y=y,
            discriminant=discriminant,
            mosaic="",
            base_url="",
            template=values["template"],
        )
        cached = await _tile_cache_get(cache_key)
        if cached is not None:
            return Response(content=cached.content, media_type=cached.ctype, status_code=200)

        url = _cdse_tile_url(cfg, instance_id, z, y, x, start, end)
        upstream = await _request_upstream(
            client,
            "cdse",
            "GET",
            url,
            cfg,
            timeout=values["timeout_s"],
            redact_secrets=[instance_id],  # covers the raising path
        )
        if upstream.status_code < 200 or upstream.status_code >= 300:
            _cdse_log_upstream_error(instance_id, url, upstream.status_code, upstream.content)
            raise _upstream_error("cdse", upstream.status_code)

        ctype = _clean_content_type(upstream)
        tile_class = classify_tile_response(
            upstream.status_code,
            ctype,
            upstream.content,
            no_coverage_predicate=None,  # CDSE's blank-tile signal is not yet probed
        )
        if tile_class == TileClass.IMAGERY:
            await _tile_cache_set(cfg, cache_key, upstream.content, ctype)
            return Response(content=upstream.content, media_type=ctype, status_code=200)

        status_code, error_code = TILE_ERROR_HTTP[tile_class]
        raise HTTPException(
            status_code=status_code,
            detail={"code": error_code, "message": f"cdse tile classified as {tile_class.value.lower()}"},
        )

    if provider == "osm":
        subdomains = (cfg.maps.osm_subdomains or "abc").strip() or "abc"
        idx = (x + y) % len(subdomains)
        s = subdomains[idx]
        template = cfg.maps.osm_tiles_url_template
        url = (
            template.replace("{s}", s)
            .replace("{z}", str(z))
            .replace("{x}", str(x))
            .replace("{y}", str(y))
        )
        upstream = await _fetch_upstream_tile(client, "osm", url, cfg)
        return _render_upstream_tile(upstream)

    if provider == "satellite":
        template = (cfg.maps.satellite_tiles_url_template or "").strip()
        key = await run_in_threadpool(_satellite_key_if_configured, cfg)
        if not key:
            raise HTTPException(status_code=503, detail={"code": "UNCONFIGURED", "message": "satellite not configured"})
        url = (
            template.replace(SATELLITE_KEY_SENTINEL, key)
            .replace("{z}", str(z))
            .replace("{x}", str(x))
            .replace("{y}", str(y))
        )
        upstream = await _fetch_upstream_tile(client, "satellite", url, cfg)
        return _render_upstream_tile(upstream)

    if provider == "light":
        template = (cfg.maps.light_tiles_url_template or "").strip()
        key = await run_in_threadpool(_light_key_if_configured, cfg)
        if not key:
            raise HTTPException(status_code=503, detail={"code": "UNCONFIGURED", "message": "light not configured"})
        subdomains = (cfg.maps.light_subdomains or "abcd").strip() or "abcd"
        url = (
            template.replace("{s}", subdomains[(x + y) % len(subdomains)])
            .replace(SATELLITE_KEY_SENTINEL, key)
            .replace("{z}", str(z))
            .replace("{x}", str(x))
            .replace("{y}", str(y))
        )
        upstream = await _fetch_upstream_tile(client, "light", url, cfg, redact_secrets=[key])
        return _render_upstream_tile(upstream)

    if provider == "google":
        key = await run_in_threadpool(_google_api_key, cfg)
        if not key:
            raise HTTPException(status_code=503, detail={"code": "UNCONFIGURED", "message": "google not configured"})

        requested_map_type = (map_type or "").strip().lower()
        if requested_map_type and requested_map_type not in {"roadmap", "satellite"}:
            raise HTTPException(
                status_code=400,
                detail={"code": "INVALID_MAP_TYPE", "message": "map_type must be roadmap or satellite"},
            )
        map_type = requested_map_type or (cfg.maps.google_create_session_map_type or "satellite").strip() or "satellite"
        base = (cfg.maps.google_tile_base_url or "https://tile.googleapis.com/v1").rstrip("/")

        session = await _get_google_session(client, cfg, key, map_type)
        tile_url = (
            f"{base}/2dtiles/{z}/{x}/{y}"
            f"?session={quote_plus(session.token)}&key={quote_plus(key)}"
        )
        first = await _request_upstream(client, "google", "GET", tile_url, cfg)
        if first.status_code == 403:
            session = await _get_google_session(client, cfg, key, map_type, force=True)
            tile_url = (
                f"{base}/2dtiles/{z}/{x}/{y}"
                f"?session={quote_plus(session.token)}&key={quote_plus(key)}"
            )
            second = await _request_upstream(client, "google", "GET", tile_url, cfg)
            if second.status_code == 403:
                _, fail_ttl, _probe_timeout = _google_probe_limits(cfg)
                async with _GOOGLE_AUTH_LOCK:
                    _auth_cache_put(_google_auth_cache_key(key, base), False, fail_ttl)
            if second.status_code < 200 or second.status_code >= 300:
                raise _upstream_error("google", second.status_code)
            return _render_upstream_tile(second)
        if first.status_code < 200 or first.status_code >= 300:
            raise _upstream_error("google", first.status_code)
        return _render_upstream_tile(first)

    raise HTTPException(status_code=404, detail={"code": "UNKNOWN_PROVIDER", "message": "unknown basemap provider"})
