# SPDX-License-Identifier: Apache-2.0

"""Basemap settings: the `maps:` block of the config.

Google, OpenStreetMap, Planet and Copernicus (CDSE) tile-proxy settings, with load-time validation of the CDSE provider.
"""
from __future__ import annotations
from collections.abc import Mapping
from datetime import date
from string import Formatter
from urllib.parse import urlsplit
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# The literal sentinel the CDSE tile URL template must carry. The proxy substitutes this literal
# with the resolved credential server-side (`_cdse_tile_url` in the basemap router); a template
# without it would silently send every tile request upstream with no instance id, so startup
# validation refuses it (see `_check_cdse_provider_config`).
CDSE_INSTANCE_ID_SENTINEL = "__INSTANCE_ID__"

# The PUBLIC CDSE WMTS endpoint constants: the tile template, the attribution string (a Copernicus ToS
# requirement), the layer and the tile matrix set. None of them is a secret — the INSTANCE ID is the whole
# credential and it lives in the secret store / env only. They are the defaults of real config fields, so an
# operator still overrides any of them, and a config seeded before these values existed (all four fields `null`)
# resolves to a working provider instead of the "provider is misconfigured on the server" probe.
CDSE_DEFAULT_TILES_URL_TEMPLATE = (
    "https://sh.dataspace.copernicus.eu/ogc/wmts/__INSTANCE_ID__"
    "?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&FORMAT=image/jpeg&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}"
)
CDSE_DEFAULT_TILES_ATTRIBUTION = "Contains modified Copernicus Sentinel data [Year]"
CDSE_DEFAULT_LAYER = "TRUE_COLOR"
CDSE_DEFAULT_TILE_MATRIX_SET = "PopularWebMercator256"
# The CDSE WMTS native ceiling (Sentinel-2 10 m): the value config.example.yaml documents for the same key.
CDSE_DEFAULT_MAX_ZOOM = 14

_CDSE_ENDPOINT_DEFAULTS: dict[str, str] = {
    "cdse_tiles_url_template": CDSE_DEFAULT_TILES_URL_TEMPLATE,
    "cdse_tiles_attribution": CDSE_DEFAULT_TILES_ATTRIBUTION,
    "cdse_layer": CDSE_DEFAULT_LAYER,
    "cdse_tile_matrix_set": CDSE_DEFAULT_TILE_MATRIX_SET,
}
_CDSE_ENDPOINT_FIELDS = tuple(_CDSE_ENDPOINT_DEFAULTS)


def _is_blank(value) -> bool:
    """An absent endpoint value: YAML `null`, or a string that is empty or only spaces."""
    return value is None or (isinstance(value, str) and not value.strip())



class MapsConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")
    # The key is used server-side only, by the tile proxy.
    google_maps_js_api_key: str | None = None

    # Provider-agnostic satellite config (key injected server-side in the proxy only).
    satellite_tiles_url_template: str | None = None
    satellite_tiles_api_key: str | None = None
    satellite_tiles_attribution: str | None = None

    # Light-grey basemap (CARTO Positron class). Ships unconfigured; the key is the deployer's own, from the
    # credential chain (LIGHT_TILES_API_KEY), never a config field.
    light_tiles_url_template: str | None = None
    light_tiles_attribution: str | None = None
    light_subdomains: str = "abcd"

    # Basemap proxy settings.
    osm_tiles_url_template: str = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
    osm_subdomains: str = "abc"
    google_tile_base_url: str = "https://tile.googleapis.com/v1"
    google_create_session_map_type: str = "satellite"
    google_session_refresh_buffer_seconds: int = 300
    basemap_upstream_timeout_seconds: float = 20.0
    basemap_max_zoom: int = 15
    # Per-provider native max-zoom cap. Keys are the backend tile-path
    # provider id ({provider} in /api/basemap/{provider}/tiles/...). Falls back to basemap_max_zoom
    # (global) when a provider is absent. google-satellite proxies via 'google' (no separate key).
    basemap_provider_max_zoom: dict[str, int] = Field(
        default_factory=lambda: {
            "osm": 19,       # OSM standard tile server max
            "google": 22,    # Google Map Tiles API 2D ceiling (0-22); serves to ceiling, upscale beyond
            "satellite": 20, # generic user-supplied provider; tune to the source's max zoom
            "light": 20,     # CARTO light_all raster ceiling
            "planet": 18,    # Planet global_monthly gmap documented Max Zoom
            "cdse": 14,      # CDSE WMTS native ceiling (Sentinel-2 10 m)
        }
    )

    # Planet time-mosaic basemap proxy: credentials remain in the secret store / env only.
    planet_basemap_base_url: str = "https://tiles.planet.com/basemaps/v1/planet-tiles"
    planet_mosaic_series: str = "global_monthly"
    planet_tile_path_template: str = "{base}/{mosaic}/gmap/{z}/{x}/{y}.png"
    planet_auth_mode: str = "apikey_user"
    planet_tile_cache_ttl_s: int = 86_400
    planet_tile_cache_max_entries: int = 4_096
    planet_upstream_timeout_s: float = 20.0

    # ── CDSE (Copernicus Data Space Ecosystem) Sentinel-2 basemap proxy ──────────
    # Credential custody: the INSTANCE ID is never a MapsConfig field. It lives in the secret
    # store / env only (CDSE_INSTANCE_ID). The URL template carries the literal
    # `__INSTANCE_ID__` sentinel, substituted server-side inside the proxy.
    # `cdse_credential_ref` names WHICH secret-store key to resolve; its default is the fixed
    # provider name `cdse`. Every behaviour-driving value below is a real field with an entry in
    # config.example.yaml; code must not fall back to a hardcoded default with getattr.
    cdse_enabled: bool = False
    cdse_credential_ref: str = "cdse"
    cdse_tiles_url_template: str = CDSE_DEFAULT_TILES_URL_TEMPLATE
    cdse_tiles_attribution: str = CDSE_DEFAULT_TILES_ATTRIBUTION
    cdse_layer: str = CDSE_DEFAULT_LAYER
    cdse_tile_matrix_set: str = CDSE_DEFAULT_TILE_MATRIX_SET
    cdse_priority: str = "mostRecent"
    cdse_max_cloud_cover_pct: float = 100.0
    # Sentinel Hub burns the "Copernicus - Europe's eyes on Earth" watermark into every tile
    # unless SHOWLOGO is false, so the map would render with repeated logos at every zoom.
    # The parameter is honoured per request (it is not an account-tier limitation).
    # Default False: the attribution belongs in the attribution bar, where it names the imagery
    # year, not stamped across the raster.
    cdse_show_logo: bool = False
    cdse_max_date_span_days: int = 366
    # Sentinel-2A first light. A `dates` value before this is not a query with no results; it is a
    # query that cannot have results, and the provider should never be asked. Configurable because
    # the constellation's start is a fact about the world, not about this codebase, and a future
    # mission would move it by a file edit rather than a code change. Validated at load (see
    # `_check_cdse_min_date`), never per request: a config error should fail where the config is
    # read, not turn into an error on every tile request.
    cdse_min_date: str = "2015-06-23"
    cdse_upstream_timeout_s: float = 20.0

    google_auth_probe_enabled: bool = True
    google_auth_probe_timeout_s: float = 3.0
    google_auth_probe_ok_ttl_s: int = 3600
    google_auth_probe_fail_ttl_s: int = 300

    @field_validator(*_CDSE_ENDPOINT_FIELDS, mode="before")
    @classmethod
    def _cdse_endpoint_default(cls, value, info):
        """An explicit YAML `null` or a blank string means "not set": resolve it to the public default.

        A config seeded before these fields carried values holds `null` for all four, and reading that as an empty
        template is what reported the provider as misconfigured on the server. Only an absent or blank value is
        replaced; a value the operator set, however unusual, is theirs and is validated as before.
        """
        return _CDSE_ENDPOINT_DEFAULTS[info.field_name] if _is_blank(value) else value

    @model_validator(mode="before")
    @classmethod
    def _enable_cdse_for_the_old_seed(cls, data):
        """The EXACT old-seed CDSE block means "never configured", so enable CDSE.

        The pattern is `cdse_enabled: false` with all four endpoint fields PRESENT and null/blank — what
        `config.example.yaml` shipped before the endpoint constants existed. Such a block names the provider and
        leaves every part of it empty: it never asked for Sentinel-2 imagery to be off, it predates the values that
        would have made it on, and the entrypoint never upgrades an existing config, so every Docker install from
        before that example would otherwise need a hand edit.

        Anything else is the operator's own statement and is kept literally, including an explicit `false`: a config
        that omits the endpoint fields, or sets any one of them, is a decision this rule does not touch. An
        auto-enabled block also gets the documented zoom ceiling when the per-provider map is present without a
        `cdse` key, so a config that loaded before still loads (an enabled provider without a resolved cap is a
        startup refusal).
        """
        if not isinstance(data, Mapping) or data.get("cdse_enabled") is not False:
            return data
        if any(field not in data or not _is_blank(data[field]) for field in _CDSE_ENDPOINT_FIELDS):
            return data
        enabled = {**data, "cdse_enabled": True}
        per_provider = enabled.get("basemap_provider_max_zoom")
        if isinstance(per_provider, Mapping) and "cdse" not in per_provider:
            enabled["basemap_provider_max_zoom"] = {**per_provider, "cdse": CDSE_DEFAULT_MAX_ZOOM}
        return enabled

    @model_validator(mode="after")
    def _check_cdse_min_date(self) -> "MapsConfig":
        """`cdse_min_date` must be an ISO-8601 date.

        Runs unconditionally, not only when `cdse_enabled` is set, because a malformed value in a
        disabled block would surface the moment someone enables the provider, which is the worst
        possible moment to discover it.
        """
        raw = str(self.cdse_min_date).strip()
        try:
            parsed = date.fromisoformat(raw)
        except ValueError as exc:
            raise ValueError(
                f"cdse_min_date must be an ISO-8601 date (YYYY-MM-DD); got {raw!r}"
            ) from exc

        # The canonical form is required, not merely a parseable one. On Python 3.11+ `fromisoformat`
        # also accepts '20150623' and '2015-W26-2'. Those would parse here and then be served raw to
        # the client as `temporal_min_date`, where comparisons are lexicographic
        # (`iso(start) < minDate`, `asOfInRange`); comparing '20150623' with '2015-06-23' as strings
        # is silently wrong.
        if raw != parsed.isoformat():
            raise ValueError(
                f"cdse_min_date must be in canonical YYYY-MM-DD form; got {raw!r} "
                f"(parses as {parsed.isoformat()})"
            )

        # The normalised (stripped) value is stored. The request path calls
        # `date.fromisoformat(str(cfg.maps.cdse_min_date))` on the stored value, so a padded YAML
        # value like ' 2015-06-23 ' must not pass validation here and then raise on every tile
        # request. The value that is validated is the value that gets used.
        object.__setattr__(self, "cdse_min_date", raw)
        return self

    @model_validator(mode="after")
    def _check_cdse_provider_config(self) -> "MapsConfig":
        """CDSE provider validation: the structural rules on the tile URL template, the zoom cap and the credential ref.

        Absent config is a clean disabled state: when `cdse_enabled` is False nothing else
        matters and no rule fires. When enabled, every behaviour-driving value must be
        well-formed (an absent or blank endpoint has already resolved to the public default, so
        it cannot be missing here), and the credential ref must resolve to a registered
        secret-store key. All of these raise here, at config load, before any request exists.
        """
        if not self.cdse_enabled:
            return self

        # Every endpoint field below is non-empty here BY CONSTRUCTION: `_cdse_endpoint_default` has already resolved
        # an absent or blank value to the public default, and a non-str value never reaches this validator (the field
        # is typed `str`). The old `CDSE_PARTIAL_CONFIG` refusal for a missing endpoint was therefore unreachable once
        # the defaults existed, and it is gone: a hole is filled, and what remains refused is a value the operator DID
        # set and got wrong (scheme, placeholders, sentinel, zoom cap, credential ref, bounds).
        template = (self.cdse_tiles_url_template or "").strip()

        # Scheme
        scheme = urlsplit(template).scheme
        if scheme != "https":
            raise ValueError(
                "CDSE_TEMPLATE_NOT_HTTPS: maps.cdse_tiles_url_template must start with "
                f"https:// (got scheme={scheme!r})"
            )

        # Placeholder names
        names: list[str] = []
        try:
            for _literal, field_name, _format_spec, _conversion in Formatter().parse(template):
                if field_name is None:
                    continue
                names.append(field_name)
        except ValueError as exc:
            raise ValueError(
                "CDSE_TEMPLATE_PLACEHOLDERS: maps.cdse_tiles_url_template is not a valid format string"
            ) from exc

        required = {"z", "y", "x"}
        missing_names = sorted(required - set(names))
        if missing_names:
            raise ValueError(
                "CDSE_TEMPLATE_PLACEHOLDERS: maps.cdse_tiles_url_template must include placeholders "
                f"{{z}}, {{y}}, {{x}} (missing: {', '.join(missing_names)})"
            )
        extra = sorted(set(names) - required)
        if extra:
            raise ValueError(
                "CDSE_TEMPLATE_PLACEHOLDERS: maps.cdse_tiles_url_template has unknown placeholders "
                f"{', '.join(extra)}"
            )

        # Placeholder order
        tile_order = tuple(name for name in names if name in {"z", "y", "x"})
        if tile_order != ("z", "y", "x"):
            raise ValueError(
                "CDSE_TEMPLATE_TILE_ORDER: maps.cdse_tiles_url_template has tile placeholders in order "
                f"{tile_order!r}; expected ('z', 'y', 'x')"
            )

        # Formattable
        sample = {"z": 10, "y": 511, "x": 511}
        try:
            rendered = template.format(**sample)
        except Exception as exc:  # noqa: BLE001 - format() may raise several exception types
            raise ValueError(
                "CDSE_TEMPLATE_UNFORMATTABLE: maps.cdse_tiles_url_template cannot be formatted with "
                f"{{z,y,x}} ({type(exc).__name__})"
            ) from exc
        if "{" in rendered or "}" in rendered:
            raise ValueError(
                "CDSE_TEMPLATE_UNFORMATTABLE: maps.cdse_tiles_url_template leaves unsubstituted braces "
                f"in output {rendered!r}"
            )

        # Sentinel: the credential is injected at request time ONLY by replacing the literal
        # `__INSTANCE_ID__` sentinel (see `_cdse_tile_url` in the basemap router). A template that
        # is otherwise valid (HTTPS, {z}/{y}/{x}, formats cleanly) but lacks the sentinel would
        # pass every structural rule above, report itself configured, and then send every tile
        # request upstream with no instance id, failing at runtime. Refuse it here, at startup,
        # in the same shape as the other CDSE startup refusals. This binds only when cdse_enabled
        # is true; absent config remains the clean disabled state.
        if CDSE_INSTANCE_ID_SENTINEL not in template:
            raise ValueError(
                "CDSE_TEMPLATE_MISSING_INSTANCE_ID: maps.cdse_tiles_url_template must contain "
                f"the literal {CDSE_INSTANCE_ID_SENTINEL!r} sentinel so the resolved "
                "credential can be substituted server-side; without it every tile request "
                "goes upstream without an instance id and fails at runtime"
            )

        # Zoom cap
        per_provider = self.basemap_provider_max_zoom or {}
        if "cdse" not in per_provider:
            raise ValueError(
                "CDSE_ZOOM_CAP_UNRESOLVED: maps.basemap_provider_max_zoom is missing key 'cdse' for "
                "an enabled cdse basemap provider"
            )

        # Enabling the provider without a resolvable credential is a startup fault. The ref must
        # name a key registered in the secret store's PROVIDER_FIELDS; a bare KeyError at the first
        # tile fetch is the failure this check prevents. The refusal names the ref, never a
        # resolved value.
        ref = (self.cdse_credential_ref or "").strip()
        from app.core.secretstore import PROVIDER_FIELDS  # lazy: avoids import cycles

        if not ref or ref not in PROVIDER_FIELDS:
            raise ValueError(
                "CDSE_CREDENTIAL_REF_UNRESOLVED: maps.cdse_credential_ref must name a registered "
                f"credential key (got {ref!r}); the value itself lives in the secret store / env only"
            )

        # Sanity bounds on behaviour-driving numbers: refuse, don't degrade.
        if self.cdse_max_date_span_days <= 0:
            raise ValueError(
                "CDSE_MAX_DATE_SPAN: maps.cdse_max_date_span_days must be > 0, got "
                f"{self.cdse_max_date_span_days}"
            )
        if self.cdse_upstream_timeout_s <= 0:
            raise ValueError(
                "CDSE_UPSTREAM_TIMEOUT: maps.cdse_upstream_timeout_s must be > 0, got "
                f"{self.cdse_upstream_timeout_s}"
            )
        if not (0.0 <= self.cdse_max_cloud_cover_pct <= 100.0):
            raise ValueError(
                "CDSE_MAX_CLOUD_COVER: maps.cdse_max_cloud_cover_pct must be in [0,100], got "
                f"{self.cdse_max_cloud_cover_pct}"
            )

        return self
