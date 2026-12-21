# SPDX-License-Identifier: Apache-2.0
"""Tests for the CDSE Sentinel-2 basemap provider.

Covers startup validation of the CDSE settings, date-range tile requests, caching,
attribution, and keeping the instance id out of client responses and logs. Several tests
are negative controls that show the leak or fault they guard against.
"""
import asyncio
import logging

import httpx
import pytest
import pydantic
from fastapi.testclient import TestClient

from app.api.deps import get_config
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig, SecurityConfig

CDSE_TEMPLATE = (
    "https://sh.dataspace.copernicus.eu/ogc/wmts/__INSTANCE_ID__"
    "?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&FORMAT=image/jpeg"
    "&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}"
)
CDSE_ATTRIBUTION = "Contains modified Copernicus Sentinel data [Year]"
CDSE_INSTANCE = "11111111-2222-3333-4444-555555555555"
CDSE_LAYER = "TRUE-COLOR-S2L2A"
CDSE_TMS = "WGS84"
CDSE_MAX_SPAN = 366

# A second registered credential key, used to show that the credential ref selects the key.
BACKUP_KEY = "cdse_backup"
BACKUP_ENV = "CDSE_BACKUP_INSTANCE_ID"
BACKUP_VALUE = "aaaa-bbbb-cccc-backup"


def _base_cfg(tmp_path) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=MapsConfig(google_maps_js_api_key=None, google_auth_probe_enabled=False),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )


def _enable_cdse(cfg: AppConfig, *, ref: str = "cdse") -> None:
    cfg.maps.cdse_enabled = True
    cfg.maps.cdse_tiles_url_template = CDSE_TEMPLATE
    cfg.maps.cdse_tiles_attribution = CDSE_ATTRIBUTION
    cfg.maps.cdse_layer = CDSE_LAYER
    cfg.maps.cdse_tile_matrix_set = CDSE_TMS
    cfg.maps.cdse_credential_ref = ref


@pytest.fixture(autouse=True)
def _clear_caches(monkeypatch):
    monkeypatch.delenv("GOOGLE_MAPS_API_KEY", raising=False)
    from app.api.routers import basemap

    basemap.reset_tile_cache()
    basemap._UPSTREAM_CLIENT = None


@pytest.fixture()
def client(tmp_path):
    app = create_app()
    cfg = _base_cfg(tmp_path)
    app.dependency_overrides[get_config] = lambda: cfg
    return TestClient(app)


class _MockAsyncClient:
    def __init__(self, handler):
        self._handler = handler

    async def request(self, method, url, **kwargs):
        return await self._handler(method, url, **kwargs)


def _patch_upstream_client(monkeypatch, handler):
    async def _get_client():
        return _MockAsyncClient(handler)

    monkeypatch.setattr("app.api.routers.basemap._get_upstream_client", _get_client)


def _resp(method, url, status, *, content=b"", headers=None, json=None):
    req = httpx.Request(method, url)
    if json is not None:
        return httpx.Response(status, request=req, json=json, headers=headers)
    return httpx.Response(status, request=req, content=content, headers=headers)


def _seed_cdse_env(monkeypatch, value=CDSE_INSTANCE):
    monkeypatch.setenv("CDSE_INSTANCE_ID", value)


# ─────────────────────────── disabled by default; partial config refuses ───────────────────────────


def test_cdse_absent_config_is_clean_disabled(client):
    resp = client.get("/api/basemap/capabilities")
    assert resp.status_code == 200
    by_id = {p["id"]: p for p in resp.json()["providers"]}
    assert by_id["cdse"]["configured"] is False
    # Never an error, and now it says WHY: the provider is turned off in this server's configuration.
    assert by_id["cdse"].get("disabled_reason") == "disabled"


def test_cdse_disabled_tile_is_unconfigured(client, monkeypatch):
    _seed_cdse_env(monkeypatch)
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200, content=b"x")

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-15")
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "UNCONFIGURED"
    assert calls["count"] == 0


