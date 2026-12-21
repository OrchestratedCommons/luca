# SPDX-License-Identifier: Apache-2.0
"""Every S3 read cost is kept with the price it was billed at, as permanent history."""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.config_datasets import CostModelConfig
from app.core import s3meter
from app.results import bridge, dbconnect, s3cost, s3history, store
from app.core.models import Post2020Result
from app.results.queries_lists import delete_list

YEARS = [2021, 2022, 2023, 2024, 2025]
WINDOW = {"start_date": "2026-02-01", "start_mode": "auto", "end_date": "2026-05-31", "end_mode": "auto"}
CM1 = CostModelConfig()
CM2 = CostModelConfig(get_per_1000=0.01, list_per_1000=0.02, transfer_per_gb=0.5, label="other")


def _run(tmp_path, run_id, cost_model=CM1, *, legacy=False, ops=(("int_dist", "GET", 100, 5_000_000),
                                                                  ("int_dist", "LIST", 10, 1000),
                                                                  ("int_dist", "CACHE", 7, 3000))):
    """A run DB holding the run's analysis S3 meter rows (priced as the engine writes them)."""
    path = str(Path(tmp_path) / f"{run_id}.duckdb")
    con = store.init_db(path, YEARS)
    store.insert_post2020(con, run_id, [Post2020Result(location_id=1, name="L1", status="ok", total_area_ha=1.0)], YEARS)
    con.execute("INSERT INTO runs VALUES (?, 'f.geojson', now(), now(), 1, 0, '{}')", [run_id])
    meter = s3meter.Meter("x", "analysis")
    for ds, op, n, b in ops:
        meter.add(ds, op, b)
        if n > 1:
            meter._counts[(ds, op)] = [n, b]
    s3meter.write_run(con, run_id, meter, None if legacy else cost_model)
    con.close()
    return path


def _commit(display_db, tmp_path, run_id, list_id="L-1", name="List one", **kw):
    bridge.bridge_run_to_list(display_db, _run(tmp_path, run_id, **kw), run_id, list_id, name, WINDOW, years=YEARS)


def _q(display_db, sql, *a):
    con = dbconnect.connect(display_db, read_only=True, retry_s=2.0)
    try:
        return con.execute(sql, list(a)).fetchall()
    finally:
        con.close()


def _reads(display_db, cm=CM1):
    con = dbconnect.connect(display_db, read_only=True, retry_s=2.0)
    try:
        return s3cost.list_reads(con, cm)
    finally:
        con.close()


def _history(display_db, cm=CM1):
    con = dbconnect.connect(display_db, read_only=True, retry_s=2.0)
    try:
        return s3history.history(con, cm)
    finally:
        con.close()


def test_commit_twice_keeps_both_runs_and_current_cost_equals_base(demo_db, tmp_path):
    _commit(demo_db, tmp_path, "RUN-A")
    base = _reads(demo_db)["L-1"]["cost_usd"]
    assert base > 0
    _commit(demo_db, tmp_path, "RUN-B")
    assert {r[0] for r in _q(demo_db, "SELECT run_id FROM s3_metering WHERE list_id='L-1'")} == {"RUN-A", "RUN-B"}
    assert _reads(demo_db)["L-1"]["cost_usd"] == pytest.approx(base)
    assert _history(demo_db)["totals"]["cost_usd"] == pytest.approx(2 * base)


def test_a_cost_model_change_after_a_run_changes_neither_stored_cost_nor_history(demo_db, tmp_path):
    _commit(demo_db, tmp_path, "RUN-A")
    before = _history(demo_db)["totals"]["cost_usd"]
    stored = _q(demo_db, "SELECT sum(cost_usd) FROM s3_metering")[0][0]
    assert _history(demo_db, CM2)["totals"]["cost_usd"] == pytest.approx(before) == pytest.approx(stored)
    assert _reads(demo_db, CM2)["L-1"]["cost_usd"] == pytest.approx(before)
    assert not _reads(demo_db, CM2)["L-1"]["estimated"]
    # the label is the one the row was billed under, not today's
    assert _reads(demo_db, CM2)["L-1"]["price_label"] == CM1.label
    assert _history(demo_db, CM2)["totals"]["price_labels"] == [CM1.label]


