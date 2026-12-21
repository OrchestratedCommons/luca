# SPDX-License-Identifier: Apache-2.0
"""Tests for location-filtered custom-window alert results and scoped location detail.

Covers the frozen baseline for an unfiltered custom window, filtering to one
location or to zero rows, and the scoped location-detail path.
"""
import pytest

from app.results import queries
from app.results.alerts_dates import alert_day_number_from_iso
from tests.results.test_custom_window_display_integrity import (
    _cfg,
    _insert_alert,
    _insert_post,
    _mk_conn,
    _seed_display_states,
)

pytestmark = pytest.mark.register


# Frozen expected output of the custom-window rows for this fixture shape.
RT_A5_BASELINE_CUSTOM_WINDOW = {
    "alerts_analysis_date": "2026-08-06",
    "alerts_dataset_version": "v1",
    "rows": [
        {
            "_has_alerts_row": True,
            "alert_area_ha": 7.0,
            "area_deviation": None,
            "area_ha_target": None,
            "area_not_reconciled": False,
            "centroid_lat": 3.1,
            "centroid_lon": -72.2,
            "error": None,
            "alerts_own_status": "ok",
            "alerts_own_error": None,
            "post2020_own_status": "ok",
            "post2020_own_error": None,
            "error_code": None,
            "error_codes": None,
            "explanation": None,
            "jrc_alert_area_ha": 2.3,
            "jrc_area_ha": 55.0,
            "load_order": 1,
            "location_id": 1,
            "name": "Loc 1",
            "sbtn_alert_area_ha": 3.2,
            "sbtn_area_ha": 60.0,
            "status": "ok",
            "total_area_ha": 100.0,
            "window_end": "2026-01-07",
            "window_end_mode": "custom",
            "window_start": "2026-01-03",
            "window_start_mode": "custom",
            "wire_state": "Complete",
        },
        {
            "_has_alerts_row": True,
            "alert_area_ha": None,
            "area_deviation": None,
            "area_ha_target": None,
            "area_not_reconciled": False,
            "centroid_lat": 3.1,
            "centroid_lon": -72.2,
            "error": None,
            "alerts_own_status": "ok",
            "alerts_own_error": None,
            "post2020_own_status": "ok",
            "post2020_own_error": None,
            "error_code": None,
            "error_codes": None,
            "explanation": None,
            "jrc_alert_area_ha": None,
            "jrc_area_ha": 55.0,
            "load_order": 2,
            "location_id": 2,
            "name": "Loc 2",
            "sbtn_alert_area_ha": None,
            "sbtn_area_ha": 60.0,
            "status": "ok",
            "total_area_ha": 100.0,
            "window_end": None,
            "window_end_mode": None,
            "window_start": None,
            "window_start_mode": None,
            "wire_state": "Stale",
        },
        {
            "_has_alerts_row": True,
            "alert_area_ha": None,
            "area_deviation": None,
            "area_ha_target": None,
            "area_not_reconciled": False,
            "centroid_lat": 3.1,
            "centroid_lon": -72.2,
            "error": None,
            "alerts_own_status": "ok",
            "alerts_own_error": None,
            "post2020_own_status": "ok",
            "post2020_own_error": None,
            "error_code": None,
            "error_codes": None,
            "explanation": None,
            "jrc_alert_area_ha": None,
            "jrc_area_ha": 55.0,
            "load_order": 3,
            "location_id": 3,
            "name": "Loc 3",
            "sbtn_alert_area_ha": None,
            "sbtn_area_ha": 60.0,
            "status": "ok",
            "total_area_ha": 100.0,
            "window_end": None,
            "window_end_mode": None,
            "window_start": None,
            "window_start_mode": None,
            "wire_state": "Processing",
        },
        {
            "_has_alerts_row": True,
            "alert_area_ha": None,
            "area_deviation": None,
            "area_ha_target": None,
            "area_not_reconciled": False,
            "centroid_lat": 3.1,
            "centroid_lon": -72.2,
            "error": None,
            "alerts_own_status": "error",
            "alerts_own_error": None,
            "post2020_own_status": "ok",
            "post2020_own_error": None,
            "error_code": "LEGACY_UNCODED",
            "error_codes": ["LEGACY_UNCODED"],
            "explanation": "This location failed and the reason was not recorded in a form we can classify.",
            "jrc_alert_area_ha": None,
            "jrc_area_ha": 55.0,
            "load_order": 4,
            "location_id": 4,
            "name": "Loc 4",
            "sbtn_alert_area_ha": None,
            "sbtn_area_ha": 60.0,
            "status": "error",
            "total_area_ha": 100.0,
            "window_end": None,
            "window_end_mode": None,
            "window_start": None,
            "window_start_mode": None,
            "wire_state": "Failed",
        },
        {
            "_has_alerts_row": False,
            "alert_area_ha": None,
            "area_deviation": None,
            "area_ha_target": None,
            "area_not_reconciled": False,
            "centroid_lat": 3.1,
            "centroid_lon": -72.2,
            "error": None,
            "alerts_own_status": None,
            "alerts_own_error": None,
            "post2020_own_status": "ok",
            "post2020_own_error": None,
            "error_code": None,
            "error_codes": None,
            "explanation": None,
            "jrc_alert_area_ha": None,
            "jrc_area_ha": 55.0,
            "load_order": 5,
            "location_id": 5,
            "name": "Loc 5",
            "sbtn_alert_area_ha": None,
            "sbtn_area_ha": 60.0,
            "status": "pending",
            "total_area_ha": 100.0,
            "window_end": None,
            "window_end_mode": None,
            "window_start": None,
            "window_start_mode": None,
            "wire_state": "Idle",
        },
    ],
}


