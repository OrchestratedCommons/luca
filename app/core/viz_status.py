# SPDX-License-Identifier: Apache-2.0

"""app.core.viz_status — per-AOI visualization-readiness state.

Owns the viz_status table's state machine and its read-time projection; the routers and the
background worker consume it as a stable data contract.
State machine: Idle | Requested | Processing | Complete | Failed (+ Stale RESERVED, unwired).

CONNECTION CONTRACT:
- Every function accepts a caller-provided DuckDB connection.
- Mutations require an RW connection.
- Reads accept RW or RO connections.
- The module never opens its own database connection.
"""
from __future__ import annotations

import threading
from datetime import datetime, timedelta, timezone

import duckdb

from app.results.schema import DDL_VIZ_STATUS
from app.results.viz_status_vocab import (  # noqa: F401
    ALL_FAILURE_REASONS,
    ALL_STATUSES as _ALL_STATUSES,
    COLUMN_ABSENT,
    COLUMN_PRESENT,
    COMPLETE,
    FAILED,
    IDLE,
    IDLE_CLEARED,
    IDLE_FORMAT_CHANGED,
    IDLE_REASONS,
    PERSISTED_IDLE_REASONS,
    PROCESSING,
    REQUESTED,
    STALE,
    TABLE_ABSENT,
    UNDETERMINED,
    VERSION_UNAVAILABLE_PREFIX,
    VIZ_SORT_RANK as _VIZ_SORT_RANK,
    VizStatusSchemaUnavailable,
    failure_reason_column_state,
    format_changed_at_read,
    heal_failure_reason_column,
    heal_viz_status_extras,
    is_version_unavailable,
    read_row_extras,
    sort_rank,
)
# KNOWN_WIRE_STATUSES is the results layer's closed set of wire values; get_status_row uses
# it to recognise a persisted status it does not know (unrecognised value -> undetermined read).
# core -> results is the existing import direction (this module already imports
# app.results.schema).
from app.results.integrity import KNOWN_WIRE_STATUSES

_VIZ_DB_LOCK = threading.Lock()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _rows(cur) -> list[dict]:
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def _ensure_table(con: duckdb.DuckDBPyConnection) -> None:
    """Self-heal for legacy DBs that predate viz_status."""
    con.execute(DDL_VIZ_STATUS)
    # Add the failure_reason column on top of the CREATE for databases that lack it.
    # _ensure_table is NOT used on the read path: its CREATE raises on a read-only
    # connection before the ALTER runs.
    heal_failure_reason_column(con)
    # The same idempotent heal for the two readiness extras. A READ tolerates an absent
    # column instead (viz_status_vocab.read_row_extras / read_list_extras), so this is the
    # read-write writer's half of the one mechanism.
    heal_viz_status_extras(con)


def _read_status_row(
    con: duckdb.DuckDBPyConnection, list_id: str, location_id: int
) -> list[dict]:
    cur = con.execute(
        "SELECT list_id, location_id, status, requested_at, processing_at, "
        "completed_at, failed_at, error_message, failure_reason, updated_at "
        "FROM viz_status WHERE list_id=? AND location_id=?",
        [list_id, location_id],
    )
    return _rows(cur)


def _column_state_or_refuse(con: duckdb.DuckDBPyConnection) -> str:
    """Fail closed: compute the failure_reason column state, or refuse when the catalog is unreadable."""
    try:
        return failure_reason_column_state(con)
    except duckdb.Error as exc:
        raise VizStatusSchemaUnavailable(
            "CATALOG_UNREADABLE", "failure_reason_column_state", driver_error=exc
        ) from exc


def _heal_or_refuse(con: duckdb.DuckDBPyConnection) -> None:
    """Heal the failure_reason column, or refuse when the heal is rejected or fails."""
    try:
        heal_failure_reason_column(con)
    except duckdb.InvalidInputException as exc:
        raise VizStatusSchemaUnavailable(
            "HEAL_REJECTED", "heal_failure_reason_column", driver_error=exc
        ) from exc
    except duckdb.Error as exc:
        raise VizStatusSchemaUnavailable(
            "HEAL_FAILED", "heal_failure_reason_column", driver_error=exc
        ) from exc


