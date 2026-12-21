# SPDX-License-Identifier: Apache-2.0
import threading
from datetime import timedelta

import duckdb
import pytest

from app.core import viz_status as vz
from app.results import queries as q
from app.results import schema

pytestmark = pytest.mark.register


def _db(tmp_path):
    path = str(tmp_path / "viz-status.duckdb")
    con = duckdb.connect(path)
    for ddl in schema._all_ddl([2021]):
        con.execute(ddl)
    return con


def _force_status(con, list_id: str, loc_id: int, status: str, *, error: str | None = None):
    con.execute(
        "INSERT INTO viz_status (list_id, location_id, status) VALUES (?, ?, 'Idle') "
        "ON CONFLICT (list_id, location_id) DO NOTHING",
        [list_id, loc_id],
    )
    con.execute(
        "UPDATE viz_status SET status=?, error_message=?, updated_at=now() "
        "WHERE list_id=? AND location_id=?",
        [status, error, list_id, loc_id],
    )


def test_viz_status_default_is_idle(tmp_path):
    con = _db(tmp_path)
    row = vz.get_status_row(con, "l1", 1)
    assert row["status"] == vz.IDLE
    assert vz.sort_rank(row["status"]) == 2


def test_viz_status_tag_from_idle_ok(tmp_path):
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    row = vz.get_status_row(con, "l1", 1)
    assert row["status"] == vz.REQUESTED
    assert row["requested_at"] is not None


def test_viz_status_tag_from_failed_ok(tmp_path):
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    assert vz.claim_processing(con, "l1", 1) is True
    assert vz.mark_failed(con, "l1", 1, error_message="boom") is True
    assert vz.tag(con, "l1", 1) is True
    assert vz.get_status_row(con, "l1", 1)["status"] == vz.REQUESTED


def test_viz_status_tag_from_processing_rejected(tmp_path):
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    assert vz.claim_processing(con, "l1", 1) is True
    assert vz.tag(con, "l1", 1) is False
    assert vz.get_status_row(con, "l1", 1)["status"] == vz.PROCESSING


def test_viz_status_tag_from_complete_rejected(tmp_path):
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    assert vz.claim_processing(con, "l1", 1) is True
    assert vz.mark_complete(con, "l1", 1) is True
    assert vz.tag(con, "l1", 1) is False
    assert vz.retry(con, "l1", 1) is False
    assert vz.get_status_row(con, "l1", 1)["status"] == vz.COMPLETE


def test_viz_status_cancel_from_requested_ok(tmp_path):
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    assert vz.cancel(con, "l1", 1) is True
    assert vz.get_status_row(con, "l1", 1)["status"] == vz.IDLE


def test_viz_status_cancel_from_processing_allowed(tmp_path):
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    assert vz.claim_processing(con, "l1", 1) is True
    assert vz.cancel(con, "l1", 1) is True
    assert vz.get_status_row(con, "l1", 1)["status"] == vz.IDLE
    assert vz.mark_complete(con, "l1", 1) is False


def test_viz_status_retry_from_failed_ok(tmp_path):
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    assert vz.claim_processing(con, "l1", 1) is True
    assert vz.mark_failed(con, "l1", 1, error_message="boom") is True
    assert vz.retry(con, "l1", 1) is True
    assert vz.get_status_row(con, "l1", 1)["status"] == vz.REQUESTED


def test_viz_status_retry_from_idle_rejected(tmp_path):
    con = _db(tmp_path)
    assert vz.retry(con, "l1", 1) is False
    assert vz.get_status_row(con, "l1", 1)["status"] == vz.IDLE


def test_viz_status_worker_lifecycle(tmp_path):
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    assert vz.claim_processing(con, "l1", 1) is True
    assert vz.mark_complete(con, "l1", 1) is True
    row = vz.get_status_row(con, "l1", 1)
    assert row["status"] == vz.COMPLETE
    assert row["processing_at"] is not None
    assert row["completed_at"] is not None