def test_a_deleted_list_stays_in_history_named_and_flagged_and_a_committed_list_is_not(demo_db, tmp_path):
    _commit(demo_db, tmp_path, "RUN-A", "L-1", "Doomed list")
    _commit(demo_db, tmp_path, "RUN-B", "L-2", "Kept list")
    assert {(r["list_name"], r["deleted"]) for r in _history(demo_db)["rows"]} == {("Doomed list", False), ("Kept list", False)}
    spend = _history(demo_db)["totals"]["cost_usd"]
    con = dbconnect.connect(demo_db, retry_s=2.0)
    try:
        assert delete_list(con, "L-1") is True
    finally:
        con.close()
    h = _history(demo_db)
    assert {(r["list_name"], r["deleted"]) for r in h["rows"]} == {("Doomed list", True), ("Kept list", False)}
    assert h["totals"]["cost_usd"] == pytest.approx(spend)


def test_a_legacy_row_with_no_price_is_estimated_not_backfilled(demo_db, tmp_path):
    _commit(demo_db, tmp_path, "RUN-A", legacy=True)
    assert _q(demo_db, "SELECT count(*) FROM s3_metering WHERE cost_usd IS NULL AND list_id='L-1'")[0][0] == 3
    r = _reads(demo_db)["L-1"]
    assert r["estimated"] is True and r["cost_usd"] > 0
    assert r["cost_usd"] == pytest.approx(s3cost.cost_usd(CM1, {"GET": 100, "LIST": 10}, 5_001_000))
    assert r["price_label"] == CM1.label and r["price_labels"] == [CM1.label]   # NULL label -> the current one, estimated
    assert _q(demo_db, "SELECT count(*) FROM s3_metering WHERE price_label IS NULL")[0][0] == 3
    h = _history(demo_db)
    assert h["totals"]["estimated"] is True and all(x["estimated"] for x in h["rows"])
    assert _q(demo_db, "SELECT count(*) FROM s3_metering WHERE cost_usd IS NULL")[0][0] == 3   # never backfilled
    # a legacy list is named from the lists row
    assert h["rows"][0]["list_name"] == "List one"


def test_bridging_the_same_run_twice_stores_its_rows_once(demo_db, tmp_path):
    _commit(demo_db, tmp_path, "RUN-A")
    n = _q(demo_db, "SELECT count(*) FROM s3_metering WHERE run_id='RUN-A'")[0][0]
    bridge.bridge_run_to_list(demo_db, str(Path(tmp_path) / "RUN-A.duckdb"), "RUN-A", "L-1", "List one", WINDOW, years=YEARS)
    assert n == 3 and _q(demo_db, "SELECT count(*) FROM s3_metering WHERE run_id='RUN-A'")[0][0] == 3


def test_a_cache_row_stores_cost_zero_and_is_not_billed(demo_db, tmp_path):
    _commit(demo_db, tmp_path, "RUN-A")
    cache = _q(demo_db, "SELECT cost_usd, get_per_1000 FROM s3_metering WHERE op='CACHE'")
    assert cache == [(0.0, CM1.get_per_1000)]
    row = _history(demo_db)["rows"][0]
    assert row["cache_requests"] == 7 and "CACHE" not in row["requests_by_op"] and row["bytes"] == 5_001_000


def test_the_price_and_list_name_are_stored_with_the_row(demo_db, tmp_path):
    _commit(demo_db, tmp_path, "RUN-A", cost_model=CM2)
    got = _q(demo_db, "SELECT DISTINCT get_per_1000, list_per_1000, transfer_per_gb, list_name FROM s3_metering")
    assert got == [(0.01, 0.02, 0.5, "List one")]


