# SPDX-License-Identifier: Apache-2.0
"""End-to-end tests of list upload through results and export.

Drives the real upload endpoint, validation, DuckDB storage and export against a temporary
database, with the analysis engine replaced by a fake except in the optional smoke test.
"""
from __future__ import annotations

import os
from app.results import dbconnect  # in-process opens share the app's configuration
import io
import json
import re
import tempfile
from pathlib import Path

import duckdb
import pytest
from fastapi.testclient import TestClient

import app.api.routers.lists as lists_mod
import app.core.datasets as datasets_mod
from app.ingest import (
    UnsupportedFormatError, FileTooLargeError, TooManyLocationsError,
    EmptyListError, CorruptArchiveError, CSVMissingColumnsError, NoValidGeometryError,
)

pytestmark = pytest.mark.register


def _client(tmp_path, monkeypatch, *, max_upload_bytes=10 * 1024 * 1024, max_locations=5000, real_datasets=False):
    """TestClient with get_config pointing at a temp display DB and a configurable cap.
    Initialises an empty display DB so read-back and GET /api/lists work."""
    from app.api import deps
    from app.api.main import create_app
    from app.config import AppConfig, DatasetConfig, OutputConfig, IngestConfig
    from app.results import schema as result_schema

    db = str(tmp_path / "display.duckdb")
    con = duckdb.connect(db)
    result_schema.init_db(con, [2021, 2022])
    con.close()

    if real_datasets:
        root_path = os.environ.get("LUC_ANALYTICS_TEST_DATA_ROOT", "/nonexistent-test-data")
        uris = {
            "pixel_area":  "{root}/v5/area_m_10m_f32.zarr",
            "sbtn_area":   "{root}/v2/sbtn.area.zarr",
            "jrc_area":    "{root}/v4/jrc.area.zarr",
            "int_dist":    "{root}/v3/intdist_date_conf.zarr",
            "tcl_drivers": "{root}/v5/tcl_drivers.zarr",
            "tcl_year":    "{root}/v5/tcl_year.zarr",
        }
    else:
        root_path = "/tmp/none"
        uris = {
            "pixel_area": "pixel_area.zarr",
            "sbtn_area":  "sbtn_area.zarr",
            "jrc_area":   "jrc_area.zarr",
            "int_dist":   "int_dist.zarr",
            "tcl_drivers": "tcl_drivers.zarr",
            "tcl_year":   "tcl_year.zarr",
        }

    cfg = AppConfig(
        datasets=DatasetConfig(
            root=root_path,
            uris=uris,
        ),
        output=OutputConfig(duckdb_path=db),
        ingest=IngestConfig(
            max_upload_bytes=max_upload_bytes,
            max_locations=max_locations,
            upload_enabled=True,
        ),
    )
    orig_deps_get_config = deps.get_config
    orig_lists_get_config = lists_mod.get_config

    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    monkeypatch.setattr(lists_mod, "get_config", lambda: cfg)
    app = create_app()
    app.dependency_overrides[orig_deps_get_config] = lambda: cfg
    app.dependency_overrides[orig_lists_get_config] = lambda: cfg
    return TestClient(app), cfg


def _stub_datasets(monkeypatch):
    monkeypatch.setattr(datasets_mod, "open_datasets", lambda cfg: {})
    monkeypatch.setattr(datasets_mod, "read_dataset_meta",
                        lambda ds: {"derived_floor": None, "derived_stamp": None})


def _install_fake_engine(monkeypatch, *, error_location_ids: set[int] | None = None):
    import app.core.engine as engine_mod
    from app.core.models import Post2020Result, AlertsResult

    error_ids = set(error_location_ids or set())

    def _fake_process(feats, datasets, cfg, window):
        post = []
        alerts = []
        for f in feats:
            is_error = f.location_id in error_ids
            post.append(
                Post2020Result(
                    location_id=f.location_id,
                    name=f.name,
                    status="error" if is_error else "ok",
                    error="simulated analysis failure" if is_error else None,
                    total_area_ha=0.0 if is_error else 10.0,
                    sbtn_area_ha=0.0 if is_error else 10.0,
                    jrc_area_ha=0.0 if is_error else 10.0,
                    sbtn_loss_ha=0.0 if is_error else 1.0,
                    jrc_loss_ha=0.0 if is_error else 0.5,
                    sbtn_loss_by_year={2021: 0.0, 2022: 0.0} if is_error else {2021: 0.6, 2022: 0.4},
                    jrc_loss_by_year={2021: 0.0, 2022: 0.0} if is_error else {2021: 0.3, 2022: 0.2},
                    geometry_geojson=None if is_error else f.geometry,
                )
            )
            alerts.append(
                AlertsResult(
                    location_id=f.location_id,
                    name=f.name,
                    status="error" if is_error else "ok",
                    error="simulated analysis failure" if is_error else None,
                    total_area_ha=0.0 if is_error else 10.0,
                    alert_area_ha=0.0 if is_error else 2.0,
                )
            )

        return post, alerts, []

    monkeypatch.setattr(engine_mod, "process_features", _fake_process)