def test_viz_status_mark_failed_records_error(tmp_path):
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    assert vz.claim_processing(con, "l1", 1) is True
    assert vz.mark_failed(con, "l1", 1, error_message="boom") is True
    row = vz.get_status_row(con, "l1", 1)
    assert row["status"] == vz.FAILED
    assert row["failed_at"] is not None
    assert row["error_message"] == "boom"


def test_viz_status_forward_move_clears_error(tmp_path):
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    assert vz.claim_processing(con, "l1", 1) is True
    assert vz.mark_failed(con, "l1", 1, error_message="boom") is True
    assert vz.tag(con, "l1", 1) is True
    row = vz.get_status_row(con, "l1", 1)
    assert row["status"] == vz.REQUESTED
    assert row["error_message"] is None


def test_viz_status_cancel_preserves_error_and_requested_at(tmp_path):
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    before = vz.get_status_row(con, "l1", 1)
    requested_at = before["requested_at"]
    _force_status(con, "l1", 1, vz.REQUESTED, error="boom")
    assert vz.cancel(con, "l1", 1) is True
    after = vz.get_status_row(con, "l1", 1)
    assert after["status"] == vz.IDLE
    assert after["error_message"] == "boom"
    assert after["requested_at"] == requested_at


def test_viz_status_sort_rank_contract():
    assert vz._VIZ_SORT_RANK == {
        vz.FAILED: 0,
        vz.UNDETERMINED: 1,
        vz.IDLE: 2,
        vz.REQUESTED: 3,
        vz.PROCESSING: 4,
        vz.COMPLETE: 5,
    }
    assert vz.STALE not in vz._VIZ_SORT_RANK


def test_viz_status_stale_never_emitted(tmp_path):
    con = _db(tmp_path)
    assert vz.STALE not in vz._ALL_STATUSES

    _force_status(con, "l1", 1, vz.IDLE)
    vz.tag(con, "l1", 1)
    assert vz.get_status_row(con, "l1", 1)["status"] != vz.STALE

    _force_status(con, "l1", 1, vz.REQUESTED)
    vz.cancel(con, "l1", 1)
    assert vz.get_status_row(con, "l1", 1)["status"] != vz.STALE

    _force_status(con, "l1", 1, vz.FAILED)
    vz.retry(con, "l1", 1)
    assert vz.get_status_row(con, "l1", 1)["status"] != vz.STALE

    _force_status(con, "l1", 1, vz.REQUESTED)
    vz.claim_processing(con, "l1", 1)
    assert vz.get_status_row(con, "l1", 1)["status"] != vz.STALE

    _force_status(con, "l1", 1, vz.PROCESSING)
    vz.mark_complete(con, "l1", 1)
    assert vz.get_status_row(con, "l1", 1)["status"] != vz.STALE

    _force_status(con, "l1", 1, vz.PROCESSING)
    vz.mark_failed(con, "l1", 1, error_message="boom")
    assert vz.get_status_row(con, "l1", 1)["status"] != vz.STALE


def test_viz_status_concurrent_tag_single_winner(tmp_path):
    path = str(tmp_path / "concurrent.duckdb")
    con = duckdb.connect(path)
    for ddl in schema._all_ddl([2021]):
        con.execute(ddl)
    con.close()

    wins: list[bool] = []

    def _run():
        tcon = duckdb.connect(path)
        try:
            wins.append(vz.tag(tcon, "l1", 1))
        finally:
            tcon.close()

    t1 = threading.Thread(target=_run)
    t2 = threading.Thread(target=_run)
    t1.start()
    t2.start()
    t1.join()
    t2.join()

    assert sum(1 for w in wins if w) == 1
    assert sum(1 for w in wins if not w) == 1


