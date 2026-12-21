# SPDX-License-Identifier: Apache-2.0
"""Basemap proxy: /capabilities provider listing and the Google auth probe.

Covers the Google createSession probe (verdict caching, fail-open on indeterminate
results, deauthorization on 403) and the configured/disabled state reported for each
provider. Shared fixtures and helpers live in tests/api/test_basemap_proxy.py.
"""
import asyncio
import logging
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from app.api.deps import get_config
from app.api.main import create_app
from app.config import AppConfig, DatasetConfig, MapsConfig, OutputConfig, SecurityConfig

from tests.api.test_basemap_proxy import (  # noqa: F401
    FAKE_KEY,
    FAKE_SAT_KEY,
    PLANET_KEY,
    PLANET_USER,
    SAT_TEMPLATE,
    _MockAsyncClient,
    _clear_google_session_cache,
    _patch_upstream_client,
    _resp,
    _seed_default_google_env,
    _seed_planet_env,
    client,
)


def test_capabilities_planet_configured_true_when_key_present(client, monkeypatch):
    async def handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    monkeypatch.delenv("PLANET_API_KEY", raising=False)
    without_key = client.get("/api/basemap/capabilities")
    assert without_key.status_code == 200
    providers = {p["id"]: p for p in without_key.json()["providers"]}
    assert providers["planet"]["configured"] is False

    _seed_planet_env(monkeypatch)
    with_key = client.get("/api/basemap/capabilities")
    assert with_key.status_code == 200
    providers = {p["id"]: p for p in with_key.json()["providers"]}
    assert providers["planet"]["configured"] is True


def test_capabilities_lists_google_satellite(client, monkeypatch):
    async def handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/capabilities")
    assert resp.status_code == 200
    providers = {p["id"]: p for p in resp.json()["providers"]}
    assert "google" in providers
    assert "google-satellite" in providers
    assert providers["google"]["configured"] is True
    assert providers["google-satellite"]["configured"] is True


def test_capabilities_disabled_reason_is_absent_except_for_a_turned_off_provider(client, monkeypatch):
    """A provider with nothing to say carries no reason. CDSE is the exception: it has an on/off switch, and a
    turned-off provider names it (`disabled`), so the map's provider list can say WHY it is dark instead of
    reporting a broken server."""
    async def handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/capabilities")
    assert resp.status_code == 200
    reasons = {p["id"]: p.get("disabled_reason") for p in resp.json()["providers"]}
    assert reasons.pop("cdse") == "disabled"
    assert reasons.pop("light") == "unconfigured"   # ships unconfigured: names why it is dark
    assert all(reason is None for reason in reasons.values()), reasons


def test_nc_capabilities_google_403_hidden(client, monkeypatch):
    async def handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 403)
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/capabilities")
    assert resp.status_code == 200
    providers = {p["id"]: p for p in resp.json()["providers"]}
    assert providers["osm"]["configured"] is True
    assert providers["google"]["configured"] is False
    assert providers["google"]["disabled_reason"] == "key_invalid"
    assert providers["google-satellite"]["configured"] is False
    assert providers["google-satellite"]["disabled_reason"] == "key_invalid"


def test_google_probe_invalid_warns_once_per_fingerprint(client, monkeypatch, caplog):
    async def handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 403)
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    with caplog.at_level(logging.WARNING):
        one = client.get("/api/basemap/capabilities")
        two = client.get("/api/basemap/capabilities")

    assert one.status_code == 200
    assert two.status_code == 200
    warns = [r for r in caplog.records if "Google createSession probe rejected key" in r.message]
    assert len(warns) == 1


def test_nc_capabilities_planet_corrupt_ciphertext_hidden(client, monkeypatch, tmp_path, caplog):
    async def handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    cfg = client.app.dependency_overrides[get_config]()
    secrets_dir = tmp_path / "secrets.d"
    secrets_dir.mkdir(parents=True, exist_ok=True)
    (secrets_dir / "planet.enc.json").write_text('{"api_key": "not-a-fernet-token", "username": null}')
    cfg.security.secret_store_dir = str(secrets_dir)
    monkeypatch.delenv("PLANET_API_KEY", raising=False)

    with caplog.at_level(logging.ERROR):
        resp = client.get("/api/basemap/capabilities")

    assert resp.status_code == 200
    providers = {p["id"]: p for p in resp.json()["providers"]}
    assert providers["planet"]["configured"] is False
    assert providers["planet"]["disabled_reason"] == "key_unreadable"
    assert any("Planet stored credential unreadable" in rec.message for rec in caplog.records)


