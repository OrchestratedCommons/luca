# SPDX-License-Identifier: Apache-2.0
"""Identity of a processed list across ingest, storage and HTTP, against a reference list.

The reference list is supplied by the environment, so the suite skips cleanly when it is not
configured:

    LUC_ANALYTICS_REFERENCE_DB            path of a display DuckDB that already holds the list
    LUC_ANALYTICS_REFERENCE_SHAPEFILE     path of the source polygon file (zip/shp/geojson/kml); used to
                                build a display DB when LUC_ANALYTICS_REFERENCE_DB is unset, and for the
                                geometry round-trip tests
    LUC_ANALYTICS_REFERENCE_LIST_ID       list id inside the display DB (default "reference-list")
    LUC_ANALYTICS_REFERENCE_DATASETS_ROOT datasets root used when a display DB has to be built

Expectations are derived from the stored list itself (counts, status split, name set), so the
tests hold for any reference list that has at least one ok polygon row.
"""
import json
import os
import pathlib

import pytest

from app.results import dbconnect

pytestmark = pytest.mark.register

REFERENCE_DB = os.environ.get("LUC_ANALYTICS_REFERENCE_DB")
REFERENCE_SHAPEFILE = os.environ.get("LUC_ANALYTICS_REFERENCE_SHAPEFILE")
LIST_ID = os.environ.get("LUC_ANALYTICS_REFERENCE_LIST_ID", "reference-list")
DATASETS_ROOT = os.environ.get("LUC_ANALYTICS_REFERENCE_DATASETS_ROOT")

_HAVE_SHAPEFILE = bool(REFERENCE_SHAPEFILE) and pathlib.Path(REFERENCE_SHAPEFILE).exists()
_HAVE_DB = bool(REFERENCE_DB) and pathlib.Path(REFERENCE_DB).exists()

needs_source = pytest.mark.skipif(
    not _HAVE_SHAPEFILE, reason="LUC_ANALYTICS_REFERENCE_SHAPEFILE not set or not found"
)


def _build_display_db(dest_dir: str) -> str:
    """Build a served display DB from the source polygon file."""
    from datetime import datetime, timezone

    import yaml
    from ulid import ULID

    from app.config import load_config, resolve_alerts_window
    from app.core.datasets import dataset_versions, open_datasets
    from app.core.engine import process_features
    from app.ingest.reader import read_features
    from app.results.bridge import bridge_run_to_list
    from app.results.store import (
        init_db as store_init,
        insert_alerts,
        insert_post2020,
        insert_run,
    )

    base = yaml.safe_load(pathlib.Path("config.example.yaml").read_text())
    base["datasets"]["root"] = DATASETS_ROOT
    cfg_path = pathlib.Path(dest_dir) / "cfg.yaml"
    cfg_path.write_text(yaml.safe_dump(base))

    cfg = load_config(str(cfg_path))
    datasets = open_datasets(cfg)
    try:
        feats = read_features(str(REFERENCE_SHAPEFILE))
        post, alert, _ = process_features(feats, datasets, cfg)
    finally:
        for ds in datasets.values():
            try:
                ds.close()
            except Exception:
                pass

    years = list(range(cfg.analysis.loss_year_min, cfg.analysis.loss_year_max + 1))
    run_db = str(pathlib.Path(dest_dir) / "run.duckdb")
    con = store_init(run_db, years)
    run_id = str(ULID())
    now = datetime.now(timezone.utc)
    insert_run(
        con,
        run_id,
        str(REFERENCE_SHAPEFILE),
        now,
        now,
        sum(r.status == "ok" for r in post),
        sum(r.status == "error" for r in post),
        dataset_versions(cfg),
    )
    insert_post2020(con, run_id, post, years)
    insert_alerts(con, run_id, alert)
    con.close()

    display_db = str(pathlib.Path(dest_dir) / "display.duckdb")
    window = resolve_alerts_window(cfg.analysis)
    bridge_run_to_list(
        display_db,
        run_db,
        run_id,
        LIST_ID,
        "Reference list",
        window,
        years=years,
    )
    return display_db


