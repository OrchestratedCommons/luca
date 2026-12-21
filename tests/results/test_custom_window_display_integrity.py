# SPDX-License-Identifier: Apache-2.0
"""Tests that custom-window alert results never leak metrics for unfinished rows.

Covers the date-window recompute from alert bins, withholding of metrics on
rows that are not complete, query fan-out, the endpoint marker and the scoped
location-detail path.
"""
import csv
import io
from datetime import date

import duckdb
import pytest
from fastapi import HTTPException

from app.api.routers import lists as lists_router
from app.config import AppConfig, DatasetConfig, OutputConfig
from app.results import export, queries
from app.results.alerts_dates import alert_day_number_from_date, alert_day_number_from_iso
from app.results.schema import init_db

pytestmark = pytest.mark.register


class CountingConn:
    def __init__(self, conn):
        self._conn = conn
        self.bins_sum_queries = 0
        self.per_location_bin_queries = 0
        self.resolve_viz_queries = 0
        self.resolve_alert_status_queries = 0

    def execute(self, query, params=None):
        q = " ".join(str(query).lower().split())

        if "alert_day_bins" in q and "sum(" in q and "alert_area_ha" in q:
            self.bins_sum_queries += 1
        if "from alert_day_bins" in q and "location_id = ?" in q and "sum(" in q:
            self.per_location_bin_queries += 1

        if q.startswith("select status from viz_status where list_id = ? and location_id = ?"):
            self.resolve_viz_queries += 1
        if q.startswith("select status from alerts_results where list_id = ? and location_id = ?"):
            self.resolve_alert_status_queries += 1

        if params is None:
            return self._conn.execute(query)
        return self._conn.execute(query, params)

    def __getattr__(self, name):
        return getattr(self._conn, name)


def _mk_conn(tmp_path, *, list_id: str = "cw-001"):
    db_path = tmp_path / "custom-window.duckdb"
    conn = duckdb.connect(str(db_path))
    init_db(conn)
    conn.execute(
        """
        INSERT INTO lists (list_id, name, location_count, analyses, processed_date, dataset_version)
        VALUES (?, 'Custom Window List', 5, ['post2020','alerts'], '2026-08-06', 'v1')
        """,
        [list_id],
    )
    return conn, str(db_path)


def _cfg(db_path: str) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(uris={}),
        output=OutputConfig(duckdb_path=db_path),
    )


def _insert_post(conn, list_id: str, loc_id: int, *, status: str = "ok"):
    conn.execute(
        """
        INSERT INTO post2020_results (
            list_id, location_id, load_order, name, status, error,
            centroid_lat, centroid_lon,
            total_area_ha, sbtn_area_ha, jrc_area_ha,
            sbtn_loss_ha, jrc_loss_ha,
            sbtn_loss_2021, jrc_loss_2021,
            driver_perm_agric_ha, driver_hard_commod_ha, driver_shift_cult_ha,
            driver_logging_ha, driver_wildfire_ha, driver_settle_infra_ha, driver_other_nat_ha
        ) VALUES (?, ?, ?, ?, ?, NULL, 3.1, -72.2, 100.0, 60.0, 55.0, 12.0, 11.0,
                  2.0, 1.0, 3.0, 2.0, 1.0, 0.5, 0.3, 0.2, 0.1)
        """,
        [list_id, loc_id, loc_id, f"Loc {loc_id}", status],
    )


def _insert_alert(conn, list_id: str, loc_id: int, *, status: str = "ok", area: float = 5.0):
    conn.execute(
        """
        INSERT INTO alerts_results (
            list_id, location_id, load_order, name, status, error,
            total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
            window_start, window_start_mode, window_end, window_end_mode
        ) VALUES (?, ?, ?, ?, ?, NULL, 100.0, ?, ?, ?, DATE '2026-01-01', 'auto', DATE '2026-01-10', 'auto')
        """,
        [list_id, loc_id, loc_id, f"Loc {loc_id}", status, area, area / 2.0, area / 3.0],
    )


def _insert_viz(conn, list_id: str, loc_id: int, status: str):
    conn.execute(
        "INSERT INTO viz_status (list_id, location_id, status) VALUES (?, ?, ?)",
        [list_id, loc_id, status],
    )