def test_viz_status_legacy_db_missing_table_degrades(tmp_path):
    """A table-absent database is an UNDETERMINED read, never a
    nothing-is-outstanding Idle — the row is no longer reported as Idle.
    `tag` then heals the table (via _claim's _ensure_table) and the row moves to
    Requested exactly as before."""
    path = str(tmp_path / "legacy.duckdb")
    con = duckdb.connect(path)
    try:
        row = vz.get_status_row(con, "l1", 1)
        assert row["status"] == vz.UNDETERMINED
        assert row["status"] != vz.IDLE
        assert vz.tag(con, "l1", 1) is True
        assert vz.get_status_row(con, "l1", 1)["status"] == vz.REQUESTED
        cols = con.execute("PRAGMA table_info('viz_status')").fetchall()
        assert cols
    finally:
        con.close()


def test_list_requested_orders_by_requested_at_and_honors_limit(tmp_path):
    con = _db(tmp_path)
    now = vz._now()
    con.execute(
        "INSERT INTO viz_status (list_id, location_id, status, requested_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        ["l1", 1, vz.REQUESTED, now - timedelta(seconds=30), now],
    )
    con.execute(
        "INSERT INTO viz_status (list_id, location_id, status, requested_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        ["l1", 2, vz.REQUESTED, now - timedelta(seconds=20), now],
    )
    con.execute(
        "INSERT INTO viz_status (list_id, location_id, status, requested_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        ["l2", 1, vz.REQUESTED, now - timedelta(seconds=10), now],
    )

    assert vz.list_requested(con) == [("l1", 1), ("l1", 2), ("l2", 1)]
    assert vz.list_requested(con, limit=2) == [("l1", 1), ("l1", 2)]


def test_list_requested_missing_table_returns_empty(tmp_path):
    path = str(tmp_path / "no-table.duckdb")
    con = duckdb.connect(path)
    try:
        assert vz.list_requested(con) == []
    finally:
        con.close()


def test_list_frozen_processing_disabled_when_floor_zero(tmp_path):
    """The disable switch lives on list_frozen_processing's floor_s."""
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    assert vz.claim_processing(con, "l1", 1) is True
    before = vz.get_status_row(con, "l1", 1)["status"]
    assert vz.list_frozen_processing(con, 0) == []
    assert vz.list_frozen_processing(con, -5) == []
    assert vz.get_status_row(con, "l1", 1)["status"] == before


def test_list_frozen_processing_no_exclude_and_parameterized_list_id(tmp_path):
    """list_frozen_processing has NO exclude clause (the parameterized-
    exclude SQL-injection surface does not exist); a quirky list_id
    is handled as a plain parameterized value, and a fresh Processing row is not listed."""
    con = _db(tmp_path)
    list_id = "l'1\\x"
    loc_id = 9
    assert vz.tag(con, list_id, loc_id) is True
    assert vz.claim_processing(con, list_id, loc_id) is True
    stale = vz._now() - timedelta(seconds=4000)
    con.execute(
        "UPDATE viz_status SET updated_at=? WHERE list_id=? AND location_id=?",
        [stale, list_id, loc_id],
    )

    rows = vz.list_frozen_processing(con, 1800)
    assert [(r[0], r[1]) for r in rows] == [(list_id, loc_id)]
    assert rows[0][2] > 1800.0  # freeze age reported in seconds

    # a FRESH Processing row is not a candidate.
    assert vz.tag(con, "l2", 1) is True
    assert vz.claim_processing(con, "l2", 1) is True
    assert [(r[0], r[1]) for r in vz.list_frozen_processing(con, 1800)] == [(list_id, loc_id)]


def test_touch_processing_advances_updated_at_only(tmp_path):
    """On a Processing row touch_processing advances updated_at and leaves every
    other column byte-identical."""
    con = _db(tmp_path)
    assert vz.tag(con, "l1", 1) is True
    assert vz.claim_processing(con, "l1", 1) is True
    row = vz.get_status_row(con, "l1", 1)
    carried = {
        k: row[k]
        for k in ("status", "processing_at", "completed_at", "failed_at", "error_message", "failure_reason")
    }
    before_updated = row["updated_at"]

    assert vz.touch_processing(con, "l1", 1) is True
    row2 = vz.get_status_row(con, "l1", 1)
    assert row2["updated_at"] > before_updated
    for k, v in carried.items():
        assert row2[k] == v, f"touch_processing changed {k!r}: {v!r} -> {row2[k]!r}"


