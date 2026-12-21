# SPDX-License-Identifier: Apache-2.0

"""Readiness: the closed Idle-reason vocabulary, Idle-with-reason transitions and read-time derivation.

Covers a closed Idle-reason vocabulary, the Idle-with-reason transitions, the two readiness columns
(`viz_contract`, `version_date`) through the existing display-DB migration, and the read-time derivation that
reports an old-contract Complete row as Idle `format_changed`.

Names that may be absent from an older build (`vocab.IDLE_REASONS`, `vz.mark_idle`, the `viz_contract=` keyword)
are reached through the module object so each test fails on ITS OWN assertion or its own call, not on a
collection error that would make every test in the file fail for one reason. The names that always exist
are imported directly.
"""
from __future__ import annotations

from typing import get_args

import duckdb
import pytest
from fastapi.testclient import TestClient

from app.api import deps, schemas
from app.api.main import create_app
from app.config import (
    AnalysisConfig,
    AppConfig,
    DatasetConfig,
    IngestConfig,
    OutputConfig,
    VizConfig,
)
from app.core import viz_status as vz
from app.results import integrity, queries, schema
from app.results import viz_status_vocab as vocab
from app.results.viz_status_vocab import (
    ALL_FAILURE_REASONS,
    COLUMN_ABSENT,
    COLUMN_PRESENT,
    COMPLETE,
    FAILED,
    IDLE,
    PROCESSING,
    REQUESTED,
    TABLE_ABSENT,
    VIZ_SORT_RANK,
    VIZ_UNAVAILABLE_CODES,
)

pytestmark = pytest.mark.register

_ORIG_GET_CONFIG = deps.get_config

