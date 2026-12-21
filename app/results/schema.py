# SPDX-License-Identifier: Apache-2.0

"""DuckDB DDL for the results store.
Single source of truth: the analysis run writes with this DDL; the seed and read paths use it.
No credentials, no dataset access here."""
import json
import logging
from datetime import timezone

import duckdb

from app.results.drivers import DRIVER_KEYS

_LOG = logging.getLogger(__name__)

# Bumped when init_db gains a migration that older databases need to be told apart from.
SCHEMA_VERSION = 2
_SCHEMA_VERSION_KEY = "schema_version"


def utc_naive(value):
    """A run's timestamps are UTC; DuckDB TIMESTAMP is naive and converts an AWARE datetime to the
    session timezone on insert, so every stored run instant is normalised to naive UTC first. `None` stays `None`."""
    if value is None:
        return None
    if getattr(value, "tzinfo", None) is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _default_years() -> list[int]:
    from app.config import loss_years, load_config
    return loss_years(load_config().analysis)

def _year_cols_ddl(years: list[int]) -> str:
    return ",\n    ".join(
        [f"sbtn_loss_{y} DOUBLE" for y in years]
        + [f"jrc_loss_{y} DOUBLE" for y in years]
    )

def _post2020_ddl(years: list[int]) -> str:
    return f"""
CREATE TABLE IF NOT EXISTS post2020_results (
    list_id         TEXT NOT NULL,
    location_id     INTEGER NOT NULL,
    load_order      INTEGER,                -- backs the 'load order' tri-state sort
    name            TEXT,
    status          TEXT NOT NULL DEFAULT 'pending',   -- 'pending' | 'ok' | 'error'
    error           TEXT,
    centroid_lat    DOUBLE,                 -- for the map marker; NULL-safe
    centroid_lon    DOUBLE,
    geometry_geojson TEXT,                  -- true polygon outline as GeoJSON text
    total_area_ha   DOUBLE,
    sbtn_area_ha    DOUBLE,
    jrc_area_ha     DOUBLE,
    sbtn_loss_ha    DOUBLE,                 -- full post-2020 window total
    jrc_loss_ha     DOUBLE,
    {_year_cols_ddl(years)},
    driver_perm_agric_ha    DOUBLE,
    driver_hard_commod_ha   DOUBLE,
    driver_shift_cult_ha    DOUBLE,
    driver_logging_ha       DOUBLE,
    driver_wildfire_ha      DOUBLE,
    driver_settle_infra_ha  DOUBLE,
    driver_other_nat_ha     DOUBLE,
    annotation              TEXT,                   -- free-text per-location note; NULL-safe, user-set post-ingest
    -- area reconciliation (additive, nullable). `area_ha_target` = the ANALYTIC
    -- area of the produced AOI (disc/annulus from the requested size); `area_deviation` =
    -- the SIGNED fraction (measured - target)/target. NULL when there is no analytic target
    -- (source polygons, and seeded rows — which have no requested size, so no mark).
    area_ha_target          DOUBLE,
    area_deviation          DOUBLE,
    PRIMARY KEY (list_id, location_id)
);
"""

def _year_sum_cols(years: list[int]) -> str:
    parts = [f"SUM(sbtn_loss_{y}) AS sbtn_loss_{y}" for y in years] \
          + [f"SUM(jrc_loss_{y}) AS jrc_loss_{y}" for y in years]
    return ",\n        ".join(parts)

def _year_select_cols(years: list[int]) -> str:
    return ", ".join([f"sbtn_loss_{y}" for y in years]
                     + [f"jrc_loss_{y}" for y in years])

def _v_post2020_ddl(years: list[int]) -> str:
    return f"""
CREATE OR REPLACE VIEW v_post2020_display AS
WITH agg AS (
    SELECT
        list_id,
        -1 AS location_id,
        -1 AS load_order,
        'All locations' AS name,
        'ok' AS status,
        CAST(NULL AS TEXT)   AS error,
        CAST(NULL AS DOUBLE) AS centroid_lat,
        CAST(NULL AS DOUBLE) AS centroid_lon,
        SUM(total_area_ha) AS total_area_ha,
        SUM(sbtn_area_ha)  AS sbtn_area_ha,
        SUM(jrc_area_ha)   AS jrc_area_ha,
        SUM(sbtn_loss_ha)  AS sbtn_loss_ha,
        SUM(jrc_loss_ha)   AS jrc_loss_ha,
        {_year_sum_cols(years)},
        SUM(driver_perm_agric_ha)   AS driver_perm_agric_ha,
        SUM(driver_hard_commod_ha)  AS driver_hard_commod_ha,
        SUM(driver_shift_cult_ha)   AS driver_shift_cult_ha,
        SUM(driver_logging_ha)      AS driver_logging_ha,
        SUM(driver_wildfire_ha)     AS driver_wildfire_ha,
        SUM(driver_settle_infra_ha) AS driver_settle_infra_ha,
        SUM(driver_other_nat_ha)    AS driver_other_nat_ha,
        CAST(NULL AS TEXT)          AS geometry_geojson,
        -- The aggregate 'All locations' row is a SUM across locations and has no
        -- single requested size, so it has no analytic target and is never marked.
        CAST(NULL AS DOUBLE)        AS area_ha_target,
        CAST(NULL AS DOUBLE)        AS area_deviation
    FROM post2020_results
    WHERE status = 'ok'
    GROUP BY list_id
)
SELECT list_id, location_id, load_order, name, status, error, centroid_lat, centroid_lon,
       total_area_ha, sbtn_area_ha, jrc_area_ha, sbtn_loss_ha, jrc_loss_ha,
       {_year_select_cols(years)},
       driver_perm_agric_ha, driver_hard_commod_ha, driver_shift_cult_ha,
       driver_logging_ha, driver_wildfire_ha, driver_settle_infra_ha, driver_other_nat_ha,
       geometry_geojson,  -- geometry exposed to the view (base/view parity; the list payload stays lean via Post2020Row)
       area_ha_target, area_deviation
FROM post2020_results
UNION ALL
SELECT list_id, location_id, load_order, name, status, error, centroid_lat, centroid_lon,
       total_area_ha, sbtn_area_ha, jrc_area_ha, sbtn_loss_ha, jrc_loss_ha,
       {_year_select_cols(years)},
       driver_perm_agric_ha, driver_hard_commod_ha, driver_shift_cult_ha,
       driver_logging_ha, driver_wildfire_ha, driver_settle_infra_ha, driver_other_nat_ha,
       geometry_geojson,
       area_ha_target, area_deviation
FROM agg;
"""