def _legacy_binder_action(
    con: duckdb.DuckDBPyConnection,
    binder: duckdb.BinderException,
    retry_select,
) -> list:
    """Heal, propagate or refuse, decided on the failure_reason column state.

    Called ONLY from inside an `except duckdb.BinderException:` handler, so a refusal
    raised here propagates past the sibling CatalogException handler instead of being
    swallowed as a synthesized Idle. The action is decided on whether the column is
    present, never on the exception type alone and never on a driver message.
    `retry_select` re-executes the read path's SELECT and is used at most once per read
    call (the retry budget); the retry re-enters this table with a freshly computed state.
    """
    state = _column_state_or_refuse(con)
    if state is TABLE_ABSENT:
        raise VizStatusSchemaUnavailable("TABLE_ABSENT", "failure_reason_column_state")
    if state is COLUMN_PRESENT:
        raise binder  # unrelated defect: propagate as itself
    # COLUMN_ABSENT -> heal once, then retry
    _heal_or_refuse(con)
    try:
        return retry_select()
    except duckdb.BinderException as retry_binder:
        state2 = _column_state_or_refuse(con)
        if state2 is COLUMN_PRESENT:
            raise retry_binder  # unrelated defect survives the heal
        if state2 is COLUMN_ABSENT:
            # budget spent: the heal reported success but the column is still absent
            raise VizStatusSchemaUnavailable(
                "HEAL_INEFFECTIVE", "heal_failure_reason_column"
            )
        raise VizStatusSchemaUnavailable("TABLE_ABSENT", "failure_reason_column_state")


def get_status_row(
    con: duckdb.DuckDBPyConnection,
    list_id: str,
    location_id: int,
    *,
    viz_contract: int | None = None,
) -> dict:
    """Return current status row; a missing row on a PRESENT table degrades to IDLE (true
    "never requested"), while a missing TABLE or an unrecognised persisted status
    degrades to UNDETERMINED — "could not read this" is never rendered as
    nothing-is-outstanding.

    A database that predates the failure_reason column is handled by heal, propagate or
    refuse: the BinderException branch is entered on the exception and the action is decided
    on whether the column is present -- heal and retry once on a read-write connection,
    propagate an unrelated BinderException as itself, refuse (raise VizStatusSchemaUnavailable)
    when the schema cannot be read or the heal cannot take effect.

    `viz_contract` given (the router passes the current contract only while the format-change
    switch is on): a Complete row whose recorded `viz_contract` is NULL, another contract, or an
    absent column is REPORTED as Idle `format_changed` — a read projection, never a write,
    so the alerts state (which reads the persisted status directly) is unchanged.
    """
    try:
        rows = _read_status_row(con, list_id, location_id)
        table_absent = False
    except duckdb.CatalogException:
        # The viz_status table is absent, so this read could not look. This is an
        # undetermined read, never a nothing-is-outstanding Idle.
        rows = []
        table_absent = True
    except duckdb.BinderException as binder:
        rows = _legacy_binder_action(
            con, binder, lambda: _read_status_row(con, list_id, location_id)
        )
        table_absent = False

    if rows:
        row = rows[0]
        status = row.get("status")
        # The table is PRESENT and the row was read, but the persisted status is a value
        # this system does not recognise — could-not-read, not Idle.
        if status is not None and status != UNDETERMINED and status not in KNOWN_WIRE_STATUSES:
            row = dict(row)
            row["status"] = UNDETERMINED
        return _project_read_row(con, list_id, location_id, row, viz_contract)

    if table_absent:
        # The synthesized row carries the undetermined READ, not Idle. The
        # failure_reason stays None — an undetermined read has no reason to report.
        return {
            "list_id": list_id,
            "location_id": location_id,
            "status": UNDETERMINED,
            "error_message": None,
            "failure_reason": None,
            "viz_contract": None,
            "version_date": None,
            "updated_at": None,
        }

    # Row genuinely absent on a present table: never requested -> Idle.
    return {
        "list_id": list_id,
        "location_id": location_id,
        "status": IDLE,
        "error_message": None,
        "failure_reason": None,
        "viz_contract": None,
        "version_date": None,
        "updated_at": None,
    }


