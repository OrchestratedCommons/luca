# SPDX-License-Identifier: Apache-2.0
import re
import pathlib
import collections
import tempfile
import os
import json
from datetime import datetime, timezone
import pytest
import duckdb

from app.results import store, queries, export
from app.results.bridge import bridge_run_to_list
from app.core.models import Post2020Result, AlertsResult

ROOT = pathlib.Path(__file__).resolve().parent.parent.parent

# ────────────────────────────────────────────────────────────────────────────
# Grep-tripwire tests (real negative control)
# ────────────────────────────────────────────────────────────────────────────

def test_bridge_has_no_seed_private_import():
    """bridge.py imports only public interfaces."""
    src = (ROOT / "app/results/bridge.py").read_text()
    assert not re.search(r"from\s+app\.results\.seed\s+import", src), \
        "bridge.py still imports from seed.py (private-import inversion not fixed)"
    assert not re.search(r"from\s+app\.results\.\w+\s+import\s+_", src), \
        "bridge.py imports a private (_-prefixed) name from another module"

def test_seed_exports_no_list_row_primitives():
    """seed.py no longer DEFINES or CALLS the moved primitives (public-rename path).
    Enforces both def-absence AND call-absence."""
    src = (ROOT / "app/results/seed.py").read_text()
    for name in ("_delete_list", "_insert_list_row", "_post2020_columns"):
        assert f"def {name}(" not in src, f"seed.py still defines {name}"
        assert f"{name}(" not in src, f"seed.py still references {name} (missed call site)"

def test_single_create_table_per_name():
    """Acceptance grep: no duplicate CREATE TABLE across store.py/schema.py."""
    counts = collections.Counter()
    for rel in ("app/results/store.py", "app/results/schema.py"):
        for m in re.finditer(r"CREATE TABLE IF NOT EXISTS (\w+)",
                             (ROOT / rel).read_text()):
            counts[m.group(1)] += 1
    dups = {k: v for k, v in counts.items() if v > 1}
    assert not dups, f"duplicate CREATE TABLE definitions: {dups}"
    # store.py holds ZERO CREATE TABLE
    assert not re.search(r"CREATE TABLE IF NOT EXISTS",
                         (ROOT / "app/results/store.py").read_text())

def test_export_references_run_tables():
    """export.py reads the renamed run tables, not the bare display names."""
    src = (ROOT / "app/results/export.py").read_text()
    assert "run_post2020_results" in src and "run_alerts_results" in src
    assert not re.search(r"FROM\s+post2020_results\b", src)
    assert not re.search(r"FROM\s+alerts_results\b", src)


# ────────────────────────────────────────────────────────────────────────────
# Bridge round-trip: display-row equivalence against a golden expectation
# ────────────────────────────────────────────────────────────────────────────

