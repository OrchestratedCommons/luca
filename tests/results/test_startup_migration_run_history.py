# SPDX-License-Identifier: Apache-2.0

"""The ONE startup migration covers the run-history schema.

The schema adds `lists.current_run_id` and the `list_run_history` table. Both are applied by the ONE migration
mechanism (`schema.init_db`), which `app.results.startup.migrate_display_db` runs once at API startup. This suite
builds an older display DB (the `lists` table WITHOUT `current_run_id` and NO `list_run_history` table) and a
still older variant that also lacks `run_started_at` / `run_finished_at`, runs the real startup migration, and
proves the read paths work on the migrated DB.

If the `ADD COLUMN current_run_id` and `DDL_LIST_RUN_HISTORY` steps were removed from `schema.init_db`, the
migration would leave the column and the table absent, and
`test_startup_migration_applies_the_run_history_schema_to_a_pre_run_history_db` would fail on
`assert "current_run_id" in _list_columns(db)`.
"""

from __future__ import annotations

import logging

import duckdb
import pytest
from fastapi.testclient import TestClient

import app.ingest.contract as contract_mod
from app.api import deps
from app.api.main import create_app
from app.api.routers import lists as lists_mod
from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig, VizWorkerConfig
from app.results import schema as result_schema
from app.results import startup as results_startup

pytestmark = pytest.mark.register

YEARS = [2021, 2022]
LEGACY_LIST_ID = "synthetic-list-id-fixture"


def _make_legacy_db(path: str, *, pre_v41: bool = False) -> None:
    """A deployed display DB as it stood before the run-history columns (and optionally before the run-timing columns).

    `init_db` lays down the historical tables (every table such a DB already had); the later additions
    are then dropped, so the DB has exactly the shape the migration must widen. `IF EXISTS` keeps this fixture valid
    even if those additions are never created.
    """
    con = duckdb.connect(path)
    try:
        result_schema.init_db(con, YEARS)
        con.execute("ALTER TABLE lists DROP COLUMN IF EXISTS current_run_id")
        con.execute("DROP TABLE IF EXISTS list_run_history")
        if pre_v41:
            con.execute("ALTER TABLE lists DROP COLUMN IF EXISTS run_started_at")
            con.execute("ALTER TABLE lists DROP COLUMN IF EXISTS run_finished_at")
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, status, computed, total) "
            "VALUES (?, 'Legacy fixture', 1, 'COMPLETE', 1, 1)",
            [LEGACY_LIST_ID],
        )
        con.execute(
            "INSERT INTO post2020_results (list_id, location_id, load_order, name, status, geometry_geojson) "
            "VALUES (?, 1, 0, 'Plot 1', 'ok', NULL)",
            [LEGACY_LIST_ID],
        )
    finally:
        con.close()


def _list_columns(path: str) -> list[str]:
    con = duckdb.connect(path, read_only=True)
    try:
        return [r[0] for r in con.execute("DESCRIBE lists").fetchall()]
    finally:
        con.close()


def _tables(path: str) -> list[str]:
    con = duckdb.connect(path, read_only=True)
    try:
        return [r[0] for r in con.execute("SHOW TABLES").fetchall()]
    finally:
        con.close()


def _legacy_row(path: str) -> tuple:
    con = duckdb.connect(path, read_only=True)
    try:
        return con.execute(
            "SELECT list_id, name, location_count, status, computed, total, current_run_id "
            "FROM lists WHERE list_id = ?",
            [LEGACY_LIST_ID],
        ).fetchone()
    finally:
        con.close()


def _migrate(db: str) -> str:
    return results_startup.migrate_display_db(db, retry_s=2.0, years=YEARS)


def _config(db_path: str) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(root="/tmp/none", uris={}, download_poll_interval_s=0),
        output=OutputConfig(duckdb_path=db_path),
        ingest=IngestConfig(
            upload_enabled=True,
            async_upload=AsyncUploadConfig(enabled=False, job_sweep_interval_s=0),
        ),
        # the migration path under test is the ONLY startup path that opens the display DB
        viz_worker=VizWorkerConfig(enabled=False, poll_interval_s=0, reclaim_on_startup=False),
    )


