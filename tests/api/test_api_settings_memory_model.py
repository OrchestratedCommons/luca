# SPDX-License-Identifier: Apache-2.0

"""Tests for the memory settings model: host ceiling, OS reserve, app minimum, allocation and max-cells bounds.

The host ceiling is detected read-only, with an explicit override (or an entered value when the probe cannot
determine one). The OS reserve is editable (default max(3 GB, 10 % of host)). The provisional app minimum
(2.0 GB) is a floor with a warning, never a block. The allocation is bounded to ceiling minus reserve, and max
cells to the share-derived headroom. Every bound is enforced server-side with a 422 that names the key and
the bound, and the editable values persist in the runtime overlay under allowlisted keys.

The host probe is monkeypatched so the verdicts are deterministic on any CI host.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from app.config import load_config
import app.runtime_settings as runtime_settings

GIB = 1024**3


def _write_yaml(path: Path, payload: dict) -> None:
    path.write_text(yaml.safe_dump(payload), encoding="utf-8")


def _config_payload(tmp_path: Path, *, memory_budget_gb: float = 1.5) -> dict:
    return {
        "datasets": {"uris": {}},
        "analysis": {
            "memory_budget_gb": memory_budget_gb,
            "grid_max_cells": 40000,
            "zoom_adaptive": {"max_cells_ceiling": 200000},
        },
        "runtime": {"overlay_path": str((tmp_path / "runtime-overlay.yaml").resolve())},
        "security": {
            "secret_key_file": str((tmp_path / "secret.key").resolve()),
            "secret_store_dir": str((tmp_path / "secrets.d").resolve()),
        },
        "output": {"duckdb_path": str((tmp_path / "test.duckdb").resolve())},
        "ingest": {"async_upload": {"enabled": False}},
        "viz_worker": {"enabled": False, "poll_interval_s": 0},
    }


def _detected(gb: float) -> runtime_settings.HostLimitResolution:
    return runtime_settings.HostLimitResolution(
        state="detected", value_gb=float(gb), probe="cgroup_v2", source_path="/sys/fs/cgroup/memory.max"
    )


def _cannot_determine() -> runtime_settings.HostLimitResolution:
    return runtime_settings.HostLimitResolution(state="cannot_determine", value_gb=None, probe=None, source_path=None)


def _client(tmp_path, monkeypatch, *, host: runtime_settings.HostLimitResolution):
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_router
    from app.api.routers import settings as settings_router

    monkeypatch.setattr(runtime_settings, "probe_host_memory_limit", lambda **_kw: host)
    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(cfg_path, _config_payload(tmp_path))
    cfg_path_str = str(cfg_path)
    loader = lru_cache()(lambda: load_config(cfg_path_str))
    monkeypatch.setattr(deps, "get_config", loader)
    client = TestClient(create_app())
    client.app.dependency_overrides[settings_router.get_config] = loader
    client.app.dependency_overrides[lists_router.get_config] = loader
    return client, cfg_path, tmp_path / "runtime-overlay.yaml"


@pytest.fixture
def host16(tmp_path, monkeypatch):
    return _client(tmp_path, monkeypatch, host=_detected(16.0))


@pytest.fixture
def host_unknown(tmp_path, monkeypatch):
    return _client(tmp_path, monkeypatch, host=_cannot_determine())


def _get(client):
    resp = client.get("/api/settings/memory")
    assert resp.status_code == 200
    return resp.json()


def _overlay(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8")) if path.exists() else {}


# ── GET publishes the bounds ────────────────────────────────────────────────────────────────

def test_get_publishes_the_bounds_with_their_defaults(host16):
    client, _cfg, _overlay_path = host16
    body = _get(client)
    # the detected ceiling is the working ceiling until an override exists
    assert body["host_ceiling_gb"] == 16.0
    assert body["host_ceiling_source"] == "detected"
    assert body["host_limit_override_gb"] is None
    # OS reserve default max(3 GB, 10 % of host) = 3.0 for a 16 GB host
    assert body["os_reserve_gb"] == 3.0
    assert body["os_reserve_default_gb"] == 3.0
    assert body["os_reserve_source"] == "default"
    # the provisional 2.0 GB app minimum is read-only, a floor with a warning
    assert body["app_min_gb"] == 2.0
    assert body["app_min_source"] == "default"
    assert body["app_min_provisional"] is True
    assert body["allocation_below_min"] is True  # the shipped 1.5 GB sits below 2.0
    # the allocation bound = ceiling - reserve
    assert body["allocation_max_gb"] == 13.0
    assert body["allocation_exceeds_max"] is False


def test_os_reserve_default_is_ten_percent_on_a_large_host(tmp_path, monkeypatch):
    client, _cfg, _ov = _client(tmp_path, monkeypatch, host=_detected(40.0))
    body = _get(client)
    assert body["os_reserve_default_gb"] == pytest.approx(4.0)
    assert body["os_reserve_gb"] == pytest.approx(4.0)
    assert body["allocation_max_gb"] == pytest.approx(36.0)


def test_unknown_host_has_no_ceiling_and_no_allocation_max(host_unknown):
    client, _cfg, _ov = host_unknown
    body = _get(client)
    assert body["host_ceiling_gb"] is None
    assert body["host_ceiling_source"] == "unknown"
    assert body["allocation_max_gb"] is None
    assert body["os_reserve_gb"] == 3.0  # max(3, 10 % of an unknown host) = the 3 GB floor
    assert body["cap_vs_host"] == "unknown"


# ── Detected limit is read-only; an explicit override wins; "use detected" clears it ───────

def test_override_below_the_detected_limit_wins_persists_and_clears(host16):
    client, cfg_path, overlay_path = host16
    put = client.put("/api/settings/memory", json={"host_limit_gb": 8.0})
    assert put.status_code == 200
    body = put.json()
    assert body["host_ceiling_gb"] == 8.0
    assert body["host_ceiling_source"] == "override"
    assert body["host_limit_override_gb"] == 8.0
    assert body["allocation_max_gb"] == 5.0  # 8 - max(3, 0.8)
    assert _overlay(overlay_path) == {"analysis": {"host_limit_gb": 8.0}}
    # survives a full reload
    reloaded = load_config(str(cfg_path))
    assert reloaded.runtime_resolution.bounds.host_ceiling_gb == 8.0
    assert reloaded.runtime_resolution.bounds.host_ceiling_source == "override"

    # "Use detected" is the one clear operation: it removes the key and the detected value is the ceiling again
    cleared = client.put("/api/settings/memory", json={"clear_host_limit": True})
    assert cleared.status_code == 200
    assert cleared.json()["host_ceiling_source"] == "detected"
    assert cleared.json()["host_ceiling_gb"] == 16.0
    assert "host_limit_gb" not in _overlay(overlay_path).get("analysis", {})


def test_override_above_the_detected_limit_is_422_and_writes_nothing(host16):
    client, _cfg, overlay_path = host16
    before = overlay_path.read_bytes() if overlay_path.exists() else None
    put = client.put("/api/settings/memory", json={"host_limit_gb": 20.0})
    assert put.status_code == 422
    assert "host_limit_gb" in put.text and "detected" in put.text
    after = overlay_path.read_bytes() if overlay_path.exists() else None
    assert after == before


def test_entered_ceiling_when_the_probe_cannot_determine_one(host_unknown):
    client, _cfg, overlay_path = host_unknown
    put = client.put("/api/settings/memory", json={"host_limit_gb": 12.0})
    assert put.status_code == 200
    body = put.json()
    assert body["host_ceiling_gb"] == 12.0
    assert body["host_ceiling_source"] == "entered"
    assert body["allocation_max_gb"] == 9.0
    assert _overlay(overlay_path)["analysis"]["host_limit_gb"] == 12.0


# ── The OS reserve is editable and persisted ──────────────────────────────────────────────

def test_os_reserve_is_editable_persists_and_survives_reload(host16):
    client, cfg_path, overlay_path = host16
    put = client.put("/api/settings/memory", json={"os_reserve_gb": 4.0})
    assert put.status_code == 200
    body = put.json()
    assert body["os_reserve_gb"] == 4.0 and body["os_reserve_source"] == "overlay"
    assert body["os_reserve_default_gb"] == 3.0  # the default is still published beside the override
    assert body["allocation_max_gb"] == 12.0
    assert body["allocation_below_min"] is True  # 1.5 < 2.0 — a warning flag, the PUT succeeded
    assert _overlay(overlay_path) == {"analysis": {"os_reserve_gb": 4.0}}
    reloaded = load_config(str(cfg_path))
    assert reloaded.runtime_resolution.bounds.os_reserve_gb == 4.0


# ── The recommended app minimum is read-only config ───────────────────────────────────────

def test_app_min_gb_is_refused_by_the_put_and_never_written(host16):
    client, _cfg, overlay_path = host16
    resp = client.put("/api/settings/memory", json={"app_min_gb": 3.0})
    assert resp.status_code == 422
    assert "app_min_gb" in resp.text
    # alongside a valid key it still refuses the whole body (nothing is written)
    resp2 = client.put("/api/settings/memory", json={"os_reserve_gb": 4.0, "app_min_gb": 3.0})
    assert resp2.status_code == 422
    assert not overlay_path.exists()
    body = _get(client)
    assert body["app_min_gb"] == 2.0 and body["app_min_source"] == "default" and body["app_min_provisional"] is True


def test_app_min_comes_from_config_and_the_warning_compares_against_it(tmp_path, monkeypatch):
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_router
    from app.api.routers import settings as settings_router

    monkeypatch.setattr(runtime_settings, "probe_host_memory_limit", lambda **_kw: _detected(16.0))
    cfg_path = tmp_path / "prod.yaml"
    payload = _config_payload(tmp_path)
    payload["analysis"]["app_min_gb"] = 2.5
    _write_yaml(cfg_path, payload)
    cfg_path_str = str(cfg_path)
    loader = lru_cache()(lambda: load_config(cfg_path_str))
    monkeypatch.setattr(deps, "get_config", loader)
    client = TestClient(create_app())
    client.app.dependency_overrides[settings_router.get_config] = loader
    client.app.dependency_overrides[lists_router.get_config] = loader

    body = _get(client)
    assert body["app_min_gb"] == 2.5
    assert body["app_min_source"] == "config"
    assert body["app_min_provisional"] is False
    assert body["allocation_below_min"] is True  # 1.5 < 2.5 (the warning still compares against the config value)
    ok = client.put("/api/settings/memory", json={"memory_budget_gb": 3.0})
    assert ok.status_code == 200
    assert ok.json()["allocation_below_min"] is False
    meta = client.get("/api/meta").json()["memory"]
    assert meta["app_min_gb"] == 2.5 and meta["app_min_source"] == "config"


@pytest.mark.parametrize("bad", [0, -1, "abc"])
def test_a_bad_config_app_min_gb_refuses_the_config_at_load(tmp_path, monkeypatch, bad):
    # the read-only minimum is authoritative: a non-positive or non-numeric config value is refused
    # by name at load, never propagated into the bounds
    monkeypatch.setattr(runtime_settings, "probe_host_memory_limit", lambda **_kw: _detected(16.0))
    cfg_path = tmp_path / "prod.yaml"
    payload = _config_payload(tmp_path)
    payload["analysis"]["app_min_gb"] = bad
    _write_yaml(cfg_path, payload)
    with pytest.raises(Exception, match="app_min_gb"):
        load_config(str(cfg_path))


def test_a_stale_overlay_app_min_gb_is_ignored_at_load_and_dropped_by_the_next_apply(host16):
    client, cfg_path, overlay_path = host16
    # an overlay written by an earlier version carries the retired key beside a live one
    _write_yaml(overlay_path, {"analysis": {"os_reserve_gb": 4.0, "app_min_gb": 3.0}})
    reloaded = load_config(str(cfg_path))  # tolerated: the overlay still loads (never schema_violation)
    assert reloaded.runtime_resolution.bounds.os_reserve_gb == 4.0
    assert reloaded.runtime_resolution.bounds.app_min_gb == 2.0  # the stale value is NOT read
    assert reloaded.runtime_resolution.bounds.app_min_source == "default"
    # the next Apply (any write) drops the key and keeps the live ones
    resp = client.put("/api/settings/memory", json={"memory_budget_gb": 2.0})
    assert resp.status_code == 200
    stored = _overlay(overlay_path)["analysis"]
    assert "app_min_gb" not in stored
    assert stored["os_reserve_gb"] == 4.0 and stored["memory_budget_gb"] == 2.0


def test_os_reserve_at_or_above_the_ceiling_is_422(host16):
    client, _cfg, _ov = host16
    assert client.put("/api/settings/memory", json={"os_reserve_gb": 16.0}).status_code == 422
    resp = client.put("/api/settings/memory", json={"os_reserve_gb": 17.0})
    assert resp.status_code == 422
    assert "os_reserve_gb" in resp.text


@pytest.mark.parametrize("payload", [{"host_limit_gb": 0}, {"os_reserve_gb": -1}, {"app_min_gb": 0}, {"host_limit_gb": "abc"}])
def test_non_positive_bound_values_are_422(host16, payload):
    client, _cfg, _ov = host16
    assert client.put("/api/settings/memory", json=payload).status_code == 422


# ── The allocation bound and the app minimum, enforced server-side ────────────────────────

def test_allocation_above_ceiling_minus_reserve_is_422_at_the_bound_is_200(host16):
    client, _cfg, overlay_path = host16
    refused = client.put("/api/settings/memory", json={"memory_budget_gb": 14.0})
    assert refused.status_code == 422
    assert "memory_budget_gb" in refused.text and "OS reserve" in refused.text
    assert not overlay_path.exists() or "memory_budget_gb" not in _overlay(overlay_path).get("analysis", {})
    ok = client.put("/api/settings/memory", json={"memory_budget_gb": 13.0})
    assert ok.status_code == 200
    assert ok.json()["memory_budget_gb"] == 13.0
    assert ok.json()["allocation_exceeds_max"] is False


def test_raising_the_reserve_past_the_current_allocation_is_422(host16):
    client, _cfg, _ov = host16
    assert client.put("/api/settings/memory", json={"memory_budget_gb": 12.0}).status_code == 200
    # 16 - 5 = 11 < 12: the bound must hold AFTER the write, whichever key moved
    refused = client.put("/api/settings/memory", json={"os_reserve_gb": 5.0})
    assert refused.status_code == 422
    assert "memory_budget_gb" in refused.text


def test_allocation_below_the_app_minimum_is_accepted_and_flagged(host16):
    client, _cfg, _ov = host16
    ok = client.put("/api/settings/memory", json={"memory_budget_gb": 1.0})
    assert ok.status_code == 200
    assert ok.json()["allocation_below_min"] is True
    ok2 = client.put("/api/settings/memory", json={"memory_budget_gb": 2.5})
    assert ok2.json()["allocation_below_min"] is False


# ── Max cells above the headroom is refused (not silently clamped) ────────────────────────

def test_max_cells_above_the_headroom_is_422_and_at_the_headroom_is_200(host16):
    client, _cfg, overlay_path = host16
    headroom = _get(client)["memory_headroom"]
    refused = client.put("/api/settings/memory", json={"max_cells_native": headroom + 1})
    assert refused.status_code == 422
    assert "max_cells_native" in refused.text and "headroom" in refused.text
    assert not overlay_path.exists() or "zoom_adaptive" not in _overlay(overlay_path).get("analysis", {})
    ok = client.put("/api/settings/memory", json={"max_cells_native": headroom})
    assert ok.status_code == 200
    assert ok.json()["max_cells_native"] == headroom
    assert ok.json()["max_cells_native_clamped"] is False


def test_max_cells_is_checked_against_the_allocation_supplied_in_the_same_put(host16):
    client, _cfg, _ov = host16
    headroom_at_1_5 = _get(client)["memory_headroom"]
    # alone: refused; together with a doubled allocation: within the new headroom
    assert client.put("/api/settings/memory", json={"max_cells_native": headroom_at_1_5 + 1}).status_code == 422
    ok = client.put("/api/settings/memory", json={"memory_budget_gb": 3.0, "max_cells_native": headroom_at_1_5 + 1})
    assert ok.status_code == 200
    assert ok.json()["memory_headroom"] >= headroom_at_1_5 + 1


# ── The overlay allowlist holds exactly the listed keys; a bad value rejects the overlay loudly ──

def test_overlay_allowlist_is_exactly_the_five_keys():
    fields = set(runtime_settings.RuntimeOverlayAnalysis.model_fields)
    assert fields == {"memory_budget_gb", "zoom_adaptive", "host_limit_gb", "os_reserve_gb", "app_min_gb"}


def test_a_bad_bound_value_in_the_overlay_rejects_the_overlay_at_load(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime_settings, "probe_host_memory_limit", lambda **_kw: _detected(16.0))
    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(cfg_path, _config_payload(tmp_path))
    _write_yaml(tmp_path / "runtime-overlay.yaml", {"analysis": {"os_reserve_gb": -1}})
    with pytest.raises(ValueError, match="schema_violation"):
        load_config(str(cfg_path))


def test_meta_publishes_the_same_bounds(host16):
    client, _cfg, _ov = host16
    assert client.put("/api/settings/memory", json={"os_reserve_gb": 4.0}).status_code == 200
    settings_body = _get(client)
    meta = client.get("/api/meta").json()["memory"]
    for key in ("host_ceiling_gb", "host_ceiling_source", "os_reserve_gb", "app_min_gb", "allocation_max_gb", "allocation_below_min"):
        assert meta[key] == settings_body[key]