def test_touch_processing_cannot_resurrect_non_processing(tmp_path):
    """touch_processing on Idle/Requested/Complete/Failed returns False and
    changes nothing — a cancel mid-drain is not undone by an in-flight heartbeat."""
    con = _db(tmp_path)
    # build each non-Processing state via the real state machine
    targets = []
    # Idle
    targets.append(("l1", 1, vz.IDLE))
    # Requested
    assert vz.tag(con, "l2", 1) is True
    targets.append(("l2", 1, vz.REQUESTED))
    # Complete
    assert vz.tag(con, "l3", 1) is True
    assert vz.claim_processing(con, "l3", 1) is True
    assert vz.mark_complete(con, "l3", 1) is True
    targets.append(("l3", 1, vz.COMPLETE))
    # Failed
    assert vz.tag(con, "l4", 1) is True
    assert vz.claim_processing(con, "l4", 1) is True
    assert vz.mark_failed(con, "l4", 1, error_message="x", failure_reason="timeout") is True
    targets.append(("l4", 1, vz.FAILED))

    for lid, loc, expected_status in targets:
        before = vz.get_status_row(con, lid, loc)
        assert before["status"] == expected_status
        assert vz.touch_processing(con, lid, loc) is False
        after = vz.get_status_row(con, lid, loc)
        assert after == before
        assert after["updated_at"] == before["updated_at"]


# ============================================================================
# Legacy-database degradation.
# A legacy database is one that predates the failure_reason column: the viz_status
# table is present, the column is ABSENT. All tests below run against such a database
# unless they say otherwise.
# ============================================================================

_LEGACY_VIZ_STATUS_DDL = """
CREATE TABLE IF NOT EXISTS viz_status (
    list_id       TEXT    NOT NULL,
    location_id   INTEGER NOT NULL,
    status        TEXT    NOT NULL DEFAULT 'Idle',
    requested_at  TIMESTAMP,
    processing_at TIMESTAMP,
    completed_at  TIMESTAMP,
    failed_at     TIMESTAMP,
    error_message TEXT,
    updated_at    TIMESTAMP DEFAULT now(),
    PRIMARY KEY (list_id, location_id)
);
"""


def _all_ddl_legacy_viz(years: list[int]) -> list[str]:
    """schema._all_ddl with the viz_status DDL replaced by the LEGACY (no failure_reason)
    shape -- the older database this code exists to degrade honestly on."""
    return [
        _LEGACY_VIZ_STATUS_DDL if "CREATE TABLE IF NOT EXISTS viz_status" in ddl else ddl
        for ddl in schema._all_ddl(years)
    ]


def _seed_legacy_db(tmp_path, *, list_id: str = "L1", loc_id: int = 7) -> str:
    """Seed a legacy DB (viz_status WITHOUT failure_reason) holding one genuinely Failed
    row; return its path."""
    path = str(tmp_path / "legacy.duckdb")
    con = duckdb.connect(path)
    try:
        for ddl in _all_ddl_legacy_viz([2021]):
            con.execute(ddl)
        con.execute(
            "INSERT INTO post2020_results "
            "(list_id, location_id, load_order, name, status) VALUES (?, ?, ?, ?, ?)",
            [list_id, loc_id, 0, "AOI-legacy", "ok"],
        )
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status, error_message) "
            "VALUES (?, ?, ?, ?)",
            [list_id, loc_id, "Failed", "boom"],
        )
    finally:
        con.close()
    return path


