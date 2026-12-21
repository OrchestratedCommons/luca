# SPDX-License-Identifier: Apache-2.0

"""Tests for the error_code, explanation and finished_state columns on the list CSV exports.

The post2020 and alerts list exports append these columns plus the list-completeness columns; the location
detail export carries only the list columns. The values come from the query projection, and no database
column is added for them.
"""

from app.results import dbconnect  # in-process opens share the app's configuration
import csv
import io

import duckdb
import pytest

from app.results import export
from app.results.alerts_dates import alert_day_number_from_iso
from app.results.integrity import COMPLETE, FAILED, NOT_COMPUTED
from app.results.schema import init_db, post2020_columns

YEARS = [2021, 2022, 2023, 2024, 2025]
# The ruling of 2026-10-27 adds the standard error number beside the machine code; the explanation cell
# leads with that number. This file follows the export: the CODE column is the projection's own (never
# re-derived here), and the TEXT cell is the app's sentence for that code in the export language,
# so a row's own server text no longer reaches the cell.
DPB_COLUMNS = ["error_code", "error_number", "explanation", "finished_state"]
LIST_COLUMNS = ["list_status", "list_locations_computed", "list_locations_total"]


def _parse_csv_rows(csv_str: str) -> tuple[list[str], list[dict[str, str]]]:
    parsed = list(csv.reader(io.StringIO(csv_str)))
    header = parsed[0]
    rows = [dict(zip(header, row)) for row in parsed[1:]]
    return header, rows


def _seed_surface_db(conn, list_id: str = "dpb-001") -> None:
    init_db(conn)
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses, processed_date, dataset_version) "
        "VALUES (?, 'DPB Surface', 3, ['post2020','alerts'], '2026-01-15', 'v2026')",
        [list_id],
    )

    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, error, centroid_lat, centroid_lon, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, sbtn_loss_ha, jrc_loss_ha) "
        "VALUES (?, 1, 1, 'loc-1', 'ok', NULL, 1.1, 2.2, 100, 40, 60, 7, 8)",
        [list_id],
    )
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, error, centroid_lat, centroid_lon, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, sbtn_loss_ha, jrc_loss_ha) "
        "VALUES (?, 2, 2, 'loc-2', 'error', 'ValueError: bad geometry', 3.3, 4.4, 90, 35, 55, 6, 7)",
        [list_id],
    )
    conn.execute(
        "INSERT INTO post2020_results "
        "(list_id, location_id, load_order, name, status, error, centroid_lat, centroid_lon, "
        " total_area_ha, sbtn_area_ha, jrc_area_ha, sbtn_loss_ha, jrc_loss_ha) "
        "VALUES (?, 3, 3, 'loc-3', 'ok', NULL, 5.5, 6.6, 80, 30, 50, 5, 6)",
        [list_id],
    )

    conn.execute(
        "INSERT INTO alerts_results "
        "(list_id, location_id, load_order, name, status, error, total_area_ha, "
        " alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha, window_start, window_end) "
        "VALUES (?, 1, 1, 'loc-1', 'ok', NULL, 100, 1.5, 0.7, 0.8, '2026-02-01', '2026-02-01')",
        [list_id],
    )
    conn.execute(
        "INSERT INTO alerts_results "
        "(list_id, location_id, load_order, name, status, error, total_area_ha, "
        " alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha, window_start, window_end) "
        "VALUES (?, 2, 2, 'loc-2', 'error', 'ValueError: bad geometry', 90, 2.5, 1.2, 1.3, '2026-02-01', '2026-02-01')",
        [list_id],
    )
    conn.execute(
        "INSERT INTO alerts_results "
        "(list_id, location_id, load_order, name, status, error, total_area_ha, "
        " alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha, window_start, window_end) "
        "VALUES (?, 3, 3, 'loc-3', 'ok', NULL, 80, 3.5, 1.7, 1.8, '2026-02-01', '2026-02-01')",
        [list_id],
    )

    conn.execute(
        "INSERT INTO viz_status (list_id, location_id, status) VALUES (?, 1, 'Complete')",
        [list_id],
    )
    conn.execute(
        "INSERT INTO viz_status (list_id, location_id, status) VALUES (?, 2, 'Complete')",
        [list_id],
    )
    conn.execute(
        "INSERT INTO viz_status (list_id, location_id, status) VALUES (?, 3, 'Failed')",
        [list_id],
    )

    day = alert_day_number_from_iso("2026-02-01")
    for loc_id, alert, sbtn, jrc in ((1, 1.5, 0.7, 0.8), (2, 2.5, 1.2, 1.3), (3, 3.5, 1.7, 1.8)):
        conn.execute(
            "INSERT INTO alert_day_bins "
            "(list_id, location_id, day_number, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            [list_id, loc_id, day, alert, sbtn, jrc],
        )