def test_bridge_equivalence():
    """Drives the actual merged path (store insert -> bridge -> queries) and compares
    against a golden expectation to prove rename + suffix-strip + correct mapping."""
    with tempfile.TemporaryDirectory() as tmpdir:
        display_db = os.path.join(tmpdir, "display.duckdb")
        run_db = os.path.join(tmpdir, "run.duckdb")
        
        run_id = "01JK87H98G867B665544332211"
        list_id = "test-list-p1-7"
        list_name = "Golden List P1-7"
        years = [2021, 2022, 2023, 2024, 2025]
        
        started = datetime(2026, 2, 1, 10, 0, 0, tzinfo=timezone.utc)
        finished = datetime(2026, 2, 1, 10, 5, 0, tzinfo=timezone.utc)
        dataset_versions = {"snapshot_id": "v3-snapshot-xyz"}
        window = {
            "start_date": "2026-02-01",
            "start_mode": "custom",
            "end_date": "2026-05-31",
            "end_mode": "custom"
        }
        
        # 1. Insert into run DB
        con_run = store.init_db(run_db, years)
        store.insert_run(con_run, run_id, "input.zarr", started, finished, 2, 1, dataset_versions)
        
        # Synthetic fixture results
        p1 = Post2020Result(
            location_id=1,
            name="Location 1 OK",
            status="ok",
            total_area_ha=1200.0,
            sbtn_area_ha=1000.0,
            jrc_area_ha=950.0,
            sbtn_loss_ha=250.0,
            jrc_loss_ha=200.0,
            sbtn_loss_by_year={2021: 10.0, 2022: 20.0, 2023: 30.0, 2024: 40.0, 2025: 150.0},
            jrc_loss_by_year={2021: 5.0, 2022: 15.0, 2023: 25.0, 2024: 35.0, 2025: 120.0},
            driver_area_ha={"perm_agric": 180.0, "hard_commod": 50.0, "shift_cult": 20.0},
            geometry_geojson={"type": "Point", "coordinates": [-74.123, 4.567]},
            wall_time_s=1.23
        )
        p2 = Post2020Result(
            location_id=2,
            name="Location 2 OK",
            status="ok",
            total_area_ha=800.0,
            sbtn_area_ha=600.0,
            jrc_area_ha=500.0,
            sbtn_loss_ha=150.0,
            jrc_loss_ha=100.0,
            sbtn_loss_by_year={2021: 5.0, 2022: 15.0, 2023: 25.0, 2024: 35.0, 2025: 70.0},
            jrc_loss_by_year={2021: 2.0, 2022: 12.0, 2023: 22.0, 2024: 32.0, 2025: 32.0},
            driver_area_ha={"perm_agric": 100.0, "logging": 30.0, "wildfire": 10.0, "settle_infra": 10.0},
            geometry_geojson={"type": "Point", "coordinates": [-74.223, 4.667]},
            wall_time_s=2.34
        )
        p3 = Post2020Result(
            location_id=3,
            name="Location 3 Error",
            status="error",
            error="OutOfMemory",
            total_area_ha=500.0
        )
        store.insert_post2020(con_run, run_id, [p1, p2, p3], years)
        
        a1 = AlertsResult(
            location_id=1,
            name="Location 1 OK",
            status="ok",
            total_area_ha=1200.0,
            alert_area_ha=15.0,
            sbtn_alert_area_ha=10.0,
            jrc_alert_area_ha=12.0,
            wall_time_s=1.23
        )
        a2 = AlertsResult(
            location_id=2,
            name="Location 2 OK",
            status="ok",
            total_area_ha=800.0,
            alert_area_ha=8.0,
            sbtn_alert_area_ha=5.0,
            jrc_alert_area_ha=6.0,
            wall_time_s=2.34
        )
        a3 = AlertsResult(
            location_id=3,
            name="Location 3 Error",
            status="error",
            error="OutOfMemory",
            total_area_ha=500.0
        )
        store.insert_alerts(con_run, run_id, [a1, a2, a3])
        
        # Verify run DB table names
        tbl_names = [r[0] for r in con_run.execute("SHOW TABLES").fetchall()]
        assert "run_post2020_results" in tbl_names
        assert "run_alerts_results" in tbl_names
        assert "run_alert_day_bins" in tbl_names
        assert "runs" in tbl_names
        assert "post2020_results" not in tbl_names
        
        con_run.close()
        
        # 2. Bridge run to list
        bridge_run_to_list(
            display_db, run_db, run_id, list_id, list_name, window, commodity="Coffee", years=years
        )
        
        # 3. Assert on Display DB (equivalence and golden checks)
        con_display = duckdb.connect(display_db)
        
        # Display tables check
        disp_tbl_names = [r[0] for r in con_display.execute("SHOW TABLES").fetchall()]
        assert "post2020_results" in disp_tbl_names
        assert "alerts_results" in disp_tbl_names
        assert "lists" in disp_tbl_names
        
        # Check column names of post2020_results to prove suffix strip (e.g. sbtn_loss_2021 instead of sbtn_loss_2021_ha)
        cols_post2020 = [r[0] for r in con_display.execute("DESCRIBE post2020_results").fetchall()]
        assert "sbtn_loss_2021" in cols_post2020
        assert "sbtn_loss_2021_ha" not in cols_post2020
        assert "driver_perm_agric_ha" in cols_post2020
        
        # Query via Queries API
        post2020_data = queries.get_post2020_results(con_display, list_id)
        
        # Verification of provenance values
        assert post2020_data["post2020_analysis_date"] == "2026-02-01"
        assert json.loads(post2020_data["post2020_dataset_version"]) == dataset_versions
        
        # Assertion against golden dict for Location 1 OK
        row1 = next(r for r in post2020_data["rows"] if r["location_id"] == 1)
        golden_loc1_post2020 = {
            "location_id": 1,
            "name": "Location 1 OK",
            "status": "ok",
            "total_area_ha": 1200.0,
            "sbtn_area_ha": 1000.0,
            "jrc_area_ha": 950.0,
            "sbtn_loss_ha": 250.0,
            "jrc_loss_ha": 200.0,
            "sbtn_loss_2021": 10.0,
            "sbtn_loss_2022": 20.0,
            "sbtn_loss_2023": 30.0,
            "sbtn_loss_2024": 40.0,
            "sbtn_loss_2025": 150.0,
            "dominant_driver": "Permanent agriculture · 72%",
            "dominant_share": 0.72,
            "is_mixed": False,
            "is_none": False
        }
        for k, v in golden_loc1_post2020.items():
            assert row1[k] == v, f"Mismatch on {k}: got {row1[k]}, expected {v}"
            
        # The aggregate follows the alerts rule: once no member is unfinished it sums the members with results
        # (locations 1 and 2) and discloses the error member (location 3) it leaves out.
        agg_row = post2020_data["aggregate"]
        assert post2020_data["pending"] == 0
        assert post2020_data["total"] == 3
        assert agg_row["excluded_count"] == 1
        assert agg_row["aggregate_scope"] == "disclosed_subset"
        ok_rows = [r for r in post2020_data["rows"] if r["location_id"] in (1, 2)]
        for k in (
            "total_area_ha",
            "sbtn_area_ha",
            "jrc_area_ha",
            "sbtn_loss_ha",
            "jrc_loss_ha",
            "sbtn_loss_2021",
            "sbtn_loss_2022",
            "sbtn_loss_2023",
            "sbtn_loss_2024",
            "sbtn_loss_2025",
        ):
            assert agg_row[k] == sum(r[k] for r in ok_rows), f"aggregate[{k}] must sum locations 1 and 2 only"
        assert agg_row["total_area_ha"] == 2000.0
        # A summary category is per location and is never aggregated.
        for k in ("dominant_driver", "dominant_share", "is_mixed", "is_none"):
            assert agg_row[k] is None, f"aggregate[{k}] is not summed"
                
        con_display.close()


