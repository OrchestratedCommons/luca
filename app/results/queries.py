# SPDX-License-Identifier: Apache-2.0

"""Reads that build the results served for a list: per-location rows, the aggregate rows and the display
gating applied to them. The list-level reads live in queries_lists.py and the detail reads in queries_detail.py;
both are re-exported here.
"""

import json
import re
from dataclasses import dataclass

import duckdb

from app.results.viz_status_vocab import (
    COLUMN_ABSENT,
    COLUMN_PRESENT,
    IDLE,
    IDLE_FORMAT_CHANGED,
    TABLE_ABSENT,
    UNDETERMINED,
    VizStatusSchemaUnavailable,
    failure_reason_column_state,
    format_changed_at_read,
    heal_failure_reason_column,
    read_list_extras,
    sort_rank,
)
from app.results.drivers import DRIVER_KEYS, dominant_driver
from app.results import alerts_dates, area_check, centroid, integrity
from app.results.queries_lists import (  # re-export
    _legacy_viz_status_binder,
    _legacy_viz_status_fallback,
    _rows,
    _viz_column_state_or_refuse,
    _viz_heal_or_refuse,
    _viz_status_select,
    delete_list,
    display_tables_exist,
    get_list_dataset_versions,
    get_list_meta,
    get_lists,
    get_polygons_overlay,
    get_viz_status_for_list,
    rename_list,
    update_location,
)

ALERT_VALUE_KEYS = (
    "alert_area_ha",
    "sbtn_alert_area_ha",
    "jrc_alert_area_ha",
    "window_start",
    "window_end",
)

POST2020_SCALAR_METRIC_KEYS = (
    "total_area_ha",
    "sbtn_area_ha",
    "jrc_area_ha",
    "sbtn_loss_ha",
    "jrc_loss_ha",
    "driver_perm_agric_ha",
    "driver_hard_commod_ha",
    "driver_shift_cult_ha",
    "driver_logging_ha",
    "driver_wildfire_ha",
    "driver_settle_infra_ha",
    "driver_other_nat_ha",
)

POST2020_CATEGORICAL_KEYS = (
    "dominant_driver",
    "dominant_driver_key",
    "dominant_share",
    "is_mixed",
    "is_none",
    "is_tie",
    "sbtn_flag",
    "jrc_flag",
    "area_not_reconciled",
    "area_ha_target",
    "area_deviation",
)

LEGACY_UNCODED = "LEGACY_UNCODED"

ERROR_TYPE_CODE_MAP = {
    "NoDataInBounds": "DATASETS_UNAVAILABLE",
    "PlotTooSmallError": "GEOMETRY_TOO_SMALL",
    "LossLayerMissingError": "EF_LOSS_LAYER_MISSING",
    "UnsupportedGeometryError": LEGACY_UNCODED,
    # The legacy single-code fallback for a geometry error that carries a code list: readers that know
    # only one code still see a geometry refusal. New writers carry the list in the message.
    "GeometryProblemError": "GEOMETRY_INVALID",
    "GEOSException": "GEOMETRY_INVALID",
    "ShapelyError": "GEOMETRY_INVALID",
    "WKTReadingError": "GEOMETRY_INVALID",
    "TopologicalError": "GEOMETRY_INVALID",
    "ValueError": "ANALYSIS_ERROR",
    "TypeError": "ANALYSIS_ERROR",
    "AttributeError": "ANALYSIS_ERROR",
    "KeyError": "ANALYSIS_ERROR",
    "IndexError": "ANALYSIS_ERROR",
    "OSError": "INTERNAL",
    "FileNotFoundError": "INTERNAL",
    "PermissionError": "INTERNAL",
    "MemoryError": "INTERNAL",
}

# ── the standard error numbers ─────────────────────────────────────────────────────────────────────────
# ONE registry of the stable numeric codes that lead an error explanation on the review screen, in every CSV
# export that carries one and in the user guide's "Error codes" section, so the three always agree. The
# number is grouped by where the error came from:
#   1xxx  the input of the list (geometry, size)
#   2xxx  the analysis
#   9xxx  the system (an internal failure, and a failure the run recorded no code for)
# A number is NEVER reused and NEVER renumbered: a reader quotes it in a support request, and a saved
# spreadsheet keeps the number it was written with. A new code takes the next free number in its range, and it
# needs its row in the five user-guide tables in the same change (tests/repo/test_error_code_registry.py pins
# both the numbers and the tables).


@dataclass(frozen=True)
class ErrorCode:
    """One error code: its stable number and the English explanation the results projection serves."""

    number: int
    explanation: str