DDL_LISTS = """
CREATE TABLE IF NOT EXISTS lists (
    list_id         TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    location_count  INTEGER NOT NULL DEFAULT 0,
    commodity       TEXT,
    analyses        TEXT[],                 -- e.g. ['post2020','alerts']
    last_run        TIMESTAMP,
    created_at      TIMESTAMP DEFAULT now(),
    processed_date  TEXT,          -- run-completion UTC date (YYYY-MM-DD)
    dataset_version TEXT,          -- dataset-snapshot id (reserved for signed-snapshot id)
    status          TEXT DEFAULT 'INCOMPLETE',
    computed        INTEGER,
    total           INTEGER,
    -- the run's accept instant and the instant its last location reached a terminal state.
    -- run_started_at is recorded on every run path; run_finished_at stays NULL for anything but a COMPLETE commit
    -- (a partial/INCOMPLETE commit has a start but no finish). Both are NULL for lists recorded before this column
    -- existed: never backfilled.
    run_started_at  TIMESTAMP,
    run_finished_at TIMESTAMP,
    -- the run whose rows this list currently shows. NULL for a list recorded before this column existed
    -- (its reads and vintage are the legacy whole-list sums). An in-place update swaps this to the new run id and
    -- archives the superseded run's figures in list_run_history.
    current_run_id  TEXT,
    -- the emissions-factor analysis' provenance, the post2020_/alerts_ pair (NULL until a list opts in)
    ef_analysis_date  TEXT,
    ef_dataset_version TEXT
);
"""

# An in-place update's retained history: the superseded run's identity and figures, one row per run a list
# used to show. Additive: never read by older builds, never used to serve a metric.
DDL_LIST_RUN_HISTORY = """
CREATE TABLE IF NOT EXISTS list_run_history (
    list_id         TEXT NOT NULL,
    run_id          TEXT NOT NULL,
    run_started_at  TIMESTAMP,
    run_finished_at TIMESTAMP,
    processed_date  TEXT,
    dataset_version TEXT,
    superseded_at   TIMESTAMP DEFAULT now(),
    PRIMARY KEY (list_id, run_id)
);
"""

DDL_ALERTS = """
CREATE TABLE IF NOT EXISTS alerts_results (
    list_id             TEXT NOT NULL,
    location_id         INTEGER NOT NULL,
    load_order          INTEGER,
    name                TEXT,
    status              TEXT NOT NULL DEFAULT 'pending',
    error               TEXT,
    total_area_ha       DOUBLE,
    alert_area_ha       DOUBLE,             -- all alerts, high and highest confidence merged
    sbtn_alert_area_ha  DOUBLE,
    jrc_alert_area_ha   DOUBLE,
    window_start        DATE,
    window_start_mode   TEXT DEFAULT 'auto',   -- 'auto' | 'custom'
    window_end          DATE,
    window_end_mode     TEXT DEFAULT 'auto',
    area_ha_target      DOUBLE,                -- see post2020_results
    area_deviation      DOUBLE,                -- signed fraction
    PRIMARY KEY (list_id, location_id)
);
"""

DDL_V_ALERTS = """
CREATE OR REPLACE VIEW v_alerts_display AS
WITH agg AS (
    SELECT
        list_id,
        -1 AS location_id,
        -1 AS load_order,
        'All locations' AS name,
        'ok' AS status,
        CAST(NULL AS TEXT) AS error,
        SUM(total_area_ha)      AS total_area_ha,
        SUM(alert_area_ha)      AS alert_area_ha,
        SUM(sbtn_alert_area_ha) AS sbtn_alert_area_ha,
        SUM(jrc_alert_area_ha)  AS jrc_alert_area_ha,
        CAST(NULL AS DATE)      AS window_start,
        'auto'                  AS window_start_mode,
        CAST(NULL AS DATE)      AS window_end,
        'auto'                  AS window_end_mode,
        CAST(NULL AS DOUBLE)    AS area_ha_target,   -- the aggregate is never marked
        CAST(NULL AS DOUBLE)    AS area_deviation
    FROM alerts_results
    WHERE status = 'ok'
    GROUP BY list_id
)
SELECT list_id, location_id, load_order, name, status, error,
       total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
       window_start, window_start_mode, window_end, window_end_mode,
       area_ha_target, area_deviation
FROM alerts_results
UNION ALL
SELECT list_id, location_id, load_order, name, status, error,
       total_area_ha, alert_area_ha, sbtn_alert_area_ha, jrc_alert_area_ha,
       window_start, window_start_mode, window_end, window_end_mode,
       area_ha_target, area_deviation
FROM agg;
"""