@pytest.mark.parametrize("kwargs,code", [
    # A blank or null endpoint is NOT a fault any more: it resolves to the public default (the
    # seeded-config case in tests/config/test_cdse_seeded_defaults.py pins it). What remains a refusal is a value
    # the operator DID set and got wrong.
    # URL scheme must be https
    (dict(cdse_tiles_url_template="http://sh.dataspace.copernicus.eu/{z}/{y}/{x}"), "CDSE_TEMPLATE_NOT_HTTPS"),
    # placeholder names
    (dict(cdse_tiles_url_template="https://x/TILEMATRIX={z}&TILEROW={y}"), "CDSE_TEMPLATE_PLACEHOLDERS"),
    (dict(cdse_tiles_url_template="https://x/TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&EXTRA={w}"), "CDSE_TEMPLATE_PLACEHOLDERS"),
    # placeholder order
    (dict(cdse_tiles_url_template="https://x/TILECOL={x}&TILEROW={y}&TILEMATRIX={z}"), "CDSE_TEMPLATE_TILE_ORDER"),
    # unclosed brace: unformattable format string
    (dict(cdse_tiles_url_template="https://x/{z"), "CDSE_TEMPLATE_PLACEHOLDERS"),
    # residual braces after rendering
    (dict(cdse_tiles_url_template="https://x/{z}/{y}/{x}/{{literal}}"), "CDSE_TEMPLATE_UNFORMATTABLE"),
    # zoom cap
    (dict(basemap_provider_max_zoom={"osm": 19}), "CDSE_ZOOM_CAP_UNRESOLVED"),
    # numeric bounds
    (dict(cdse_max_date_span_days=0), "CDSE_MAX_DATE_SPAN"),
    (dict(cdse_upstream_timeout_s=-1), "CDSE_UPSTREAM_TIMEOUT"),
    (dict(cdse_max_cloud_cover_pct=101.0), "CDSE_MAX_CLOUD_COVER"),
])
def test_cdse_config_startup_rules_refuse(kwargs, code):
    base = dict(
        cdse_enabled=True,
        cdse_tiles_url_template=CDSE_TEMPLATE,
        cdse_tiles_attribution=CDSE_ATTRIBUTION,
        cdse_layer=CDSE_LAYER,
        cdse_tile_matrix_set=CDSE_TMS,
    )
    base.update(kwargs)
    with pytest.raises(pydantic.ValidationError) as ei:
        MapsConfig(**base)
    errs = ei.value.errors()
    assert any(code in str(e["ctx"]["error"]) for e in errs for c in [code]), errs


# ─────────────────────────── instance-id sentinel required at startup ───────────────────────────


def test_template_without_instance_id_refused_at_startup():
    """An enabled CDSE template that lacks the `__INSTANCE_ID__` sentinel is refused at
    startup. Otherwise the provider would report itself configured and send every tile
    request upstream with no instance id. The error is raised as
    CDSE_TEMPLATE_MISSING_INSTANCE_ID, in the same shape as the other CDSE startup refusals.
    """
    base = dict(
        cdse_enabled=True,
        cdse_tiles_url_template=(
            "https://sh.dataspace.copernicus.eu/ogc/wmts?SERVICE=WMTS"
            "&REQUEST=GetTile&VERSION=1.0.0&FORMAT=image/jpeg"
            "&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}"
        ),
        cdse_tiles_attribution=CDSE_ATTRIBUTION,
        cdse_layer=CDSE_LAYER,
        cdse_tile_matrix_set=CDSE_TMS,
    )
    with pytest.raises(pydantic.ValidationError) as ei:
        MapsConfig(**base)
    errs = ei.value.errors()
    assert any("CDSE_TEMPLATE_MISSING_INSTANCE_ID" in str(e["ctx"]["error"]) for e in errs), errs