ERROR_CODES: dict[str, ErrorCode] = {
    # 1xxx — the input of the list.
    "GEOMETRY_INVALID": ErrorCode(1001, "The location geometry could not be read."),
    "POINT_SIZE_REQUIRED": ErrorCode(1002, "Point with no size"),
    "SIZE_VALUE_INVALID": ErrorCode(1003, "A size value is missing, zero, or too large to use."),
    "GEOMETRY_NOT_AREA": ErrorCode(1004, "Line object"),
    "GEOMETRY_SELF_INTERSECTION": ErrorCode(1005, "Self-intersection"),
    "GEOMETRY_PINCHED": ErrorCode(1006, "Pinched shape"),
    "GEOMETRY_SPIKE": ErrorCode(1007, "Zero-width spike"),
    "GEOMETRY_PARTS_SHARE_EDGE": ErrorCode(1008, "Shared edges"),
    "GEOMETRY_PARTS_OVERLAP": ErrorCode(1009, "Overlapping parts"),
    "GEOMETRY_HOLE_CROSSING": ErrorCode(1010, "Crossing hole"),
    "GEOMETRY_HOLE_OUTSIDE": ErrorCode(1011, "Misplaced hole"),
    "GEOMETRY_HOLES_SPLIT": ErrorCode(1012, "Split by holes"),
    "GEOMETRY_TOO_SMALL": ErrorCode(1013, "Plot too small"),
    # 2xxx — the analysis.
    "ANALYSIS_ERROR": ErrorCode(2001, "Analysis failed for this location."),
    "DATASETS_UNAVAILABLE": ErrorCode(2002, "No dataset coverage for this location."),
    "EF_LOSS_LAYER_MISSING": ErrorCode(2003, "No tree cover loss data"),
    "SOURCE_CRS_UNREADABLE": ErrorCode(2004, "Dataset coordinate system could not be converted"),
    "SOURCE_AREA_CRS": ErrorCode(2005, "Area dataset not in WGS 84"),
    # 9xxx — the system.
    "INTERNAL": ErrorCode(9001, "Analysis failed for an unrecognized reason."),
    LEGACY_UNCODED: ErrorCode(
        9002, "This location failed and the reason was not recorded in a form we can classify."
    ),
}

# Two views of the ONE registry above, so a caller reads the field it needs and no second table exists to drift.
ERROR_CODE_EXPLANATION_MAP = {code: entry.explanation for code, entry in ERROR_CODES.items()}
ERROR_CODE_NUMBER_MAP = {code: entry.number for code, entry in ERROR_CODES.items()}


def error_number(code: str | None) -> int | None:
    """The standard number of an error code, or None for a code this release does not know."""
    if not isinstance(code, str):
        return None
    return ERROR_CODE_NUMBER_MAP.get(code.strip().upper())


def with_error_number(code: str | None, text: str | None) -> str:
    """`text` led by the code's standard number: `1001 - <text>`.

    An unknown code, or an empty text, is returned unchanged, so no reader is shown a bare `None - `.
    """
    body = str(text or "")
    number = error_number(code)
    return f"{number} - {body}" if number is not None and body else body


_BRACKETED_CODES_RE = re.compile(r"^\s*\[([^\]]*)\]")


def _bracketed_codes(remainder: str) -> list[str]:
    match = _BRACKETED_CODES_RE.match(remainder)
    if not match:
        return []
    return [
        raw.strip().upper()
        for raw in match.group(1).split(",")
        if raw.strip().upper() in ERROR_CODES
    ]


def classify_error_code(value) -> str:
    if value is None:
        return LEGACY_UNCODED
    if not isinstance(value, str):
        return LEGACY_UNCODED
    if ": " not in value:
        return LEGACY_UNCODED
    token, remainder = value.split(": ", 1)
    if token.strip() == "":
        return LEGACY_UNCODED
    if token.strip() == "GeometryProblemError":
        codes = _bracketed_codes(remainder)
        if codes:
            return codes[0]
    return ERROR_TYPE_CODE_MAP.get(token, "ANALYSIS_ERROR")


def classify_error_codes(value) -> list[str]:
    """Every error code one stored error message carries, in the order the writer put them.

    A `GeometryProblemError: [A,B] ...` message carries the codes in its bracket lead; each is kept only
    if this release's registry knows it, and a message whose bracket lead holds no known code reads as the
    one legacy geometry code. Every other message is the one code `classify_error_code` already returns, so
    an old row reads exactly as it did before the code list existed.
    """
    if not isinstance(value, str) or ": " not in value:
        return [classify_error_code(value)]
    token, remainder = value.split(": ", 1)
    if token.strip() != "GeometryProblemError":
        return [classify_error_code(value)]
    codes = _bracketed_codes(remainder)
    return codes or ["GEOMETRY_INVALID"]


def _project_error_fields(
    status, error_value
) -> tuple[str | None, list[str] | None, str | None]:
    if status != "error":
        return None, None, None
    codes = classify_error_codes(error_value)
    explanation = "; ".join(
        ERROR_CODE_EXPLANATION_MAP.get(code) or code for code in codes
    )
    return codes[0], codes, explanation


def _attach_error_projection(
    row: dict,
    *,
    status_key: str = "status",
    error_key: str = "error",
    code_key: str = "error_code",
    explanation_key: str = "explanation",
) -> dict:
    code, codes, explanation = _project_error_fields(row.get(status_key), row.get(error_key))
    row[code_key] = code
    row["error_codes"] = codes
    row[explanation_key] = explanation
    return row


def _attach_roster_error_projection(row: dict) -> dict:
    if row.get("_has_alerts_row", True):
        own_status = row.get("alerts_own_status")
        own_error = row.get("alerts_own_error")
    else:
        own_status = row.get("post2020_own_status")
        own_error = row.get("post2020_own_error")
    code, codes, explanation = _project_error_fields(own_status, own_error)
    row["error_code"] = code
    row["error_codes"] = codes
    row["explanation"] = explanation
    return row


