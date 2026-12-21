# SPDX-License-Identifier: Apache-2.0
"""Copernicus Data Space (CDSE) config checks, date validation and tile-URL building for the basemap proxy."""

from __future__ import annotations

import logging
import re
from datetime import date, datetime, timezone
from string import Formatter
from typing import Any
from urllib.parse import quote_plus

from fastapi import HTTPException

from app.config import AppConfig
from app.core import secretstore

logger = logging.getLogger("app.api.routers.basemap")  # one logger name for the whole basemap router


CDSE_INSTANCE_ID_SENTINEL = "__INSTANCE_ID__"
CDSE_TEMPLATE_FIELDS = {"z", "y", "x"}
CDSE_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _cdse_misconfigured(message: str) -> HTTPException:
    return HTTPException(status_code=500, detail={"code": "CDSE_MISCONFIGURED", "message": message})


def _cdse_config_error(exc: Exception, *, context: str) -> HTTPException:
    """Sanitize a CDSE config fault for the client.

    Never echoes `str(exc)`: an exception message is a conceivable secret carrier. The
    client gets a stable code + the kind of thing that is wrong; diagnostic detail goes to
    the server log (where it was always useful and is not a disclosure).
    """
    if isinstance(exc, HTTPException):
        return exc
    logger.error("CDSE provider configuration fault in %s (%s)", context, type(exc).__name__, exc_info=True)
    return _cdse_misconfigured(f"{context}: {type(exc).__name__}")


def _cdse_listing_state(cfg: AppConfig) -> tuple[bool, str | None]:
    """Whether the CDSE credential currently resolves.

    The configured ref is the only key passed to secretstore: the literal provider name is
    the config default for that ref, never an alternative resolution path.
    """
    ref = (cfg.maps.cdse_credential_ref or "").strip()
    try:
        api_key, _username = secretstore.resolve_provider_credential(ref, cfg)
        return (bool((api_key or "").strip()), None)
    except secretstore.SecretStoreDecryptError:
        logger.error("CDSE stored credential unreadable; hiding provider until key is repaired")
        return (False, "key_unreadable")
    except secretstore.CredentialSourceBlocked as exc:
        # The credential is blocked: the provider is not usable, and the refusal token names why.
        logger.warning("CDSE credential blocked token=%s; hiding provider", exc.token)
        return (False, exc.token)
    except KeyError:
        # Unregistered ref: config validation should have refused it. The runtime refusal
        # names the ref, never a resolved value.
        logger.error("CDSE credential ref %r is not a registered store key", ref)
        return (False, "credential_ref_unregistered")
    except Exception:  # noqa: BLE001 - containment: never fail whole capabilities for a cdse row fault
        logger.error("CDSE credential resolution failed; hiding provider", exc_info=True)
        return (False, None)


def _validate_cdse_dates(dates: str | None, cfg: AppConfig) -> tuple[str, str]:
    """Validate the `dates` query parameter and return the closed range (start, end).

    Grammar (accepted on `dates`, and nothing else): `YYYY-MM-DD` (one day) or
    `YYYY-MM-DD/YYYY-MM-DD` (a closed range). Refused: bare `YYYY` / `YYYY-MM` (those are
    `year`'s and `ym`'s spellings), any time-of-day or offset token, open-ended `d/` / `/d`.
    A single date is normalised immediately to the closed range `[d, d]` so exactly one shape
    reaches validation, the URL builder and the cache discriminant.

    An absent date is an explicit refusal, never a silent default.
    """
    if dates is None or not str(dates).strip():
        raise HTTPException(status_code=400, detail={"code": "INVALID_DATES", "message": "dates is required for cdse"})
    raw = str(dates).strip()

    parts = raw.split("/")
    if len(parts) == 1:
        start = end = parts[0]
    elif len(parts) == 2:
        start, end = parts
    else:
        raise HTTPException(status_code=400, detail={"code": "INVALID_DATES", "message": "dates must be YYYY-MM-DD or YYYY-MM-DD/YYYY-MM-DD"})

    if not (CDSE_DATE_RE.match(start) and CDSE_DATE_RE.match(end)):
        raise HTTPException(status_code=400, detail={"code": "INVALID_DATES", "message": "dates must be YYYY-MM-DD or YYYY-MM-DD/YYYY-MM-DD"})

    try:
        d_start = date.fromisoformat(start)
        d_end = date.fromisoformat(end)
    except ValueError:
        raise HTTPException(status_code=400, detail={"code": "INVALID_DATES", "message": "dates must be valid calendar dates"}) from None

    if d_start > d_end:
        raise HTTPException(status_code=400, detail={"code": "INVALID_DATES", "message": "dates start must be <= end"})

    # Plausibility. The checks above only establish that the date is well-formed, not that it is
    # possible: the upstream serves a perfectly plausible image for an impossible date such as
    # 1066-10-14, so a 200 with an image body is not a refusal. A quiet wrong answer on a surface
    # people read dates off is worse than an error, so the window is closed at both ends and both
    # ends are real: nothing exists before first light, and nothing exists after today.
    # `cdse_min_date` is guaranteed parseable by `MapsConfig._check_cdse_min_date` at config load.
    min_date = date.fromisoformat(str(cfg.maps.cdse_min_date))
    today_utc = datetime.now(timezone.utc).date()
    if d_start < min_date or d_end > today_utc:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "IMPLAUSIBLE_DATES",
                "message": (
                    f"dates must fall within {min_date.isoformat()} (Sentinel-2A first light) "
                    f"and {today_utc.isoformat()} (today, UTC); got {start}/{end}"
                ),
            },
        )

    span_days = (d_end - d_start).days + 1
    max_span = int(cfg.maps.cdse_max_date_span_days)
    if span_days > max_span:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "DATE_SPAN_TOO_LARGE",
                "message": f"dates range of {span_days} days exceeds cdse_max_date_span_days ({max_span})",
            },
        )

    return start, end


