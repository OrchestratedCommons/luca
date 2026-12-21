# SPDX-License-Identifier: Apache-2.0

"""app.results.viz_status_vocab — the viz-readiness status VOCABULARY (single source).

Lives in the results layer so rows can be ordered by readiness without importing
`app.core.*`. `app/results/queries.py` needs `sort_rank`, and a
results -> core import is a backward layer edge that the import-graph fence
(`tests/api/test_overlays.py::test_overlay_router_import_graph_fence`) rejects: the API
router `lists.py` may reach `app.core.*` only through the `app.ingest` seam,
and it pulls `app.results.queries` directly.

Core already depends on results (`app.core.viz_status` imports `app.results.schema`),
so the vocabulary lives here and `app.core.viz_status` re-exports it -- the values stay
single-sourced and every existing `viz_status.IDLE` / `viz_status.sort_rank` call site
is unchanged.

The same reason places the legacy-database degradation helpers here: `app.core.viz_status`
and `app.results.queries` both already import this module, so the heal, the column-state
discriminator and the refusal exception add no new import edges. Importing
`app.core.viz_status` or `app.results.schema` from `queries.py` would break the
import-graph fence, so this module imports no `app.*` module; `import duckdb` is the only
import allowed.
"""
from __future__ import annotations

import duckdb

IDLE, REQUESTED, PROCESSING, COMPLETE, FAILED = (
    "Idle",
    "Requested",
    "Processing",
    "Complete",
    "Failed",
)
STALE = "Stale"  # reserved, not emitted by any producer
# The result-surface wire state reserves two empty-result meanings beside the gate states, so a
# location outside coverage and a location whose features are below pixel size never collapse
# into one generic empty. Only the gate states are populated today: these two are reserved and
# intentionally unwired (not in ALL_STATUSES / VIZ_SORT_RANK), and no discrimination logic
# is implemented. Either wire the value (a producer emits it) or remove it.
# app/api/schemas.py WireState mirrors these values.
OUT_OF_COVERAGE = "out_of_coverage"  # reserved, unwired
SUB_PIXEL = "sub_pixel"  # reserved, unwired
# A wire-only value meaning "this read could not determine the state": the table was absent
# or the persisted status is unrecognised. Not a gate state: excluded from ALL_STATUSES,
# never written to viz_status.status, never a compare-and-set source or target, and no
# producer emits it. It describes the read, not the location's lifecycle. Admitted to
# VIZ_SORT_RANK at rank 1 (action-first) and to the wire states.
UNDETERMINED = "undetermined"

ALL_STATUSES = (IDLE, REQUESTED, PROCESSING, COMPLETE, FAILED)

VIZ_SORT_RANK: dict[str, int] = {
    FAILED: 0,
    UNDETERMINED: 1,
    IDLE: 2,
    REQUESTED: 3,
    PROCESSING: 4,
    COMPLETE: 5,
}


def sort_rank(status: str) -> int:
    # The fallback is a swallow at the rank layer: an unrankable status is far nearer to
    # "I could not read this" than to "nothing is outstanding", so it ranks 1 (action-first).
    return VIZ_SORT_RANK.get(status, VIZ_SORT_RANK[UNDETERMINED])


# --- legacy-database degradation: the column-state vocabulary -------------------------
# A three-state discriminator for the read paths' BinderException branches.
# These are not status values and must not be added to ALL_STATUSES / VIZ_SORT_RANK --
# they are a separate closed vocabulary describing viz_status's failure_reason column.
TABLE_ABSENT = "TABLE_ABSENT"
COLUMN_ABSENT = "COLUMN_ABSENT"
COLUMN_PRESENT = "COLUMN_PRESENT"


