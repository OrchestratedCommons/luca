# SPDX-License-Identifier: Apache-2.0
import json
import re
from pathlib import Path

import duckdb
import pytest
from pydantic import ValidationError

from app.api import schemas
from app.api.routers import detail as detail_router
from app.api.routers import lists as lists_router
from app.api.routers import maps, preflight
from app.config import AppConfig, DatasetConfig, OutputConfig
from app.core import viz_worker
from app.results import export, queries
from app.results import integrity as integrity_mod
from app.results.schema import init_db

pytestmark = pytest.mark.register


def _mk_conn(tmp_path, *, list_id: str = "display-001"):
    db_path = tmp_path / "display.duckdb"
    if db_path.exists():
        db_path.unlink()
    conn = duckdb.connect(str(db_path))
    init_db(conn)
    conn.execute(
        """
        INSERT INTO lists (list_id, name, location_count, analyses, processed_date, dataset_version)
        VALUES (?, 'Display List', 0, ['post2020','alerts'], '2026-08-05', 'v1')
        """,
        [list_id],
    )
    return conn, str(db_path)


def _insert_post(conn, list_id: str, loc_id: int, *, status: str = "ok", geometry: str | None = None):
    conn.execute(
        """
        INSERT INTO post2020_results (
            list_id, location_id, load_order, name, status, error,
            centroid_lat, centroid_lon, geometry_geojson,
            total_area_ha, sbtn_area_ha, jrc_area_ha,
            sbtn_loss_ha, jrc_loss_ha,
            sbtn_loss_2021, jrc_loss_2021,
            driver_perm_agric_ha, driver_hard_commod_ha, driver_shift_cult_ha,
            driver_logging_ha, driver_wildfire_ha, driver_settle_infra_ha, driver_other_nat_ha
        ) VALUES (?, ?, ?, ?, ?, NULL, 3.1, -72.2, ?, 100.0, 60.0, 55.0, 12.0, 11.0,
                  2.0, 1.0, 3.0, 2.0, 1.0, 0.5, 0.3, 0.2, 0.1)
        """,
        [list_id, loc_id, loc_id, f"Loc {loc_id}", status, geometry],
    )


def _insert_alert(conn, list_id: str, loc_id: int, *, status: str = "ok", area: float = 5.0):
    conn.execute(
        """
        INSERT INTO alerts_results (
            list_id, location_id, load_order, name, status, error,
            total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
            window_start, window_end
        ) VALUES (?, ?, ?, ?, ?, NULL, 100.0, ?, ?, ?, DATE '2026-01-01', DATE '2026-01-31')
        """,
        [list_id, loc_id, loc_id, f"Loc {loc_id}", status, area, area / 2, area / 3],
    )


def _cfg(db_path: str) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path=db_path),
    )


LIST_ID = "display-001"
KEYSET_PRE_DPB: tuple[str, ...] = ()
KEYSET_DPB = (
    "excluded_count",
    "aggregate_scope",
    "percent_computable",
    "error_code",
    "explanation",
)
PRE_KEYS_POST2020 = (
    "location_id", "name", "load_order", "status", "error",
    "centroid_lat", "centroid_lon", "total_area_ha", "sbtn_area_ha", "jrc_area_ha",
    "sbtn_loss_ha", "jrc_loss_ha", "sbtn_loss_by_year", "jrc_loss_by_year",
    "driver_perm_agric_ha", "driver_hard_commod_ha", "driver_shift_cult_ha",
    "driver_logging_ha", "driver_wildfire_ha", "driver_settle_infra_ha", "driver_other_nat_ha",
    "dominant_driver", "dominant_driver_key", "dominant_share",
    "is_mixed", "is_none", "is_tie", "sbtn_flag", "jrc_flag",
    "area_ha_target", "area_deviation", "area_not_reconciled", "wire_state",
)
PRE_KEYS_ALERTS = (
    "location_id", "name", "load_order", "status", "error",
    "centroid_lat", "centroid_lon", "total_area_ha", "sbtn_area_ha", "jrc_area_ha",
    "alert_area_ha", "sbtn_alert_area_ha", "jrc_alert_area_ha",
    "window_start", "window_start_mode", "window_end", "window_end_mode",
    "area_ha_target", "area_deviation", "area_not_reconciled", "wire_state",
)