def test_nc_createsession_403_deauthorizes_capabilities(client, monkeypatch):
    async def handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 403)
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    tile = client.get("/api/basemap/google/tiles/5/4/3")
    assert tile.status_code == 502

    async def no_probe_handler(method, url, **kwargs):
        if "createSession" in url:
            raise AssertionError("unexpected createSession probe")
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, no_probe_handler)

    caps = client.get("/api/basemap/capabilities")
    assert caps.status_code == 200
    providers = {p["id"]: p for p in caps.json()["providers"]}
    assert providers["google"]["configured"] is False
    assert providers["google"]["disabled_reason"] == "key_invalid"


def test_nc_tile_second_403_deauthorizes_capabilities(client, monkeypatch):
    seen = {"create": 0, "tile": 0}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            seen["create"] += 1
            return _resp(method, url, 200, json={"session": f"S{seen['create']}", "expiry": "2099-01-01T00:00:00Z"})
        if "/2dtiles/" in url:
            seen["tile"] += 1
            return _resp(method, url, 403)
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    tile = client.get("/api/basemap/google/tiles/5/4/3")
    assert tile.status_code == 502
    assert seen["create"] == 2

    async def no_probe_handler(method, url, **kwargs):
        if "createSession" in url:
            raise AssertionError("unexpected createSession probe")
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, no_probe_handler)

    caps = client.get("/api/basemap/capabilities")
    assert caps.status_code == 200
    providers = {p["id"]: p for p in caps.json()["providers"]}
    assert providers["google"]["configured"] is False
    assert providers["google"]["disabled_reason"] == "key_invalid"


