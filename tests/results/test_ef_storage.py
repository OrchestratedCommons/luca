# SPDX-License-Identifier: Apache-2.0
"""Emissions-factor storage: idempotent migration, the opt-in bridge copy, the finished-state and export gate, and a
yield that survives an in-place update."""
import duckdb
import pytest

from app.core.models import AlertsResult, EfLossYearBin, EfResult, Post2020Result
from app.results import bridge, ef_factors, export_gate, integrity, queries, schema, store

YEARS = [2021, 2022, 2023, 2024, 2025]
RUN = "01RUNEF000000000000000000A"
WINDOW = {"start_date": "2026-02-01", "start_mode": "auto", "end_date": "2026-05-31", "end_mode": "auto"}


def _run_db(path, *, with_ef=True):
    con = store.init_db(str(path), YEARS)
    store.insert_post2020(con, RUN, [Post2020Result(location_id=i, name=f"L{i}", status="ok", total_area_ha=1.0)
                                     for i in (1, 2, 3)], YEARS)
    store.insert_alerts(con, RUN, [AlertsResult(location_id=i, name=f"L{i}", status="ok", total_area_ha=1.0)
                                   for i in (1, 2, 3)])
    if with_ef:
        store.insert_ef(con, RUN, [
            EfResult(location_id=1, name="L1", status="ok", total_area_ha=1.2947,
                     target_year_sums={"co2": {2025: 100.123456789}}),
            EfResult(location_id=2, name="L2", status="ok", total_area_ha=3.0),
            EfResult(location_id=3, name="L3", status="error", error="NoDataInBounds: No data found in bounds."),
        ])
        store.insert_ef_loss_year_bins(con, RUN, [
            EfLossYearBin(location_id=1, gas="co2", loss_year=2025, mgco2e=100.123456789),
            EfLossYearBin(location_id=2, gas="co2", loss_year=2024, mgco2e=5.0),
        ])
    con.execute("INSERT INTO runs VALUES (?, 'f.geojson', now(), now(), 3, 0, '{}')", [RUN])
    con.close()


def _drop_target_year_sums(path):
    """Stand in for a run DB written by a build from before the stored per-year sums."""
    con = duckdb.connect(str(path))
    con.execute("DROP TABLE run_ef_target_year_sums")
    con.close()


def _factors_from_bins():
    return ef_factors.ef_factors([("co2", 2025, 100.123456789)], 1.2947, 1399.98, 2025)


def _bridge(tmp_path, list_id="L-1", **kw):
    display = str(tmp_path / "display.duckdb")
    bridge.bridge_run_to_list(display, str(tmp_path / "run.duckdb"), RUN, list_id, "List", WINDOW, years=YEARS, **kw)
    return duckdb.connect(display)


def test_init_db_ef_migration_is_idempotent():
    con = duckdb.connect(":memory:")
    schema.init_db(con, YEARS)
    schema.init_db(con, YEARS)
    tables = {r[0] for r in con.execute("SHOW TABLES").fetchall()}
    assert {"ef_results", "ef_loss_year_bins", "ef_target_year_sums", "ef_yield"} <= tables
    cols = {r[0] for r in con.execute("SELECT column_name FROM information_schema.columns "
                                      "WHERE table_name = 'lists'").fetchall()}
    assert {"ef_analysis_date", "ef_dataset_version"} <= cols
    assert con.execute("SELECT column_default FROM information_schema.columns WHERE table_name = 'ef_results' "
                       "AND column_name = 'status'").fetchone()[0] == "'pending'"


def test_init_db_adds_the_ef_provenance_columns_to_an_existing_lists_table():
    con = duckdb.connect(":memory:")
    con.execute("CREATE TABLE lists (list_id TEXT PRIMARY KEY, name TEXT NOT NULL)")
    schema.init_db(con, YEARS)
    cols = {r[0] for r in con.execute("SELECT column_name FROM information_schema.columns "
                                      "WHERE table_name = 'lists'").fetchall()}
    assert {"ef_analysis_date", "ef_dataset_version"} <= cols


def test_default_bridge_copies_no_ef_rows_and_keeps_the_two_default_analyses(tmp_path):
    _run_db(tmp_path / "run.duckdb")
    con = _bridge(tmp_path)
    assert con.execute("SELECT analyses FROM lists").fetchone()[0] == ["post2020", "alerts"]
    assert con.execute("SELECT count(*) FROM ef_results").fetchone()[0] == 0
    assert con.execute("SELECT count(*) FROM ef_loss_year_bins").fetchone()[0] == 0
    assert con.execute("SELECT count(*) FROM ef_target_year_sums").fetchone()[0] == 0


def test_an_opted_in_list_copies_ef_rows_at_full_precision(tmp_path):
    _run_db(tmp_path / "run.duckdb")
    con = _bridge(tmp_path, analyses=("post2020", "alerts", "ef"))
    assert con.execute("SELECT analyses FROM lists").fetchone()[0] == ["post2020", "alerts", "ef"]
    rows = {r[0]: r for r in con.execute("SELECT location_id, status, total_area_ha, error FROM ef_results").fetchall()}
    assert rows[1][2] == 1.2947 and rows[3][1] == "error" and rows[3][3].startswith("NoDataInBounds")
    assert con.execute("SELECT mgco2e FROM ef_loss_year_bins WHERE location_id = 1").fetchone()[0] == 100.123456789
    ef_date, ef_version = con.execute("SELECT ef_analysis_date, ef_dataset_version FROM lists").fetchone()
    assert ef_date is not None and ef_version is not None