def _wire_roster(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    for loc in (1, 2, 3, 4):
        _insert_post(conn, LIST_ID, loc, status="error" if loc == 2 else "ok")
    for loc in (1, 3, 4):
        _insert_alert(conn, LIST_ID, loc)
    return conn, _cfg(db_path)


def _analysis_pre_keys(analysis: str) -> tuple[str, ...]:
    return PRE_KEYS_POST2020 if analysis == "post2020" else PRE_KEYS_ALERTS


def _analysis_expected_rows(analysis: str) -> int:
    return 4


def _results_with_objects(tmp_path, analysis: str):
    conn, cfg = _wire_roster(tmp_path)
    try:
        out = lists_router.results(
            LIST_ID,
            analysis,
            start=None,
            end=None,
            format="hectares",
            page=1,
            sort=None,
            conn=conn,
            cfg=cfg,
        )
        assert out.aggregate is not None
        objs = [r.model_dump() for r in out.rows] + [out.aggregate.model_dump()]
        return out, objs
    finally:
        conn.close()


def _assert_non_vacuity(analysis: str, out) -> None:
    assert len(out.rows) == _analysis_expected_rows(analysis)
    assert out.aggregate is not None


def _assert_projection_fields(obj: dict) -> None:
    for key in ("excluded_count", "aggregate_scope", "percent_computable"):
        assert key in obj

    if obj.get("location_id") == -1:
        assert obj["excluded_count"] is None or isinstance(obj["excluded_count"], int)
        assert obj["aggregate_scope"] in (None, "all", "disclosed_subset")
        assert obj["percent_computable"] is None or isinstance(obj["percent_computable"], float)
    else:
        assert obj["excluded_count"] is None
        assert obj["aggregate_scope"] is None
        assert obj["percent_computable"] is None

    assert "error_code" in obj
    assert "explanation" in obj
    if obj.get("status") == "error":
        assert obj["error_code"] is not None
        assert obj["explanation"] is not None
    else:
        assert obj["error_code"] is None
        assert obj["explanation"] is None


def test_consumer_api_alerts_includes_non_alert_members_and_roster_totals(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    cfg = _cfg(db_path)
    try:
        _insert_post(conn, "display-001", 1, status="ok")
        _insert_alert(conn, "display-001", 1, status="ok", area=9.0)
        _insert_post(conn, "display-001", 2, status="ok")  # post2020-only

        out = lists_router.results(
            "display-001",
            "alerts",
            start=None,
            end=None,
            format="hectares",
            page=1,
            sort=None,
            conn=conn,
            cfg=cfg,
        )
        ids = [r.location_id for r in out.rows]
        assert ids == [1, 2]

        row2 = next(r for r in out.rows if r.location_id == 2)
        assert row2.wire_state == "Idle"
        assert row2.error is None

        assert out.pending == 1
        assert out.total == 2
        assert out.aggregate is not None
        assert out.aggregate.alert_area_ha is None
        assert out.aggregate.excluded_count == 0
        assert out.aggregate.aggregate_scope is None
        assert out.aggregate.percent_computable is None
    finally:
        conn.close()


def test_not_computed_no_alert_row_renders_pending_not_error(tmp_path):
    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 2, status="error")  # alerts row absent; alerts finished-state is NotComputed

        assert integrity_mod.resolve_object_state(conn, "display-001", 2, analysis="alerts") == integrity_mod.NOT_COMPUTED

        out = queries.get_alerts_results(conn, "display-001")
        by_id = {int(r["location_id"]): r for r in out["rows"]}

        assert by_id[2]["_has_alerts_row"] is False
        assert by_id[2]["wire_state"] == "Idle"
        assert by_id[2]["status"] == "pending"
        assert by_id[2]["error"] is None
        assert by_id[2]["error_code"] is None
        assert by_id[2]["explanation"] is None
    finally:
        conn.close()


def test_pending_unknown_accounting_withholds_alerts_aggregate(tmp_path):
    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 1, status="ok")
        _insert_alert(conn, "display-001", 1, status="ok", area=9.0)
        _insert_post(conn, "display-001", 2, status="error")  # alerts row absent; alerts finished-state is NotComputed

        out = queries.get_alerts_results(conn, "display-001")

        roster_ids = queries._union_roster_ids(conn, "display-001")
        roster_state = integrity_mod.finished_state_map(conn, "display-001", analysis="alerts")
        classification = queries.classify(roster_ids, roster_state, out["rows"])

        contributors = [loc_id for loc_id, c in classification.items() if c == queries.ALERTS_CLASS_CONTRIBUTOR]
        pending = [loc_id for loc_id, c in classification.items() if c == queries.ALERTS_CLASS_PENDING]
        unknown = [loc_id for loc_id, c in classification.items() if c == queries.ALERTS_CLASS_UNKNOWN]

        assert contributors == [1]
        assert pending == [2]
        assert unknown == []

        assert out["pending"] == 1
        assert out["total"] == 2
        assert out["aggregate"] is not None
        assert out["aggregate"]["wire_state"] == "Idle"
        assert out["aggregate"]["alert_area_ha"] is None
        assert out["aggregate"]["aggregate_scope"] is None
        assert out["aggregate"]["percent_computable"] is None
    finally:
        conn.close()