# ────────────────────────────────────────────────────────────────────────────
# Export coverage
# ────────────────────────────────────────────────────────────────────────────

def test_export_uses_run_tables(tmp_path):
    """Drive export.export_csv against a real run DB; proves the renamed run tables
    are readable. Anti-tautology: exercises the actual SQL, not a mock."""
    run_db = str(tmp_path / "run.duckdb")
    run_id = "01JK87H98G867B665544332211"
    years = [2021, 2022, 2023, 2024, 2025]
    
    con = store.init_db(run_db, years)
    started = datetime(2026, 2, 1, 10, 0, 0, tzinfo=timezone.utc)
    finished = datetime(2026, 2, 1, 10, 5, 0, tzinfo=timezone.utc)
    
    store.insert_run(con, run_id, "input.zarr", started, finished, 1, 0, {"v": "1"})
    
    ok_result = Post2020Result(
        location_id=1,
        name="Loc 1",
        status="ok",
        total_area_ha=100.0,
        sbtn_area_ha=80.0,
        jrc_area_ha=90.0,
        sbtn_loss_ha=10.0,
        jrc_loss_ha=12.0,
        sbtn_loss_by_year={2023: 5.0},
        jrc_loss_by_year={2023: 6.0},
        driver_area_ha={"perm_agric": 5.0}
    )
    store.insert_post2020(con, run_id, [ok_result], years)
    
    ok_alert = AlertsResult(
        location_id=1,
        name="Loc 1",
        status="ok",
        total_area_ha=100.0,
        alert_area_ha=5.0,
        sbtn_alert_area_ha=3.0,
        jrc_alert_area_ha=4.0
    )
    store.insert_alerts(con, run_id, [ok_alert])
    
    out_dir = str(tmp_path / "out")
    res = export.export_csv(con, run_id, out_dir)
    
    assert os.path.exists(res["post2020"])
    assert os.path.exists(res["alerts"])
    assert os.path.getsize(res["post2020"]) > 0
    assert os.path.getsize(res["alerts"]) > 0
    
    con.close()