def _legacy_db(tmp_path, *, list_id: str = "L1", loc_id: int = 7) -> duckdb.DuckDBPyConnection:
    """RW connection to a seeded legacy DB (caller closes it)."""
    return duckdb.connect(_seed_legacy_db(tmp_path, list_id=list_id, loc_id=loc_id))


def _seed_unrelated_binder_db(tmp_path) -> str:
    """Fixture: viz_status with failure_reason PRESENT and updated_at ABSENT
    (every other selected column present), holding a Failed row -- so the
    read paths' OWN SELECT raises BinderException with the target column present."""
    path = str(tmp_path / "unrelated-binder.duckdb")
    con = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            if "CREATE TABLE IF NOT EXISTS viz_status" in ddl:
                con.execute(
                    "CREATE TABLE IF NOT EXISTS viz_status (\n"
                    "    list_id       TEXT    NOT NULL,\n"
                    "    location_id   INTEGER NOT NULL,\n"
                    "    status        TEXT    NOT NULL DEFAULT 'Idle',\n"
                    "    requested_at  TIMESTAMP,\n"
                    "    processing_at TIMESTAMP,\n"
                    "    completed_at  TIMESTAMP,\n"
                    "    failed_at     TIMESTAMP,\n"
                    "    error_message TEXT,\n"
                    "    failure_reason TEXT,\n"
                    "    PRIMARY KEY (list_id, location_id)\n"
                    ");"
                )
            else:
                con.execute(ddl)
        con.execute(
            "INSERT INTO post2020_results "
            "(list_id, location_id, load_order, name, status) VALUES (?, ?, ?, ?, ?)",
            ["L1", 7, 0, "AOI-small", "ok"],
        )
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status, failure_reason) "
            "VALUES (?, ?, ?, ?)",
            ["L1", 7, "Failed", "boom"],
        )
    finally:
        con.close()
    return path


def _viz_status_cols(con) -> list[tuple]:
    """Catalog-qualified failure_reason column info (the handle for 'no ALTER issued')."""
    return con.execute(
        "SELECT column_name, data_type FROM information_schema.columns "
        "WHERE table_catalog = current_database() AND table_schema = current_schema() "
        "AND table_name = 'viz_status'"
    ).fetchall()


def _failure_reason_data_type(con) -> str | None:
    rows = con.execute(
        "SELECT data_type FROM information_schema.columns "
        "WHERE table_catalog = current_database() AND table_schema = current_schema() "
        "AND table_name = 'viz_status' AND column_name = 'failure_reason'"
    ).fetchall()
    return rows[0][0] if rows else None


# --- heal on an RW legacy connection: single row ----------------------------
def test_get_status_row_legacy_heals(tmp_path):
    """get_status_row on an RW legacy connection heals and returns the REAL row with
    failure_reason None, without raising."""
    con = _legacy_db(tmp_path)
    try:
        row = vz.get_status_row(con, "L1", 7)
        assert row["status"] == "Failed"
        assert row["error_message"] == "boom"
        assert row["failure_reason"] is None
    finally:
        con.close()


# --- heal on an RW legacy connection: list ----------------------------------
def test_get_viz_status_for_list_legacy_heals(tmp_path):
    """get_viz_status_for_list on an RW legacy connection returns rows with failure_reason
    None, without raising."""
    con = _legacy_db(tmp_path)
    try:
        rows = q.get_viz_status_for_list(con, "L1")
        loc = next(r for r in rows if r["location_id"] == 7)
        assert loc["viz_status"] == "Failed"
        assert loc["failure_reason"] is None
    finally:
        con.close()


# --- the write path creates the column --------------------------------------
def test_write_creates_failure_reason_column(tmp_path):
    """After one write through an RW path the column exists (exercises the WRITE
    path only)."""
    con = _legacy_db(tmp_path)
    try:
        assert vz.tag(con, "L1", 7) is True
        assert any(name == "failure_reason" for name, _ in _viz_status_cols(con))
    finally:
        con.close()


