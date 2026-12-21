# SPDX-License-Identifier: Apache-2.0
import pytest
import duckdb
from app.results.schema import init_db

pytestmark = pytest.mark.register

def test_init_db_idempotent_altering_new_years():
    # 1. Initialize a DB connection.
    conn = duckdb.connect(":memory:")
    
    # 2. Run init_db for years 2021..2025
    init_db(conn, [2021, 2022, 2023, 2024, 2025])
    
    # 3. Modify years to include 2026, and run init_db again on the SAME connection.
    # This simulates our config edit (loss_year_max: 2026) on an existing DuckDB.
    # Must not raise duckdb.BinderException ("Referenced column sbtn_loss_2026 not found").
    init_db(conn, [2021, 2022, 2023, 2024, 2025, 2026])
    
    # 4. Assert that the new 2026 columns exist on post2020_results using PRAGMA table_info
    cols_res = conn.execute("PRAGMA table_info(post2020_results)").fetchall()
    col_names = [r[1] for r in cols_res]
    assert "sbtn_loss_2026" in col_names
    assert "jrc_loss_2026" in col_names
    
    # 5. Assert that SELECT succeeds on the regenerated view
    conn.execute("SELECT sbtn_loss_2026 FROM v_post2020_display LIMIT 0")
