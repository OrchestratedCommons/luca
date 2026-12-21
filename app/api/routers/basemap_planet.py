# SPDX-License-Identifier: Apache-2.0
"""Planet basemap config checks and listing state for the basemap proxy."""

from __future__ import annotations

import logging
from string import Formatter

from fastapi import HTTPException

from app.config import AppConfig
from app.core import secretstore

logger = logging.getLogger("app.api.routers.basemap")  # one logger name for the whole basemap router


PLANET_AUTH_MODES = {"apikey_user", "user_apikey"}
PLANET_TEMPLATE_FIELDS = {"base", "mosaic", "z", "x", "y"}


def _planet_misconfigured(message: str) -> HTTPException:
    return HTTPException(status_code=500, detail={"code": "PLANET_MISCONFIGURED", "message": message})


def _planet_listing_state(cfg: AppConfig) -> tuple[bool, str | None]:
    try:
        api_key, _username = secretstore.resolve_provider_credential("planet", cfg)
        return (bool((api_key or "").strip()), None)
    except secretstore.SecretStoreDecryptError:
        logger.error("Planet stored credential unreadable; hiding provider until key is repaired")
        return (False, "key_unreadable")
    except secretstore.CredentialSourceBlocked as exc:
        # The credential is blocked: the provider is not usable, and the refusal token names why.
        logger.warning("Planet credential blocked token=%s; hiding provider", exc.token)
        return (False, exc.token)
    except Exception:
        logger.error("Planet credential resolution failed; hiding provider", exc_info=True)
        return (False, None)


def _planet_runtime_values(cfg: AppConfig, ym: str) -> tuple[str, str, str, float, str]:
    auth_mode = (cfg.maps.planet_auth_mode or "").strip().lower()
    if auth_mode not in PLANET_AUTH_MODES:
        raise _planet_misconfigured("planet_auth_mode must be one of apikey_user,user_apikey")

    mosaic_series = (cfg.maps.planet_mosaic_series or "").strip()
    if not mosaic_series:
        raise _planet_misconfigured("planet_mosaic_series must be non-empty")

    base_url = (cfg.maps.planet_basemap_base_url or "").strip().rstrip("/")
    if not base_url:
        raise _planet_misconfigured("planet_basemap_base_url must be non-empty")

    template = (cfg.maps.planet_tile_path_template or "").strip()
    if not template:
        raise _planet_misconfigured("planet_tile_path_template must be non-empty")

    placeholders: set[str] = set()
    try:
        for _literal_text, field_name, _format_spec, _conversion in Formatter().parse(template):
            if field_name is None:
                continue
            if field_name == "":
                raise _planet_misconfigured("planet_tile_path_template cannot use positional placeholders")
            if field_name not in PLANET_TEMPLATE_FIELDS:
                raise _planet_misconfigured("planet_tile_path_template has unknown placeholders")
            placeholders.add(field_name)
    except ValueError as exc:
        raise _planet_misconfigured("planet_tile_path_template is invalid") from exc
    if placeholders != PLANET_TEMPLATE_FIELDS:
        raise _planet_misconfigured("planet_tile_path_template must include {base},{mosaic},{z},{x},{y}")

    timeout_s = float(cfg.maps.planet_upstream_timeout_s)
    if timeout_s <= 0:
        raise _planet_misconfigured("planet_upstream_timeout_s must be > 0")

    mosaic = f"{mosaic_series}_{ym[:4]}_{ym[5:7]}_mosaic"
    return auth_mode, base_url, template, timeout_s, mosaic