# --- NEGATIVE CONTROL: a Failed row stays Failed ----------------------------
def test_legacy_failed_row_not_idle(tmp_path):
    """NEGATIVE CONTROL: a genuinely Failed row on a legacy DB must come back Failed on
    both bound read paths -- NEVER Idle. A 'tolerate'-shaped implementation (ignore the
    missing column and return Idle) would fail this test."""
    con = _legacy_db(tmp_path)
    try:
        row = vz.get_status_row(con, "L1", 7)
        assert row["status"] == "Failed"
        assert row["status"] != "Idle"

        rows = q.get_viz_status_for_list(con, "L1")
        loc = next(r for r in rows if r["location_id"] == 7)
        assert loc["viz_status"] == "Failed"
        assert loc["viz_status"] != "Idle"
    finally:
        con.close()


# --- the heal happens from a READ alone -------------------------------------
def test_read_alone_heals_column(tmp_path):
    """The heal is proven from a READ alone -- after the previous test's read with NO write call,
    the column exists (the write-path test only proves the heal from the write path)."""
    con = _legacy_db(tmp_path)
    try:
        assert all(name != "failure_reason" for name, _ in _viz_status_cols(con))
        vz.get_status_row(con, "L1", 7)
        assert any(name == "failure_reason" for name, _ in _viz_status_cols(con))
    finally:
        con.close()


# --- read-only connection: the heal is impossible ---------------------------
def test_read_only_legacy_refuses(tmp_path):
    """On a READ-ONLY connection the heal is impossible (deps.py:24 is read-only),
    so BOTH bound read paths raise VizStatusSchemaUnavailable with the
    HEAL_REJECTED code (the production API shape)."""
    ro = duckdb.connect(_seed_legacy_db(tmp_path), read_only=True)
    try:
        with pytest.raises(vz.VizStatusSchemaUnavailable) as ei:
            vz.get_status_row(ro, "L1", 7)
        assert ei.value.code == "HEAL_REJECTED"
        assert isinstance(ei.value.driver_error, duckdb.InvalidInputException)

        with pytest.raises(vz.VizStatusSchemaUnavailable) as ei2:
            q.get_viz_status_for_list(ro, "L1")
        assert ei2.value.code == "HEAL_REJECTED"
    finally:
        ro.close()


# --- POSITIVE CONTROL: list_requested on a legacy DB -----------------------
def test_list_requested_positive_control(tmp_path):
    """POSITIVE CONTROL: list_requested selects only list_id/location_id, so on a legacy
    DB it CANNOT raise BinderException for failure_reason -- it returns rows normally.
    Its BinderException branch is DEFENSIVE and is not what arms the heal.
    The defensive branch is additionally exercised: an unrelated binder error
    propagates as itself rather than being swallowed."""
    con = _legacy_db(tmp_path)
    try:
        assert vz.tag(con, "L1", 7) is True  # Failed -> Requested
        assert vz.list_requested(con) == [("L1", 7)]
    finally:
        con.close()

    # defensive branch: a database missing requested_at (the ORDER BY column) makes
    # list_requested Binder-fail; failure_reason is PRESENT so it propagates as itself.
    path = str(tmp_path / "no-requested-at.duckdb")
    con2 = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            if "CREATE TABLE IF NOT EXISTS viz_status" in ddl:
                con2.execute(
                    "CREATE TABLE IF NOT EXISTS viz_status (\n"
                    "    list_id TEXT NOT NULL, location_id INTEGER NOT NULL,\n"
                    "    status TEXT NOT NULL DEFAULT 'Idle', error_message TEXT,\n"
                    "    failure_reason TEXT,\n"
                    "    PRIMARY KEY (list_id, location_id)\n"
                    ");"
                )
            else:
                con2.execute(ddl)
        con2.execute(
            "INSERT INTO viz_status (list_id, location_id, status, failure_reason) "
            "VALUES ('L1', 7, 'Requested', 'boom')"
        )
        with pytest.raises(duckdb.BinderException):
            vz.list_requested(con2)
    finally:
        con2.close()