def failure_reason_column_state(con: duckdb.DuckDBPyConnection) -> str:
    """Return the three-state presence of `viz_status.failure_reason` on `con`.

    Computed by exactly one catalog-qualified query. The predicate pins the question to
    the database the read path's failing SELECT actually bound against
    (`table_catalog = current_database()` AND `table_schema = current_schema()`): an
    unqualified `information_schema.columns` query is a union across every ATTACHed
    catalog and could be answered by a sibling database.

    States (mapped from the two counts):
      cols == 0          -> TABLE_ABSENT   (the table does not exist on this catalog)
      target == 0        -> COLUMN_ABSENT  (table exists, failure_reason does not)
      otherwise          -> COLUMN_PRESENT

    Expected arrival: from inside a BinderException branch, where the failing SELECT has
    already established that `viz_status` exists (a missing TABLE raises
    CatalogException, never BinderException). The contract does not depend on
    that: TABLE_ABSENT is a returned state the caller must handle.

    Fail-closed: this helper must not swallow driver errors (contrast
    `app.results.schema._column_default`, whose `except Exception: return None` would
    report a failed lookup as "column absent"). Any duckdb.Error raised here is the
    caller's refusal.
    """
    row = con.execute(
        "SELECT COUNT(*) AS cols, "
        "COUNT(*) FILTER (WHERE column_name = 'failure_reason') AS target "
        "FROM information_schema.columns "
        "WHERE table_catalog = current_database() "
        "  AND table_schema  = current_schema() "
        "  AND table_name    = 'viz_status'"
    ).fetchone()
    cols, target = int(row[0]), int(row[1])
    if cols == 0:
        return TABLE_ABSENT
    if target == 0:
        return COLUMN_ABSENT
    return COLUMN_PRESENT


def heal_failure_reason_column(con: duckdb.DuckDBPyConnection) -> None:
    """Add `viz_status.failure_reason` if absent.

    One idempotent statement and nothing else -- a column heal, deliberately not
    `_ensure_table` (whose CREATE TABLE IF NOT EXISTS raises on a read-only connection
    before the ALTER would run). Reached only when
    `failure_reason_column_state` returns COLUMN_ABSENT. On a read-only connection the
    ALTER raises duckdb.InvalidInputException -- the production API shape -- which the
    caller converts into the refusal.
    """
    con.execute("ALTER TABLE viz_status ADD COLUMN IF NOT EXISTS failure_reason TEXT")


def heal_viz_status_extras(con: duckdb.DuckDBPyConnection) -> None:
    """Add `viz_status.viz_contract` and `viz_status.version_date` if absent.

    The same idempotent column heal as `heal_failure_reason_column`, on the read-write
    `_ensure_table` path. Deliberately not reached from a read path: a read tolerates an
    absent column (see `read_row_extras` / `read_list_extras`) rather than writing to the
    store, which is why a legacy database still answers a read. On a read-only connection
    the first ALTER raises duckdb.InvalidInputException, exactly as the failure_reason heal
    does.
    """
    con.execute("ALTER TABLE viz_status ADD COLUMN IF NOT EXISTS viz_contract INTEGER")
    con.execute("ALTER TABLE viz_status ADD COLUMN IF NOT EXISTS version_date TEXT")


# The read-time projection of the two extra columns. One mechanism for both read
# paths (app.core.viz_status for a Location, app.results.queries for a List), placed here for
# the same reason as the helpers above: both modules already import this one, so the
# projection adds no import edge. It is tolerant of a database that predates either column --
# an absent column carries no value, which is exactly NULL's meaning for both (a pyramid-era
# row has no store contract; a row that never met a version_unavailable cause has no version
# date). The tolerance is honest, not a swallow: it is reached ONLY after the read path's own
# SELECT over viz_status has SUCCEEDED, so a failure here is a missing column, never an
# unreadable catalog (which would have failed that SELECT first).
def _viz_extras_rows(
    con: duckdb.DuckDBPyConnection, list_id: str, location_id: int | None = None
) -> dict[int, tuple[int | None, str | None]]:
    sql = "SELECT location_id, viz_contract, version_date FROM viz_status WHERE list_id = ?"
    params: list = [list_id]
    if location_id is not None:
        sql += " AND location_id = ?"
        params.append(location_id)
    try:
        rows = con.execute(sql, params).fetchall()
    except duckdb.Error:
        return {}
    return {int(r[0]): (r[1], None if r[2] is None else str(r[2])) for r in rows}


