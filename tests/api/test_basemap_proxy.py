# SPDX-License-Identifier: Apache-2.0
"""Basemap tile proxy: tile routes, zoom caps, Google session handling and Planet mosaics.

Covers the /api/basemap/<provider>/tiles routes (upstream errors, credential
sanitising, per-provider zoom limits, the tile cache) and holds the fixtures and
helpers shared with test_basemap_proxy_capabilities.py. The /capabilities and
Google auth-probe tests live there.
"""
import asyncio
import json

import httpx
import pytest
from fastapi import HTTPException

from app.api.deps import get_config
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig, SecurityConfig

FAKE_KEY = "FAKE-KEY-FOR-CONTROLS"
FAKE_SAT_KEY = "FAKE-SAT-KEY-FOR-CONTROLS"
PLANET_KEY = "PLANET-FAKE-KEY"
PLANET_USER = "planetuser"
SAT_TEMPLATE = "https://sat.example/{z}/{x}/{y}.png?api_key=__APIKEY__"


@pytest.fixture(autouse=True)
def _seed_default_google_env(monkeypatch):
    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", FAKE_KEY)
    # The satellite key comes from the credential chain (env tier here), never the yaml key.
    monkeypatch.setenv("SATELLITE_TILES_API_KEY", FAKE_SAT_KEY)


@pytest.fixture(autouse=True)
def _clear_google_session_cache():
    from app.api.routers import basemap

    basemap._GOOGLE_SESSION_CACHE.clear()
    basemap._GOOGLE_SESSION_LOCKS.clear()
    basemap._GOOGLE_AUTH_CACHE.clear()
    basemap._GOOGLE_AUTH_LOCK = asyncio.Lock()
    basemap.reset_tile_cache()
    basemap._UPSTREAM_CLIENT = None
    basemap._last_resolution_signature = None
    basemap._warned_yaml_ignored = False
    basemap._warned_probe_fail.clear()


@pytest.fixture()
def client(tmp_path):
    from fastapi.testclient import TestClient

    app = create_app()
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=MapsConfig(
            google_maps_js_api_key=None,
            satellite_tiles_url_template=SAT_TEMPLATE,
            satellite_tiles_attribution="© X",
        ),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )
    assert not (tmp_path / "secrets.d" / "planet.enc.json").exists()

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


def _resp(method: str, url: str, status: int, *, content: bytes = b"", headers: dict | None = None, json: dict | None = None):
    req = httpx.Request(method, url)
    if json is not None:
        return httpx.Response(status, request=req, json=json, headers=headers)
    return httpx.Response(status, request=req, content=content, headers=headers)


def _seed_planet_env(monkeypatch):
    monkeypatch.setenv("PLANET_API_KEY", f"{PLANET_USER}:{PLANET_KEY}")


