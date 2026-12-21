# SPDX-License-Identifier: Apache-2.0
"""A list's `centroid_lat` / `centroid_lon` are REAL: the bridge derives them from the run row's own
geometry, and a list committed before that fix serves them from the geometry it already stores.

Operator report (10-28, list "Colombia 278 plots"): both columns were empty on every `ok` row of the
results CSV, because `_build_post2020_select_exprs` wrote `NULL AS centroid_lat/lon` and the run table
carries the geometry, not a centroid. An error row has no marker (NULL), never a fabricated one.
"""
from __future__ import annotations

import json
import os
import tempfile

import duckdb
import pytest

from app.core.models import Post2020Result, AlertsResult
from app.results import centroid, queries, schema, store
from app.results.bridge import bridge_run_to_list

YEARS = [2021, 2022, 2023, 2024, 2025]

# A polygon around a point near Villavicencio, Colombia: lon in [-74.2, -74.0], lat in [4.5, 4.7].
SQUARE = {
    "type": "Polygon",
    "coordinates": [[
        [-74.2, 4.5], [-74.0, 4.5], [-74.0, 4.7], [-74.2, 4.7], [-74.2, 4.5],
    ]],
}
SQUARE_BOUNDS = {"min_lon": -74.2, "min_lat": 4.5, "max_lon": -74.0, "max_lat": 4.7}
WINDOW = {
    "start_date": "2026-02-01", "start_mode": "custom",
    "end_date": "2026-05-31", "end_mode": "custom",
    "confidence_min": 3,
}


@pytest.fixture()
def dbs():
    """(display_db_path, run_db_path) of two fresh files; both removed after the test."""
    paths = []
    for suffix in (".duckdb", ".run.duckdb"):
        fd, path = tempfile.mkstemp(suffix=suffix)
        os.close(fd)
        os.remove(path)
        paths.append(path)
    try:
        yield tuple(paths)
    finally:
        for path in paths:
            if os.path.exists(path):
                os.remove(path)


def _assert_inside(row):
    assert row["centroid_lat"] is not None, "centroid_lat is NULL on an ok row"
    assert row["centroid_lon"] is not None, "centroid_lon is NULL on an ok row"
    assert SQUARE_BOUNDS["min_lat"] <= row["centroid_lat"] <= SQUARE_BOUNDS["max_lat"]
    assert SQUARE_BOUNDS["min_lon"] <= row["centroid_lon"] <= SQUARE_BOUNDS["max_lon"]
    # The centroid of a symmetric square is its centre, not a corner or an edge.
    assert row["centroid_lat"] == pytest.approx(4.6)
    assert row["centroid_lon"] == pytest.approx(-74.1)


def test_bridged_ok_row_carries_centroid_and_error_row_stays_null(dbs):
    """The bridge is the one writer: an ok row gets the centroid of its geometry, an error row stays NULL."""
    display_db_path, run_db_path = dbs
    run_id = "01JK87H98G867B665544332211"
    list_id = "test-list-centroid"

    run_con = store.init_db(run_db_path, YEARS)
    ok = Post2020Result(
        location_id=1, name="Loc 1 OK", status="ok",
        total_area_ha=100.0, sbtn_area_ha=80.0, jrc_area_ha=90.0,
        sbtn_loss_ha=15.0, jrc_loss_ha=18.0,
        sbtn_loss_by_year={2024: 10.0}, jrc_loss_by_year={2024: 12.0},
        driver_area_ha={"perm_agric": 5.0},
        geometry_geojson=SQUARE,
    )
    # An error row CARRIES the input geometry too: it must still keep NULL, or the CSV marks a
    # location that was never computed.
    err = Post2020Result(
        location_id=2, name="Loc 2 Error", status="error", error="Connection timeout",
        total_area_ha=200.0, geometry_geojson=SQUARE,
    )
    store.insert_post2020(run_con, run_id, [ok, err], YEARS)
    store.insert_alerts(run_con, run_id, [
        AlertsResult(location_id=1, name="Loc 1 OK", status="ok", total_area_ha=100.0,
                     alert_area_ha=12.5, sbtn_alert_area_ha=8.0, jrc_alert_area_ha=9.0),
        AlertsResult(location_id=2, name="Loc 2 Error", status="error", error="Connection timeout",
                     total_area_ha=200.0),
    ])
    run_con.close()

    bridge_run_to_list(display_db_path, run_db_path, run_id, list_id, "Centroid List", WINDOW,
                       commodity="Soy", years=YEARS)

    conn = duckdb.connect(display_db_path)
    try:
        # Stored, not merely served: the column itself holds the value after the commit.
        stored = conn.execute(
            "SELECT location_id, centroid_lat, centroid_lon FROM post2020_results "
            "WHERE list_id = ? ORDER BY location_id", [list_id]).fetchall()
        _assert_inside({"centroid_lat": stored[0][1], "centroid_lon": stored[0][2]})
        assert stored[1][1] is None and stored[1][2] is None, "an error row must keep NULL"

        rows = queries.get_post2020_results(conn, list_id, gate_display=False)["rows"]
        _assert_inside(next(r for r in rows if r["location_id"] == 1))
        err_row = next(r for r in rows if r["location_id"] == 2)
        assert err_row["centroid_lat"] is None and err_row["centroid_lon"] is None

        # The map marker path reads the same value.
        overlay = queries.get_polygons_overlay(conn, list_id)
        _assert_inside(next(r for r in overlay if r["location_id"] == 1))
    finally:
        conn.close()


def test_list_committed_before_the_fix_serves_centroid_from_its_stored_geometry(dbs):
    """A pre-fix commit left the column NULL with the geometry stored: the reads derive it, no re-run."""
    display_db_path, _ = dbs
    list_id = "test-list-prefix"
    conn = duckdb.connect(display_db_path)
    schema.init_db(conn, YEARS)
    try:
        conn.execute(
            "INSERT INTO post2020_results (list_id, location_id, load_order, name, status, "
            "centroid_lat, centroid_lon, geometry_geojson) VALUES (?, 1, 0, 'Loc 1', 'ok', NULL, NULL, ?)",
            [list_id, json.dumps(SQUARE)],
        )
        assert conn.execute(
            "SELECT centroid_lat FROM post2020_results WHERE list_id = ?", [list_id]).fetchone()[0] is None

        rows = queries.get_post2020_results(conn, list_id, gate_display=False)["rows"]
        _assert_inside(next(r for r in rows if r["location_id"] == 1))
        _assert_inside(next(r for r in queries.get_polygons_overlay(conn, list_id)
                            if r["location_id"] == 1))
        detail = queries.get_location_detail(conn, list_id, 1, YEARS)
        _assert_inside({"centroid_lat": detail["centroid_lat"], "centroid_lon": detail["centroid_lon"]})
    finally:
        conn.close()


def test_centroid_of_an_unusable_geometry_is_absent_not_fabricated():
    """No geometry / unparseable geometry / non-finite result -> (None, None): never a made-up marker."""
    assert centroid.centroid_latlon(None) == (None, None)
    assert centroid.centroid_latlon("{not json") == (None, None)
    assert centroid.centroid_latlon({"type": "NotAGeometry"}) == (None, None)
    assert centroid.centroid_latlon({"type": "Point", "coordinates": []}) == (None, None)
    lat, lon = centroid.centroid_latlon(SQUARE)
    assert (lat, lon) == (pytest.approx(4.6), pytest.approx(-74.1))