DDL_ALERT_BINS = """
CREATE TABLE IF NOT EXISTS alert_day_bins (
    list_id             TEXT NOT NULL,
    location_id         INTEGER NOT NULL,
    day_number          INTEGER NOT NULL,   -- days since 2014-12-31
    alert_area_ha       DOUBLE,
    sbtn_alert_area_ha  DOUBLE,
    jrc_alert_area_ha   DOUBLE,
    PRIMARY KEY (list_id, location_id, day_number)
);
"""

# The emissions-factor analysis: per-location result rows (no factor columns: a factor is arithmetic over the bins
# and a year's yield, app.results.ef_factors), the per-gas per-loss-year emissions, and the per-year yield input.
DDL_EF = """
CREATE TABLE IF NOT EXISTS ef_results (
    list_id              TEXT NOT NULL,
    location_id          INTEGER NOT NULL,
    load_order           INTEGER,
    name                 TEXT,
    status               TEXT NOT NULL DEFAULT 'pending',   -- ok | error | yield_needed | pending
    error                TEXT,
    total_area_ha        DOUBLE,             -- all AOI pixels, full precision
    outside_tcl_coverage BOOLEAN DEFAULT FALSE,
    area_ha_target       DOUBLE,             -- see post2020_results
    area_deviation       DOUBLE,             -- signed fraction
    commodity            TEXT,               -- the location's commodity as displayed (null = none given)
    commodity_code       TEXT,               -- MapSPAM 4-character crop code (null = no code)
    PRIMARY KEY (list_id, location_id)
);
"""

DDL_EF_BINS = """
CREATE TABLE IF NOT EXISTS ef_loss_year_bins (
    list_id      TEXT NOT NULL,
    location_id  INTEGER NOT NULL,
    gas          TEXT NOT NULL,              -- co2 | ch4 | n2o
    loss_year    INTEGER NOT NULL,
    mgco2e       DOUBLE,                     -- sum(emissions x pixel area)/1e4, full precision
    PRIMARY KEY (list_id, location_id, gas, loss_year)
);
"""

DDL_EF_TARGET_YEAR_SUMS = """
CREATE TABLE IF NOT EXISTS ef_target_year_sums (
    list_id      TEXT NOT NULL,
    location_id  INTEGER NOT NULL,
    gas          TEXT NOT NULL,              -- co2 | ch4 | n2o
    year         INTEGER NOT NULL,           -- the factor year
    mgco2e       DOUBLE,                     -- sum(emissions x pixel area x weight)/1e4, exactly rounded
    PRIMARY KEY (list_id, location_id, gas, year)
);
"""

# An INPUT table (no sibling): the yield (kg/ha) per location and year. Display state, not run state: an in-place
# update swaps the result rows and leaves these in place, so a yield survives a rerun.
DDL_EF_YIELD = """
CREATE TABLE IF NOT EXISTS ef_yield (
    list_id      TEXT NOT NULL,
    location_id  INTEGER NOT NULL,
    year         INTEGER NOT NULL,
    yield_kg_ha  DOUBLE,
    PRIMARY KEY (list_id, location_id, year)
);
"""

DDL_VIZ_STATUS = """
CREATE TABLE IF NOT EXISTS viz_status (
    list_id       TEXT    NOT NULL,
    location_id   INTEGER NOT NULL,
    status        TEXT    NOT NULL DEFAULT 'Idle',
    requested_at  TIMESTAMP,
    processing_at TIMESTAMP,
    completed_at  TIMESTAMP,
    failed_at     TIMESTAMP,
    error_message TEXT,
    failure_reason TEXT,
    viz_contract  INTEGER,   -- the map-store contract a Complete row was determined on
    version_date  TEXT,      -- the pinned version's date for an Idle version_unavailable row
    updated_at    TIMESTAMP DEFAULT now(),
    PRIMARY KEY (list_id, location_id)
);
"""

# --- viz_status vocabulary -------------------------------------------------
# The vocabulary is single-sourced in app.results.viz_status_vocab (see that module for
# why it sits in the results layer: app.results.queries needs `sort_rank` and a
# results -> core import is the backward layer edge the overlay import-graph fence
# forbids). It is re-exported here beside the viz_status DDL under the VIZ_* spelling so
# that `from app.results.schema import VIZ_IDLE, sort_rank` keeps working, and
# app.core.viz_status re-exports the bare names so `viz_status.IDLE` /
# `viz_status.sort_rank` are unchanged for all existing callers.
from app.results.viz_status_vocab import (  # noqa: E402,F401
    ALL_STATUSES as VIZ_ALL_STATUSES,
    COMPLETE as VIZ_COMPLETE,
    FAILED as VIZ_FAILED,
    IDLE as VIZ_IDLE,
    PROCESSING as VIZ_PROCESSING,
    REQUESTED as VIZ_REQUESTED,
    STALE as VIZ_STALE,
    VIZ_SORT_RANK,
    sort_rank,
)


