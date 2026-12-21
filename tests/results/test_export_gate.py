# SPDX-License-Identifier: Apache-2.0

"""Tests for the export gate shared by the CSV and PDF exports.

The gate refuses an export until the analysis has finished (no metrics or
exports before then). Covers the CSV refusal rule, the fail-closed refusal on a
missing list or an unexpected error, the trustworthy/untrustworthy counts split
for halted lists, and that `LIST_COMPLETE` is never compared outside the gate.
"""

import duckdb
import pytest

from app.results.export_gate import (
    LIST_NOT_FINISHED,
    LIST_NOT_FOUND,
    NOTHING_COMPUTED,
    ExportPermission,
    export_permission,
)
from app.results.integrity import LIST_COMPLETE, LIST_INCOMPLETE
from app.results.schema import init_db


def _insert_list(conn, list_id, *, status, computed, total, analyses=("post2020",)):
    conn.execute(
        """
        INSERT INTO lists (
            list_id, name, location_count, analyses, status, computed, total
        ) VALUES (?, ?, 1, ?, ?, ?, ?)
        """,
        [list_id, list_id, list(analyses), status, computed, total],
    )


def _insert_finished_row(conn, list_id, location_id=1):
    conn.execute(
        "INSERT INTO post2020_results (list_id, location_id, load_order, name, status) VALUES (?, ?, 0, 'x', 'ok')",
        [list_id, location_id],
    )


def _fresh_conn(tmp_path, name="gate.duckdb"):
    conn = duckdb.connect(str(tmp_path / name))
    init_db(conn)
    return conn


# --- The gate reproduces the CSV path's refusal semantics ---------------------

def test_permitted_complete_list(tmp_path):
    conn = _fresh_conn(tmp_path)
    _insert_list(conn, "ok", status="COMPLETE", computed=5, total=5)
    perm = export_permission(conn, "ok", analysis="post2020")
    assert perm.permitted is True
    assert perm.reason is None
    assert perm.list_status == LIST_COMPLETE
    assert perm.computed == 5
    assert perm.total == 5
    assert perm.counts_trustworthy is True
    conn.close()


def test_refused_nothing_computed_pattern_matches_csv(tmp_path):
    """Only a COMPLETE list proceeds; an INCOMPLETE one is refused, with or without a finished object."""
    for status, computed, total, finished, expected, reason in [
        ("INCOMPLETE", 0, 5, False, False, NOTHING_COMPUTED),   # halted-zero
        ("INCOMPLETE", 3, 5, True, False, LIST_NOT_FINISHED),   # one finished object is not the list
        ("COMPLETE", 5, 5, False, True, None),                  # complete ⇒ proceeds regardless
    ]:
        conn = _fresh_conn(tmp_path, f"case-{status}-{computed}-{total}-{finished}.duckdb")
        _insert_list(conn, "l", status=status, computed=computed, total=total)
        if finished:
            _insert_finished_row(conn, "l")
        perm = export_permission(conn, "l", analysis="post2020")
        assert perm.permitted is expected, (status, computed, total, finished, perm)
        assert perm.reason == reason
        conn.close()


def test_refused_with_reason_nothing_computed(tmp_path):
    conn = _fresh_conn(tmp_path)
    _insert_list(conn, "halted", status="INCOMPLETE", computed=0, total=5)
    perm = export_permission(conn, "halted", analysis="post2020")
    assert perm.permitted is False
    assert perm.reason == NOTHING_COMPUTED
    assert perm.list_status == LIST_INCOMPLETE
    assert perm.computed == 0
    assert perm.total == 5
    assert perm.counts_trustworthy is True  # halted-zero is genuinely trustworthy
    conn.close()


# --- LIST_NOT_FOUND → refusal, not grant ----------------------------------------

def test_missing_list_refused_not_permitted(tmp_path):
    conn = _fresh_conn(tmp_path)
    perm = export_permission(conn, "no-such-list", analysis="post2020")
    assert perm.permitted is False
    assert perm.reason == LIST_NOT_FOUND
    conn.close()


# --- Unexpected server error ⇒ refusal, fail-closed -----------------------------

