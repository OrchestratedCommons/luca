# SPDX-License-Identifier: Apache-2.0

"""Failure-reason vocabulary tests.

Covers the single-sourced vocabulary and its disjointness, import-time drift detection, the keyword-only
`mark_failed` signature and its production call sites, the derived wire Literal, the write boundary, two
real causes giving two different persisted reasons, the defaulted (NULL) path, and the pins on the
unknown-class population, the third swallow and the rank-layer swallow. The behavioural producer check
(never Idle / never sorts as Idle on a failure-ish input) lives in test_viz_failure_reason_gate.py.
"""
from __future__ import annotations

import ast
import importlib
import pathlib
import re

import duckdb
import pytest
from pydantic import ValidationError

from app.api import schemas
from app.core import viz_status as vz
from app.core import viz_worker
from app.results import integrity, queries
from app.results.viz_status_vocab import (
    ALL_FAILURE_REASONS,
    COLUMN_ABSENT,
    COLUMN_PRESENT,
    IDLE,
    IDLE_REASONS,
    OUT_OF_COVERAGE,
    REASON_BAD_GEOMETRY,
    REASON_NO_GEOMETRY,
    REASON_TIMEOUT,
    STALE,
    SUB_PIXEL,
    TABLE_ABSENT,
    UNDETERMINED,
    VIZ_UNAVAILABLE_CODES,
    VIZ_SORT_RANK,
)

REPO = pathlib.Path(__file__).resolve().parents[2]


# ── single-sourced vocabulary + disjointness ────────────────────────────────────────
def test_vocabulary_is_single_sourced_and_disjoint():
    assert tuple(ALL_FAILURE_REASONS) == (
        "total_fail",
        "factor_fail",
        "partial_fail",
        "not_found",
        "no_geometry",
        "bad_geometry",
        "ladder_error",
        "timeout",
        "resolution_mismatch",
        "worker_died",
    )
    assert len(set(ALL_FAILURE_REASONS)) == 10
    # viz_worker re-exports them under the existing REASON_* names.
    for reason in ALL_FAILURE_REASONS:
        assert getattr(viz_worker, "REASON_" + reason.upper().replace("RESOLUTION_MISMATCH", "RESOLUTION_MISMATCH")) == reason

    # THE CHECKABLE CLAIM: ALL_FAILURE_REASONS is DISJOINT from
    #   (i) ALL_STATUSES ∪ {UNDETERMINED, STALE, OUT_OF_COVERAGE, SUB_PIXEL}
    #   (ii) {TABLE_ABSENT, COLUMN_ABSENT, COLUMN_PRESENT} ∪ set(VIZ_UNAVAILABLE_CODES)
    # The "TABLE_ABSENT" overlap BETWEEN (ii)'s two halves is pre-existing, intentional,
    # and NOT asserted against.
    carriers = set(("Idle", "Requested", "Processing", "Complete", "Failed")) | {
        UNDETERMINED, STALE, OUT_OF_COVERAGE, SUB_PIXEL,
    }
    column_vocab = {TABLE_ABSENT, COLUMN_ABSENT, COLUMN_PRESENT} | set(VIZ_UNAVAILABLE_CODES)
    assert set(ALL_FAILURE_REASONS).isdisjoint(carriers)
    assert set(ALL_FAILURE_REASONS).isdisjoint(column_vocab)


# ── import-time drift (fail-loud), with the reload control ──────────────────────────
def test_vocabulary_cannot_drift_from_producer():
    import app.results.viz_status_vocab as vocab

    # GREEN baseline: the fresh module body's assertion holds.
    assert set(viz_worker._FAILURE_MESSAGES) == set(vocab.ALL_FAILURE_REASONS)

    # NEGATIVE CONTROL: patch ALL_FAILURE_REASONS (drop a member),
    # reload viz_worker — the module body re-executes, rebuilding _FAILURE_MESSAGES from
    # source but reading ALL_FAILURE_REASONS from the PATCHED module, so the REAL
    # assertion runs on real code and MUST raise. Restore + reload once more -> GREEN.
    original = vocab.ALL_FAILURE_REASONS
    vocab.ALL_FAILURE_REASONS = tuple(r for r in original if r != "timeout")
    try:
        with pytest.raises(ImportError):
            importlib.reload(viz_worker)
    finally:
        vocab.ALL_FAILURE_REASONS = original
    reloaded = importlib.reload(viz_worker)
    assert set(reloaded._FAILURE_MESSAGES) == set(vocab.ALL_FAILURE_REASONS)