# What each list's run read from S3 (app/core/s3meter.py): one row per (phase, dataset, operation) batch.
# Additive: a new table, never read by older builds. `phase` = analysis (bridged from the run DB at commit) |
# precompute | hydrate (appended after commit) | a non-list phase (manifest, probe, size_check, download; list_id NULL).
# Sums per list are the measurement. Rows are PERMANENT history: nothing deletes or updates one, and each stores the
# price it was billed at (get_per_1000 / list_per_1000 / transfer_per_gb / cost_usd; NULL = a legacy row, priced at
# the current model and marked estimated by the reader) and the list's name at write time.
DDL_S3_METERING = """
CREATE TABLE IF NOT EXISTS s3_metering (
    list_id     TEXT,
    run_id      TEXT,
    phase       TEXT NOT NULL,
    dataset     TEXT NOT NULL,
    op          TEXT NOT NULL,              -- GET | HEAD | LIST | OTHER | CACHE (CACHE = a shared-store hit, never billed)
    requests    BIGINT NOT NULL,
    bytes       BIGINT NOT NULL,
    recorded_at TIMESTAMP DEFAULT now(),
    get_per_1000   DOUBLE,
    list_per_1000  DOUBLE,
    transfer_per_gb DOUBLE,
    cost_usd       DOUBLE,
    list_name      TEXT,
    price_label    TEXT                       -- the cost model's label the row was billed under (NULL = a row from before it)
);
"""

# Price columns of a billed read (shared by the display table and the run DB table).
S3_PRICE_COLUMNS = ("get_per_1000 DOUBLE", "list_per_1000 DOUBLE", "transfer_per_gb DOUBLE", "cost_usd DOUBLE",
                    "price_label TEXT")


def migrate_s3_metering(conn) -> None:
    """Widen an `s3_metering` written by an older build (additive only): the price columns, the list name, and a
    nullable list_id (a read that belongs to no list). Idempotent; older builds still open the widened table."""
    tables = {r[0] for r in conn.execute(
        "SELECT table_name FROM duckdb_tables() WHERE table_name IN ('s3_metering', 'run_s3_metering')").fetchall()}
    if "s3_metering" in tables:
        for ddl in (*S3_PRICE_COLUMNS, "list_name TEXT"):
            conn.execute(f"ALTER TABLE s3_metering ADD COLUMN IF NOT EXISTS {ddl}")
        conn.execute("ALTER TABLE s3_metering ALTER COLUMN list_id DROP NOT NULL")
    if "run_s3_metering" in tables:   # a run DB from an older build: the price columns only (no list_id / list_name)
        for ddl in S3_PRICE_COLUMNS:
            conn.execute(f"ALTER TABLE run_s3_metering ADD COLUMN IF NOT EXISTS {ddl}")


def _all_ddl(years: list[int]) -> list[str]:
    return [
        DDL_LISTS,
        DDL_LIST_RUN_HISTORY,
        _post2020_ddl(years),
        DDL_ALERTS,
        DDL_ALERT_BINS,
        DDL_EF,
        DDL_EF_BINS,
        DDL_EF_TARGET_YEAR_SUMS,
        DDL_EF_YIELD,
        DDL_VIZ_STATUS,
        _v_post2020_ddl(years),
        DDL_V_ALERTS,
        DDL_S3_METERING,
    ]


def _column_default(conn, table_name: str, column_name: str) -> str | None:
    """Return information_schema column_default (or None when unknown)."""
    try:
        row = conn.execute(
            """
            SELECT column_default
            FROM information_schema.columns
            WHERE table_name = ? AND column_name = ?
            """,
            [table_name, column_name],
        ).fetchone()
    except Exception:
        return None
    if row is None or row[0] is None:
        return None
    return str(row[0]).strip()


def _default_is(raw_default: str | None, expected: str) -> bool:
    if raw_default is None:
        return False
    d = raw_default.lower().replace("::varchar", "").replace(" ", "")
    token = f"'{expected.lower()}'"
    return d == expected.lower() or token in d


def _needs_legacy_status_upgrade(conn) -> bool:
    """True only when this DB still reports pre-flip status defaults."""
    return (
        _default_is(_column_default(conn, "lists", "status"), "COMPLETE")
        or _default_is(_column_default(conn, "alerts_results", "status"), "ok")
        or _default_is(_column_default(conn, "post2020_results", "status"), "ok")
    )