def _inject_projection_fields(payload: dict) -> dict:
    out = dict(payload)
    out_rows = [dict(r) for r in payload.get("rows", [])]
    for r in out_rows:
        if r.get("status") == "error":
            r["error_code"] = "ANALYSIS_ERROR"
            r["explanation"] = "Projection explanation"
    out["rows"] = out_rows
    return out


def test_headers_append_dpb_columns_on_list_exports_and_leave_detail_alone(demo_db):
    conn = dbconnect.connect(demo_db, read_only=True, retry_s=2.0)
    try:
        post_header, _ = _parse_csv_rows(export.build_post2020_csv(conn, "demo-001", YEARS))
        alerts_header, _ = _parse_csv_rows(export.build_alerts_csv(conn, "demo-001", YEARS))
        detail_header, _ = _parse_csv_rows(export.build_location_detail_csv(conn, "demo-001", 1, YEARS))

        assert post_header[-7:-3] == DPB_COLUMNS
        assert post_header[-3:] == LIST_COLUMNS
        assert alerts_header[-7:-3] == DPB_COLUMNS
        assert alerts_header[-3:] == LIST_COLUMNS
        assert detail_header[-4] == "annotation"
        assert detail_header[-3:] == LIST_COLUMNS
        assert "finished_state" not in detail_header
    finally:
        conn.close()


def test_alerts_population_b_discloses_failed_with_truthful_null_code(tmp_path):
    db_path = str(tmp_path / "population-b.duckdb")
    conn = duckdb.connect(db_path)
    _seed_surface_db(conn)
    try:
        _, alerts_rows = _parse_csv_rows(export.build_alerts_csv(conn, "dpb-001", YEARS))
        by_id = {int(r["location_id"]): r for r in alerts_rows}

        # loc-3: alerts status is ok, but viz_status is Failed => population B
        assert by_id[3]["status"] == "ok"
        assert by_id[3]["error_code"] == ""
        assert by_id[3]["explanation"] == ""
        assert by_id[3]["finished_state"] == "Failed"
    finally:
        conn.close()


def test_post2020_viz_failed_does_not_flip_finished_state_to_failed(tmp_path):
    db_path = str(tmp_path / "post-neg-control.duckdb")
    conn = duckdb.connect(db_path)
    _seed_surface_db(conn)
    try:
        _, post_rows = _parse_csv_rows(export.build_post2020_csv(conn, "dpb-001", YEARS))
        by_id = {int(r["location_id"]): r for r in post_rows}

        # loc-3 has viz_status='Failed', but post2020 state must still resolve from post2020 status only.
        assert by_id[3]["status"] == "ok"
        assert by_id[3]["finished_state"] == "Complete"
        assert by_id[3]["error_code"] == ""
        assert by_id[3]["explanation"] == ""
    finally:
        conn.close()


