# SPDX-License-Identifier: Apache-2.0

"""BEHAVIOURAL CHECK: failure-ish input states never read as `Idle`.

An executing test asserting that for every failure-ish input state, NO read path RETURNS
`Idle`, and NO read path SORTS AS `Idle`. It is behavioural: it asserts OUTPUTS, never
source text, so it catches the literal `= "Idle"` form, the symbolic `IDLE` form, AND the
arrangement form (a wrong integer in a sort key) with one assertion per producer.

Failure-ish inputs (both causes):
  CAUSE-A  the viz_status table is absent            -> "could not look"
  CAUSE-B  the persisted viz_status.status is a      -> "looked and could not read"
           value outside the closed wire vocabulary

A new site that maps either cause to `Idle` (or to Idle's rank 2) fails the build as soon as
it is written. Covered on the two live viz-status API read paths: the per-row
`get_status_row` and the list `get_viz_status_for_list`.
"""
from __future__ import annotations

import duckdb
import pytest

from app.core import viz_status as vz
from app.results import integrity, queries
from app.results.viz_status_vocab import IDLE, UNDETERMINED


def _analysis_only_db() -> duckdb.DuckDBPyConnection:
    """Everything EXCEPT viz_status — the CAUSE-A fixture (table absent)."""
    from app.results.schema import _all_ddl

    con = duckdb.connect()
    for ddl in _all_ddl([2021]):
        if "CREATE TABLE IF NOT EXISTS viz_status" in ddl:
            continue
        con.execute(ddl)
    con.execute(
        "INSERT INTO post2020_results (list_id, location_id, load_order, name, status) "
        "VALUES ('L1', 1, 1, 'AOI', 'ok')"
    )
    con.execute(
        "INSERT INTO alerts_results (list_id, location_id, load_order, name, status) "
        "VALUES ('L1', 1, 1, 'AOI', 'ok')"
    )
    return con


def _cause_b_db() -> duckdb.DuckDBPyConnection:
    """Full schema + a viz_status row holding an UNRECOGNISED persisted status."""
    from app.results.schema import _all_ddl

    con = duckdb.connect()
    for ddl in _all_ddl([2021]):
        con.execute(ddl)
    con.execute("DROP TABLE IF EXISTS viz_status")
    con.execute(
        "CREATE TABLE viz_status (list_id TEXT, location_id INTEGER, status TEXT, "
        "error_message TEXT, failure_reason TEXT, requested_at TIMESTAMP, processing_at TIMESTAMP, "
        "completed_at TIMESTAMP, failed_at TIMESTAMP, updated_at TIMESTAMP, "
        "PRIMARY KEY (list_id, location_id))"
    )
    con.execute(
        "INSERT INTO viz_status (list_id, location_id, status) VALUES ('L1', 1, 'LegacyWeirdValue')"
    )
    con.execute(
        "INSERT INTO post2020_results (list_id, location_id, load_order, name, status) "
        "VALUES ('L1', 1, 1, 'AOI', 'ok')"
    )
    con.execute(
        "INSERT INTO alerts_results (list_id, location_id, load_order, name, status) "
        "VALUES ('L1', 1, 1, 'AOI', 'ok')"
    )
    return con


CAUSE_A = "cause-a-table-absent"
CAUSE_B = "cause-b-unrecognised-status"
FIXTURES = {
    CAUSE_A: _analysis_only_db,
    CAUSE_B: _cause_b_db,
}


def _assert_not_idle_output(producer: str, value):
    assert value != IDLE, (
        f"GATE VIOLATION: producer {producer!r} rendered an undeterminable state as Idle. "
        "A failure-ish read must NEVER carry nothing-is-outstanding."
    )