def test_target_year_sums_copy_swap_and_delete_like_the_bins(tmp_path):
    _run_db(tmp_path / "run.duckdb")
    display = str(tmp_path / "display.duckdb")
    con = _bridge(tmp_path, analyses=("post2020", "alerts", "ef"))
    sql = ("SELECT location_id, gas, year, mgco2e FROM ef_target_year_sums "
           "ORDER BY location_id, gas, year")
    assert con.execute(sql).fetchall() == [(1, "co2", 2025, 100.123456789)]
    con.close()

    # A rerun swap replaces the row (delete-then-insert), never appends a second one.
    run_db = str(tmp_path / "run.duckdb")
    rc = duckdb.connect(run_db)
    rc.execute("UPDATE run_ef_target_year_sums SET mgco2e = 200.5 WHERE location_id = 1")
    rc.close()
    bridge.swap_run_into_list(display, run_db, RUN, "L-1", WINDOW, years=YEARS)
    con = duckdb.connect(display)
    assert con.execute(sql).fetchall() == [(1, "co2", 2025, 200.5)]

    schema.delete_list_rows(con, "L-1")
    assert con.execute("SELECT count(*) FROM ef_target_year_sums").fetchone()[0] == 0
    con.close()


def test_a_run_db_from_an_older_build_commits_without_target_year_sums(tmp_path):
    _run_db(tmp_path / "run.duckdb")
    _drop_target_year_sums(tmp_path / "run.duckdb")
    con = _bridge(tmp_path, analyses=("post2020", "alerts", "ef"))
    assert con.execute("SELECT count(*) FROM ef_results").fetchone()[0] == 3
    assert con.execute("SELECT count(*) FROM ef_loss_year_bins").fetchone()[0] == 2
    assert con.execute("SELECT count(*) FROM ef_target_year_sums").fetchone()[0] == 0
    bridge.write_ef_yields(con, "L-1", [(1, 2025, 1399.98)])
    bridge.refresh_ef_yield_status(con, "L-1")
    rows = {r["location_id"]: r for r in queries.get_ef_results(con, "L-1", year=2025)["rows"]}
    expected = _factors_from_bins()
    assert rows[1]["status"] == "ok"
    assert rows[1]["ef"] == {g: expected[g] for g in ("total", "co2", "ch4", "n2o")}
    con.close()


def test_a_swap_of_a_run_db_from_an_older_build_commits_without_target_year_sums(tmp_path):
    _run_db(tmp_path / "run.duckdb")
    display = str(tmp_path / "display.duckdb")
    con = _bridge(tmp_path, analyses=("post2020", "alerts", "ef"))
    bridge.write_ef_yields(con, "L-1", [(1, 2025, 1399.98)])
    bridge.refresh_ef_yield_status(con, "L-1")
    con.close()
    _drop_target_year_sums(tmp_path / "run.duckdb")
    bridge.swap_run_into_list(display, str(tmp_path / "run.duckdb"), RUN, "L-1", WINDOW, years=YEARS)
    con = duckdb.connect(display)
    assert con.execute("SELECT count(*) FROM ef_results").fetchone()[0] == 3
    assert con.execute("SELECT count(*) FROM ef_loss_year_bins").fetchone()[0] == 2
    assert con.execute("SELECT count(*) FROM ef_target_year_sums").fetchone()[0] == 0
    rows = {r["location_id"]: r for r in queries.get_ef_results(con, "L-1", year=2025)["rows"]}
    expected = _factors_from_bins()
    assert rows[1]["status"] == "ok"
    assert rows[1]["ef"] == {g: expected[g] for g in ("total", "co2", "ch4", "n2o")}
    con.close()


def test_add_ef_from_a_run_db_from_an_older_build_commits_without_target_year_sums(tmp_path):
    _run_db(tmp_path / "run.duckdb")
    display = str(tmp_path / "display.duckdb")
    con = _bridge(tmp_path)   # the list before it opts in to ef
    assert con.execute("SELECT count(*) FROM ef_results").fetchone()[0] == 0
    con.close()
    _drop_target_year_sums(tmp_path / "run.duckdb")
    bridge.add_ef_to_list(display, str(tmp_path / "run.duckdb"), RUN, "L-1", years=YEARS)
    con = duckdb.connect(display)
    assert con.execute("SELECT analyses FROM lists").fetchone()[0] == ["post2020", "alerts", "ef"]
    assert con.execute("SELECT count(*) FROM ef_results").fetchone()[0] == 3
    assert con.execute("SELECT count(*) FROM ef_loss_year_bins").fetchone()[0] == 2
    assert con.execute("SELECT count(*) FROM ef_target_year_sums").fetchone()[0] == 0
    bridge.write_ef_yields(con, "L-1", [(1, 2025, 1399.98)])
    bridge.refresh_ef_yield_status(con, "L-1")
    rows = {r["location_id"]: r for r in queries.get_ef_results(con, "L-1", year=2025)["rows"]}
    expected = _factors_from_bins()
    assert rows[1]["status"] == "ok"
    assert rows[1]["ef"] == {g: expected[g] for g in ("total", "co2", "ch4", "n2o")}
    con.close()