def test_status_error_rows_emit_projected_cells_on_post2020_and_alerts(tmp_path, monkeypatch):
    db_path = str(tmp_path / "population-a.duckdb")
    conn = duckdb.connect(db_path)
    _seed_surface_db(conn)

    real_get_post = export.queries.get_post2020_results
    real_get_alerts = export.queries.get_alerts_results
    real_reagg = export.queries.reaggregate_from_bins

    monkeypatch.setattr(
        export.queries,
        "get_post2020_results",
        lambda *args, **kwargs: _inject_projection_fields(real_get_post(*args, **kwargs)),
    )
    monkeypatch.setattr(
        export.queries,
        "get_alerts_results",
        lambda *args, **kwargs: _inject_projection_fields(real_get_alerts(*args, **kwargs)),
    )
    monkeypatch.setattr(
        export.queries,
        "reaggregate_from_bins",
        lambda *args, **kwargs: _inject_projection_fields(real_reagg(*args, **kwargs)),
    )

    try:
        _, post_rows = _parse_csv_rows(export.build_post2020_csv(conn, "dpb-001", YEARS))
        _, alerts_rows = _parse_csv_rows(export.build_alerts_csv(conn, "dpb-001", YEARS))

        window_day = alert_day_number_from_iso("2026-02-01")
        _, alerts_windowed_rows = _parse_csv_rows(
            export.build_alerts_csv(conn, "dpb-001", YEARS, start_day=window_day, end_day=window_day)
        )

        post_by_id = {int(r["location_id"]): r for r in post_rows}
        alerts_by_id = {int(r["location_id"]): r for r in alerts_rows}
        alerts_windowed_by_id = {int(r["location_id"]): r for r in alerts_windowed_rows}

        for row in (post_by_id[2], alerts_by_id[2], alerts_windowed_by_id[2]):
            assert row["status"] == "error"
            assert row["error_code"] == "ANALYSIS_ERROR"
            assert row["error_number"] == "2001"
            assert row["explanation"] == "2001 - Analysis failed for this location."
            assert row["finished_state"] == "Failed"
    finally:
        conn.close()


def test_non_complete_rows_blank_metrics_but_keep_identity_and_disclosure(monkeypatch):
    conn = duckdb.connect(":memory:")

    monkeypatch.setattr(
        export.queries,
        "get_post2020_results",
        lambda *_args, **_kwargs: {
            "aggregate": None,
            "rows": [
                {
                    "location_id": 41,
                    "name": "err-loc",
                    "load_order": 41,
                    "status": "error",
                    "centroid_lat": 1.234,
                    "centroid_lon": 2.345,
                    "total_area_ha": 999.0,
                    "sbtn_area_ha": 888.0,
                    "jrc_area_ha": 777.0,
                    "sbtn_loss_ha": 12.0,
                    "jrc_loss_ha": 13.0,
                    "error_code": "INTERNAL",
                    "explanation": "sentinel explanation",
                }
            ],
            "pending": None,
            "total": None,
            "post2020_analysis_date": "2026-01-15",
            "post2020_dataset_version": "vX",
        },
    )
    monkeypatch.setattr(export, "finished_state_map", lambda *_args, **_kwargs: {41: FAILED})
    monkeypatch.setattr(export, "list_completeness", lambda *_args, **_kwargs: ("INCOMPLETE", None, None))

    header, rows = _parse_csv_rows(export.build_post2020_csv(conn, "any", YEARS))
    row = rows[0]

    assert row["location_id"] == "41"
    assert row["status"] == "error"
    assert row["post2020_analysis_date"] == "2026-01-15"
    assert row["post2020_dataset_version"] == "vX"

    assert row["total_area_ha"] == ""
    assert row["sbtn_area_ha"] == ""
    assert row["jrc_area_ha"] == ""
    assert row[f"driver_perm_agric_ha"] == ""

    assert row["error_code"] == "INTERNAL"
    assert row["error_number"] == "9001"
    assert row["explanation"] == "9001 - Analysis failed for an unrecognized reason."
    assert row["finished_state"] == "Failed"
    assert header[-7:-3] == DPB_COLUMNS
    assert header[-3:] == LIST_COLUMNS


def test_consumes_the_projected_code_and_explains_it_from_that_code(monkeypatch):
    conn = duckdb.connect(":memory:")
    sentinel = "SENTINEL-XQ7-not-a-canonical-explanation"

    monkeypatch.setattr(
        export.queries,
        "get_post2020_results",
        lambda *_args, **_kwargs: {
            "aggregate": None,
            "rows": [
                {
                    "location_id": 9,
                    "name": "loc-9",
                    "load_order": 9,
                    "status": "error",
                    "error": "ValueError: x",
                    "error_code": "INTERNAL",
                    "explanation": sentinel,
                }
            ],
            "pending": None,
            "total": None,
            "post2020_analysis_date": "2026-01-15",
            "post2020_dataset_version": "v1",
        },
    )
    monkeypatch.setattr(export, "finished_state_map", lambda *_args, **_kwargs: {9: FAILED})
    monkeypatch.setattr(export, "list_completeness", lambda *_args, **_kwargs: ("INCOMPLETE", None, None))

    _, rows = _parse_csv_rows(export.build_post2020_csv(conn, "list", YEARS))
    row = rows[0]
    assert row["error_code"] == "INTERNAL"
    assert row["error_number"] == "9001"
    # The CODE is the projection's own, untouched; the TEXT is the app's sentence for that code, so a
    # sentinel server text never reaches the cell and the export re-derives no code.
    assert sentinel not in row["explanation"]
    assert row["explanation"] == "9001 - Analysis failed for an unrecognized reason."