def test_gp_osm_proxy_returns_bytes(client, monkeypatch):
    async def handler(method, url, **kwargs):
        assert method == "GET"
        assert "tile.openstreetmap.org" in url
        return _resp(method, url, 200, content=b"\x89PNGabc", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/osm/tiles/3/2/1")
    assert resp.status_code == 200
    assert resp.content == b"\x89PNGabc"
    assert resp.headers["content-type"].startswith("image/")


def test_satellite_route_path_uses_provider_template(client, monkeypatch):
    async def handler(method, url, **kwargs):
        assert method == "GET"
        assert url.startswith("https://sat.example/5/4/3.png")
        return _resp(method, url, 200, content=b"sat", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/satellite/tiles/5/4/3")
    assert resp.status_code == 200
    assert resp.content == b"sat"


def test_google_refreshes_session_on_403_not_401(client, monkeypatch):
    seen = {"create": 0, "tile": 0}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            seen["create"] += 1
            return _resp(method, url, 200, json={"session": f"S{seen['create']}", "expiry": "2099-01-01T00:00:00Z"})
        if "/2dtiles/" in url:
            seen["tile"] += 1
            if seen["tile"] == 1:
                return _resp(method, url, 403, content=b"expired", headers={"x-upstream-secret": FAKE_KEY})
            return _resp(method, url, 200, content=b"\x89PNGok", headers={"content-type": "image/png"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/google/tiles/5/4/3")
    assert resp.status_code == 200
    assert resp.content == b"\x89PNGok"
    assert seen["create"] == 2


def test_google_does_not_refresh_on_401(client, monkeypatch):
    seen = {"create": 0}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            seen["create"] += 1
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        return _resp(method, url, 401, content=b"nope", headers={"x-upstream-secret": FAKE_KEY})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/google/tiles/5/4/3")
    assert resp.status_code == 502
    assert seen["create"] == 1


# Google z16 succeeds; the negative control for the zoom cap is test_google_z23_still_blocked.


def test_google_z16_z22_succeed(client, monkeypatch):
    calls = {"n": 0}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        calls["n"] += 1
        return _resp(method, url, 200, content=b"\x89PNGtiledata", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)
    for z in (16, 22):   # google verified API ceiling = 22
        resp = client.get(f"/api/basemap/google/tiles/{z}/0/0")
        assert resp.status_code == 200, (z, resp.text)
    assert calls["n"] == 2


def test_google_z23_still_blocked(client):   # negative control: one level above the cap of 22
    resp = client.get("/api/basemap/google/tiles/23/0/0")
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "INVALID_TILE_COORD"


def test_osm_z19_ok_z20_blocked(client, monkeypatch):   # per-provider osm cap
    calls = {"n": 0}

    async def handler(method, url, **kwargs):
        calls["n"] += 1
        return _resp(method, url, 200, content=b"png")

    _patch_upstream_client(monkeypatch, handler)
    ok = client.get("/api/basemap/osm/tiles/19/0/0")
    assert ok.status_code == 200
    blocked = client.get("/api/basemap/osm/tiles/20/0/0")
    assert blocked.status_code == 400
    assert blocked.json()["detail"]["code"] == "INVALID_TILE_COORD"


def test_planet_z18_passes_zoom_gate_z19_blocked(client):
    # z=19 must hit the zoom-cap 400 (planet cap 18). z=18 must NOT be INVALID_TILE_COORD
    # (it may fail later on creds/misconfig, but must pass the zoom gate). ym supplied so
    # _validate_ym (runs BEFORE _validate_xyz) does not short-circuit.
    r19 = client.get("/api/basemap/planet/tiles/19/0/0?ym=2023-01")
    assert r19.status_code == 400
    assert r19.json()["detail"]["code"] == "INVALID_TILE_COORD"
    r18 = client.get("/api/basemap/planet/tiles/18/0/0?ym=2023-01")
    detail = r18.json().get("detail", {}) if r18.status_code == 400 else {}
    assert not (r18.status_code == 400 and detail.get("code") == "INVALID_TILE_COORD")


def test_unknown_provider_falls_back_to_global_cap(client):
    # 'foobar' not in per-provider map -> global cap 15 -> z=16 rejected before provider dispatch
    resp = client.get("/api/basemap/foobar/tiles/16/0/0")
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "INVALID_TILE_COORD"


def test_capabilities_exposes_per_provider_max_native_zoom(client, monkeypatch):
    # The /capabilities endpoint stamps every provider's max from basemap_provider_max_zoom.
    async def handler(method, url, **kwargs):
        # Satisfy the google auth probe deterministically (no real network); max_native_zoom
        # stamping is independent of configured-state, so this does not weaken the assertions.
        return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})

    _patch_upstream_client(monkeypatch, handler)
    resp = client.get("/api/basemap/capabilities")
    assert resp.status_code == 200

    providers = resp.json()["providers"]
    assert [p["id"] for p in providers] == ["osm", "satellite", "google", "google-satellite", "planet", "cdse", "light"]

    by_id = {p["id"]: p for p in providers}
    assert set(by_id) == {"osm", "satellite", "google", "google-satellite", "planet", "cdse", "light"}

    for provider_id in {"osm", "satellite", "google", "google-satellite", "planet", "cdse", "light"}:
        assert isinstance(by_id[provider_id]["max_native_zoom"], int)

    assert by_id["osm"]["max_native_zoom"] == 19
    assert by_id["google"]["max_native_zoom"] == 22
    assert by_id["google-satellite"]["max_native_zoom"] == 22   # proxies google tile-path key
    assert by_id["planet"]["max_native_zoom"] == 18
    # Unknown/absent key falls back to global (satellite present in defaults = 20; assert consistency)
    assert by_id["satellite"]["max_native_zoom"] == 20

    # cdse off-by-default: clean disabled row, day granularity, explicit cap, and the reason it is dark.
    assert by_id["cdse"]["configured"] is False
    assert by_id["cdse"]["max_native_zoom"] == 14
    assert by_id["cdse"].get("disabled_reason") == "disabled"
    assert by_id["cdse"]["temporal_granularity"] == "day"
    assert by_id["cdse"]["temporal_values"] is None

    # Existing rows carry additive null temporal fields.
    assert by_id["osm"]["temporal_granularity"] is None
    assert by_id["osm"]["temporal_values"] is None


def test_tile_cache_key_is_provider_injective():
    from app.api.routers import basemap

    args = dict(z=10, x=341, y=520, discriminant="2025", mosaic="m", base_url="b", template="t")
    assert basemap._tile_cache_key("planet", **args) != basemap._tile_cache_key("cdse", **args)



@pytest.mark.parametrize("provider,path", [
    ("google", "/api/basemap/google/tiles/5/4/3"),
    ("satellite", "/api/basemap/satellite/tiles/5/4/3"),
])
def test_keyed_provider_non_2xx_is_sanitized(client, monkeypatch, provider, path):
    async def handler(method, url, **kwargs):
        if provider == "google" and "createSession" in url:
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        return _resp(
            method,
            url,
            500,
            content=f"leak-{FAKE_KEY}-{FAKE_SAT_KEY}".encode(),
            headers={"x-upstream-secret": f"{FAKE_KEY}:{FAKE_SAT_KEY}", "content-type": "text/plain"},
        )

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get(path)
    assert resp.status_code == 502
    assert FAKE_KEY not in resp.text
    assert FAKE_SAT_KEY not in resp.text
    assert "x-upstream-secret" not in {k.lower() for k in resp.headers.keys()}


def test_gp_google_session_cached_create_called_once_on_success(client, monkeypatch):
    seen = {"create": 0}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            seen["create"] += 1
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        return _resp(method, url, 200, content=b"\x89PNGok", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    one = client.get("/api/basemap/google/tiles/5/4/3")
    two = client.get("/api/basemap/google/tiles/5/4/4")
    assert one.status_code == 200
    assert two.status_code == 200
    assert seen["create"] == 1


def test_deterministic_negative_control_google_tiles_unconfigured(monkeypatch, tmp_path):
    """Negative control: when no credential resolves, Google tiles return 503 UNCONFIGURED.

    `resolve_provider_credential` is patched to return None, simulating a
    resolver that ignores the secret store and environment while the YAML key
    is empty.
    """
    from fastapi.testclient import TestClient
    from app.api.main import create_app
    from app.api.deps import get_config
    from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig

    app = create_app()

    # The YAML key is empty (as with a store-only or env-only key), and
    # resolve_provider_credential is patched below to ignore those sources.
    def override():
        return AppConfig(
            datasets=DatasetConfig(uris={}),
            output=OutputConfig(duckdb_path="unused.duckdb"),
            maps=MapsConfig(google_maps_js_api_key=None),
            security=SecurityConfig(
                secret_key_file=str(tmp_path / "secret.key"),
                secret_store_dir=str(tmp_path / "secrets.d"),
            ),
        )

    app.dependency_overrides[get_config] = override
    client = TestClient(app)

    # Make the resolver return no credential (ignore store and env)
    monkeypatch.setattr(
        "app.api.routers.basemap.secretstore.resolve_provider_credential",
        lambda provider, cfg: (None, None)
    )

    resp = client.get("/api/basemap/google/tiles/5/4/3")
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "UNCONFIGURED"


def test_google_tile_uses_store_credential_when_resolved(monkeypatch, tmp_path):
    """Positive test showing Google tiles can render with store-only credential (end-to-end)."""
    from fastapi.testclient import TestClient
    from app.api.main import create_app
    from app.api.deps import get_config
    from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig, SecurityConfig
    from app.core import secretstore

    monkeypatch.delenv("GOOGLE_MAPS_API_KEY", raising=False)

    app = create_app()
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=MapsConfig(google_maps_js_api_key=None),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )
    secretstore.store_credential("google", "STORED-KEY-RESOLVED", None, cfg)

    app.dependency_overrides[get_config] = lambda: cfg
    client = TestClient(app)

    seen = {"create": 0, "tile": 0}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            seen["create"] += 1
            assert "key=STORED-KEY-RESOLVED" in url
            return _resp(method, url, 200, json={"session": "S-TOKEN", "expiry": "2099-01-01T00:00:00Z"})
        if "/2dtiles/" in url:
            seen["tile"] += 1
            assert "key=STORED-KEY-RESOLVED" in url
            assert "session=S-TOKEN" in url
            return _resp(method, url, 200, content=b"tilebytes", headers={"content-type": "image/png"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/google/tiles/5/4/3")
    assert resp.status_code == 200
    assert resp.content == b"tilebytes"
    assert seen["create"] == 1
    assert seen["tile"] == 1



def test_google_malformed_create_session_json_returns_upstream_error_not_500(client, monkeypatch):
    async def handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 200, content=b"not-json", headers={"content-type": "application/json"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/google/tiles/5/4/3")
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert detail["code"] == "UPSTREAM_ERROR"


def test_upstream_request_error_returns_upstream_error_not_500(client, monkeypatch):
    async def handler(method, url, **kwargs):
        raise httpx.ConnectTimeout("boom", request=httpx.Request(method, url))

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/osm/tiles/3/2/1")
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert detail["code"] == "UPSTREAM_ERROR"


def test_google_map_type_roadmap(client, monkeypatch):
    seen: dict[str, object] = {}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            seen["mapType"] = kwargs["json"]["mapType"]
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        return _resp(method, url, 200, content=b"ok", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/google/tiles/5/4/3?map_type=roadmap")
    assert resp.status_code == 200
    assert seen["mapType"] == "roadmap"


def test_google_map_type_satellite(client, monkeypatch):
    seen: dict[str, object] = {}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            seen["mapType"] = kwargs["json"]["mapType"]
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        return _resp(method, url, 200, content=b"ok", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/google/tiles/5/4/3?map_type=satellite")
    assert resp.status_code == 200
    assert seen["mapType"] == "satellite"


def test_google_map_type_default_when_absent(client, monkeypatch):
    seen: dict[str, object] = {}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            seen["mapType"] = kwargs["json"]["mapType"]
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        return _resp(method, url, 200, content=b"ok", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/google/tiles/5/4/3")
    assert resp.status_code == 200
    assert seen["mapType"] == "satellite"


def test_google_map_type_invalid_400(client, monkeypatch):
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 500)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/google/tiles/5/4/3?map_type=terrain")
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "INVALID_MAP_TYPE"
    assert calls["count"] == 0


def test_gp_planet_proxy_returns_mosaic_tiles(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    seen: dict[str, object] = {}

    async def handler(method, url, **kwargs):
        seen["url"] = url
        seen["auth"] = kwargs.get("auth")
        seen["timeout"] = kwargs.get("timeout")
        return _resp(method, url, 200, content=b"\x89PNGplanet", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert resp.status_code == 200
    assert resp.content == b"\x89PNGplanet"
    assert "global_monthly_2024_06_mosaic" in str(seen["url"])
    assert str(seen["url"]).endswith("/gmap/5/4/3.png")
    assert seen["auth"] == (PLANET_KEY, "")
    assert seen["timeout"] == 20.0


def test_gp_planet_on_demand_cache_single_fetch(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200, content=b"planet-cache", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    one = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    two = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert one.status_code == 200
    assert two.status_code == 200
    assert one.content == two.content
    assert calls["count"] == 1


def test_reset_tile_cache_clears_live_cache_object(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    from app.api.routers import basemap

    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200, content=b"planet-cache", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    first = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert first.status_code == 200
    assert basemap.tile_cache_size() == 1

    basemap.reset_tile_cache()
    assert basemap.tile_cache_size() == 0

    second = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert second.status_code == 200
    assert calls["count"] == 2


def test_planet_cache_key_includes_config(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    from app.api.routers import basemap

    cfg = client.app.dependency_overrides[get_config]()
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200, content=f"tile-{calls['count']}".encode(), headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    one = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert one.status_code == 200
    cfg.maps.planet_tile_path_template = "{base}/{mosaic}/gmap/v2/{z}/{x}/{y}.png"
    two = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert two.status_code == 200
    assert calls["count"] == 2
    assert basemap.tile_cache_size() == 2


def test_nc_planet_creds_never_leak(client, monkeypatch):
    _seed_planet_env(monkeypatch)

    async def handler(method, url, **kwargs):
        assert "api_key=" not in url
        assert PLANET_KEY not in url
        return _resp(method, url, 200, content=b"clean", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert resp.status_code == 200
    assert PLANET_KEY.encode() not in resp.content
    assert PLANET_USER.encode() not in resp.content
    header_values = " ".join(resp.headers.values())
    assert PLANET_KEY not in header_values
    assert PLANET_USER not in header_values


def test_nc_planet_no_ym_no_fetch(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/planet/tiles/5/4/3")
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "INVALID_YM"
    assert calls["count"] == 0


def test_nc_planet_unconfigured_503(client, monkeypatch):
    monkeypatch.delenv("PLANET_API_KEY", raising=False)
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 500)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "UNCONFIGURED"
    assert calls["count"] == 0


def test_planet_mosaic_not_found_404(client, monkeypatch):
    _seed_planet_env(monkeypatch)

    async def handler(method, url, **kwargs):
        return _resp(method, url, 404, content=b"missing")

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert resp.status_code == 404
    assert resp.json()["detail"]["code"] == "MOSAIC_NOT_FOUND"


def test_planet_upstream_error_502(client, monkeypatch):
    _seed_planet_env(monkeypatch)

    async def handler(method, url, **kwargs):
        return _resp(method, url, 500, content=f"leak-{PLANET_KEY}".encode())

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert resp.status_code == 502
    assert resp.json()["detail"]["code"] == "UPSTREAM_ERROR"
    assert PLANET_KEY not in resp.text


def test_planet_invalid_ym_400(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    calls = {"count": 0}

    async def handler(method, url, **kwargs):
        calls["count"] += 1
        return _resp(method, url, 200)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-13")
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "INVALID_YM"
    assert calls["count"] == 0


def test_planet_auth_mode_user_apikey(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    cfg = client.app.dependency_overrides[get_config]()
    cfg.maps.planet_auth_mode = "user_apikey"
    seen: dict[str, object] = {}

    async def handler(method, url, **kwargs):
        seen["auth"] = kwargs.get("auth")
        return _resp(method, url, 200, content=b"x", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert resp.status_code == 200
    assert seen["auth"] == (PLANET_USER, PLANET_KEY)


def test_planet_auth_mode_invalid_returns_misconfigured(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    cfg = client.app.dependency_overrides[get_config]()
    cfg.maps.planet_auth_mode = "bogus"

    resp = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert resp.status_code == 500
    assert resp.json()["detail"]["code"] == "PLANET_MISCONFIGURED"


def test_planet_requires_non_empty_mosaic_series(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    cfg = client.app.dependency_overrides[get_config]()
    cfg.maps.planet_mosaic_series = "   "

    resp = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert resp.status_code == 500
    assert resp.json()["detail"]["code"] == "PLANET_MISCONFIGURED"


def test_planet_requires_non_empty_base_url_and_normalizes_slash(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    cfg = client.app.dependency_overrides[get_config]()
    seen: dict[str, str] = {}

    async def handler(method, url, **kwargs):
        seen["url"] = url
        return _resp(method, url, 200, content=b"ok", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)

    cfg.maps.planet_basemap_base_url = "https://tiles.planet.com/basemaps/v1/planet-tiles/"
    ok = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert ok.status_code == 200
    assert "planet-tiles//" not in seen["url"]

    cfg.maps.planet_basemap_base_url = "  "
    bad = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert bad.status_code == 500
    assert bad.json()["detail"]["code"] == "PLANET_MISCONFIGURED"


def test_planet_template_unknown_placeholder_500(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    cfg = client.app.dependency_overrides[get_config]()
    cfg.maps.planet_tile_path_template = "{base}/{mosaic}/{unknown}/{z}/{x}/{y}.png"

    resp = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert resp.status_code == 500
    assert resp.json()["detail"]["code"] == "PLANET_MISCONFIGURED"


def test_planet_template_value_error_500(client, monkeypatch):
    _seed_planet_env(monkeypatch)
    cfg = client.app.dependency_overrides[get_config]()
    cfg.maps.planet_tile_path_template = "{base}/{mosaic}/{z"

    resp = client.get("/api/basemap/planet/tiles/5/4/3?ym=2024-06")
    assert resp.status_code == 500
    assert resp.json()["detail"]["code"] == "PLANET_MISCONFIGURED"


def test_planet_cache_limits_are_bounded(client):
    from app.api.routers import basemap

    cfg = client.app.dependency_overrides[get_config]()
    cfg.maps.planet_tile_cache_ttl_s = 10**9
    cfg.maps.planet_tile_cache_max_entries = 10**9
    ttl, max_entries = basemap._planet_cache_limits(cfg)
    assert ttl == basemap.PLANET_CACHE_TTL_MAX_S
    assert max_entries == basemap.PLANET_CACHE_MAX_ENTRIES_MAX

    cfg.maps.planet_tile_cache_ttl_s = -99
    cfg.maps.planet_tile_cache_max_entries = -3
    ttl, max_entries = basemap._planet_cache_limits(cfg)
    assert ttl == basemap.PLANET_CACHE_TTL_MIN_S
    assert max_entries == basemap.PLANET_CACHE_MAX_ENTRIES_MIN
