# SPDX-License-Identifier: Apache-2.0
import pytest
import tempfile
import os
from app.results.seed import seed_synthetic, seed_from_csv

def test_seed_synthetic_deterministic():
    """Test that seed_synthetic is deterministic."""
    with tempfile.TemporaryDirectory() as tmpdir:
        db1 = os.path.join(tmpdir, "test1.duckdb")
        db2 = os.path.join(tmpdir, "test2.duckdb")
        
        # Generate two databases with the same seed
        seed_synthetic(db1, list_id="test", n=10)
        seed_synthetic(db2, list_id="test", n=10)
        
        # Connect to both databases and check if they have the same data
        import duckdb
        with duckdb.connect(db1) as conn1, duckdb.connect(db2) as conn2:
            data1 = conn1.execute("SELECT * FROM post2020_results WHERE list_id = 'test' ORDER BY location_id").fetchall()
            data2 = conn2.execute("SELECT * FROM post2020_results WHERE list_id = 'test' ORDER BY location_id").fetchall()
            assert data1 == data2

def test_seed_synthetic_coverage():
    """Test that synthetic seed covers required edge cases."""
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = os.path.join(tmpdir, "test.duckdb")
        seed_synthetic(db_path, list_id="test", n=20)
        
        import duckdb
        with duckdb.connect(db_path) as conn:
            # Check that we have at least one error row
            error_count = conn.execute("SELECT COUNT(*) FROM post2020_results WHERE status = 'error'").fetchone()[0]
            assert error_count >= 1
            
            # Check that we have rows with centroids
            centroid_count = conn.execute("SELECT COUNT(*) FROM post2020_results WHERE centroid_lat IS NOT NULL").fetchone()[0]
            assert centroid_count >= 1
            
            # Check that we have alerts data
            alerts_count = conn.execute("SELECT COUNT(*) FROM alerts_results").fetchone()[0]
            assert alerts_count >= 1

def test_seed_from_csv_mapping():
    """Test that seed_from_csv correctly maps CSV columns."""
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = os.path.join(tmpdir, "test.duckdb")
        csv_path = os.path.join(tmpdir, "test.csv")
        
        # Create a test CSV with the REAL export header (the current unified CSV contract).
        with open(csv_path, 'w') as f:
            f.write("location_id,name,status,error,geometry_geojson,total_area_ha,sbtn_area_ha,jrc_area_ha,sbtn_loss_ha,jrc_loss_ha,sbtn_loss_2021_ha,sbtn_loss_2022_ha,sbtn_loss_2023_ha,sbtn_loss_2024_ha,sbtn_loss_2025_ha,jrc_loss_2021_ha,jrc_loss_2022_ha,jrc_loss_2023_ha,jrc_loss_2024_ha,jrc_loss_2025_ha,driver_perm_agric_ha,driver_hard_commod_ha,driver_shift_cult_ha,driver_logging_ha,driver_wildfire_ha,driver_settle_infra_ha,driver_other_nat_ha\n")
            f.write("1,Test Location,ok,,,1000.0,950.0,900.0,50.0,45.0,10.0,12.0,8.0,15.0,5.0,9.0,11.0,7.0,13.0,4.0,5.0,20.0,3.0,2.0,1.0,5.0\n")
        
        # Seed the database
        seed_from_csv(db_path, csv_path, list_id="test")
        
        # Check that data was mapped correctly
        import duckdb
        with duckdb.connect(db_path) as conn:
            result = conn.execute("SELECT location_id, name, sbtn_loss_2021, driver_perm_agric_ha FROM post2020_results WHERE list_id = 'test'").fetchone()
            assert result[0] == 1
            assert result[1] == "Test Location"
            assert result[2] == 10.0  # sbtn_loss_2021_ha -> sbtn_loss_2021
            assert result[3] == 5.0   # driver_perm_agric_ha

def test_seed_synthetic_demo_box_coords():
    """The synthetic seed places centroids inside its fixed bounding region."""
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = os.path.join(tmpdir, "test.duckdb")
        seed_synthetic(db_path, list_id="test", n=10)
        
        import duckdb
        with duckdb.connect(db_path) as conn:
            # Check that centroids are within the seed region bounds
            result = conn.execute("""
                SELECT COUNT(*) FROM post2020_results 
                WHERE list_id = 'test' 
                AND status = 'ok'
                AND centroid_lat BETWEEN 1 AND 8
                AND centroid_lon BETWEEN -78 AND -70
            """).fetchone()[0]
            
            # Should have at least some coordinates in the seed region
            assert result >= 1


def test_seed_synthetic_analyses():
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = os.path.join(tmpdir, "test.duckdb")
        seed_synthetic(db_path, list_id="test", n=10)
        import duckdb
        with duckdb.connect(db_path) as conn:
            analyses = conn.execute("SELECT analyses FROM lists WHERE list_id = 'test'").fetchone()[0]
            assert list(analyses) == ["post2020", "alerts"]


