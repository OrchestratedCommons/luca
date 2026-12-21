# SPDX-License-Identifier: Apache-2.0

"""Copies a run's result rows from the run database into the display tables, and maintains the placeholder
list that stands in for a list while its run is still computing.
"""
from __future__ import annotations
import json
from app.results import centroid, dbconnect, schema
# `utc_naive` is re-exported here so `app.ingest.contract` can normalise run instants without importing
# `app.results.schema` directly: bridge is the one module the ingest contract takes schema surface from.
from app.results.schema import post2020_columns, delete_list_rows, delete_result_rows, insert_list_row, utc_naive


class ListDeleted(Exception):
    """The list was deleted while its in-place update ran: the swap is abandoned and nothing is
    recreated (the caller maps this to the named job error RERUN_LIST_DELETED)."""


def _safe_db_path(p: str) -> str:
    """Reject paths with quotes / control chars before ATTACH interpolation."""
    if "'" in p or any(ord(c) < 32 for c in p):
        raise ValueError(f"unsafe db path for ATTACH: {p!r}")
    return p

def _build_post2020_select_exprs(years: list[int]) -> list[str]:
    exprs = []
    post2020_cols = post2020_columns(years)
    for col in post2020_cols:
        if col == "list_id":
            exprs.append("? AS list_id")
        elif col == "load_order":
            exprs.append("ROW_NUMBER() OVER (ORDER BY run.location_id) - 1 AS load_order")
        elif col in ("centroid_lat", "centroid_lon"):
            # The run table stores the location GEOMETRY, not a centroid: these two are filled from it
            # right after the copy (`_fill_centroids_from_run_geometry`), in the same transaction.
            exprs.append(f"NULL AS {col}")
        elif col.startswith("sbtn_loss_20") or col.startswith("jrc_loss_20"):
            exprs.append(f"run.{col}_ha AS {col}")
        elif col in ("location_id", "name", "status", "error", "geometry_geojson",
                     "total_area_ha", "sbtn_area_ha", "jrc_area_ha", "sbtn_loss_ha", "jrc_loss_ha",
                     "driver_perm_agric_ha", "driver_hard_commod_ha", "driver_shift_cult_ha",
                     "driver_logging_ha", "driver_wildfire_ha", "driver_settle_infra_ha", "driver_other_nat_ha",
                     "annotation",
                     "area_ha_target", "area_deviation"):   # run -> list pass-through
            exprs.append(f"run.{col}")
        else:
            raise ValueError(f"Unknown POST2020_COLUMNS field: {col}")
    return exprs

def _post2020_insert_sql(years: list[int]) -> str:
    post2020_cols = post2020_columns(years)
    post2020_exprs = _build_post2020_select_exprs(years)
    return (
        f"INSERT INTO post2020_results ({', '.join(post2020_cols)}) "
        f"SELECT {', '.join(post2020_exprs)} "
        f"FROM run.run_post2020_results AS run "
        f"WHERE run.run_id = ?"
    )


_ALERTS_INSERT_SQL = """
    INSERT INTO alerts_results (
        list_id, location_id, load_order, name, status, error,
        total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
        window_start, window_start_mode, window_end, window_end_mode,
        area_ha_target, area_deviation)
    SELECT ?, run.location_id,
           ROW_NUMBER() OVER (ORDER BY run.location_id) - 1 AS load_order,
           run.name, run.status, run.error,
           run.total_area_ha, run.alert_area_ha, run.sbtn_alert_area_ha, run.jrc_alert_area_ha,
           CAST(? AS DATE), ?, CAST(? AS DATE), ?,
           run.area_ha_target, run.area_deviation
    FROM run.run_alerts_results AS run
    WHERE run.run_id = ?
"""

_ALERT_BINS_INSERT_SQL = """
    INSERT INTO alert_day_bins (list_id, location_id, day_number,
                                alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha)
    SELECT ?, run.location_id, run.day_number,
           run.alert_area_ha, run.sbtn_alert_area_ha, run.jrc_alert_area_ha
    FROM run.run_alert_day_bins AS run
    WHERE run.run_id = ?
"""


_EF_INSERT_SQL = """
    INSERT INTO ef_results (
        list_id, location_id, load_order, name, status, error,
        total_area_ha, outside_tcl_coverage, area_ha_target, area_deviation, commodity, commodity_code)
    SELECT ?, run.location_id,
           ROW_NUMBER() OVER (ORDER BY run.location_id) - 1 AS load_order,
           run.name, run.status, run.error,
           run.total_area_ha, run.outside_tcl_coverage, run.area_ha_target, run.area_deviation,
           run.commodity, run.commodity_code
    FROM run.run_ef_results AS run
    WHERE run.run_id = ?
"""