def test_consumer_build_alerts_csv_filters_non_alert_members(tmp_path):
    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 1, status="ok")
        _insert_alert(conn, "display-001", 1, status="ok", area=9.0)
        _insert_post(conn, "display-001", 2, status="ok")  # post2020-only

        no_range = export.build_alerts_csv(conn, "display-001", [2021, 2022, 2023, 2024, 2025])
        no_range_rows = no_range.split("\r\n")[1:]
        assert len(no_range_rows) == 1
        assert no_range_rows[0].split(",")[0] == "1"
    finally:
        conn.close()


def test_consumer_build_post2020_csv_keeps_post2020_roster(tmp_path):
    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 1, status="ok")
        _insert_post(conn, "display-001", 2, status="ok")

        csv = export.build_post2020_csv(conn, "display-001", [2021, 2022, 2023, 2024, 2025])
        rows = csv.split("\r\n")[1:]
        ids = [row.split(",")[0] for row in rows]
        assert ids == ["1", "2"]
    finally:
        conn.close()


def test_alerts_results_union_fail_closed_and_marker(tmp_path):
    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 1, status="ok")
        _insert_alert(conn, "display-001", 1, status="ok", area=9.0)

        _insert_post(conn, "display-001", 2, status="pending")  # post2020-only union member

        _insert_post(conn, "display-001", 3, status="ok")
        _insert_alert(conn, "display-001", 3, status="ok", area=7.0)
        conn.execute(
            "INSERT INTO viz_status (list_id, location_id, status) VALUES ('display-001', 3, 'Stale')"
        )

        out = queries.get_alerts_results(conn, "display-001")
        ids = {r["location_id"] for r in out["rows"]}
        assert ids == {1, 2, 3}

        by_id = {r["location_id"]: r for r in out["rows"]}
        assert by_id[1]["wire_state"] == "Complete"
        assert by_id[1]["alert_area_ha"] is not None

        assert by_id[2]["wire_state"] == "Idle"
        assert by_id[2]["alert_area_ha"] is None

        assert by_id[3]["wire_state"] == "Stale"
        assert by_id[3]["alert_area_ha"] is None

        assert out["pending"] == 2
        assert out["total"] == 3
        assert out["aggregate"]["alert_area_ha"] is None
    finally:
        conn.close()