def read_row_extras(
    con: duckdb.DuckDBPyConnection, list_id: str, location_id: int
) -> tuple[int | None, str | None]:
    """(viz_contract, version_date) for ONE row, or (None, None) when either column is
    absent from this database."""
    return _viz_extras_rows(con, list_id, location_id).get(int(location_id), (None, None))


def read_list_extras(
    con: duckdb.DuckDBPyConnection, list_id: str
) -> dict[int, tuple[int | None, str | None]]:
    """(viz_contract, version_date) per location_id for a List, or {} when either column is
    absent from this database."""
    return _viz_extras_rows(con, list_id)


class VizStatusSchemaUnavailable(Exception):
    """Refusal raised by a bound read path that cannot answer about a legacy viz_status.

    The code is set at the raise site (the one place the cause is still known); the
    handler never re-derives it. The attributes are for logging only; the response body
    carries closed tokens and nothing else.

    Attributes:
        code: one of VIZ_UNAVAILABLE_CODES.
        operation: the failing operation, e.g. "failure_reason_column_state" /
            "heal_failure_reason_column".
        driver_error: the caught duckdb.Error, or None for the two state-raised members
            (TABLE_ABSENT, HEAL_INEFFECTIVE), which are raised on a state the helper
            returned and have no underlying driver error.
    """

    def __init__(
        self,
        code: str,
        operation: str,
        driver_error: duckdb.Error | None = None,
    ) -> None:
        super().__init__(code, operation, driver_error)
        self.code = code
        self.operation = operation
        self.driver_error = driver_error


VIZ_UNAVAILABLE_CODES = (
    "CATALOG_UNREADABLE",
    "TABLE_ABSENT",
    "HEAL_REJECTED",
    "HEAL_FAILED",
    "HEAL_INEFFECTIVE",
)

# The mapping is total and keyed by exactly the codes above; a test asserts the
# set equality so a sixth code added later without a remedy fails loudly instead of
# returning None in a response body.
VIZ_UNAVAILABLE_REMEDY: dict[str, str] = {
    "CATALOG_UNREADABLE": "investigate_store_access",
    "TABLE_ABSENT": "initialize_viz_status_table",
    "HEAL_REJECTED": "run_schema_migration_writable",
    "HEAL_FAILED": "investigate_store_write",
    "HEAL_INEFFECTIVE": "investigate_store_write",
}


def viz_status_unavailable_payload(exc: VizStatusSchemaUnavailable) -> dict[str, str]:
    """Closed {code, remedy} refusal body -- the ExportBlocked payload shape.

    The remedy is looked up, never re-derived: the code is set at the raise site and the
    mapping is total and tested, so the handler returns a discriminator the operator can
    act on rather than a prose diagnosis.
    """
    return {"code": exc.code, "remedy": VIZ_UNAVAILABLE_REMEDY[exc.code]}


# --- the failure-reason vocabulary ------------------------------------------------------
# The closed vocabulary of precompute-time failure reasons produced by
# app/core/viz_worker.py and persisted to viz_status.failure_reason. This is the third
# closed vocabulary in this module: (i) status/gate states above, (ii) the
# column-presence states + refusal codes, (iii) these failure reasons. Section-header
# comments separate them so the next author cannot append to the wrong one.
#
# ALL_FAILURE_REASONS must stay set-equal to the key set of viz_worker._FAILURE_MESSAGES
# (enforced at import time) and disjoint from (i) the status/gate-state values
# (ALL_STATUSES U {UNDETERMINED, STALE, OUT_OF_COVERAGE, SUB_PIXEL}) and from (ii)
# {TABLE_ABSENT, COLUMN_ABSENT, COLUMN_PRESENT} U set(VIZ_UNAVAILABLE_CODES). The
# "TABLE_ABSENT" overlap within (ii)'s two halves is intentional and not asserted against.
REASON_TOTAL_FAIL = "total_fail"
REASON_FACTOR_FAIL = "factor_fail"
REASON_PARTIAL_FAIL = "partial_fail"
REASON_NOT_FOUND = "not_found"
REASON_NO_GEOMETRY = "no_geometry"
REASON_BAD_GEOMETRY = "bad_geometry"
REASON_LADDER_ERROR = "ladder_error"
REASON_TIMEOUT = "timeout"
REASON_RESOLUTION_MISMATCH = "resolution_mismatch"
REASON_WORKER_DIED = "worker_died"