def _client_for(db_path: str, monkeypatch) -> TestClient:
    cfg = _config(db_path)
    cache_clear = getattr(deps.get_config, "cache_clear", None)
    if callable(cache_clear):
        cache_clear()
    orig_deps_get_config = deps.get_config
    orig_lists_get_config = lists_mod.get_config
    monkeypatch.setattr(deps, "get_config", lambda: cfg)
    monkeypatch.setattr(lists_mod, "get_config", lambda: cfg)

    app = create_app()
    app.dependency_overrides[orig_deps_get_config] = lambda: cfg
    app.dependency_overrides[orig_lists_get_config] = lambda: cfg
    return TestClient(app)


def test_startup_migration_applies_the_run_history_schema_to_a_pre_run_history_db(tmp_path, caplog):
    """migrated: an older DB gains `current_run_id` and `list_run_history`, and the legacy row survives."""
    db = str(tmp_path / "pre_v42.duckdb")
    _make_legacy_db(db)
    assert "current_run_id" not in _list_columns(db)
    assert "list_run_history" not in _tables(db)

    caplog.set_level(logging.INFO, logger="app.results.startup")
    outcome = _migrate(db)

    assert outcome == "migrated"
    assert "outcome=migrated" in caplog.text
    assert "current_run_id" in _list_columns(db)
    assert "list_run_history" in _tables(db)
    # the legacy row survives; no run id is fabricated for a list recorded before the column existed
    assert _legacy_row(db) == (LEGACY_LIST_ID, "Legacy fixture", 1, "COMPLETE", 1, 1, None)


def test_startup_migration_is_idempotent_and_preserves_data(tmp_path, caplog):
    """A second migration reports `migrated`, changes nothing, and the legacy row is byte-identical."""
    db = str(tmp_path / "pre_v42.duckdb")
    _make_legacy_db(db)

    caplog.set_level(logging.INFO, logger="app.results.startup")
    assert _migrate(db) == "migrated"
    after_first = (_list_columns(db), _tables(db), _legacy_row(db))

    assert _migrate(db) == "migrated"
    assert (_list_columns(db), _tables(db), _legacy_row(db)) == after_first


def test_startup_migration_applies_the_run_history_schema_to_an_older_legacy_db(tmp_path):
    """An older DB (also missing run_started_at/run_finished_at) gains all four columns and the table."""
    db = str(tmp_path / "pre_v41.duckdb")
    _make_legacy_db(db, pre_v41=True)
    cols = _list_columns(db)
    assert "run_started_at" not in cols and "run_finished_at" not in cols
    assert "current_run_id" not in cols
    assert "list_run_history" not in _tables(db)

    assert _migrate(db) == "migrated"

    cols = _list_columns(db)
    for column in ("run_started_at", "run_finished_at", "current_run_id"):
        assert column in cols, column
    assert "list_run_history" in _tables(db)
    assert _legacy_row(db) == (LEGACY_LIST_ID, "Legacy fixture", 1, "COMPLETE", 1, 1, None)


def test_migrated_db_serves_lists_and_starts_a_rerun_in_place(tmp_path, monkeypatch):
    """The run-history read path (GET /api/lists) and the in-place start path both work on the migrated DB."""
    db = str(tmp_path / "pre_v42.duckdb")
    _make_legacy_db(db)

    # the real startup lifespan runs the real migration; the rerun worker is a no-op (the start path is what the
    # `current_run_id` migration must not break — nothing is analysed, nothing is billed).
    monkeypatch.setattr(contract_mod, "run_rerun_job", lambda *a, **k: None)

    client = _client_for(db, monkeypatch)
    with client:
        r = client.get("/api/lists")
        assert r.status_code == 200, r.text
        row = next(x for x in r.json() if x["list_id"] == LEGACY_LIST_ID)
        assert row["name"] == "Legacy fixture"
        assert row["update_in_progress"] is None

        started = client.post(f"/api/lists/{LEGACY_LIST_ID}/rerun",
                              json={"acknowledge_cost": False, "mode": "in_place"})
        assert started.status_code == 202, started.text
        body = started.json()
        # in place: the SAME list id is accepted (a copy would return a different id)
        assert body["list_id"] == LEGACY_LIST_ID
        assert body["job_id"]

    assert "current_run_id" in _list_columns(db)
    assert "list_run_history" in _tables(db)