_EF_BINS_INSERT_SQL = """
    INSERT INTO ef_loss_year_bins (list_id, location_id, gas, loss_year, mgco2e)
    SELECT ?, run.location_id, run.gas, run.loss_year, run.mgco2e
    FROM run.run_ef_loss_year_bins AS run
    WHERE run.run_id = ?
"""

_EF_TARGET_YEAR_SUMS_INSERT_SQL = """
    INSERT INTO ef_target_year_sums (list_id, location_id, gas, year, mgco2e)
    SELECT ?, run.location_id, run.gas, run.year, run.mgco2e
    FROM run.run_ef_target_year_sums AS run
    WHERE run.run_id = ?
"""

_EF_HAS_YIELD = ("EXISTS (SELECT 1 FROM ef_yield y WHERE y.list_id = ef_results.list_id "
                 "AND y.location_id = ef_results.location_id AND y.yield_kg_ha IS NOT NULL)")


def refresh_ef_yield_status(con, list_id: str) -> None:
    """An ef location with no yield at all is `yield_needed` (finished, no factor); one that has a yield is `ok`.
    Called after the copy and by whatever writes a yield; a status of `error` or `pending` is never touched."""
    con.execute(f"UPDATE ef_results SET status = 'yield_needed' "
                f"WHERE list_id = ? AND status = 'ok' AND NOT {_EF_HAS_YIELD}", [list_id])
    con.execute(f"UPDATE ef_results SET status = 'ok' "
                f"WHERE list_id = ? AND status = 'yield_needed' AND {_EF_HAS_YIELD}", [list_id])


def write_ef_yields(con, list_id: str, rows) -> None:
    """`rows`: (location_id, year, yield_kg_ha) tuples, replacing any stored value for the same location and year."""
    con.executemany("INSERT OR REPLACE INTO ef_yield (list_id, location_id, year, yield_kg_ha) VALUES (?, ?, ?, ?)",
                    [[list_id, int(loc), int(year), y] for loc, year, y in rows])


def _fill_centroids_from_run_geometry(con, run_id: str, list_id: str) -> None:
    """`centroid_lat`/`centroid_lon` for the list's `ok` rows, from the run row's own geometry.

    The run table carries `geometry_geojson` and no centroid, so the copy cannot carry one through: it is
    computed here, once per committed run, with the one definition `app.results.centroid` owns (the
    centroid of the AOI in WGS84 - a point location's disc centres on the point). An error row keeps
    NULL: a failed location has no computed marker.
    """
    rows = con.execute(
        "SELECT location_id, geometry_geojson FROM run.run_post2020_results "
        "WHERE run_id = ? AND status = 'ok' AND geometry_geojson IS NOT NULL",
        [run_id],
    ).fetchall()
    values = []
    for loc_id, raw in rows:
        lat, lon = centroid.centroid_latlon(raw)
        if lat is not None:
            values.append([lat, lon, list_id, loc_id])
    if values:
        con.executemany(
            "UPDATE post2020_results SET centroid_lat = ?, centroid_lon = ? "
            "WHERE list_id = ? AND location_id = ?",
            values,
        )


def _copy_run_rows(con, run_id: str, list_id: str, window: dict, years: list[int]) -> None:
    """The run DB's result rows -> the display tables for `list_id`. ONE place both the copy commit and the
    in-place swap copy rows through, so the two can never disagree about the column mapping."""
    con.execute(_post2020_insert_sql(years), [list_id, run_id])
    _fill_centroids_from_run_geometry(con, run_id, list_id)
    con.execute(_ALERTS_INSERT_SQL, [
        list_id, window["start_date"], window["start_mode"],
        window["end_date"], window["end_mode"], run_id])
    con.execute(_ALERT_BINS_INSERT_SQL, [list_id, run_id])


