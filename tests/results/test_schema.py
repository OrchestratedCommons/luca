# SPDX-License-Identifier: Apache-2.0
import pytest
import duckdb
from app.results.schema import init_db

def test_init_db_idempotent():
    """Test that init_db can be called multiple times without error."""
    with duckdb.connect(":memory:") as conn:
        # First call
        init_db(conn)
        # Second call should not raise an error
        init_db(conn)

def test_views_exist():
    """Test that views exist and can be queried."""
    with duckdb.connect(":memory:") as conn:
        init_db(conn)
        
        # Check that views exist
        conn.execute("SELECT * FROM v_post2020_display LIMIT 0")
        conn.execute("SELECT * FROM v_alerts_display LIMIT 0")

def test_union_column_counts():
    """Test that UNION arms have matching column counts and only annotation is view-excluded."""
    with duckdb.connect(":memory:") as conn:
        init_db(conn)

        # Get column count for post2020 view
        desc1 = conn.execute("DESCRIBE SELECT * FROM (SELECT * FROM v_post2020_display LIMIT 0)").fetchall()
        desc2 = conn.execute("DESCRIBE SELECT * FROM (SELECT * FROM post2020_results LIMIT 0)").fetchall()

        cols1 = {row[0] for row in desc1}
        cols2 = {row[0] for row in desc2}
        # geometry_geojson is exposed via v_post2020_display (base/view parity);
        # only `annotation` remains view-excluded by design.
        assert cols2 - cols1 == {"annotation"}
        assert "geometry_geojson" in cols1

def test_table_creation():
    """Test that all tables are created correctly."""
    with duckdb.connect(":memory:") as conn:
        init_db(conn)
        
        # Check that tables exist
        tables = conn.execute("SHOW TABLES").fetchall()
        table_names = [row[0] for row in tables]
        
        assert "lists" in table_names
        assert "post2020_results" in table_names
        assert "alerts_results" in table_names

def test_view_creation():
    """Test that all views are created correctly."""
    with duckdb.connect(":memory:") as conn:
        init_db(conn)
        
        # Check that views exist
        views = conn.execute("SELECT table_name FROM information_schema.tables WHERE table_type = 'VIEW'").fetchall()
        view_names = [row[0] for row in views]
        
        assert "v_post2020_display" in view_names
        assert "v_alerts_display" in view_names


def test_post2020_has_annotation_column():
    """Test that post2020_results table contains annotation column."""
    with duckdb.connect(":memory:") as conn:
        init_db(conn)
        cols = conn.execute("DESCRIBE post2020_results").fetchall()
        col_names = [row[0] for row in cols]
        assert "annotation" in col_names


def test_init_db_adds_provenance_columns_fresh():
    with duckdb.connect(":memory:") as conn:
        init_db(conn)
        cols = {r[0] for r in conn.execute("DESCRIBE lists").fetchall()}
        assert {"processed_date", "dataset_version"} <= cols

def test_init_db_migrates_existing_lists_without_provenance():
    with duckdb.connect(":memory:") as conn:
        conn.execute("CREATE TABLE lists (list_id TEXT PRIMARY KEY, name TEXT NOT NULL, "
                     "location_count INTEGER, commodity TEXT, analyses TEXT[], "
                     "last_run TIMESTAMP, created_at TIMESTAMP)")   # legacy shape without provenance
        init_db(conn)                                                # takes the ALTER branch
        cols = {r[0] for r in conn.execute("DESCRIBE lists").fetchall()}
        assert {"processed_date", "dataset_version"} <= cols