def test_post2020_results_non_complete_rows_are_blanked_and_marked(tmp_path):
    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 1, status="ok")
        _insert_post(conn, "display-001", 2, status="pending")
        _insert_alert(conn, "display-001", 3, status="ok", area=2.0)  # alerts-only member -> pending in aggregate

        out = queries.get_post2020_results(conn, "display-001")
        by_id = {r["location_id"]: r for r in out["rows"]}

        assert by_id[1]["wire_state"] == "Complete"
        assert by_id[1]["total_area_ha"] == 100.0

        assert by_id[2]["wire_state"] == "Idle"
        assert by_id[2]["total_area_ha"] is None
        assert by_id[2]["sbtn_loss_by_year"] is None

        assert out["pending"] == 2
        assert out["total"] == 3
        assert out["aggregate"]["total_area_ha"] is None
    finally:
        conn.close()


def test_post2020_gate_display_false_retains_view_aggregate_shape(tmp_path):
    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 1, status="ok")
        _insert_post(conn, "display-001", 2, status="ok")

        out = queries.get_post2020_results(conn, "display-001", gate_display=False)
        assert out["aggregate"] is not None
        assert out["aggregate"]["location_id"] == -1
        assert out["aggregate"]["name"] == "All locations"
        assert out["pending"] is None
        assert out["total"] is None

        row = out["rows"][0]
        assert "dominant_driver" in row
        assert "sbtn_flag" in row
        assert "jrc_flag" in row
    finally:
        conn.close()


def test_post2020_aggregate_contributor_requires_status_ok(monkeypatch, tmp_path):
    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 1, status="ok")
        _insert_post(conn, "display-001", 2, status="error")

        monkeypatch.setattr(
            integrity_mod,
            "finished_state_map",
            lambda *_args, **_kwargs: {1: integrity_mod.COMPLETE, 2: integrity_mod.COMPLETE},
        )

        out = queries.get_post2020_results(conn, "display-001")
        assert out["total"] == 2
        assert out["pending"] == 1
        assert out["aggregate"]["total_area_ha"] is None
    finally:
        conn.close()


def test_location_detail_union_and_present_non_complete_geometry_preserved(tmp_path):
    conn, _db = _mk_conn(tmp_path)
    geom = json.dumps(
        {
            "type": "Polygon",
            "coordinates": [[[-72.3, 3.0], [-72.1, 3.0], [-72.1, 3.2], [-72.3, 3.2], [-72.3, 3.0]]],
        }
    )
    try:
        _insert_alert(conn, "display-001", 10, status="ok", area=4.0)  # alerts-only
        _insert_post(conn, "display-001", 11, status="pending", geometry=geom)  # post-only, present non-complete

        a_only = queries.get_location_detail(conn, "display-001", 10)
        assert a_only is not None
        assert a_only["total_area_ha"] is None
        assert a_only["centroid_lat"] is None
        assert a_only["geometry_geojson"] is None
        assert a_only["post2020_wire_state"] == "Idle"

        p_only = queries.get_location_detail(conn, "display-001", 11)
        assert p_only is not None
        assert p_only["alert_area_ha"] is None
        assert p_only["alerts_wire_state"] == "Idle"
        assert p_only["geometry_geojson"] is not None
        assert p_only["centroid_lat"] == 3.1
        assert p_only["total_area_ha"] is None
        assert p_only["post2020_wire_state"] == "Idle"
    finally:
        conn.close()


