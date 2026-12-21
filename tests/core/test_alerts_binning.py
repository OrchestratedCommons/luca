# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations
import os
import time
import tempfile
import pathlib
import pytest
import numpy as np
import xarray as xr
import duckdb
from app.core.engine import _compute_alert_bins, _compute_alerts, _sum_ha
from app.results import queries
from app.config import AppConfig, DatasetConfig, AnalysisConfig


class MockFeature:
    location_id = 42
    name = "Test Loc"
    geometry = None


def test_binning_equivalence():
    """Bin-sum equivalence (single-pass m²/10000 round-4, >0 mask invariants)."""
    # 10x10 grids
    y, x = 10, 10
    
    # 4050 is within the default floor (day 4019) and the open run-date end
    int_dist = xr.Dataset({
        "alert_date": (("y", "x"), np.full((y, x), 4050, dtype=np.int32)),
        "confidence": (("y", "x"), np.full((y, x), 3, dtype=np.int32))
    })
    sbtn = xr.Dataset({
        "band_data": (("y", "x"), np.full((y, x), 10.0, dtype=float))
    })
    jrc = xr.Dataset({
        "band_data": (("y", "x"), np.full((y, x), 5.0, dtype=float))
    })
    pixel_area = xr.Dataset({
        "band_data": (("y", "x"), np.full((y, x), 100.0, dtype=float))
    })
    
    clips = {
        "int_dist_zarr": int_dist,
        "sbtn_area_zarr": sbtn,
        "jrc_area_zarr": jrc,
        "pixel_area_zarr": pixel_area
    }
    
    cfg = AppConfig(datasets=DatasetConfig(uris={}), analysis=AnalysisConfig())
    
    # Run original alerts compute
    alert_res = _compute_alerts(MockFeature(), clips, cfg)
    
    # Run new day-binning compute
    bins = _compute_alert_bins(MockFeature(), clips, start_day=4019, end_day=4199)
    
    # Assert sums
    bin_sum_alert = sum(b.alert_area_ha for b in bins)
    bin_sum_sbtn = sum(b.sbtn_alert_area_ha for b in bins)
    bin_sum_jrc = sum(b.jrc_alert_area_ha for b in bins)
    
    assert bin_sum_alert == pytest.approx(alert_res.alert_area_ha, abs=1e-2)
    assert bin_sum_sbtn == pytest.approx(alert_res.sbtn_alert_area_ha, abs=1e-2)
    assert bin_sum_jrc == pytest.approx(alert_res.jrc_alert_area_ha, abs=1e-2)


def test_api_reaggregation(client):
    """The list alerts results endpoint honours custom start and end query params."""
    response = client.get("/api/lists/demo-001/results/alerts?start=2026-02-01&end=2026-05-31")
    assert response.status_code == 200
    data = response.json()
    assert data["list_id"] == "demo-001"
    assert "aggregate" in data
    assert "rows" in data
    assert len(data["rows"]) > 0
    
    # verify window metadata is updated
    assert data["window"]["start_date"] == "2026-02-01"
    assert data["window"]["start_mode"] == "custom"
    assert data["window"]["end_date"] == "2026-05-31"
    assert data["window"]["end_mode"] == "custom"


def test_binning_perf_assertion(demo_db):
    """Re-aggregation + CSV COPY export finishes within 0.5s."""
    with tempfile.TemporaryDirectory() as tmpdir:
        out_csv = pathlib.Path(tmpdir) / "perf_export.csv"
        
        t0 = time.perf_counter()
        conn = duckdb.connect(demo_db)
        
        # 1. Run pure reaggregate_from_bins
        res = queries.reaggregate_from_bins(conn, "demo-001", 4019, 4199)
        assert res["aggregate"] is not None
        assert len(res["rows"]) > 0
        
        # 2. Run duckdb COPY statement
        conn.execute(f"""
            COPY (
                SELECT b.location_id, ar.load_order, ar.name, ar.status, ar.error, ar.total_area_ha,
                       COALESCE(SUM(b.alert_area_ha),0.0)      AS alert_area_ha,
                       COALESCE(SUM(b.sbtn_alert_area_ha),0.0) AS sbtn_alert_area_ha,
                       COALESCE(SUM(b.jrc_alert_area_ha),0.0)  AS jrc_alert_area_ha,
                       p.centroid_lat, p.centroid_lon,
                       COALESCE(p.sbtn_area_ha, 0.0) AS sbtn_area_ha,
                       COALESCE(p.jrc_area_ha, 0.0) AS jrc_area_ha
                FROM alert_day_bins b 
                LEFT JOIN alerts_results ar ON b.list_id = ar.list_id AND b.location_id = ar.location_id
                LEFT JOIN v_post2020_display p ON b.list_id = p.list_id AND b.location_id = p.location_id
                WHERE b.list_id = 'demo-001' AND b.day_number BETWEEN 4019 AND 4199
                GROUP BY b.location_id, ar.load_order, ar.name, ar.status, ar.error, ar.total_area_ha,
                         p.centroid_lat, p.centroid_lon, p.sbtn_area_ha, p.jrc_area_ha
                ORDER BY ar.load_order
            ) TO '{out_csv}' (HEADER, DELIMITER ',')
        """)
        
        duration = time.perf_counter() - t0
        conn.close()
        
        assert duration < 0.5, f"Perf AC failed! Re-aggregation + Export took {duration:.4f}s (budget: 0.5s)"