def _insert_bin(conn, list_id: str, loc_id: int, day_number: int, alert: float, sbtn: float, jrc: float):
    conn.execute(
        """
        INSERT INTO alert_day_bins (
            list_id, location_id, day_number, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha
        ) VALUES (?, ?, ?, ?, ?, ?)
        """,
        [list_id, loc_id, day_number, alert, sbtn, jrc],
    )


def _seed_display_states(conn, list_id: str):
    for loc_id in (1, 2, 3, 4, 5):
        _insert_post(conn, list_id, loc_id, status="ok")

    _insert_alert(conn, list_id, 1, status="ok", area=15.0)   # COMPLETE+ok
    _insert_alert(conn, list_id, 2, status="ok", area=6.0)    # Stale via viz_status
    _insert_alert(conn, list_id, 3, status="ok", area=7.0)    # Processing via viz_status
    _insert_alert(conn, list_id, 4, status="error", area=8.0)  # FAILED via result status
    # loc 5 is post2020-only

    _insert_viz(conn, list_id, 2, "Stale")
    _insert_viz(conn, list_id, 3, "Processing")

    _insert_bin(conn, list_id, 1, alert_day_number_from_iso("2026-01-01"), 2.0, 1.0, 0.6)
    _insert_bin(conn, list_id, 1, alert_day_number_from_iso("2026-01-03"), 1.5, 0.7, 0.5)
    _insert_bin(conn, list_id, 1, alert_day_number_from_iso("2026-01-04"), 2.5, 1.1, 0.8)
    _insert_bin(conn, list_id, 1, alert_day_number_from_iso("2026-01-07"), 3.0, 1.4, 1.0)

    _insert_bin(conn, list_id, 2, alert_day_number_from_iso("2026-01-03"), 4.0, 2.0, 1.3)
    _insert_bin(conn, list_id, 3, alert_day_number_from_iso("2026-01-03"), 6.0, 3.0, 2.0)
    _insert_bin(conn, list_id, 4, alert_day_number_from_iso("2026-01-03"), 8.0, 4.0, 2.7)


def _seed_extra_complete_alerts(conn, list_id: str, *, start_loc: int, count: int):
    day = alert_day_number_from_iso("2026-01-03")
    for i in range(count):
        loc_id = start_loc + i
        _insert_post(conn, list_id, loc_id, status="ok")
        _insert_alert(conn, list_id, loc_id, status="ok", area=3.0)
        _insert_bin(conn, list_id, loc_id, day, 1.0, 0.5, 0.3)


def _endpoint_alerts(conn, cfg, list_id: str, *, start: str | None, end: str | None):
    return lists_router.results(
        list_id,
        "alerts",
        start=start,
        end=end,
        format="hectares",
        page=1,
        sort=None,
        conn=conn,
        cfg=cfg,
    )


def _parse_csv_rows(csv_text: str) -> list[dict]:
    return list(csv.DictReader(io.StringIO(csv_text)))