def _normalize_custom_window_result(result: dict) -> dict:
    rows = [dict(r) for r in result.get("rows", [])]
    for row in rows:
        row.pop("excluded_count", None)
        row.pop("aggregate_scope", None)
        row.pop("percent_computable", None)
    rows.sort(
        key=lambda r: (
            r.get("load_order") if r.get("load_order") is not None else r.get("location_id"),
            r.get("location_id"),
        )
    )
    return {
        "alerts_analysis_date": str(result.get("alerts_analysis_date")) if result.get("alerts_analysis_date") is not None else None,
        "alerts_dataset_version": result.get("alerts_dataset_version"),
        "rows": rows,
    }


def test_custom_window_location_filter_none_matches_frozen_baseline(tmp_path):
    conn, _db_path = _mk_conn(tmp_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        start = "2026-01-03"
        end = "2026-01-07"
        out = queries.reaggregate_alerts_custom_window(
            conn,
            list_id,
            alert_day_number_from_iso(start),
            alert_day_number_from_iso(end),
            start,
            end,
            location_id=None,
        )

        normalized = _normalize_custom_window_result(out)
        assert normalized == RT_A5_BASELINE_CUSTOM_WINDOW

        # Negative control: any semantic drift in any field must break equality.
        mutated = {**RT_A5_BASELINE_CUSTOM_WINDOW}
        mutated_rows = [dict(r) for r in mutated["rows"]]
        mutated_rows[0]["alert_area_ha"] = 999.0
        mutated["rows"] = mutated_rows
        assert normalized != mutated
    finally:
        conn.close()


def test_custom_window_location_filter_scopes_to_one_row_or_zero(tmp_path):
    conn, _db_path = _mk_conn(tmp_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        start = "2026-01-03"
        end = "2026-01-07"
        start_day = alert_day_number_from_iso(start)
        end_day = alert_day_number_from_iso(end)

        all_rows = queries.reaggregate_alerts_custom_window(
            conn,
            list_id,
            start_day,
            end_day,
            start,
            end,
        )
        by_id = {int(r["location_id"]): r for r in all_rows["rows"]}

        one = queries.reaggregate_alerts_custom_window(
            conn,
            list_id,
            start_day,
            end_day,
            start,
            end,
            location_id=1,
        )
        assert len(one["rows"]) == 1
        one_row = one["rows"][0]
        assert int(one_row["location_id"]) == 1
        assert one_row["wire_state"] == by_id[1]["wire_state"]
        for key in (
            "alert_area_ha",
            "sbtn_alert_area_ha",
            "jrc_alert_area_ha",
            "window_start",
            "window_end",
        ):
            assert one_row.get(key) == by_id[1].get(key)

        # A sentinel or roster-absent id filters to zero rows./roster-absent id filters to zero rows.
        sentinel = queries.reaggregate_alerts_custom_window(
            conn,
            list_id,
            start_day,
            end_day,
            start,
            end,
            location_id=-1,
        )
        assert sentinel["rows"] == []
    finally:
        conn.close()


def test_get_location_detail_scoped_requires_both_start_end(tmp_path):
    conn, _db_path = _mk_conn(tmp_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        with pytest.raises(ValueError, match="start_day/end_day must be provided together"):
            queries.get_location_detail(
                conn,
                list_id,
                1,
                years=[2021],
                start_day=alert_day_number_from_iso("2026-01-03"),
            )
    finally:
        conn.close()


def test_get_location_detail_scoped_zero_bins_pins_gate_state(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    cfg = _cfg(db_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        start = "2026-01-02"
        end = "2026-01-02"
        start_day = alert_day_number_from_iso(start)
        end_day = alert_day_number_from_iso(end)

        scoped = queries.reaggregate_alerts_custom_window(
            conn,
            list_id,
            start_day,
            end_day,
            start,
            end,
            cfg,
            location_id=1,
        )
        assert len(scoped["rows"]) == 1
        scoped_row = scoped["rows"][0]

        detail = queries.get_location_detail(
            conn,
            list_id,
            1,
            cfg=cfg,
            start_day=start_day,
            end_day=end_day,
        )
        assert detail is not None
        assert detail["alert_area_ha"] is None
        assert detail["sbtn_alert_area_ha"] is None
        assert detail["jrc_alert_area_ha"] is None
        assert detail["alerts_wire_state"] == scoped_row["wire_state"]
    finally:
        conn.close()


def test_get_location_detail_scoped_roster_absent_guard_no_index_error(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    cfg = _cfg(db_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        # Synthetic seeded state only: the -1 aggregate row is normally in-memory.
        _insert_post(conn, list_id, -1, status="ok")
        _insert_alert(conn, list_id, -1, status="ok", area=9.0)

        start = "2026-01-03"
        end = "2026-01-07"
        start_day = alert_day_number_from_iso(start)
        end_day = alert_day_number_from_iso(end)

        scoped = queries.reaggregate_alerts_custom_window(
            conn,
            list_id,
            start_day,
            end_day,
            start,
            end,
            cfg,
            location_id=-1,
        )
        assert scoped["rows"] == []

        _expected_vals, expected_wire = queries.reaggregate_location_from_bins(
            conn,
            list_id,
            -1,
            {
                "alert_area_ha": None,
                "sbtn_alert_area_ha": None,
                "jrc_alert_area_ha": None,
                "_has_bin_data": False,
            },
            {"status": "ok"},
            start,
            end,
        )

        detail = queries.get_location_detail(
            conn,
            list_id,
            -1,
            cfg=cfg,
            start_day=start_day,
            end_day=end_day,
        )
        assert detail is not None
        assert detail["alert_area_ha"] is None
        assert detail["sbtn_alert_area_ha"] is None
        assert detail["jrc_alert_area_ha"] is None
        assert detail["window_start"] is None
        assert detail["window_end"] is None
        assert detail["alerts_wire_state"] == expected_wire
    finally:
        conn.close()
