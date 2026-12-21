# SPDX-License-Identifier: Apache-2.0
"""Tests for the location and list preflight endpoints."""
import pytest


def _override_cfg(demo_db: str, *, memory_budget_gb: float = 1.5, near_fraction: float = 0.8):
    from app.config import AppConfig, AnalysisConfig, DatasetConfig, OutputConfig

    return AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path=demo_db),
        analysis=AnalysisConfig(memory_budget_gb=memory_budget_gb, budget_near_fraction=near_fraction),
    )


def test_location_preflight_ok(client):
    r = client.get("/api/lists/demo-001/results/post2020")
    loc_id = r.json()["rows"][0]["location_id"]

    resp = client.get(f"/api/lists/demo-001/locations/{loc_id}/preflight")
    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == {"est_bytes", "budget_bytes", "state", "cell_count", "n_datasets"}
    assert body["state"] in {"within", "near", "beyond"}
    assert body["budget_bytes"] == int(2.0 * 1024**3)


def test_location_preflight_404(client):
    resp = client.get("/api/lists/nope/locations/999/preflight")
    assert resp.status_code == 404


def test_list_preflight_ok(client):
    rows = client.get("/api/lists/demo-001/results/post2020").json()["rows"]
    loc_id = rows[0]["location_id"]
    one = client.get(f"/api/lists/demo-001/locations/{loc_id}/preflight").json()
    whole = client.get("/api/lists/demo-001/preflight").json()
    assert whole["est_bytes"] >= one["est_bytes"]


def test_list_preflight_404(client):
    resp = client.get("/api/lists/not-found/preflight")
    assert resp.status_code == 404


def test_preflight_beyond_with_tiny_budget(client, demo_db):
    from app.api.routers import preflight as preflight_router

    client.app.dependency_overrides[preflight_router.get_config] = lambda: _override_cfg(
        demo_db, memory_budget_gb=0.00001
    )
    try:
        resp = client.get("/api/lists/demo-001/preflight")
        assert resp.status_code == 200
        assert resp.json()["state"] == "beyond"
    finally:
        client.app.dependency_overrides.clear()


def test_preflight_never_heavy_reads(client, monkeypatch):
    import app.core.datasets as datasets
    import app.core.engine as engine

    def boom(*args, **kwargs):
        raise AssertionError("heavy read path called")

    monkeypatch.setattr(engine, "_clip_all", boom)
    monkeypatch.setattr(datasets, "open_datasets", boom)

    loc_id = client.get("/api/lists/demo-001/results/post2020").json()["rows"][0]["location_id"]
    assert client.get(f"/api/lists/demo-001/locations/{loc_id}/preflight").status_code == 200
    assert client.get("/api/lists/demo-001/preflight").status_code == 200


def test_geometry_none_is_within(client):
    rows = client.get("/api/lists/demo-001/results/post2020").json()["rows"]
    null_loc = None
    for row in rows:
        loc_id = row["location_id"]
        detail = client.get(f"/api/lists/demo-001/locations/{loc_id}/detail").json()
        if detail.get("geometry_geojson") is None:
            null_loc = loc_id
            break

    if null_loc is None:
        pytest.skip("fixture has no NULL geometry row")

    resp = client.get(f"/api/lists/demo-001/locations/{null_loc}/preflight")
    assert resp.status_code == 200
    body = resp.json()
    assert body["est_bytes"] == 0
    assert body["cell_count"] == 0
    assert body["state"] == "within"
