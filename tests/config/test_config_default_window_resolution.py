# SPDX-License-Identifier: Apache-2.0
"""Tests that custom-window requests on a list without a stored alerts window are refused.

Covers the detail, export and CLI paths for lists whose window would fall back to
the configured default, and that out-of-bounds dates are still rejected when the
window is derived from the database."""
from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path

import duckdb
import pytest
from click.testing import CliRunner

from app.cli import cli
from app.config import AppConfig, DatasetConfig
from app.results import window


def _cfg() -> AppConfig:
    return AppConfig(datasets=DatasetConfig(uris={}))


@pytest.fixture
def config_default_lists(demo_db):
    conn = duckdb.connect(demo_db)
    try:
        conn.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses) "
            "VALUES ('cfgdef-p2020', 'Cfg Default P2020', 1, ['post2020'])"
        )
        conn.execute(
            "INSERT INTO post2020_results (list_id, location_id, load_order, name, status) "
            "VALUES ('cfgdef-p2020', 1, 1, 'Loc 1', 'ok')"
        )

        conn.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses) "
            "VALUES ('cfgdef-alerts', 'Cfg Default Alerts', 1, ['alerts','post2020'])"
        )
        conn.execute(
            "INSERT INTO post2020_results (list_id, location_id, load_order, name, status) "
            "VALUES ('cfgdef-alerts', 1, 1, 'Loc 1', 'ok')"
        )

        conn.execute(
            "INSERT INTO lists (list_id, name, location_count, analyses) "
            "VALUES ('cfgdef-no-basis', 'Cfg Default No Basis', 1, ['alerts','post2020'])"
        )
    finally:
        conn.close()

    return {
        "fx_a": "cfgdef-p2020",
        "fx_b": "cfgdef-alerts",
        "fx_c": "cfgdef-no-basis",
    }


@pytest.fixture
def narrowed_demo_window(demo_db):
    conn = duckdb.connect(demo_db)
    try:
        conn.execute(
            "UPDATE alerts_results "
            "SET window_start = DATE '2026-02-01', window_end = DATE '2026-05-31', "
            "window_end_mode = 'auto' "
            "WHERE list_id = 'demo-001'"
        )
    finally:
        conn.close()

    return {"list_id": "demo-001", "loc_id": 1}


def test_400_preserved_on_detail_for_config_default(client, config_default_lists):
    for list_id in config_default_lists.values():
        response = client.get(
            f"/api/lists/{list_id}/locations/1/detail?start=2026-02-01&end=2026-02-28"
        )
        assert response.status_code == 400
        assert response.json()["detail"] == "alerts window unavailable for this list"


def test_export_path_400_guard_unchanged(client, config_default_lists):
    for list_id in config_default_lists.values():
        response = client.get(
            f"/api/lists/{list_id}/locations/1/export?start=2026-02-01&end=2026-02-28"
        )
        assert response.status_code == 400
        assert response.json()["detail"] == "alerts window unavailable for this list"
        assert response.headers["content-type"].startswith("application/json")
        assert not response.content.startswith(b"\xef\xbb\xbf")


def test_cli_export_click_error_unchanged(demo_db, config_default_lists):
    runner = CliRunner()
    result = runner.invoke(
        cli,
        [
            "export",
            config_default_lists["fx_a"],
            "--db",
            demo_db,
            "--analysis",
            "detail",
            "--location-id",
            "1",
            "--start",
            "2026-02-01",
            "--end",
            "2026-02-28",
        ],
    )

    assert result.exit_code == 1
    assert "Error: alerts window unavailable for this list" in result.output
    assert not result.stdout_bytes.startswith(b"\xef\xbb\xbf")


def test_config_default_source_discriminator_is_not_erased(demo_db, config_default_lists, monkeypatch):
    cfg = _cfg()
    monkeypatch.setattr(window, "publisher_stamp", lambda cfg: None)
    monkeypatch.setattr(window, "_run_date_iso", lambda: "2026-12-02")
    conn = duckdb.connect(demo_db)
    try:
        got = window.resolve_list_window(conn, cfg, config_default_lists["fx_a"])
    finally:
        conn.close()

    assert len(got) == 3
    assert got.source == "config_default"
    assert (got.floor, got.stamp) == (cfg.analysis.alerts_start_floor, "2026-12-02")


def test_bounds_below_floor_still_400_on_db_derived_window(client, narrowed_demo_window):
    list_id = narrowed_demo_window["list_id"]
    loc_id = narrowed_demo_window["loc_id"]
    expected = (
        "window out of bounds: floor=2026-02-01 start=2026-01-31 "
        "end=2026-05-31 stamp=2026-05-31"
    )

    detail_res = client.get(
        f"/api/lists/{list_id}/locations/{loc_id}/detail?start=2026-01-31&end=2026-05-31"
    )
    export_res = client.get(
        f"/api/lists/{list_id}/locations/{loc_id}/export?start=2026-01-31&end=2026-05-31"
    )

    assert detail_res.status_code == 400
    assert export_res.status_code == 400
    assert detail_res.json()["detail"] == expected
    assert export_res.json()["detail"] == expected


def test_bounds_above_stamp_still_400_on_db_derived_window(client, narrowed_demo_window):
    list_id = narrowed_demo_window["list_id"]
    loc_id = narrowed_demo_window["loc_id"]
    expected = (
        "window out of bounds: floor=2026-02-01 start=2026-02-01 "
        "end=2026-06-01 stamp=2026-05-31"
    )

    detail_res = client.get(
        f"/api/lists/{list_id}/locations/{loc_id}/detail?start=2026-02-01&end=2026-06-01"
    )
    export_res = client.get(
        f"/api/lists/{list_id}/locations/{loc_id}/export?start=2026-02-01&end=2026-06-01"
    )

    assert detail_res.status_code == 400
    assert export_res.status_code == 400
    assert detail_res.json()["detail"] == expected
    assert export_res.json()["detail"] == expected