_FORBIDDEN = re.compile(r"\b(DELETE\s+FROM|UPDATE|TRUNCATE(\s+TABLE)?|DROP\s+TABLE(\s+IF\s+EXISTS)?|DROP\s+COLUMN)\s+(\w+\s+)?\"?s3_metering\b"
                        r"|ALTER\s+TABLE\s+s3_metering\s+DROP\s+COLUMN", re.I)


def _violations(root: Path) -> list[str]:
    out = []
    for p in sorted(root.rglob("*.py")):
        text = p.read_text(encoding="utf-8")
        for m in _FORBIDDEN.finditer(text):
            out.append(f"{p}:{text.count(chr(10), 0, m.start()) + 1}: {m.group(0)}")
    return out


def test_nothing_in_app_deletes_or_updates_s3_metering():
    assert _violations(Path("app")) == []


def test_the_guard_catches_a_planted_delete(tmp_path):
    (tmp_path / "ok.py").write_text('con.execute("ALTER TABLE s3_metering ADD COLUMN x TEXT")\n'
                                    'con.execute("ALTER TABLE s3_metering ALTER COLUMN list_id DROP NOT NULL")\n')
    assert _violations(tmp_path) == []
    for stmt in ("DELETE FROM s3_metering WHERE list_id = ?", "UPDATE s3_metering SET cost_usd = 0",
                 "DROP TABLE s3_metering", "ALTER TABLE s3_metering DROP COLUMN cost_usd", "TRUNCATE s3_metering"):
        (tmp_path / "bad.py").write_text(f'con.execute("{stmt}")\n')
        assert _violations(tmp_path), stmt


def test_non_list_reads_are_skipped_by_the_list_readers_and_listed_in_history(demo_db, tmp_path):
    _commit(demo_db, tmp_path, "RUN-A")
    base = _reads(demo_db)["L-1"]
    meter = s3meter.Meter(None, "manifest")
    meter.add("manifest", "GET", 4000)
    s3meter.write_display(demo_db, meter, cost_model=CM1)
    assert _reads(demo_db) == {"L-1": base}
    con = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        assert s3cost.latest_measurement(con, "manifest") is None
    finally:
        con.close()
    rows = [r for r in _history(demo_db)["rows"] if r["list_id"] is None]
    assert len(rows) == 1 and rows[0]["phase"] == "manifest" and rows[0]["list_name"] is None and not rows[0]["deleted"]


def test_an_old_display_table_is_widened_additively(tmp_path):
    db = str(tmp_path / "old.duckdb")
    con = dbconnect.connect(db, retry_s=2.0)
    con.execute("CREATE TABLE s3_metering (list_id TEXT NOT NULL, run_id TEXT, phase TEXT NOT NULL, dataset TEXT NOT NULL, "
                "op TEXT NOT NULL, requests BIGINT NOT NULL, bytes BIGINT NOT NULL, recorded_at TIMESTAMP DEFAULT now())")
    con.execute("INSERT INTO s3_metering VALUES ('x', 'r', 'analysis', 'd', 'GET', 5, 50, now())")
    from app.results import schema
    schema.migrate_s3_metering(con)
    schema.migrate_s3_metering(con)
    con.execute("INSERT INTO s3_metering (list_id, phase, dataset, op, requests, bytes) VALUES (NULL, 'probe', 'd', 'GET', 1, 1)")
    assert con.execute("SELECT count(*), count(cost_usd) FROM s3_metering").fetchone() == (2, 0)
    con.close()


def test_the_history_route_is_read_only_and_returns_rows_and_totals(client, demo_db, tmp_path):
    _commit(demo_db, tmp_path, "RUN-A")
    body = client.get("/api/s3-reads/history").json()
    assert body["totals"]["requests"] == 110 and body["rows"][0]["list_name"] == "List one"
    assert client.post("/api/s3-reads/history").status_code == 405


