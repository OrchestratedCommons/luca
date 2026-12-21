# SPDX-License-Identifier: Apache-2.0
from datetime import datetime, timezone
import os
import tempfile
import json
import pytest
import duckdb
from app.results import store, queries
from app.results.bridge import bridge_run_to_list, _safe_db_path
from app.core.models import Post2020Result, AlertsResult


def test_safe_db_path():
    with pytest.raises(ValueError):
        _safe_db_path("unsafe'path.db")
    with pytest.raises(ValueError):
        _safe_db_path("unsafe\npath.db")
    assert _safe_db_path("safe_path.db") == "safe_path.db"


def test_bridge_full_flow():
    # Setup temporary database files
    fd1, display_db_path = tempfile.mkstemp(suffix=".duckdb")
    fd2, run_db_path = tempfile.mkstemp(suffix=".run.duckdb")
    os.close(fd1)
    os.close(fd2)
    os.remove(display_db_path)
    os.remove(run_db_path)

    try:
        run_id = "01JK87H98G867B665544332211"
        list_id = "test-list-123"
        list_name = "Test List 123"
        window = {
            "start_date": "2026-02-01",
            "start_mode": "custom",
            "end_date": "2026-05-31",
            "end_mode": "custom",
            "confidence_min": 3
        }

        # 1. Create a hand-built run-keyed database
        years = [2021, 2022, 2023, 2024, 2025]
        run_con = store.init_db(run_db_path, years)

        # Insert a successful run post2020 and alerts results
        p_ok = Post2020Result(
            location_id=1,
            name="Loc 1 OK",
            status="ok",
            total_area_ha=100.0,
            sbtn_area_ha=80.0,
            jrc_area_ha=90.0,
            sbtn_loss_ha=15.0,
            jrc_loss_ha=18.0,
            sbtn_loss_by_year={2023: 5.0, 2024: 10.0},
            jrc_loss_by_year={2023: 6.0, 2024: 12.0},
            driver_area_ha={"perm_agric": 5.0, "logging": 3.0},
            geometry_geojson={"type": "Point", "coordinates": [-74.0, 4.0]}
        )
        # Insert an error row to verify that errors copy over and are excluded from agg
        p_err = Post2020Result(
            location_id=2,
            name="Loc 2 Error",
            status="error",
            error="Connection timeout",
            total_area_ha=200.0
        )

        store.insert_post2020(run_con, run_id, [p_ok, p_err], years)

        a_ok = AlertsResult(
            location_id=1,
            name="Loc 1 OK",
            status="ok",
            total_area_ha=100.0,
            alert_area_ha=12.5,
            sbtn_alert_area_ha=8.0,
            jrc_alert_area_ha=9.0
        )
        a_err = AlertsResult(
            location_id=2,
            name="Loc 2 Error",
            status="error",
            error="Connection timeout",
            total_area_ha=200.0
        )
        store.insert_alerts(run_con, run_id, [a_ok, a_err])
        run_con.close()

        # 2. Bridge the run database into the display database
        bridge_run_to_list(
            display_db_path, run_db_path, run_id, list_id, list_name, window, commodity="Soy", years=years
        )

        # 3. Connect to the display DB and assert
        conn = duckdb.connect(display_db_path)

        # The lists table exists and holds the list
        lists = queries.get_lists(conn)
        assert len(lists) == 1
        assert lists[0]["list_id"] == list_id
        assert lists[0]["name"] == list_name
        assert lists[0]["commodity"] == "Soy"
        
        # Both analyses are recorded on the list
        assert lists[0]["analyses"] == ["post2020", "alerts"]

        # The list is queryable through the results API
        post2020_data = queries.get_post2020_results(conn, list_id)
        assert post2020_data["aggregate"] is not None
        assert len(post2020_data["rows"]) == 2

        alerts_data = queries.get_alerts_results(conn, list_id)
        assert alerts_data["aggregate"] is not None
        assert len(alerts_data["rows"]) == 2

        # Per-year loss values survive the bridge (columns are named sbtn_loss_<year>)
        ok_row = next(r for r in post2020_data["rows"] if r["location_id"] == 1)
        assert ok_row["sbtn_loss_2023"] == 5.0
        assert ok_row["sbtn_loss_2024"] == 10.0
        assert ok_row["sbtn_loss_2025"] == 0.0

        # The analysis window is persisted
        ok_alert = next(r for r in alerts_data["rows"] if r["location_id"] == 1)
        assert str(ok_alert["window_start"]) == "2026-02-01"
        assert ok_alert["window_start_mode"] == "custom"
        assert str(ok_alert["window_end"]) == "2026-05-31"
        assert ok_alert["window_end_mode"] == "custom"

        # Error rows are copied over
        err_row = next(r for r in post2020_data["rows"] if r["location_id"] == 2)
        assert err_row["status"] == "error"
        assert err_row["error"] == "Connection timeout"

        err_alert = next(r for r in alerts_data["rows"] if r["location_id"] == 2)
        assert err_alert["status"] == "error"
        assert err_alert["error"] == "Connection timeout"

        # Both analyses emit disclosed-subset sums: the error member is left out of the totals and counted.
        assert alerts_data["aggregate"]["alert_area_ha"] == 12.5
        assert post2020_data["aggregate"]["total_area_ha"] == 100.0
        assert post2020_data["aggregate"]["excluded_count"] == 1
        assert post2020_data["aggregate"]["aggregate_scope"] == "disclosed_subset"
        assert post2020_data["pending"] == 0
        assert post2020_data["total"] == 2

        # Running again works without duplicating rows or violating PRIMARY KEYs
        bridge_run_to_list(
            display_db_path, run_db_path, run_id, list_id, list_name, window, commodity="Soy", years=years
        )
        lists_2 = queries.get_lists(conn)
        assert len(lists_2) == 1
        post2020_data_2 = queries.get_post2020_results(conn, list_id)
        assert len(post2020_data_2["rows"]) == 2

        conn.close()

    finally:
        if os.path.exists(display_db_path):
            os.remove(display_db_path)
        if os.path.exists(run_db_path):
            os.remove(run_db_path)