def test_negative_control_sentinel_template_is_accepted():
    """Negative control: the identical template with the sentinel passes startup, so the
    refusal is specifically about the missing sentinel, not some other malformation.
    Absent config remains the clean disabled state; this only applies when enabled.
    """
    base = dict(
        cdse_enabled=True,
        cdse_tiles_url_template=CDSE_TEMPLATE,
        cdse_tiles_attribution=CDSE_ATTRIBUTION,
        cdse_layer=CDSE_LAYER,
        cdse_tile_matrix_set=CDSE_TMS,
    )
    cfg = MapsConfig(**base)
    assert cfg.cdse_enabled is True


def test_absent_config_still_clean_disabled():
    """When cdse_enabled is False the sentinel rule must not fire: absent config stays a
    clean disabled state, and a template lacking the sentinel is not refused (it is simply
    never considered).
    """
    cfg = MapsConfig(
        cdse_enabled=False,
        cdse_tiles_url_template="https://example.invalid/{z}/{y}/{x}",
        cdse_tiles_attribution=CDSE_ATTRIBUTION,
        cdse_layer=CDSE_LAYER,
        cdse_tile_matrix_set=CDSE_TMS,
    )
    assert cfg.cdse_enabled is False


# ─────────────────────────── startup faults never leak the credential ───────────────────────────


def _assert_config_error_code(kwargs, code):
    with pytest.raises(pydantic.ValidationError) as ei:
        MapsConfig(**kwargs)
    errs = ei.value.errors()
    assert any(code in str(e["ctx"]["error"]) for e in errs), errs
    return str(ei.value)


@pytest.mark.parametrize("kwargs,code", [
    (dict(cdse_tiles_url_template="http://x/{z}/{y}/{x}"), "CDSE_TEMPLATE_NOT_HTTPS"),
    (dict(cdse_tiles_url_template="https://x/{z}/{y}"), "CDSE_TEMPLATE_PLACEHOLDERS"),
    (dict(cdse_tiles_url_template="https://x/{x}/{y}/{z}"), "CDSE_TEMPLATE_TILE_ORDER"),
    (dict(cdse_tiles_url_template="https://x/{z/{y}/{x}"), "CDSE_TEMPLATE_PLACEHOLDERS"),
    (dict(basemap_provider_max_zoom={"osm": 19}), "CDSE_ZOOM_CAP_UNRESOLVED"),
])
def test_startup_faults_do_not_leak_sentinel(monkeypatch, kwargs, code):
    """Each startup rule raises with a stable code naming the kind of fault, and the credential value is absent."""
    _seed_cdse_env(monkeypatch, value="SENTINEL-SECRET-123")
    base = dict(
        cdse_enabled=True,
        cdse_tiles_url_template=CDSE_TEMPLATE,
        cdse_tiles_attribution=CDSE_ATTRIBUTION,
        cdse_layer=CDSE_LAYER,
        cdse_tile_matrix_set=CDSE_TMS,
    )
    base.update(kwargs)
    msg = _assert_config_error_code(base, code)
    assert code in msg
    assert "SENTINEL-SECRET-123" not in msg  # the sentinel never appears in any startup message


def test_negative_control_sentinel_appears_if_validator_interpolates():
    """Negative control: a validator that interpolates the resolved id into its message leaks it."""
    def faulty_validator_message(ref, resolved):
        return f"CDSE_CREDENTIAL_REF_UNRESOLVED: ref {ref!r} resolved id {resolved!r}"

    msg = faulty_validator_message("cdse", "SENTINEL-SECRET-123")
    assert "SENTINEL-SECRET-123" in msg  # the leak the sanitized validator prevents


# ─────────────────────────── unregistered credential ref refuses at startup ───────────────────────────


def test_unregistered_ref_refuses_at_startup(monkeypatch):
    _seed_cdse_env(monkeypatch, value="SENTINEL-SECRET-123")
    base = dict(
        cdse_enabled=True,
        cdse_tiles_url_template=CDSE_TEMPLATE,
        cdse_tiles_attribution=CDSE_ATTRIBUTION,
        cdse_layer=CDSE_LAYER,
        cdse_tile_matrix_set=CDSE_TMS,
        cdse_credential_ref="no_such_registered_key",
    )
    msg = _assert_config_error_code(base, "CDSE_CREDENTIAL_REF_UNRESOLVED")
    assert "no_such_registered_key" in msg   # names the REF
    assert "SENTINEL-SECRET-123" not in msg  # never a resolved value