ALL_FAILURE_REASONS: tuple[str, ...] = (
    REASON_TOTAL_FAIL,
    REASON_FACTOR_FAIL,
    REASON_PARTIAL_FAIL,
    REASON_NOT_FOUND,
    REASON_NO_GEOMETRY,
    REASON_BAD_GEOMETRY,
    REASON_LADDER_ERROR,
    REASON_TIMEOUT,
    REASON_RESOLUTION_MISMATCH,
    REASON_WORKER_DIED,
)


# --- the Idle-reason vocabulary ---------------------------------------------------------
# The fourth closed vocabulary in this module: the reasons a viz-readiness row can be Idle
# with a reason. Every visualization-only outcome (a full disk, a missing old edition, a
# cleared or superseded store) ends Idle with one of these, never Failed -- in
# results/integrity.py Idle counts like Complete, so the alerts coupling and its
# metrics are untouched. A genuine calculation error still ends Failed with an
# ALL_FAILURE_REASONS value.
#
# This section is disjoint from (i) the status/gate states above, from (ii) the
# column-presence states + refusal codes and from (iii) ALL_FAILURE_REASONS; a test asserts the
# disjointness, and `mark_failed` keeps refusing every value here (an Idle reason is never a
# Failed one).
IDLE_CLEARED = "cleared"
IDLE_LOST = "lost"
IDLE_STORAGE_FULL = "storage_full"
IDLE_FORMAT_CHANGED = "format_changed"
# `version_unavailable:<cause>` is one reason shape with a closed cause list: the two
# existing `ensure_native` tokens a job already treats as non-failures. A cause outside this
# tuple is not a reason this system can produce, persist or read.
VERSION_UNAVAILABLE_PREFIX = "version_unavailable:"
VERSION_UNAVAILABLE_CAUSES: tuple[str, ...] = ("edition_not_current", "source_unreadable")

IDLE_REASONS: tuple[str, ...] = (
    IDLE_CLEARED,
    IDLE_LOST,
    IDLE_STORAGE_FULL,
    IDLE_FORMAT_CHANGED,
) + tuple(f"{VERSION_UNAVAILABLE_PREFIX}{cause}" for cause in VERSION_UNAVAILABLE_CAUSES)

# `format_changed` is the one Idle reason that is never persisted: it is derived at
# read from `viz_status.viz_contract` while the switch is on, so a writer must not be able to
# set it -- the same reason `mark_idle` refuses it.
PERSISTED_IDLE_REASONS: tuple[str, ...] = tuple(
    reason for reason in IDLE_REASONS if reason != IDLE_FORMAT_CHANGED
)


def is_version_unavailable(reason: str | None) -> bool:
    """True for a `version_unavailable:<cause>` reason -- the one Idle reason shape that
    carries `version_date`, and the shape whose `{date}` the List page renders."""
    return isinstance(reason, str) and reason.startswith(VERSION_UNAVAILABLE_PREFIX)


def format_changed_at_read(
    status: str | None, viz_contract: int | None, contract: int | None
) -> bool:
    """True when a Complete row must be REPORTED as Idle `format_changed`.

    `contract` is the store contract this read is answered against, or None when the switch
    is off -- with the switch off nothing is derived and an old-contract row stays
    Complete. A Complete row whose `viz_contract` is NULL (a pyramid-era row), a different
    contract, or absent (a column the database predates) is not Ready on this contract, so it
    is not claimed Ready. Only Complete rows are derived: the reason is a statement about a
    Ready claim, and an Idle/Requested/Processing/Failed row makes none.
    """
    if contract is None or status != COMPLETE:
        return False
    return viz_contract is None or viz_contract != contract