def test_seed_synthetic_window(monkeypatch):
    """F6: processed_date is provenance; the seed stores the coverage chain's end, not that date."""
    from app.config import AppConfig, DatasetConfig
    cfg = AppConfig(datasets=DatasetConfig(uris={}, declared_constants={"max_alert_day": 4306}))
    monkeypatch.setattr("app.results.seed.load_config", lambda *_a, **_k: cfg)
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = os.path.join(tmpdir, "test.duckdb")
        seed_synthetic(db_path, list_id="test", n=10, processed_date="2025-12-15")
        import duckdb
        with duckdb.connect(db_path) as conn:
            row = conn.execute("SELECT window_start, window_start_mode, window_end, window_end_mode, processed_date FROM alerts_results JOIN lists USING (list_id) WHERE list_id = 'test' LIMIT 1").fetchone()
            assert str(row[0]) == "2026-01-01"
            assert row[1] == "auto"
            assert str(row[2]) == "2026-10-15"       # the declared coverage date
            assert row[3] == "open"
            assert str(row[4]) == "2025-12-15"       # provenance only


def test_seed_csv_without_alerts_stays_post2020():
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = os.path.join(tmpdir, "test.duckdb")
        csv_path = os.path.join(tmpdir, "test.csv")
        with open(csv_path, 'w') as f:
            f.write("location_id,name,status,error,geometry_geojson,total_area_ha,sbtn_area_ha,jrc_area_ha,sbtn_loss_ha,jrc_loss_ha,sbtn_loss_2021_ha,sbtn_loss_2022_ha,sbtn_loss_2023_ha,sbtn_loss_2024_ha,sbtn_loss_2025_ha,jrc_loss_2021_ha,jrc_loss_2022_ha,jrc_loss_2023_ha,jrc_loss_2024_ha,jrc_loss_2025_ha,driver_perm_agric_ha,driver_hard_commod_ha,driver_shift_cult_ha,driver_logging_ha,driver_wildfire_ha,driver_settle_infra_ha,driver_other_nat_ha\n")
            f.write("1,Test Location,ok,,,1000.0,950.0,900.0,50.0,45.0,10.0,12.0,8.0,15.0,5.0,9.0,11.0,7.0,13.0,4.0,5.0,20.0,3.0,2.0,1.0,5.0\n")
        
        seed_from_csv(db_path, csv_path, list_id="test")
        import duckdb
        with duckdb.connect(db_path) as conn:
            analyses = conn.execute("SELECT analyses FROM lists WHERE list_id = 'test'").fetchone()[0]
            assert list(analyses) == ["post2020"]


def test_seed_csv_with_alerts_missing_optional_cols():
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = os.path.join(tmpdir, "test.duckdb")
        csv_path = os.path.join(tmpdir, "test.csv")
        # This CSV has required alerts columns but is missing optional columns like status, error, name, location_id, load_order, total_area_ha
        with open(csv_path, 'w') as f:
            f.write("alert_area_ha,sbtn_alert_area_ha,jrc_alert_area_ha\n")
            f.write("12.5,8.0,9.0\n")
        
        seed_from_csv(db_path, csv_path, list_id="test")
        import duckdb
        with duckdb.connect(db_path) as conn:
            # Check that lists analyses registered "alerts" (since alerts were inserted)
            analyses = conn.execute("SELECT analyses FROM lists WHERE list_id = 'test'").fetchone()[0]
            assert "alerts" in list(analyses)
            
            # Check that alerts_results was seeded with the default values for missing columns
            row = conn.execute("""
                SELECT location_id, load_order, name, status, error, total_area_ha, 
                       alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha 
                FROM alerts_results WHERE list_id = 'test' LIMIT 1
            """).fetchone()
            
            assert row[0] == 1       # default generated location_id
            assert row[1] == 1       # default generated load_order
            assert row[2] is None    # default null name
            assert row[3] == "ok"    # default 'ok' status
            assert row[4] is None    # default null error
            assert row[5] == 0.0     # default 0.0 total_area_ha
            assert row[6] == 12.5    # alert_area_ha
            assert row[7] == 8.0     # sbtn_alert_area_ha
            assert row[8] == 9.0     # jrc_alert_area_ha


def test_seed_from_csv_unknown_column_raises():
    """Negative control (anti-tautology): a post2020 CSV using the OLD synthetic year-column
    names (loss_sbtn_2021_ha) is missing the real required column (sbtn_loss_2021_ha) and MUST
    raise — never silently default to 0.0. Pre-fix behavior defaulted to 0.0 and did NOT raise,
    so this test genuinely discriminates the bug."""
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = os.path.join(tmpdir, "test.duckdb")
        csv_path = os.path.join(tmpdir, "bad.csv")
        # Real header shape, but per-year columns use the WRONG (old synthetic) names.
        with open(csv_path, 'w') as f:
            f.write("location_id,name,status,error,geometry_geojson,total_area_ha,sbtn_area_ha,jrc_area_ha,sbtn_loss_ha,jrc_loss_ha,loss_sbtn_2021_ha,loss_sbtn_2022_ha,loss_sbtn_2023_ha,loss_sbtn_2024_ha,loss_sbtn_2025_ha,loss_jrc_2021_ha,loss_jrc_2022_ha,loss_jrc_2023_ha,loss_jrc_2024_ha,loss_jrc_2025_ha,driver_perm_agric_ha,driver_hard_commod_ha,driver_shift_cult_ha,driver_logging_ha,driver_wildfire_ha,driver_settle_infra_ha,driver_other_nat_ha\n")
            f.write("1,Test Location,ok,,,1000.0,950.0,900.0,50.0,45.0,10.0,12.0,8.0,15.0,5.0,9.0,11.0,7.0,13.0,4.0,5.0,20.0,3.0,2.0,1.0,5.0\n")
        with pytest.raises(ValueError, match="sbtn_loss_2021_ha"):
            seed_from_csv(db_path, csv_path, list_id="test")

