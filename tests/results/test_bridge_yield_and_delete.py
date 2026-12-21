# SPDX-License-Identifier: Apache-2.0
"""A yield PATCHed during a run survives the swap, and delete_list removes every ef child row."""
from __future__ import annotations

from pathlib import Path

from app.results import bridge, dbconnect, queries
from app.results.queries_lists import delete_list
from tests.ef_support import RUN, WINDOW, YEARS, seed_ef_list

LOCS = [{"location_id": 1, "name": "A", "area": 2.0, "commodity": "Cocoa", "code": "COCO"},
        {"location_id": 2, "name": "B", "area": 2.0, "commodity": "Cocoa", "code": "COCO"}]
BINS = [(loc, g, 2025, 0.5) for loc in (1, 2) for g in ("co2", "ch4", "n2o")]


def _seed(db, tmp_path, lid):
    seed_ef_list(db, tmp_path, lid, locations=LOCS, bins=BINS, yields=[(1, 2025, 1000.0), (2, 2025, 1000.0)])


def test_a_yield_patched_during_the_run_wins_over_the_run_snapshot(demo_db, tmp_path):
    _seed(demo_db, tmp_path, "race-1")
    (tmp_path / "ref").mkdir()
    seed_ef_list(demo_db, tmp_path / "ref", "race-ref", locations=LOCS, bins=BINS,
                 yields=[(1, 2025, 2500.0), (2, 2025, 1000.0)])
    ref = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    ref_ef = {r["location_id"]: r for r in queries.get_ef_results(ref, "race-ref", year=2025)["rows"]}[1]["ef"]
    ref.close()
    run_db = str(Path(tmp_path) / "ef-run.duckdb")            # the run's start snapshot: 1000 for both locations
    con = dbconnect.connect(demo_db, retry_s=2.0)
    try:
        bridge.write_ef_yields(con, "race-1", [(1, 2025, 2500.0)])      # the PATCH, after the run started
        con.close()
        bridge.swap_run_into_list(demo_db, run_db, RUN, "race-1", WINDOW, years=YEARS)
        con = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
        rows = {r["location_id"]: r for r in queries.get_ef_results(con, "race-1", year=2025)["rows"]}
    finally:
        con.close()
    assert rows[1]["yield_kg_ha"] == 2500.0 and rows[1]["production_mg"] == 5.0    # the PATCHed value and its factor input
    assert rows[1]["ef"] == ref_ef and rows[1]["ef"] != rows[2]["ef"]              # the factor read for 2500, no recompute
    assert rows[2]["yield_kg_ha"] == 1000.0                                        # untouched row takes the run's value


def test_delete_list_removes_every_child_row(demo_db, tmp_path):
    _seed(demo_db, tmp_path, "del-1")
    con = dbconnect.connect(demo_db, retry_s=2.0)
    try:
        assert delete_list(con, "del-1") is True
        for table in ("ef_results", "ef_loss_year_bins", "ef_yield", "alert_day_bins", "post2020_results",
                      "alerts_results", "lists"):
            assert con.execute(f"SELECT count(*) FROM {table} WHERE list_id = 'del-1'").fetchone()[0] == 0, table
        assert delete_list(con, "del-1") is False
    finally:
        con.close()
