# SPDX-License-Identifier: Apache-2.0
"""The one "All locations" verdict both tabs use (operator ruling: Post-2020 follows Alerts).

Once no member is unfinished, the aggregate sums the members with results and discloses the members that
finished in error (`excluded_count`, `aggregate_scope` "disclosed_subset"). While any member is unfinished it is
withheld (no metric until finished); when every member is in error there is nothing to sum."""

from app.results import integrity
from app.results.queries import (
    ALERTS_CLASS_CONTRIBUTOR,
    ALERTS_CLASS_EXCLUDED,
    ALERTS_CLASS_PENDING,
    _build_post2020_aggregate,
    aggregate_verdict,
    classify,
)


def _row(loc_id: int, status: str, state: str, area: float = 10.0) -> dict:
    return {"location_id": loc_id, "status": status, "wire_state": integrity.to_wire(state),
            "total_area_ha": area, "sbtn_loss_ha": 1.0, "sbtn_loss_2021": 1.0, "jrc_loss_2021": 2.0}


def _roster(ok: int, err: int, pending: int = 0):
    rows, state = [], {}
    for i in range(ok + err + pending):
        if i < ok:
            st, s = "ok", integrity.COMPLETE
        elif i < ok + err:
            st, s = "error", integrity.FAILED
        else:
            st, s = "pending", integrity.PROCESSING
        rows.append(_row(i, st, s))
        state[i] = s
    return [r["location_id"] for r in rows], state, rows


def test_error_members_are_excluded_and_disclosed():
    ids, state, rows = _roster(ok=270, err=8)
    classification = classify(ids, state, rows)
    assert sum(c == ALERTS_CLASS_EXCLUDED for c in classification.values()) == 8
    v = aggregate_verdict(classification, len(ids))
    assert v["emit"] is True
    assert v["excluded_count"] == 8
    assert v["aggregate_scope"] == "disclosed_subset"
    assert v["percent_computable"] == 270 / 278

    contributors = [r for r in rows if r["location_id"] in set(v["contributors"])]
    agg = _build_post2020_aggregate(contributors, total=len(ids), verdict=v, years=[2021])
    assert agg["total_area_ha"] == 2700.0            # the 270 with results, never the error rows
    assert agg["sbtn_loss_2021"] == 270.0
    assert agg["excluded_count"] == 8
    assert agg["aggregate_scope"] == "disclosed_subset"


def test_no_error_member_scope_all():
    ids, state, rows = _roster(ok=5, err=0)
    v = aggregate_verdict(classify(ids, state, rows), len(ids))
    assert v["emit"] is True
    assert v["excluded_count"] == 0
    assert v["aggregate_scope"] == "all"


def test_unfinished_member_withholds_the_totals():
    ids, state, rows = _roster(ok=270, err=7, pending=1)
    classification = classify(ids, state, rows)
    assert sum(c == ALERTS_CLASS_PENDING for c in classification.values()) == 1
    v = aggregate_verdict(classification, len(ids))
    assert v["emit"] is False
    assert v["aggregate_scope"] is None and v["percent_computable"] is None
    contributors = [r for r in rows if r["location_id"] in set(v["contributors"])]
    agg = _build_post2020_aggregate(contributors, total=len(ids), verdict=v, years=[2021])
    assert agg["total_area_ha"] is None and agg["sbtn_loss_2021"] is None


def test_all_error_has_nothing_to_sum():
    ids, state, rows = _roster(ok=0, err=4)
    v = aggregate_verdict(classify(ids, state, rows), len(ids))
    assert v["emit"] is False
    assert v["excluded_count"] == 4
    assert not v["pending"] and not v["unknown"] and not v["contributors"]
    agg = _build_post2020_aggregate([], total=len(ids), verdict=v, years=[2021])
    assert agg["total_area_ha"] is None


def test_contributor_requires_complete_and_ok():
    ids, state, rows = _roster(ok=2, err=0)
    classification = classify(ids, state, rows)
    assert set(classification.values()) == {ALERTS_CLASS_CONTRIBUTOR}