def gate_alerts_eligibility(alerts_status, values: dict) -> dict:
    """Delegate to the integrity-owned gate (resolved at call time: integrity may be mid-import)."""
    return integrity.gate_alerts_eligibility(alerts_status, values)


def _gate_alert_values(
    conn, list_id: str, location_id: int, gate_input: dict, *, state: str | None = None
) -> tuple[dict, str]:
    return integrity.gate_location_alert_values(
        conn,
        list_id,
        location_id,
        gate_input,
        analysis="alerts",
        eligibility_gate=gate_alerts_eligibility,
        state=state,
    )


ALERTS_CLASS_CONTRIBUTOR = "CONTRIBUTOR"
ALERTS_CLASS_EXCLUDED = "EXCLUDED"
ALERTS_CLASS_PENDING = "PENDING"
ALERTS_CLASS_UNKNOWN = "UNKNOWN"

ALERTS_SUM_KEYS = (
    "total_area_ha",
    "sbtn_area_ha",
    "jrc_area_ha",
    "alert_area_ha",
    "sbtn_alert_area_ha",
    "jrc_alert_area_ha",
)

_NON_TERMINAL_WIRE_RANK = {
    "Idle": 0,
    "Requested": 1,
    "Processing": 2,
    "Stale": 3,
    "undetermined": 4,
}


