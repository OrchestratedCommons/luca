# SPDX-License-Identifier: Apache-2.0
from datetime import date

import duckdb
import pytest
from fastapi import HTTPException

from app.config import AnalysisConfig, AppConfig, DatasetConfig
from app.results.alerts_dates import iso_from_alert_day_number
from app.results import window
from app.results.schema import init_db


def _cfg() -> AppConfig:
    return AppConfig(datasets=DatasetConfig(uris={}), analysis=AnalysisConfig())


def _db(path) -> duckdb.DuckDBPyConnection:
    conn = duckdb.connect(str(path))
    init_db(conn)
    return conn


def _insert_row(conn, list_id: str, location_id: int, end: str, mode: str) -> None:
    conn.execute(
        """
        INSERT INTO alerts_results (
            list_id, location_id, load_order, name, status,
            total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
            window_start, window_start_mode, window_end, window_end_mode
        ) VALUES (?, ?, ?, 'Loc 1', 'ok', 10.0, 1.0, 0.5, 0.5,
                  '2026-01-01', 'auto', CAST(? AS DATE), ?)
        """,
        [list_id, location_id, location_id, end, mode],
    )


def test_open_row_plus_a_stored_auto_row_is_config_and_uses_max_end(tmp_path):
    """F4: one older row means the list end is not the coverage date, even if another row is open."""
    cfg = _cfg()
    conn = _db(tmp_path / "mixed.duckdb")
    try:
        _insert_row(conn, "mixed", 1, "2026-10-15", "open")
        _insert_row(conn, "mixed", 2, "2026-06-30", "auto")
        got = window.resolve_list_window(conn, cfg, "mixed")
        resolved = window.resolve_window(conn, cfg, "mixed")
    finally:
        conn.close()

    assert (got.floor, got.stamp) == ("2026-01-01", "2026-10-15")
    assert got.source == "alerts_results"
    assert resolved.stamp_source == "config"


def test_all_open_rows_are_declared_and_use_max_end(tmp_path):
    """F4: every row open -> the stored coverage end is the latest available data."""
    # Pin the coverage date the run stored (2026-10-15): 'declared' is only for an end verified
    # against the current coverage chain, never for an unknown one.
    cfg = AppConfig(datasets=DatasetConfig(
        uris={}, declared_constants={"max_alert_day": 4306}), analysis=AnalysisConfig())
    conn = _db(tmp_path / "open.duckdb")
    try:
        _insert_row(conn, "open", 1, "2026-06-30", "open")
        _insert_row(conn, "open", 2, "2026-10-15", "open")
        got = window.resolve_list_window(conn, cfg, "open")
        resolved = window.resolve_window(conn, cfg, "open")
    finally:
        conn.close()

    assert (got.floor, got.stamp) == ("2026-01-01", "2026-10-15")
    assert got.source == "alerts_stored"
    assert resolved.stamp_source == "declared"
    assert resolved.end == "2026-10-15"


def test_an_open_run_whose_stored_end_is_behind_current_coverage_is_config(tmp_path):
    """A newer manifest coverage date makes the older stored open end stale: never caption it 'latest'."""
    cfg = AppConfig(datasets=DatasetConfig(
        uris={}, declared_constants={"max_alert_day": 4350}), analysis=AnalysisConfig())
    conn = _db(tmp_path / "stale.duckdb")
    try:
        _insert_row(conn, "stale", 1, "2026-10-15", "open")
        got = window.resolve_list_window(conn, cfg, "stale")
        resolved = window.resolve_window(conn, cfg, "stale")
    finally:
        conn.close()

    assert got.stamp == "2026-10-15"
    assert got.source == "alerts_results"
    assert resolved.stamp_source == "config"


def test_resolve_list_window_day_bins_tier(tmp_path):
    cfg = _cfg()
    conn = _db(tmp_path / "bins.duckdb")
    try:
        conn.execute(
            """
            INSERT INTO alert_day_bins (
                list_id, location_id, day_number,
                alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha
            )
            VALUES
                ('daybins-only', 1, 4050, 1.0, 0.5, 0.5),
                ('daybins-only', 1, 4059, 1.0, 0.5, 0.5)
            """
        )
        got = window.resolve_list_window(conn, cfg, "daybins-only")
    finally:
        conn.close()

    assert (got.floor, got.stamp) == (
        iso_from_alert_day_number(4050), iso_from_alert_day_number(4059))
    assert got.source == "day_bins"


def test_resolve_list_window_config_default_tier(tmp_path, monkeypatch):
    monkeypatch.setattr(window, "publisher_stamp", lambda cfg: None)
    monkeypatch.setattr(window, "_run_date_iso", lambda: "2026-12-02")
    cfg = _cfg()
    conn = _db(tmp_path / "empty.duckdb")
    try:
        got = window.resolve_list_window(conn, cfg, "missing-list")
    finally:
        conn.close()

    assert (got.floor, got.stamp) == (cfg.analysis.alerts_start_floor, "2026-12-02")
    assert got.source == "config_default"


def test_validate_custom_window_parse_error_message():
    with pytest.raises(HTTPException) as exc:
        window.validate_custom_window("not-a-date", "2026-06-30", "2026-01-01", "2026-06-30")

    assert exc.value.status_code == 400
    assert exc.value.detail == "start/end must be ISO YYYY-MM-DD"


def test_validate_custom_window_bounds_error_message():
    with pytest.raises(HTTPException) as exc:
        window.validate_custom_window("2025-12-31", "2026-06-30", "2026-01-01", "2026-06-30")

    assert exc.value.status_code == 400
    assert (
        exc.value.detail
        == "window out of bounds: floor=2026-01-01 start=2025-12-31 end=2026-06-30 stamp=2026-06-30"
    )


def test_validate_custom_window_success():
    got = window.validate_custom_window("2026-02-01", "2026-03-01", "2026-01-01", "2026-06-30")
    assert got == (date(2026, 2, 1), date(2026, 3, 1))
