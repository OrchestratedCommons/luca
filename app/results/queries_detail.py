# SPDX-License-Identifier: Apache-2.0

"""Per-location detail and window re-aggregation reads; queries.py re-exports them."""
import json

from app.results import alerts_dates, area_check, centroid
from app.results.drivers import DRIVER_KEYS


def reaggregate_location_from_bins(
    conn,
    list_id: str,
    location_id: int,
    windowed_values: dict,
    base_row: dict,
    window_start,
    window_end,
    *,
    state: str | None = None,
) -> tuple[dict, str]:
    has_bin_data = bool(windowed_values.get("_has_bin_data", True))
    gate_input = {
        "status": base_row.get("status"),
        "alert_area_ha": windowed_values.get("alert_area_ha"),
        "sbtn_alert_area_ha": windowed_values.get("sbtn_alert_area_ha"),
        "jrc_alert_area_ha": windowed_values.get("jrc_alert_area_ha"),
        "window_start": window_start if has_bin_data else None,
        "window_end": window_end if has_bin_data else None,
    }
    return _gate_alert_values(conn, list_id, location_id, gate_input, state=state)


def reaggregate_alerts_custom_window(
    conn,
    list_id: str,
    start_day: int,
    end_day: int,
    window_start,
    window_end,
    cfg=None,
    location_id: int | None = None,
) -> dict:
    cur = conn.execute(
        """
        WITH roster AS (
            SELECT list_id, location_id
            FROM alerts_results
            WHERE list_id = ?
              AND location_id >= 0
              AND (? IS NULL OR location_id = ?)
            UNION
            SELECT list_id, location_id
            FROM post2020_results
            WHERE list_id = ?
              AND location_id >= 0
              AND (? IS NULL OR location_id = ?)
        )
        SELECT
            r.location_id,
            COALESCE(ar.load_order, p.load_order, r.location_id) AS load_order,
            COALESCE(ar.name, p.name) AS name,
            COALESCE(ar.status, p.status, 'pending') AS status,
            COALESCE(ar.error, p.error) AS error,
            ar.status AS alerts_own_status,
            ar.error AS alerts_own_error,
            p.status AS post2020_own_status,
            p.error AS post2020_own_error,
            COALESCE(ar.total_area_ha, p.total_area_ha, 0.0) AS total_area_ha,
            CASE
                WHEN COUNT(b.day_number) = 0 THEN NULL
                ELSE COALESCE(SUM(b.alert_area_ha), 0.0)
            END AS alert_area_ha,
            CASE
                WHEN COUNT(b.day_number) = 0 THEN NULL
                ELSE COALESCE(SUM(b.sbtn_alert_area_ha), 0.0)
            END AS sbtn_alert_area_ha,
            CASE
                WHEN COUNT(b.day_number) = 0 THEN NULL
                ELSE COALESCE(SUM(b.jrc_alert_area_ha), 0.0)
            END AS jrc_alert_area_ha,
            COUNT(b.day_number) AS _bins_in_window,
            p.centroid_lat,
            p.centroid_lon,
            p.geometry_geojson,   -- only to derive a centroid a pre-fix commit left NULL; dropped below
            COALESCE(p.sbtn_area_ha, 0.0) AS sbtn_area_ha,
            COALESCE(p.jrc_area_ha, 0.0) AS jrc_area_ha,
            COALESCE(ar.area_ha_target, p.area_ha_target) AS area_ha_target,
            COALESCE(ar.area_deviation, p.area_deviation) AS area_deviation,
            CASE WHEN ar.location_id IS NULL THEN FALSE ELSE TRUE END AS _has_alerts_row
        FROM roster r
        LEFT JOIN alerts_results ar
          ON ar.list_id = r.list_id AND ar.location_id = r.location_id
        LEFT JOIN post2020_results p
          ON p.list_id = r.list_id AND p.location_id = r.location_id
        LEFT JOIN alert_day_bins b
          ON b.list_id = r.list_id
         AND b.location_id = r.location_id
         AND b.day_number BETWEEN ? AND ?
         AND (? IS NULL OR b.location_id = ?)
        GROUP BY
            r.location_id,
            COALESCE(ar.load_order, p.load_order, r.location_id),
            COALESCE(ar.name, p.name),
            COALESCE(ar.status, p.status, 'pending'),
            COALESCE(ar.error, p.error),
            ar.status,
            ar.error,
            p.status,
            p.error,
            COALESCE(ar.total_area_ha, p.total_area_ha, 0.0),
            p.centroid_lat,
            p.centroid_lon,
            p.geometry_geojson,
            COALESCE(p.sbtn_area_ha, 0.0),
            COALESCE(p.jrc_area_ha, 0.0),
            COALESCE(ar.area_ha_target, p.area_ha_target),
            COALESCE(ar.area_deviation, p.area_deviation),
            CASE WHEN ar.location_id IS NULL THEN FALSE ELSE TRUE END
        ORDER BY COALESCE(ar.load_order, p.load_order, r.location_id), r.location_id
        """,
        [
            list_id,
            location_id,
            location_id,
            list_id,
            location_id,
            location_id,
            start_day,
            end_day,
            location_id,
            location_id,
        ],
    )

    # One batch resolution; a location absent from the map falls back to the per-location resolver.
    # Materialise first: the connection is the cursor, so another query would replace it.
    fetched = _rows(cur)
    centroid.fill_row_centroids(fetched)
    for row in fetched:
        row.pop("geometry_geojson", None)   # derived value taken; the alerts payload stays lean
    roster_state = integrity.finished_state_map(conn, list_id, analysis="alerts")

    rows: list[dict] = []
    for row in fetched:
        row = _attach_area_check(row, cfg)
        bins_in_window = int(row.pop("_bins_in_window") or 0)
        has_bin_data = bins_in_window > 0

        gated_values, wire_state = reaggregate_location_from_bins(
            conn,
            list_id,
            int(row["location_id"]),
            {
                "alert_area_ha": row.get("alert_area_ha"),
                "sbtn_alert_area_ha": row.get("sbtn_alert_area_ha"),
                "jrc_alert_area_ha": row.get("jrc_alert_area_ha"),
                "_has_bin_data": has_bin_data,
            },
            row,
            window_start,
            window_end,
            state=roster_state.get(int(row["location_id"])),
        )
        for key in ALERT_VALUE_KEYS:
            row[key] = gated_values.get(key)

        if any(row.get(k) is not None for k in ("alert_area_ha", "sbtn_alert_area_ha", "jrc_alert_area_ha")):
            row["window_start"] = window_start
            row["window_end"] = window_end

        row["wire_state"] = wire_state
        if row.get("window_start") is not None and row.get("window_end") is not None:
            row["window_start_mode"] = "custom"
            row["window_end_mode"] = "custom"
        else:
            row["window_start_mode"] = None
            row["window_end_mode"] = None

        row = _attach_roster_error_projection(row)
        rows.append(row)

    roster_ids = _union_roster_ids(conn, list_id, location_id=location_id)
    classification = classify(roster_ids, roster_state, rows)
    projected = project(classification, rows, roster_ids, roster_state=roster_state)

    prov = conn.execute(
        "SELECT processed_date, dataset_version FROM lists WHERE list_id = ?",
        [list_id],
    ).fetchone()
    return {
        "aggregate": projected["aggregate"],
        "rows": projected["rows"],
        "pending": projected["pending"],
        "total": projected["total"],
        "alerts_analysis_date": prov[0] if prov else None,
        "alerts_dataset_version": prov[1] if prov else None,
    }