class _ExplanationProbe(dict):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.explanation_get_count = 0

    def get(self, key, default=None):
        if key == "explanation":
            self.explanation_get_count += 1
        return super().get(key, default)


def test_null_code_rows_do_not_lookup_explanation(monkeypatch):
    conn = duckdb.connect(":memory:")
    probe = _ExplanationProbe(
        {
            "location_id": 5,
            "name": "loc-5",
            "load_order": 5,
            "status": "ok",
            "error_code": None,
            "explanation": "should-not-be-read",
        }
    )

    monkeypatch.setattr(
        export.queries,
        "get_post2020_results",
        lambda *_args, **_kwargs: {
            "aggregate": None,
            "rows": [probe],
            "pending": None,
            "total": None,
            "post2020_analysis_date": "2026-01-15",
            "post2020_dataset_version": "v1",
        },
    )
    monkeypatch.setattr(export, "finished_state_map", lambda *_args, **_kwargs: {5: COMPLETE})
    monkeypatch.setattr(export, "list_completeness", lambda *_args, **_kwargs: ("INCOMPLETE", None, None))

    _, rows = _parse_csv_rows(export.build_post2020_csv(conn, "list", YEARS))
    row = rows[0]
    assert row["error_code"] == ""
    assert row["explanation"] == ""
    assert probe.explanation_get_count == 0


def test_no_db_column_is_added_for_dpb_fields(tmp_path):
    db_path = str(tmp_path / "schema-check.duckdb")
    conn = duckdb.connect(db_path)
    try:
        init_db(conn)
        forbidden = {"error_code", "explanation", "finished_state"}
        for rel in (
            "post2020_results",
            "alerts_results",
            "v_post2020_display",
            "v_alerts_display",
        ):
            cols = {str(r[1]) for r in conn.execute(f"PRAGMA table_info('{rel}')").fetchall()}
            assert forbidden.isdisjoint(cols), rel

        cols = set(post2020_columns(YEARS))
        assert forbidden.isdisjoint(cols)
    finally:
        conn.close()


def test_windowed_alerts_path_uses_single_finished_state_map_and_emits_disclosure(monkeypatch, tmp_path):
    db_path = str(tmp_path / "windowed.dudb")
    conn = duckdb.connect(db_path)
    init_db(conn)
    conn.execute(
        "INSERT INTO lists (list_id, name, location_count, analyses, processed_date, dataset_version) "
        "VALUES ('windowed-001', 'windowed', 1, ['alerts'], '2026-01-15', 'v1')"
    )

    calls = {"n": 0}

    def _fsm_spy(*_args, **_kwargs):
        calls["n"] += 1
        return {11: FAILED}

    monkeypatch.setattr(export, "finished_state_map", _fsm_spy)
    monkeypatch.setattr(
        export.queries,
        "reaggregate_from_bins",
        lambda *_args, **_kwargs: {
            "aggregate": None,
            "rows": [
                {
                    "location_id": 11,
                    "name": "loc-11",
                    "load_order": 11,
                    "status": "error",
                    "error_code": "ANALYSIS_ERROR",
                    "explanation": "windowed sentinel",
                    "total_area_ha": 50.0,
                    "alert_area_ha": 4.0,
                    "sbtn_alert_area_ha": 2.0,
                    "jrc_alert_area_ha": 2.0,
                    "centroid_lat": 0.1,
                    "centroid_lon": 0.2,
                    "sbtn_area_ha": 20.0,
                    "jrc_area_ha": 30.0,
                }
            ],
        },
    )

    day = alert_day_number_from_iso("2026-02-01")
    _, rows = _parse_csv_rows(
        export.build_alerts_csv(conn, "windowed-001", YEARS, start_day=day, end_day=day)
    )
    row = rows[0]

    assert calls["n"] == 1
    assert row["status"] == "error"
    assert row["error_code"] == "ANALYSIS_ERROR"
    assert row["error_number"] == "2001"
    assert row["explanation"] == "2001 - Analysis failed for this location."
    assert row["finished_state"] == "Failed"

    conn.close()