def _geojson_points(n: int) -> bytes:
    feats = [{"type": "Feature", "properties": {"Location_Name": f"loc{i}"},
              "geometry": {"type": "Point", "coordinates": [float(i), 0.0]}}
             for i in range(n)]
    return json.dumps({"type": "FeatureCollection", "features": feats}).encode()


def _geojson_null_geoms(n: int) -> bytes:
    feats = [{"type": "Feature", "properties": {"Location_Name": f"loc{i}"},
              "geometry": None}
             for i in range(n)]
    return json.dumps({"type": "FeatureCollection", "features": feats}).encode()


def _empty_geojson() -> bytes:
    return json.dumps({"type": "FeatureCollection", "features": []}).encode()


def _bad_csv() -> bytes:
    return b"some_column,other_column\nval1,val2\n"


def _garbage_zip() -> bytes:
    return b"PK\x03\x04 not a real shapefile zip"


def test_e2e_upload_run_results_export_real_db(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    _stub_datasets(monkeypatch)
    _install_fake_engine(monkeypatch)

    # 1. Upload (real endpoint, streaming and validation)
    r = client.post("/api/lists",
                    files={"file": ("three.geojson", _geojson_points(3), "application/geo+json")},
                    data={"list_name": "E2E Battery", "commodity": "cocoa"})
    assert r.status_code == 201
    body = r.json()
    assert body["run_id"] and body["locations_ok"] == 3 and body["locations_error"] == 0
    lid = body["list_id"]

    # 2. The run landed in the DB (open the same temp duckdb read-only, check rows and geometry)
    con = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=2.0)
    try:
        n = con.execute("SELECT count(*) FROM post2020_results WHERE list_id = ?", [lid]).fetchone()[0]
        assert n == 3
        cell = con.execute(
            "SELECT geometry_geojson FROM post2020_results WHERE list_id = ? LIMIT 1", [lid]
        ).fetchone()[0]
        assert cell is not None
        assert json.loads(cell)["type"] == "Point"      # geometry survived the whole path
    finally:
        con.close()

    # 3. Results are readable through the queries layer
    idx = client.get("/api/lists").json()
    assert any(x["list_id"] == lid for x in idx)
    res = client.get(f"/api/lists/{lid}/results/post2020")
    assert res.status_code == 200
    rj = res.json()
    assert len(rj["rows"]) == 3
    assert rj["aggregate"] is not None                  # aggregate row of v_post2020_display (location -1)
    ares = client.get(f"/api/lists/{lid}/results/alerts")
    assert ares.status_code == 200

    # 4. Export bytes (export.unified_csv_bytes via StreamingResponse)
    ex = client.get(f"/api/lists/{lid}/export?analysis=post2020")
    assert ex.status_code == 200
    assert ex.headers["content-type"].startswith("text/csv")
    assert len(ex.content) > 0
    assert b"loc0" in ex.content                         # location name flowed through to CSV
    exa = client.get(f"/api/lists/{lid}/export?analysis=alerts")
    assert exa.status_code == 200 and len(exa.content) > 0


