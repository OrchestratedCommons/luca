# SPDX-License-Identifier: Apache-2.0

"""app.results.store — DuckDB results persistence (minimal run-shape store).

Runs + post2020_results + alerts_results (flat) + v_export_* views. Per-year loss
and 7 drivers flattened to columns. Column list derived from app.core.models + the config
year range (one source of truth). The display-shape tables (lists, display/rollup
views) live in app.results.schema. The DuckDB file is gitignored.
"""
from __future__ import annotations
import json
from datetime import datetime
import duckdb
from app.results import schema

from app.core.models import Post2020Result, AlertsResult
from app.results.drivers import DRIVER_KEYS

def init_db(path: str, years: list[int]) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect(path)
    for ddl in schema.run_all_ddl(years):
        con.execute(ddl)
    schema.run_create_views(con)
    schema.migrate_s3_metering(con)   # widen a run_s3_metering written by an older build
    return con


def insert_run(con, run_id, input_file, started, finished,
               locations_ok, error_count, dataset_versions: dict):
    con.execute(
        "INSERT OR REPLACE INTO runs VALUES (?,?,?,?,?,?,?)",
        [run_id, input_file, started, finished, locations_ok, error_count,
         json.dumps(dataset_versions)],
    )


def insert_post2020(con, run_id, results, years):
    con.executemany(_post2020_insert_sql(years),
                    [_post2020_row(run_id, r, years) for r in results])


def _post2020_row(run_id, r: Post2020Result, years):
    row = [run_id, r.location_id, r.name, r.status, r.error,
           json.dumps(r.geometry_geojson) if r.geometry_geojson else None,
           r.total_area_ha, r.sbtn_area_ha, r.jrc_area_ha,
           r.sbtn_loss_ha, r.jrc_loss_ha]
    row += [r.sbtn_loss_by_year.get(y, 0.0) for y in years]
    row += [r.jrc_loss_by_year.get(y, 0.0) for y in years]
    row += [r.driver_area_ha.get(k, 0.0) for k in DRIVER_KEYS]
    # Area reconciliation: NULL-preserving (never coerced to 0.0) — NULL means "no analytic target",
    # which is a different statement from "reconciled exactly".
    row += [r.area_ha_target, r.area_deviation]
    row += [r.wall_time_s]
    return row


def _post2020_insert_sql(years):
    n = 11 + 2 * len(years) + len(DRIVER_KEYS) + 2 + 1   # +2 = area-reconciliation cols
    return f"INSERT INTO run_post2020_results VALUES ({','.join(['?'] * n)})"


def insert_alerts(con, run_id, results):
    con.executemany(
        f"INSERT INTO run_alerts_results VALUES ({','.join(['?'] * 12)})",
        [[run_id, r.location_id, r.name, r.status, r.error, r.total_area_ha,
          r.alert_area_ha, r.sbtn_alert_area_ha, r.jrc_alert_area_ha,
          r.area_ha_target, r.area_deviation,          # area reconciliation (NULL-preserving)
          r.wall_time_s]
         for r in results],
    )


def insert_alert_bins(con, run_id, bins):
    if not bins:
        return
    con.executemany(
        f"INSERT INTO run_alert_day_bins VALUES ({','.join(['?'] * 6)})",
        [[run_id, b.location_id, b.day_number,
          b.alert_area_ha, b.sbtn_alert_area_ha, b.jrc_alert_area_ha] for b in bins],
    )


def insert_ef(con, run_id, results):
    if not results:
        return          # a run halted before its first location has no ef rows (executemany refuses an empty list)
    con.executemany(
        f"INSERT INTO run_ef_results VALUES ({','.join(['?'] * 12)})",
        [[run_id, r.location_id, r.name, r.status, r.error, r.total_area_ha, r.outside_tcl_coverage,
          r.area_ha_target, r.area_deviation,          # area reconciliation (NULL-preserving)
          r.wall_time_s, r.commodity, r.commodity_code]
         for r in results],
    )
    insert_ef_target_year_sums(con, run_id, results)


def insert_ef_target_year_sums(con, run_id, results):
    """The per-gas, per-target-year exact weighted sums carried on each EfResult.

    `results` may be EfResult objects (`target_year_sums` = {gas: {year: mgco2e}}), row objects with gas/year/mgco2e,
    or (location_id, gas, year, mgco2e) tuples."""
    rows = []
    for item in results or []:
        sums = getattr(item, "target_year_sums", None)
        if sums is not None:
            for gas, by_year in sums.items():
                for year, mg in sorted(by_year.items()):
                    rows.append([run_id, item.location_id, gas, int(year), float(mg)])
        elif all(hasattr(item, name) for name in ("gas", "year", "mgco2e")):
            rows.append([run_id, item.location_id, item.gas, int(item.year), float(item.mgco2e)])
        elif isinstance(item, (tuple, list)) and len(item) >= 4:
            rows.append([run_id, int(item[0]), item[1], int(item[2]), float(item[3])])
    if rows:
        con.executemany("INSERT INTO run_ef_target_year_sums VALUES (?, ?, ?, ?, ?)", rows)


def insert_ef_yield(con, run_id, feats):
    """The yields the run's features carry (`_ef_yield`: {year: kg/ha}), one row per location and year."""
    rows = [[run_id, f.location_id, int(y), float(v)]
            for f in feats for y, v in sorted((f.attrs.get("_ef_yield") or {}).items())]
    if rows:
        con.executemany("INSERT INTO run_ef_yield VALUES (?, ?, ?, ?)", rows)


def insert_ef_loss_year_bins(con, run_id, bins):
    if not bins:
        return
    con.executemany(
        f"INSERT INTO run_ef_loss_year_bins VALUES ({','.join(['?'] * 5)})",
        [[run_id, b.location_id, b.gas, b.loss_year, b.mgco2e] for b in bins],
    )
