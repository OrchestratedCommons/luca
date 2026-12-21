# SPDX-License-Identifier: Apache-2.0

"""List-level reads and edits: list rows, dataset versions, viz status, rename/delete/update, polygon overlay.

Moved out of queries.py, which re-exports every public name here.
"""
import duckdb

from app.results import centroid
from app.results.viz_status_vocab import (
    COLUMN_ABSENT,
    COLUMN_PRESENT,
    IDLE,
    IDLE_FORMAT_CHANGED,
    TABLE_ABSENT,
    UNDETERMINED,
    VizStatusSchemaUnavailable,
    failure_reason_column_state,
    format_changed_at_read,
    heal_failure_reason_column,
    read_list_extras,
    sort_rank,
)


def _rows(cur) -> list[dict]:
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]

def display_tables_exist(conn) -> bool:
    """True once the display DB carries the `lists` table (created with the first list)."""
    row = conn.execute(
        "SELECT count(*) FROM information_schema.tables WHERE table_name = 'lists'"
    ).fetchone()
    return bool(row and row[0])


def get_lists(conn) -> list[dict]:
    cur = conn.execute(
        "SELECT list_id, name, location_count, commodity, analyses, "
        "last_run, created_at, status, computed, total, run_started_at, run_finished_at "
        "FROM lists ORDER BY created_at DESC")
    return _rows(cur)


def _merged_record(dataset_version, ef_dataset_version, *, ef_wins: bool = False):
    """A list's recorded provenance. A list the emissions-factor pass was ADDED to later records that pass's sources
    apart (`ef_dataset_version`); they are reported together with the base run's. Every key the base names keeps the
    base entry (the pixel area is read by BOTH passes; "newer data" stays measured against what the base run read); a
    key of the EF pass (`datasets.ef_only_keys`) the base lacks is filled from the EF record; no other EF key is added,
    never the EF vintage marker. `ef_wins` is the EF view of the same merge (the ef analysis' data-used sidecar): the
    EF entry wins for those keys. A base that is a non-JSON marker (the demo seed) is returned unchanged; an absent or
    unusable-JSON base counts as empty. A list analysed with ef from upload records the same value in both columns."""
    if ef_dataset_version is None or ef_dataset_version == dataset_version:
        return dataset_version
    import json

    from app.core import datasets  # lazy: keeps this module's import closure small

    def _d(v):
        if isinstance(v, str):
            try:
                v = json.loads(v)
            except ValueError:
                return None
        return v if isinstance(v, dict) else None

    ef = _d(ef_dataset_version)
    if ef is None:
        return dataset_version
    base = _d(dataset_version)
    if base is None:
        if isinstance(dataset_version, str) and not dataset_version.lstrip().startswith(("{", "[")):
            return dataset_version
        base = {}
    ef_part = {k: ef[k] for k in datasets.ef_only_keys() if k in ef}
    return json.dumps({**ef_part, **base} if not ef_wins else {**base, **ef_part})


def get_list_dataset_versions(conn, list_id: str | None = None, *, ef_wins: bool = False) -> dict[str, str | None]:
    """Each list's recorded run provenance (`lists.dataset_version`, with the sources of a later-added emissions-factor
    pass), for the vintage summary.

    With `list_id`, the one list's row (what the map pins to); without it, every list. `ef_wins` = the EF view
    (see `_merged_record`).
    """
    sql = "SELECT list_id, dataset_version, ef_dataset_version FROM lists"
    rows = conn.execute(sql + (" WHERE list_id = ?" if list_id is not None else ""),
                        [list_id] if list_id is not None else []).fetchall()
    return {r[0]: _merged_record(r[1], r[2], ef_wins=ef_wins) for r in rows}


def get_list_meta(conn, list_id: str) -> dict | None:
    cur = conn.execute(
        "SELECT list_id, name, location_count, commodity, analyses, last_run, created_at, "
        "status, computed, total, run_started_at, run_finished_at FROM lists WHERE list_id = ?",
        [list_id],
    )
    rows = _rows(cur)
    return rows[0] if rows else None


def _viz_status_select(conn, list_id: str) -> list[dict]:
    cur = conn.execute(
        """
        SELECT p.list_id, p.location_id, p.name,
               COALESCE(v.status, 'Idle') AS viz_status,
               v.error_message, v.failure_reason, v.updated_at
        FROM post2020_results p
        LEFT JOIN viz_status v
          ON v.list_id = p.list_id AND v.location_id = p.location_id
        WHERE p.list_id = ? AND p.location_id >= 0
        """,
        [list_id],
    )
    return _rows(cur)