@pytest.mark.parametrize("filename, content, mime, status, code, max_bytes, max_locs", [
    ("bad.txt",       b"hello",                     "text/plain",          415, "UNSUPPORTED_FORMAT", 10*1024*1024, 5000),
    ("empty.geojson", _empty_geojson(),             "application/geo+json", 422, "EMPTY_LIST",        10*1024*1024, 5000),
    ("nogeom.geojson",_geojson_null_geoms(2),       "application/geo+json", 422, "NO_VALID_GEOMETRY", 10*1024*1024, 5000),
    ("garbage.zip",   _garbage_zip(),               "application/zip",      422, "CORRUPT_ARCHIVE",   10*1024*1024, 5000),
    ("bad.csv",       _bad_csv(),                   "text/csv",             422, "CSV_MISSING_COLUMNS",10*1024*1024, 5000),
    ("many.geojson",  _geojson_points(3),           "application/geo+json", 413, "TOO_MANY_LOCATIONS", 10*1024*1024, 2),
])
def test_e2e_taxonomy_real_contract_fires(tmp_path, monkeypatch, filename, content, mime, status, code, max_bytes, max_locs):
    client, cfg = _client(tmp_path, monkeypatch, max_upload_bytes=max_bytes, max_locations=max_locs)
    _stub_datasets(monkeypatch)

    r = client.post("/api/lists",
                    files={"file": (filename, content, mime)},
                    data={"list_name": "Test List", "commodity": "cocoa"})
    assert r.status_code == status
    body = r.json()
    assert body["code"] == code
    assert set(body) == {"code", "message", "detail"}


def test_e2e_file_too_large_413(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch, max_upload_bytes=1024)
    _stub_datasets(monkeypatch)                    # unreached, but harmless
    r = client.post("/api/lists",
                    files={"file": ("big.csv", b"x" * 4096, "text/csv")})
    assert r.status_code == 413
    body = r.json()
    assert body["code"] == "FILE_TOO_LARGE"
    assert body["detail"]["cap"] == 1024
    assert set(body) == {"code", "message", "detail"}


def test_location_count_includes_error_rows(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    _stub_datasets(monkeypatch)
    _install_fake_engine(monkeypatch, error_location_ids={2})

    r = client.post(
        "/api/lists",
        files={"file": ("three.geojson", _geojson_points(3), "application/geo+json")},
        data={"list_name": "Count Reconcile", "commodity": "cocoa"},
    )
    assert r.status_code == 201
    body = r.json()
    assert body["locations_error"] >= 1
    assert body["location_count"] == body["locations_ok"] + body["locations_error"]


def test_post2020_response_surfaces_error_counts(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch)
    _stub_datasets(monkeypatch)
    _install_fake_engine(monkeypatch, error_location_ids={1})

    r = client.post(
        "/api/lists",
        files={"file": ("three.geojson", _geojson_points(3), "application/geo+json")},
        data={"list_name": "Error Surface", "commodity": "cocoa"},
    )
    assert r.status_code == 201
    list_id = r.json()["list_id"]

    res = client.get(f"/api/lists/{list_id}/results/post2020")
    assert res.status_code == 200
    body = res.json()
    assert body["locations_error"] >= 1
    assert body["locations_ok"] + body["locations_error"] == len(body["rows"])


DATA = Path(os.environ.get("LUC_ANALYTICS_TEST_DATA_ROOT", "/nonexistent-test-data")) / "TestPolygons"


def _can_load_datasets() -> bool:
    try:
        import xarray as xr
        xr.open_zarr(str(DATA.parent / "v5" / "tcl_year.zarr"), consolidated=False)
        return True
    except Exception:
        return False


@pytest.mark.smoke
@pytest.mark.skipif(not DATA.exists() or not _can_load_datasets(), reason="LUC_ANALYTICS_TEST_DATA_ROOT not set or its datasets cannot be loaded")
def test_e2e_real_engine_smoke(tmp_path, monkeypatch):
    client, cfg = _client(tmp_path, monkeypatch, real_datasets=True)
    # 1. Upload (real endpoint, streaming, validation, engine and dataset)
    r = client.post("/api/lists",
                    files={"file": ("three.geojson", _geojson_points(3), "application/geo+json")},
                    data={"list_name": "E2E Battery Smoke", "commodity": "cocoa"})
    assert r.status_code == 201
    body = r.json()
    assert body["run_id"]
    assert body["locations_ok"] == 3 and body["locations_error"] == 0
    lid = body["list_id"]

    # 2. The run landed in the DB
    con = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=2.0)
    try:
        n = con.execute("SELECT count(*) FROM post2020_results WHERE list_id = ?", [lid]).fetchone()[0]
        assert n == 3
    finally:
        con.close()

    # 3. Results are readable
    idx = client.get("/api/lists").json()
    assert any(x["list_id"] == lid for x in idx)
    res = client.get(f"/api/lists/{lid}/results/post2020")
    assert res.status_code == 200
    rj = res.json()
    assert len(rj["rows"]) == 3
    assert rj["aggregate"] is not None
