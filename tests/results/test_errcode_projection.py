# SPDX-License-Identifier: Apache-2.0

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace

import duckdb
import pytest
from shapely.geometry import box

from app.core import engine
from app.results import queries
from app.results.alerts_dates import alert_day_number_from_iso
from app.results.schema import init_db

pytestmark = pytest.mark.register


@dataclass
class _Feat:
    location_id: int
    name: str
    geometry: dict


class BoomStr(RuntimeError):
    def __str__(self) -> str:
        raise ValueError("str() itself raises")


def _feature(loc_id: int = 1) -> _Feat:
    return _Feat(
        location_id=loc_id,
        name=f"Loc {loc_id}",
        geometry={
            "type": "Polygon",
            "coordinates": [[[-72.3, 3.0], [-72.1, 3.0], [-72.1, 3.2], [-72.3, 3.2], [-72.3, 3.0]]],
        },
    )


def _mk_conn(tmp_path, *, list_id: str = "errproj-001"):
    db_path = tmp_path / "errproj.duckdb"
    if db_path.exists():
        db_path.unlink()
    conn = duckdb.connect(str(db_path))
    init_db(conn)
    conn.execute(
        """
        INSERT INTO lists (list_id, name, location_count, analyses, processed_date, dataset_version)
        VALUES (?, 'ErrCode Projection', 0, ['post2020','alerts'], '2026-08-08', 'v1')
        """,
        [list_id],
    )
    return conn


def _insert_post(conn, list_id: str, loc_id: int, *, status: str, error):
    conn.execute(
        """
        INSERT INTO post2020_results (
            list_id, location_id, load_order, name, status, error,
            centroid_lat, centroid_lon,
            total_area_ha, sbtn_area_ha, jrc_area_ha
        ) VALUES (?, ?, ?, ?, ?, ?, 3.1, -72.2, 100.0, 60.0, 55.0)
        """,
        [list_id, loc_id, loc_id, f"Loc {loc_id}", status, error],
    )


def _insert_alert(conn, list_id: str, loc_id: int, *, status: str, error):
    conn.execute(
        """
        INSERT INTO alerts_results (
            list_id, location_id, load_order, name, status, error,
            total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
            window_start, window_end
        ) VALUES (?, ?, ?, ?, ?, ?, 100.0, 5.0, 2.5, 1.5, DATE '2026-01-01', DATE '2026-01-10')
        """,
        [list_id, loc_id, loc_id, f"Loc {loc_id}", status, error],
    )


def _insert_bin(conn, list_id: str, loc_id: int, *, day_iso: str, alert=1.0, sbtn=0.5, jrc=0.3):
    conn.execute(
        """
        INSERT INTO alert_day_bins (
            list_id, location_id, day_number, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha
        ) VALUES (?, ?, ?, ?, ?, ?)
        """,
        [list_id, loc_id, alert_day_number_from_iso(day_iso), alert, sbtn, jrc],
    )


def _seed_projection_fixture(conn, list_id: str = "errproj-001"):
    _insert_post(conn, list_id, 1, status="ok", error=None)
    _insert_post(conn, list_id, 2, status="error", error="ValueError: post failed")
    _insert_post(conn, list_id, 3, status="error", error="TypeError: post-only failed")
    _insert_post(conn, list_id, 4, status="error", error="ValueError: post shadow")
    _insert_post(conn, list_id, 11, status="ok", error=None)

    _insert_alert(conn, list_id, 1, status="ok", error=None)
    _insert_alert(conn, list_id, 2, status="error", error="KeyError: missing")
    _insert_alert(conn, list_id, 4, status="error", error=None)
    _insert_alert(conn, list_id, 10, status="error", error=None)
    _insert_alert(conn, list_id, 11, status="error", error="NoDataInBounds: no coverage")

    for loc_id in (1, 2, 4, 10, 11):
        _insert_bin(conn, list_id, loc_id, day_iso="2026-01-03")


def test_process_features_prefix_survives_raising_str(monkeypatch):
    def _raise_boom(*_args, **_kwargs):
        raise BoomStr("detail")

    monkeypatch.setattr(engine, "_clip_all", _raise_boom)

    post_rows, alert_rows, bins = engine.process_features(
        [_feature(1)],
        datasets={},
        cfg=None,
    )

    assert bins == []
    assert len(post_rows) == 1
    assert len(alert_rows) == 1
    assert post_rows[0].error.startswith("BoomStr: ")
    assert alert_rows[0].error.startswith("BoomStr: ")


def test_process_features_tiled_prefix_survives_raising_str(monkeypatch):
    def _tiles(*_args, **_kwargs):
        yield box(-72.3, 3.0, -72.2, 3.1), (-72.3, 3.0, -72.2, 3.1), True, True

    def _raise_boom(*_args, **_kwargs):
        raise BoomStr("detail")

    cfg = SimpleNamespace(analysis=SimpleNamespace(loss_year_min=2021, loss_year_max=2025))
    monkeypatch.setattr(engine, "_tile_geoms", _tiles)
    monkeypatch.setattr(engine, "_clip_all", _raise_boom)

    post_rows, alert_rows, bins = engine.process_features_tiled(
        [_feature(2)],
        datasets={},
        cfg=cfg,
        window={"start_date": "2026-01-01", "end_date": "2026-01-10"},
    )

    assert bins == []
    assert len(post_rows) == 1
    assert len(alert_rows) == 1
    assert post_rows[0].error.startswith("BoomStr: ")
    assert alert_rows[0].error.startswith("BoomStr: ")


