# SPDX-License-Identifier: Apache-2.0
import duckdb
import pytest
from click.testing import CliRunner

from app import cli as cli_module
from app.results import export
from app.results.integrity import COMPLETE, FAILED, NOT_COMPUTED, ExportBlocked, is_finished, resolve_object_state
from app.results.schema import DDL_ALERTS, DDL_LISTS, _post2020_ddl, init_db

pytestmark = pytest.mark.register


class _CountingConn:
    def __init__(self, inner):
        self.inner = inner
        self.sql: list[str] = []

    def execute(self, sql, params=None):
        normalized = " ".join(str(sql).split())
        self.sql.append(normalized)
        if params is None:
            return self.inner.execute(sql)
        return self.inner.execute(sql, params)

    def __getattr__(self, name):
        return getattr(self.inner, name)


def _mk_db(path: str, *, list_id: str = "state-src-001") -> str:
    con = duckdb.connect(path)
    try:
        init_db(con)
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses, processed_date, dataset_version) "
            "VALUES (?, 'State Source List', 1, ['post2020','alerts'], '2026-08-01', 'v1')",
            [list_id],
        )
        con.execute(
            """
            INSERT INTO post2020_results (
                list_id, location_id, load_order, name, status,
                total_area_ha, sbtn_area_ha, jrc_area_ha,
                sbtn_loss_ha, jrc_loss_ha
            ) VALUES (?, 1, 1, 'Loc 1', 'ok', 100, 60, 55, 12, 11)
            """,
            [list_id],
        )
        con.execute(
            """
            INSERT INTO alerts_results (
                list_id, location_id, load_order, name, status,
                total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
                window_start, window_end
            ) VALUES (?, 1, 1, 'Loc 1', 'ok', 100, 10, 6, 5, DATE '2026-01-01', DATE '2026-01-31')
            """,
            [list_id],
        )
    finally:
        con.close()
    return path


@pytest.mark.parametrize("viz_status", ["Requested", "Processing", "Failed", "Stale"])
def test_post2020_ok_is_invariant_to_alerts_viz_status(tmp_path, viz_status):
    db = _mk_db(str(tmp_path / f"coupling-{viz_status}.duckdb"))
    con = duckdb.connect(db)
    try:
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES ('state-src-001', 1, ?)",
            [viz_status],
        )

        state = resolve_object_state(con, "state-src-001", 1, analysis="post2020")
        assert state == COMPLETE
        assert is_finished(con, "state-src-001", 1, analysis="post2020") is True
    finally:
        con.close()


def test_post2020_error_is_failed_even_if_viz_complete(tmp_path):
    db = _mk_db(str(tmp_path / "error-evidence.duckdb"))
    con = duckdb.connect(db)
    try:
        con.execute(
            "UPDATE post2020_results SET status = 'error' WHERE list_id = 'state-src-001' AND location_id = 1"
        )
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES ('state-src-001', 1, 'Complete')"
        )

        assert resolve_object_state(con, "state-src-001", 1, analysis="post2020") == FAILED
        with pytest.raises(ExportBlocked):
            export.unified_csv_bytes(
                con,
                "state-src-001",
                "detail",
                [2021, 2022, 2023, 2024, 2025],
                loc_id=1,
            )
    finally:
        con.close()


def test_post2020_absent_row_is_not_computed_even_if_viz_complete(tmp_path):
    db = _mk_db(str(tmp_path / "absent-row.duckdb"))
    con = duckdb.connect(db)
    try:
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES ('state-src-001', 999, 'Complete')"
        )
        assert resolve_object_state(con, "state-src-001", 999, analysis="post2020") == NOT_COMPUTED
    finally:
        con.close()


def test_default_status_row_not_finished_fresh(tmp_path):
    db = str(tmp_path / "fresh-defaults.duckdb")
    con = duckdb.connect(db)
    try:
        init_db(con)

        con.execute("INSERT INTO lists (list_id, name) VALUES ('fresh-1', 'Fresh 1')")
        con.execute("INSERT INTO post2020_results (list_id, location_id) VALUES ('fresh-1', 1)")
        con.execute("INSERT INTO alerts_results (list_id, location_id) VALUES ('fresh-1', 1)")

        assert resolve_object_state(con, "fresh-1", 1, analysis="post2020") == NOT_COMPUTED
        assert resolve_object_state(con, "fresh-1", 1, analysis="alerts") == NOT_COMPUTED

        row = con.execute("SELECT status FROM lists WHERE list_id = 'fresh-1'").fetchone()
        assert row is not None
        assert row[0] != "COMPLETE"
    finally:
        con.close()