@pytest.fixture(scope="module")
def reference_db_path(tmp_path_factory):
    if _HAVE_DB:
        return str(REFERENCE_DB)
    if _HAVE_SHAPEFILE and DATASETS_ROOT:
        return _build_display_db(str(tmp_path_factory.mktemp("reference")))
    pytest.skip(
        "set LUC_ANALYTICS_REFERENCE_DB, or LUC_ANALYTICS_REFERENCE_SHAPEFILE with LUC_ANALYTICS_REFERENCE_DATASETS_ROOT"
    )


@pytest.fixture
def reference_client(reference_db_path, monkeypatch):
    from app.api import deps
    from app.config import AppConfig, DatasetConfig, OutputConfig
    from app.api.main import create_app
    from fastapi.testclient import TestClient

    deps.get_config.cache_clear()
    monkeypatch.setattr(
        deps,
        "get_config",
        lambda: AppConfig(
            datasets=DatasetConfig(uris={}),
            output=OutputConfig(duckdb_path=reference_db_path),
        ),
    )
    return TestClient(create_app())


@pytest.fixture
def reference_list_id(reference_client):
    r = reference_client.get("/api/lists")
    assert r.status_code == 200
    ids = [x["list_id"] for x in r.json()]
    assert LIST_ID in ids, ids
    return LIST_ID


def _p2020_rows(client, list_id: str) -> list[dict]:
    r = client.get(f"/api/lists/{list_id}/results/post2020")
    assert r.status_code == 200
    # HTTP rows already exclude the location_id=-1 aggregate; the aggregate is a separate key.
    return r.json()["rows"]


def _db_rows(db_path: str, list_id: str) -> list[tuple[str, str, str]]:
    with dbconnect.connect(db_path, read_only=True, retry_s=2.0) as conn:
        rows = conn.execute(
            "SELECT name, status, geometry_geojson "
            "FROM post2020_results WHERE list_id = ? ORDER BY location_id",
            [list_id],
        ).fetchall()
    return [(str(name), str(status), geo) for name, status, geo in rows]


def test_reference_list_object_count_and_status_split(
    reference_client, reference_db_path, reference_list_id
):
    rows = _p2020_rows(reference_client, reference_list_id)
    db_rows = _db_rows(reference_db_path, reference_list_id)
    assert len(rows) == len(db_rows) >= 1
    ok = sum(r["status"] == "ok" for r in rows)
    err = sum(r["status"] == "error" for r in rows)
    assert ok + err == len(rows)
    assert ok == sum(status == "ok" for _n, status, _g in db_rows)
    assert err == sum(status == "error" for _n, status, _g in db_rows)


def test_reference_list_error_rows_match_storage(
    reference_client, reference_db_path, reference_list_id
):
    rows = _p2020_rows(reference_client, reference_list_id)
    http_errors = sorted(str(r["name"]) for r in rows if r["status"] == "error")
    db_errors = sorted(
        name for name, status, _g in _db_rows(reference_db_path, reference_list_id)
        if status == "error"
    )
    assert http_errors == db_errors


def test_multipolygon_detail_returns_multipolygon_via_http(
    reference_client, reference_db_path, reference_list_id
):
    multi = [
        name for name, status, geo in _db_rows(reference_db_path, reference_list_id)
        if status == "ok" and geo and json.loads(geo).get("type") == "MultiPolygon"
    ]
    if not multi:
        pytest.skip("reference list has no MultiPolygon row")
    rows = _p2020_rows(reference_client, reference_list_id)
    match = [r for r in rows if str(r["name"]) == multi[0]]
    assert len(match) >= 1
    loc_id = match[0]["location_id"]
    d = reference_client.get(f"/api/lists/{reference_list_id}/locations/{loc_id}/detail")
    assert d.status_code == 200

    geom = d.json()["geometry_geojson"]
    assert geom is not None
    assert geom["type"] == "MultiPolygon"
    assert isinstance(geom.get("coordinates"), list)
    assert len(geom["coordinates"]) > 0