def _project_read_row(
    con: duckdb.DuckDBPyConnection,
    list_id: str,
    location_id: int,
    row: dict,
    viz_contract: int | None,
) -> dict:
    """The read-time projection that every route and mutation result goes through:
    stamp `viz_contract` / `version_date` from the (tolerantly read) columns, then
    report an old-contract Complete row as Idle `format_changed`. Returns a COPY, so the
    caller's persisted-row dict is never mutated into a claim the store does not hold."""
    contract, version_date = read_row_extras(con, list_id, location_id)
    out = dict(row)
    out["viz_contract"] = contract
    out["version_date"] = version_date
    if format_changed_at_read(out.get("status"), contract, viz_contract):
        out["status"] = IDLE
        out["failure_reason"] = IDLE_FORMAT_CHANGED
    return out


def _claim(
    con: duckdb.DuckDBPyConnection,
    list_id: str,
    location_id: int,
    *,
    to: str,
    sources: tuple[str, ...],
    error_message: str | None = None,
    failure_reason: str | None = None,
    viz_contract: int | None = None,
    version_date: str | None = None,
    _has_error: bool = False,
    _has_contract: bool = False,
    _has_version_date: bool = False,
    _retag_contract: int | None = None,
) -> bool:
    """CAS transition: returns True iff exactly one row moved.

    `_has_contract` / `_has_version_date` write the viz_contract / version_date columns;
    `_retag_contract` widens the source set with one extra arm -- a Complete row whose
    `viz_contract` IS DISTINCT FROM the contract the read was answered against is also a
    source of a re-tag (so an old-contract Ready row can be tagged again, and a row already
    on the current contract cannot).
    """
    ts_col = {
        REQUESTED: "requested_at",
        PROCESSING: "processing_at",
        COMPLETE: "completed_at",
        FAILED: "failed_at",
    }.get(to)
    placeholders = ",".join(["?"] * len(sources))
    now = _now()

    with _VIZ_DB_LOCK:
        _ensure_table(con)
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status, updated_at) "
            "VALUES (?, ?, 'Idle', ?) ON CONFLICT (list_id, location_id) DO NOTHING",
            [list_id, location_id, now],
        )

        set_clause = "status=?, updated_at=?"
        params: list = [to, now]

        if ts_col:
            set_clause += f", {ts_col}=?"
            params.append(now)

        if _has_error:
            set_clause += ", error_message=?, failure_reason=?"
            params.append(error_message)
            params.append(failure_reason)  # None clears a stale reason
        elif to == REQUESTED:
            # Every transition to Requested clears all four -- the reason, its prose
            # and both readiness extras. A Requested row claims nothing, so it carries no
            # Ready contract and no version date.
            set_clause += (
                ", error_message=NULL, failure_reason=NULL, "
                "viz_contract=NULL, version_date=NULL"
            )

        if _has_contract:
            set_clause += ", viz_contract=?"
            params.append(viz_contract)
        if _has_version_date:
            set_clause += ", version_date=?"
            params.append(version_date)

        params += [list_id, location_id, *sources]
        source_clause = f"status IN ({placeholders})"
        if _retag_contract is not None:
            source_clause = (
                f"({source_clause} OR (status = ? AND viz_contract IS DISTINCT FROM ?))"
            )
            params += [COMPLETE, _retag_contract]
        moved = con.execute(
            f"UPDATE viz_status SET {set_clause} "
            f"WHERE list_id=? AND location_id=? AND {source_clause} "
            f"RETURNING list_id",
            params,
        ).fetchall()

    return len(moved) == 1


# The legal source states of the two transition families, each ONE tuple used by its validator.
# `_IDLE_TRANSITION_SOURCES` excludes Failed and Idle by construction: a Failed row is
# a calculation failure (it ends Failed, never Idle-with-a-reason) and an Idle row has
# already ended where mark_idle would put it, so neither is a source.
_IDLE_TRANSITION_SOURCES: tuple[str, ...] = (REQUESTED, PROCESSING, COMPLETE)
_REQUESTED_TRANSITION_SOURCES: tuple[str, ...] = (PROCESSING, COMPLETE, FAILED, IDLE)