def test_create_defaults_fail_closed_without_init_alter(tmp_path):
    db = str(tmp_path / "raw-create-defaults.duckdb")
    con = duckdb.connect(db)
    try:
        con.execute(DDL_LISTS)
        con.execute(_post2020_ddl([2021, 2022, 2023, 2024, 2025]))
        con.execute(DDL_ALERTS)

        con.execute("INSERT INTO lists (list_id, name) VALUES ('raw-1', 'Raw 1')")
        con.execute("INSERT INTO post2020_results (list_id, location_id) VALUES ('raw-1', 1)")
        con.execute("INSERT INTO alerts_results (list_id, location_id) VALUES ('raw-1', 1)")

        post_status = con.execute(
            "SELECT status FROM post2020_results WHERE list_id = 'raw-1' AND location_id = 1"
        ).fetchone()[0]
        alerts_status = con.execute(
            "SELECT status FROM alerts_results WHERE list_id = 'raw-1' AND location_id = 1"
        ).fetchone()[0]
        list_status = con.execute("SELECT status FROM lists WHERE list_id = 'raw-1'").fetchone()[0]

        assert post_status == "pending"
        assert alerts_status == "pending"
        assert list_status == "INCOMPLETE"
    finally:
        con.close()


def test_backfill_demotes_only_genuinely_empty_and_is_upgrade_guarded(tmp_path):
    db = str(tmp_path / "migrate-defaults.duckdb")
    con = duckdb.connect(db)
    try:
        old_lists = DDL_LISTS.replace("DEFAULT 'INCOMPLETE'", "DEFAULT 'COMPLETE'")
        old_post2020 = _post2020_ddl([2021, 2022, 2023, 2024, 2025]).replace(
            "DEFAULT 'pending'", "DEFAULT 'ok'"
        )
        old_alerts = DDL_ALERTS.replace("DEFAULT 'pending'", "DEFAULT 'ok'")

        con.execute(old_lists)
        con.execute(old_post2020)
        con.execute(old_alerts)

        for list_id in ("legacy-complete", "legacy-empty", "legacy-null-computed"):
            con.execute("INSERT INTO lists (list_id, name) VALUES (?, ?)", [list_id, list_id])

        # Served-computed rows stay complete.
        con.execute(
            "INSERT INTO post2020_results (list_id, location_id, total_area_ha, sbtn_area_ha, jrc_area_ha, sbtn_loss_ha, jrc_loss_ha) "
            "VALUES ('legacy-complete', 1, 100, 60, 55, 12, 11)"
        )
        con.execute(
            "INSERT INTO alerts_results (list_id, location_id, total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha, window_start, window_end) "
            "VALUES ('legacy-complete', 1, 100, 3, 2, 1, DATE '2026-01-01', DATE '2026-01-31')"
        )

        # Genuine default-only row -> must demote.
        con.execute("INSERT INTO post2020_results (list_id, location_id) VALUES ('legacy-empty', 1)")
        con.execute("INSERT INTO alerts_results (list_id, location_id) VALUES ('legacy-empty', 1)")

        # A legitimate computed row with all-NULL metrics but identity/load-order markers stays ok.
        con.execute(
            "INSERT INTO post2020_results (list_id, location_id, load_order, name) VALUES ('legacy-null-computed', 1, 1, 'Loc 1')"
        )
        con.execute(
            "INSERT INTO alerts_results (list_id, location_id, load_order, name) VALUES ('legacy-null-computed', 1, 1, 'Loc 1')"
        )

        init_db(con)

        assert resolve_object_state(con, "legacy-complete", 1, analysis="post2020") == COMPLETE
        assert resolve_object_state(con, "legacy-empty", 1, analysis="post2020") == NOT_COMPUTED
        assert resolve_object_state(con, "legacy-null-computed", 1, analysis="post2020") == COMPLETE

        status_empty = con.execute(
            "SELECT status FROM post2020_results WHERE list_id = 'legacy-empty' AND location_id = 1"
        ).fetchone()[0]
        status_null_computed = con.execute(
            "SELECT status FROM post2020_results WHERE list_id = 'legacy-null-computed' AND location_id = 1"
        ).fetchone()[0]
        list_empty = con.execute("SELECT status FROM lists WHERE list_id = 'legacy-empty'").fetchone()[0]
        list_null_computed = con.execute(
            "SELECT status FROM lists WHERE list_id = 'legacy-null-computed'"
        ).fetchone()[0]

        assert status_empty == "pending"
        assert status_null_computed == "ok"
        assert list_empty == "INCOMPLETE"
        assert list_null_computed == "COMPLETE"

        # Upgrade guard: do not re-run demotion logic on every init_db call.
        con.execute(
            "UPDATE post2020_results SET status = 'ok' WHERE list_id = 'legacy-empty' AND location_id = 1"
        )
        con.execute(
            "UPDATE alerts_results SET status = 'ok' WHERE list_id = 'legacy-empty' AND location_id = 1"
        )
        con.execute("UPDATE lists SET status = 'COMPLETE' WHERE list_id = 'legacy-empty'")

        init_db(con)

        status_empty_after_second_init = con.execute(
            "SELECT status FROM post2020_results WHERE list_id = 'legacy-empty' AND location_id = 1"
        ).fetchone()[0]
        list_empty_after_second_init = con.execute(
            "SELECT status FROM lists WHERE list_id = 'legacy-empty'"
        ).fetchone()[0]

        assert status_empty_after_second_init == "ok"
        assert list_empty_after_second_init == "COMPLETE"
    finally:
        con.close()