def test_totality_and_unmapped_image():
    for token, code in queries.ERROR_TYPE_CODE_MAP.items():
        value = f"{token}: detail"
        got = queries.classify_error_code(value)
        assert isinstance(got, str)
        assert got == code

    unparseable_inputs = [
        "boom",
        ": timeout",
        "   : timeout",
        "",
        None,
        42,
        b"boom",
    ]
    for value in unparseable_inputs:
        got = queries.classify_error_code(value)
        assert isinstance(got, str)
        assert got == queries.LEGACY_UNCODED

    assert queries.classify_error_code(" ValueError: x") == "ANALYSIS_ERROR"
    assert queries.classify_error_code("SomeFutureError: x") == "ANALYSIS_ERROR"


def test_normative_mapping_behaviour():
    assert len(queries.ERROR_TYPE_CODE_MAP) == 18
    for token, code in queries.ERROR_TYPE_CODE_MAP.items():
        assert queries.classify_error_code(f"{token}: some detail") == code


def test_single_owner_legacy_literal_under_app():
    pat = re.compile(r"[\'\"]LEGACY_UNCODED[\'\"]")
    hits: list[tuple[Path, int]] = []

    app_root = Path(__file__).resolve().parents[2] / "app"
    for py_file in app_root.rglob("*.py"):
        text = py_file.read_text(encoding="utf-8")
        count = len(pat.findall(text))
        if count:
            hits.append((py_file, count))

    total = sum(c for _p, c in hits)
    assert total == 1
    assert len(hits) == 1
    assert hits[0][0].as_posix().endswith("app/results/queries.py")


def test_no_db_columns_added(tmp_path):
    conn = _mk_conn(tmp_path)
    try:
        for relation in ("post2020_results", "alerts_results", "v_post2020_display", "v_alerts_display"):
            cols = {r[1] for r in conn.execute(f"PRAGMA table_info('{relation}')").fetchall()}
            assert "error_code" not in cols
            assert "explanation" not in cols
    finally:
        conn.close()


def test_projection_attaches_on_all_row_entry_points(tmp_path):
    conn = _mk_conn(tmp_path)
    list_id = "errproj-001"
    _seed_projection_fixture(conn, list_id)
    start = "2026-01-03"
    end = "2026-01-03"
    start_day = alert_day_number_from_iso(start)
    end_day = alert_day_number_from_iso(end)

    try:
        post = queries.get_post2020_results(conn, list_id, gate_display=False)
        post_by_id = {int(r["location_id"]): r for r in post["rows"]}
        assert post_by_id[2]["error_code"] == "ANALYSIS_ERROR"
        assert post_by_id[2]["explanation"] == "Analysis failed for this location."

        alerts = queries.get_alerts_results(conn, list_id)
        alerts_by_id = {int(r["location_id"]): r for r in alerts["rows"]}
        assert alerts_by_id[3]["_has_alerts_row"] is False
        assert alerts_by_id[3]["wire_state"] == "Idle"
        assert alerts_by_id[3]["status"] == "pending"
        assert alerts_by_id[3]["error_code"] is None
        assert alerts_by_id[4]["alerts_own_status"] == "error"
        assert alerts_by_id[4]["alerts_own_error"] is None
        assert alerts_by_id[4]["post2020_own_error"] == "ValueError: post shadow"
        assert alerts_by_id[4]["error_code"] == queries.LEGACY_UNCODED

        bins = queries.reaggregate_from_bins(conn, list_id, start_day, end_day)
        bins_by_id = {int(r["location_id"]): r for r in bins["rows"]}
        assert bins_by_id[2]["error_code"] == "ANALYSIS_ERROR"
        assert bins_by_id[4]["error_code"] == queries.LEGACY_UNCODED

        custom = queries.reaggregate_alerts_custom_window(conn, list_id, start_day, end_day, start, end)
        custom_by_id = {int(r["location_id"]): r for r in custom["rows"]}
        assert custom_by_id[3]["_has_alerts_row"] is False
        assert custom_by_id[3]["wire_state"] == "Idle"
        assert custom_by_id[3]["status"] == "pending"
        assert custom_by_id[3]["error_code"] is None
        assert custom_by_id[4]["error_code"] == queries.LEGACY_UNCODED
    finally:
        conn.close()


def test_location_detail_projects_per_lane_codes(tmp_path):
    conn = _mk_conn(tmp_path)
    list_id = "errproj-001"
    _seed_projection_fixture(conn, list_id)

    try:
        alerts_only = queries.get_location_detail(conn, list_id, 10)
        assert alerts_only is not None
        assert alerts_only["alerts_error_code"] == queries.LEGACY_UNCODED
        assert alerts_only["alerts_explanation"] == (
            "This location failed and the reason was not recorded in a form we can classify."
        )
        assert alerts_only["post2020_error_code"] is None

        both_rows = queries.get_location_detail(conn, list_id, 11)
        assert both_rows is not None
        assert both_rows["status"] == "ok"
        assert both_rows["post2020_error_code"] is None
        assert both_rows["alerts_error_code"] == "DATASETS_UNAVAILABLE"
        assert both_rows["alerts_explanation"] == "No dataset coverage for this location."
    finally:
        conn.close()
