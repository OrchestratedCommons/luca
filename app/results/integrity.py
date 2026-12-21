# SPDX-License-Identifier: Apache-2.0

"""Finished-state rules for results: the per-object state vocabulary, how a state is resolved from its stored
signals, and the checks that block metrics and exports until an object's analysis has finished.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

import duckdb

from app.results import queries
from app.results.viz_status_vocab import UNDETERMINED

NOT_COMPUTED = "NotComputed"
REQUESTED = "Requested"
PROCESSING = "Processing"
COMPLETE = "Complete"
FAILED = "Failed"
STALE = "Stale"

VALID_ANALYSES = ("alerts", "post2020", "ef")
DETAIL_ANALYSES = ("post2020", "alerts")

# UNDETERMINED is admitted to KNOWN_WIRE_STATUSES, and this membership is LOAD-BEARING:
# `_resolve_from_signals` recognises the wire value "undetermined" as a KNOWN value ONLY
# through this set. If it is dropped, the value falls to the not-recognised arm and the
# NOT_COMPUTED -> "Idle" round-trip silently returns.
# Imported from app.results.viz_status_vocab, never redeclared.
KNOWN_WIRE_STATUSES = frozenset(
    {"Idle", "Requested", "Processing", "Complete", "Failed", "Stale", UNDETERMINED}
)
COMPLETE_COMPATIBLE = frozenset({"Complete", "Idle"})
TERMINAL_STATES = frozenset({COMPLETE, FAILED})

LIST_COMPLETE = "COMPLETE"
LIST_INCOMPLETE = "INCOMPLETE"


def normalize_list_status(value) -> str:
    """Fail-closed list-level completeness status.

    Anything not exactly COMPLETE is treated as INCOMPLETE.
    """
    return LIST_COMPLETE if value == LIST_COMPLETE else LIST_INCOMPLETE


class ListNotFound(LookupError):
    """No lists row for this list_id."""


def counts_trustworthy(status: str, computed, total) -> bool:
    """Twin predicate of web/src/lib/completeness.ts::hasTrustworthyCounts."""
    if computed is None or total is None or total <= 0 or computed < 0:
        return False
    if status == LIST_COMPLETE:
        return True
    return computed < total


def list_completeness(conn, list_id: str) -> tuple[str, int | None, int | None]:
    """Return normalized list completeness for an existing list.

    Raises ListNotFound when the list row is absent.
    """
    meta = queries.get_list_meta(conn, list_id)
    if meta is None:
        raise ListNotFound(list_id)

    status = normalize_list_status(meta.get("status"))
    computed = meta.get("computed")
    total = meta.get("total")
    if not counts_trustworthy(status, computed, total):
        computed = None
        total = None
    return status, computed, total


def to_wire(state: str) -> str:
    if state == NOT_COMPUTED:
        return "Idle"
    if state in (REQUESTED, PROCESSING, COMPLETE, FAILED, STALE, UNDETERMINED):
        return state
    raise ValueError(f"Unknown canonical state '{state}'")


def from_wire(wire: str) -> str:
    if wire == "Idle":
        return NOT_COMPUTED
    if wire in (REQUESTED, PROCESSING, COMPLETE, FAILED, STALE, UNDETERMINED):
        return wire
    # An unrecognised persisted status is an undetermined READ: an input we cannot
    # recognise never resolves to a metrics-showing state, and is not funnelled into
    # NOT_COMPUTED (which renders Idle).
    return UNDETERMINED


def is_terminal(state: str) -> bool:
    return state in TERMINAL_STATES


def is_terminal_wire(wire: str) -> bool:
    return is_terminal(from_wire(wire))


@dataclass(frozen=True)
class _Signals:
    viz_wire: str
    result_statuses: tuple[str, ...]


def _analysis_table(analysis: str) -> str:
    if analysis == "alerts":
        return "alerts_results"
    if analysis == "post2020":
        return "post2020_results"
    if analysis == "ef":
        return "ef_results"
    raise ValueError(f"Unknown analysis '{analysis}' (expected alerts|post2020|ef)")


def _read_viz_wire(conn, list_id: str, location_id: int) -> str:
    try:
        row = conn.execute(
            "SELECT status FROM viz_status WHERE list_id = ? AND location_id = ?",
            [list_id, location_id],
        ).fetchone()
    except duckdb.CatalogException:
        # The table is absent: this read could not look, so the result is an undetermined READ.
        return UNDETERMINED

    # row[0] is None is unreachable under the viz_status table's NOT NULL constraint; a
    # missing row is a true "never requested" -> Idle.
    if row is None or row[0] is None:
        return "Idle"
    return str(row[0])


def _read_result_statuses(conn, list_id: str, location_id: int, analysis: str) -> tuple[str, ...]:
    table = _analysis_table(analysis)
    rows = conn.execute(
        f"SELECT status FROM {table} WHERE list_id = ? AND location_id = ?",
        [list_id, location_id],
    ).fetchall()
    return tuple(str(r[0]) for r in rows if r and r[0] is not None)


def _resolve_post2020_from_signals(sig: _Signals) -> str:
    """The post2020 finished-state, sourced from post2020 rows only.

    Shared viz_status reflects map lifecycle (primarily alerts) and must not be borrowed
    to determine whether post2020 values are finished.
    """
    statuses = sig.result_statuses

    if "error" in statuses:
        return FAILED

    ok_row = len(statuses) == 1 and statuses[0] == "ok"
    if ok_row:
        return COMPLETE

    return NOT_COMPUTED


def _resolve_ef_from_signals(sig: _Signals) -> str:
    """The ef finished-state, sourced from ef rows only (as post2020: viz_status is not borrowed).

    A location with no yield (`yield_needed`) is FINISHED: its emissions are stored and only the factor awaits a
    yield, so it is not a processing state."""
    statuses = sig.result_statuses
    if "error" in statuses:
        return FAILED
    if len(statuses) == 1 and statuses[0] in ("ok", "yield_needed"):
        return COMPLETE
    return NOT_COMPUTED


def _resolve_from_signals(analysis: str, sig: _Signals) -> str:
    _analysis_table(analysis)  # validates

    if analysis == "ef":
        return _resolve_ef_from_signals(sig)

    if analysis == "post2020":
        return _resolve_post2020_from_signals(sig)

    vs = sig.viz_wire
    statuses = sig.result_statuses

    # a stale visualization
    if vs == "Stale":
        return STALE

    # a KNOWN failure outranks an undetermined read: result rows saying
    # "error", or a persisted "Failed", resolve FAILED.
    if ("error" in statuses) or vs == "Failed":
        return FAILED

    # A persisted value this system does not recognise is an undetermined READ, never a
    # nothing-is-outstanding Idle. "undetermined" is a KNOWN wire value ONLY because it is
    # admitted to KNOWN_WIRE_STATUSES; if it is dropped, the value falls to this
    # not-recognised arm and the NOT_COMPUTED -> "Idle" round-trip returns.
    if vs not in KNOWN_WIRE_STATUSES:
        return NOT_COMPUTED if vs == UNDETERMINED else UNDETERMINED

    # the undetermined read itself: a KNOWN value only when admitted to the set above
    if vs == UNDETERMINED:
        return UNDETERMINED

    # work still outstanding
    if vs in {"Processing", "Requested"}:
        return vs

    # finished: one ok result row and a complete-compatible visualization state
    ok_row = len(statuses) == 1 and statuses[0] == "ok"
    if ok_row and vs in COMPLETE_COMPATIBLE:
        return COMPLETE

    # anything else is not computed
    return NOT_COMPUTED


def resolve_object_state(conn, list_id: str, location_id: int, *, analysis: str = "alerts") -> str:
    sig = _Signals(
        viz_wire=_read_viz_wire(conn, list_id, location_id),
        result_statuses=_read_result_statuses(conn, list_id, location_id, analysis),
    )
    return _resolve_from_signals(analysis, sig)


def is_finished(conn, list_id: str, location_id: int, *, analysis: str = "alerts") -> bool:
    return resolve_object_state(conn, list_id, location_id, analysis=analysis) == COMPLETE


def _roster_rows(conn, list_id: str, *, analysis: str) -> list[tuple[int, str]]:
    table = _analysis_table(analysis)
    try:
        rows = conn.execute(
            f"""
            SELECT t.location_id, COALESCE(v.status, 'Idle') AS viz_status
            FROM {table} t
            LEFT JOIN viz_status v
              ON v.list_id = t.list_id AND v.location_id = t.location_id
            WHERE t.list_id = ? AND t.location_id >= 0
            ORDER BY t.location_id
            """,
            [list_id],
        ).fetchall()
    except duckdb.CatalogException:
        rows = conn.execute(
            f"""
            SELECT location_id, 'undetermined' AS viz_status
            FROM {table}
            WHERE list_id = ? AND location_id >= 0
            ORDER BY location_id
            """,
            [list_id],
        ).fetchall()

    return [(int(r[0]), str(r[1])) for r in rows]


def finished_state_map(conn, list_id: str, *, analysis: str = "alerts") -> dict[int, str]:
    """Batch-resolved state map for one list/analysis.

    This avoids per-row resolver DB round-trips in whole-list export paths.
    """
    _analysis_table(analysis)  # validates

    roster = _roster_rows(conn, list_id, analysis=analysis)
    if not roster:
        return {}

    table = _analysis_table(analysis)
    statuses_rows = conn.execute(
        f"SELECT location_id, status FROM {table} WHERE list_id = ? AND location_id >= 0",
        [list_id],
    ).fetchall()

    status_map: dict[int, list[str]] = {}
    for loc_id, status in statuses_rows:
        status_map.setdefault(int(loc_id), []).append(str(status) if status is not None else "")

    out: dict[int, str] = {}
    for loc_id, wire in roster:
        sig = _Signals(viz_wire=wire, result_statuses=tuple(status_map.get(loc_id, [])))
        out[loc_id] = _resolve_from_signals(analysis, sig)
    return out


def terminal_state_map(conn, list_id: str, *, analysis: str = "alerts") -> dict[int, str]:
    """Finished-state map filtered to terminal members only."""
    return {
        loc_id: state
        for loc_id, state in finished_state_map(conn, list_id, analysis=analysis).items()
        if is_terminal(state)
    }


class ExportBlocked(Exception):
    def __init__(self, offending: list[tuple]):
        self.offending = offending
        super().__init__(f"Export blocked: {offending}")


EXPORT_NOT_FINISHED = "EXPORT_NOT_FINISHED"
EXPORT_REMEDY = "narrow_to_complete"


def export_blocked_payload(exc: ExportBlocked) -> dict:
    """The one machine-readable payload for detail export refusal."""
    offending: list[dict[str, object | None]] = []
    for item in exc.offending:
        if len(item) == 3:
            loc, analysis, state = item
        else:
            loc, state = item
            analysis = None
        offending.append(
            {
                "location_id": int(loc),
                "analysis": analysis,
                "state": str(state),
            }
        )
    return {
        "code": EXPORT_NOT_FINISHED,
        "remedy": EXPORT_REMEDY,
        "offending": offending,
    }


def export_blocked_message(exc: ExportBlocked) -> str:
    """CLI refusal text. The wording is stable; callers may match on it."""
    pairs: list[str] = []
    for item in exc.offending:
        if len(item) == 3:
            loc, analysis, state = item
            pairs.append(f"{loc}:{analysis}:{state}")
        else:
            loc, state = item
            pairs.append(f"{loc}:{state}")
    return (
        "export_blocked: "
        f"{len(exc.offending)} offending object(s): {', '.join(pairs)}. "
        "Remedy: narrow_to_complete"
    )


def _dedupe_ids(ids: Iterable[int]) -> list[int]:
    out: list[int] = []
    seen: set[int] = set()
    for loc_id in ids:
        if loc_id in seen:
            continue
        out.append(loc_id)
        seen.add(loc_id)
    return out


def assert_export_scope_finished(
    conn,
    list_id: str,
    location_ids: list[int] | None,
    *,
    analysis: str = "alerts",
) -> None:
    _analysis_table(analysis)  # validates

    # This checks an explicit location scope only. A whole-list export is not decided here:
    # it is refused until the list is COMPLETE by export_gate.export_permission.
    if location_ids is None:
        return

    scope_ids = _dedupe_ids(location_ids)
    if not scope_ids:
        return

    roster = _roster_rows(conn, list_id, analysis=analysis)
    roster_set = {loc_id for loc_id, _ in roster}
    states = finished_state_map(conn, list_id, analysis=analysis)

    offenders: list[tuple[int, str]] = []
    for loc_id in scope_ids:
        if loc_id not in roster_set:
            offenders.append((loc_id, to_wire(NOT_COMPUTED)))
            continue
        state = states.get(loc_id, NOT_COMPUTED)
        if state != COMPLETE:
            offenders.append((loc_id, to_wire(state)))

    if offenders:
        raise ExportBlocked(offenders)


def assert_detail_export_finished(
    conn,
    list_id: str,
    loc_id: int,
    *,
    gate_analyses: tuple[str, ...] = DETAIL_ANALYSES,
) -> None:
    declared_row = conn.execute(
        "SELECT analyses FROM lists WHERE list_id = ?",
        [list_id],
    ).fetchone()
    declared = set(declared_row[0] or []) if declared_row else set()

    effective_analyses = tuple(a for a in gate_analyses if not declared or a in declared)
    # the emissions-factor analysis gates a location's detail export only for a list that declared it
    if "ef" in declared and "ef" not in effective_analyses:
        effective_analyses += ("ef",)

    offenders: list[tuple[int, str, str]] = []
    for analysis in effective_analyses:
        state = resolve_object_state(conn, list_id, loc_id, analysis=analysis)
        if state != COMPLETE:
            offenders.append((loc_id, analysis, to_wire(state)))
    if offenders:
        raise ExportBlocked(offenders)


def gate_alerts_eligibility(alerts_status, values: dict) -> dict:
    """Keep alert values only for a row whose own alerts status is "ok"; null them otherwise."""
    if alerts_status == "ok":
        return dict(values)
    return {k: None for k in values}


def gate_location_alert_values(
    conn,
    list_id: str,
    location_id: int,
    values: dict,
    *,
    analysis: str = "alerts",
    eligibility_gate=None,
    state: str | None = None,
) -> tuple[dict, str]:
    """Gate one location's alert values by its finished-state.

    `state` is a state already resolved for this location (for example from
    `finished_state_map`); when omitted it is resolved here with two queries.
    """
    if state is None:
        state = resolve_object_state(conn, list_id, location_id, analysis=analysis)
    wire_state = to_wire(state)

    if state != COMPLETE:
        nulled = {}
        for k, v in values.items():
            nulled[k] = v if k == "status" else None
        return (nulled, wire_state)

    # The default gate is defined in this module, so there is no lookup that can fail
    # and hand back ungated values.
    gate = eligibility_gate if eligibility_gate is not None else gate_alerts_eligibility
    gated_values = gate(values.get("status", "ok"), dict(values))

    return gated_values, wire_state