def _union_roster_ids(conn, list_id: str, *, location_id: int | None = None) -> list[int]:
    if location_id is None:
        rows = conn.execute(
            """
            SELECT location_id
            FROM (
                SELECT location_id
                FROM alerts_results
                WHERE list_id = ? AND location_id >= 0
                UNION
                SELECT location_id
                FROM post2020_results
                WHERE list_id = ? AND location_id >= 0
            )
            ORDER BY location_id
            """,
            [list_id, list_id],
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT location_id
            FROM (
                SELECT location_id
                FROM alerts_results
                WHERE list_id = ? AND location_id >= 0 AND location_id = ?
                UNION
                SELECT location_id
                FROM post2020_results
                WHERE list_id = ? AND location_id >= 0 AND location_id = ?
            )
            ORDER BY location_id
            """,
            [list_id, location_id, list_id, location_id],
        ).fetchall()
    return [int(r[0]) for r in rows]


def _sum_nullable(rows: list[dict], key: str) -> float:
    total = 0.0
    for row in rows:
        value = row.get(key)
        if value is not None:
            total += float(value)
    return total


def _post2020_year_keys(rows: list[dict]) -> list[int]:
    years: set[int] = set()
    for row in rows:
        for key in row.keys():
            m = re.match(r"^sbtn_loss_(\d{4})$", key)
            if m:
                years.add(int(m.group(1)))
    return sorted(years)


def _alerts_aggregate_base() -> dict:
    return {
        "location_id": -1,
        "load_order": -1,
        "name": "All locations",
        "status": "ok",
        "error": None,
        "centroid_lat": None,
        "centroid_lon": None,
        "total_area_ha": None,
        "sbtn_area_ha": None,
        "jrc_area_ha": None,
        "alert_area_ha": None,
        "sbtn_alert_area_ha": None,
        "jrc_alert_area_ha": None,
        "window_start": None,
        "window_start_mode": None,
        "window_end": None,
        "window_end_mode": None,
        "area_ha_target": None,
        "area_deviation": None,
        "area_not_reconciled": None,
        "wire_state": None,
        "excluded_count": None,
        "aggregate_scope": None,
        "percent_computable": None,
        "error_code": None,
        "error_codes": None,
        "explanation": None,
    }


def _build_alerts_aggregate_legacy(contributors: list[dict], *, total: int, pending: int) -> dict | None:
    if total <= 0:
        return None

    aggregate = _alerts_aggregate_base()

    if pending > 0:
        return aggregate

    aggregate.update({k: _sum_nullable(contributors, k) for k in ALERTS_SUM_KEYS})
    return aggregate


def alerts_consumer_rows(rows: list[dict]) -> list[dict]:
    return [r for r in rows if r.get("_has_alerts_row", True)]


def _resolved_member_state(
    loc_id: int, roster_state: dict[int, str], row_by_id: dict[int, dict]
) -> str | None:
    """The single derivation of a member's resolved state, shared by `classify` and the
    aggregator so the two cannot drift apart (one implementation, never a second derivation
    asserted equivalent to the first)."""
    row = row_by_id.get(loc_id)
    state = roster_state.get(loc_id)
    if state is None and row is not None:
        wire = row.get("wire_state")
        state = integrity.from_wire(str(wire)) if wire is not None else integrity.NOT_COMPUTED
    return state


def classify(roster_ids: list[int], roster_state: dict[int, str], rows: list[dict]) -> dict[int, str]:
    row_by_id: dict[int, dict] = {}
    for row in rows:
        loc_id = int(row.get("location_id"))
        row_by_id.setdefault(loc_id, row)

    classification: dict[int, str] = {}
    for loc_id in roster_ids:
        row = row_by_id.get(loc_id)
        state = _resolved_member_state(loc_id, roster_state, row_by_id)

        if state is None:
            classification[loc_id] = ALERTS_CLASS_UNKNOWN  # no signal
            continue

        if state == integrity.COMPLETE:
            if row is None or row.get("status") != "ok":
                classification[loc_id] = ALERTS_CLASS_UNKNOWN  # contradicted-complete
            else:
                classification[loc_id] = ALERTS_CLASS_CONTRIBUTOR
            continue

        if state == integrity.FAILED:
            classification[loc_id] = ALERTS_CLASS_EXCLUDED
            continue

        if state in {integrity.NOT_COMPUTED, integrity.REQUESTED, integrity.PROCESSING, integrity.STALE}:
            classification[loc_id] = ALERTS_CLASS_PENDING
            continue

        classification[loc_id] = ALERTS_CLASS_UNKNOWN  # unrecognised state

    return classification


def _worst_non_terminal_wire_state(
    classification: dict[int, str],
    row_by_id: dict[int, dict],
    roster_state: dict[int, str],
) -> str:
    """What is the worst thing still outstanding on a non-emitting aggregate?

    The vote is keyed on the member's resolved state (via classify's own derivation),
    never on its class: a contradicted-complete member cannot vote `undetermined`, because
    its state is COMPLETE. The wrong reading is not guarded against; it is not expressible.
    """
    candidates: list[str] = []
    terminal_suppressed = False
    for loc_id, member_class in classification.items():
        if member_class not in {ALERTS_CLASS_PENDING, ALERTS_CLASS_UNKNOWN}:
            continue

        state = _resolved_member_state(loc_id, roster_state, row_by_id)

        # An undetermined read votes undetermined (its state is UNDETERMINED).
        if state == integrity.UNDETERMINED:
            candidates.append(integrity.UNDETERMINED)
            continue

        # No signal / contradicted-complete: these vote Idle.
        if member_class == ALERTS_CLASS_UNKNOWN:
            candidates.append("Idle")
            continue

        # PENDING member: vote its wire. A NULL wire_state is an undetermined read.
        wire = row_by_id.get(loc_id, {}).get("wire_state")
        wire = str(wire) if wire is not None else "undetermined"
        if integrity.is_terminal(state):
            terminal_suppressed = True
            continue
        candidates.append(wire)

    if not candidates:
        return integrity.UNDETERMINED if terminal_suppressed else "Idle"

    return max(candidates, key=lambda w: _NON_TERMINAL_WIRE_RANK.get(w, 0))


def _fallback_finished_state(member_class: str) -> str:
    if member_class == ALERTS_CLASS_CONTRIBUTOR:
        return integrity.COMPLETE
    if member_class == ALERTS_CLASS_EXCLUDED:
        return integrity.FAILED
    return integrity.NOT_COMPUTED


def _member_finished_state(
    location_id: int,
    member_class: str,
    row: dict,
    roster_state: dict[int, str],
) -> str:
    state = roster_state.get(location_id)
    if state is not None:
        return state

    wire = row.get("wire_state")
    if wire is not None:
        return integrity.from_wire(str(wire))

    return _fallback_finished_state(member_class)


def _status_from_finished_state(state: str) -> str:
    if state == integrity.COMPLETE:
        return "ok"
    if state == integrity.FAILED:
        return "error"
    return "pending"


def _wire_from_finished_state(state: str) -> str:
    try:
        return integrity.to_wire(state)
    except ValueError:
        return "Idle"


def _synthesized_alert_row(location_id: int, member_class: str, finished_state: str) -> dict:
    return {
        "location_id": location_id,
        "name": None,
        "load_order": None,
        "status": _status_from_finished_state(finished_state),
        "error": None,
        "centroid_lat": None,
        "centroid_lon": None,
        "total_area_ha": None,
        "sbtn_area_ha": None,
        "jrc_area_ha": None,
        "alert_area_ha": None,
        "sbtn_alert_area_ha": None,
        "jrc_alert_area_ha": None,
        "window_start": None,
        "window_start_mode": None,
        "window_end": None,
        "window_end_mode": None,
        "area_ha_target": None,
        "area_deviation": None,
        "area_not_reconciled": None,
        "wire_state": _wire_from_finished_state(finished_state),
        "excluded_count": None,
        "aggregate_scope": None,
        "percent_computable": None,
        "error_code": None,
        "error_codes": None,
        "explanation": None,
        "_has_alerts_row": False,
        "alerts_own_status": None,
        "alerts_own_error": None,
        "post2020_own_status": None,
        "post2020_own_error": None,
    }


def aggregate_verdict(classification: dict[int, str], total: int) -> dict:
    """The one emit/withhold verdict for an "All locations" row, over a classified roster.

    Shared by the alerts projection and the post2020 aggregate, so the two tabs cannot drift apart. The
    aggregate is emitted only once no member is unfinished (PENDING) or unresolved (UNKNOWN) and at least
    one member contributes; it then sums the CONTRIBUTORS only. Members that finished in error (EXCLUDED)
    are left out of the sum and disclosed: `excluded_count`, and `aggregate_scope` "disclosed_subset"
    (the UI shows a note that the totals leave them out). A withheld aggregate has no scope."""
    contributors = [loc_id for loc_id, c in classification.items() if c == ALERTS_CLASS_CONTRIBUTOR]
    excluded = [loc_id for loc_id, c in classification.items() if c == ALERTS_CLASS_EXCLUDED]
    pending = [loc_id for loc_id, c in classification.items() if c == ALERTS_CLASS_PENDING]
    unknown = [loc_id for loc_id, c in classification.items() if c == ALERTS_CLASS_UNKNOWN]
    emit = total > 0 and len(pending) == 0 and len(unknown) == 0 and len(contributors) >= 1
    return {
        "contributors": contributors,
        "excluded": excluded,
        "pending": pending,
        "unknown": unknown,
        "emit": emit,
        "excluded_count": len(excluded),
        "aggregate_scope": ("all" if not excluded else "disclosed_subset") if emit else None,
        "percent_computable": (len(contributors) / total) if emit else None,
    }


def project(
    classification: dict[int, str],
    rows: list[dict],
    roster_ids: list[int],
    roster_state: dict[int, str] | None = None,
) -> dict:
    roster_set = set(roster_ids)

    row_by_id: dict[int, dict] = {}
    row_order: list[int] = []
    for row in rows:
        loc_id = int(row.get("location_id"))
        if loc_id not in roster_set or loc_id in row_by_id:
            continue
        row_by_id[loc_id] = dict(row)
        row_order.append(loc_id)

    state_map = roster_state or {}

    for loc_id in roster_ids:
        if loc_id not in row_by_id:
            member_class = classification.get(loc_id, ALERTS_CLASS_UNKNOWN)
            finished_state = _member_finished_state(loc_id, member_class, {}, state_map)
            row_by_id[loc_id] = _synthesized_alert_row(loc_id, member_class, finished_state)

    ordered_ids = list(row_order)
    for loc_id in roster_ids:
        if loc_id not in ordered_ids:
            ordered_ids.append(loc_id)

    projected_rows: list[dict] = []
    disclosure_rows: list[dict] = []
    for loc_id in ordered_ids:
        row = dict(row_by_id[loc_id])
        member_class = classification.get(loc_id, ALERTS_CLASS_UNKNOWN)
        finished_state = _member_finished_state(loc_id, member_class, row, state_map)

        if not row.get("_has_alerts_row", True):
            row["status"] = _status_from_finished_state(finished_state)
            row["wire_state"] = _wire_from_finished_state(finished_state)
            row["error"] = None
            code, codes, explanation = _project_error_fields(row.get("status"), row.get("error"))
            row["error_code"] = code
            row["error_codes"] = codes
            row["explanation"] = explanation

        row["excluded_count"] = None
        row["aggregate_scope"] = None
        row["percent_computable"] = None

        projected_rows.append(row)
        if member_class == ALERTS_CLASS_EXCLUDED:
            disclosure_rows.append(row)

    total = len(roster_ids)
    if total <= 0:
        return {
            "aggregate": None,
            "pending": 0,
            "total": 0,
            "excluded_count": 0,
            "aggregate_scope": None,
            "percent_computable": None,
            "disclosure_rows": disclosure_rows,
            "rows": projected_rows,
        }

    verdict = aggregate_verdict(classification, total)
    contributors = verdict["contributors"]
    excluded = verdict["excluded"]
    pending = verdict["pending"]
    unknown = verdict["unknown"]

    aggregate = _alerts_aggregate_base()
    aggregate["excluded_count"] = verdict["excluded_count"]

    if verdict["emit"]:
        aggregate["wire_state"] = "Complete"
        aggregate["aggregate_scope"] = verdict["aggregate_scope"]
        aggregate["percent_computable"] = verdict["percent_computable"]

        contributor_rows = [row_by_id[loc_id] for loc_id in contributors if loc_id in row_by_id]
        aggregate.update({k: _sum_nullable(contributor_rows, k) for k in ALERTS_SUM_KEYS})
    else:
        if len(contributors) == 0 and len(pending) == 0 and len(unknown) == 0:
            aggregate["wire_state"] = "Failed"
        else:
            aggregate["wire_state"] = _worst_non_terminal_wire_state(classification, row_by_id, state_map)

    return {
        "aggregate": aggregate,
        "pending": len(pending),
        "total": total,
        "excluded_count": len(excluded),
        "aggregate_scope": aggregate.get("aggregate_scope"),
        "percent_computable": aggregate.get("percent_computable"),
        "disclosure_rows": disclosure_rows,
        "rows": projected_rows,
    }


def compute_alerts_aggregate(
    rows: list[dict],
    *,
    total_override: int | None = None,
    roster_ids: list[int] | None = None,
    roster_state: dict[int, str] | None = None,
) -> tuple[dict | None, int, int]:
    if roster_ids is None:
        total = int(total_override) if total_override is not None else len(rows)
        if total <= 0:
            return None, 0, 0

        contributors = [
            r
            for r in rows
            if r.get("wire_state") == "Complete" and r.get("status") == "ok"
        ]
        pending_count = max(total - len(contributors), 0)
        aggregate = _build_alerts_aggregate_legacy(contributors, total=total, pending=pending_count)
        return aggregate, pending_count, total

    state_map = roster_state or {}
    classification = classify(roster_ids, state_map, rows)
    projected = project(classification, rows, roster_ids, roster_state=state_map)
    return projected["aggregate"], projected["pending"], projected["total"]


def _build_post2020_aggregate(
    contributors: list[dict],
    *,
    total: int,
    verdict: dict,
    years: list[int],
) -> dict | None:
    """The post2020 "All locations" row under the shared `aggregate_verdict`: blank unless emitted, then
    the contributors' sums with the same disclosure fields the alerts aggregate carries."""
    if total <= 0:
        return None

    aggregate = {
        "location_id": -1,
        "load_order": -1,
        "name": "All locations",
        "status": "ok",
        "error": None,
        "centroid_lat": None,
        "centroid_lon": None,
        "wire_state": None,
        "excluded_count": verdict["excluded_count"],
        "aggregate_scope": verdict["aggregate_scope"],
        "percent_computable": verdict["percent_computable"],
        "error_code": None,
        "error_codes": None,
        "explanation": None,
    }

    for key in POST2020_SCALAR_METRIC_KEYS:
        aggregate[key] = None
    for y in years:
        aggregate[f"sbtn_loss_{y}"] = None
        aggregate[f"jrc_loss_{y}"] = None
    aggregate["sbtn_loss_by_year"] = None
    aggregate["jrc_loss_by_year"] = None
    for key in POST2020_CATEGORICAL_KEYS:
        aggregate[key] = None

    if not verdict["emit"]:
        return aggregate

    for key in POST2020_SCALAR_METRIC_KEYS:
        aggregate[key] = _sum_nullable(contributors, key)

    sbtn_by_year = {y: _sum_nullable(contributors, f"sbtn_loss_{y}") for y in years}
    jrc_by_year = {y: _sum_nullable(contributors, f"jrc_loss_{y}") for y in years}
    for y in years:
        aggregate[f"sbtn_loss_{y}"] = sbtn_by_year[y]
        aggregate[f"jrc_loss_{y}"] = jrc_by_year[y]
    aggregate["sbtn_loss_by_year"] = sbtn_by_year
    aggregate["jrc_loss_by_year"] = jrc_by_year

    return aggregate