def test_cli_bounds_still_error_on_db_derived_window(demo_db, narrowed_demo_window):
    runner = CliRunner()
    result = runner.invoke(
        cli,
        [
            "export",
            narrowed_demo_window["list_id"],
            "--db",
            demo_db,
            "--analysis",
            "detail",
            "--location-id",
            str(narrowed_demo_window["loc_id"]),
            "--start",
            "2026-01-31",
            "--end",
            "2026-05-31",
        ],
    )

    assert result.exit_code == 1
    assert (
        "Error: window out of bounds: floor=2026-02-01 start=2026-01-31 "
        "end=2026-05-31 stamp=2026-05-31"
    ) in result.output


def test_detail_range_equals_list_surface_range_on_db_derived_window(
    client,
    demo_db,
    narrowed_demo_window,
):
    list_id = narrowed_demo_window["list_id"]
    loc_id = narrowed_demo_window["loc_id"]
    cfg = _cfg()

    conn = duckdb.connect(demo_db)
    try:
        resolved = window.resolve_list_window(conn, cfg, list_id)
    finally:
        conn.close()

    assert resolved.source == "alerts_results"
    assert (resolved.floor, resolved.stamp) == ("2026-02-01", "2026-05-31")

    list_resp = client.get(f"/api/lists/{list_id}/results/alerts")
    assert list_resp.status_code == 200
    list_body = list_resp.json()
    assert list_body["window"]["floor"] == resolved.floor
    assert list_body["window"]["stamp"] == resolved.stamp

    in_range_detail = client.get(
        f"/api/lists/{list_id}/locations/{loc_id}/detail?start={resolved.floor}&end={resolved.stamp}"
    )
    in_range_export = client.get(
        f"/api/lists/{list_id}/locations/{loc_id}/export?start={resolved.floor}&end={resolved.stamp}"
    )
    assert in_range_detail.status_code == 200
    assert in_range_export.status_code == 200

    floor_minus = (date.fromisoformat(resolved.floor) - timedelta(days=1)).isoformat()
    stamp_plus = (date.fromisoformat(resolved.stamp) + timedelta(days=1)).isoformat()

    lower_detail = client.get(
        f"/api/lists/{list_id}/locations/{loc_id}/detail?start={floor_minus}&end={resolved.stamp}"
    )
    lower_export = client.get(
        f"/api/lists/{list_id}/locations/{loc_id}/export?start={floor_minus}&end={resolved.stamp}"
    )
    upper_detail = client.get(
        f"/api/lists/{list_id}/locations/{loc_id}/detail?start={resolved.floor}&end={stamp_plus}"
    )
    upper_export = client.get(
        f"/api/lists/{list_id}/locations/{loc_id}/export?start={resolved.floor}&end={stamp_plus}"
    )

    assert lower_detail.status_code == 400
    assert lower_export.status_code == 400
    assert upper_detail.status_code == 400
    assert upper_export.status_code == 400

    expected_lower = (
        f"window out of bounds: floor={resolved.floor} start={floor_minus} "
        f"end={resolved.stamp} stamp={resolved.stamp}"
    )
    expected_upper = (
        f"window out of bounds: floor={resolved.floor} start={resolved.floor} "
        f"end={stamp_plus} stamp={resolved.stamp}"
    )
    assert lower_detail.json()["detail"] == expected_lower
    assert lower_export.json()["detail"] == expected_lower
    assert upper_detail.json()["detail"] == expected_upper
    assert upper_export.json()["detail"] == expected_upper

    detail_source = Path("app/api/routers/detail.py").read_text(encoding="utf-8")
    for token in ("alerts_results", "alerts_start_floor", "alerts_stamp_date"):
        assert token not in detail_source


def test_unknown_location_still_404_unscoped(client, demo_db, config_default_lists):
    fx_c = config_default_lists["fx_c"]

    detail_res = client.get(f"/api/lists/{fx_c}/locations/1/detail")
    export_res = client.get(f"/api/lists/{fx_c}/locations/1/export")
    assert detail_res.status_code == 404
    assert export_res.status_code == 404

    runner = CliRunner()
    cli_res = runner.invoke(
        cli,
        [
            "export",
            config_default_lists["fx_a"],
            "--db",
            demo_db,
            "--analysis",
            "detail",
            "--location-id",
            "999",
        ],
    )
    assert cli_res.exit_code == 1
    assert f"Error: Location 999 not found in list '{config_default_lists['fx_a']}'" in cli_res.output


def test_start_end_pairing_rejection_unchanged_on_config_default_fixture(client, config_default_lists):
    list_id = config_default_lists["fx_a"]

    detail_start_only = client.get(f"/api/lists/{list_id}/locations/1/detail?start=2026-02-01")
    detail_end_only = client.get(f"/api/lists/{list_id}/locations/1/detail?end=2026-02-28")
    export_start_only = client.get(f"/api/lists/{list_id}/locations/1/export?start=2026-02-01")
    export_end_only = client.get(f"/api/lists/{list_id}/locations/1/export?end=2026-02-28")

    for response in (
        detail_start_only,
        detail_end_only,
        export_start_only,
        export_end_only,
    ):
        assert response.status_code == 400
        assert response.json()["detail"] == "start/end must be provided together"