def _legacy_viz_status_fallback(conn, list_id: str) -> list[dict]:
    """Missing-table degradation (CatalogException -> all UNDETERMINED).
    Reached only when the viz_status table is absent, so every row is an undetermined
    read, never a nothing-is-outstanding Idle."""
    cur = conn.execute(
        "SELECT list_id, location_id, name FROM post2020_results "
        "WHERE list_id = ? AND location_id >= 0",
        [list_id],
    )
    rows = _rows(cur)
    for r in rows:
        r["viz_status"] = UNDETERMINED
        r["error_message"] = None
        r["failure_reason"] = None
        r["updated_at"] = None
    return rows


def _viz_column_state_or_refuse(conn) -> str:
    """Fail-closed column-state probe. This module keeps its own copy because the import fence
    forbids importing app.core.viz_status from the results layer."""
    try:
        return failure_reason_column_state(conn)
    except duckdb.Error as exc:
        raise VizStatusSchemaUnavailable(
            "CATALOG_UNREADABLE", "failure_reason_column_state", driver_error=exc
        ) from exc


def _viz_heal_or_refuse(conn) -> None:
    """Heal the failure_reason column, or refuse. Local copy for the same reason as above."""
    try:
        heal_failure_reason_column(conn)
    except duckdb.InvalidInputException as exc:
        raise VizStatusSchemaUnavailable(
            "HEAL_REJECTED", "heal_failure_reason_column", driver_error=exc
        ) from exc
    except duckdb.Error as exc:
        raise VizStatusSchemaUnavailable(
            "HEAL_FAILED", "heal_failure_reason_column", driver_error=exc
        ) from exc


def _legacy_viz_status_binder(
    conn, list_id: str, binder: duckdb.BinderException
) -> list[dict]:
    """The BinderException branch: heal the column, propagate an unrelated error, or refuse.

    Called only from inside the `except duckdb.BinderException:` handler of
    get_viz_status_for_list, so a refusal raised here propagates past the sibling
    CatalogException handler instead of degrading to all-Idle. The retry is
    used at most once per read call and re-enters this table with a freshly computed
    state.
    """
    state = _viz_column_state_or_refuse(conn)
    if state is TABLE_ABSENT:
        raise VizStatusSchemaUnavailable("TABLE_ABSENT", "failure_reason_column_state")
    if state is COLUMN_PRESENT:
        raise binder  # unrelated defect: propagate as itself
    _viz_heal_or_refuse(conn)
    try:
        return _viz_status_select(conn, list_id)
    except duckdb.BinderException as retry_binder:
        state2 = _viz_column_state_or_refuse(conn)
        if state2 is COLUMN_PRESENT:
            raise retry_binder
        if state2 is COLUMN_ABSENT:
            raise VizStatusSchemaUnavailable(
                "HEAL_INEFFECTIVE", "heal_failure_reason_column"
            )
        raise VizStatusSchemaUnavailable("TABLE_ABSENT", "failure_reason_column_state")


def get_viz_status_for_list(
    conn, list_id: str, *, viz_contract: int | None = None
) -> list[dict]:
    """Per-AOI viz status projection for a list, action-first sorted.

    Uses implicit Idle for locations that have no row in viz_status. The projection does
    not compute footprint bytes; that remains the per-AOI endpoint contract. A database
    that predates the failure_reason column is healed, propagated or refused: the
    BinderException branch is entered on the exception and the action is decided on the
    column-presence fact.

    `viz_contract` given (the router passes the current store contract): a Complete row whose
    recorded `viz_contract` is NULL (a pyramid-era row), another contract, or an absent column is REPORTED
    as Idle `format_changed`, at the Idle sort rank, so the page never claims Ready for a store this
    contract cannot read. Rows carry `version_date`. Both extras come from the one
    tolerant reader `viz_status_vocab.read_list_extras`.
    """
    try:
        rows = _viz_status_select(conn, list_id)
    except duckdb.CatalogException:
        rows = _legacy_viz_status_fallback(conn, list_id)
    except duckdb.BinderException as binder:
        rows = _legacy_viz_status_binder(conn, list_id, binder)

    extras = read_list_extras(conn, list_id)
    for r in rows:
        vs = r["viz_status"]
        # A persisted value this system does not recognise is an undetermined read,
        # displayed as UNDETERMINED, never the raw value and never Idle. sort_rank then
        # resolves it through that rank (rank 1).
        if vs != UNDETERMINED and vs not in integrity.KNOWN_WIRE_STATUSES:
            r["viz_status"] = UNDETERMINED
        contract, version_date = extras.get(int(r["location_id"]), (None, None))
        r["viz_contract"] = contract
        r["version_date"] = version_date
        if format_changed_at_read(r["viz_status"], contract, viz_contract):
            r["viz_status"] = IDLE
            r["failure_reason"] = IDLE_FORMAT_CHANGED
        r["sort_rank"] = sort_rank(r["viz_status"])
    rows.sort(key=lambda r: (r["sort_rank"], r["location_id"]))
    return rows