def test_unexpected_error_refuses(monkeypatch, tmp_path):
    import app.results.export_gate as gate

    def boom(*_a, **_k):
        raise RuntimeError("injected")

    monkeypatch.setattr(gate, "list_completeness", boom)
    conn = _fresh_conn(tmp_path)
    perm = export_permission(conn, "anything", analysis="post2020")
    assert perm.permitted is False
    conn.close()


def test_csv_route_refuses_on_gate_error_never_200(monkeypatch, client):
    """At the HTTP surface: an unexpected gate error must refuse (never fall
    through to a 200 CSV). The router maps a reason-less refusal to 500, not export."""
    from app.api.routers import lists as lists_router

    monkeypatch.setattr(
        lists_router,
        "export_permission",
        lambda conn, list_id, *, analysis: ExportPermission(
            permitted=False,
            reason=None,
            list_status="INCOMPLETE",
            computed=None,
            total=None,
            counts_trustworthy=False,
        ),
    )
    res = client.get("/api/lists/demo-001/export?analysis=post2020")
    assert res.status_code == 500
    assert b"location_id,location_name" not in res.content


def test_permission_endpoint_shape(client):
    """The permission endpoint returns the verdict plus the counts split."""
    res = client.get("/api/lists/demo-001/export/permission?analysis=post2020")
    assert res.status_code == 200
    body = res.json()
    assert set(body) == {
        "permitted",
        "reason",
        "list_status",
        "computed",
        "total",
        "counts_trustworthy",
    }
    assert isinstance(body["permitted"], bool)
    assert isinstance(body["counts_trustworthy"], bool)


# --- Counts split — a nulled computed is UNTRUSTWORTHY, not zero ---------------

def test_counts_trustworthy_false_is_split_not_zero(tmp_path):
    """Status=INCOMPLETE computed=100 total=100 is untrustworthy (computed<total fails).
    The gate must set counts_trustworthy=False so the client never prints 100/100."""
    conn = _fresh_conn(tmp_path)
    _insert_list(conn, "contradiction", status="INCOMPLETE", computed=100, total=100)
    _insert_finished_row(conn, "contradiction")
    perm = export_permission(conn, "contradiction", analysis="post2020")
    # One finished object ⇒ a LIST_NOT_FINISHED refusal (not NOTHING_COMPUTED); the
    # counts split must flag the counts as untrustworthy and null them.
    assert perm.permitted is False
    assert perm.reason == LIST_NOT_FINISHED
    assert perm.counts_trustworthy is False
    assert perm.computed is None
    assert perm.total is None
    conn.close()


def test_counts_trustworthy_true_for_partial_halt(tmp_path):
    """Status=INCOMPLETE computed=37 total=100 is trustworthy — the counts split
    keeps the pair so the client prints 37/100."""
    conn = _fresh_conn(tmp_path)
    _insert_list(conn, "midway", status="INCOMPLETE", computed=37, total=100)
    _insert_finished_row(conn, "midway")
    perm = export_permission(conn, "midway", analysis="post2020")
    assert perm.permitted is False
    assert perm.reason == LIST_NOT_FINISHED
    assert perm.counts_trustworthy is True
    assert perm.computed == 37
    assert perm.total == 100
    conn.close()


# --- No LIST_COMPLETE comparison outside export_gate ----------------------------

def test_no_second_list_complete_gate_in_routers():
    """The completeness predicate lives in ONE module (export_gate) and the routers
    only import and route through it (the single chokepoint)."""
    import pathlib

    routers = pathlib.Path("app/api/routers")
    matches = []
    for p in routers.glob("*.py"):
        if p.name == "lists.py":
            continue  # lists.py imports the gate (checked below)
        for lineno, line in enumerate(p.read_text().splitlines(), 1):
            if "LIST_COMPLETE" in line and "import" not in line:
                matches.append(f"{p}:{lineno}")
    assert matches == [], f"second LIST_COMPLETE comparison in routers: {matches}"

    # lists.py must reference LIST_COMPLETE ONLY via the gate import, not a comparison.
    lists_src = (routers / "lists.py").read_text()
    assert "export_permission" in lists_src
    assert "LIST_COMPLETE" not in lists_src  # the inline comparison is gone