# ── keyword-only signature + six production sites ───────────────────────────────────
def test_positional_4th_arg_raises_typeerror(tmp_path):
    con = duckdb.connect()
    try:
        # mis-ordered call binds nothing silently — it must raise TypeError.
        with pytest.raises(TypeError):
            vz.mark_failed(con, "l1", 1, "some_reason")
        # the keyword form succeeds.
        vz.tag(con, "l1", 1)
        vz.claim_processing(con, "l1", 1)
        assert vz.mark_failed(con, "l1", 1, error_message="boom", failure_reason=REASON_TIMEOUT) is True
    finally:
        con.close()


def _mark_failed_sites(src: str) -> list[int]:
    tree = ast.parse(src)
    sites = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if node.func.attr == "mark_failed":
                kws = {k.arg for k in node.keywords if k.arg}
                if "failure_reason" not in kws:
                    sites.append(node.lineno)
    return sites


def test_ast_walk_all_direct_call_sites_forced_to_classify():
    src = (REPO / "app" / "core" / "viz_worker.py").read_text()
    tree = ast.parse(src)

    # the six call sites all pass the keyword.
    sites = _mark_failed_sites(src)
    assert sites == [], f"keyword-less mark_failed sites: {sites}"

    # positive control, same walk: exactly ONE mark_complete call (the single drain's Ready claim, which
    # passes `viz_contract=vizgrid.VIZGRID_CONTRACT`). The count is the control for the walk; the
    # keyword discipline above is unchanged.
    complete = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if node.func.attr == "mark_complete":
                complete.append(node.lineno)
    assert len(complete) == 1

    # negative control: the instrument must detect a keyword-less call. A synthetic
    # module with a 7th mark_failed call WITHOUT the keyword must be flagged (proven to
    # fire on the walk, not asserted by comment).
    synthetic = (
        "def f(c, list_id, location_id, msg):\n"
        "    viz_status.mark_failed(c, list_id, location_id, msg)\n"
    )
    assert _mark_failed_sites(synthetic) != [], "negative control cannot fire"


# ── derived Literal + set-equality + ValidationError ────────────────────────────────
# The wire Literal holds the UNION of the two closed reason vocabularies (a Failed row carries an
# ALL_FAILURE_REASONS value; an Idle-with-a-reason row carries an IDLE_REASONS one). The
# non-member ValidationError arms below are unchanged.
def test_failure_reason_literal_derived_and_enforced():
    from typing import get_args

    args = set(get_args(schemas.FailureReason))
    assert args == set(ALL_FAILURE_REASONS) | set(IDLE_REASONS)
    # non-member raises pydantic ValidationError on both models.
    with pytest.raises(ValidationError):
        schemas.VizStatusResponse(
            list_id="l", location_id=1, viz_status="Idle", sort_rank=2,
            est_bytes=0, budget_bytes=1, footprint_state="within",
            failure_reason="totally_made_up",
        )
    with pytest.raises(ValidationError):
        schemas.VizStatusRowItem(
            location_id=1, viz_status="Idle", sort_rank=2, failure_reason="totally_made_up"
        )
    # a legal member and None both validate.
    schemas.VizStatusRowItem(
        location_id=1, viz_status="Idle", sort_rank=2, failure_reason="timeout"
    )
    schemas.VizStatusRowItem(location_id=1, viz_status="Idle", sort_rank=2)


# ── WRITE boundary — the closed vocabulary is enforced where it is produced ─────────
def test_write_boundary_enforced():
    con = duckdb.connect()
    try:
        vz.tag(con, "l1", 1)
        vz.claim_processing(con, "l1", 1)
        with pytest.raises(ValueError) as ei:
            vz.mark_failed(con, "l1", 1, error_message="x", failure_reason="totally_made_up")
        assert "totally_made_up" in str(ei.value)
        assert "total_fail" in str(ei.value)  # names the legal set
        for reason in ALL_FAILURE_REASONS:
            assert vz.mark_failed(con, "l1", 1, error_message="x", failure_reason=reason) is True
            vz.retry(con, "l1", 1)
            vz.claim_processing(con, "l1", 1)
        # None remains legal (the defaulted path).
        assert vz.mark_failed(con, "l1", 1, error_message="x") is True
    finally:
        con.close()