# The earlier viz_status DDL, verbatim: the table HAS failure_reason and has NEITHER
# viz_contract NOR version_date. This is the older database the
# migration and the read-time derivation are measured against.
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
    failure_reason TEXT,
    updated_at    TIMESTAMP DEFAULT now(),
    PRIMARY KEY (list_id, location_id)
);
"""

LIST_ID = "demo-001"


# ── fixtures ─────────────────────────────────────────────────────────────────────────────


def _mem_db() -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    for ddl in schema._all_ddl([2021]):
        con.execute(ddl)
    return con


def _force_status(
    con: duckdb.DuckDBPyConnection,
    list_id: str,
    loc_id: int,
    status: str,
    *,
    failure_reason: str | None = None,
    viz_contract: int | None = None,
    version_date: str | None = None,
) -> None:
    """Put ONE row into a chosen state directly (a fixture, never a production transition)."""
    con.execute(
        "DELETE FROM viz_status WHERE list_id=? AND location_id=?", [list_id, loc_id]
    )
    con.execute(
        "INSERT INTO viz_status "
        "(list_id, location_id, status, failure_reason, viz_contract, version_date) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        [list_id, loc_id, status, failure_reason, viz_contract, version_date],
    )


def _raw(con: duckdb.DuckDBPyConnection, list_id: str, loc_id: int):
    return con.execute(
        "SELECT viz_contract, version_date FROM viz_status "
        "WHERE list_id=? AND location_id=?",
        [list_id, loc_id],
    ).fetchone()


def _cols(con: duckdb.DuckDBPyConnection) -> set[str]:
    rows = con.execute(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_catalog = current_database() AND table_schema = current_schema() "
        "AND table_name = 'viz_status'"
    ).fetchall()
    return {str(r[0]) for r in rows}


def _make_db(
    tmp_path,
    *,
    legacy_viz_ddl: str | None = None,
    locations: tuple[int, ...] = (1, 2, 3, 4),
    name: str = "readiness.duckdb",
) -> str:
    """A display DB with a List, one post2020_results row per location, and (optionally) the
    legacy viz_status DDL."""
    path = str(tmp_path / name)
    con = duckdb.connect(path)
    try:
        for ddl in schema._all_ddl([2021]):
            if legacy_viz_ddl is not None and "CREATE TABLE IF NOT EXISTS viz_status" in ddl:
                con.execute(legacy_viz_ddl)
            else:
                con.execute(ddl)
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses) VALUES (?, ?, ?, ?)",
            [LIST_ID, "Readiness List", len(locations), ["post2020"]],
        )
        for i, loc_id in enumerate(locations):
            con.execute(
                "INSERT INTO post2020_results "
                "(list_id, location_id, load_order, name, status, geometry_geojson) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [
                    LIST_ID,
                    loc_id,
                    i,
                    f"AOI-{loc_id}",
                    "ok",
                    '{"type":"Polygon","coordinates":[[[0,0],[0,0.01],[0.01,0.01],[0.01,0],[0,0]]]}',
                ],
            )
        for loc_id in locations:
            con.execute(
                "INSERT INTO alerts_results (list_id, location_id, load_order, name, status) "
                "VALUES (?, ?, ?, ?, ?)",
                [LIST_ID, loc_id, loc_id, f"AOI-{loc_id}", "ok"],
            )
    finally:
        con.close()
    return path


def _seed_viz(path: str, *, loc_id: int, status: str, failure_reason=None,
              viz_contract=None, version_date=None) -> None:
    con = duckdb.connect(path)
    try:
        con.execute(
            "INSERT INTO viz_status "
            "(list_id, location_id, status, failure_reason, viz_contract, version_date) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [LIST_ID, loc_id, status, failure_reason, viz_contract, version_date],
        )
    finally:
        con.close()


def _seed_viz_legacy(path: str, *, loc_id: int, status: str) -> None:
    """Seed on a database whose viz_status predates both extras columns."""
    con = duckdb.connect(path)
    try:
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES (?, ?, ?)",
            [LIST_ID, loc_id, status],
        )
    finally:
        con.close()


def _cfg(db_path: str) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(root="/tmp/none", uris={}),
        analysis=AnalysisConfig(memory_budget_gb=1.5),
        output=OutputConfig(duckdb_path=db_path),
        ingest=IngestConfig(),
        viz=VizConfig(),
    )


def _client(cfg: AppConfig, monkeypatch) -> TestClient:
    if hasattr(_ORIG_GET_CONFIG, "cache_clear"):
        _ORIG_GET_CONFIG.cache_clear()

    app = create_app()
    app.dependency_overrides[_ORIG_GET_CONFIG] = lambda: cfg
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    return TestClient(app)


def _read(client: TestClient, loc_id: int) -> dict:
    resp = client.get(f"/api/lists/{LIST_ID}/locations/{loc_id}/viz-status")
    assert resp.status_code == 200, resp.text
    return resp.json()


def _listing(client: TestClient) -> dict[int, dict]:
    resp = client.get(f"/api/lists/{LIST_ID}/viz-status")
    assert resp.status_code == 200, resp.text
    return {r["location_id"]: r for r in resp.json()["rows"]}


# ── the closed Idle-reason vocabulary ────────────────────────────────────────────────────────────


def test_idle_vocabulary():
    """IDLE_REASONS is ONE closed section of exactly 6 values, disjoint from the other three
    closed vocabularies, and the wire Literal is the derived UNION."""
    assert tuple(vocab.IDLE_REASONS) == (
        "cleared",
        "lost",
        "storage_full",
        "format_changed",
        "version_unavailable:edition_not_current",
        "version_unavailable:source_unreadable",
    )
    assert len(set(vocab.IDLE_REASONS)) == 6
    # the cause list is CLOSED: every version_unavailable value is prefix+cause, nothing else
    assert tuple(
        f"{vocab.VERSION_UNAVAILABLE_PREFIX}{cause}"
        for cause in vocab.VERSION_UNAVAILABLE_CAUSES
    ) == (
        "version_unavailable:edition_not_current",
        "version_unavailable:source_unreadable",
    )
    # format_changed is the ONE non-persisted reason (derived at read)
    assert set(vocab.PERSISTED_IDLE_REASONS) == set(vocab.IDLE_REASONS) - {
        vocab.IDLE_FORMAT_CHANGED
    }

    # disjoint from (i) the status and gate vocabularies, (ii) the column vocabulary, (iii) the
    # failure reasons.
    carriers = set(("Idle", "Requested", "Processing", "Complete", "Failed")) | {
        "undetermined", "Stale", "out_of_coverage", "sub_pixel",
    }
    column_vocab = {TABLE_ABSENT, COLUMN_ABSENT, COLUMN_PRESENT} | set(VIZ_UNAVAILABLE_CODES)
    assert set(vocab.IDLE_REASONS).isdisjoint(carriers)
    assert set(vocab.IDLE_REASONS).isdisjoint(column_vocab)
    assert set(vocab.IDLE_REASONS).isdisjoint(ALL_FAILURE_REASONS)

    # the wire field is the union, DERIVED from the two tuples (never hand-typed)
    assert set(get_args(schemas.FailureReason)) == set(ALL_FAILURE_REASONS) | set(
        vocab.IDLE_REASONS
    )
    # and a member of each vocabulary validates on the wire model
    schemas.VizStatusRowItem(
        location_id=1, viz_status="Idle", sort_rank=2,
        failure_reason=vocab.IDLE_STORAGE_FULL,
    )
    schemas.VizStatusRowItem(
        location_id=1, viz_status="Failed", sort_rank=0, failure_reason="timeout"
    )


def test_mark_failed_refuses_idle_reasons():
    """An Idle reason never ends Failed: mark_failed refuses every IDLE_REASONS value with a
    ValueError naming it, while every ALL_FAILURE_REASONS value still passes."""
    con = _mem_db()
    try:
        for reason in vocab.IDLE_REASONS:
            _force_status(con, "l1", 1, PROCESSING)
            with pytest.raises(ValueError) as ei:
                vz.mark_failed(con, "l1", 1, error_message="x", failure_reason=reason)
            assert reason in str(ei.value)
            assert "total_fail" in str(ei.value)  # names the legal set

        # POSITIVE CONTROL in the same invocation: a real failure reason is still accepted.
        for reason in ALL_FAILURE_REASONS:
            _force_status(con, "l1", 1, PROCESSING)
            assert vz.mark_failed(
                con, "l1", 1, error_message="x", failure_reason=reason
            ) is True
    finally:
        con.close()


# ── the transitions ──────────────────────────────────────────────────────────────────────────────


def test_mark_idle_outcomes():
    """mark_idle is True for each of the 5 persisted reasons from each allowed source, False
    from Failed and Idle, and raises ValueError for each way the transition could be misused."""
    con = _mem_db()
    try:
        for reason in vocab.PERSISTED_IDLE_REASONS:
            version_date = (
                "2021-06-01"
                if reason.startswith(vocab.VERSION_UNAVAILABLE_PREFIX)
                else None
            )
            for source in (REQUESTED, PROCESSING, COMPLETE):
                _force_status(con, "l1", 1, source)
                assert vz.mark_idle(
                    con, "l1", 1, reason=reason, sources=(source,),
                    version_date=version_date,
                ) is True
                row = vz.get_status_row(con, "l1", 1)
                assert row["status"] == IDLE
                assert row["failure_reason"] == reason
                assert row["error_message"] is None
                assert row["version_date"] == version_date

        # the DEFAULT source set is (Processing,) and it is the only source that moves a
        # Processing row.
        _force_status(con, "l1", 1, PROCESSING)
        assert vz.mark_idle(con, "l1", 1, reason=vocab.IDLE_LOST) is True

        # False from Failed and from Idle (neither is a source)
        for status in (FAILED, IDLE):
            _force_status(con, "l1", 1, status)
            assert vz.mark_idle(con, "l1", 1, reason=vocab.IDLE_LOST) is False

        # ValueError arms, each named
        _force_status(con, "l1", 1, PROCESSING)
        with pytest.raises(ValueError):
            # format_changed is derived at read, never persisted
            vz.mark_idle(con, "l1", 1, reason=vocab.IDLE_FORMAT_CHANGED)
        with pytest.raises(ValueError):
            vz.mark_idle(con, "l1", 1, reason="totally_made_up")
        with pytest.raises(ValueError):
            vz.mark_idle(con, "l1", 1, reason=vocab.IDLE_LOST, sources=(FAILED,))
        with pytest.raises(ValueError):
            vz.mark_idle(con, "l1", 1, reason=vocab.IDLE_LOST, sources=())
        with pytest.raises(ValueError):
            # a version_date belongs only to the reason whose text carries a date
            vz.mark_idle(
                con, "l1", 1, reason=vocab.IDLE_LOST, version_date="2021-06-01"
            )
        # the row is untouched by every refusal
        assert vz.get_status_row(con, "l1", 1)["status"] == PROCESSING
    finally:
        con.close()


def test_tag_and_requeue():
    """Tag on an Idle-with-reason row gives Requested with reason and version_date NULL;
    requeue moves from each allowed source and refuses the others."""
    con = _mem_db()
    try:
        # tag on an Idle-with-reason row, for every persisted reason
        for reason in vocab.PERSISTED_IDLE_REASONS:
            version_date = (
                "2021-06-01"
                if reason.startswith(vocab.VERSION_UNAVAILABLE_PREFIX)
                else None
            )
            _force_status(
                con, "l1", 1, IDLE, failure_reason=reason,
                version_date=version_date, viz_contract=1,
            )
            assert vz.tag(con, "l1", 1) is True
            row = vz.get_status_row(con, "l1", 1)
            assert row["status"] == REQUESTED
            assert row["failure_reason"] is None
            assert row["version_date"] is None
            assert row["viz_contract"] is None

        # requeue from each allowed source
        for source in (PROCESSING, COMPLETE, FAILED, IDLE):
            _force_status(
                con, "l2", 2, source,
                failure_reason=vocab.IDLE_LOST if source == IDLE else None,
                viz_contract=1 if source == COMPLETE else None,
                version_date="2021-06-01" if source == IDLE else None,
            )
            assert vz.requeue(con, "l2", 2, sources=(source,)) is True
            row = vz.get_status_row(con, "l2", 2)
            assert row["status"] == REQUESTED
            assert row["failure_reason"] is None
            assert row["version_date"] is None
            assert row["viz_contract"] is None

        # refuses a row whose status is not among the given sources
        _force_status(con, "l3", 3, FAILED)
        assert vz.requeue(con, "l3", 3, sources=(PROCESSING, COMPLETE, IDLE)) is False
        # and refuses an illegal/empty source set loudly
        with pytest.raises(ValueError):
            vz.requeue(con, "l3", 3, sources=("Stale",))
        with pytest.raises(ValueError):
            vz.requeue(con, "l3", 3, sources=())
    finally:
        con.close()


def test_alerts_state_unchanged():
    """For every persisted reason the Idle-with-reason row resolves to the SAME alerts
    object state as a plain Idle row and as a Complete row."""
    con = _mem_db()
    try:
        for loc_id in (1, 2, 3):
            con.execute(
                "INSERT INTO alerts_results (list_id, location_id, load_order, name, status) "
                "VALUES (?, ?, ?, ?, ?)",
                ["L1", loc_id, loc_id, f"AOI-{loc_id}", "ok"],
            )
        _force_status(con, "L1", 1, IDLE)
        _force_status(con, "L1", 2, COMPLETE, viz_contract=1)
        baseline_plain_idle = integrity.resolve_object_state(con, "L1", 1, analysis="alerts")
        baseline_complete = integrity.resolve_object_state(con, "L1", 2, analysis="alerts")
        assert baseline_plain_idle == baseline_complete == integrity.COMPLETE

        for reason in vocab.PERSISTED_IDLE_REASONS:
            version_date = (
                "2021-06-01"
                if reason.startswith(vocab.VERSION_UNAVAILABLE_PREFIX)
                else None
            )
            _force_status(
                con, "L1", 3, IDLE, failure_reason=reason, version_date=version_date
            )
            assert (
                integrity.resolve_object_state(con, "L1", 3, analysis="alerts")
                == baseline_plain_idle
            )
    finally:
        con.close()


# ── the two readiness columns ────────────────────────────────────────────────────────────────────


def test_columns_migrate_and_record(tmp_path):
    """init_db adds both columns to an earlier-contract database and is idempotent; the RW
    `_ensure_table` path heals them too; mark_complete records the contract and a Requested
    transition clears both."""
    path = str(tmp_path / "legacy.duckdb")
    con = duckdb.connect(path)
    try:
        con.execute(_LEGACY_VIZ_STATUS_DDL)
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES ('L1', 7, 'Complete')"
        )
        assert not ({"viz_contract", "version_date"} & _cols(con))

        schema.init_db(con, years=[2021])
        cols = _cols(con)
        assert {"viz_contract", "version_date"} <= cols
        schema.init_db(con, years=[2021])          # twice is a no-op
        assert _cols(con) == cols
        # the pre-existing row survived the migration
        assert con.execute(
            "SELECT status FROM viz_status WHERE list_id='L1' AND location_id=7"
        ).fetchone()[0] == "Complete"
    finally:
        con.close()

    # the RW _ensure_table path heals them (a write on a database that predates them)
    path2 = str(tmp_path / "heal.duckdb")
    con = duckdb.connect(path2)
    try:
        con.execute(_LEGACY_VIZ_STATUS_DDL)
        assert not ({"viz_contract", "version_date"} & _cols(con))
        assert vz.tag(con, "L1", 7) is True
        assert {"viz_contract", "version_date"} <= _cols(con)
    finally:
        con.close()

    con = _mem_db()
    try:
        assert vz.tag(con, "L1", 1) is True
        assert vz.claim_processing(con, "L1", 1) is True
        assert vz.mark_complete(con, "L1", 1, viz_contract=1) is True
        assert _raw(con, "L1", 1) == (1, None)

        # a Requested transition clears the contract and the date
        assert vz.requeue(con, "L1", 1, sources=(COMPLETE,)) is True
        assert _raw(con, "L1", 1) == (None, None)

        # mark_complete() with no contract records NULL (today's write, unchanged)
        assert vz.claim_processing(con, "L1", 1) is True
        assert vz.mark_complete(con, "L1", 1) is True
        assert _raw(con, "L1", 1) == (None, None)

        # a version_unavailable row records the pin's date, and Requested clears it
        assert vz.requeue(con, "L1", 1, sources=(COMPLETE,)) is True
        assert vz.claim_processing(con, "L1", 1) is True
        assert vz.mark_idle(
            con, "L1", 1,
            reason=f"{vocab.VERSION_UNAVAILABLE_PREFIX}edition_not_current",
            version_date="2021-06-01",
        ) is True
        assert _raw(con, "L1", 1) == (None, "2021-06-01")
        assert vz.tag(con, "L1", 1) is True
        assert _raw(con, "L1", 1) == (None, None)
    finally:
        con.close()


# ── `format_changed` at read ─────────────────────────────────────────────────────────────────────


def test_format_changed_on(tmp_path, monkeypatch):
    """A Complete row on a NULL/0/absent contract reads Idle
    `format_changed` on both routes and all three mutation results, is re-taggable, and the
    alerts state is unchanged."""
    db = _make_db(tmp_path)
    _seed_viz(db, loc_id=1, status=COMPLETE, viz_contract=None)
    _seed_viz(db, loc_id=2, status=COMPLETE, viz_contract=0)
    _seed_viz(db, loc_id=3, status=COMPLETE, viz_contract=1)
    client = _client(_cfg(db), monkeypatch)

    # the Location route
    for loc_id in (1, 2):
        body = _read(client, loc_id)
        assert body["viz_status"] == IDLE
        assert body["failure_reason"] == vocab.IDLE_FORMAT_CHANGED
        assert body["sort_rank"] == VIZ_SORT_RANK[IDLE]
    contract_row = _read(client, 3)
    assert contract_row["viz_status"] == COMPLETE
    assert contract_row["failure_reason"] is None
    assert contract_row["sort_rank"] == VIZ_SORT_RANK[COMPLETE]

    # the List route (same derived read, plus the Idle sort rank)
    rows = _listing(client)
    for loc_id in (1, 2):
        assert rows[loc_id]["viz_status"] == IDLE
        assert rows[loc_id]["failure_reason"] == vocab.IDLE_FORMAT_CHANGED
        assert rows[loc_id]["sort_rank"] == VIZ_SORT_RANK[IDLE]
    assert rows[3]["viz_status"] == COMPLETE

    # the read-time derivation changes NO row's alerts state -- a Complete row that
    # READS as Idle `format_changed` still resolves COMPLETE (Idle counts like Complete).
    con = duckdb.connect(db)
    try:
        for loc_id in (1, 2, 3):
            assert (
                integrity.resolve_object_state(con, LIST_ID, loc_id, analysis="alerts")
                == integrity.COMPLETE
            )
    finally:
        con.close()

    # the named read function is directly usable (the route is a thin caller of it): with a
    # contract the old rows derive; with none nothing is derived.
    con = duckdb.connect(db)
    try:
        derived = {
            r["location_id"]: r
            for r in queries.get_viz_status_for_list(con, LIST_ID, viz_contract=1)
        }
        assert derived[1]["viz_status"] == IDLE
        assert derived[1]["failure_reason"] == vocab.IDLE_FORMAT_CHANGED
        assert derived[1]["sort_rank"] == VIZ_SORT_RANK[IDLE]
        assert derived[3]["viz_status"] == COMPLETE
        assert derived[3]["version_date"] is None
        undark = {
            r["location_id"]: r
            for r in queries.get_viz_status_for_list(con, LIST_ID)
        }
        assert undark[1]["viz_status"] == COMPLETE
    finally:
        con.close()

    # the three mutation results read through the same projection
    cancel = client.post(f"/api/lists/{LIST_ID}/locations/1/viz-cancel").json()
    assert cancel["ok"] is False
    assert cancel["viz_status"] == IDLE
    assert cancel["failure_reason"] == vocab.IDLE_FORMAT_CHANGED
    assert cancel["sort_rank"] == VIZ_SORT_RANK[IDLE]

    retry = client.post(f"/api/lists/{LIST_ID}/locations/2/viz-retry").json()
    assert retry["ok"] is False
    assert retry["viz_status"] == IDLE
    assert retry["failure_reason"] == vocab.IDLE_FORMAT_CHANGED
    assert retry["sort_rank"] == VIZ_SORT_RANK[IDLE]

    # viz-tag on a format_changed row is ALLOWED and really requests it
    tagged = client.post(f"/api/lists/{LIST_ID}/locations/1/viz-tag").json()
    assert tagged["ok"] is True
    assert tagged["viz_status"] == REQUESTED
    assert _read(client, 1)["viz_status"] == REQUESTED

    # on the contract-1 row it is refused, as today
    refused = client.post(f"/api/lists/{LIST_ID}/locations/3/viz-tag").json()
    assert refused["ok"] is False
    assert refused["viz_status"] == COMPLETE
    assert refused["failure_reason"] is None

    # a database that predates the column: both routes answer 200 and derive the same way
    db_legacy = _make_db(
        tmp_path,
        legacy_viz_ddl=_LEGACY_VIZ_STATUS_DDL,
        locations=(1, 2),
        name="legacy-readiness.duckdb",
    )
    _seed_viz_legacy(db_legacy, loc_id=1, status=COMPLETE)
    _seed_viz_legacy(db_legacy, loc_id=2, status=IDLE)
    legacy_client = _client(_cfg(db_legacy), monkeypatch)

    legacy_read = _read(legacy_client, 1)
    assert legacy_read["viz_status"] == IDLE
    assert legacy_read["failure_reason"] == vocab.IDLE_FORMAT_CHANGED
    assert legacy_read["sort_rank"] == VIZ_SORT_RANK[IDLE]
    legacy_rows = _listing(legacy_client)
    assert legacy_rows[1]["viz_status"] == IDLE
    assert legacy_rows[1]["failure_reason"] == vocab.IDLE_FORMAT_CHANGED
    assert legacy_rows[2]["viz_status"] == IDLE
    assert legacy_rows[2]["failure_reason"] is None

    # and the RW mutation path heals the columns, so the re-tag works there too
    legacy_tagged = legacy_client.post(f"/api/lists/{LIST_ID}/locations/1/viz-tag")
    assert legacy_tagged.status_code == 200
    assert legacy_tagged.json()["ok"] is True
    assert legacy_tagged.json()["viz_status"] == REQUESTED