def get_location_detail(
    conn,
    list_id: str,
    loc_id: int,
    years: list[int] | None = None,
    cfg=None,
    *,
    start_day: int | None = None,
    end_day: int | None = None,
) -> dict | None:
    """Identity + post2020 + alerts detail for one location (union roster aware)."""
    if years is None:
        from app.config import loss_years, load_config
        years = loss_years(load_config().analysis)

    if (start_day is None) != (end_day is None):
        raise ValueError("start_day/end_day must be provided together")

    pcur = conn.execute(
        "SELECT * FROM post2020_results WHERE list_id = ? AND location_id = ?",
        [list_id, loc_id],
    )
    prows = _rows(pcur)

    acur = conn.execute(
        """
        SELECT status, error, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha, window_start, window_end,
               window_end_mode, load_order, name
        FROM alerts_results
        WHERE list_id = ? AND location_id = ?
        """,
        [list_id, loc_id],
    )
    arows = _rows(acur)

    if not prows and not arows:
        return None

    p = _attach_dominant(prows[0], cfg) if prows else None
    if p is not None:
        # A list committed before the bridge computed centroids: derive it from the geometry it stores.
        centroid.fill_row_centroids([p])
    a = arows[0] if arows else None
    if a is not None:
        from app.results import window  # lazy: window reads app.core lazily too
        window.correct_row_ends(conn, cfg, list_id, [a])   # a run-date end reads as the recorded version's last day

    post2020_error_code, post2020_error_codes, post2020_explanation = _project_error_fields(
        p.get("status") if p else None,
        p.get("error") if p else None,
    )
    alerts_error_code, alerts_error_codes, alerts_explanation = _project_error_fields(
        a.get("status") if a else None,
        a.get("error") if a else None,
    )

    prov = conn.execute(
        "SELECT processed_date, dataset_version FROM lists WHERE list_id = ?",
        [list_id],
    ).fetchone()
    pd = prov[0] if prov else None
    dv = prov[1] if prov else None

    post_state = integrity.resolve_object_state(conn, list_id, loc_id, analysis="post2020")
    post_wire_state = integrity.to_wire(post_state)

    if start_day is None and end_day is None:
        gate_input = {
            "status": a.get("status") if a else None,
            "alert_area_ha": a.get("alert_area_ha") if a else None,
            "sbtn_alert_area_ha": a.get("sbtn_alert_area_ha") if a else None,
            "jrc_alert_area_ha": a.get("jrc_alert_area_ha") if a else None,
            "window_start": a.get("window_start") if a else None,
            "window_end": a.get("window_end") if a else None,
        }
        gated_alerts, alerts_wire_state = _gate_alert_values(
            conn,
            list_id,
            loc_id,
            gate_input,
        )
    else:
        scoped = reaggregate_alerts_custom_window(
            conn,
            list_id,
            start_day,
            end_day,
            alerts_dates.iso_from_alert_day_number(start_day),
            alerts_dates.iso_from_alert_day_number(end_day),
            cfg,
            location_id=loc_id,
        )
        rows = scoped.get("rows") or []
        if not rows:
            gate_input = {
                "status": a.get("status") if a else None,
                "alert_area_ha": None,
                "sbtn_alert_area_ha": None,
                "jrc_alert_area_ha": None,
                "window_start": None,
                "window_end": None,
            }
            gated_alerts, alerts_wire_state = _gate_alert_values(
                conn,
                list_id,
                loc_id,
                gate_input,
            )
        else:
            row = rows[0]
            gated_alerts = {k: row.get(k) for k in ALERT_VALUE_KEYS}
            alerts_wire_state = row.get("wire_state")

    detail = {
        "location_id": loc_id,
        "name": (p.get("name") if p else None) or (a.get("name") if a else None),
        "load_order": (p.get("load_order") if p else None) or (a.get("load_order") if a else None),
        "status": (p.get("status") if p else None) or (a.get("status") if a else None),
        "annotation": p.get("annotation") if p else None,
        "centroid_lat": p.get("centroid_lat") if p else None,
        "centroid_lon": p.get("centroid_lon") if p else None,
        "geometry_geojson": json.loads(p.get("geometry_geojson")) if p and p.get("geometry_geojson") else None,
        "post2020_analysis_date": pd,
        "post2020_dataset_version": dv,
        "alerts_analysis_date": pd,
        "alerts_dataset_version": dv,
        "alerts_wire_state": alerts_wire_state,
        "post2020_wire_state": post_wire_state,
        "post2020_error_code": post2020_error_code,
        "post2020_error_codes": post2020_error_codes,
        "post2020_explanation": post2020_explanation,
        "alerts_error_code": alerts_error_code,
        "alerts_error_codes": alerts_error_codes,
        "alerts_explanation": alerts_explanation,
        "alert_area_ha": gated_alerts.get("alert_area_ha"),
        "sbtn_alert_area_ha": gated_alerts.get("sbtn_alert_area_ha"),
        "jrc_alert_area_ha": gated_alerts.get("jrc_alert_area_ha"),
        "window_start": str(gated_alerts["window_start"]) if gated_alerts.get("window_start") else None,
        "window_end": str(gated_alerts["window_end"]) if gated_alerts.get("window_end") else None,
    }

    if p is None:
        detail.update(
            {
                "total_area_ha": None,
                "sbtn_area_ha": None,
                "jrc_area_ha": None,
                "loss_by_year_sbtn": None,
                "loss_by_year_jrc": None,
                "drivers": None,
                "dominant_driver": None,
                "dominant_driver_key": None,
                "dominant_share": None,
                "is_mixed": None,
                "is_none": None,
                "is_tie": None,
                "area_ha_target": None,
                "area_deviation": None,
                "area_not_reconciled": None,
            }
        )
        return detail

    if post_state != integrity.COMPLETE:
        detail.update(
            {
                "total_area_ha": None,
                "sbtn_area_ha": None,
                "jrc_area_ha": None,
                "loss_by_year_sbtn": None,
                "loss_by_year_jrc": None,
                "drivers": None,
                "dominant_driver": None,
                "dominant_driver_key": None,
                "dominant_share": None,
                "is_mixed": None,
                "is_none": None,
                "is_tie": None,
                "area_ha_target": None,
                "area_deviation": None,
                "area_not_reconciled": None,
            }
        )
        return detail

    detail.update(
        {
            "total_area_ha": p.get("total_area_ha") or 0.0,
            "sbtn_area_ha": p.get("sbtn_area_ha") or 0.0,
            "jrc_area_ha": p.get("jrc_area_ha") or 0.0,
            "loss_by_year_sbtn": {y: p.get(f"sbtn_loss_{y}") or 0.0 for y in years},
            "loss_by_year_jrc": {y: p.get(f"jrc_loss_{y}") or 0.0 for y in years},
            "drivers": {k: p.get(f"driver_{k}_ha") or 0.0 for k in DRIVER_KEYS},
            "dominant_driver": p.get("dominant_driver"),
            "dominant_driver_key": p.get("dominant_driver_key"),
            "dominant_share": p.get("dominant_share"),
            "is_mixed": p.get("is_mixed"),
            "is_none": p.get("is_none"),
            "is_tie": p.get("is_tie"),
            "area_ha_target": p.get("area_ha_target"),
            "area_deviation": p.get("area_deviation"),
            "area_not_reconciled": area_check.verdict(p, cfg),
        }
    )
    return detail