def rename_list(conn, list_id: str, new_name: str) -> bool:
    """Rename a list. Returns False if the list_id does not exist.

    Wrapped in an explicit BEGIN/COMMIT/ROLLBACK transaction for durable
    persistence. DuckDB persists a bare UPDATE across connection close and reopen, so
    the transaction is defense in depth rather than a requirement.
    """
    existed = conn.execute(
        "SELECT 1 FROM lists WHERE list_id = ?", [list_id]).fetchone() is not None
    if not existed:
        return False
    conn.execute("BEGIN TRANSACTION")
    try:
        conn.execute("UPDATE lists SET name = ? WHERE list_id = ?", [new_name, list_id])
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    return True


def delete_list(conn, list_id: str) -> bool:
    """Delete a list and all its child rows atomically. Returns False if it did
    not exist. Wrapped in a transaction, as bridge.py does."""
    from app.results import schema

    existed = conn.execute(
        "SELECT 1 FROM lists WHERE list_id = ?", [list_id]).fetchone() is not None
    conn.execute("BEGIN TRANSACTION")
    try:
        schema.delete_list_rows(conn, list_id)    # the one delete carrier: every child table, ef_yield included
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    return existed


def update_location(conn, list_id: str, loc_id: int,
                    name: str | None = None,
                    annotation: str | None = None) -> bool:
    """Update a location's display name and/or annotation. Returns False if the
    location does not exist in this list. `name` writes to BOTH post2020_results
    and alerts_results, and to ef_results when the list has EF rows (keeps table/view
    names consistent; run_* history tables are never touched). `annotation` writes to
    post2020_results only. Passing None for a field leaves it unchanged; passing
    "" (empty string) sets that field to empty (this is how an annotation is cleared).

    All writes are wrapped in one explicit BEGIN/COMMIT/ROLLBACK transaction
    for durable persistence. A failure between the post- and alerts-name
    UPDATEs cannot leave the tables inconsistent.
    """
    existed = conn.execute(
        "SELECT 1 FROM post2020_results WHERE list_id = ? AND location_id = ?",
        [list_id, loc_id]).fetchone() is not None
    if not existed:
        return False
    conn.execute("BEGIN TRANSACTION")
    try:
        if name is not None:
            conn.execute("UPDATE post2020_results SET name = ? WHERE list_id = ? AND location_id = ?",
                         [name, list_id, loc_id])
            conn.execute("UPDATE alerts_results   SET name = ? WHERE list_id = ? AND location_id = ?",
                         [name, list_id, loc_id])
            conn.execute("UPDATE ef_results       SET name = ? WHERE list_id = ? AND location_id = ?",
                         [name, list_id, loc_id])
        if annotation is not None:
            conn.execute("UPDATE post2020_results SET annotation = ? WHERE list_id = ? AND location_id = ?",
                         [annotation, list_id, loc_id])
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    return existed


def get_polygons_overlay(conn, list_id: str) -> list[dict]:
    """Per-location geometry + identity + status from v_post2020_display for map overlays.

    Excludes the aggregate row (location_id = -1). Returns geometry_geojson as raw TEXT;
    the router parses it to a dict via json.loads. Error rows ARE included (status renders on
    the map; their geometry may be NULL). Roster-complete: every post2020 base row for the
    list, ordered by load_order. Reads only the landed display tables.
    """
    cur = conn.execute(
        "SELECT location_id, load_order, name, status, "
        "centroid_lat, centroid_lon, total_area_ha, sbtn_loss_ha, jrc_loss_ha, geometry_geojson "
        "FROM v_post2020_display "
        "WHERE list_id = ? AND location_id != -1 "
        "ORDER BY load_order",
        [list_id],
    )
    rows = _rows(cur)
    # A list committed before the bridge wrote centroids has NULL there but still stores its geometry:
    # the marker is derived from it, so the overlay needs no re-run to place a location.
    centroid.fill_row_centroids(rows)
    return rows


# Imported last: integrity imports app.results.queries, which imports this module (see queries.py).
from app.results import integrity  # noqa: E402
