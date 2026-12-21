# SPDX-License-Identifier: Apache-2.0
import duckdb
from click.testing import CliRunner
from fastapi import HTTPException

from app.cli import cli
from app.results import queries as results_queries
from app.results import attribution


def test_app_export_stdout(demo_db):
    runner = CliRunner()
    result = runner.invoke(cli, [
        "export", "demo-001",
        "--db", demo_db,
        "--analysis", "post2020"
    ])
    assert result.exit_code == 0, f"CLI export failed: {result.output}"
    # stdout bytes begin with BOM
    assert result.stdout_bytes.startswith(b"\xef\xbb\xbf")
    assert b"location_id,location_name" in result.stdout_bytes


def test_app_export_alerts_stdout(demo_db):
    runner = CliRunner()
    result = runner.invoke(cli, [
        "export", "demo-001",
        "--db", demo_db,
        "--analysis", "alerts"
    ])
    assert result.exit_code == 0, f"CLI alerts export failed: {result.output}"
    assert result.stdout_bytes.startswith(b"\xef\xbb\xbf")
    assert b"alert_area_ha" in result.stdout_bytes


def test_app_export_detail_blocked_when_location_unfinished(demo_db):
    con = duckdb.connect(demo_db)
    try:
        con.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES ('demo-001', 1, 'Requested')"
        )
    finally:
        con.close()

    runner = CliRunner()
    result = runner.invoke(cli, [
        "export", "demo-001",
        "--db", demo_db,
        "--analysis", "detail",
        "--location-id", "1"
    ])
    assert result.exit_code != 0
    assert "export_blocked" in result.output
    assert "narrow_to_complete" in result.output


def test_app_export_missing_list(demo_db):
    runner = CliRunner()
    result = runner.invoke(cli, [
        "export", "nonexistent",
        "--db", demo_db,
        "--analysis", "post2020"
    ])
    assert result.exit_code != 0
    assert "not found" in result.output


def test_app_export_detail_requires_location_id(demo_db):
    runner = CliRunner()
    result = runner.invoke(cli, [
        "export", "demo-001",
        "--db", demo_db,
        "--analysis", "detail"
    ])
    assert result.exit_code != 0
    assert "--location-id is required" in result.output


def test_cli_translates_list_not_found_from_export_builder(monkeypatch, demo_db):
    real_get = results_queries.get_list_meta
    calls = {"n": 0}

    def _flaky_get(conn, list_id):
        calls["n"] += 1
        if calls["n"] == 1:
            return real_get(conn, list_id)
        return None

    monkeypatch.setattr(results_queries, "get_list_meta", _flaky_get)

    runner = CliRunner()
    result = runner.invoke(cli, [
        "export", "demo-001",
        "--db", demo_db,
        "--analysis", "post2020",
    ])

    assert result.exit_code != 0
    assert f"List 'demo-001' not found in {demo_db}" in result.output
    assert "ListNotFound" not in result.output


def test_app_export_detail_stdout(demo_db):
    runner = CliRunner()
    result = runner.invoke(cli, [
        "export", "demo-001",
        "--db", demo_db,
        "--analysis", "detail",
        "--location-id", "1"
    ])
    assert result.exit_code == 0
    assert result.stdout_bytes.startswith(b"\xef\xbb\xbf")
    assert b"annotation" in result.stdout_bytes


def test_app_export_alerts_window_unavailable_click_error(demo_db):
    con = duckdb.connect(demo_db)
    try:
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses, last_run) "
            "VALUES ('no-alerts-001', 'No Alerts', 1, ['alerts'], now())"
        )
    finally:
        con.close()

    runner = CliRunner()
    result = runner.invoke(cli, [
        "export", "no-alerts-001",
        "--db", demo_db,
        "--analysis", "alerts",
        "--start", "2026-02-01",
        "--end", "2026-02-28",
    ])

    assert "Error: alerts window unavailable for this list" in result.output
    assert not isinstance(result.exception, HTTPException)
    assert result.exit_code == 1


def test_app_export_alerts_invalid_date_click_error(demo_db):
    runner = CliRunner()
    result = runner.invoke(cli, [
        "export", "demo-001",
        "--db", demo_db,
        "--analysis", "alerts",
        "--start", "not-a-date",
        "--end", "2026-02-28",
    ])

    assert "Error: start/end must be ISO YYYY-MM-DD" in result.output
    assert not isinstance(result.exception, HTTPException)
    assert result.exit_code == 1


def test_app_export_alerts_out_of_bounds_click_error(demo_db):
    import duckdb
    from app.config import load_config
    from app.results import window as results_window

    conn = duckdb.connect(demo_db, read_only=True)
    try:
        _floor, stamp, _source = results_window.resolve_list_window(conn, load_config(), "demo-001")
    finally:
        conn.close()

    runner = CliRunner()
    result = runner.invoke(cli, [
        "export", "demo-001",
        "--db", demo_db,
        "--analysis", "alerts",
        "--start", "2025-12-31",
        "--end", stamp,
    ])

    assert (
        f"Error: window out of bounds: floor=2026-01-01 "
        f"start=2025-12-31 end={stamp} stamp={stamp}"
    ) in result.output
    assert not isinstance(result.exception, HTTPException)
    assert result.exit_code == 1