def _attach_area_check(row: dict, cfg=None) -> dict:
    """Stamp the server-computed not-reconciled verdict onto a result row.

    The threshold (`ingest.aoi_area_check_warn_pct`) is resolved and applied here so the
    frontend receives a boolean and never carries the number (config-over-hardcoding). Uses
    the same `app.results.area_check` predicate the engine logs on, so the served mark and
    the fail-loud WARNING can never disagree.
    """
    row["area_not_reconciled"] = area_check.verdict(row, cfg)
    return row


def _attach_dominant(row: dict, cfg=None) -> dict:
    areas = {k: row.get(f"driver_{k}_ha") for k in DRIVER_KEYS}
    if cfg is not None:
        row.update(dominant_driver(
            areas,
            floor_ha=cfg.analysis.none_floor_ha,
            mixed_threshold=cfg.analysis.mixed_threshold))
    else:
        row.update(dominant_driver(areas))
    # Flags mean area > 0, not loss > 0. Both exports use the same predicate.
    row["sbtn_flag"] = bool((row.get("sbtn_area_ha") or 0) > 0)
    row["jrc_flag"]  = bool((row.get("jrc_area_ha") or 0) > 0)
    return row

def get_post2020_results(conn, list_id: str, cfg=None, *, gate_display: bool = True) -> dict:
    """Returns {aggregate, rows, pending, total, post2020_analysis_date, post2020_dataset_version}."""
    cur = conn.execute(
        "SELECT * FROM v_post2020_display WHERE list_id = ? ORDER BY load_order",
        [list_id],
    )

    aggregate_from_view = None
    rows: list[dict] = []
    for row in _rows(cur):
        row = _attach_area_check(_attach_dominant(row, cfg), cfg)
        row = _attach_error_projection(row)
        if row["location_id"] == -1:
            aggregate_from_view = row
        else:
            rows.append(row)

    # A list committed before the bridge computed centroids carries NULL in the column but the geometry
    # it came from: fill from that, so the served row and the CSV show the real marker without a re-run.
    centroid.fill_row_centroids(rows)

    years = _post2020_year_keys(rows)

    prov = conn.execute(
        "SELECT processed_date, dataset_version FROM lists WHERE list_id = ?",
        [list_id],
    ).fetchone()

    if not gate_display:
        return {
            "aggregate": aggregate_from_view,
            "rows": rows,
            "pending": None,
            "total": None,
            "post2020_analysis_date": prov[0] if prov else None,
            "post2020_dataset_version": prov[1] if prov else None,
        }

    per_year_keys = [*(f"sbtn_loss_{y}" for y in years), *(f"jrc_loss_{y}" for y in years)]
    metrics_to_blank = [
        *POST2020_SCALAR_METRIC_KEYS,
        *per_year_keys,
        *POST2020_CATEGORICAL_KEYS,
    ]

    state_map = integrity.finished_state_map(conn, list_id, analysis="post2020")

    for row in rows:
        loc_id = int(row.get("location_id"))
        state = state_map.get(loc_id, integrity.NOT_COMPUTED)
        row["wire_state"] = integrity.to_wire(state)

        if state != integrity.COMPLETE:
            for key in metrics_to_blank:
                if key in row:
                    row[key] = None
            row["sbtn_loss_by_year"] = None
            row["jrc_loss_by_year"] = None
            continue

        row["sbtn_loss_by_year"] = {y: row.get(f"sbtn_loss_{y}") or 0.0 for y in years}
        row["jrc_loss_by_year"] = {y: row.get(f"jrc_loss_{y}") or 0.0 for y in years}

    # The alerts mechanism, unchanged: classify each roster member, then the one shared verdict. A member
    # that finished in error is EXCLUDED (left out of the totals and disclosed), never pending.
    roster_ids = _union_roster_ids(conn, list_id)
    roster_total = len(roster_ids)
    classification = classify(roster_ids, state_map, rows)
    verdict = aggregate_verdict(classification, roster_total)
    contributor_ids = set(verdict["contributors"])
    contributors = [r for r in rows if int(r["location_id"]) in contributor_ids]
    # Unfinished or unresolved members: the "N of M pending" count of a withheld row.
    pending = len(verdict["pending"]) + len(verdict["unknown"])

    aggregate = _build_post2020_aggregate(
        contributors,
        total=roster_total,
        verdict=verdict,
        years=years,
    )

    return {
        "aggregate": aggregate,
        "rows": rows,
        "pending": pending,
        "total": roster_total,
        "post2020_analysis_date": prov[0] if prov else None,
        "post2020_dataset_version": prov[1] if prov else None,
    }