def test_bridge_carries_provenance_from_run():
    # Setup temporary database files
    fd1, display_db_path = tempfile.mkstemp(suffix=".duckdb")
    fd2, run_db_path = tempfile.mkstemp(suffix=".run.duckdb")
    os.close(fd1)
    os.close(fd2)
    os.remove(display_db_path)
    os.remove(run_db_path)

    try:
        run_id = "01JK87H98G867B665544332211"
        list_id = "test-list-prov-bridge"
        list_name = "Test List Prov Bridge"
        window = {
            "start_date": "2026-02-01",
            "start_mode": "custom",
            "end_date": "2026-05-31",
            "end_mode": "custom",
            "confidence_min": 3
        }

        # Create a run database with a real runs table
        years = [2021, 2022, 2023, 2024, 2025]
        run_con = store.init_db(run_db_path, years)

        # Seed the runs table with a row
        finished = datetime(2026, 7, 5, 12, 0, tzinfo=timezone.utc)
        store.insert_run(run_con, run_id, "in.csv", finished, finished, 1, 0, {"gfw": "v1"})

        p_ok = Post2020Result(
            location_id=1,
            name="Loc 1 OK",
            status="ok",
            total_area_ha=100.0,
            sbtn_area_ha=80.0,
            jrc_area_ha=90.0,
            sbtn_loss_ha=15.0,
            jrc_loss_ha=18.0,
            sbtn_loss_by_year={2023: 5.0, 2024: 10.0},
            jrc_loss_by_year={2023: 6.0, 2024: 12.0},
            driver_area_ha={"perm_agric": 5.0, "logging": 3.0},
            geometry_geojson={"type": "Point", "coordinates": [-74.0, 4.0]}
        )
        store.insert_post2020(run_con, run_id, [p_ok], years)

        a_ok = AlertsResult(
            location_id=1,
            name="Loc 1 OK",
            status="ok",
            total_area_ha=100.0,
            alert_area_ha=12.5,
            sbtn_alert_area_ha=8.0,
            jrc_alert_area_ha=9.0
        )
        store.insert_alerts(run_con, run_id, [a_ok])
        run_con.close()

        # Bridge the run database into the display database
        bridge_run_to_list(
            display_db_path, run_db_path, run_id, list_id, list_name, window, commodity="Soy", years=years
        )

        # Verify real database values
        with duckdb.connect(display_db_path) as c:
            pd, dv = c.execute("SELECT processed_date, dataset_version FROM lists WHERE list_id = ?", [list_id]).fetchone()
        
        assert pd == "2026-07-05"                     # processed date comes from the run's finish time
        assert json.loads(dv) == {"gfw": "v1"}         # dataset versions stored as JSON

    finally:
        if os.path.exists(display_db_path):
            os.remove(display_db_path)
        if os.path.exists(run_db_path):
            os.remove(run_db_path)


