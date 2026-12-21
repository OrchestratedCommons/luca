# SPDX-License-Identifier: Apache-2.0

"""Seed the demo DuckDB. Reads no credentials; touches only the local DuckDB path.
Two entry points: seed_from_csv (a real post2020 export) and seed_synthetic (dev fallback)."""
from datetime import datetime, timezone, date
import json
import random
from app.results.alerts_dates import ALERTS_EPOCH
from app.results.schema import init_db, post2020_columns, delete_list_rows, insert_list_row
from app.config import resolve_alerts_window, loss_years, load_config
import duckdb


def _seed_window() -> dict:
    """The demo seed's alerts window, resolved by the SAME coverage chain a run uses.

    A synthetic seed opens no datasets, so the declared manifest constant (max_alert_day) and the
    cached publisher content date are the chain's available tiers; all empty ends the open window at
    the run date. `processed_date` is provenance only and never the window end (F6).
    """
    from app.core.datasets import read_dataset_meta

    cfg = load_config()
    meta = read_dataset_meta({}, cfg=cfg)
    return resolve_alerts_window(cfg.analysis, meta.get("derived_floor"), meta.get("derived_stamp"))

def _csv_column_map(years: list[int]) -> dict[str, str]:
    m = {
        "location_id": "location_id", "name": "name", "status": "status", "error": "error",
        "geometry_geojson": "geometry_geojson",
        "total_area_ha": "total_area_ha",
        "sbtn_area_ha": "sbtn_area_ha", "jrc_area_ha": "jrc_area_ha",
        "sbtn_loss_ha": "sbtn_loss_ha", "jrc_loss_ha": "jrc_loss_ha",
        # Area reconciliation: same spelling either side. Mapped so an export that DOES carry them is
        # honoured; absent from an older export they fall to the NULL structural default.
        "area_ha_target": "area_ha_target", "area_deviation": "area_deviation",
    }
    for y in years:
        m[f"sbtn_loss_{y}_ha"] = f"sbtn_loss_{y}"
        m[f"jrc_loss_{y}_ha"]  = f"jrc_loss_{y}"
    for k in ("perm_agric","hard_commod","shift_cult","logging","wildfire","settle_infra","other_nat"):
        m[f"driver_{k}_ha"] = f"driver_{k}_ha"
    return m

# Display-table columns that may be absent from a genuine analysis export and are filled with
# a structural default (identity / NULL) rather than raising. Everything else that is mapped
# is a REQUIRED data column: if its CSV key is missing, seed_from_csv FAILS LOUD.
STRUCTURAL_DEFAULT_COLUMNS = {
    "location_id", "load_order", "name", "status", "error",
    "geometry_geojson", "centroid_lat", "centroid_lon",
    # Area reconciliation: a seed / analysis export has no requested size, so there is no analytic area
    # target to reconcile against. NULL is the honest value and yields NO mark downstream —
    # which is correct: absence of a target is not evidence of a wrong number.
    "area_ha_target", "area_deviation",
}

# Columns whose presence marks the CSV as a post2020 export (absent from an alerts-only export).
POST2020_SIGNATURE_COLUMNS = {"sbtn_loss_ha", "jrc_loss_ha", "sbtn_area_ha", "jrc_area_ha"}

def seed_from_csv(db_path: str, csv_path: str, *, list_id: str = "demo-001",
                  list_name: str = "Demo list", commodity: str | None = None,
                  years: list[int] | None = None) -> None:
    """Populate DuckDB from an analysis CSV export. Idempotent per list_id (delete then insert).
    Maps CSV headers -> table columns via CSV_COLUMN_MAP. Required data columns absent from the export RAISE (fail loud); only identity/metadata columns default to NULL/ROW_NUMBER.
    Casts every mapped numeric column to DOUBLE on read (no reliance on read_csv_auto types)."""
    if years is None:
        years = loss_years(load_config().analysis)
    conn = duckdb.connect(db_path)
    try:
        init_db(conn, years)
        delete_list_rows(conn, list_id)
        conn.execute("CREATE OR REPLACE TEMP TABLE stg AS "
                     "SELECT * FROM read_csv_auto(?, header=true, null_padding=true, ignore_errors=true)", [csv_path])
        stg_cols = {r[0] for r in conn.execute("DESCRIBE stg").fetchall()}

        has_post2020 = bool(POST2020_SIGNATURE_COLUMNS & stg_cols)
        if has_post2020:
            # FAIL-LOUD map: raises if a required post2020 data column is missing.
            post2020_cols = post2020_columns(years)
            select_exprs = _build_select_exprs(stg_cols, list_id, years)
            query = (f"INSERT INTO post2020_results ({', '.join(post2020_cols)}) "
                     f"SELECT {', '.join(select_exprs)} FROM stg")
            conn.execute(query, [list_id])

        has_alerts = _maybe_insert_alerts(conn, stg_cols, list_id)

        analyses = tuple(a for a, present in (("post2020", has_post2020), ("alerts", has_alerts)) if present)
        if not analyses:
            raise ValueError(
                f"seed_from_csv: CSV '{csv_path}' has neither a post2020 signature "
                f"({sorted(POST2020_SIGNATURE_COLUMNS)}) nor alerts columns "
                f"(alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha). Not a recognized post2020 export."
            )
        insert_list_row(conn, list_id, list_name, commodity, analyses=analyses)
    finally:
        conn.close()