def test_invalid_dates_api_tests(client):
    """Bad/out-of-bounds dates return 400 Bad Request."""
    # Bad format
    res = client.get("/api/lists/demo-001/results/alerts?start=2026/01/01&end=2026-06-30")
    assert res.status_code == 400
    assert "start/end must be ISO YYYY-MM-DD" in res.text

    # start > end
    res = client.get("/api/lists/demo-001/results/alerts?start=2026-06-30&end=2026-01-01")
    assert res.status_code == 400
    assert "window out of bounds" in res.text

    # out of floor bounds
    res = client.get("/api/lists/demo-001/results/alerts?start=2025-12-31&end=2026-06-30")
    assert res.status_code == 400
    assert "window out of bounds" in res.text

    # out of stamp bounds: the stamp is the list's latest alert (or its run date), never a fixed date
    from datetime import date, timedelta
    future = (date.today() + timedelta(days=400)).isoformat()
    res = client.get(f"/api/lists/demo-001/results/alerts?start=2026-01-01&end={future}")
    assert res.status_code == 400
    assert "window out of bounds" in res.text


def test_zero_bins_location(demo_db):
    """Locations with zero bins in a sub-window must still be returned."""
    conn = duckdb.connect(demo_db)
    
    # Get total locations count in alerts_results for this list
    total_locs = conn.execute(
        "SELECT COUNT(*) FROM alerts_results WHERE list_id = 'demo-001'"
    ).fetchone()[0]
    
    # Query queries.reaggregate_from_bins with a range where some (or all) have zero bins
    res = queries.reaggregate_from_bins(conn, "demo-001", 4020, 4021)
    
    conn.close()
    
    # A regression here returns fewer rows than total_locs
    assert len(res["rows"]) == total_locs


def test_derived_window_beyond_static(demo_db, client):
    """Derived windows beyond the static default config are accepted."""
    # Seed a custom list with a derived window ending at 2026-07-15
    conn = duckdb.connect(demo_db)
    
    # Insert a dummy alerts_results row with window_end = '2026-07-15'
    conn.execute("""
        INSERT INTO alerts_results (
            list_id, location_id, load_order, name, status, error,
            total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
            window_start, window_start_mode, window_end, window_end_mode
        ) VALUES (
            'demo-derived-001', 1, 0, 'Derived Loc', 'ok', NULL,
            100.0, 10.0, 5.0, 5.0,
            '2026-01-01', 'auto', '2026-07-15', 'auto'
        )
    """)
    # Insert a dummy alert_day_bin for list 'demo-derived-001' on day_number 4214 (2026-07-15)
    conn.execute("""
        INSERT INTO alert_day_bins (
            list_id, location_id, day_number, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha
        ) VALUES ('demo-derived-001', 1, 4214, 10.0, 5.0, 5.0)
    """)
    # Also register the list
    conn.execute("""
        INSERT INTO lists (list_id, name, location_count, commodity, analyses, last_run)
        VALUES ('demo-derived-001', 'Derived List', 1, 'Coffee', ['post2020', 'alerts'], now())
    """)
    
    conn.close()
    
    # Access the API endpoint requesting alerts with a custom range extending to 2026-07-10 (beyond the static config default of 2026-06-30)
    # A regression here returns 400 Bad Request because it validates against static defaults.
    res = client.get("/api/lists/demo-derived-001/results/alerts?start=2026-01-01&end=2026-07-10")
    assert res.status_code == 200
    data = res.json()
    assert data["window"]["end_date"] == "2026-07-10"
    assert data["window"]["stamp"] == "2026-07-15"
