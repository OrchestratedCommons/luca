# SPDX-License-Identifier: Apache-2.0
"""The alerts window's default end is the data coverage date.

The coverage chain (manifest maximum, store attrs, cached publisher date) supplies the end a run
stores, shows, prints and clamps against. With no tier at all the open window ends at the run date.
`processed_date` is provenance, never the window end.
"""
from __future__ import annotations

from datetime import date, datetime, timezone

import duckdb
import pytest
from click.testing import CliRunner

from app.cli import cli
from app.config import AnalysisConfig, AppConfig, DatasetConfig, OutputConfig, resolve_alerts_window
from app.core.engine import _alert_mask
from app.core.models import AlertsResult, Post2020Result
from app.results import window
from app.results.alerts_dates import ALERTS_EPOCH, iso_from_alert_day_number
from app.results.schema import init_db
from app.results.seed import seed_synthetic

pytestmark = pytest.mark.register

LATEST_ALERT_DAY = 4300          # 2014-12-31 + 4300 days = 2026-10-09
LATEST_ALERT_DATE = "2026-10-09"
COVERAGE_DAY = 4306              # 2026-10-15
COVERAGE_DATE = "2026-10-15"
OLD_END = "2026-06-30"


def _cfg(**kwargs) -> AppConfig:
    return AppConfig(datasets=DatasetConfig(uris={}, **kwargs), analysis=AnalysisConfig())


def _db(path) -> duckdb.DuckDBPyConnection:
    conn = duckdb.connect(str(path))
    init_db(conn)
    return conn


def _insert_open_run(conn, list_id: str, *, end: str, day: int) -> None:
    conn.execute(
        """
        INSERT INTO alerts_results (
            list_id, location_id, load_order, name, status,
            total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
            window_start, window_start_mode, window_end, window_end_mode
        ) VALUES (?, 1, 1, 'Loc 1', 'ok', 10.0, 1.0, 0.5, 0.5,
                  '2026-01-01', 'auto', CAST(? AS DATE), 'open')
        """,
        [list_id, end],
    )
    conn.execute(
        """
        INSERT INTO alert_day_bins (
            list_id, location_id, day_number, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha
        ) VALUES (?, 1, ?, 1.0, 0.5, 0.5)
        """,
        [list_id, day],
    )


def _insert_old_row(conn, list_id: str) -> None:
    conn.execute(
        """
        INSERT INTO alerts_results (
            list_id, location_id, load_order, name, status,
            total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
            window_start, window_start_mode, window_end, window_end_mode
        ) VALUES (?, 1, 1, 'Loc 1', 'ok', 10.0, 1.0, 0.5, 0.5,
                  '2026-01-01', 'auto', CAST(? AS DATE), 'auto')
        """,
        [list_id, OLD_END],
    )
    conn.execute(
        """
        INSERT INTO alert_day_bins (
            list_id, location_id, day_number, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha
        ) VALUES (?, 1, ?, 1.0, 0.5, 0.5)
        """,
        [list_id, LATEST_ALERT_DAY],
    )


class _FakeFeature:
    location_id = 1
    name = "Loc 1"
    geometry = None


def _invoke_run(tmp_path, monkeypatch, cfg) -> tuple[str, duckdb.DuckDBPyConnection]:
    src = tmp_path / "locs.geojson"
    src.write_text("{}")
    out = str(tmp_path / "out.duckdb")
    cfg.output = OutputConfig(duckdb_path=out, csv_dir=str(tmp_path / "csv"))
    monkeypatch.setattr("app.cli.load_config", lambda *_a, **_k: cfg)
    monkeypatch.setattr("app.cli.read_features", lambda _f: [_FakeFeature()])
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
    result = CliRunner().invoke(cli, ["run", str(src), "--output", out, "--list-id", "L1"])
    assert result.exit_code == 0, result.output
    return out, duckdb.connect(out)


def test_declared_coverage_reaches_the_stored_end_via_the_cli_run_path(tmp_path, monkeypatch):
    """F7: the manifest max_alert_day, not the run date, is the end the CLI run stores."""
    cfg = _cfg(declared_constants={"max_alert_day": COVERAGE_DAY})
    _out, conn = _invoke_run(tmp_path, monkeypatch, cfg)
    try:
        end, mode = conn.execute(
            "SELECT window_end, window_end_mode FROM alerts_results WHERE list_id = 'L1' LIMIT 1"
        ).fetchone()
        got = window.resolve_window(conn, cfg, "L1")
    finally:
        conn.close()

    assert (str(end), mode) == (COVERAGE_DATE, "open")
    assert got.end == COVERAGE_DATE
    assert got.stamp_source == "declared"
    assert got.end_mode == "auto"                    # the reader's wire vocabulary stays 'auto'


def test_no_coverage_chain_stores_the_run_date_and_captions_config(tmp_path, monkeypatch):
    """F7 negative: an empty chain opens at the run date, and its caption is never 'declared'."""
    cfg = _cfg()
    _out, conn = _invoke_run(tmp_path, monkeypatch, cfg)
    try:
        end, mode = conn.execute(
            "SELECT window_end, window_end_mode FROM alerts_results WHERE list_id = 'L1' LIMIT 1"
        ).fetchone()
        got = window.resolve_window(conn, cfg, "L1")
    finally:
        conn.close()

    assert str(end) == datetime.now(timezone.utc).date().isoformat()
    assert mode == "open_run_date"
    assert got.stamp_source == "config"