def reaggregate_from_bins(conn, list_id: str, start_day: int, end_day: int, cfg=None) -> dict:
    """Instant re-aggregation from precomputed day-bins: pure DuckDB, no dataset scan.
    Returns {'aggregate': {...}|None, 'rows': [{location_id, alert_area_ha, ...}, ...]}.
    Sums are COALESCEd to 0.0."""
    # Rows with details left-joined from alerts_results
    cur = conn.execute("""
        SELECT ar.location_id, ar.load_order, ar.name, ar.status, ar.error, ar.total_area_ha,
               COALESCE(SUM(b.alert_area_ha), 0.0)      AS alert_area_ha,
               COALESCE(SUM(b.sbtn_alert_area_ha), 0.0) AS sbtn_alert_area_ha,
               COALESCE(SUM(b.jrc_alert_area_ha), 0.0)  AS jrc_alert_area_ha,
               p.centroid_lat, p.centroid_lon,
               p.geometry_geojson,   -- only to derive a centroid a pre-fix commit left NULL; dropped below
               COALESCE(p.sbtn_area_ha, 0.0) AS sbtn_area_ha,
               COALESCE(p.jrc_area_ha, 0.0) AS jrc_area_ha,
               -- The not-reconciled mark must survive a custom alerts window.
               -- NULL-preserving (no COALESCE): NULL = "no analytic target" = no mark.
               ar.area_ha_target, ar.area_deviation
        FROM alerts_results ar
        LEFT JOIN alert_day_bins b ON ar.list_id = b.list_id AND ar.location_id = b.location_id AND b.day_number BETWEEN ? AND ?
        LEFT JOIN v_post2020_display p ON ar.list_id = p.list_id AND ar.location_id = p.location_id
        WHERE ar.list_id = ?
        GROUP BY ar.location_id, ar.load_order, ar.name, ar.status, ar.error, ar.total_area_ha,
                 p.centroid_lat, p.centroid_lon, p.geometry_geojson, p.sbtn_area_ha, p.jrc_area_ha,
                 ar.area_ha_target, ar.area_deviation
        ORDER BY ar.load_order
    """, [start_day, end_day, list_id])
    rows = []
    for row in _rows(cur):
        row = _attach_area_check(row, cfg)
        row = _attach_error_projection(row)
        rows.append(row)
    centroid.fill_row_centroids(rows)
    for row in rows:
        row.pop("geometry_geojson", None)   # derived value taken; the re-aggregated rows stay lean

    # Aggregate over the full window
    agg_totals = conn.execute("""
        SELECT SUM(total_area_ha), SUM(sbtn_area_ha), SUM(jrc_area_ha)
        FROM (
            SELECT ar.location_id, ar.total_area_ha, p.sbtn_area_ha, p.jrc_area_ha
            FROM alerts_results ar
            LEFT JOIN v_post2020_display p ON ar.list_id = p.list_id AND ar.location_id = p.location_id
            WHERE ar.list_id = ? AND ar.status = 'ok'
        )
    """, [list_id]).fetchone()

    agg_sums = conn.execute("""
        SELECT COALESCE(SUM(alert_area_ha), 0.0)      AS alert_area_ha,
               COALESCE(SUM(sbtn_alert_area_ha), 0.0) AS sbtn_alert_area_ha,
               COALESCE(SUM(jrc_alert_area_ha), 0.0)  AS jrc_alert_area_ha
        FROM alert_day_bins
        WHERE list_id = ? AND day_number BETWEEN ? AND ?
    """, [list_id, start_day, end_day]).fetchone()

    aggregate = None
    if agg_sums:
        total_area = agg_totals[0] if agg_totals else 0.0
        sbtn_area = agg_totals[1] if agg_totals else 0.0
        jrc_area = agg_totals[2] if agg_totals else 0.0
        aggregate = {
            "location_id": -1,
            "load_order": -1,
            "name": "All locations",
            "status": "ok",
            "error": None,
            "total_area_ha": total_area or 0.0,
            "alert_area_ha": agg_sums[0],
            "sbtn_alert_area_ha": agg_sums[1],
            "jrc_alert_area_ha": agg_sums[2],
            "centroid_lat": None,
            "centroid_lon": None,
            "sbtn_area_ha": sbtn_area or 0.0,
            "jrc_area_ha": jrc_area or 0.0,
            # The 'All locations' aggregate has no single requested size, so no
            # analytic target and never a mark (mirrors v_alerts_display / v_post2020_display).
            "area_ha_target": None,
            "area_deviation": None,
            "area_not_reconciled": False,
            "error_code": None,
            "error_codes": None,
            "explanation": None,
        }
    return {"aggregate": aggregate, "rows": rows}


# Imported last: integrity and queries import each other and queries loads this module at its own end,
# so these names are only bound once their defining modules have run (they are used at call time only).
from app.results import integrity  # noqa: E402
from app.results.queries_lists import _rows  # noqa: E402
from app.results.queries import (  # noqa: E402
    ALERT_VALUE_KEYS,
    _attach_area_check,
    _attach_dominant,
    _attach_error_projection,
    _attach_roster_error_projection,
    _gate_alert_values,
    _project_error_fields,
    _union_roster_ids,
    classify,
    project,
)