def _copy_ef_rows(con, run_id: str, list_id: str, *, keep_live_yields: bool = False) -> None:
    """The run's ef rows -> the display ef tables, for a list that opted in only (a separate step from
    `_copy_run_rows`, whose post2020/alerts shape is unchanged).

    `keep_live_yields` (the in-place swap): the run's `run_ef_yield` is the snapshot taken at run start, so a live
    `ef_yield` row that differs from it was PATCHed during the run and wins; every other row takes the run's value.
    Factors are formed at read time from the yield, so none is recomputed."""
    skip = ("AND NOT EXISTS (SELECT 1 FROM ef_yield AS live WHERE live.list_id = ? AND live.location_id = run.location_id "
            "AND live.year = run.year AND live.yield_kg_ha IS DISTINCT FROM run.yield_kg_ha) " if keep_live_yields else "")
    con.execute(_EF_INSERT_SQL, [list_id, run_id])
    # A run halted inside the ef pass has no ef row for the plots it did not reach: they get the same pending identity
    # row a rerun's placeholder carries (NOT_COMPUTED, no number), so the ef tab lists every plot.
    con.execute(
        "INSERT INTO ef_results (list_id, location_id, load_order, name, status, area_ha_target) "
        "SELECT p.list_id, p.location_id, p.load_order, p.name, 'pending', p.area_ha_target FROM post2020_results p "
        "WHERE p.list_id = ? AND p.location_id >= 0 AND NOT EXISTS ("
        "SELECT 1 FROM ef_results e WHERE e.list_id = p.list_id AND e.location_id = p.location_id)", [list_id])
    con.execute(_EF_BINS_INSERT_SQL, [list_id, run_id])
    # a run DB written by an older version has no such table: nothing to carry, and the reader falls back to the bins
    if con.execute("SELECT 1 FROM duckdb_tables() WHERE database_name = 'run' AND table_name = 'run_ef_target_year_sums'"
                   ).fetchone() is not None:
        con.execute(_EF_TARGET_YEAR_SUMS_INSERT_SQL, [list_id, run_id])
    con.execute("INSERT OR REPLACE INTO ef_yield (list_id, location_id, year, yield_kg_ha) "
                "SELECT ?, run.location_id, run.year, run.yield_kg_ha FROM run.run_ef_yield AS run WHERE run.run_id = ? " + skip,
                [list_id, run_id] + ([list_id] if keep_live_yields else []))
    refresh_ef_yield_status(con, list_id)


def _copy_s3_rows(con, run_id: str, list_id: str, list_name: str | None = None) -> None:
    """The run's analysis S3 measurement -> the display `s3_metering`, APPENDING only the run's rows not already stored
    for (list_id, run_id, phase): s3_metering is permanent history, so nothing is deleted or updated here, and
    bridging the same run twice stores it once. The price each row was billed at rides with it (a run DB from an older
    build has none: NULL, priced and marked estimated by the reader). `list_name` None = the list's current name."""
    if con.execute("SELECT 1 FROM duckdb_tables() WHERE database_name = 'run' AND table_name = 'run_s3_metering'"
                   ).fetchone() is None:
        return   # a run DB written by an older version has no such table: nothing to carry
    if list_name is None:
        found = con.execute("SELECT name FROM lists WHERE list_id = ?", [list_id]).fetchone()
        list_name = found[0] if found else None
    have = {r[0] for r in con.execute(
        "SELECT column_name FROM duckdb_columns() WHERE database_name = 'run' AND table_name = 'run_s3_metering'"
    ).fetchall()}
    prices = ", ".join(f"run.{c}" if c in have else "NULL" for c in ("get_per_1000", "list_per_1000",
                                                                    "transfer_per_gb", "cost_usd", "price_label"))
    con.execute(f"""
        INSERT INTO s3_metering (list_id, run_id, phase, dataset, op, requests, bytes,
                                 get_per_1000, list_per_1000, transfer_per_gb, cost_usd, price_label, list_name)
        SELECT ?, run.run_id, run.phase, run.dataset, run.op, run.requests, run.bytes, {prices}, ?
        FROM run.run_s3_metering AS run
        WHERE run.run_id = ?
          AND NOT EXISTS (SELECT 1 FROM s3_metering AS kept
                          WHERE kept.list_id = ? AND kept.run_id = run.run_id AND kept.phase = run.phase)
    """, [list_id, list_name, run_id, list_id])


def _run_provenance(con, run_id: str) -> tuple[str | None, str | None]:
    """Provenance from the run record: (processed_date, dataset_version)."""
    prov = con.execute(
        "SELECT CAST(finished_at AS DATE), dataset_versions FROM run.runs WHERE run_id = ?",
        [run_id]).fetchone()
    processed_date = str(prov[0]) if prov and prov[0] is not None else None
    if prov and prov[1] is not None:
        dv = prov[1]
        dataset_version = json.dumps(dv) if isinstance(dv, (dict, list)) else str(dv)
    else:
        dataset_version = None
    return processed_date, dataset_version