def test_batch_resolver_query_count_is_constant_for_whole_list_export(tmp_path):
    db = str(tmp_path / "batch-resolver.duckdb")
    con = duckdb.connect(db)
    try:
        init_db(con)
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses, processed_date, dataset_version) "
            "VALUES ('batch-001', 'Batch List', 25, ['post2020','alerts'], '2026-08-01', 'v1')"
        )
        for loc_id in range(1, 26):
            con.execute(
                "INSERT INTO post2020_results (list_id, location_id, load_order, name, status, total_area_ha, sbtn_area_ha, jrc_area_ha, sbtn_loss_ha, jrc_loss_ha) "
                "VALUES ('batch-001', ?, ?, ?, 'ok', 100, 60, 55, 12, 11)",
                [loc_id, loc_id, f"Loc {loc_id}"],
            )

        proxy = _CountingConn(con)
        export.build_post2020_csv(proxy, "batch-001", [2021, 2022, 2023, 2024, 2025])

        point_queries = [
            s for s in proxy.sql
            if "FROM viz_status WHERE list_id = ? AND location_id = ?" in s
            or "FROM post2020_results WHERE list_id = ? AND location_id = ?" in s
        ]
        assert point_queries == []

        batch_status_queries = [
            s for s in proxy.sql
            if "SELECT location_id, status FROM post2020_results WHERE list_id = ? AND location_id >= 0" in s
        ]
        assert len(batch_status_queries) == 1
    finally:
        con.close()


def test_cli_programming_error_not_masked(demo_db, monkeypatch):
    def _boom(*args, **kwargs):
        raise AttributeError("programming-boom")

    monkeypatch.setattr(cli_module.export, "unified_csv_bytes", _boom)

    runner = CliRunner()
    result = runner.invoke(
        cli_module.cli,
        ["export", "demo-001", "--db", demo_db, "--analysis", "post2020"],
        catch_exceptions=True,
    )

    assert isinstance(result.exception, AttributeError)


def test_cli_start_end_validation_remains_user_facing(demo_db):
    runner = CliRunner()
    result = runner.invoke(
        cli_module.cli,
        ["export", "demo-001", "--db", demo_db, "--analysis", "alerts", "--start", "2026-01-01"],
        catch_exceptions=True,
    )

    assert result.exit_code != 0
    assert "start/end must be provided together" in result.output