def test_tile_second_500_does_not_deauthorize(client, monkeypatch):
    seen = {"create": 0, "tile": 0}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            seen["create"] += 1
            return _resp(method, url, 200, json={"session": f"S{seen['create']}", "expiry": "2099-01-01T00:00:00Z"})
        if "/2dtiles/" in url:
            seen["tile"] += 1
            if seen["tile"] == 1:
                return _resp(method, url, 403)
            return _resp(method, url, 500)
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    tile = client.get("/api/basemap/google/tiles/5/4/3")
    assert tile.status_code == 502
    assert seen["create"] == 2

    async def probe_handler(method, url, **kwargs):
        if "createSession" in url:
            seen["create"] += 1
            return _resp(method, url, 200, json={"session": f"S{seen['create']}", "expiry": "2099-01-01T00:00:00Z"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, probe_handler)

    caps = client.get("/api/basemap/capabilities")
    assert caps.status_code == 200
    providers = {p["id"]: p for p in caps.json()["providers"]}
    assert providers["google"]["configured"] is True
    assert seen["create"] == 3


def test_capabilities_probe_success_lists_google_and_prewarms_session(client, monkeypatch):
    seen = {"create": 0, "tile": 0}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            seen["create"] += 1
            return _resp(method, url, 200, json={"session": "S1", "expiry": "2099-01-01T00:00:00Z"})
        if "/2dtiles/" in url:
            seen["tile"] += 1
            assert "session=S1" in url
            return _resp(method, url, 200, content=b"img", headers={"content-type": "image/png"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    caps = client.get("/api/basemap/capabilities")
    assert caps.status_code == 200
    providers = {p["id"]: p for p in caps.json()["providers"]}
    assert providers["google"]["configured"] is True
    assert providers["google-satellite"]["configured"] is True

    tile = client.get("/api/basemap/google/tiles/5/4/3")
    assert tile.status_code == 200
    assert seen["create"] == 1


def test_capabilities_probe_verdict_cached(client, monkeypatch):
    seen = {"create": 0}

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            seen["create"] += 1
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    first = client.get("/api/basemap/capabilities")
    second = client.get("/api/basemap/capabilities")
    assert first.status_code == 200
    assert second.status_code == 200
    assert seen["create"] == 1


@pytest.mark.parametrize("mode", ["connect", "500", "429"])
def test_capabilities_probe_indeterminate_fails_open(client, monkeypatch, mode):
    async def handler(method, url, **kwargs):
        if "createSession" not in url:
            raise AssertionError(url)
        if mode == "connect":
            raise httpx.ConnectError("boom", request=httpx.Request(method, url))
        if mode == "500":
            return _resp(method, url, 500)
        return _resp(method, url, 429)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/capabilities")
    assert resp.status_code == 200
    providers = {p["id"]: p for p in resp.json()["providers"]}
    assert providers["google"]["configured"] is True
    assert providers["google"]["disabled_reason"] is None


def test_capabilities_probe_malformed_2xx_fails_open(client, monkeypatch):
    async def handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 200, json={"nope": 1})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/capabilities")
    assert resp.status_code == 200
    providers = {p["id"]: p for p in resp.json()["providers"]}
    assert providers["google"]["configured"] is True
    assert providers["google"]["disabled_reason"] is None


def test_capabilities_no_key_no_probe(monkeypatch, tmp_path):
    from fastapi.testclient import TestClient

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
    app.dependency_overrides[get_config] = lambda: cfg

    async def no_upstream():
        raise AssertionError("unexpected upstream call")

    monkeypatch.delenv("GOOGLE_MAPS_API_KEY", raising=False)
    monkeypatch.setattr("app.api.routers.basemap._get_upstream_client", no_upstream)

    client = TestClient(app)
    resp = client.get("/api/basemap/capabilities")
    assert resp.status_code == 200
    providers = {p["id"]: p for p in resp.json()["providers"]}
    assert providers["google"]["configured"] is False
    assert providers["google"]["disabled_reason"] is None


def test_capabilities_probe_disabled_kill_switch(client, monkeypatch):
    cfg = client.app.dependency_overrides[get_config]()
    cfg.maps.google_auth_probe_enabled = False

    async def handler(method, url, **kwargs):
        raise AssertionError("probe disabled; no upstream call expected")

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/capabilities")
    assert resp.status_code == 200
    providers = {p["id"]: p for p in resp.json()["providers"]}
    assert providers["google"]["configured"] is True
    assert providers["google"]["disabled_reason"] is None


def test_capabilities_key_change_invalidates_probe_cache(client, monkeypatch):
    first_seen = {"create": 0}

    async def first_handler(method, url, **kwargs):
        if "createSession" in url:
            first_seen["create"] += 1
            return _resp(method, url, 403)
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, first_handler)
    first = client.get("/api/basemap/capabilities")
    assert first.status_code == 200
    first_providers = {p["id"]: p for p in first.json()["providers"]}
    assert first_providers["google"]["configured"] is False
    assert first_seen["create"] == 1

    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", "FAKE-KEY-ROTATED")
    second_seen = {"create": 0}

    async def second_handler(method, url, **kwargs):
        if "createSession" in url:
            second_seen["create"] += 1
            return _resp(method, url, 200, json={"session": "S2", "expiry": "2099-01-01T00:00:00Z"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, second_handler)
    second = client.get("/api/basemap/capabilities")
    assert second.status_code == 200
    second_providers = {p["id"]: p for p in second.json()["providers"]}
    assert second_providers["google"]["configured"] is True
    assert second_seen["create"] == 1


def test_google_yaml_key_is_ignored_warn_once(client, monkeypatch, caplog):
    from app.api.routers import basemap

    cfg = client.app.dependency_overrides[get_config]()
    cfg.maps.google_maps_js_api_key = "STALE-YAML-KEY"
    monkeypatch.setenv("GOOGLE_MAPS_API_KEY", "ENV-WINS")

    with caplog.at_level(logging.WARNING):
        assert basemap._google_api_key(cfg) == "ENV-WINS"
        assert basemap._google_api_key(cfg) == "ENV-WINS"

    warns = [r for r in caplog.records if "deprecated and ignored" in r.message]
    assert len(warns) == 1


def test_google_resolution_signature_is_key_fingerprint_only(client):
    from app.api.routers import basemap

    cfg = client.app.dependency_overrides[get_config]()
    sig_before = basemap._google_resolution_signature("same-key")

    cfg.maps.google_tile_base_url = "https://another.example/v1"
    cfg.maps.google_auth_probe_fail_ttl_s = 999
    sig_after = basemap._google_resolution_signature("same-key")

    assert sig_before == sig_after


def test_capabilities_fail_ttl_expiry_reprobes(client, monkeypatch):
    from app.api.routers import basemap

    cfg = client.app.dependency_overrides[get_config]()

    async def first_handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 403)
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, first_handler)
    first = client.get("/api/basemap/capabilities")
    assert first.status_code == 200

    key = FAKE_KEY
    base = (cfg.maps.google_tile_base_url or "https://tile.googleapis.com/v1").rstrip("/")
    cache_key = basemap._google_auth_cache_key(key, base)
    basemap._GOOGLE_AUTH_CACHE[cache_key].expiry = datetime.now(timezone.utc) - timedelta(seconds=1)

    seen = {"create": 0}

    async def second_handler(method, url, **kwargs):
        if "createSession" in url:
            seen["create"] += 1
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, second_handler)
    second = client.get("/api/basemap/capabilities")
    assert second.status_code == 200
    providers = {p["id"]: p for p in second.json()["providers"]}
    assert providers["google"]["configured"] is True
    assert seen["create"] == 1