def _meta_ddl(conn) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS _results_schema_meta (
            key TEXT PRIMARY KEY,
            value TEXT,
            updated_at TIMESTAMP DEFAULT now()
        )
        """
    )


def _legacy_backfill_done(conn) -> bool:
    _meta_ddl(conn)
    row = conn.execute(
        "SELECT value FROM _results_schema_meta WHERE key = 'legacy_status_backfill_v1'"
    ).fetchone()
    return row is not None and str(row[0]).lower() == "done"


def _mark_legacy_backfill_done(conn) -> None:
    _meta_ddl(conn)
    conn.execute(
        """
        INSERT OR REPLACE INTO _results_schema_meta (key, value, updated_at)
        VALUES ('legacy_status_backfill_v1', 'done', now())
        """
    )


def _backfill_legacy_statuses(conn) -> None:
    """Status migration for databases created before the fail-closed status defaults.

    Demote only genuinely-empty never-adjudicated legacy defaults. Keep legitimate
    computed rows (including all-NULL metric rows with identity/load-order markers)
    as complete.

    Raises on any failure: the caller runs this inside one transaction and only marks
    the backfill done once every step has succeeded.
    """
    conn.execute(
        """
        UPDATE post2020_results
           SET status = 'error'
         WHERE status = 'ok'
           AND COALESCE(TRIM(error), '') <> ''
        """
    )
    conn.execute(
        """
        UPDATE post2020_results
           SET status = 'pending'
         WHERE status = 'ok'
           AND COALESCE(TRIM(error), '') = ''
           AND load_order IS NULL
           AND COALESCE(TRIM(name), '') = ''
           AND total_area_ha IS NULL
           AND sbtn_area_ha IS NULL
           AND jrc_area_ha IS NULL
           AND sbtn_loss_ha IS NULL
           AND jrc_loss_ha IS NULL
           AND geometry_geojson IS NULL
        """
    )
    conn.execute(
        """
        UPDATE post2020_results
           SET status = 'pending'
         WHERE status IS NULL
            OR status NOT IN ('pending', 'ok', 'error')
        """
    )

    conn.execute(
        """
        UPDATE alerts_results
           SET status = 'error'
         WHERE status = 'ok'
           AND COALESCE(TRIM(error), '') <> ''
        """
    )
    conn.execute(
        """
        UPDATE alerts_results
           SET status = 'pending'
         WHERE status = 'ok'
           AND COALESCE(TRIM(error), '') = ''
           AND load_order IS NULL
           AND COALESCE(TRIM(name), '') = ''
           AND total_area_ha IS NULL
           AND alert_area_ha IS NULL
           AND sbtn_alert_area_ha IS NULL
           AND jrc_alert_area_ha IS NULL
           AND window_start IS NULL
           AND window_end IS NULL
        """
    )
    conn.execute(
        """
        UPDATE alerts_results
           SET status = 'pending'
         WHERE status IS NULL
            OR status NOT IN ('pending', 'ok', 'error')
        """
    )

    conn.execute(
        """
        UPDATE lists AS l
           SET status = 'COMPLETE'
         WHERE l.status IS NULL
           AND (
                EXISTS (
                    SELECT 1 FROM post2020_results p
                     WHERE p.list_id = l.list_id
                       AND p.status IN ('ok', 'error')
                )
             OR EXISTS (
                    SELECT 1 FROM alerts_results a
                     WHERE a.list_id = l.list_id
                       AND a.status IN ('ok', 'error')
                )
           )
        """
    )
    conn.execute(
        """
        UPDATE lists AS l
           SET status = 'INCOMPLETE'
         WHERE l.status = 'COMPLETE'
           AND NOT EXISTS (
                SELECT 1 FROM post2020_results p
                 WHERE p.list_id = l.list_id
                   AND p.status IN ('ok', 'error')
           )
           AND NOT EXISTS (
                SELECT 1 FROM alerts_results a
                 WHERE a.list_id = l.list_id
                   AND a.status IN ('ok', 'error')
           )
        """
    )
    conn.execute(
        """
        UPDATE lists
           SET status = 'INCOMPLETE'
         WHERE status IS NULL
            OR status NOT IN ('COMPLETE', 'INCOMPLETE')
        """
    )


def get_schema_version(conn) -> int:
    """The recorded schema version; 0 for a database that predates the version row."""
    try:
        row = conn.execute(
            "SELECT value FROM _results_schema_meta WHERE key = ?", [_SCHEMA_VERSION_KEY]
        ).fetchone()
        return int(row[0]) if row is not None else 0
    except (duckdb.CatalogException, TypeError, ValueError):
        return 0


def _record_schema_version(conn) -> None:
    """Write SCHEMA_VERSION, never lowering a version a newer build already recorded."""
    _meta_ddl(conn)
    if get_schema_version(conn) >= SCHEMA_VERSION:
        return
    conn.execute(
        """
        INSERT OR REPLACE INTO _results_schema_meta (key, value, updated_at)
        VALUES (?, ?, now())
        """,
        [_SCHEMA_VERSION_KEY, str(SCHEMA_VERSION)],
    )


_BACKFILL_RETRY_KEY = "legacy_status_backfill_v1_retry"


def _legacy_backfill_retry_pending(conn) -> bool:
    """True after a failed backfill. The legacy defaults are refreshed on that same start,
    so the defaults alone can no longer tell the next start that the data still needs it."""
    try:
        row = conn.execute(
            "SELECT 1 FROM _results_schema_meta WHERE key = ?", [_BACKFILL_RETRY_KEY]
        ).fetchone()
    except duckdb.CatalogException:
        return False
    return row is not None


def _run_legacy_backfill(conn) -> bool:
    """Backfill and mark done in ONE transaction. On any failure roll back, log, and
    leave the marker unset so the next start retries; startup itself is not blocked."""
    try:
        conn.execute("BEGIN TRANSACTION")
        _backfill_legacy_statuses(conn)
        _mark_legacy_backfill_done(conn)
        conn.execute("DELETE FROM _results_schema_meta WHERE key = ?", [_BACKFILL_RETRY_KEY])
        conn.execute("COMMIT")
        return True
    except Exception:
        _LOG.warning(
            "legacy status backfill failed; rolled back and will retry on next start",
            exc_info=True,
        )
        try:
            conn.execute("ROLLBACK")
        except Exception:
            _LOG.debug("rollback after failed legacy backfill raised", exc_info=True)
        try:
            conn.execute(
                "INSERT OR REPLACE INTO _results_schema_meta (key, value, updated_at) "
                "VALUES (?, 'pending', now())",
                [_BACKFILL_RETRY_KEY],
            )
        except Exception:
            _LOG.warning("could not record the pending legacy backfill retry", exc_info=True)
        return False


# The post2020 row owns the geometry, so it is rewritten last: a start that stops part-way
# still selects the key on the next start, and every repeat is a no-op because only rows that
# still carry the old prefix are touched.
_LEGACY_UNSUPPORTED_GEOMETRY_TABLES = ("alerts_results", "ef_results", "post2020_results")
_LEGACY_GEOMETRY_CODES = {
    "Point": "POINT_SIZE_REQUIRED",
    "MultiPoint": "POINT_SIZE_REQUIRED",
    "LineString": "GEOMETRY_NOT_AREA",
    "MultiLineString": "GEOMETRY_NOT_AREA",
}


def _legacy_geometry_error_message(geometry_geojson) -> str | None:
    """The GeometryProblemError text for an old UnsupportedGeometryError row, from its own GeoJSON type.

    Only a point or a line carries a replacement; any other type, or no/unreadable geometry, returns None
    and the row keeps its stored text (the reader then classifies it as the neutral LEGACY_UNCODED).
    """
    try:
        geometry = json.loads(geometry_geojson)
    except (TypeError, ValueError):
        return None
    if not isinstance(geometry, dict):
        return None
    code = _LEGACY_GEOMETRY_CODES.get(geometry.get("type"))
    if code is None:
        return None
    from app.core.engine import GeometryProblemError

    return f"GeometryProblemError: {GeometryProblemError([code])}"


def _rewrite_legacy_unsupported_geometry_errors(conn) -> None:
    """Rewrite the rows a dev/test build wrote with UnsupportedGeometryError, by their own geometry type.

    Idempotent: a rewritten row no longer starts with the old prefix. The post2020 row owns the geometry;
    the alerts and ef rows of the same key follow it only while they themselves still carry that prefix,
    so a successful or differently-failed sibling keeps its status and text. The post2020 row is written
    last, so a start that stops part-way finishes on the next start. A key whose post2020 row is absent
    or has no usable point/line geometry is left untouched, so the reader's neutral path (LEGACY_UNCODED)
    applies.
    """
    rows = conn.execute(
        """
        SELECT list_id, location_id, geometry_geojson
        FROM post2020_results
        WHERE error LIKE 'UnsupportedGeometryError:%'
        """
    ).fetchall()
    for list_id, location_id, geometry_geojson in rows:
        message = _legacy_geometry_error_message(geometry_geojson)
        if message is None:
            continue
        for table in _LEGACY_UNSUPPORTED_GEOMETRY_TABLES:
            conn.execute(
                f"""
                UPDATE {table}
                   SET error = ?
                 WHERE list_id = ? AND location_id = ?
                   AND error LIKE 'UnsupportedGeometryError:%'
                """,
                [message, list_id, location_id],
            )


def init_db(conn, years: list[int] | None = None) -> None:
    """Create tables + views if absent. Idempotent. Year columns generated
    from `years` (default = config bounds)."""
    needs_legacy_backfill = _needs_legacy_status_upgrade(conn)

    if years is None:
        years = _default_years()
    tables = {r[0] for r in conn.execute(
        "SELECT table_name FROM duckdb_tables()").fetchall()}
    if "lists" in tables:
        for ddl in (
            "ADD COLUMN IF NOT EXISTS processed_date TEXT",          # provenance stamp
            "ADD COLUMN IF NOT EXISTS dataset_version TEXT",         # dataset snapshot id
            "ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'INCOMPLETE'",
            "ADD COLUMN IF NOT EXISTS computed INTEGER",
            "ADD COLUMN IF NOT EXISTS total INTEGER",
            "ADD COLUMN IF NOT EXISTS run_started_at TIMESTAMP",     # run accept instant
            "ADD COLUMN IF NOT EXISTS run_finished_at TIMESTAMP",    # last-terminal instant
            "ADD COLUMN IF NOT EXISTS current_run_id TEXT",          # run whose rows the list shows
        ):
            conn.execute(f"ALTER TABLE lists {ddl}")
    if "alerts_results" in tables:
        for ddl in (
            "ADD COLUMN IF NOT EXISTS window_end DATE",
            "ADD COLUMN IF NOT EXISTS window_end_mode TEXT DEFAULT 'auto'",
            "ADD COLUMN IF NOT EXISTS area_ha_target DOUBLE",      # area reconciliation
            "ADD COLUMN IF NOT EXISTS area_deviation DOUBLE",      # area reconciliation
        ):
            conn.execute(f"ALTER TABLE alerts_results {ddl}")
    # Lists provenance for the emissions-factor analysis, as the post2020_/alerts_ pair (the lists row carries one
    # provenance pair per run; the ef pair is the same run's, stamped when the list opted in).
    if "lists" in tables:
        for ddl in (
            "ADD COLUMN IF NOT EXISTS ef_analysis_date TEXT",
            "ADD COLUMN IF NOT EXISTS ef_dataset_version TEXT",
        ):
            conn.execute(f"ALTER TABLE lists {ddl}")
    # The per-location commodity carrier of the emissions-factor analysis (a display DB written before it existed).
    if "ef_results" in tables:
        for ddl in (
            "ADD COLUMN IF NOT EXISTS commodity TEXT",
            "ADD COLUMN IF NOT EXISTS commodity_code TEXT",
        ):
            conn.execute(f"ALTER TABLE ef_results {ddl}")
    # Widen an existing viz_status with the two readiness extras.
    if "viz_status" in tables:
        for ddl in (
            "ADD COLUMN IF NOT EXISTS viz_contract INTEGER",
            "ADD COLUMN IF NOT EXISTS version_date TEXT",
        ):
            conn.execute(f"ALTER TABLE viz_status {ddl}")
    if "post2020_results" in tables:
        for ddl in (
            "ADD COLUMN IF NOT EXISTS annotation TEXT",             # per-location note
            "ADD COLUMN IF NOT EXISTS area_ha_target DOUBLE",       # area reconciliation
            "ADD COLUMN IF NOT EXISTS area_deviation DOUBLE",       # area reconciliation
        ):
            conn.execute(f"ALTER TABLE post2020_results {ddl}")
        # Idempotently alter any missing configured display year columns onto post2020_results
        # so that when user updates config with a new year (e.g. 2026), the table is widened,
        # and the subsequent view creation can reference those columns without BinderException.
        for y in years:
            for col in (f"sbtn_loss_{y}", f"jrc_loss_{y}"):
                conn.execute(f"ALTER TABLE post2020_results ADD COLUMN IF NOT EXISTS {col} DOUBLE")

    # Fail-closed defaults: refresh table defaults on existing DBs.
    if "lists" in tables:
        conn.execute("ALTER TABLE lists ALTER COLUMN status SET DEFAULT 'INCOMPLETE'")
    if "alerts_results" in tables:
        conn.execute("ALTER TABLE alerts_results ALTER COLUMN status SET DEFAULT 'pending'")
    if "post2020_results" in tables:
        conn.execute("ALTER TABLE post2020_results ALTER COLUMN status SET DEFAULT 'pending'")

    for ddl in _all_ddl(years):
        conn.execute(ddl)
    migrate_s3_metering(conn)
    _rewrite_legacy_unsupported_geometry_errors(conn)

    if (needs_legacy_backfill or _legacy_backfill_retry_pending(conn)) and not _legacy_backfill_done(conn):
        _run_legacy_backfill(conn)

    _record_schema_version(conn)


# ── Run-shape DDL (ephemeral per-run DB; keyed by run_id) ───────────────────
RUNS_DDL = """
CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    input_file TEXT,
    started_at TIMESTAMP,
    finished_at TIMESTAMP,
    locations_ok INTEGER,
    locations_error INTEGER,
    dataset_versions JSON
);
"""

def _run_post2020_ddl(years: list[int]) -> str:
    year_cols = ",\n    ".join(
        [f"sbtn_loss_{y}_ha DOUBLE" for y in years]
        + [f"jrc_loss_{y}_ha DOUBLE" for y in years]
    )
    driver_cols = ",\n    ".join(f"driver_{k}_ha DOUBLE" for k in DRIVER_KEYS)
    return f"""
    CREATE TABLE IF NOT EXISTS run_post2020_results (
        run_id TEXT, location_id INTEGER, name TEXT, status TEXT, error TEXT,
        geometry_geojson TEXT,
        total_area_ha DOUBLE, sbtn_area_ha DOUBLE, jrc_area_ha DOUBLE,
        sbtn_loss_ha DOUBLE, jrc_loss_ha DOUBLE,
        {year_cols},
        {driver_cols},
        area_ha_target DOUBLE, area_deviation DOUBLE,
        wall_time_s DOUBLE
    );
    """

RUN_ALERTS_DDL = """
CREATE TABLE IF NOT EXISTS run_alerts_results (
    run_id TEXT, location_id INTEGER, name TEXT, status TEXT, error TEXT,
    total_area_ha DOUBLE, alert_area_ha DOUBLE,
    sbtn_alert_area_ha DOUBLE, jrc_alert_area_ha DOUBLE,
    area_ha_target DOUBLE, area_deviation DOUBLE,
    wall_time_s DOUBLE
);
"""

RUN_ALERT_BINS_DDL = """
CREATE TABLE IF NOT EXISTS run_alert_day_bins (
    run_id TEXT, location_id INTEGER, day_number INTEGER,
    alert_area_ha DOUBLE, sbtn_alert_area_ha DOUBLE, jrc_alert_area_ha DOUBLE
);
"""

RUN_EF_DDL = """
CREATE TABLE IF NOT EXISTS run_ef_results (
    run_id TEXT, location_id INTEGER, name TEXT, status TEXT, error TEXT,
    total_area_ha DOUBLE, outside_tcl_coverage BOOLEAN,
    area_ha_target DOUBLE, area_deviation DOUBLE,
    wall_time_s DOUBLE,
    commodity TEXT, commodity_code TEXT
);
"""

# The yields the run's locations were given (an uploaded column, or carried forward by a rerun); copied to `ef_yield`.
RUN_EF_YIELD_DDL = """
CREATE TABLE IF NOT EXISTS run_ef_yield (
    run_id TEXT, location_id INTEGER, year INTEGER, yield_kg_ha DOUBLE
);
"""

RUN_EF_BINS_DDL = """
CREATE TABLE IF NOT EXISTS run_ef_loss_year_bins (
    run_id TEXT, location_id INTEGER, gas TEXT, loss_year INTEGER, mgco2e DOUBLE
);
"""

RUN_EF_TARGET_YEAR_SUMS_DDL = """
CREATE TABLE IF NOT EXISTS run_ef_target_year_sums (
    run_id TEXT, location_id INTEGER, gas TEXT, year INTEGER, mgco2e DOUBLE
);
"""

# The analysis phase's S3 measurement rides in the run DB and is bridged to `s3_metering` at commit.
RUN_S3_METERING_DDL = """
CREATE TABLE IF NOT EXISTS run_s3_metering (
    run_id TEXT, phase TEXT, dataset TEXT, op TEXT, requests BIGINT, bytes BIGINT,
    get_per_1000 DOUBLE, list_per_1000 DOUBLE, transfer_per_gb DOUBLE, cost_usd DOUBLE, price_label TEXT
);
"""

def run_all_ddl(years: list[int]) -> list[str]:
    """All run-shape DDL statements (tables only; views via run_create_views)."""
    return [RUNS_DDL, _run_post2020_ddl(years), RUN_ALERTS_DDL, RUN_ALERT_BINS_DDL,
            RUN_EF_DDL, RUN_EF_BINS_DDL, RUN_EF_TARGET_YEAR_SUMS_DDL, RUN_EF_YIELD_DDL, RUN_S3_METERING_DDL]

def run_create_views(con) -> None:
    """Run-shape export views (mirror of the old store._create_views, renamed tables)."""
    con.execute("CREATE OR REPLACE VIEW v_export_post2020 AS "
                "SELECT * EXCLUDE (run_id) FROM run_post2020_results")
    con.execute("CREATE OR REPLACE VIEW v_export_alerts AS "
                "SELECT * EXCLUDE (run_id) FROM run_alerts_results")


# ── Public helpers ────────────────────────────
def post2020_columns(years: list[int]) -> list[str]:
    """Ordered display-shape column names for post2020_results (incl. per-year loss cols).
    Single source consumed by bridge.py and seed.py."""
    base = ["list_id", "location_id", "load_order", "name", "status", "error",
            "centroid_lat", "centroid_lon", "geometry_geojson",
            "total_area_ha", "sbtn_area_ha", "jrc_area_ha", "sbtn_loss_ha", "jrc_loss_ha"]
    year_cols = [f"sbtn_loss_{y}" for y in years] + [f"jrc_loss_{y}" for y in years]
    driver_cols = ["driver_perm_agric_ha", "driver_hard_commod_ha", "driver_shift_cult_ha",
                   "driver_logging_ha", "driver_wildfire_ha", "driver_settle_infra_ha",
                   "driver_other_nat_ha"]
    # Area-reconciliation columns are part of the display shape so the bridge
    # carries them run -> list. They are NULL-safe everywhere (a seeded or polygon row has
    # no analytic target) — see seed.STRUCTURAL_DEFAULT_COLUMNS.
    area_check_cols = ["area_ha_target", "area_deviation"]
    return base + year_cols + driver_cols + area_check_cols

def delete_result_rows(conn, list_id: str) -> None:
    """A list's result rows only (post2020_results, alerts_results, alert_day_bins), never its lists row.
    An in-place update swaps the results while the list's identity (name, created_at, notes) stays."""
    conn.execute("DELETE FROM post2020_results WHERE list_id = ?", [list_id])
    conn.execute("DELETE FROM alerts_results WHERE list_id = ?", [list_id])
    conn.execute("DELETE FROM alert_day_bins WHERE list_id = ?", [list_id])
    conn.execute("DELETE FROM ef_results WHERE list_id = ?", [list_id])
    conn.execute("DELETE FROM ef_loss_year_bins WHERE list_id = ?", [list_id])
    conn.execute("DELETE FROM ef_target_year_sums WHERE list_id = ?", [list_id])