def test_declared_coverage_caps_a_custom_range_inclusive(tmp_path):
    """F1: the last alert (2026-02-10) does not cap; the coverage date 2026-10-15 does, inclusively."""
    cfg = AnalysisConfig(alerts_start_date="2026-03-01", alerts_end_date=COVERAGE_DATE)
    w = resolve_alerts_window(cfg, derived_stamp=COVERAGE_DATE)
    assert (w["start_date"], w["end_date"], w["end_mode"]) == (
        "2026-03-01", COVERAGE_DATE, "custom")

    start_day = (date.fromisoformat(w["start_date"]) - ALERTS_EPOCH).days
    end_day = (date.fromisoformat(w["end_date"]) - ALERTS_EPOCH).days
    assert bool(_alert_mask(COVERAGE_DAY, 3, start_day, end_day)) is True

    too_late = AnalysisConfig(alerts_start_date="2026-03-01", alerts_end_date="2026-10-16")
    with pytest.raises(ValueError, match="end=2026-10-16 stamp=2026-10-15"):
        resolve_alerts_window(too_late, derived_stamp=COVERAGE_DATE)


def test_a_list_with_no_alerts_gets_the_run_date(tmp_path, monkeypatch):
    monkeypatch.setattr(window, "publisher_stamp", lambda cfg: None)
    monkeypatch.setattr(window, "_run_date_iso", lambda: "2026-12-02")
    cfg = _cfg()
    conn = _db(tmp_path / "pending.duckdb")
    try:
        got = window.resolve_list_window(conn, cfg, "no-results")
    finally:
        conn.close()

    assert (got.floor, got.stamp) == ("2026-01-01", "2026-12-02")
    assert got.source == "config_default"
    assert window.stamp_source(got.source, cfg) == "config"


def test_an_open_run_stamps_its_stored_coverage_end_not_a_later_alert_day(tmp_path):
    """The data coverage date the run stored is the end; a later alert bin does not move it."""
    cfg = _cfg(declared_constants={"max_alert_day": COVERAGE_DAY})
    conn = _db(tmp_path / "open.duckdb")
    try:
        _insert_open_run(conn, "open-list", end=COVERAGE_DATE, day=LATEST_ALERT_DAY)
        got = window.resolve_list_window(conn, cfg, "open-list")
        resolved = window.resolve_window(conn, cfg, "open-list")
    finally:
        conn.close()

    assert (got.floor, got.stamp) == ("2026-01-01", COVERAGE_DATE)
    assert got.source == "alerts_stored"
    assert window.stamp_source(got.source, cfg) == "declared"
    assert resolved.stamp_source == "declared"


def test_an_old_row_keeps_its_stored_end(tmp_path):
    cfg = _cfg()
    conn = _db(tmp_path / "stored.duckdb")
    try:
        _insert_old_row(conn, "old-list")
        got = window.resolve_list_window(conn, cfg, "old-list")
        resolved = window.resolve_window(conn, cfg, "old-list")
    finally:
        conn.close()

    assert (got.floor, got.stamp) == ("2026-01-01", OLD_END)
    assert got.source == "alerts_results"
    assert resolved.stamp_source == "config"
    assert (resolved.start, resolved.end) == ("2026-01-01", OLD_END)


def test_seed_processed_date_is_not_the_window_end(tmp_path, monkeypatch):
    """F6: a 2025-12-15 processed date never becomes the coverage end."""
    cfg = _cfg(declared_constants={"max_alert_day": COVERAGE_DAY})
    monkeypatch.setattr("app.results.seed.load_config", lambda *_a, **_k: cfg)
    db = tmp_path / "seeded.duckdb"
    seed_synthetic(str(db), list_id="seeded", n=4, processed_date="2025-12-15")
    conn = duckdb.connect(str(db))
    try:
        row = conn.execute(
            "SELECT window_end, window_end_mode, processed_date FROM alerts_results "
            "JOIN lists USING (list_id) WHERE list_id = 'seeded' LIMIT 1"
        ).fetchone()
    finally:
        conn.close()

    assert str(row[0]) == COVERAGE_DATE
    assert row[1] == "open"
    assert str(row[2]) == "2025-12-15"


def test_custom_range_counts_an_alert_on_its_inclusive_start_and_end():
    """Control: an explicitly chosen [d, d] counts an alert on d (both ends inclusive)."""
    d = LATEST_ALERT_DATE
    cfg = AnalysisConfig(alerts_start_date=d, alerts_end_date=d)
    w = resolve_alerts_window(cfg, today="2026-12-07")
    assert (w["start_date"], w["end_date"], w["end_mode"]) == (d, d, "custom")
    start_day = (date.fromisoformat(w["start_date"]) - ALERTS_EPOCH).days
    end_day = (date.fromisoformat(w["end_date"]) - ALERTS_EPOCH).days
    assert start_day == end_day == LATEST_ALERT_DAY
    assert bool(_alert_mask(LATEST_ALERT_DAY, 3, start_day, end_day)) is True