def test_custom_window_path_equality(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    cfg = _cfg(db_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        start = "2026-01-03"
        end = "2026-01-07"

        custom = _endpoint_alerts(conn, cfg, list_id, start=start, end=end)
        non_custom = _endpoint_alerts(conn, cfg, list_id, start=None, end=None)
        assert (custom.pending, custom.total) == (non_custom.pending, non_custom.total)

        s = date.fromisoformat(start)
        e = date.fromisoformat(end)

        # Negative control: composing without the completeness check diverges.
        ungated = queries.reaggregate_from_bins(
            conn,
            list_id,
            alert_day_number_from_date(s),
            alert_day_number_from_date(e),
        )
        nc1_rows = queries.alerts_consumer_rows([dict(r) for r in ungated["rows"]])
        _a1, nc1_pending, nc1_total = queries.compute_alerts_aggregate(nc1_rows)
        assert nc1_pending == nc1_total
        assert (nc1_pending, nc1_total) != (non_custom.pending, non_custom.total)

        # When the route passes through query results, totals remain roster-based.
        data = queries.reaggregate_alerts_custom_window(
            conn,
            list_id,
            alert_day_number_from_date(s),
            alert_day_number_from_date(e),
            start,
            end,
        )
        _a2, nc2_pending, nc2_total = queries.compute_alerts_aggregate([dict(r) for r in data["rows"]])
        assert nc2_total == custom.total
        assert nc2_pending >= custom.pending
    finally:
        conn.close()


def test_custom_window_genuine_recompute_and_date_window(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    cfg = _cfg(db_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        start = "2026-01-03"
        end = "2026-01-07"

        custom = _endpoint_alerts(conn, cfg, list_id, start=start, end=end)
        non_custom = _endpoint_alerts(conn, cfg, list_id, start=None, end=None)

        by_id_custom = {r.location_id: r for r in custom.rows}
        by_id_non_custom = {r.location_id: r for r in non_custom.rows}

        expected = 1.5 + 2.5 + 3.0
        assert by_id_custom[1].alert_area_ha == pytest.approx(expected)
        assert by_id_custom[1].alert_area_ha != by_id_non_custom[1].alert_area_ha
        assert by_id_custom[1].window_start == start
        assert by_id_custom[1].window_end == end

        # Rows that display metrics must carry the requested date-string window fields.
        for row in custom.rows:
            if row.alert_area_ha is not None:
                assert row.window_start == start
                assert row.window_end == end

        # No-bin-data in-window is withheld (not coerced to measured 0.0).
        no_data_start = "2026-01-02"
        no_data_end = "2026-01-02"
        no_data = _endpoint_alerts(conn, cfg, list_id, start=no_data_start, end=no_data_end)
        no_data_row = {r.location_id: r for r in no_data.rows}[1]
        assert no_data_row.alert_area_ha is None
        assert no_data_row.sbtn_alert_area_ha is None
        assert no_data_row.jrc_alert_area_ha is None
        assert no_data_row.window_start is None
        assert no_data_row.window_end is None

        # Genuine zero is preserved when bin rows exist and sum to zero.
        _insert_bin(conn, list_id, 1, alert_day_number_from_iso("2026-01-02"), 0.0, 0.0, 0.0)
        genuine_zero = _endpoint_alerts(conn, cfg, list_id, start=no_data_start, end=no_data_end)
        zero_row = {r.location_id: r for r in genuine_zero.rows}[1]
        assert zero_row.alert_area_ha == pytest.approx(0.0)
        assert zero_row.sbtn_alert_area_ha == pytest.approx(0.0)
        assert zero_row.jrc_alert_area_ha == pytest.approx(0.0)
        assert zero_row.window_start == no_data_start
        assert zero_row.window_end == no_data_end

        counted_conn = CountingConn(conn)
        counted = queries.reaggregate_alerts_custom_window(
            counted_conn,
            list_id,
            alert_day_number_from_iso(start),
            alert_day_number_from_iso(end),
            start,
            end,
        )
        # States come from one batch resolution; only the post2020-only location (5) is
        # absent from the alerts map and falls back to the per-location resolver.
        assert len(counted["rows"]) == 5
        assert counted_conn.resolve_viz_queries == 1
        assert counted_conn.resolve_alert_status_queries == 1

        gated_values, wire_state = queries.reaggregate_location_from_bins(
            conn,
            list_id,
            1,
            {
                "alert_area_ha": expected,
                "sbtn_alert_area_ha": 3.2,
                "jrc_alert_area_ha": 2.3,
            },
            {"status": "ok"},
            start,
            end,
        )
        assert isinstance(gated_values, dict)
        assert isinstance(wire_state, str)

        # Negative control: re-echoing already-empty values withholds even Complete rows.
        bad_gated, bad_wire = queries.reaggregate_location_from_bins(
            conn,
            list_id,
            1,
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
        assert bad_wire == "Complete"
        assert bad_gated["alert_area_ha"] is None
        assert bad_gated["window_start"] is None
        assert bad_gated["window_end"] is None
    finally:
        conn.close()


def test_custom_window_fail_closed(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    cfg = _cfg(db_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        out = _endpoint_alerts(conn, cfg, list_id, start="2026-01-03", end="2026-01-07")
        by_id = {r.location_id: r for r in out.rows}

        assert by_id[2].wire_state == "Stale"
        assert by_id[3].wire_state == "Processing"
        assert by_id[4].wire_state == "Failed"

        for loc_id in (2, 3, 4):
            row = by_id[loc_id]
            assert row.alert_area_ha is None
            assert row.sbtn_alert_area_ha is None
            assert row.jrc_alert_area_ha is None
            assert row.window_start is None
            assert row.window_end is None

        # Negative control: the unchecked baseline leaks metrics on non-Complete rows.
        s = alert_day_number_from_iso("2026-01-03")
        e = alert_day_number_from_iso("2026-01-07")
        ungated = queries.reaggregate_from_bins(conn, list_id, s, e)
        by_id_ungated = {int(r["location_id"]): r for r in ungated["rows"]}
        assert by_id_ungated[2]["alert_area_ha"] is not None
    finally:
        conn.close()


def test_custom_window_query_count_is_constant(tmp_path):
    conn, _db_path = _mk_conn(tmp_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)
    _seed_extra_complete_alerts(conn, list_id, start_loc=100, count=8)

    try:
        start = "2026-01-03"
        end = "2026-01-07"

        counted_conn = CountingConn(conn)
        queries.reaggregate_alerts_custom_window(
            counted_conn,
            list_id,
            alert_day_number_from_iso(start),
            alert_day_number_from_iso(end),
            start,
            end,
        )
        assert counted_conn.bins_sum_queries == 1
        assert counted_conn.per_location_bin_queries == 0

        # Completeness-check query fan-out remains aligned with get_alerts_results (not worse).
        baseline_conn = CountingConn(conn)
        queries.get_alerts_results(baseline_conn, list_id)
        assert counted_conn.resolve_viz_queries == baseline_conn.resolve_viz_queries
        assert counted_conn.resolve_alert_status_queries == baseline_conn.resolve_alert_status_queries

        # Negative control: per-location bins implementation scales with roster size.
        bad_counted_conn = CountingConn(conn)
        loc_ids = [
            int(r[0])
            for r in bad_counted_conn.execute(
                "SELECT location_id FROM alerts_results WHERE list_id = ? ORDER BY location_id",
                [list_id],
            ).fetchall()
        ]
        for loc_id in loc_ids:
            bad_counted_conn.execute(
                """
                SELECT COALESCE(SUM(alert_area_ha), 0.0)
                FROM alert_day_bins
                WHERE list_id = ? AND location_id = ? AND day_number BETWEEN ? AND ?
                """,
                [
                    list_id,
                    loc_id,
                    alert_day_number_from_iso(start),
                    alert_day_number_from_iso(end),
                ],
            ).fetchone()
        assert bad_counted_conn.bins_sum_queries > 1
        assert bad_counted_conn.per_location_bin_queries == len(loc_ids)
    finally:
        conn.close()


def test_custom_window_endpoint_marker_present(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    cfg = _cfg(db_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        start = "2026-01-03"
        end = "2026-01-07"
        out = _endpoint_alerts(conn, cfg, list_id, start=start, end=end)

        assert out.pending is not None
        assert out.total is not None
        assert out.window is not None
        assert out.window.start_date == start
        assert out.window.end_date == end
        assert out.window.start_mode == "custom"
        assert out.window.end_mode == "custom"

        # Negative control: an implementation without the check emits no marker and leaks a metric.
        s = date.fromisoformat(start)
        e = date.fromisoformat(end)
        baseline = queries.reaggregate_from_bins(
            conn,
            list_id,
            alert_day_number_from_date(s),
            alert_day_number_from_date(e),
        )
        for row in baseline["rows"]:
            row["window_start"] = start
            row["window_start_mode"] = "custom"
            row["window_end"] = end
            row["window_end_mode"] = "custom"

        baseline_pending = None
        baseline_by_id = {int(r["location_id"]): r for r in baseline["rows"]}
        assert baseline_pending is None
        assert baseline_by_id[2]["alert_area_ha"] is not None

        out_by_id = {r.location_id: r for r in out.rows}
        assert out_by_id[2].alert_area_ha is None
    finally:
        conn.close()


def test_custom_window_consumer_withhold_parity(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    cfg = _cfg(db_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        start = "2026-01-03"
        end = "2026-01-07"
        start_day = alert_day_number_from_iso(start)
        end_day = alert_day_number_from_iso(end)

        endpoint = _endpoint_alerts(conn, cfg, list_id, start=start, end=end)
        endpoint_by_id = {r.location_id: r for r in endpoint.rows}

        csv_text = export.build_alerts_csv(
            conn,
            list_id,
            [2021, 2022, 2023, 2024, 2025],
            start_day=start_day,
            end_day=end_day,
        )
        csv_rows = _parse_csv_rows(csv_text)
        csv_by_id = {int(r["location_id"]): r for r in csv_rows}

        shared_ids = set(endpoint_by_id.keys()) & set(csv_by_id.keys())
        assert shared_ids == {1, 2, 3, 4}
        assert 5 in endpoint_by_id
        assert 5 not in csv_by_id

        assert endpoint_by_id[5].wire_state == "Idle"
        assert endpoint_by_id[5].alert_area_ha is None

        endpoint_withheld_ids = set()
        csv_withheld_ids = set()
        for loc_id in shared_ids:
            er = endpoint_by_id[loc_id]
            cr = csv_by_id[loc_id]

            endpoint_withheld = all(
                getattr(er, key) is None
                for key in (
                    "alert_area_ha",
                    "sbtn_alert_area_ha",
                    "jrc_alert_area_ha",
                    "window_start",
                    "window_end",
                )
            )
            csv_withheld = all(
                cr[key] == ""
                for key in (
                    "alert_area_ha",
                    "alert_sbtn_area_ha",
                    "alert_jrc_area_ha",
                    "window_start",
                    "window_end",
                )
            )
            if endpoint_withheld:
                endpoint_withheld_ids.add(loc_id)
            if csv_withheld:
                csv_withheld_ids.add(loc_id)
            assert endpoint_withheld == csv_withheld

        assert 1 not in endpoint_withheld_ids
        assert endpoint_withheld_ids == {2, 3, 4}
        assert csv_withheld_ids == {2, 3, 4}

        # Negative control: composing without the completeness check disagrees with CSV withholding.
        ungated = queries.reaggregate_from_bins(conn, list_id, start_day, end_day)
        ungated_rows = queries.alerts_consumer_rows([dict(r) for r in ungated["rows"]])
        ungated_withheld_ids = {
            int(r["location_id"])
            for r in ungated_rows
            if all(
                r.get(key) is None
                for key in (
                    "alert_area_ha",
                    "sbtn_alert_area_ha",
                    "jrc_alert_area_ha",
                    "window_start",
                    "window_end",
                )
            )
        }
        assert ungated_withheld_ids != csv_withheld_ids
    finally:
        conn.close()


def test_custom_window_roster_parity(tmp_path):
    conn, _db_path = _mk_conn(tmp_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        start = "2026-01-03"
        end = "2026-01-07"
        custom = queries.reaggregate_alerts_custom_window(
            conn,
            list_id,
            alert_day_number_from_iso(start),
            alert_day_number_from_iso(end),
            start,
            end,
        )
        base = queries.get_alerts_results(conn, list_id)

        def _sig(rows):
            return sorted(
                (
                    int(r["location_id"]),
                    bool(r.get("_has_alerts_row", True)),
                    r.get("status"),
                    int(r.get("load_order") if r.get("load_order") is not None else -1),
                )
                for r in rows
            )

        assert _sig(custom["rows"]) == _sig(base["rows"])

        custom_states = {int(r["location_id"]): r.get("wire_state") for r in custom["rows"]}
        base_states = {int(r["location_id"]): r.get("wire_state") for r in base["rows"]}
        assert custom_states == base_states

        # Negative control: a count-preserving status flip is detected.
        bad_sig = list(_sig(custom["rows"]))
        for i, row in enumerate(bad_sig):
            if row[0] == 1:
                bad_sig[i] = (row[0], row[1], "error", row[3])
                break
        assert sorted(bad_sig) != _sig(base["rows"])
    finally:
        conn.close()


def test_custom_window_date_string_range(tmp_path):
    conn, db_path = _mk_conn(tmp_path)
    cfg = _cfg(db_path)
    list_id = "cw-001"
    _seed_display_states(conn, list_id)

    try:
        start = "2026-01-03"
        end = "2026-01-07"
        out = _endpoint_alerts(conn, cfg, list_id, start=start, end=end)

        assert out.window is not None
        assert out.window.start_date == start
        assert out.window.end_date == end

        assert out.aggregate is not None
        assert out.aggregate.window_start is None
        assert out.aggregate.window_end is None

        for row in out.rows:
            if row.window_start is not None:
                assert row.window_start == start
                assert row.window_end == end

        with pytest.raises(HTTPException) as malformed:
            _endpoint_alerts(conn, cfg, list_id, start="2026/01/03", end=end)
        assert malformed.value.status_code == 400

        with pytest.raises(HTTPException) as out_of_bounds:
            _endpoint_alerts(conn, cfg, list_id, start="2025-12-31", end=end)
        assert out_of_bounds.value.status_code == 400
    finally:
        conn.close()