def seed_pending_list(con, list_id: str, list_name: str, commodity: str | None, rows, run_started_at=None,
                      ef_commodity: dict | None = None) -> None:
    """A rerun's new list, visible at once in the NORMAL processing state: identity rows with status
    'pending' (no metric, so nothing is shown and no export is permitted) and the lists row INCOMPLETE 0/N. The job's
    commit replaces all of it through bridge_run_to_list (delete-then-insert per list_id).
    `rows`: (location_id, load_order, name, geometry_geojson, area_ha_target, annotation) of the original list.
    `run_started_at` is the instant the rerun was accepted (the placeholder carries it until the commit).
    `ef_commodity` ({location_id: {display, code}}; None = the origin did not opt in to the ef analysis): the placeholder
    then also carries pending ef identity rows, so the new list's ef tab shows its processing state."""
    con.execute("BEGIN")
    try:
        delete_list_rows(con, list_id)
        con.executemany(
            "INSERT INTO post2020_results (list_id, location_id, load_order, name, status, geometry_geojson, area_ha_target) "
            "VALUES (?, ?, ?, ?, 'pending', ?, ?)",
            [[list_id, r[0], r[1], r[2], r[3], r[4]] for r in rows],
        )
        con.executemany(
            "INSERT INTO alerts_results (list_id, location_id, load_order, name, status, area_ha_target) "
            "VALUES (?, ?, ?, ?, 'pending', ?)",
            [[list_id, r[0], r[1], r[2], r[4]] for r in rows],
        )
        if ef_commodity is not None:
            con.executemany(
                "INSERT INTO ef_results (list_id, location_id, load_order, name, status, area_ha_target, "
                "commodity, commodity_code) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)",
                [[list_id, r[0], r[1], r[2], r[4], (ef_commodity.get(int(r[0])) or {}).get("display"),
                  (ef_commodity.get(int(r[0])) or {}).get("code")] for r in rows],
            )
        insert_list_row(con, list_id, list_name, commodity, analyses=("post2020", "alerts"),
                        status="INCOMPLETE", computed=0, total=len(rows), run_started_at=run_started_at)
        if ef_commodity is not None:
            con.execute("UPDATE lists SET analyses = list_append(analyses, 'ef') WHERE list_id = ?", [list_id])
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def update_pending_progress(con, list_id: str, computed: int, total: int | None = None) -> None:
    """A rerun's INCOMPLETE placeholder advances the `computed` counter `GET /lists` serves as locations
    reach a terminal state, instead of freezing at 0 until the commit. Only a row still in the INCOMPLETE processing
    state is touched: a committed, removed or otherwise rewritten list is never updated by a straggling worker."""
    con.execute(
        "UPDATE lists SET computed = ?, total = COALESCE(?, total) "
        "WHERE list_id = ? AND status = 'INCOMPLETE'",
        [computed, total, list_id],
    )


def remove_pending_list(con, list_id: str) -> None:
    """A rerun that failed before its commit leaves nothing behind (its placeholder never held a result)."""
    con.execute("BEGIN")
    try:
        delete_list_rows(con, list_id)
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK")
        raise


def placeholder_list_ids(con) -> list[str]:
    """The lists that are still a rerun placeholder: INCOMPLETE, with result rows that are all 'pending'
    (identity only, no metric ever written). A committed run replaces every row, so it is never one of these."""
    rows = con.execute(
        """
        SELECT l.list_id FROM lists l
        WHERE l.status = 'INCOMPLETE'
          AND EXISTS (SELECT 1 FROM post2020_results p WHERE p.list_id = l.list_id)
          AND NOT EXISTS (SELECT 1 FROM post2020_results p WHERE p.list_id = l.list_id AND p.status <> 'pending')
          AND NOT EXISTS (SELECT 1 FROM alerts_results a WHERE a.list_id = l.list_id AND a.status <> 'pending')
        ORDER BY l.list_id
        """
    ).fetchall()
    return [r[0] for r in rows]