# --- discriminator: COLUMN_ABSENT -> heal -----------------------------------
def test_column_absent_heals(tmp_path):
    """Discriminator positive case: COLUMN_ABSENT -> HEAL (the heal path re-asserted)."""
    con = _legacy_db(tmp_path)
    try:
        assert vz.failure_reason_column_state(con) == vz.COLUMN_ABSENT
        row = vz.get_status_row(con, "L1", 7)
        assert row["status"] == "Failed"
        assert vz.failure_reason_column_state(con) == vz.COLUMN_PRESENT  # healed
    finally:
        con.close()


# --- an unrelated missing column is not healed ------------------------------
def test_unrelated_binder_propagates(tmp_path):
    """failure_reason PRESENT + a DIFFERENT selected column (updated_at) ABSENT
    -> the read path's OWN SELECT raises BinderException, the discriminator says
    COLUMN_PRESENT, and the unrelated defect propagates AS ITSELF: not
    VizStatusSchemaUnavailable, no ALTER issued (column count unchanged),
    and not a 503 with 'schema migration required'. An implementation that heals on any
    BinderException would fail this test."""
    path = _seed_unrelated_binder_db(tmp_path)
    con = duckdb.connect(path)
    try:
        cols_before = _viz_status_cols(con)
        assert len(cols_before) == 9  # the count a healed ALTER would change
        with pytest.raises(duckdb.BinderException):
            vz.get_status_row(con, "L1", 7)
        assert _viz_status_cols(con) == cols_before  # no ALTER was issued
    finally:
        con.close()

    # fixture control: WITH updated_at present the same fixture binds cleanly
    con2 = duckdb.connect(path)
    try:
        con2.execute("ALTER TABLE viz_status ADD COLUMN updated_at TIMESTAMP DEFAULT now()")
        row = vz.get_status_row(con2, "L1", 7)
        assert row["status"] == "Failed"
        assert row["failure_reason"] == "boom"
    finally:
        con2.close()


# --- fail-closed on a state-query error -------------------------------------
def test_state_check_failure_refuses(tmp_path, monkeypatch):
    """FAIL-CLOSED limb: a duckdb.Error from the state query refuses rather than heals.
    (i) the state query on a CLOSED connection raises duckdb.ConnectionException, a
    duckdb.Error; (ii) through the read path, a state-query failure maps to
    VizStatusSchemaUnavailable with CATALOG_UNREADABLE."""
    seed_path = _seed_legacy_db(tmp_path)

    # (i) helper on a closed connection
    con = duckdb.connect(seed_path)
    con.close()
    with pytest.raises(duckdb.Error) as ei:
        vz.failure_reason_column_state(con)
    assert isinstance(ei.value, duckdb.ConnectionException)

    # (ii) through the read path, deterministically (the state query fails on the
    # legacy fixture's BinderException branch)
    con2 = duckdb.connect(seed_path)
    try:
        def _state_fails(conn):
            raise duckdb.ConnectionException("connection closed")

        monkeypatch.setattr(vz, "failure_reason_column_state", _state_fails)
        with pytest.raises(vz.VizStatusSchemaUnavailable) as ei2:
            vz.get_status_row(con2, "L1", 7)
        assert ei2.value.code == "CATALOG_UNREADABLE"
    finally:
        con2.close()


# --- TABLE_ABSENT at the helper level ---------------------------------------
def test_table_absent_helper(tmp_path):
    """TABLE_ABSENT is asserted at the HELPER level.

    On a table-absent database the read path's SELECT raises CatalogException, NOT
    BinderException, so the BinderException branch is UNREACHABLE through the real code
    path and the condition follows the CatalogException -> UNDETERMINED degradation (the
    missing-TABLE read renders UNDETERMINED, never Idle). TABLE_ABSENT is therefore asserted here
    at the HELPER level only, with NO branch/endpoint assertion; the branch's TABLE_ABSENT row is
    exercised at the raise-site unit level by the raise-site test.
    """
    con = duckdb.connect(str(tmp_path / "no-table.duckdb"))
    try:
        assert vz.failure_reason_column_state(con) == vz.TABLE_ABSENT
    finally:
        con.close()