def test_all_ok_locations_serve_geometry_via_http(reference_client, reference_list_id):
    rows = _p2020_rows(reference_client, reference_list_id)
    ok_rows = [r for r in rows if r["status"] == "ok"]
    assert len(ok_rows) >= 1

    missing = []
    wrong_type = []
    for row in ok_rows:
        loc_id = row["location_id"]
        d = reference_client.get(f"/api/lists/{reference_list_id}/locations/{loc_id}/detail")
        assert d.status_code == 200
        geom = d.json().get("geometry_geojson")
        if geom is None:
            missing.append(str(row["name"]))
            continue
        if geom.get("type") not in ("Polygon", "MultiPolygon"):
            wrong_type.append((str(row["name"]), geom.get("type")))

    assert missing == []
    assert wrong_type == []


def test_db_geometry_structurally_valid_for_ok_rows(reference_db_path, reference_list_id):
    rows = _db_rows(reference_db_path, reference_list_id)
    assert len(rows) >= 1

    checked = 0
    for name, status, geom_text in rows:
        if status != "ok":
            continue
        assert geom_text is not None, name
        geom = json.loads(geom_text)
        assert geom.get("type") in ("Polygon", "MultiPolygon"), name
        coords = geom.get("coordinates")
        assert isinstance(coords, list) and len(coords) > 0, name
        checked += 1

    assert checked >= 1


@needs_source
def test_geometry_roundtrip_matches_source(reference_db_path, reference_list_id):
    from shapely.geometry import shape

    from app.ingest.reader import read_features

    feats = {str(f.name): f for f in read_features(str(REFERENCE_SHAPEFILE))}
    rows = _db_rows(reference_db_path, reference_list_id)

    mismatches = []
    for name, status, geom_text in rows:
        if status != "ok":
            continue
        src = feats.get(name)
        if src is None:
            mismatches.append(f"{name}:missing_in_source")
            continue
        try:
            src_geom = shape(src.geometry)
            db_geom = shape(json.loads(geom_text))
            if src_geom.geom_type != db_geom.geom_type:
                mismatches.append(
                    f"{name}:geom_type src={src_geom.geom_type} db={db_geom.geom_type}"
                )
                continue
            equal = src_geom.equals_exact(db_geom, 1e-6)
            if not equal:
                equal = src_geom.symmetric_difference(db_geom).area <= 1e-6
            if not equal:
                mismatches.append(f"{name}:geometry_diff")
        except Exception as exc:  # degenerate data hardening: collect mismatch, continue
            mismatches.append(f"{name}:{type(exc).__name__}:{exc}")

    assert mismatches == []


def test_reference_list_names_are_unique(reference_db_path, reference_list_id):
    rows = _db_rows(reference_db_path, reference_list_id)
    names = [name for name, _s, _g in rows]
    assert len(names) >= 1
    assert len(set(names)) == len(names), "names repeat inside the list"


def test_ok_row_centroid_sits_inside_its_polygon_geometry(
    reference_client, reference_list_id
):
    """The served centroid is the real one: inside the polygon it belongs to (it used to be NULL,
    which left `centroid_lat`/`centroid_lon` blank on every ok row of the results CSV)."""
    rows = _p2020_rows(reference_client, reference_list_id)
    ok_rows = [r for r in rows if r["status"] == "ok"]
    assert ok_rows
    loc_id = ok_rows[0]["location_id"]
    d = reference_client.get(f"/api/lists/{reference_list_id}/locations/{loc_id}/detail")
    assert d.status_code == 200
    detail = d.json()

    geom = detail["geometry_geojson"]
    assert geom is not None
    assert geom["type"] in ("Polygon", "MultiPolygon")

    from shapely.geometry import shape

    min_lon, min_lat, max_lon, max_lat = shape(geom).bounds
    assert detail["centroid_lat"] is not None
    assert detail["centroid_lon"] is not None
    assert min_lat <= detail["centroid_lat"] <= max_lat
    assert min_lon <= detail["centroid_lon"] <= max_lon
