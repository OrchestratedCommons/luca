# SPDX-License-Identifier: Apache-2.0
"""Eligibility-gate ownership (integrity), fail-closed default, and batched state resolution."""
import pytest

from app.results import integrity, queries
from app.results.alerts_dates import alert_day_number_from_iso
from tests.results.test_custom_window_display_integrity import (
    CountingConn,
    _insert_alert,
    _insert_bin,
    _insert_post,
    _insert_viz,
    _mk_conn,
    _seed_display_states,
)

pytestmark = pytest.mark.register

LIST_ID = "cw-001"


def test_gate_is_owned_by_integrity_and_reexported_by_queries():
    assert integrity.gate_alerts_eligibility("ok", {"a": 1}) == {"a": 1}
    assert integrity.gate_alerts_eligibility("error", {"a": 1}) == {"a": None}
    assert queries.gate_alerts_eligibility("error", {"a": 1}) == {"a": None}


def test_default_gate_fails_closed_when_queries_attribute_is_missing(monkeypatch, tmp_path):
    conn, _ = _mk_conn(tmp_path)
    try:
        _insert_post(conn, LIST_ID, 1, status="ok")
        _insert_alert(conn, LIST_ID, 1, status="ok", area=9.0)
        monkeypatch.delattr(queries, "gate_alerts_eligibility")
        # A COMPLETE location whose own alerts status is not "ok" must be withheld even
        # when the caller passes no gate and nothing can be looked up on queries.
        values = {"status": "error", "alert_area_ha": 9.0, "sbtn_alert_area_ha": 4.0}
        gated, wire = integrity.gate_location_alert_values(conn, LIST_ID, 1, values)
        assert wire == "Complete"
        assert gated["alert_area_ha"] is None
        assert gated["sbtn_alert_area_ha"] is None
    finally:
        conn.close()


def _seeded(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    _seed_display_states(conn, LIST_ID)
    # A second complete location that is also viz-Complete, and a Failed viz one.
    for loc in (6, 7):
        _insert_post(conn, LIST_ID, loc, status="ok")
        _insert_alert(conn, LIST_ID, loc, status="ok", area=3.0)
    _insert_viz(conn, LIST_ID, 6, "Complete")
    _insert_viz(conn, LIST_ID, 7, "Failed")
    return conn


def test_equivalence_alerts_results_states_match_per_row_resolver(tmp_path):
    """Equivalence (not a regression): batched states equal the per-location resolver's."""
    conn = _seeded(tmp_path)
    try:
        out = queries.get_alerts_results(conn, LIST_ID)
        expected = {
            loc: integrity.to_wire(integrity.resolve_object_state(conn, LIST_ID, loc, analysis="alerts"))
            for loc in range(1, 8)
        }
        got = {r["location_id"]: r["wire_state"] for r in out["rows"]}
        assert got == expected
        assert set(expected.values()) >= {"Complete", "Stale", "Processing", "Failed", "Idle"}
        by_id = {r["location_id"]: r for r in out["rows"]}
        for loc, wire in expected.items():
            if wire != "Complete":
                assert by_id[loc]["alert_area_ha"] is None
        assert by_id[1]["alert_area_ha"] == pytest.approx(15.0)
    finally:
        conn.close()


def test_equivalence_custom_window_states_match_per_row_resolver(tmp_path):
    """Equivalence (not a regression): the windowed path resolves the same states."""
    conn = _seeded(tmp_path)
    try:
        day = alert_day_number_from_iso("2026-01-03")
        for loc in (6, 7):
            _insert_bin(conn, LIST_ID, loc, day, 1.0, 0.5, 0.3)
        out = queries.reaggregate_alerts_custom_window(
            conn, LIST_ID, day, day, "2026-01-03", "2026-01-03"
        )
        expected = {
            loc: integrity.to_wire(integrity.resolve_object_state(conn, LIST_ID, loc, analysis="alerts"))
            for loc in range(1, 8)
        }
        assert {r["location_id"]: r["wire_state"] for r in out["rows"]} == expected
    finally:
        conn.close()


def test_get_alerts_results_does_not_resolve_per_row(tmp_path):
    conn = _seeded(tmp_path)
    try:
        counted = CountingConn(conn)
        out = queries.get_alerts_results(counted, LIST_ID)
        assert len(out["rows"]) == 7
        # Only the post2020-only location (5) is missing from the alerts map.
        assert counted.resolve_viz_queries == 1
        assert counted.resolve_alert_status_queries == 1
    finally:
        conn.close()