def bridge_run_to_list(display_db: str, run_db: str, run_id: str,
                       list_id: str, list_name: str, window: dict,
                       *, commodity: str | None = None, years: list[int],
                       status: str = "COMPLETE", computed: int | None = None,
                       total: int | None = None, connect_retry_s: float = 0.0,
                       run_started_at=None, run_finished_at=None,
                       analyses: tuple[str, ...] = ("post2020", "alerts")) -> None:
    """Materialize schema.py display tables (lists, post2020_results, alerts_results + views)
    into display_db from the run-keyed rows in run_db, keyed by list_id. Idempotent per
    list_id (delete-then-insert). Registers the list with `analyses` (default ['post2020','alerts']; "ef" only when
    the list opted in, which also copies the run's ef rows).
    This is the store<->display bridge."""
    _safe_db_path(run_db)
    # The API process passes output.connect_retry_s (request handlers hold read-only connections to display_db).
    con = dbconnect.connect(display_db, retry_s=connect_retry_s)
    try:
        schema.init_db(con, years)                                   # display tables/views (collision-free)
        con.execute(f"ATTACH '{run_db}' AS run (READ_ONLY)")
        con.execute("BEGIN")
        delete_list_rows(con, list_id, keep_ef_yield=True)        # idempotent; yields are input, kept
        _copy_run_rows(con, run_id, list_id, window, years)
        if "ef" in analyses:
            _copy_ef_rows(con, run_id, list_id)
        _copy_s3_rows(con, run_id, list_id, list_name)
        processed_date, dataset_version = _run_provenance(con, run_id)

        insert_list_row(
            con,
            list_id,
            list_name,
            commodity,
            analyses=analyses,
            processed_date=processed_date,
            dataset_version=dataset_version,
            status=status,
            computed=computed,
            total=total,
            # Only a COMPLETE run has a last-terminal instant. A partial commit stays INCOMPLETE with
            # run_finished_at NULL, so the page never states a processing time for a run that did not finish.
            run_started_at=run_started_at,
            run_finished_at=run_finished_at if status == "COMPLETE" else None,
            run_id=run_id,                       # which run's rows this list shows
        )
        if "ef" in analyses:
            con.execute("UPDATE lists SET ef_analysis_date = ?, ef_dataset_version = ? WHERE list_id = ?",
                        [processed_date, dataset_version, list_id])
        con.execute("COMMIT")
    except Exception:
        try:
            con.execute("ROLLBACK")
        except Exception:
            pass
        raise
    finally:
        try:
            con.execute("DETACH run")
        except Exception:
            pass
        con.close()


def swap_run_into_list(display_db: str, run_db: str, run_id: str,
                       list_id: str, window: dict, *, years: list[int],
                       status: str = "COMPLETE", computed: int | None = None,
                       total: int | None = None, connect_retry_s: float = 0.0,
                       run_started_at=None, run_finished_at=None) -> None:
    """An IN-PLACE update's atomic swap. In ONE display-DB transaction: the list's result rows become the
    new run's, its CURRENT name/created_at/commodity are kept, the per-location annotations as they are at this
    instant are restored, the new run's analysis S3 measurement is APPENDED (the superseded run's rows stay stored),
    the superseded run's figures are archived in `list_run_history`, and the lists row is updated to the new run
    (last_run = swap time, current_run_id = new run). Raises `ListDeleted` when the list is gone: nothing is
    recreated."""
    _safe_db_path(run_db)
    con = dbconnect.connect(display_db, retry_s=connect_retry_s)
    try:
        schema.init_db(con, years)
        prev = con.execute(
            "SELECT current_run_id, run_started_at, run_finished_at, processed_date, dataset_version, analyses "
            "FROM lists WHERE list_id = ?",
            [list_id],
        ).fetchone()
        if prev is None:
            raise ListDeleted(list_id)
        con.execute(f"ATTACH '{run_db}' AS run (READ_ONLY)")
        con.execute("BEGIN")
        # The check above ran OUTSIDE the transaction, so a delete that lands between it and the writes would
        # still leave orphan result/s3 rows (the UPDATE would match 0 rows and the commit would keep them).
        # Re-check INSIDE the transaction, and verify the UPDATE's own row count below: either one rolls the whole
        # swap back.
        if con.execute("SELECT 1 FROM lists WHERE list_id = ?", [list_id]).fetchone() is None:
            raise ListDeleted(list_id)
        # annotations are DISPLAY state, not run state: carry the ones in force at the swap instant onto the new rows
        annotations = con.execute(
            "SELECT location_id, annotation FROM post2020_results WHERE list_id = ? AND annotation IS NOT NULL",
            [list_id],
        ).fetchall()
        delete_result_rows(con, list_id)
        _copy_run_rows(con, run_id, list_id, window, years)
        if "ef" in (prev[5] or []):
            _copy_ef_rows(con, run_id, list_id, keep_live_yields=True)
        for loc_id, text in annotations:
            con.execute("UPDATE post2020_results SET annotation = ? WHERE list_id = ? AND location_id = ?",
                        [text, list_id, loc_id])
        _copy_s3_rows(con, run_id, list_id)
        if prev[0]:
            con.execute(
                "INSERT OR REPLACE INTO list_run_history "
                "(list_id, run_id, run_started_at, run_finished_at, processed_date, dataset_version) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [list_id, prev[0], prev[1], prev[2], prev[3], prev[4]],
            )
        processed_date, dataset_version = _run_provenance(con, run_id)
        if "ef" in (prev[5] or []):
            con.execute("UPDATE lists SET ef_analysis_date = ?, ef_dataset_version = ? WHERE list_id = ?",
                        [processed_date, dataset_version, list_id])
        updated = con.execute(
            "UPDATE lists SET status = ?, computed = ?, total = ?, processed_date = ?, dataset_version = ?, "
            "last_run = NOW(), run_started_at = ?, run_finished_at = ?, current_run_id = ? "
            "WHERE list_id = ?",
            [status, computed, total, processed_date, dataset_version,
             utc_naive(run_started_at),
             utc_naive(run_finished_at) if status == "COMPLETE" else None,
             run_id, list_id],
        ).fetchall()
        # The list vanished after the in-transaction re-check (a concurrent delete): the UPDATE matched no row,
        # so roll back the result/s3/history writes instead of committing them for a list that is gone.
        if not updated or updated[0][0] != 1:
            raise ListDeleted(list_id)
        con.execute("COMMIT")
    except Exception:
        try:
            con.execute("ROLLBACK")
        except Exception:
            pass
        raise
    finally:
        try:
            con.execute("DETACH run")
        except Exception:
            pass
        con.close()