# ── two real causes end-to-end -> two DIFFERENT persisted reasons ───────────────────
def test_two_real_causes_produce_two_distinct_persisted_reasons(tmp_path):
    from app.results.schema import _all_ddl

    path = str(tmp_path / "ac7.duckdb")
    con = duckdb.connect(path)
    try:
        for ddl in _all_ddl([2021]):
            con.execute(ddl)
    finally:
        con.close()

    # Cause 1: no geometry -> REASON_NO_GEOMETRY.
    con = duckdb.connect(path)
    try:
        assert vz.tag(con, "demo-001", 1) is True
        assert vz.claim_processing(con, "demo-001", 1) is True
        assert vz.mark_failed(
            con, "demo-001", 1, error_message="Location has no geometry.",
            failure_reason=REASON_NO_GEOMETRY,
        ) is True
        r1 = vz.get_status_row(con, "demo-001", 1)
        assert r1["failure_reason"] == REASON_NO_GEOMETRY
    finally:
        con.close()

    # Cause 2: bad geometry -> REASON_BAD_GEOMETRY (a DIFFERENT value).
    con = duckdb.connect(path)
    try:
        assert vz.retry(con, "demo-001", 1) is True
        assert vz.claim_processing(con, "demo-001", 1) is True
        assert vz.mark_failed(
            con, "demo-001", 1, error_message="Location geometry is not an area.",
            failure_reason=REASON_BAD_GEOMETRY,
        ) is True
        r2 = vz.get_status_row(con, "demo-001", 1)
        assert r2["failure_reason"] == REASON_BAD_GEOMETRY
    finally:
        con.close()

    assert r1["failure_reason"] != r2["failure_reason"]
    assert r1["failure_reason"] == REASON_NO_GEOMETRY
    assert r2["failure_reason"] == REASON_BAD_GEOMETRY


# ── the defaulted path is distinguishable (failure_reason IS NULL) ──────────────────
def test_defaulted_path_is_null():
    con = duckdb.connect()
    try:
        vz.tag(con, "l1", 1)
        vz.claim_processing(con, "l1", 1)
        assert vz.mark_failed(con, "l1", 1, error_message="boom") is True
        row = vz.get_status_row(con, "l1", 1)
        assert row["status"] == "Failed"
        assert row["failure_reason"] is None
        assert row["error_message"] == "boom"
    finally:
        con.close()


# ── the ALERTS_CLASS_UNKNOWN population count is pinned at THREE ────────────────────
def _classify_unknown_assign_count(src: str) -> int:
    tree = ast.parse(src)
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and node.name == "classify":
            count = 0
            for sub in ast.walk(node):
                if (
                    isinstance(sub, ast.Assign)
                    and isinstance(sub.value, ast.Name)
                    and sub.value.id == "ALERTS_CLASS_UNKNOWN"
                ):
                    count += 1
            return count
    return -1


def test_unknown_population_count_pinned_at_three():
    src = (REPO / "app" / "results" / "queries.py").read_text()
    assert _classify_unknown_assign_count(src) == 3

    # negative control: a planted 4th assignment makes the pin fire.
    planted = src.replace(
        "        classification[loc_id] = ALERTS_CLASS_UNKNOWN  # unrecognised state",
        "        classification[loc_id] = ALERTS_CLASS_UNKNOWN  # unrecognised state\n"
        "        classification[loc_id] = ALERTS_CLASS_UNKNOWN  # planted 4th population",
        1,
    )
    assert _classify_unknown_assign_count(planted) == 4


# ── the third swallow is pinned ─────────────────────────────────────────────────────
def test_third_swallow_pinned():
    assert queries._wire_from_finished_state(integrity.UNDETERMINED) == "undetermined"
    assert queries._wire_from_finished_state(integrity.UNDETERMINED) != "Idle"
    # the fail-closed arm stays for a genuinely unknown canonical state.
    assert queries._wire_from_finished_state("NoSuchCanonicalState") == "Idle"


# ── the rank-layer swallow is closed ────────────────────────────────────────────────
def test_rank_layer_swallow_closed():
    assert vz.sort_rank("LegacyWeirdValue") == VIZ_SORT_RANK[UNDETERMINED]
    assert vz.sort_rank("LegacyWeirdValue") != VIZ_SORT_RANK[IDLE]
    # positive control in the same invocation: only the miss path changed.
    assert vz.sort_rank(IDLE) == 2
    assert vz.sort_rank("Failed") == 0


# ── app.results -> app.api backward edge is FENCED ──────────────────────────────────
def test_results_never_imports_api():
    from tests.importgraph import forbidden_hits, modules_after_import

    modules = [
        "app.results.viz_status_vocab",
        "app.results.schema",
        "app.results.integrity",
        "app.results.queries",
        "app.results.store",
        "app.results.area_check",
        "app.results.export_gate",
    ]
    for mod in modules:
        hits = forbidden_hits(modules_after_import(mod), ["app.api"])
        assert hits == [], f"{mod} imports app.api: {hits}"

    # the forward edge exists (the write-boundary direction is unaffected): schemas -> vocabulary.
    hits = forbidden_hits(modules_after_import("app.api.schemas"), ["app.results.viz_status_vocab"])
    assert hits == ["app.results.viz_status_vocab"]


def test_fence_negative_control(tmp_path, monkeypatch):
    from tests.importgraph import forbidden_hits, modules_after_import

    probe = pathlib.Path("app/results/_fence_probe_tmp.py")
    probe.write_text("import app.api.schemas  # fence probe\n")
    try:
        hits = forbidden_hits(modules_after_import("app.results._fence_probe_tmp"), ["app.api"])
        assert hits, "fence negative control cannot fire"
    finally:
        probe.unlink(missing_ok=True)


