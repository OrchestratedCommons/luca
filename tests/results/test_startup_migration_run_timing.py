# SPDX-License-Identifier: Apache-2.0

"""The display DB is migrated at API startup.

The read path selects `lists.run_started_at` / `run_finished_at`, so a deploy onto an existing display DB
without those columns must be migrated at startup rather than answering `GET /api/lists` with a BinderException 500.
This suite builds a legacy display DB (a `lists` table without the `run_*` columns and one legacy row) and starts
the app through `TestClient` as a context manager, so the real lifespan runs the real startup migration.

Outcomes are asserted by name through the `app.results.startup` log line: migrated / skipped_absent / skipped_busy /
failed.
"""

from __future__ import annotations

import logging
import os

import duckdb
import pytest
from fastapi.testclient import TestClient

from app.api import deps
from app.api.main import create_app
from app.api.routers import lists as lists_mod
from app.config import AppConfig, AsyncUploadConfig, DatasetConfig, IngestConfig, OutputConfig, VizWorkerConfig

pytestmark = pytest.mark.register

LEGACY_LIST_ID = "synthetic-list-id-fixture"

# The legacy `lists` DDL: exactly the production columns, without run_started_at / run_finished_at.
LEGACY_LISTS_DDL = """
CREATE TABLE IF NOT EXISTS lists (
    list_id         TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    location_count  INTEGER NOT NULL DEFAULT 0,
    commodity       TEXT,
    analyses        TEXT[],
    last_run        TIMESTAMP,
    created_at      TIMESTAMP DEFAULT now(),
    processed_date  TEXT,
    dataset_version TEXT,
    status          TEXT DEFAULT 'INCOMPLETE',
    computed        INTEGER,
    total           INTEGER
);
"""


def _make_pre_v41_db(path: str) -> None:
    con = duckdb.connect(path)
    con.execute(LEGACY_LISTS_DDL)
    con.execute(
        "INSERT INTO lists (list_id, name, location_count, status, computed, total) "
        "VALUES (?, 'Legacy fixture', 1, 'COMPLETE', 1, 1)",
        [LEGACY_LIST_ID],
    )
    con.close()


def _config(db_path: str) -> AppConfig:
    return AppConfig(
        # viz_worker/download worker OFF so the ONLY startup path that could open the display DB is the migration
        # under test (the real app also opens it from the viz-drain reclaim; this suite is about the migration path).
        datasets=DatasetConfig(root="/tmp/none", uris={}, download_poll_interval_s=0),
        output=OutputConfig(duckdb_path=db_path),
        ingest=IngestConfig(
            upload_enabled=True,
            async_upload=AsyncUploadConfig(enabled=False, job_sweep_interval_s=0),
        ),
        viz_worker=VizWorkerConfig(enabled=False, poll_interval_s=0, reclaim_on_startup=False),
    )


def _client_for(db_path: str, monkeypatch):
    """A TestClient whose lifespan reads `cfg`."""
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
    return TestClient(app), cfg


def _list_columns(path: str) -> list[str]:
    con = duckdb.connect(path, read_only=True)
    try:
        return [r[0] for r in con.execute("DESCRIBE lists").fetchall()]
    finally:
        con.close()


def _legacy_row(path: str) -> tuple:
    con = duckdb.connect(path, read_only=True)
    try:
        return con.execute("SELECT * FROM lists WHERE list_id = ?", [LEGACY_LIST_ID]).fetchone()
    finally:
        con.close()


def test_startup_migration_migrates_a_legacy_db_and_lists_reads_200(tmp_path, monkeypatch, caplog):
    """migrated: the legacy DB is widened, `GET /api/lists` is 200, and the legacy row's run instants stay null."""
    db = str(tmp_path / "legacy.duckdb")
    _make_pre_v41_db(db)
    assert "run_started_at" not in _list_columns(db)

    caplog.set_level(logging.INFO, logger="app.results.startup")
    client, _cfg = _client_for(db, monkeypatch)
    with client:
        r = client.get("/api/lists")
        assert r.status_code == 200, r.text
        row = next(x for x in r.json() if x["list_id"] == LEGACY_LIST_ID)
        # no fabricated time: the legacy row carries null for both instants
        assert row["run_started_at"] is None
        assert row["run_finished_at"] is None

    assert "run_started_at" in _list_columns(db)
    assert "run_finished_at" in _list_columns(db)
    assert "outcome=migrated" in caplog.text


def test_startup_migration_second_start_changes_nothing(tmp_path, monkeypatch):
    """A second start is a no-op: the columns and the legacy row are byte-identical."""
    db = str(tmp_path / "legacy.duckdb")
    _make_pre_v41_db(db)

    client, _cfg = _client_for(db, monkeypatch)
    with client:
        assert client.get("/api/lists").status_code == 200
    after_first = (_list_columns(db), _legacy_row(db))

    client2, _cfg2 = _client_for(db, monkeypatch)
    with client2:
        assert client2.get("/api/lists").status_code == 200
    after_second = (_list_columns(db), _legacy_row(db))

    assert after_second == after_first


def test_startup_migration_skipped_absent_creates_no_file(tmp_path, monkeypatch, caplog):
    """skipped_absent: no display DB file, and startup creates none."""
    db = str(tmp_path / "absent.duckdb")
    assert not os.path.exists(db)

    caplog.set_level(logging.INFO, logger="app.results.startup")
    client, _cfg = _client_for(db, monkeypatch)
    with client:
        pass

    assert not os.path.exists(db)
    assert "outcome=skipped_absent" in caplog.text


def test_startup_migration_skipped_busy_on_a_holder_clash(tmp_path, monkeypatch, caplog):
    """skipped_busy: a holder clash is named and startup continues."""
    db = str(tmp_path / "busy.duckdb")
    _make_pre_v41_db(db)

    class _BusyDB:
        @staticmethod
        def connect(path, *, retry_s, read_only=False):
            raise duckdb.IOException("IO Error: Could not set lock on file: busy")

        @staticmethod
        def is_config_clash(exc):
            return True

    from app.results import startup as results_startup

    monkeypatch.setattr(results_startup, "dbconnect", _BusyDB)

    caplog.set_level(logging.INFO, logger="app.results.startup")
    client, _cfg = _client_for(db, monkeypatch)
    with client:
        pass

    assert "outcome=skipped_busy" in caplog.text


def test_startup_migration_failed_logs_the_exception_type_and_continues(tmp_path, monkeypatch, caplog):
    """failed: any other exception is logged by type and startup completes."""
    db = str(tmp_path / "broken.duckdb")
    _make_pre_v41_db(db)

    class _BrokenDB:
        @staticmethod
        def connect(path, *, retry_s, read_only=False):
            raise RuntimeError("migration exploded")

        @staticmethod
        def is_config_clash(exc):
            return False

    from app.results import startup as results_startup

    monkeypatch.setattr(results_startup, "dbconnect", _BrokenDB)

    caplog.set_level(logging.WARNING, logger="app.results.startup")
    client, _cfg = _client_for(db, monkeypatch)
    with client:
        # startup completed: the app answers on a route that does not touch the un-migrated columns
        assert client.get("/api/health").status_code == 200

    assert "outcome=failed" in caplog.text
    assert "exc_type=RuntimeError" in caplog.text