# ─────────────────────────── a date-range request renders a tile ───────────────────────────


def test_date_range_request_renders_tile(client, monkeypatch):
    """A tile requested for a named range returns imagery: the proxy renders the upstream
    JPEG and the request that produced it carries the correct TIME. (A live fetch needs a
    deployed credential and is not covered here.)"""
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    seen: dict[str, object] = {}

    async def handler(method, url, **kwargs):
        seen["url"] = url
        return _resp(method, url, 200, content=b"\xff\xd8\xff\xe0cdse-jpeg", headers={"content-type": "image/jpeg"})

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/cdse/tiles/10/341/520?dates=2025-01-15/2025-01-20")

    assert resp.status_code == 200
    assert resp.content == b"\xff\xd8\xff\xe0cdse-jpeg"
    assert resp.headers["content-type"].startswith("image/jpeg")

    url = str(seen["url"])
    # server-side sentinel substitution happened
    assert CDSE_INSTANCE in url
    # compositing controls ride the request
    assert "LAYER=TRUE-COLOR-S2L2A" in url
    assert "TILEMATRIXSET=WGS84" in url
    assert "PRIORITY=mostRecent" in url
    assert "MAXCC=100.0" in url
    # TIME wire format: both bounds inclusive, Z-qualified UTC
    assert "TIME=2025-01-15T00%3A00%3A00Z%2F2025-01-20T23%3A59%3A59Z" in url

    # the instance id is never client-observable
    assert CDSE_INSTANCE not in resp.text
    assert CDSE_INSTANCE not in " ".join(resp.headers.values())


def test_single_date_normalises_to_closed_range(client, monkeypatch):
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    seen: dict[str, object] = {}

    async def handler(method, url, **kwargs):
        seen["url"] = url
        return _resp(method, url, 200, content=b"img", headers={"content-type": "image/jpeg"})

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-06-15")
    assert resp.status_code == 200
    # a one-day request is a whole day and both ends are in
    assert "TIME=2025-06-15T00%3A00%3A00Z%2F2025-06-15T23%3A59%3A59Z" in str(seen["url"])


# ─────────────────────────── a different date yields different bytes, through the cache ───────────────────────────


def test_different_date_returns_different_bytes_through_cache(client, monkeypatch):
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200, content=f"tile-{calls['count']}".encode(), headers={"content-type": "image/jpeg"})

    _patch_upstream_client(monkeypatch, handler)

    one = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-01")
    two = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-02")
    assert one.status_code == 200 and two.status_code == 200
    assert one.content != two.content          # different bytes
    assert calls["count"] == 2                  # both hit upstream (distinct cache keys)


def test_negative_control_date_omitted_from_discriminant_serves_first_date(client, monkeypatch):
    """Negative control: a discriminant that drops the date returns byte-identical tiles
    for different dates, from cache, with a correct-looking 200."""
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    from app.api.routers import basemap

    # Faulty discriminant: carries everything except the date.
    def faulty_discriminant(cfg, start, end):
        layer = (cfg.maps.cdse_layer or "").strip()
        tms = (cfg.maps.cdse_tile_matrix_set or "").strip()
        priority = (cfg.maps.cdse_priority or "").strip()
        maxcc = float(cfg.maps.cdse_max_cloud_cover_pct)
        return f"{layer}|{tms}|{priority}|{maxcc}"   # NOTE: date omitted

    monkeypatch.setattr(basemap, "_cdse_discriminant", faulty_discriminant)
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200, content=f"tile-{calls['count']}".encode(), headers={"content-type": "image/jpeg"})

    _patch_upstream_client(monkeypatch, handler)

    one = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-01")
    two = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-02")
    assert one.status_code == 200 and two.status_code == 200
    # a different date returns the first date's bytes, from cache, with a 200
    assert one.content == two.content
    assert calls["count"] == 1