@pytest.mark.parametrize("fixture_name", [CAUSE_A, CAUSE_B])
def test_gate_no_read_path_returns_idle(fixture_name):
    """Every read-path producer, both causes: the OUTPUT is never the Idle token."""
    con = FIXTURES[fixture_name]()

    try:
        # (1) per-row read path (GET .../viz-status)
        row = vz.get_status_row(con, "L1", 1)
        _assert_not_idle_output("get_status_row.status", row["status"])
        assert row["status"] == UNDETERMINED, f"{fixture_name}: {row['status']!r}"

        # (2) list read path (GET .../viz-status list)
        rows = queries.get_viz_status_for_list(con, "L1")
        assert rows, f"{fixture_name}: no rows projected"
        for r in rows:
            _assert_not_idle_output("get_viz_status_for_list.viz_status", r["viz_status"])
            assert r["viz_status"] == UNDETERMINED
            # sort_rank is the ARRANGEMENT form: an undetermined row must NOT sort as Idle.
            _assert_not_idle_output("get_viz_status_for_list.sort_rank", r["sort_rank"])
            assert r["sort_rank"] == 1, f"{fixture_name}: sort_rank = {r['sort_rank']!r}"

        # (3) integrity read path — never the Idle token (CAUSE-B may surface the raw
        # unrecognised value here; it is the RESOLVER that must turn it into UNDETERMINED,
        # asserted at (4)-(7)).
        wire = integrity._read_viz_wire(con, "L1", 1)
        _assert_not_idle_output("_read_viz_wire", wire)

        # (4) alerts resolved state (must be UNDETERMINED, not NOT_COMPUTED)
        state = integrity.resolve_object_state(con, "L1", 1, analysis="alerts")
        _assert_not_idle_output("resolve_object_state", integrity.to_wire(state))
        assert state == UNDETERMINED, f"{fixture_name}: {state!r}"
        assert integrity.to_wire(state) == UNDETERMINED

        # (5) finished-state map
        fsm = integrity.finished_state_map(con, "L1", analysis="alerts")
        assert fsm, f"{fixture_name}: empty finished-state map"
        for loc_id, st in fsm.items():
            _assert_not_idle_output("finished_state_map", integrity.to_wire(st))
            assert st == UNDETERMINED, f"{fixture_name}: fsm[{loc_id}] = {st!r}"

        # (6) finished-state check: an undetermined read is NOT finished (fail-closed).
        assert integrity.is_finished(con, "L1", 1, analysis="alerts") is False

        # (7) aggregate wire_state on the non-emitting path
        roster_ids = queries._union_roster_ids(con, "L1")
        roster_state = integrity.finished_state_map(con, "L1", analysis="alerts")
        out = queries.get_alerts_results(con, "L1")
        classification = queries.classify(roster_ids, roster_state, out["rows"])
        projected = queries.project(classification, out["rows"], roster_ids, roster_state=roster_state)
        agg = projected["aggregate"]
        if agg is not None and agg.get("wire_state") is not None:
            _assert_not_idle_output("aggregate.wire_state", agg["wire_state"])
            assert agg["wire_state"] == UNDETERMINED, f"{fixture_name}: {agg['wire_state']!r}"
    finally:
        con.close()


def test_gate_rank_layer_never_sorts_an_unranked_status_as_idle():
    """The ARRANGEMENT form: an unrankable status must sort at UNDETERMINED's rank 1,
    never Idle's rank 2 — the wrong integer, not the wrong word."""
    assert vz.sort_rank("LegacyWeirdValue") == 1
    assert vz.sort_rank("some_future_state") == 1
    # positive control: the change touches ONLY the miss path.
    assert vz.sort_rank(IDLE) == 2
    assert vz.sort_rank("Failed") == 0
    assert vz.sort_rank(UNDETERMINED) == 1


def test_gate_true_idle_still_idle_positive_control():
    """The instrument discriminates: a genuinely never-requested location (table present,
    row absent) is a TRUE Idle on every path — the gate is not just returning the new value."""
    from app.results.schema import _all_ddl

    con = duckdb.connect()
    try:
        for ddl in _all_ddl([2021]):
            con.execute(ddl)
        row = vz.get_status_row(con, "L1", 1)
        assert row["status"] == IDLE
        rows = queries.get_viz_status_for_list(con, "L1")
        assert rows == []  # no post2020_results rows -> no list rows
        assert integrity._read_viz_wire(con, "L1", 1) == IDLE
        assert integrity.to_wire(integrity.resolve_object_state(con, "L1", 1, analysis="alerts")) == IDLE
    finally:
        con.close()