def mark_idle(
    con: duckdb.DuckDBPyConnection,
    list_id: str,
    location_id: int,
    *,
    reason: str,
    sources: tuple[str, ...] = (PROCESSING,),
    version_date: str | None = None,
) -> bool:
    """End a row Idle WITH a reason. `error_message` is cleared, so an Idle row
    never carries the prose of a failure it did not have.

    Fail-closed validation, one raise per way the row could be mislabelled:
      - `reason` outside PERSISTED_IDLE_REASONS (so `format_changed`, which is DERIVED at
        read and never persisted, cannot be written);
      - a source outside {Requested, Processing, Complete} (a Failed row never becomes
        Idle-with-a-reason, and an Idle row is not a source);
      - a `version_date` with a reason that is not `version_unavailable:<cause>` (only
        that reason's text carries a date).

    The Ready contract is cleared: `viz_contract` records the contract a Ready claim was
    determined on, and this transition ends the claim.
    """
    if reason not in PERSISTED_IDLE_REASONS:
        raise ValueError(
            f"reason {reason!r} is not in PERSISTED_IDLE_REASONS "
            f"{tuple(PERSISTED_IDLE_REASONS)}"
        )
    bad_sources = tuple(s for s in sources if s not in _IDLE_TRANSITION_SOURCES)
    if not sources or bad_sources:
        raise ValueError(
            f"sources {tuple(sources)!r} must be a non-empty subset of "
            f"{_IDLE_TRANSITION_SOURCES}; offending: {bad_sources}"
        )
    if version_date is not None and not is_version_unavailable(reason):
        raise ValueError(
            f"version_date is only legal with a {VERSION_UNAVAILABLE_PREFIX}<cause> reason, "
            f"got reason {reason!r}"
        )
    return _claim(
        con,
        list_id,
        location_id,
        to=IDLE,
        sources=tuple(sources),
        error_message=None,
        failure_reason=reason,
        _has_error=True,
        viz_contract=None,
        _has_contract=True,
        version_date=version_date,
        _has_version_date=True,
    )


def tag(
    con: duckdb.DuckDBPyConnection,
    list_id: str,
    location_id: int,
    *,
    retag_contract: int | None = None,
) -> bool:
    """Request a (re)tag from Idle or Failed.

    `retag_contract` given (the format-change switch is on): a Complete row whose `viz_contract`
    IS DISTINCT FROM it is ALSO a source, so a row that is not Ready on the current contract can
    be tagged again. A Complete row already on that contract is refused.
    """
    return _claim(
        con,
        list_id,
        location_id,
        to=REQUESTED,
        sources=(IDLE, FAILED),
        _retag_contract=retag_contract,
    )


def requeue(
    con: duckdb.DuckDBPyConnection,
    list_id: str,
    location_id: int,
    *,
    sources: tuple[str, ...],
) -> bool:
    """Send a row back to Requested (the drain's over-restart-limit fallback, and the
    in-place swap). A subset of {Processing, Complete, Failed, Idle} -- broader
    than `tag`/`retry` because the drain owns rows in every one of those states. Every
    transition to Requested clears the reason, its prose and both readiness extras."""
    bad_sources = tuple(s for s in sources if s not in _REQUESTED_TRANSITION_SOURCES)
    if not sources or bad_sources:
        raise ValueError(
            f"sources {tuple(sources)!r} must be a non-empty subset of "
            f"{_REQUESTED_TRANSITION_SOURCES}; offending: {bad_sources}"
        )
    return _claim(con, list_id, location_id, to=REQUESTED, sources=tuple(sources))