def test_detail_alert_gate_reads_status_input(monkeypatch, tmp_path):
    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 1, status="ok")
        _insert_alert(conn, "display-001", 1, status="error", area=12.0)

        real_resolve = integrity_mod.resolve_object_state

        def _force_complete(c, list_id, location_id, *, analysis="alerts"):
            if analysis == "alerts":
                return integrity_mod.COMPLETE
            return real_resolve(c, list_id, location_id, analysis=analysis)

        monkeypatch.setattr(integrity_mod, "resolve_object_state", _force_complete)

        detail = queries.get_location_detail(conn, "display-001", 1)
        assert detail is not None
        assert detail["alerts_wire_state"] == "Complete"
        assert detail["alert_area_ha"] is None
        assert detail["sbtn_alert_area_ha"] is None
        assert detail["jrc_alert_area_ha"] is None
    finally:
        conn.close()


def test_gate_alerts_eligibility_is_invoked_on_complete_rows(monkeypatch, tmp_path):
    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 1, status="ok")
        _insert_alert(conn, "display-001", 1, status="error", area=12.0)

        calls = []
        real_elig = queries.gate_alerts_eligibility

        def _elig_spy(status, values):
            calls.append(status)
            return real_elig(status, values)

        real_fsm = integrity_mod.finished_state_map

        def _force_complete(c, list_id, *, analysis="alerts"):
            states = real_fsm(c, list_id, analysis=analysis)
            if analysis == "alerts":
                return {k: integrity_mod.COMPLETE for k in states}
            return states

        monkeypatch.setattr(queries, "gate_alerts_eligibility", _elig_spy)
        monkeypatch.setattr(integrity_mod, "finished_state_map", _force_complete)

        out = queries.get_alerts_results(conn, "display-001")
        assert calls == ["error"]
        row = out["rows"][0]
        assert row["wire_state"] == "Complete"
        assert row["alert_area_ha"] is None
    finally:
        conn.close()


def test_invocation_guard_outer_gate_and_batch_predicate(monkeypatch, tmp_path):
    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 1, status="ok")
        _insert_alert(conn, "display-001", 1, status="ok", area=6.0)

        gate_calls = []
        real_gate = integrity_mod.gate_location_alert_values

        def _gate_spy(*args, **kwargs):
            gate_calls.append((args[1], args[2], kwargs.get("analysis")))
            return real_gate(*args, **kwargs)

        monkeypatch.setattr(integrity_mod, "gate_location_alert_values", _gate_spy)

        fsm_calls = {"n": 0}
        real_fsm = integrity_mod.finished_state_map

        def _fsm_spy(*args, **kwargs):
            fsm_calls["n"] += 1
            return real_fsm(*args, **kwargs)

        monkeypatch.setattr(integrity_mod, "finished_state_map", _fsm_spy)

        queries.get_alerts_results(conn, "display-001")
        queries.get_location_detail(conn, "display-001", 1)
        queries.get_post2020_results(conn, "display-001")

        assert len(gate_calls) >= 2
        assert fsm_calls["n"] >= 1
        assert all(call[2] == "alerts" for call in gate_calls)
    finally:
        conn.close()