def test_app_export_detail_scoped_window_is_live(demo_db):
    runner = CliRunner()

    base = runner.invoke(cli, [
        "export", "demo-001",
        "--db", demo_db,
        "--analysis", "detail",
        "--location-id", "1",
    ])
    scoped = runner.invoke(cli, [
        "export", "demo-001",
        "--db", demo_db,
        "--analysis", "detail",
        "--location-id", "1",
        "--start", "2026-02-01",
        "--end", "2026-05-31",
    ])

    assert base.exit_code == 0
    assert scoped.exit_code == 0
    assert base.stdout_bytes != scoped.stdout_bytes

    base_csv = attribution.strip_csv_block(base.stdout_bytes.decode("utf-8-sig"))
    scoped_csv = attribution.strip_csv_block(scoped.stdout_bytes.decode("utf-8-sig"))
    base_header, base_row = base_csv.split("\r\n")[:2]
    scoped_header, scoped_row = scoped_csv.split("\r\n")[:2]
    assert base_header == scoped_header

    # Detail threading is scoped: window caption changes with start/end.
    assert "2026-02-01" in scoped_row
    assert "2026-05-31" in scoped_row


def test_app_export_detail_window_unavailable_click_error(demo_db):
    con = duckdb.connect(demo_db)
    try:
        con.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses, last_run) "
            "VALUES ('detail-no-alerts', 'Detail No Alerts', 1, ['post2020'], now())"
        )
    finally:
        con.close()

    runner = CliRunner()
    result = runner.invoke(cli, [
        "export", "detail-no-alerts",
        "--db", demo_db,
        "--analysis", "detail",
        "--location-id", "1",
        "--start", "2026-02-01",
        "--end", "2026-02-28",
    ])

    assert "Error: alerts window unavailable for this list" in result.output
    assert result.exit_code == 1


def test_cli_run_stores_the_coverage_date_and_the_csv_prints_and_accepts_it(tmp_path, monkeypatch):
    """F3: run end == stored window_end == shown stamp == CSV window_end == an accepted --end."""
    from datetime import datetime, timezone

    from app.config import AnalysisConfig, AppConfig, DatasetConfig, OutputConfig
    from app.core.models import AlertsResult, Post2020Result
    from app.results import window as results_window

    coverage = "2026-10-15"
    cfg = AppConfig(
        datasets=DatasetConfig(uris={}, declared_constants={"max_alert_day": 4306}),
        analysis=AnalysisConfig(),
    )
    out = str(tmp_path / "out.duckdb")
    cfg.output = OutputConfig(duckdb_path=out, csv_dir=str(tmp_path / "csv"))
    src = tmp_path / "locs.geojson"
    src.write_text("{}")

    class F:
        location_id = 1
        name = "Loc 1"
        geometry = None

    monkeypatch.setattr("app.cli.load_config", lambda *_a, **_k: cfg)
    monkeypatch.setattr("app.cli.read_features", lambda _f: [F()])
    monkeypatch.setattr("app.cli.open_datasets", lambda _cfg: {})
    monkeypatch.setattr(
        "app.cli.process_features",
        lambda *_a, **_k: (
            [Post2020Result(location_id=1, name="Loc 1", status="ok", total_area_ha=1.0)],
            [AlertsResult(location_id=1, name="Loc 1", status="ok", total_area_ha=1.0)],
            [],
        ),
    )
    monkeypatch.setattr("app.cli.dataset_versions", lambda _cfg: {})
    monkeypatch.setattr("app.cli.export_csv", lambda *_a, **_k: {"post2020": "p", "alerts": "a"})

    runner = CliRunner()
    run = runner.invoke(cli, ["run", str(src), "--output", out, "--list-id", "L1"])
    assert run.exit_code == 0, run.output

    con = duckdb.connect(out, read_only=True)
    try:
        stored_end, stored_mode = con.execute(
            "SELECT window_end, window_end_mode FROM alerts_results WHERE list_id = 'L1' LIMIT 1"
        ).fetchone()
        shown = results_window.resolve_window(con, cfg, "L1")
    finally:
        con.close()
    assert (str(stored_end), stored_mode) == (coverage, "open")
    assert shown.end == shown.stamp == coverage

    exported = runner.invoke(cli, ["export", "L1", "--db", out, "--analysis", "alerts"])
    assert exported.exit_code == 0, exported.output
    table = attribution.strip_csv_block(exported.stdout_bytes.decode("utf-8-sig"))
    header, row = table.split("\r\n")[:2]
    cols = header.split(",")
    assert row.split(",")[cols.index("window_end")] == coverage

    scoped = runner.invoke(cli, [
        "export", "L1", "--db", out, "--analysis", "alerts",
        "--start", "2026-01-01", "--end", coverage,
    ])
    assert scoped.exit_code == 0, scoped.output