def get_alerts_results(conn, list_id: str, cfg=None) -> dict:
    cur = conn.execute(
        """
        WITH roster AS (
            SELECT list_id, location_id
            FROM alerts_results
            WHERE list_id = ? AND location_id >= 0
            UNION
            SELECT list_id, location_id
            FROM post2020_results
            WHERE list_id = ? AND location_id >= 0
        )
        SELECT
            r.location_id,
            COALESCE(ar.load_order, p.load_order, r.location_id) AS load_order,
            COALESCE(ar.name, p.name) AS name,
            COALESCE(ar.status, p.status, 'pending') AS status,
            COALESCE(ar.error, p.error) AS error,
            ar.status AS alerts_own_status,
            ar.error AS alerts_own_error,
            p.status AS post2020_own_status,
            p.error AS post2020_own_error,
            COALESCE(ar.total_area_ha, p.total_area_ha, 0.0) AS total_area_ha,
            ar.alert_area_ha,
            ar.sbtn_alert_area_ha,
            ar.jrc_alert_area_ha,
            ar.window_start,
            ar.window_start_mode,
            ar.window_end,
            ar.window_end_mode,
            p.centroid_lat,
            p.centroid_lon,
            p.geometry_geojson,   -- only to derive a centroid a pre-fix commit left NULL; dropped below
            COALESCE(p.sbtn_area_ha, 0.0) AS sbtn_area_ha,
            COALESCE(p.jrc_area_ha, 0.0) AS jrc_area_ha,
            COALESCE(ar.area_ha_target, p.area_ha_target) AS area_ha_target,
            COALESCE(ar.area_deviation, p.area_deviation) AS area_deviation,
            CASE WHEN ar.location_id IS NULL THEN FALSE ELSE TRUE END AS _has_alerts_row
        FROM roster r
        LEFT JOIN alerts_results ar
          ON ar.list_id = r.list_id AND ar.location_id = r.location_id
        LEFT JOIN post2020_results p
          ON p.list_id = r.list_id AND p.location_id = r.location_id
        ORDER BY COALESCE(ar.load_order, p.load_order, r.location_id), r.location_id
        """,
        [list_id, list_id],
    )

    # One batch resolution for the whole list; a location absent from the map (a
    # post2020-only member) falls back to the per-location resolver inside the gate.
    # Materialise first: the connection is the cursor, so another query would replace it.
    fetched = _rows(cur)
    centroid.fill_row_centroids(fetched)
    for row in fetched:
        row.pop("geometry_geojson", None)   # derived value taken; the alerts payload stays lean
    from app.results import window  # lazy: window reads app.core lazily too
    window.correct_row_ends(conn, cfg, list_id, fetched)   # a run-date end reads as the recorded version's last day
    roster_state = integrity.finished_state_map(conn, list_id, analysis="alerts")

    rows: list[dict] = []
    for row in fetched:
        row = _attach_area_check(row, cfg)
        gate_input = {
            "status": row.get("status"),
            "alert_area_ha": row.get("alert_area_ha"),
            "sbtn_alert_area_ha": row.get("sbtn_alert_area_ha"),
            "jrc_alert_area_ha": row.get("jrc_alert_area_ha"),
            "window_start": row.get("window_start"),
            "window_end": row.get("window_end"),
        }
        gated, wire_state = _gate_alert_values(
            conn,
            list_id,
            int(row["location_id"]),
            gate_input,
            state=roster_state.get(int(row["location_id"])),
        )
        for key in ALERT_VALUE_KEYS:
            row[key] = gated.get(key)
        row["wire_state"] = wire_state
        row = _attach_roster_error_projection(row)
        rows.append(row)

    roster_ids = _union_roster_ids(conn, list_id)
    classification = classify(roster_ids, roster_state, rows)
    projected = project(classification, rows, roster_ids, roster_state=roster_state)

    prov = conn.execute(
        "SELECT processed_date, dataset_version FROM lists WHERE list_id = ?",
        [list_id],
    ).fetchone()
    return {
        "aggregate": projected["aggregate"],
        "rows": projected["rows"],
        "pending": projected["pending"],
        "total": projected["total"],
        "alerts_analysis_date": prov[0] if prov else None,
        "alerts_dataset_version": prov[1] if prov else None,
    }