def test_an_opted_in_list_with_no_ef_rows_in_the_run_has_no_finished_ef_state(tmp_path):
    """No ef rows in the run means no ef state: an empty analysis is never reported as finished."""
    _run_db(tmp_path / "run.duckdb", with_ef=False)
    con = _bridge(tmp_path, analyses=("post2020", "alerts", "ef"))
    # The plots the pass never reached carry a pending identity row (NOT_COMPUTED, no number), none finished.
    assert {r[0] for r in con.execute("SELECT status FROM ef_results").fetchall()} == {"pending"}
    assert set(integrity.finished_state_map(con, "L-1", analysis="ef").values()) <= {integrity.NOT_COMPUTED}


def test_yield_needed_is_finished_error_is_failed_and_the_gate_follows(tmp_path):
    _run_db(tmp_path / "run.duckdb")
    display = str(tmp_path / "display.duckdb")
    con = _bridge(tmp_path, analyses=("post2020", "alerts", "ef"))
    # no yield stored anywhere: locations 1 and 2 are yield_needed (finished), location 3 failed
    assert {r[0]: r[1] for r in con.execute("SELECT location_id, status FROM ef_results").fetchall()} == {
        1: "yield_needed", 2: "yield_needed", 3: "error"}
    states = integrity.finished_state_map(con, "L-1", analysis="ef")
    assert states == {1: integrity.COMPLETE, 2: integrity.COMPLETE, 3: integrity.FAILED}
    assert export_gate.export_permission(con, "L-1", analysis="ef", loc_id=1).permitted is True
    assert export_gate.export_permission(con, "L-1", analysis="ef", loc_id=3).permitted is False
    # a pending (not yet computed) row is not finished and never exports
    con.execute("UPDATE ef_results SET status = 'pending' WHERE location_id = 2")
    assert integrity.resolve_object_state(con, "L-1", 2, analysis="ef") == integrity.NOT_COMPUTED
    assert export_gate.export_permission(con, "L-1", analysis="ef", loc_id=2).permitted is False
    con.close()
    assert display


def test_writing_a_yield_flips_yield_needed_to_ok(tmp_path):
    _run_db(tmp_path / "run.duckdb")
    con = _bridge(tmp_path, analyses=("post2020", "alerts", "ef"))
    bridge.write_ef_yields(con, "L-1", [(1, 2025, 1399.98)])
    bridge.refresh_ef_yield_status(con, "L-1")
    assert {r[0]: r[1] for r in con.execute("SELECT location_id, status FROM ef_results").fetchall()} == {
        1: "ok", 2: "yield_needed", 3: "error"}


def test_yield_survives_an_in_place_update_and_a_commit_but_not_a_list_delete(tmp_path):
    _run_db(tmp_path / "run.duckdb")
    display = str(tmp_path / "display.duckdb")
    con = _bridge(tmp_path, analyses=("post2020", "alerts", "ef"))
    bridge.write_ef_yields(con, "L-1", [(1, 2025, 1399.98), (1, 2024, 1300.0)])
    con.close()
    bridge.swap_run_into_list(display, str(tmp_path / "run.duckdb"), RUN, "L-1", WINDOW, years=YEARS)
    con = duckdb.connect(display)
    assert con.execute("SELECT year, yield_kg_ha FROM ef_yield WHERE location_id = 1 ORDER BY year").fetchall() == [
        (2024, 1300.0), (2025, 1399.98)]
    assert {r[0]: r[1] for r in con.execute("SELECT location_id, status FROM ef_results").fetchall()}[1] == "ok"
    con.close()
    # a second commit of the same list (bridge_run_to_list is delete-then-insert) keeps the yield input too
    con = _bridge(tmp_path, analyses=("post2020", "alerts", "ef"))
    assert con.execute("SELECT count(*) FROM ef_yield").fetchone()[0] == 2
    schema.delete_list_rows(con, "L-1")
    assert con.execute("SELECT count(*) FROM ef_yield").fetchone()[0] == 0
    assert con.execute("SELECT count(*) FROM ef_results").fetchone()[0] == 0


def test_rerun_carries_the_stored_yield_into_the_rebuilt_features(tmp_path):
    from app.ingest import rerun

    _run_db(tmp_path / "run.duckdb")
    con = _bridge(tmp_path, analyses=("post2020", "alerts", "ef"))
    bridge.write_ef_yields(con, "L-1", [(2, 2025, 6189.34)])
    assert rerun._ef_yields(con, "L-1") == {2: {2025: 6189.34}}
    assert rerun._ef_yields(duckdb.connect(":memory:"), "none") == {}