def test_capabilities_satellite_unconfigured_flag_false(client, monkeypatch):
    cfg = client.app.dependency_overrides[get_config]()
    cfg.maps.satellite_tiles_url_template = None
    cfg.maps.satellite_tiles_api_key = None
    cfg.maps.satellite_tiles_attribution = None
    monkeypatch.delenv("SATELLITE_TILES_API_KEY", raising=False)

    async def handler(method, url, **kwargs):
        if "createSession" in url:
            return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
        raise AssertionError(url)

    _patch_upstream_client(monkeypatch, handler)

    resp = client.get("/api/basemap/capabilities")
    assert resp.status_code == 200
    providers = {p["id"]: p for p in resp.json()["providers"]}
    assert providers["satellite"]["configured"] is False
    assert providers["satellite"]["disabled_reason"] == "unconfigured"


def test_tile_deauthorize_wins_over_inflight_probe(tmp_path):
    from app.api.routers import basemap

    cfg = AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path="unused.duckdb"),
        maps=MapsConfig(google_maps_js_api_key=None),
        security=SecurityConfig(
            secret_key_file=str(tmp_path / "secret.key"),
            secret_store_dir=str(tmp_path / "secrets.d"),
        ),
    )

    async def scenario() -> None:
        basemap._GOOGLE_AUTH_CACHE.clear()
        basemap._GOOGLE_AUTH_LOCK = asyncio.Lock()

        release = asyncio.Event()
        seen = {"create": 0}

        async def handler(method, url, **kwargs):
            if "createSession" in url:
                seen["create"] += 1
                await release.wait()
                return _resp(method, url, 200, json={"session": "S", "expiry": "2099-01-01T00:00:00Z"})
            raise AssertionError(url)

        client = _MockAsyncClient(handler)
        probe_task = asyncio.create_task(basemap._google_key_authorized(client, cfg, FAKE_KEY))

        for _ in range(100):
            if seen["create"] == 1:
                break
            await asyncio.sleep(0.01)
        assert seen["create"] == 1

        async def write_definitive_negative() -> None:
            _, fail_ttl, _ = basemap._google_probe_limits(cfg)
            base = (cfg.maps.google_tile_base_url or "https://tile.googleapis.com/v1").rstrip("/")
            cache_key = basemap._google_auth_cache_key(FAKE_KEY, base)
            async with basemap._GOOGLE_AUTH_LOCK:
                basemap._auth_cache_put(cache_key, False, fail_ttl)

        write_task = asyncio.create_task(write_definitive_negative())
        await asyncio.sleep(0)
        assert not write_task.done()

        release.set()
        assert await probe_task is True
        await write_task

        base = (cfg.maps.google_tile_base_url or "https://tile.googleapis.com/v1").rstrip("/")
        cache_key = basemap._google_auth_cache_key(FAKE_KEY, base)
        assert basemap._GOOGLE_AUTH_CACHE[cache_key].authorized is False

        assert await basemap._google_key_authorized(client, cfg, FAKE_KEY) is False
        assert seen["create"] == 1

    asyncio.run(scenario())