# Imported last: queries_detail takes names defined above (the comment before its own trailing imports
# explains the order). The finished-state gate itself lives in integrity.py.
from app.results.queries_detail import (  # noqa: E402  # re-export
    get_location_detail,
    reaggregate_alerts_custom_window,
    reaggregate_from_bins,
    reaggregate_location_from_bins,
)


def ef_years(conn, list_id: str) -> list[int]:
    """The years with an emissions factor to show for the list, descending: those with any stored yield, once the list
    has any finished ef location (its loss rows are stored). Empty before that."""
    finished = conn.execute(
        "SELECT 1 FROM ef_results WHERE list_id = ? AND status IN ('ok', 'yield_needed') LIMIT 1", [list_id]
    ).fetchone()
    if finished is None:
        return []
    return [int(r[0]) for r in conn.execute(
        "SELECT DISTINCT year FROM ef_yield WHERE list_id = ? AND yield_kg_ha IS NOT NULL ORDER BY year DESC",
        [list_id]).fetchall()]


def get_ef_results(conn, list_id: str, cfg=None, *, year: int | None = None, location_id: int | None = None) -> dict:
    """Returns {rows, years_processed, year, locations_ok, locations_error, pending, total, ef_analysis_date,
    ef_dataset_version}. No aggregate: a factor is per location and is never summed.

    A location whose ef analysis is not finished is `pending` with every numeric field None (the post2020 pattern); a
    finished one carries its factors for `year`, formed from its stored per-gas, per-target-year exact sums (or,
    for a list analyzed before those sums existed, its per-loss-year rows) and that year's yield
    (`app.results.ef_factors`; no dataset is read). `year` defaults to the latest year with a yield, else the
    latest supported year. `location_id` limits `rows` to that location (the PATCH response)."""
    from app.results import ef_factors

    years = ef_years(conn, list_id)
    if year is None:
        year = years[0] if years else (cfg.analysis.loss_year_max if cfg is not None else None)
    cur = conn.execute(
        "SELECT location_id, name, load_order, status, error, total_area_ha, outside_tcl_coverage, commodity, "
        "commodity_code FROM ef_results WHERE list_id = ? AND location_id >= 0 ORDER BY load_order, location_id",
        [list_id])
    stored = _rows(cur)
    bins: dict[int, list] = {}
    for loc, gas, loss_year, mg in conn.execute(
            "SELECT location_id, gas, loss_year, mgco2e FROM ef_loss_year_bins WHERE list_id = ?", [list_id]).fetchall():
        bins.setdefault(int(loc), []).append((gas, int(loss_year), mg))
    sums: dict[int, dict[int, dict[str, float]]] = {}
    for loc, gas, sum_year, mg in conn.execute(
            "SELECT location_id, gas, year, mgco2e FROM ef_target_year_sums WHERE list_id = ?", [list_id]).fetchall():
        sums.setdefault(int(loc), {}).setdefault(int(sum_year), {})[gas] = mg
    yields = {int(loc): y for loc, y in conn.execute(
        "SELECT location_id, yield_kg_ha FROM ef_yield WHERE list_id = ? AND year = ? AND yield_kg_ha IS NOT NULL",
        [list_id, year]).fetchall()}
    state_map = integrity.finished_state_map(conn, list_id, analysis="ef")

    rows: list[dict] = []
    ok = err = 0
    for r in stored:
        loc = int(r["location_id"])
        state = state_map.get(loc, integrity.NOT_COMPUTED)
        row = {
            "location_id": loc, "name": r["name"], "load_order": r["load_order"],
            "wire_state": integrity.to_wire(state),
            "commodity": r["commodity"], "commodity_code": r["commodity_code"],
            "status": "pending", "error": None,
            "total_area_ha": None, "yield_kg_ha": None, "production_mg": None, "ef": None,
            "outside_tcl_coverage": bool(r["outside_tcl_coverage"]),
        }
        if state == integrity.FAILED:
            row.update(status="error", error=r["error"])
        elif state == integrity.COMPLETE:
            area = r["total_area_ha"]
            y = yields.get(loc)
            f = ef_factors.ef_factors(bins.get(loc, []), area, y, year,
                                      (sums.get(loc) or {}).get(year))
            row.update(status=f["status"], error=f["error"], total_area_ha=area, yield_kg_ha=y,
                       production_mg=(area or 0.0) * y / 1000.0 if y is not None else None,
                       ef={g: f[g] for g in ("total", "co2", "ch4", "n2o")} if f["status"] == "ok" else None)
        if row["status"] == "error":
            err += 1
        elif row["status"] != "pending":
            ok += 1
        rows.append(row)
    for row in rows:
        _attach_error_projection(row)
    total = len(rows)
    prov = conn.execute("SELECT ef_analysis_date, ef_dataset_version FROM lists WHERE list_id = ?", [list_id]).fetchone()
    if location_id is not None:
        rows = [r for r in rows if r["location_id"] == location_id]
    return {
        "rows": rows, "years_processed": years, "year": year,
        "locations_ok": ok, "locations_error": err, "pending": total - ok - err, "total": total,
        "ef_analysis_date": prov[0] if prov else None, "ef_dataset_version": prov[1] if prov else None,
    }


def get_ef_centroids(conn, list_id: str) -> dict:
    """{location_id: (centroid_lat, centroid_lon)}: the markers the post2020 rows carry (the ef tables hold none)."""
    return {int(r[0]): (r[1], r[2]) for r in conn.execute(
        "SELECT location_id, centroid_lat, centroid_lon FROM post2020_results WHERE list_id = ? AND location_id >= 0",
        [list_id]).fetchall()}