def test_same_date_is_cached_single_fetch(client, monkeypatch):
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200, content=b"cached", headers={"content-type": "image/jpeg"})

    _patch_upstream_client(monkeypatch, handler)
    a = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-01")
    b = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-01")
    assert a.status_code == 200 and b.status_code == 200
    assert a.content == b.content
    assert calls["count"] == 1


def test_discriminant_includes_compositing_controls(tmp_path):
    """Priority and max cloud cover (and layer and tile matrix set) are part of tile identity."""
    from app.api.routers import basemap

    cfg = _base_cfg(tmp_path)
    cfg.maps.cdse_layer = CDSE_LAYER
    cfg.maps.cdse_tile_matrix_set = CDSE_TMS
    cfg.maps.cdse_priority = "mostRecent"
    cfg.maps.cdse_max_cloud_cover_pct = 50.0
    d1 = basemap._cdse_discriminant(cfg, "2025-01-01", "2025-01-01")
    cfg.maps.cdse_max_cloud_cover_pct = 100.0
    d2 = basemap._cdse_discriminant(cfg, "2025-01-01", "2025-01-01")
    cfg.maps.cdse_priority = "leastCC"
    d3 = basemap._cdse_discriminant(cfg, "2025-01-01", "2025-01-01")
    assert d1 != d2 and d1 != d3 and d2 != d3


# ─────────────────────────── attribution comes from the server ───────────────────────────


def test_capabilities_carries_server_sourced_attribution(client, monkeypatch):
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    resp = client.get("/api/basemap/capabilities")
    assert resp.status_code == 200
    by_id = {p["id"]: p for p in resp.json()["providers"]}
    assert by_id["cdse"]["configured"] is True
    assert by_id["cdse"]["attribution"] == CDSE_ATTRIBUTION
    assert "Contains modified Copernicus Sentinel data" in by_id["cdse"]["attribution"]
    assert by_id["cdse"]["temporal_granularity"] == "day"


def test_unconfigured_attribution_is_null(client):
    resp = client.get("/api/basemap/capabilities")
    by_id = {p["id"]: p for p in resp.json()["providers"]}
    assert by_id["cdse"].get("attribution") is None


# ─────────────────────────── cache key, zoom cap, enabled without credential ───────────────────────────


def test_cdse_cache_key_is_provider_injective():
    from app.api.routers import basemap

    args = dict(z=10, x=341, y=520, discriminant="2025-01-01/2025-01-01", mosaic="", base_url="", template="t")
    assert basemap._tile_cache_key("cdse", **args) != basemap._tile_cache_key("planet", **args)


def test_cdse_tile_key_includes_dates_discriminant():
    from app.api.routers import basemap

    args = dict(z=10, x=341, y=520, mosaic="", base_url="", template="t")
    k1 = basemap._tile_cache_key("cdse", **args, discriminant="2025-01-01/2025-01-01")
    k2 = basemap._tile_cache_key("cdse", **args, discriminant="2025-01-02/2025-01-02")
    assert k1 != k2


def test_cdse_zoom_cap_gate(client, monkeypatch):
    _seed_cdse_env(monkeypatch)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    # cdse cap = 14 in defaults; z=15 must be refused before provider dispatch
    resp = client.get("/api/basemap/cdse/tiles/15/0/0?dates=2025-01-15")
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "INVALID_TILE_COORD"
    assert "z must be in [0,14]" in resp.json()["detail"]["message"]


def test_cdse_enabled_but_no_credential_is_clean_unconfigured(client, monkeypatch):
    monkeypatch.delenv("CDSE_INSTANCE_ID", raising=False)
    _enable_cdse(client.app.dependency_overrides[get_config]())
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 500)

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/cdse/tiles/5/4/3?dates=2025-01-15")
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "UNCONFIGURED"
    assert calls["count"] == 0