class EfAlreadyPresent(Exception):
    """The list already carries the emissions-factor analysis (nothing was written)."""


def add_ef_to_list(display_db: str, run_db: str, run_id: str, list_id: str, *, years: list[int],
                   connect_retry_s: float = 0.0) -> None:
    """Adding emissions factors to an EXISTING list (the ef-only run's display step), beside `swap_run_into_list`
    and under the same commit lock. In ONE display-DB transaction ONLY the list's ef rows are replaced (ef_results,
    ef_loss_year_bins, ef_target_year_sums; yields are inputs and are kept, a yield PATCHed during the run wins as
    in the swap), "ef" is
    added to `lists.analyses`, ef_analysis_date/ef_dataset_version are set and the yield status is refreshed. The
    lists row's other columns and every post2020/alerts row are untouched. Raises `ListDeleted` when the list is gone
    and `EfAlreadyPresent` when it already has ef; a failure rolls everything back."""
    _safe_db_path(run_db)
    con = dbconnect.connect(display_db, retry_s=connect_retry_s)
    try:
        schema.init_db(con, years)
        con.execute(f"ATTACH '{run_db}' AS run (READ_ONLY)")
        con.execute("BEGIN")
        prev = con.execute("SELECT analyses FROM lists WHERE list_id = ?", [list_id]).fetchone()
        if prev is None:
            raise ListDeleted(list_id)
        if "ef" in (prev[0] or []):
            raise EfAlreadyPresent(list_id)
        con.execute("DELETE FROM ef_results WHERE list_id = ?", [list_id])
        con.execute("DELETE FROM ef_loss_year_bins WHERE list_id = ?", [list_id])
        con.execute("DELETE FROM ef_target_year_sums WHERE list_id = ?", [list_id])
        _copy_ef_rows(con, run_id, list_id, keep_live_yields=True)
        _copy_s3_rows(con, run_id, list_id)
        processed_date, dataset_version = _run_provenance(con, run_id)
        con.execute("UPDATE lists SET analyses = list_append(analyses, 'ef'), ef_analysis_date = ?, "
                    "ef_dataset_version = ? WHERE list_id = ?", [processed_date, dataset_version, list_id])
        refresh_ef_yield_status(con, list_id)
        con.execute("COMMIT")
    except Exception:
        try:
            con.execute("ROLLBACK")
        except Exception:
            pass
        raise
    finally:
        try:
            con.execute("DETACH run")
        except Exception:
            pass
        con.close()
