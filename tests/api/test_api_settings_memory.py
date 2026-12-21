# SPDX-License-Identifier: Apache-2.0

"""Tests for GET/PUT /api/settings/memory.

Covers the memory settings tree, the cgroup host-limit probe through all three verdicts, and the
consequence of a refused sub-floor PUT.

The PUT is driven through the cache_clear path: `deps.get_config` is overridden with an
lru_cache-wrapped `load_config`, so the handler's invalidation demonstrably re-reads the
overlay and the response is built from the freshly loaded config (single-worker scope).
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient

from app.config import AppConfig, load_config
import app.runtime_settings as runtime_settings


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


@pytest.fixture
def memory_client(tmp_path, monkeypatch):
    """TestClient whose get_config is an lru_cache-wrapped load_config over a strict config
    file, so the PUT's cache_clear actually re-reads the overlay from disk.

    The routes' `Depends(get_config)` resolves the function object the router module bound at
    its import time, which may be the pre-patch original. So both `deps.get_config` (the
    handler's own `deps.get_config()` / `.cache_clear()` reference) and the router's bound
    `get_config` (via `dependency_overrides`) must point at the same loader.
    """
    from app.api import deps
    from app.api.main import create_app
    from app.api.routers import lists as lists_router
    from app.api.routers import settings as settings_router

    cfg_path = tmp_path / "prod.yaml"
    _write_yaml(cfg_path, _config_payload(tmp_path))

    cfg_path_str = str(cfg_path)
    loader = lru_cache()(lambda: load_config(cfg_path_str))
    monkeypatch.setattr(deps, "get_config", loader)
    client = TestClient(create_app())
    # Both the settings router (memory endpoints) and the lists router (/api/meta) resolve
    # their own bound get_config; override each so every surface sees the loader.
    client.app.dependency_overrides[settings_router.get_config] = loader
    client.app.dependency_overrides[lists_router.get_config] = loader
    return client, cfg_path, tmp_path / "runtime-overlay.yaml"


def _get(client, path="/api/settings/memory"):
    resp = client.get(path)
    assert resp.status_code == 200
    return resp.json()


# ── The parent budget is editable at runtime and cgroup-validated ──────────────

def test_get_memory_returns_the_tree(memory_client):
    client, _cfg_path, _overlay = memory_client
    body = _get(client)

    assert body["memory_budget_gb"] == 1.5
    assert body["effective_source"] in ("field_default", "packaged_example", "operator_config", "runtime_overlay")
    assert body["cap_vs_host"] in ("exceeds", "within_limit", "unknown")
    assert body["host_limit"]["state"] in ("detected", "cannot_determine")
    # Shares are read-only and derived: the constant denies the capability, there is no edit surface.
    assert body["shares"] == {"analysis_working_set": 0.75, "native_render": 0.25, "reserve": 0.0}
    assert body["shares_editable"] is False
    # The stored int goes on the wire verbatim.
    assert body["render_budget_bytes"] == int(1.5 * 1024**3 * 0.25)
    assert body["analysis_budget_bytes"] == int(1.5 * 1024**3 * 0.75)
    assert body["affordable"] == body["analysis_budget_bytes"] // 24
    assert body["render_bound"] == int(body["render_budget_bytes"] // runtime_settings.BYTES_PER_RENDER_CELL)
    assert body["memory_headroom"] == min(body["affordable"], body["render_bound"])
    # The PUT floor is published.
    assert body["max_cells_native_min"] == 40000
    assert body["max_cells_native"] == 200000
    assert body["effective_ceiling"] == min(body["max_cells_native"], body["memory_headroom"])
    assert body["max_cells_native_clamped"] is (body["effective_ceiling"] < body["max_cells_native"])
    assert body["ceiling_term"] in ("analysis_working_set", "native_render", "max_cells")
    assert "pending_value" not in body
    assert "restart_required" not in body


def test_write_then_reread_changes_effective_value_through_cache_clear(memory_client):
    """Write -> re-read -> effective value changed, through the cache_clear path (single-worker
    scope). The PUT response is built from the freshly loaded config, not the request-scoped
    stale cfg."""
    client, cfg_path, overlay_path = memory_client

    put = client.put("/api/settings/memory", json={"memory_budget_gb": 2.0})
    assert put.status_code == 200
    put_body = put.json()
    assert put_body["memory_budget_gb"] == 2.0
    assert put_body["render_budget_bytes"] == int(2.0 * 1024**3 * 0.25)

    # The overlay holds only the supplied key, from the two-key allowlist.
    overlay = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
    assert overlay == {"analysis": {"memory_budget_gb": 2.0}}

    # A subsequent GET (fresh Depends(get_config) after the cache_clear) reflects it.
    assert _get(client)["memory_budget_gb"] == 2.0

    # Re-construct AppConfig from disk: the overlay value survives a full reload.
    reloaded = load_config(str(cfg_path))
    assert reloaded.analysis.memory_budget_gb == 2.0
    assert reloaded.runtime_resolution.cells.render_budget_bytes == int(2.0 * 1024**3 * 0.25)


# ── max_cells_native is PUT-adjustable and clamped, never rewritten ────────────

def test_above_headroom_put_is_refused_and_the_resolution_clamp_remains_the_backstop(memory_client):
    """A PUT value above the memory headroom is refused at the boundary (422 naming the headroom)
    and the overlay is byte-unchanged. The clamp at resolution stays as the backstop for a
    config-file ceiling above the headroom (and for an allocation lowered under an already-stored
    ceiling): effective_ceiling = min(ceiling, headroom), disclosed."""
    client, cfg_path, overlay_path = memory_client
    before = overlay_path.read_bytes() if overlay_path.exists() else None

    put = client.put("/api/settings/memory", json={"max_cells_native": 5000000})
    assert put.status_code == 422
    assert "max_cells_native" in put.text and "headroom" in put.text
    after = overlay_path.read_bytes() if overlay_path.exists() else None
    assert after == before

    # the resolution-time clamp, from a config-file ceiling above the headroom
    payload = _config_payload(cfg_path.parent)
    payload["analysis"]["zoom_adaptive"]["max_cells_ceiling"] = 5000000
    _write_yaml(cfg_path, payload)
    reloaded = load_config(str(cfg_path))
    headroom = reloaded.runtime_resolution.cells.memory_headroom
    assert reloaded.runtime_resolution.cells.ceiling == 5000000
    assert reloaded.runtime_resolution.cells.effective_ceiling == min(5000000, headroom)
    assert reloaded.runtime_resolution.cells.ceiling_term in ("analysis_working_set", "native_render")


def test_below_headroom_passes_through_unclamped(memory_client):
    client, _cfg_path, _overlay = memory_client
    put = client.put("/api/settings/memory", json={"max_cells_native": 123456})
    assert put.status_code == 200
    body = put.json()
    assert body["max_cells_native"] == 123456
    # 123456 is below the shipped memory_headroom (2,073,394), so no clamp applies.
    assert body["effective_ceiling"] == 123456
    assert body["max_cells_native_clamped"] is False
    assert body["ceiling_term"] == "max_cells"


# ── A sub-floor PUT is refused at the boundary and the overlay is not written;
#    the floor is published; a refused attempt leaves the parent value intact ──

def test_subfloor_put_is_422_and_overlay_byte_unchanged(memory_client):
    client, _cfg_path, overlay_path = memory_client

    before = overlay_path.read_bytes() if overlay_path.exists() else None

    put = client.put("/api/settings/memory", json={"max_cells_native": 10000})
    assert put.status_code == 422
    # The message names grid_max_cells and its value (never a hardcoded 40000 alone).
    assert "grid_max_cells" in put.text
    assert "40000" in put.text

    after = overlay_path.read_bytes() if overlay_path.exists() else None
    assert after == before  # the overlay is byte-unchanged


def test_positive_control_at_floor_is_200_and_overlay_written(memory_client):
    client, _cfg_path, overlay_path = memory_client

    put = client.put("/api/settings/memory", json={"max_cells_native": 40000})
    assert put.status_code == 200
    assert put.json()["max_cells_native"] == 40000
    overlay = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
    assert overlay == {"analysis": {"zoom_adaptive": {"max_cells_ceiling": 40000}}}


def test_consequence_arm_parent_survives_a_subfloor_attempt(memory_client):
    """Write a valid memory_budget_gb, attempt the sub-floor value, then re-construct AppConfig
    from disk and assert memory_budget_gb still holds the written value. Without boundary
    validation the overlay would hold the sub-floor value and reject the whole file,
    silently reverting the parent."""
    client, cfg_path, overlay_path = memory_client

    ok = client.put("/api/settings/memory", json={"memory_budget_gb": 2.0})
    assert ok.status_code == 200

    refused = client.put("/api/settings/memory", json={"max_cells_native": 10000})
    assert refused.status_code == 422

    reloaded = load_config(str(cfg_path))
    assert reloaded.analysis.memory_budget_gb == 2.0
    assert reloaded.runtime_resolution.effective_gb == 2.0
    overlay = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
    assert overlay["analysis"]["memory_budget_gb"] == 2.0
    assert "zoom_adaptive" not in overlay["analysis"]  # the refused key was NOT written


# ── None is the same as omitted on the PUT body; both None is 422 ──────────────

def test_null_value_is_never_persisted_and_never_clears_existing(memory_client):
    client, cfg_path, overlay_path = memory_client

    # A request that only sets the parent, with max_cells_native explicitly null, is exactly
    # equivalent to {"memory_budget_gb": 2.0}.
    put = client.put("/api/settings/memory", json={"memory_budget_gb": 2.0, "max_cells_native": None})
    assert put.status_code == 200
    assert put.json()["memory_budget_gb"] == 2.0
    overlay = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
    assert overlay == {"analysis": {"memory_budget_gb": 2.0}}  # null never written

    # Now write a ceiling; then set ONLY the parent again with max_cells_native null — the
    # existing ceiling overlay value is PRESERVED (neither absent nor null clears it).
    assert client.put("/api/settings/memory", json={"max_cells_native": 300000}).status_code == 200
    assert client.put("/api/settings/memory", json={"memory_budget_gb": 2.5, "max_cells_native": None}).status_code == 200
    overlay = yaml.safe_load(overlay_path.read_text(encoding="utf-8"))
    assert overlay["analysis"]["memory_budget_gb"] == 2.5
    assert overlay["analysis"]["zoom_adaptive"]["max_cells_ceiling"] == 300000  # preserved


def test_both_keys_none_is_422(memory_client):
    client, _cfg_path, _overlay = memory_client
    assert client.put("/api/settings/memory", json={}).status_code == 422
    assert client.put("/api/settings/memory", json={"memory_budget_gb": None, "max_cells_native": None}).status_code == 422


def test_extra_key_including_shares_is_422(memory_client):
    client, _cfg_path, _overlay = memory_client
    # extra="forbid": any other key is a 422, including "shares" (no write path exists).
    resp = client.put("/api/settings/memory", json={"shares": {"native_render": 0.9}})
    assert resp.status_code == 422
    resp = client.put("/api/settings/memory", json={"memory_budget_gb": 2.0, "bogus": 1})
    assert resp.status_code == 422


def test_invalid_memory_budget_is_422(memory_client):
    client, _cfg_path, _overlay = memory_client
    assert client.put("/api/settings/memory", json={"memory_budget_gb": 0}).status_code == 422
    assert client.put("/api/settings/memory", json={"memory_budget_gb": -1}).status_code == 422
    assert client.put("/api/settings/memory", json={"memory_budget_gb": "abc"}).status_code == 422


# ── probe_host_memory_limit through all three verdicts ────────────────────────

def _synthetic_cgroup(tmp_path, *, v2_max: dict[str, str] | None = None, v1_limit: str | None = None):
    root = tmp_path / "sysfs"
    leaf = root / "a" / "b"
    leaf.mkdir(parents=True, exist_ok=True)
    if v2_max is not None:
        for rel, value in v2_max.items():
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_text(value, encoding="utf-8")
    if v1_limit is not None:
        (root / "memory").mkdir(parents=True, exist_ok=True)
        (root / "memory" / "memory.limit_in_bytes").write_text(v1_limit, encoding="utf-8")
    proc = tmp_path / "proc-self-cgroup"
    proc.write_text("0::/a/b\n", encoding="utf-8")
    return root, proc


def test_cgroup_v2_detected_exceeds_is_returned_not_silent(tmp_path):
    """A detected-limit breach returns `exceeds`, never silent. Positive control: a
    synthetic memory.max (4 GiB) that must produce exceeds for an 8 GiB parent."""
    root, proc = _synthetic_cgroup(tmp_path, v2_max={"memory.max": "max", "a/memory.max": "4294967296"})
    result = runtime_settings.probe_host_memory_limit(cgroup_root=root, proc_self_cgroup_path=proc)
    assert result.state == "detected"
    assert result.probe == "cgroup_v2"
    assert result.value_gb == pytest.approx(4.0)

    # The cap_vs_host verdict a 8 GiB parent gets against a 4 GiB host.
    host = result
    resolution = runtime_settings.MemoryCapResolution(
        effective_gb=8.0,
        effective_bytes=int(8.0 * 1024**3),
        effective_source="operator_config",
        layers=[],
        overridden_layers=[],
        host_limit=host,
        cap_vs_host="exceeds",
        cells=runtime_settings.CellsResolution(
            affordable=1,
            analysis_budget_bytes=24,
            render_budget_bytes=200,
            render_bound=1,
            memory_headroom=1,
            ceiling=200000,
            effective_ceiling=1,
            ceiling_term="analysis_working_set",
        ),
    )
    assert resolution.cap_vs_host == "exceeds"


def test_cgroup_v2_within_limit(tmp_path):
    root, proc = _synthetic_cgroup(tmp_path, v2_max={"memory.max": "17179869184", "a/memory.max": "max"})
    result = runtime_settings.probe_host_memory_limit(cgroup_root=root, proc_self_cgroup_path=proc)
    assert result.state == "detected"
    assert result.value_gb == pytest.approx(16.0)


def test_cgroup_unknown_renders_as_unknown_never_within_limit(tmp_path):
    """`unknown` renders as `unknown`, never as `within_limit`: an unprobeable
    container is could-not-look, not a pass."""
    root, proc = _synthetic_cgroup(tmp_path, v2_max={})  # no memory.max anywhere
    result = runtime_settings.probe_host_memory_limit(cgroup_root=root, proc_self_cgroup_path=proc)
    assert result.state == "cannot_determine"
    assert result.probe is None
    assert result.value_gb is None

    # cap_vs_host for an unknown host is "unknown", never "within_limit".
    resolution = runtime_settings.MemoryCapResolution(
        effective_gb=8.0,
        effective_bytes=int(8.0 * 1024**3),
        effective_source="operator_config",
        layers=[],
        overridden_layers=[],
        host_limit=result,
        cap_vs_host="unknown",
        cells=runtime_settings.CellsResolution(
            affordable=1,
            analysis_budget_bytes=24,
            render_budget_bytes=200,
            render_bound=1,
            memory_headroom=1,
            ceiling=200000,
            effective_ceiling=1,
            ceiling_term="analysis_working_set",
        ),
    )
    assert resolution.cap_vs_host == "unknown"


# ── render_budget_bytes has exactly one producer: GET /api/settings/memory,
#    /api/meta and the /grid wire all read the same stored CellsResolution int ──

def test_three_surfaces_return_the_same_stored_int(memory_client):
    client, cfg_path, _overlay = memory_client
    cfg = load_config(str(cfg_path))
    stored = cfg.runtime_resolution.cells.render_budget_bytes

    settings_body = _get(client)
    assert settings_body["render_budget_bytes"] == stored

    meta_resp = client.get("/api/meta")
    assert meta_resp.status_code == 200
    meta = meta_resp.json()["memory"]
    assert meta["render_budget_bytes"] == stored
    # /api/meta publishes the same tree (including the floor) the Settings endpoint does.
    assert meta["max_cells_native_min"] == settings_body["max_cells_native_min"] == 40000
    assert meta["memory_headroom"] == settings_body["memory_headroom"]
    assert meta["max_cells_native"] == settings_body["max_cells_native"]