def carried_tags(
    con: duckdb.DuckDBPyConnection, list_id: str, *, present_in: str | None = None
) -> list[int]:
    """The List's rows whose tag is CARRIED to a new version, ascending `location_id`.

    The carried set is every row that claims (or once claimed) work: Requested, Processing,
    Complete and Failed, plus an Idle row with a PERSISTED reason other than `cleared` (a
    plain Idle row and a `cleared` row carry nothing). `format_changed` is DERIVED at read
    and never persisted, so it is not a member.

    `present_in`: when given, only ids with a `post2020_results` row on that list are returned —
    the carry's own skip rule (a carried id never invents a Location). A COPY's target list is
    seeded from the origin's rows, so `present_in=list_id` is exactly the set the carry will tag;
    `rerun.preview` and `contract._carry_viz_tags` therefore share this one selector.

    Read-only and tolerant of a legacy store: a table that predates `viz_status` has no
    rows to carry, so a CatalogException answers `[]` rather than raising through a preview.
    """
    reasons = tuple(r for r in PERSISTED_IDLE_REASONS if r != IDLE_CLEARED)
    placeholders = ",".join(["?"] * len(reasons))
    present = ""
    params: list = [list_id]
    if present_in is not None:
        present = " AND location_id IN (SELECT location_id FROM post2020_results WHERE list_id = ?)"
        params.append(present_in)
    params += [REQUESTED, PROCESSING, COMPLETE, FAILED, IDLE, *reasons]
    sql = (
        "SELECT location_id FROM viz_status WHERE list_id = ?" + present + " AND ("
        f"status IN (?, ?, ?, ?) OR (status = ? AND failure_reason IN ({placeholders})))"
        " ORDER BY location_id"
    )
    try:
        rows = con.execute(sql, params).fetchall()
    except duckdb.CatalogException:
        return []
    except duckdb.BinderException:
        # A legacy store without `failure_reason` has no persisted Idle reason to carry, so the status
        # arm alone is the carried set. The table is present (a missing table raises CatalogException
        # first), so this fallback cannot raise the same BinderException again.
        fallback_params: list = [list_id]
        if present_in is not None:
            fallback_params.append(present_in)
        fallback_params += [REQUESTED, PROCESSING, COMPLETE, FAILED]
        rows = con.execute(
            "SELECT location_id FROM viz_status WHERE list_id = ?" + present
            + " AND status IN (?, ?, ?, ?) ORDER BY location_id",
            fallback_params,
        ).fetchall()
    return [int(r[0]) for r in rows]


def cancel(con: duckdb.DuckDBPyConnection, list_id: str, location_id: int) -> bool:
    return _claim(con, list_id, location_id, to=IDLE, sources=(REQUESTED, PROCESSING))


def retry(con: duckdb.DuckDBPyConnection, list_id: str, location_id: int) -> bool:
    return _claim(con, list_id, location_id, to=REQUESTED, sources=(FAILED,))


def _requested_rows(con: duckdb.DuckDBPyConnection, sql: str, params: list) -> list:
    return con.execute(sql, params).fetchall()


def list_requested(
    con: duckdb.DuckDBPyConnection,
    limit: int | None = None,
) -> list[tuple[str, int]]:
    """Return Requested rows across all lists, oldest-first.

    The BinderException branch is defensive only. The SELECT names only
    `list_id, location_id` (plus `requested_at` in the ORDER BY), so it cannot currently
    raise BinderException for `failure_reason`; the branch heals, propagates or refuses
    based on the failure_reason column state.
    """
    sql = (
        "SELECT list_id, location_id FROM viz_status WHERE status = ? "
        "ORDER BY requested_at NULLS LAST, list_id, location_id"
    )
    params: list = [REQUESTED]
    if limit is not None and limit > 0:
        sql += " LIMIT ?"
        params.append(limit)
    try:
        rows = _requested_rows(con, sql, params)
    except duckdb.CatalogException:
        return []
    except duckdb.BinderException as binder:
        rows = _legacy_binder_action(
            con, binder, lambda: _requested_rows(con, sql, params)
        )
    return [(str(r[0]), int(r[1])) for r in rows]


def claim_processing(con: duckdb.DuckDBPyConnection, list_id: str, location_id: int) -> bool:
    return _claim(con, list_id, location_id, to=PROCESSING, sources=(REQUESTED,))