def test_each_row_keeps_the_label_it_was_billed_under_and_mixed_labels_are_listed_not_joined(demo_db, tmp_path):
    _commit(demo_db, tmp_path, "RUN-A", "L-1", "List one", cost_model=CM1)
    _commit(demo_db, tmp_path, "RUN-B", "L-2", "List two", cost_model=CM2)
    h = _history(demo_db, CM2)          # the CURRENT model is CM2: it must not relabel the CM1 rows
    by_list = {r["list_id"]: r for r in h["rows"]}
    assert by_list["L-1"]["price_label"] == CM1.label and by_list["L-2"]["price_label"] == "other"
    assert by_list["L-1"]["cost_usd"] == pytest.approx(s3cost.cost_usd(CM1, {"GET": 100, "LIST": 10}, 5_001_000))
    assert by_list["L-2"]["cost_usd"] == pytest.approx(s3cost.cost_usd(CM2, {"GET": 100, "LIST": 10}, 5_001_000))
    assert h["totals"]["price_labels"] == sorted([CM1.label, "other"]) and h["totals"]["price_label"] is None
    assert h["totals"]["cost_usd"] == pytest.approx(by_list["L-1"]["cost_usd"] + by_list["L-2"]["cost_usd"])
    assert not h["totals"]["estimated"]
    # the same list billed under both models: the list reads say null + both labels, never a joined string
    meter = s3meter.Meter("L-1", "precompute")
    meter.add("int_dist", "GET", 10)
    s3meter.write_display(demo_db, meter, cost_model=CM2)
    r = _reads(demo_db, CM2)
    assert r["L-1"]["price_label"] is None and r["L-1"]["price_labels"] == sorted([CM1.label, "other"])
    assert r["L-1"]["analysis"]["price_label"] == CM1.label and r["L-1"]["map"]["price_label"] == "other"
    assert r["L-2"]["price_label"] == "other"
    l1 = [x for x in _history(demo_db, CM2)["rows"] if x["list_id"] == "L-1"]
    assert {x["phase"]: x["price_label"] for x in l1} == {"analysis": CM1.label, "precompute": "other"}


def test_a_run_db_from_an_older_build_is_widened_and_takes_priced_rows(tmp_path):
    import duckdb
    path = str(tmp_path / "old-run.duckdb")
    con = duckdb.connect(path)
    con.execute("CREATE TABLE run_s3_metering (run_id TEXT NOT NULL, phase TEXT NOT NULL, dataset TEXT NOT NULL, "
                "op TEXT NOT NULL, requests BIGINT NOT NULL, bytes BIGINT NOT NULL)")
    cols = {r[0] for r in con.execute("SELECT column_name FROM duckdb_columns() WHERE table_name = 'run_s3_metering'").fetchall()}
    assert "price_label" not in cols   # precondition
    con.close()
    con = store.init_db(path, YEARS)
    meter = s3meter.Meter("x", "analysis")
    meter.add("int_dist", "GET", 5000)
    s3meter.write_run(con, "R1", meter, CM1)
    assert con.execute("SELECT count(*), count(price_label), count(cost_usd) FROM run_s3_metering").fetchone() == (1, 1, 1)
    con.close()


def test_migrate_s3_metering_is_idempotent_and_absent_table_safe_on_both_db_shapes(tmp_path):
    from app.results import schema
    display = dbconnect.connect(str(tmp_path / "d.duckdb"), retry_s=2.0)
    display.execute(schema.DDL_S3_METERING)
    run = store.init_db(str(tmp_path / "r.duckdb"), YEARS)
    for con in (display, run):
        schema.migrate_s3_metering(con)
        schema.migrate_s3_metering(con)
    bare = dbconnect.connect(str(tmp_path / "bare.duckdb"), retry_s=2.0)
    schema.migrate_s3_metering(bare)   # neither table exists
    for con in (display, run, bare):
        con.close()