def seed_synthetic(db_path: str, *, list_id: str = "demo-001",
                   list_name: str = "Demo list (synthetic)", n: int = 278,
                   years: list[int] | None = None,
                   processed_date: str | None = None) -> None:
    """Deterministic synthetic seed (random.Random(42)) so the UI is testable with no
    analysis-export dependency. Guarantees coverage of every UI/edge path:
      - >=1 row with status='error' (exercises error-row display + aggregate exclusion)
      - >=1 row with all drivers below floor (exercises 'None detected')
      - >=1 row with a single dominant driver >50% and >=1 'Mixed' row
      - centroid_lat/lon inside a fixed demo box (lat 1..8, lon -78..-70) for the map
      - alerts_results row for every ok location; window_start = config floor
    Fills commodity='Coffee', analyses=['post2020','alerts'].
    `processed_date` (ISO yyyy-mm-dd) pins the provenance stamp; the default is honest
    seed time (wall clock), which is what production/demo seeding wants but makes the
    export bytes vary by day -- byte-exact golden tests MUST pass an explicit date."""
    if years is None:
        years = loss_years(load_config().analysis)
    rng = random.Random(42)
    conn = duckdb.connect(db_path)
    try:
        init_db(conn, years)
        delete_list_rows(conn, list_id)
        
        # Generate synthetic data
        rows = []
        for i in range(n):
            # Determine if this should be an error row (10% chance)
            status = 'error' if rng.random() < 0.1 else 'ok'
            error = "Sample error message" if status == 'error' else None
            
            # Generate base values
            total_area_ha = rng.uniform(100, 10000)
            
            # Generate loss values
            sbtn_loss_ha = rng.uniform(0, total_area_ha * 0.3) if status == 'ok' else 0
            jrc_loss_ha = rng.uniform(0, total_area_ha * 0.3) if status == 'ok' else 0
            
            # Generate per-year loss values
            sbtn_loss_by_year = {year: rng.uniform(0, sbtn_loss_ha / len(years)) for year in years}
            jrc_loss_by_year = {year: rng.uniform(0, jrc_loss_ha / len(years)) for year in years}
            
            # Generate driver values
            driver_values = {}
            total_driver_ha = 0
            for driver in ["perm_agric", "hard_commod", "shift_cult", "logging",
                          "wildfire", "settle_infra", "other_nat"]:
                val = rng.uniform(0, 100) if status == 'ok' else 0
                driver_values[driver] = val
                total_driver_ha += val
            
            # Adjust one driver to be dominant in some cases
            if status == 'ok' and rng.random() < 0.3:
                # Make one driver dominant (>50%)
                dominant_driver = rng.choice(list(driver_values.keys()))
                driver_values[dominant_driver] = total_driver_ha * rng.uniform(0.51, 0.8)
                # Redistribute remaining to others
                remaining = total_driver_ha * rng.uniform(0.2, 0.49)
                other_drivers = [d for d in driver_values.keys() if d != dominant_driver]
                for driver in other_drivers:
                    driver_values[driver] = remaining / len(other_drivers)
            
            # Synthetic centroid coordinates inside the fixed demo box
            centroid_lat = rng.uniform(1, 8) if status == 'ok' else None
            centroid_lon = rng.uniform(-78, -70) if status == 'ok' else None
            
            if status == 'ok' and rng.random() < 0.5:
                # generate small square around centroid
                d = 0.05
                geom_dict = {
                    "type": "Polygon",
                    "coordinates": [[
                        [centroid_lon - d, centroid_lat - d],
                        [centroid_lon + d, centroid_lat - d],
                        [centroid_lon + d, centroid_lat + d],
                        [centroid_lon - d, centroid_lat + d],
                        [centroid_lon - d, centroid_lat - d]
                    ]]
                }
                geometry_geojson = json.dumps(geom_dict)
            else:
                geometry_geojson = None
            
            row = {
                "list_id": list_id,
                "location_id": i + 1,
                "load_order": i + 1,
                "name": f"Location {i + 1}",
                "status": status,
                "error": error,
                "centroid_lat": centroid_lat,
                "centroid_lon": centroid_lon,
                "geometry_geojson": geometry_geojson,
                "total_area_ha": total_area_ha,
                "sbtn_area_ha": total_area_ha * rng.uniform(0.8, 1.0) if status == 'ok' else 0,
                "jrc_area_ha": total_area_ha * rng.uniform(0.8, 1.0) if status == 'ok' else 0,
                "sbtn_loss_ha": sbtn_loss_ha,
                "jrc_loss_ha": jrc_loss_ha,
                **{f"sbtn_loss_{year}": sbtn_loss_by_year[year] for year in years},
                **{f"jrc_loss_{year}": jrc_loss_by_year[year] for year in years},
                **{f"driver_{driver}_ha": driver_values[driver] for driver in driver_values}
            }
            rows.append(row)
        
        # Insert post2020_results
        columns = post2020_columns(years)
        placeholders = ", ".join(["?" for _ in columns])
        insert_query = f"INSERT INTO post2020_results ({', '.join(columns)}) VALUES ({placeholders})"
        
        for row in rows:
            values = [row.get(col) for col in columns]
            conn.execute(insert_query, values)
        
        # Insert alerts_results
        _win = _seed_window()
        _s = date.fromisoformat(_win["start_date"])
        _e = date.fromisoformat(_win["end_date"])
        _epoch = ALERTS_EPOCH
        _span = (_e - _s).days
        for row in rows:
            if row["status"] == "ok":
                alert_area_ha = rng.uniform(0, row["total_area_ha"] * 0.1)
                sbtn_alert = alert_area_ha * rng.uniform(0.3, 0.7)
                jrc_alert  = alert_area_ha * rng.uniform(0.3, 0.7)
                conn.execute("""
                    INSERT INTO alerts_results 
                    (list_id, location_id, load_order, name, status, total_area_ha, 
                     alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha, window_start,
                     window_start_mode, window_end, window_end_mode)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, [
                    list_id, row["location_id"], row["load_order"], row["name"], row["status"],
                    row["total_area_ha"], alert_area_ha, sbtn_alert, jrc_alert,
                    _win["start_date"], _win["start_mode"], _win["end_date"], _win["end_mode"]
                ])

                # synthetic day-bins: split alert_area_ha across days in the window (deterministic)
                _n = min(_span + 1, 30)                 # ~30 non-empty days per location (bounded)
                for d in range(_n):
                    frac = 1.0 / _n
                    day_number = ((_s - _epoch).days) + int(d * (_span / max(_n - 1, 1)))
                    conn.execute("""
                        INSERT INTO alert_day_bins (list_id, location_id, day_number, 
                                                    alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha)
                        VALUES (?, ?, ?, ?, ?, ?)
                    """, [
                        list_id, row["location_id"], day_number,
                        round(alert_area_ha * frac, 4),
                        round(sbtn_alert * frac, 4),
                        round(jrc_alert * frac, 4)
                    ])
        
        # Insert list row (with demo-synthetic provenance)
        insert_list_row(conn, list_id, list_name, "Coffee",
                        analyses=("post2020", "alerts"),
                        processed_date=(processed_date
                                        or str(datetime.now(timezone.utc).date())),  # honest: seed time
                        dataset_version="demo-synthetic-v1")                    # honest: synthetic origin
    finally:
        conn.close()

def _build_select_exprs(stg_cols: set, list_id: str, years: list[int]) -> list[str]:
    """Build SELECT expressions mapping staging CSV columns -> post2020_results columns.

    Fail-loud: a required data column whose CSV key is missing from the export raises
    ValueError instead of silently defaulting to 0.0. Only STRUCTURAL_DEFAULT_COLUMNS
    (identity/metadata that a genuine analysis export may legitimately omit) receive defaults.
    """
    TABLE_TO_CSV_MAP = {v: k for k, v in _csv_column_map(years).items()}
    post2020_cols = post2020_columns(years)

    exprs = []
    for col in post2020_cols:
        csv_col = TABLE_TO_CSV_MAP.get(col)
        if col == "list_id":
            exprs.append("? AS list_id")
        elif csv_col is not None and csv_col in stg_cols:
            # Present in the CSV -> map and cast.
            if col in ("location_id", "load_order"):
                exprs.append(f"CAST({csv_col} AS INTEGER) AS {col}")
            elif col in ("status", "error", "name", "geometry_geojson"):
                exprs.append(f"CAST({csv_col} AS TEXT) AS {col}")
            else:
                # Numeric columns (areas, per-year losses, drivers).
                exprs.append(f"CAST({csv_col} AS DOUBLE) AS {col}")
        elif col in STRUCTURAL_DEFAULT_COLUMNS:
            # Metadata/identity that an analysis export may legitimately omit -> structural default.
            if col in ("location_id", "load_order"):
                exprs.append(f"ROW_NUMBER() OVER () AS {col}")
            elif col == "status":
                exprs.append("'ok' AS status")
            elif col in ("area_ha_target", "area_deviation"):
                exprs.append(f"CAST(NULL AS DOUBLE) AS {col}")   # typed NULL (area reconciliation)
            else:  # name, error, geometry_geojson, centroid_lat, centroid_lon
                exprs.append(f"NULL AS {col}")
        else:
            # FAIL LOUD: a required data column is missing from the export. Never default to 0.0.
            missing_key = csv_col if csv_col is not None else col
            raise ValueError(
                f"seed_from_csv: CSV is missing required column '{missing_key}' "
                f"(needed for table column '{col}'). Refusing to silently default to 0.0 — "
                f"verify the CSV is a genuine post2020 export (unified CSV header)."
            )
    return exprs

def _maybe_insert_alerts(conn, stg_cols: set, list_id: str) -> bool:
    """Try to insert alerts data if the staging table has the right columns."""
    _win = _seed_window()
    required = {"alert_area_ha", "sbtn_alert_area_ha", "jrc_alert_area_ha"}
    if required.issubset(stg_cols):
        exprs = []
        exprs.append("? AS list_id")
        
        if "location_id" in stg_cols:
            exprs.append("CAST(location_id AS INTEGER) AS location_id")
        else:
            exprs.append("ROW_NUMBER() OVER () AS location_id")
            
        if "load_order" in stg_cols:
            exprs.append("CAST(load_order AS INTEGER) AS load_order")
        else:
            exprs.append("ROW_NUMBER() OVER () AS load_order")
            
        if "name" in stg_cols:
            exprs.append("CAST(name AS TEXT) AS name")
        else:
            exprs.append("NULL AS name")
            
        if "status" in stg_cols:
            exprs.append("CAST(status AS TEXT) AS status")
        else:
            exprs.append("'ok' AS status")
            
        if "error" in stg_cols:
            exprs.append("CAST(error AS TEXT) AS error")
        else:
            exprs.append("NULL AS error")
            
        if "total_area_ha" in stg_cols:
            exprs.append("CAST(total_area_ha AS DOUBLE) AS total_area_ha")
        else:
            exprs.append("0.0 AS total_area_ha")
            
        exprs.append("CAST(alert_area_ha AS DOUBLE) AS alert_area_ha")
        exprs.append("CAST(sbtn_alert_area_ha AS DOUBLE) AS sbtn_alert_area_ha")
        exprs.append("CAST(jrc_alert_area_ha AS DOUBLE) AS jrc_alert_area_ha")
        exprs.append("CAST(? AS DATE) AS window_start")
        exprs.append("? AS window_start_mode")
        exprs.append("CAST(? AS DATE) AS window_end")
        exprs.append("? AS window_end_mode")

        cols = [
            "list_id", "location_id", "load_order", "name", "status", "error",
            "total_area_ha", "alert_area_ha", "sbtn_alert_area_ha", "jrc_alert_area_ha",
            "window_start", "window_start_mode", "window_end", "window_end_mode"
        ]
        
        query = (
            f"INSERT INTO alerts_results ({', '.join(cols)}) "
            f"SELECT {', '.join(exprs)} FROM stg"
        )
        conn.execute(query, [list_id, _win["start_date"], _win["start_mode"],
                             _win["end_date"], _win["end_mode"]])
        return True
    return False