# ── round-trip identity ─────────────────────────────────────────────────────────────
def test_nc_kws_round_trip_and_trap_fires():
    """from_wire/to_wire identity holds; removing the member restores the Idle
    round-trip (the trap) — proven within the test, not asserted by a comment."""
    assert integrity.from_wire(UNDETERMINED) == UNDETERMINED
    assert integrity.to_wire(UNDETERMINED) == UNDETERMINED

    from app.results.schema import _all_ddl

    con = duckdb.connect()
    try:
        for ddl in _all_ddl([2021]):
            con.execute(ddl)
        con.execute("DROP TABLE IF EXISTS viz_status")
        con.execute(
            "CREATE TABLE viz_status (list_id TEXT, location_id INTEGER, status TEXT, "
            "error_message TEXT, failure_reason TEXT, PRIMARY KEY (list_id, location_id))"
        )
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES ('L1', 1, 'undetermined')"
        )
        state = integrity.resolve_object_state(con, "L1", 1, analysis="alerts")
        assert state == UNDETERMINED
        assert integrity.to_wire(state) == "undetermined"

        # THE TRAP: remove the member and the round-trip silently restores Idle.
        original = integrity.KNOWN_WIRE_STATUSES
        integrity.KNOWN_WIRE_STATUSES = frozenset(
            s for s in original if s != "undetermined"
        )
        try:
            state = integrity.resolve_object_state(con, "L1", 1, analysis="alerts")
        finally:
            integrity.KNOWN_WIRE_STATUSES = original
        assert integrity.to_wire(state) == "Idle"  # the lie the integrity rules forbid — control fires
    finally:
        con.close()


def test_negative_control_class_keyed_vote_would_mislead():
    """An unknown-class member keeps the Idle vote with the state-keyed mechanism; a
    class-keyed vote would return 'undetermined' — proving the discrimination."""
    from app.results.schema import _all_ddl

    con = duckdb.connect()
    try:
        for ddl in _all_ddl([2021]):
            con.execute(ddl)
        con.execute(
            "INSERT INTO alerts_results (list_id, location_id, load_order, name, status) "
            "VALUES ('L1', 1, 1, 'AOI', 'error')"
        )
        con.execute("DROP TABLE IF EXISTS viz_status")
        con.execute(
            "CREATE TABLE viz_status (list_id TEXT, location_id INTEGER, status TEXT, "
            "error_message TEXT, failure_reason TEXT, completed_at TIMESTAMP, "
            "PRIMARY KEY (list_id, location_id))"
        )
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status, completed_at) "
            "VALUES ('L1', 1, 'Complete', now())"
        )
        roster_ids = queries._union_roster_ids(con, "L1")
        out = queries.get_alerts_results(con, "L1")
        roster_state = {1: integrity.COMPLETE}
        classification = queries.classify(roster_ids, roster_state, out["rows"])
        assert classification[1] == queries.ALERTS_CLASS_UNKNOWN
        projected = queries.project(classification, out["rows"], roster_ids, roster_state=roster_state)
        # state-keyed (shipped): an unknown-class member cannot vote undetermined.
        assert projected["aggregate"]["wire_state"] == "Idle"

        # class-keyed (rejected): the same member WOULD vote undetermined.
        def _class_keyed(classification_, row_by_id_, roster_state_):
            candidates = []
            for loc_id, member_class in classification_.items():
                if member_class not in {queries.ALERTS_CLASS_PENDING, queries.ALERTS_CLASS_UNKNOWN}:
                    continue
                if member_class == queries.ALERTS_CLASS_UNKNOWN:
                    candidates.append(integrity.UNDETERMINED)
                    continue
                wire = row_by_id_.get(loc_id, {}).get("wire_state")
                wire = str(wire) if wire is not None else "Idle"
                if integrity.is_terminal(integrity.from_wire(wire)):
                    continue
                candidates.append(wire)
            if not candidates:
                return "Idle"
            return max(candidates, key=lambda w: queries._NON_TERMINAL_WIRE_RANK.get(w, 0))

        original = queries._worst_non_terminal_wire_state
        queries._worst_non_terminal_wire_state = _class_keyed
        try:
            projected2 = queries.project(classification, out["rows"], roster_ids, roster_state=roster_state)
            class_keyed_answer = projected2["aggregate"]["wire_state"]
        finally:
            queries._worst_non_terminal_wire_state = original
        assert class_keyed_answer == "undetermined"
        assert class_keyed_answer != "Idle"  # the class-keyed form is a DIFFERENT (wrong) answer
    finally:
        con.close()