def test_geometry_only_consumers_unaffected(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    cfg = _cfg(db_path)
    geom = json.dumps(
        {
            "type": "Polygon",
            "coordinates": [[[-72.3, 3.0], [-72.1, 3.0], [-72.1, 3.2], [-72.3, 3.2], [-72.3, 3.0]]],
        }
    )

    try:
        _insert_post(conn, "display-001", 1, status="pending", geometry=geom)
        _insert_alert(conn, "display-001", 1, status="ok", area=3.0)

        # Exercise every consumer of get_location_detail.
        d = detail_router.location_detail("display-001", 1, conn=conn, cfg=cfg)
        assert d.geometry_geojson is not None

        with pytest.raises(integrity_mod.ExportBlocked):
            export.build_location_detail_csv(conn, "display-001", 1, [2021, 2022, 2023, 2024, 2025])

        est, _budget, _state = maps._footprint_for_location(cfg, conn, "display-001", 1)
        assert est > 0

        pf = preflight.location_preflight("display-001", 1, conn=conn, cfg=cfg)
        assert pf.cell_count > 0

        # `viz_worker._location_geometry` is the one geometry reader on the viz path and is asserted here.
        geom_for_worker, reason = viz_worker._location_geometry(cfg, conn, "display-001", 1)
        assert geom_for_worker is not None
        assert reason is None

        # Failing negative control: remove geometry and assert consumers detect no-geometry path.
        conn.execute(
            "UPDATE post2020_results SET geometry_geojson = NULL WHERE list_id = 'display-001' AND location_id = 1"
        )

        est2, _budget2, state2 = maps._footprint_for_location(cfg, conn, "display-001", 1)
        assert est2 == 0
        assert state2 == "within"

        pf2 = preflight.location_preflight("display-001", 1, conn=conn, cfg=cfg)
        assert pf2.cell_count == 0

        geom_for_worker2, reason2 = viz_worker._location_geometry(cfg, conn, "display-001", 1)
        assert geom_for_worker2 is None
        assert reason2 == viz_worker.REASON_NO_GEOMETRY
    finally:
        conn.close()


def test_schema_widening_serializes_withheld_rows_and_new_fields_optional(tmp_path):
    # New fields are optional defaults.
    default_alert_row = schemas.AlertsRow(location_id=1)
    assert default_alert_row.total_area_ha is None
    assert default_alert_row.sbtn_area_ha is None
    assert default_alert_row.jrc_area_ha is None
    assert default_alert_row.area_not_reconciled is None
    schemas.Post2020Row(location_id=1)
    schemas.LocationDetail(location_id=1)
    schemas.AlertsResponse(list_id="x")
    schemas.Post2020Response(list_id="x")

    conn, _db = _mk_conn(tmp_path)
    try:
        _insert_post(conn, "display-001", 1, status="pending")
        _insert_alert(conn, "display-001", 1, status="ok", area=7.0)

        alerts = queries.get_alerts_results(conn, "display-001")
        post = queries.get_post2020_results(conn, "display-001")
        detail = queries.get_location_detail(conn, "display-001", 1)

        alert_row = dict(alerts["rows"][0])
        alert_row["window_start"] = str(alert_row["window_start"]) if alert_row.get("window_start") else None
        alert_row["window_end"] = str(alert_row["window_end"]) if alert_row.get("window_end") else None
        schemas.AlertsRow(**alert_row)
        schemas.Post2020Row(**{k: v for k, v in post["rows"][0].items() if k in schemas.Post2020Row.model_fields})
        schemas.LocationDetail(**detail)
    finally:
        conn.close()


def test_projection_fields_follow_status_gate(tmp_path):
    for analysis in ("post2020", "alerts"):
        out, objs = _results_with_objects(tmp_path, analysis)
        _assert_non_vacuity(analysis, out)
        for obj in objs:
            _assert_projection_fields(obj)


@pytest.mark.parametrize("analysis", ["post2020", "alerts"])
def test_exactly_five_added_keys(tmp_path, analysis):
    out, objs = _results_with_objects(tmp_path, analysis)
    _assert_non_vacuity(analysis, out)
    pre_keys = set(_analysis_pre_keys(analysis))
    for obj in objs:
        added = {k for k in obj if k not in pre_keys}
        assert added == set(KEYSET_DPB)
        _assert_projection_fields(obj)


def test_membership_not_get_semantics(tmp_path):
    _out, objs = _results_with_objects(tmp_path, "post2020")
    obj = objs[0]
    assert "excluded_count" in obj

    missing_key_probe = dict(obj)
    missing_key_probe.pop("excluded_count")

    assert missing_key_probe.get("excluded_count") is None
    assert "excluded_count" not in missing_key_probe


def test_sixth_field_reds_nothing_else(tmp_path):
    for analysis in ("post2020", "alerts"):
        _out, objs = _results_with_objects(tmp_path, analysis)
        pre_keys = set(_analysis_pre_keys(analysis))
        for obj in objs:
            added = set(obj) - pre_keys
            assert added == set(KEYSET_DPB)


def test_empty_roster_reds_non_vacuity(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    cfg = _cfg(db_path)
    try:
        out = lists_router.results(
            LIST_ID,
            "post2020",
            start=None,
            end=None,
            format="hectares",
            page=1,
            sort=None,
            conn=conn,
            cfg=cfg,
        )
    finally:
        conn.close()

    with pytest.raises(AssertionError):
        _assert_non_vacuity("post2020", out)


@pytest.mark.parametrize("analysis", ["post2020", "alerts"])
def test_pre_change_keys_all_present(tmp_path, analysis):
    _out, objs = _results_with_objects(tmp_path, analysis)
    pre_keys = set(_analysis_pre_keys(analysis))
    for obj in objs:
        missing = sorted(pre_keys - set(obj))
        assert not missing, f"missing pre-change keys: {missing}"


def test_removed_pre_change_key_reds(tmp_path):
    _out, objs = _results_with_objects(tmp_path, "post2020")
    row = dict(objs[0])
    row.pop("sbtn_flag")

    with pytest.raises(AssertionError, match="sbtn_flag"):
        missing = sorted(set(PRE_KEYS_POST2020) - set(row))
        assert not missing, f"missing pre-change keys: {missing}"

    with pytest.raises(AssertionError):
        assert len(row) == 38


@pytest.mark.parametrize(
    ("analysis", "expected_count"),
    [("post2020", 38), ("alerts", 26)],
    ids=["post2020-38", "alerts-26"],
)
def test_exact_key_set_cardinality(tmp_path, analysis, expected_count):
    _out, objs = _results_with_objects(tmp_path, analysis)
    expected = set(_analysis_pre_keys(analysis)) | set(KEYSET_DPB)
    for obj in objs:
        assert set(obj) == expected
        assert len(obj) == expected_count


def test_five_appended_in_keyset_order(tmp_path):
    for analysis in ("post2020", "alerts"):
        out, _objs = _results_with_objects(tmp_path, analysis)
        expected_order = _analysis_pre_keys(analysis) + KEYSET_DPB
        assert tuple(out.rows[0].model_dump().keys()) == expected_order
        assert out.aggregate is not None
        assert tuple(out.aggregate.model_dump().keys()) == expected_order


def test_insertion_before_wire_state_is_red():
    expected = PRE_KEYS_POST2020 + KEYSET_DPB
    wrong = list(PRE_KEYS_POST2020)
    wire_idx = wrong.index("wire_state")
    wrong.insert(wire_idx, KEYSET_DPB[0])
    wrong.extend(KEYSET_DPB[1:])

    with pytest.raises(AssertionError):
        assert tuple(wrong) == expected


def test_allowlist_carries_five_and_drops_sentinel(tmp_path):
    for analysis in ("post2020", "alerts"):
        _out, objs = _results_with_objects(tmp_path, analysis)
        for obj in objs:
            for key in KEYSET_DPB:
                assert key in obj

    post = lists_router._p2020({"location_id": 1, "_sentinel": "drop-me"}, [])
    alerts = lists_router._alerts({"location_id": 1, "_sentinel": "drop-me"})

    assert "_sentinel" not in post.model_dump()
    assert "_sentinel" not in alerts.model_dump()


def test_aggregate_scope_literal_closed():
    for row_type in (schemas.Post2020Row, schemas.AlertsRow):
        with pytest.raises(ValidationError):
            row_type(location_id=1, aggregate_scope="whole")

        assert row_type(location_id=1, aggregate_scope="all").aggregate_scope == "all"
        assert row_type(location_id=1, aggregate_scope="disclosed_subset").aggregate_scope == "disclosed_subset"
        assert row_type(location_id=1, aggregate_scope=None).aggregate_scope is None


def test_declaring_child_populates_status_error_rows(tmp_path):
    for analysis in ("post2020", "alerts"):
        _out, objs = _results_with_objects(tmp_path, analysis)
        for obj in objs:
            _assert_projection_fields(obj)