def test_bridge_preserves_annotation_column():
    """Test that the bridge keeps the annotation column intact, defaulting to NULL, and allows update."""
    fd1, display_db_path = tempfile.mkstemp(suffix=".duckdb")
    fd2, run_db_path = tempfile.mkstemp(suffix=".run.duckdb")
    os.close(fd1)
    os.close(fd2)
    os.remove(display_db_path)
    os.remove(run_db_path)

    try:
        run_id = "01JK87H98G867B665544332211"
        list_id = "test-list-annotation-bridge"
        list_name = "Test List Annotation Bridge"
        window = {
            "start_date": "2026-02-01",
            "start_mode": "custom",
            "end_date": "2026-05-31",
            "end_mode": "custom",
            "confidence_min": 3
        }

        years = [2021, 2022, 2023, 2024, 2025]
        run_con = store.init_db(run_db_path, years)

        p_ok = Post2020Result(
            location_id=1,
            name="Loc 1 OK",
            status="ok",
            total_area_ha=100.0,
            sbtn_area_ha=80.0,
            jrc_area_ha=90.0,
            sbtn_loss_ha=15.0,
            jrc_loss_ha=18.0,
            sbtn_loss_by_year={2023: 5.0, 2024: 10.0},
            jrc_loss_by_year={2023: 6.0, 2024: 12.0},
            driver_area_ha={"perm_agric": 5.0, "logging": 3.0},
            geometry_geojson={"type": "Point", "coordinates": [-74.0, 4.0]}
        )
        store.insert_post2020(run_con, run_id, [p_ok], years)
        run_con.close()

        # Bridge the run database into the display database
        bridge_run_to_list(
            display_db_path, run_db_path, run_id, list_id, list_name, window, commodity="Soy", years=years
        )

        # Connect to display DB
        conn = duckdb.connect(display_db_path)
        
        # Verify that the annotation column exists in post2020_results schema
        cols = conn.execute("DESCRIBE post2020_results").fetchall()
        col_names = [row[0] for row in cols]
        assert "annotation" in col_names

        # Freshly bridged row should have annotation IS NULL
        detail = queries.get_location_detail(conn, list_id, 1)
        assert detail is not None
        assert detail["annotation"] is None

        # update_location should work on the display DB
        ok = queries.update_location(conn, list_id, 1, annotation="Bridged note")
        assert ok is True

        # Now get_location_detail should return the saved annotation
        detail_after = queries.get_location_detail(conn, list_id, 1)
        assert detail_after["annotation"] == "Bridged note"

        conn.close()

    finally:
        if os.path.exists(display_db_path):
            os.remove(display_db_path)
        if os.path.exists(run_db_path):
            os.remove(run_db_path)