def delete_list_rows(conn, list_id: str, *, keep_ef_yield: bool = False) -> None:
    """Idempotent delete of all display rows for a list_id
    (post2020_results, alerts_results, alert_day_bins, ef_*, lists)."""
    delete_result_rows(conn, list_id)
    if not keep_ef_yield:
        conn.execute("DELETE FROM ef_yield WHERE list_id = ?", [list_id])
    conn.execute("DELETE FROM lists WHERE list_id = ?", [list_id])

def insert_list_row(
    conn,
    list_id,
    list_name,
    commodity=None,
    analyses=("post2020",),
    processed_date=None,
    dataset_version=None,
    status="COMPLETE",
    computed=None,
    total=None,
    run_started_at=None,
    run_finished_at=None,
    run_id=None,
) -> None:
    """Insert the lists metadata row (location_count = ok + error rows).

    `run_started_at`/`run_finished_at` are the run's accept and last-terminal instants (naive UTC in the
    column); they are written only by the run paths that measured them — never derived from last_run/created_at.
    `run_id` records which run's rows this list shows, so an in-place swap can archive the superseded
    run's figures and the served S3 analysis counts only the current run."""
    conn.execute("""
        INSERT INTO lists (list_id, name, location_count, commodity, analyses,
                           last_run, processed_date, dataset_version,
                           status, computed, total, run_started_at, run_finished_at, current_run_id)
        SELECT ?, ?, COUNT(*), ?, ?, NOW(), ?, ?, ?, ?, ?, ?, ?, ?
        FROM post2020_results WHERE list_id = ?
    """, [list_id, list_name, commodity, list(analyses),
          processed_date, dataset_version, status, computed, total,
          utc_naive(run_started_at), utc_naive(run_finished_at), run_id, list_id])

