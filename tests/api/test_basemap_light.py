# SPDX-License-Identifier: Apache-2.0
"""The keyed `light` basemap (CARTO Positron class): hidden until template, attribution and the deployer's own key exist."""
import pytest

from app.api.deps import get_config
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig, SecurityConfig
from tests.api.test_basemap_proxy import _patch_upstream_client, _resp

LIGHT_KEY = "FAKE-LIGHT-KEY-FOR-CONTROLS"
LIGHT_TEMPLATE = "https://{s}.light.example/light_all/{z}/{x}/{y}.png?key=__APIKEY__"


def _client(tmp_path, **maps):
    from fastapi.testclient import TestClient

    app = create_app()
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=MapsConfig(**maps),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"), secret_store_dir=str(tmp_path / "secrets.d")
        ),
    )
    app.dependency_overrides[get_config] = lambda: cfg
    return TestClient(app)


@pytest.fixture()
def configured(tmp_path, monkeypatch):
    monkeypatch.setenv("LIGHT_TILES_API_KEY", LIGHT_KEY)
    return _client(tmp_path, light_tiles_url_template=LIGHT_TEMPLATE, light_tiles_attribution="© OSM, CARTO")


def _row(client):
    return {p["id"]: p for p in client.get("/api/basemap/capabilities").json()["providers"]}["light"]


def test_hidden_when_unconfigured(tmp_path):
    c = _client(tmp_path)
    row = _row(c)
    assert row["configured"] is False and row["disabled_reason"] == "unconfigured"
    assert row["auth"] == "key" and row["scope"] == "all" and row["temporal"] is False
    assert row["max_native_zoom"] == 20


def test_hidden_without_key_even_with_template(tmp_path):
    c = _client(tmp_path, light_tiles_url_template=LIGHT_TEMPLATE, light_tiles_attribution="x")
    assert _row(c)["configured"] is False


def test_shown_when_configured_and_key_never_in_response(configured):
    resp = configured.get("/api/basemap/capabilities")
    row = _row(configured)
    assert row["configured"] is True and row["attribution"] == "© OSM, CARTO"
    assert LIGHT_KEY not in resp.text


def test_tile_url_has_sentinel_replaced_and_subdomain(configured, monkeypatch):
    seen = []

    async def handler(method, url, **kw):
        seen.append(url)
        return _resp(method, url, 200, content=b"png", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)
    r = configured.get("/api/basemap/light/tiles/5/4/3")
    assert r.status_code == 200 and r.content == b"png"
    # (4+3) % 4 == 3 -> subdomain "d"
    assert seen == [f"https://d.light.example/light_all/5/4/3.png?key={LIGHT_KEY}"]


def test_503_unconfigured(tmp_path):
    r = _client(tmp_path).get("/api/basemap/light/tiles/5/4/3")
    assert r.status_code == 503 and r.json()["detail"]["code"] == "UNCONFIGURED"


def test_osm_and_satellite_unchanged(configured, monkeypatch):
    async def handler(method, url, **kw):
        return _resp(method, url, 200, content=b"osm", headers={"content-type": "image/png"})

    _patch_upstream_client(monkeypatch, handler)
    assert configured.get("/api/basemap/osm/tiles/3/2/1").content == b"osm"
    assert configured.get("/api/basemap/satellite/tiles/3/2/1").status_code == 503


def test_key_from_env_chain_only(tmp_path, monkeypatch):
    monkeypatch.delenv("LIGHT_TILES_API_KEY", raising=False)
    c = _client(tmp_path, light_tiles_url_template=LIGHT_TEMPLATE, light_tiles_attribution="x")
    assert _row(c)["configured"] is False
    monkeypatch.setenv("LIGHT_TILES_API_KEY", LIGHT_KEY)
    assert _row(c)["configured"] is True


def test_secret_provider_row_mirrors_satellite():
    from app.core.secretstore_providers import PROVIDER_FIELDS as P

    sat, light = P["satellite"], P["light"]
    assert light == {**sat, "env_var": "LIGHT_TILES_API_KEY"}