def touch_processing(con: duckdb.DuckDBPyConnection, list_id: str, location_id: int) -> bool:
    """The viz-staleness-watchdog heartbeat: advance `updated_at` on a
    Processing row and write NOTHING else.

    Returns True iff exactly one row moved (the same CAS shape as `_claim`, under
    `_VIZ_DB_LOCK`). Status-guarded: a cancelled row (Processing -> Idle) is never
    resurrected by an in-flight heartbeat, and a Completed/Failed row is untouched.
    It writes `updated_at` and no other column — a heartbeat that could change state
    would be a second transition path competing with `_claim`.
    """
    now = _now()
    with _VIZ_DB_LOCK:
        _ensure_table(con)
        moved = con.execute(
            "UPDATE viz_status SET updated_at=? "
            "WHERE list_id=? AND location_id=? AND status=? "
            "RETURNING list_id",
            [now, list_id, location_id, PROCESSING],
        ).fetchall()
    return len(moved) == 1


def list_frozen_processing(
    con: duckdb.DuckDBPyConnection,
    floor_s: int,
) -> list[tuple[str, int, float]]:
    """Candidate reader for the viz-staleness watchdog: every Processing row
    whose `updated_at` froze past `floor_s` seconds, as (list_id, location_id,
    freeze_age_s). `freeze_age_s` is the age of COALESCE(updated_at, processing_at,
    requested_at) — a best-effort reporting age, never the decision.

    - `floor_s <= 0` returns [] (the disable switch).
    - A NULL `updated_at` IS a candidate, never a pass: absence must not read as
      freshness. The COALESCE supplies a best-effort age for reporting; the *decision*
      is the caller's (fail_dead_processing applies the size-scaled threshold).
    - No `exclude` parameter: the in-flight exclusion lives in the caller, where the
      in-flight registry lives. That avoids a parameterized-exclude SQL-injection
      surface.
    """
    if floor_s <= 0:
        return []
    now = _now()
    cutoff = now - timedelta(seconds=floor_s)
    with _VIZ_DB_LOCK:
        _ensure_table(con)
        rows = con.execute(
            "SELECT list_id, location_id, "
            "extract(epoch from (?::timestamp - COALESCE(updated_at, processing_at, "
            "requested_at)))::DOUBLE AS freeze_age_s "
            "FROM viz_status WHERE status = ? "
            "AND (updated_at IS NULL OR updated_at < ?)",
            [now, PROCESSING, cutoff],
        ).fetchall()
    return [(str(r[0]), int(r[1]), float(r[2])) for r in rows]


def mark_complete(
    con: duckdb.DuckDBPyConnection,
    list_id: str,
    location_id: int,
    *,
    viz_contract: int | None = None,
) -> bool:
    """Complete a Processing row. `viz_contract` given (the drain) records the store
    contract the read-back ran on; omitted records NULL."""
    if viz_contract is None:
        return _claim(con, list_id, location_id, to=COMPLETE, sources=(PROCESSING,))
    return _claim(
        con,
        list_id,
        location_id,
        to=COMPLETE,
        sources=(PROCESSING,),
        viz_contract=viz_contract,
        _has_contract=True,
    )


def mark_failed(
    con: duckdb.DuckDBPyConnection,
    list_id: str,
    location_id: int,
    *,
    error_message: str | None = None,
    failure_reason: str | None = None,
) -> bool:
    """Mark a Processing row Failed. Keyword-only from error_message onward, so a mis-ordered
    4th positional argument raises TypeError instead of silently binding the reason as prose.
    failure_reason is a closed vocabulary — a value outside ALL_FAILURE_REASONS raises
    ValueError naming the offending value and the legal set; None remains legal."""
    if failure_reason is not None and failure_reason not in ALL_FAILURE_REASONS:
        raise ValueError(
            f"failure_reason {failure_reason!r} is not in ALL_FAILURE_REASONS "
            f"{tuple(ALL_FAILURE_REASONS)}"
        )
    return _claim(
        con,
        list_id,
        location_id,
        to=FAILED,
        sources=(PROCESSING,),
        error_message=error_message,
        failure_reason=failure_reason,
        _has_error=True,
    )
