# SPDX-License-Identifier: Apache-2.0
"""Schema import safety, the transactional legacy backfill, and the recorded schema version."""
import os
import subprocess
import sys
from pathlib import Path

import duckdb
import pytest

import app
from app.results import schema
from app.results.schema import SCHEMA_VERSION, get_schema_version, init_db

pytestmark = pytest.mark.register

YEARS = [2021]
MARKER = "legacy_status_backfill_v1"


def test_import_without_config_in_cwd_does_not_raise(tmp_path):
    tree_root = str(Path(app.__file__).resolve().parents[1])
    env = dict(os.environ, PYTHONPATH=tree_root, PYTHONDONTWRITEBYTECODE="1")
    proc = subprocess.run(
        [sys.executable, "-c", "import app.results.schema"],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 0, proc.stderr[-500:]


def _marker(conn):
    try:
        row = conn.execute(
            "SELECT value FROM _results_schema_meta WHERE key = ?", [MARKER]
        ).fetchone()
    except duckdb.CatalogException:
        return None
    return row[0] if row else None


def _legacy_db():
    """A DB whose status defaults predate the fail-closed flip, holding one row the
    backfill must change (an 'ok' row that carries an error)."""
    conn = duckdb.connect(":memory:")
    init_db(conn, YEARS)
    for view in ("v_post2020_display", "v_alerts_display"):
        conn.execute(f"DROP VIEW IF EXISTS {view}")
    conn.execute("ALTER TABLE lists ALTER COLUMN status SET DEFAULT 'COMPLETE'")
    conn.execute("ALTER TABLE alerts_results ALTER COLUMN status SET DEFAULT 'ok'")
    conn.execute("ALTER TABLE post2020_results ALTER COLUMN status SET DEFAULT 'ok'")
    schema._meta_ddl(conn)
    conn.execute("DELETE FROM _results_schema_meta")
    conn.execute("INSERT INTO lists (list_id, name) VALUES ('L', 'legacy')")
    conn.execute(
        "INSERT INTO post2020_results (list_id, location_id, load_order, name, status, error) "
        "VALUES ('L', 1, 1, 'a', 'ok', 'boom')"
    )
    return conn


class _FailingConn:
    """Delegates to a real connection but fails the first statement matching `needle`."""

    def __init__(self, conn, needle):
        self._conn = conn
        self._needle = needle

    def execute(self, query, params=None):
        if self._needle in " ".join(str(query).split()):
            raise duckdb.Error("injected failure")
        if params is None:
            return self._conn.execute(query)
        return self._conn.execute(query, params)


def _post_status(conn):
    return conn.execute(
        "SELECT status FROM post2020_results WHERE list_id = 'L' AND location_id = 1"
    ).fetchone()[0]


def test_legacy_backfill_success_marks_done():
    conn = _legacy_db()
    init_db(conn, YEARS)
    assert _post_status(conn) == "error"
    assert _marker(conn) == "done"
    assert conn.execute("SELECT status FROM lists WHERE list_id = 'L'").fetchone()[0] == "COMPLETE"


def test_failing_backfill_step_rolls_back_and_leaves_marker_unset(caplog):
    conn = _legacy_db()
    failing = _FailingConn(conn, "UPDATE lists AS l SET status = 'INCOMPLETE'")
    with caplog.at_level("WARNING", logger=schema.__name__):
        init_db(failing, YEARS)
    # The earlier post2020 step ran inside the transaction and is undone.
    assert _post_status(conn) == "ok"
    assert _marker(conn) is None
    warned = [r for r in caplog.records if "backfill failed" in r.getMessage()]
    assert warned and warned[0].exc_info is not None

    # The next start retries and completes.
    init_db(conn, YEARS)
    assert _post_status(conn) == "error"
    assert _marker(conn) == "done"


def test_init_db_raises_when_altering_an_existing_table_fails():
    conn = duckdb.connect(":memory:")
    init_db(conn, YEARS)
    failing = _FailingConn(conn, "ALTER TABLE lists ADD COLUMN")
    with pytest.raises(duckdb.Error, match="injected failure"):
        init_db(failing, YEARS)


_WIDENED_COLUMNS = [
    ("lists", "processed_date"),
    ("lists", "dataset_version"),
    ("lists", "status"),
    ("lists", "computed"),
    ("lists", "total"),
    ("lists", "run_started_at"),
    ("lists", "run_finished_at"),
    ("lists", "current_run_id"),
    ("lists", "ef_analysis_date"),
    ("lists", "ef_dataset_version"),
    ("alerts_results", "window_end"),
    ("alerts_results", "window_end_mode"),
    ("alerts_results", "area_ha_target"),
    ("alerts_results", "area_deviation"),
    ("ef_results", "commodity"),
    ("ef_results", "commodity_code"),
    ("viz_status", "viz_contract"),
    ("viz_status", "version_date"),
    ("post2020_results", "annotation"),
    ("post2020_results", "area_ha_target"),
    ("post2020_results", "area_deviation"),
    ("post2020_results", "sbtn_loss_2021"),
    ("post2020_results", "jrc_loss_2021"),
]


def _has_column(conn, table, column):
    return conn.execute(
        "SELECT 1 FROM information_schema.columns WHERE table_name = ? AND column_name = ?",
        [table, column],
    ).fetchone() is not None


def test_init_db_widens_each_missing_column_and_runs_twice_on_fresh_db():
    fresh = duckdb.connect(":memory:")
    init_db(fresh, YEARS)
    init_db(fresh, YEARS)
    for table, column in _WIDENED_COLUMNS:
        assert _has_column(fresh, table, column), (table, column)

    for table, column in _WIDENED_COLUMNS:
        conn = duckdb.connect(":memory:")
        init_db(conn, YEARS)
        conn.execute("DROP VIEW IF EXISTS v_post2020_display")
        conn.execute("DROP VIEW IF EXISTS v_alerts_display")
        conn.execute(f"ALTER TABLE {table} DROP COLUMN {column}")
        assert not _has_column(conn, table, column), (table, column)
        init_db(conn, YEARS)
        assert _has_column(conn, table, column), (table, column)


def test_fresh_db_records_schema_version():
    conn = duckdb.connect(":memory:")
    init_db(conn, YEARS)
    assert get_schema_version(conn) == SCHEMA_VERSION
    assert isinstance(SCHEMA_VERSION, int) and SCHEMA_VERSION >= 1
    init_db(conn, YEARS)
    assert get_schema_version(conn) == SCHEMA_VERSION


def test_schema_version_reads_zero_when_predating_and_never_lowers():
    bare = duckdb.connect(":memory:")
    assert get_schema_version(bare) == 0  # no meta table at all
    bare.execute("CREATE TABLE _results_schema_meta (key TEXT PRIMARY KEY, value TEXT, updated_at TIMESTAMP)")
    assert get_schema_version(bare) == 0  # meta table, no version row

    conn = duckdb.connect(":memory:")
    init_db(conn, YEARS)
    conn.execute("UPDATE _results_schema_meta SET value = '99' WHERE key = 'schema_version'")
    init_db(conn, YEARS)
    assert get_schema_version(conn) == 99


PRE_EF_SCHEMA_VERSION = 1  # ef tables ship at version 2


def _ef_state(conn):
    tables = {r[0] for r in conn.execute("SELECT table_name FROM information_schema.tables").fetchall()}
    cols = {r[0] for r in conn.execute(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'lists'").fetchall()}
    return (tables & {"ef_results", "ef_loss_year_bins", "ef_yield"},
            cols & {"ef_analysis_date", "ef_dataset_version"})


def test_previous_version_db_migrates_to_current_with_ef_tables_and_is_idempotent():
    conn = duckdb.connect(":memory:")
    init_db(conn, YEARS)
    assert SCHEMA_VERSION > PRE_EF_SCHEMA_VERSION
    # Reduce to the pre-ef shape: exactly the version-2 additions removed, the marker back at 1.
    for table in ("ef_results", "ef_loss_year_bins", "ef_yield"):
        conn.execute(f"DROP TABLE {table}")
    for col in ("ef_analysis_date", "ef_dataset_version"):
        conn.execute(f"ALTER TABLE lists DROP COLUMN {col}")
    conn.execute("UPDATE _results_schema_meta SET value = ? WHERE key = 'schema_version'",
                 [str(PRE_EF_SCHEMA_VERSION)])
    assert _ef_state(conn) == (set(), set())
    assert get_schema_version(conn) == PRE_EF_SCHEMA_VERSION

    init_db(conn, YEARS)
    assert get_schema_version(conn) == SCHEMA_VERSION
    assert _ef_state(conn) == ({"ef_results", "ef_loss_year_bins", "ef_yield"},
                               {"ef_analysis_date", "ef_dataset_version"})

    init_db(conn, YEARS)
    assert get_schema_version(conn) == SCHEMA_VERSION
    assert _ef_state(conn) == ({"ef_results", "ef_loss_year_bins", "ef_yield"},
                               {"ef_analysis_date", "ef_dataset_version"})


def test_newer_recorded_version_is_not_lowered_by_current_build():
    conn = duckdb.connect(":memory:")
    init_db(conn, YEARS)
    conn.execute("UPDATE _results_schema_meta SET value = ? WHERE key = 'schema_version'", [str(SCHEMA_VERSION + 5)])
    init_db(conn, YEARS)
    assert get_schema_version(conn) == SCHEMA_VERSION + 5