def _cdse_time_param(start: str, end: str) -> str:
    """The upstream TIME value: both bounds inclusive, Z-qualified, date-only token expanded to UTC.

    The upstream interprets `TIME=2016-07-15/2016-07-15` as
    `2016-07-15T00:00:00Z/2016-07-15T23:59:59Z` — start inclusive, end inclusive.
    """
    return f"{start}T00:00:00Z/{end}T23:59:59Z"


def _cdse_discriminant(cfg: AppConfig, start: str, end: str) -> str:
    """The cache discriminant for a CDSE tile.

    The temporal value enters the cache key only through `discriminant`, and the
    compositing controls (PRIORITY, MAXCC) — plus layer / tile matrix set, which also shape
    the image — are part of tile identity and ride here too. Omitting any of them would
    serve the first-fetched variant forever, with a correct-looking 200.
    """
    layer = (cfg.maps.cdse_layer or "").strip()
    tile_matrix_set = (cfg.maps.cdse_tile_matrix_set or "").strip()
    priority = (cfg.maps.cdse_priority or "").strip()
    maxcc = float(cfg.maps.cdse_max_cloud_cover_pct)
    return f"{start}/{end}|{layer}|{tile_matrix_set}|{priority}|{maxcc}"


def _cdse_runtime_values(cfg: AppConfig) -> dict[str, Any]:
    """Read and validate the CDSE runtime config (a second check on top of the startup validator).

    Config may be mutated after load (tests do this), so the tile path re-checks the same
    invariants and routes any fault through the sanitized misconfiguration path.
    """
    template = (cfg.maps.cdse_tiles_url_template or "").strip()
    if not template:
        raise _cdse_misconfigured("cdse_tiles_url_template must be non-empty")

    names: list[str] = []
    try:
        for _literal, field_name, _format_spec, _conversion in Formatter().parse(template):
            if field_name is None:
                continue
            names.append(field_name)
    except ValueError as exc:
        raise _cdse_misconfigured("cdse_tiles_url_template is invalid") from exc
    if set(names) != CDSE_TEMPLATE_FIELDS:
        raise _cdse_misconfigured("cdse_tiles_url_template must include {z},{y},{x} and no other placeholders")
    tile_order = tuple(name for name in names if name in {"z", "y", "x"})
    if tile_order != ("z", "y", "x"):
        raise _cdse_misconfigured("cdse_tiles_url_template tile placeholders must be in order (z, y, x)")

    layer = (cfg.maps.cdse_layer or "").strip()
    tile_matrix_set = (cfg.maps.cdse_tile_matrix_set or "").strip()
    priority = (cfg.maps.cdse_priority or "").strip()
    if not layer or not tile_matrix_set:
        raise _cdse_misconfigured("cdse_layer and cdse_tile_matrix_set must be non-empty")
    try:
        timeout_s = float(cfg.maps.cdse_upstream_timeout_s)
    except (TypeError, ValueError) as exc:
        raise _cdse_misconfigured("cdse_upstream_timeout_s must be a number") from exc
    if timeout_s <= 0:
        raise _cdse_misconfigured("cdse_upstream_timeout_s must be > 0")
    try:
        maxcc = float(cfg.maps.cdse_max_cloud_cover_pct)
    except (TypeError, ValueError) as exc:
        raise _cdse_misconfigured("cdse_max_cloud_cover_pct must be a number") from exc

    return {
        "template": template,
        "layer": layer,
        "tile_matrix_set": tile_matrix_set,
        "priority": priority,
        "max_cloud_cover_pct": maxcc,
        "timeout_s": timeout_s,
    }


def _cdse_tile_url(cfg: AppConfig, instance_id: str, z: int, y: int, x: int, start: str, end: str) -> str:
    """Build the upstream CDSE tile URL (server-side; the instance id never reaches the client).

    Substitutes the `__INSTANCE_ID__` sentinel with the resolved credential and the
    `{z}/{y}/{x}` coords, then appends the WMTS layer / tile-matrix-set / compositing / TIME
    query parameters. Sentinel substitution is `.replace()` (never `.format()`, which would
    collide with `{z}/{y}/{x}`), as for the satellite `__APIKEY__` sentinel.
    """
    values = _cdse_runtime_values(cfg)
    base = values["template"].format(
        z=z, y=y, x=x
    ).replace(CDSE_INSTANCE_ID_SENTINEL, instance_id)
    sep = "&" if "?" in base else "?"
    query = (
        f"LAYER={quote_plus(values['layer'])}"
        f"&TILEMATRIXSET={quote_plus(values['tile_matrix_set'])}"
        f"&PRIORITY={quote_plus(values['priority'])}"
        f"&MAXCC={quote_plus(str(values['max_cloud_cover_pct']))}"
        f"&TIME={quote_plus(_cdse_time_param(start, end))}"
        # SHOWLOGO suppresses the watermark Sentinel Hub otherwise burns into every tile.
        # Resolved from config at call time, never a literal.
        f"&SHOWLOGO={'true' if cfg.maps.cdse_show_logo else 'false'}"
    )
    return f"{base}{sep}{query}"