# --- the DDL duplication is bound -------------------------------------------
def test_heal_column_type_matches_ddl(tmp_path):
    """The forced DDL duplication is BOUND: after a heal, failure_reason's data_type
    equals the data_type of the same column in a database freshly created from
    DDL_VIZ_STATUS (equal today, asserted continuously so a future
    divergence fails loudly)."""
    con = _legacy_db(tmp_path)
    try:
        vz.get_status_row(con, "L1", 7)  # heal via read
        healed_type = _failure_reason_data_type(con)
    finally:
        con.close()

    con2 = _db(tmp_path)
    try:
        ddl_type = _failure_reason_data_type(con2)
    finally:
        con2.close()

    assert healed_type == ddl_type == "VARCHAR"


# --- an attached catalog never answers for the connection's own database ---
def test_catalog_scope_attached_sibling(tmp_path):
    """With an ATTACHed second database whose OWN viz_status HAS failure_reason,
    the qualified state query must still report COLUMN_ABSENT on the legacy connection --
    the attached catalog must never answer for the connection's own database --
    and the read path HEALS (RW) instead of propagating as an unrelated defect. An
    unqualified catalog query would fail this test."""
    legacy_path = _seed_legacy_db(tmp_path)
    other_path = str(tmp_path / "other.duckdb")
    co = duckdb.connect(other_path)
    try:
        co.execute(
            "CREATE TABLE viz_status (list_id TEXT, location_id INTEGER, "
            "status TEXT DEFAULT 'Idle', error_message TEXT, failure_reason TEXT)"
        )
    finally:
        co.close()

    con = duckdb.connect(legacy_path)
    try:
        con.execute(f"ATTACH '{other_path}' AS other (READ_ONLY)")
        # positive control: the instrument reaches -- a DB that HAS the column
        # is COLUMN_PRESENT, so COLUMN_ABSENT here is a measurement, not a broken query.
        co2 = duckdb.connect(other_path, read_only=True)
        try:
            assert vz.failure_reason_column_state(co2) == vz.COLUMN_PRESENT
        finally:
            co2.close()

        assert vz.failure_reason_column_state(con) == vz.COLUMN_ABSENT
        row = vz.get_status_row(con, "L1", 7)
        assert row["status"] == "Failed"
        assert vz.failure_reason_column_state(con) == vz.COLUMN_PRESENT  # healed
    finally:
        con.close()


# --- a heal that fails is not swallowed -------------------------------------
def test_heal_catalog_error_does_not_degrade_to_idle(tmp_path, monkeypatch):
    """The discriminate/heal/retry block runs INSIDE the BinderException handler, so a
    CatalogException from the heal (the table vanished between the
    state read and the ALTER) propagates as VizStatusSchemaUnavailable instead
    of being swallowed by the missing-TABLE handler as synthesized Idle. The
    deterministic arrangement is to monkeypatch heal_failure_reason_column to raise
    duckdb.CatalogException."""
    con = _legacy_db(tmp_path)
    try:
        def _heal_raises_catalog(conn):
            raise duckdb.CatalogException("Column with name failure_reason already exists!")

        monkeypatch.setattr(vz, "heal_failure_reason_column", _heal_raises_catalog)
        with pytest.raises(vz.VizStatusSchemaUnavailable) as ei:
            vz.get_status_row(con, "L1", 7)
        assert ei.value.code == "HEAL_FAILED"
        assert isinstance(ei.value.driver_error, duckdb.CatalogException)
    finally:
        con.close()
