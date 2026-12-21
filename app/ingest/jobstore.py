# SPDX-License-Identifier: Apache-2.0

"""app.ingest.jobstore — the DuckDB-backed store for upload jobs and their per-record results.

Every state change goes through a process-wide lock and the shared connection manager; the
`_claim` / `claim_*` helpers are compare-and-set transitions so a user-won control state
(discard, partial commit) is never overwritten by a background worker.
"""

from __future__ import annotations

import glob
import json
import os
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

import duckdb

from app.core.models import JobRecord, JobRecordRow
from app.results import dbconnect

_JOB_DB_LOCK = threading.Lock()

# The job states that mean a run is still in flight for its list (one list, one update at a time). This is
# the single definition: `count_inflight`, `active_job_for_list` and `inflight_by_list` all read it.
ACTIVE_STATES = (
    "queued", "parsing", "awaiting_window", "analysing",
    "awaiting_commit", "committing", "partial_committing", "discarding",
)


def jobstore_path(cfg) -> str:
    return f"{cfg.output.duckdb_path}{cfg.ingest.async_upload.job_store_suffix}"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _connect_rw(cfg):
    # Go through the process connection manager: an open racing another thread's close of the jobs DB
    # raises "Unique file handle conflict" (a 500 on /api/settings/sources/*).
    return dbconnect.connect(jobstore_path(cfg), retry_s=cfg.output.connect_retry_s)


def _connect_ro(cfg):
    # read-only INTENT (enforced by dbconnect); the file is opened under the one process configuration
    return dbconnect.connect(jobstore_path(cfg), read_only=True, retry_s=cfg.output.connect_retry_s)


@contextmanager
def rw(cfg):
    """A read-write connection to the jobs DB, held under the process-wide job-store lock.

    The public way for other modules to write the jobs DB (download and version jobs share it).
    """
    with _JOB_DB_LOCK:
        con = _connect_rw(cfg)
        try:
            yield con
        finally:
            con.close()


@contextmanager
def ro(cfg, *, locked: bool = False):
    """A read-only connection to the jobs DB; `locked=True` also holds the job-store lock."""
    if locked:
        with _JOB_DB_LOCK:
            con = _connect_ro(cfg)
            try:
                yield con
            finally:
                con.close()
        return
    con = _connect_ro(cfg)
    try:
        yield con
    finally:
        con.close()


def init_jobstore(cfg) -> None:
    path = jobstore_path(cfg)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with _JOB_DB_LOCK:
        con = _connect_rw(cfg)
        try:
            con.execute(
                """
                CREATE TABLE IF NOT EXISTS upload_jobs (
                    job_id            VARCHAR PRIMARY KEY,
                    list_id           VARCHAR NOT NULL,
                    list_name         VARCHAR,
                    commodity         VARCHAR,
                    state             VARCHAR NOT NULL,
                    records_total     INTEGER DEFAULT 0,
                    records_processed INTEGER DEFAULT 0,
                    locations_ok      INTEGER DEFAULT 0,
                    locations_error   INTEGER DEFAULT 0,
                    run_id            VARCHAR,
                    run_db_path       VARCHAR,
                    tmp_path          VARCHAR,
                    window_json       VARCHAR,
                    error_code        VARCHAR,
                    error_message     VARCHAR,
                    error_detail      VARCHAR,
                    list_status       VARCHAR,
                    created_at        TIMESTAMP,
                    updated_at        TIMESTAMP,
                    sizing_json       VARCHAR,
                    field_map_json    VARCHAR,
                    source_crs        VARCHAR,
                    geometry_source   VARCHAR,
                    analyses_ef       BOOLEAN,
                    ef_processed      INTEGER,
                    ef_total          INTEGER
                )
                """
            )
            # Four trailing VARCHAR columns were appended over time, always in this order:
            # sizing_json, field_map_json, source_crs, geometry_source. They appear in that
            # order in the CREATE above AND in the ALTERs below, matching the `warnings`
            # migration idiom. _row_to_job indexes POSITIONALLY, but the positions come
            # from THIS module's explicit SELECT lists, not from the physical table order,
            # so a legacy DB migrated by any subset reads back correctly. Whoever appends
            # the NEXT column must re-read all four together — a stale index is a SILENT
            # field-shift, not a crash.
            con.execute(
                "ALTER TABLE upload_jobs ADD COLUMN IF NOT EXISTS sizing_json VARCHAR"
            )
            con.execute(
                "ALTER TABLE upload_jobs ADD COLUMN IF NOT EXISTS field_map_json VARCHAR"
            )
            con.execute(
                "ALTER TABLE upload_jobs ADD COLUMN IF NOT EXISTS source_crs VARCHAR"
            )
            con.execute(
                "ALTER TABLE upload_jobs ADD COLUMN IF NOT EXISTS geometry_source VARCHAR"
            )
            con.execute(
                "ALTER TABLE upload_jobs ADD COLUMN IF NOT EXISTS analyses_ef BOOLEAN"
            )
            con.execute(
                "ALTER TABLE upload_jobs ADD COLUMN IF NOT EXISTS ef_processed INTEGER"
            )
            con.execute(
                "ALTER TABLE upload_jobs ADD COLUMN IF NOT EXISTS ef_total INTEGER"
            )
            con.execute(
                """
                CREATE TABLE IF NOT EXISTS upload_job_records (
                    job_id       VARCHAR NOT NULL,
                    load_order   INTEGER NOT NULL,
                    name         VARCHAR,
                    phase        VARCHAR NOT NULL,
                    status       VARCHAR NOT NULL,
                    error_code   VARCHAR,
                    error_codes  VARCHAR,
                    explanation  VARCHAR,
                    warnings     VARCHAR,
                    PRIMARY KEY (job_id, load_order)
                )
                """
            )
            con.execute(
                "ALTER TABLE upload_job_records ADD COLUMN IF NOT EXISTS warnings VARCHAR"
            )
            con.execute(
                "ALTER TABLE upload_job_records ADD COLUMN IF NOT EXISTS error_codes VARCHAR"
            )
        finally:
            con.close()


def _row_to_job(row) -> JobRecord:
    if row is None:
        return None
    detail = row[15]
    if detail:
        try:
            detail = json.loads(detail)
        except Exception:  # noqa: BLE001
            detail = {}
    else:
        detail = None
    return JobRecord(
        job_id=row[0],
        list_id=row[1],
        list_name=row[2],
        commodity=row[3],
        state=row[4],
        records_total=row[5] or 0,
        records_processed=row[6] or 0,
        locations_ok=row[7] or 0,
        locations_error=row[8] or 0,
        run_id=row[9],
        run_db_path=row[10],
        tmp_path=row[11],
        window_json=row[12],
        error_code=row[13],
        error_message=row[14],
        error_detail=detail,
        list_status=row[16],
        # Indices 17/18/19/20 are derived from THIS module's SELECT lists, which
        # name every column explicitly in the same deterministic order as the DDL.
        # Whoever appends the NEXT column must re-read them here — a stale index is a
        # SILENT field-shift, not a crash.
        sizing_json=row[17] if len(row) > 17 else None,         # appended first
        field_map_json=row[18] if len(row) > 18 else None,      # appended second
        source_crs=row[19] if len(row) > 19 else None,          # appended third
        geometry_source=row[20] if len(row) > 20 else None,     # appended fourth
        analyses_ef=bool(row[21]) if len(row) > 21 else False,  # appended fifth
        ef_processed=row[22] if len(row) > 22 else None,        # appended sixth
        ef_total=row[23] if len(row) > 23 else None,            # appended seventh
    )


def count_inflight(cfg) -> int:
    if not os.path.exists(jobstore_path(cfg)):
        return 0
    con = _connect_ro(cfg)
    try:
        placeholders = ",".join(["?"] * len(ACTIVE_STATES))
        row = con.execute(
            f"SELECT COUNT(*) FROM upload_jobs WHERE state IN ({placeholders})",
            list(ACTIVE_STATES),
        ).fetchone()
        return int(row[0] if row else 0)
    finally:
        con.close()


def active_job_for_list(cfg, list_id: str):
    """The newest in-flight job whose list_id is `list_id` (or None). The single source behind the
    RERUN_ALREADY_RUNNING refusal and the served `update_in_progress`."""
    if not os.path.exists(jobstore_path(cfg)):
        return None
    con = _connect_ro(cfg)
    try:
        placeholders = ",".join(["?"] * len(ACTIVE_STATES))
        row = con.execute(
            f"SELECT job_id, records_processed, records_total FROM upload_jobs "
            f"WHERE list_id = ? AND state IN ({placeholders}) "
            f"ORDER BY created_at DESC LIMIT 1",
            [list_id, *ACTIVE_STATES],
        ).fetchone()
    finally:
        con.close()
    if row is None:
        return None
    return {"job_id": row[0], "done": int(row[1] or 0), "total": int(row[2] or 0)}


def inflight_by_list(cfg) -> dict[str, dict]:
    """Every list with an in-flight job: {list_id: {job_id, done, total}} (the newest job when more than
    one is somehow in flight). What `GET /api/lists` serves as `update_in_progress`."""
    if not os.path.exists(jobstore_path(cfg)):
        return {}
    con = _connect_ro(cfg)
    try:
        placeholders = ",".join(["?"] * len(ACTIVE_STATES))
        rows = con.execute(
            f"SELECT list_id, job_id, records_processed, records_total FROM upload_jobs "
            f"WHERE state IN ({placeholders}) ORDER BY created_at DESC",
            list(ACTIVE_STATES),
        ).fetchall()
    finally:
        con.close()
    out: dict[str, dict] = {}
    for list_id, job_id, done, total in rows:
        out.setdefault(list_id, {"job_id": job_id, "done": int(done or 0), "total": int(total or 0)})
    return out


def create_job(
    cfg, *, job_id, list_id, list_name, commodity, tmp_path,
    sizing_json=None, field_map_json=None, source_crs=None, geometry_source=None, analyses_ef=False,
    max_inflight: int | None = None,
) -> bool:
    """Insert a queued job. With `max_inflight`, the in-flight count is checked under the same lock as the
    insert, so two concurrent submissions cannot both pass a cap that has room for one: False means the cap is
    full and nothing was written."""
    if not os.path.exists(jobstore_path(cfg)):
        init_jobstore(cfg)
    now = _now()
    with _JOB_DB_LOCK:
        con = _connect_rw(cfg)
        try:
            if max_inflight is not None:
                ph = ",".join(["?"] * len(ACTIVE_STATES))
                inflight = con.execute(
                    f"SELECT COUNT(*) FROM upload_jobs WHERE state IN ({ph})", list(ACTIVE_STATES)
                ).fetchone()[0]
                if inflight >= max_inflight:
                    return False
            con.execute(
                """
                INSERT INTO upload_jobs (
                    job_id, list_id, list_name, commodity, state,
                    tmp_path, created_at, updated_at, sizing_json, field_map_json,
                    source_crs, geometry_source, analyses_ef
                ) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [job_id, list_id, list_name, commodity, tmp_path, now, now,
                 sizing_json, field_map_json, source_crs, geometry_source, bool(analyses_ef)],
            )
        finally:
            con.close()
    return True


def get_job(cfg, job_id) -> JobRecord | None:
    if not os.path.exists(jobstore_path(cfg)):
        return None
    con = _connect_ro(cfg)
    try:
        row = con.execute(
            """
            SELECT job_id, list_id, list_name, commodity, state,
                   records_total, records_processed, locations_ok, locations_error,
                   run_id, run_db_path, tmp_path, window_json,
                   error_code, error_message, error_detail, list_status,
                   sizing_json, field_map_json, source_crs, geometry_source, analyses_ef,
                   ef_processed, ef_total
            FROM upload_jobs WHERE job_id = ?
            """,
            [job_id],
        ).fetchone()
        return _row_to_job(row)
    finally:
        con.close()


def delete_job(cfg, job_id: str) -> None:
    """Remove a job row that will never run (a new-list check refusal or a worker that could not start)."""
    if not os.path.exists(jobstore_path(cfg)):
        return
    with _JOB_DB_LOCK:
        con = _connect_rw(cfg)
        try:
            con.execute("DELETE FROM upload_jobs WHERE job_id = ?", [job_id])
        finally:
            con.close()


def _prepare_fields(fields: dict) -> tuple[list[str], list]:
    sets: list[str] = []
    vals: list = []
    for k, v in fields.items():
        if k == "error_detail" and isinstance(v, dict):
            v = json.dumps(v)
        sets.append(f"{k} = ?")
        vals.append(v)
    return sets, vals


def set_state(cfg, job_id, state, **fields) -> None:
    sets, vals = _prepare_fields(fields)
    if state is not None:
        sets.insert(0, "state = ?")
        vals.insert(0, state)
    sets.append("updated_at = ?")
    vals.append(_now())
    vals.append(job_id)
    with _JOB_DB_LOCK:
        con = _connect_rw(cfg)
        try:
            con.execute(
                f"UPDATE upload_jobs SET {', '.join(sets)} WHERE job_id = ?",
                vals,
            )
        finally:
            con.close()


def set_progress(cfg, job_id, records_processed=None, records_total=None, *,
                 ef_processed=None, ef_total=None) -> None:
    """Write the pass-1 pair and/or the emissions-factor pair (the EF pair never touches the pass-1 pair)."""
    fields = {}
    if records_processed is not None:
        fields["records_processed"] = int(records_processed)
    if records_total is not None:
        fields["records_total"] = int(records_total)
    if ef_processed is not None:
        fields["ef_processed"] = int(ef_processed)
    if ef_total is not None:
        fields["ef_total"] = int(ef_total)
    set_state(cfg, job_id, None, **fields)


def write_records(cfg, job_id, records: list[JobRecordRow]) -> None:
    with _JOB_DB_LOCK:
        con = _connect_rw(cfg)
        try:
            con.execute("DELETE FROM upload_job_records WHERE job_id = ?", [job_id])
            if records:
                con.executemany(
                    """
                    INSERT INTO upload_job_records
                    (job_id, load_order, name, phase, status, error_code, error_codes, explanation, warnings)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        [
                            job_id,
                            r.load_order,
                            r.name,
                            r.phase,
                            r.status,
                            r.error_code,
                            json.dumps(r.error_codes) if r.error_codes else None,
                            r.explanation,
                            json.dumps(r.warnings) if r.warnings else None,
                        ]
                        for r in records
                    ],
                )
        finally:
            con.close()


def get_records(cfg, job_id) -> list[JobRecordRow]:
    if not os.path.exists(jobstore_path(cfg)):
        return []
    con = _connect_ro(cfg)
    try:
        rows = con.execute(
            """
            SELECT load_order, name, phase, status, error_code, explanation, warnings, error_codes
            FROM upload_job_records
            WHERE job_id = ?
            ORDER BY load_order
            """,
            [job_id],
        ).fetchall()
        out: list[JobRecordRow] = []
        for r in rows:
            warnings = None
            if r[6]:
                try:
                    warnings = json.loads(r[6])
                except Exception:  # noqa: BLE001
                    warnings = None
            error_codes = None
            if r[7]:
                try:
                    error_codes = json.loads(r[7])
                except Exception:  # noqa: BLE001
                    error_codes = None
            if error_codes is None and r[4]:
                # A row written before the code list existed reads as the one code it recorded.
                error_codes = [r[4]]
            out.append(
                JobRecordRow(
                    load_order=int(r[0]),
                    name=r[1] or "",
                    phase=r[2],
                    status=r[3],
                    error_code=r[4],
                    error_codes=error_codes,
                    explanation=r[5],
                    warnings=warnings,
                )
            )
        return out
    finally:
        con.close()


def set_error(cfg, job_id, *, error_code, message, detail: dict) -> None:
    """CAS-guard state='error' so it cannot clobber user-won control states."""
    with _JOB_DB_LOCK:
        con = _connect_rw(cfg)
        try:
            con.execute(
                """
                UPDATE upload_jobs
                SET state = 'error',
                    error_code = ?,
                    error_message = ?,
                    error_detail = ?,
                    updated_at = ?
                WHERE job_id = ?
                  AND state NOT IN ('discarding','partial_committing','discarded','done','expired','interrupted')
                """,
                [error_code, message, json.dumps(detail or {}), _now(), job_id],
            )
        finally:
            con.close()


def set_error_fields(cfg, job_id, *, error_code, message) -> None:
    set_state(cfg, job_id, None, error_code=error_code, error_message=message)


def _claim(cfg, job_id, *, to: str, sources: tuple[str, ...]) -> bool:
    placeholders = ",".join(["?"] * len(sources))
    with _JOB_DB_LOCK:
        con = _connect_rw(cfg)
        try:
            rows = con.execute(
                f"UPDATE upload_jobs SET state=?, updated_at=? "
                f"WHERE job_id=? AND state IN ({placeholders}) RETURNING job_id",
                [to, _now(), job_id, *sources],
            ).fetchall()
        finally:
            con.close()
    return len(rows) == 1


def claim_commit(cfg, job_id) -> bool:
    return _claim(cfg, job_id, to="committing", sources=("awaiting_commit",))


def claim_discard(cfg, job_id) -> bool:
    return _claim(
        cfg,
        job_id,
        to="discarding",
        sources=("queued", "parsing", "awaiting_window", "analysing", "awaiting_commit"),
    )


def claim_partial_commit(cfg, job_id) -> bool:
    return _claim(
        cfg,
        job_id,
        to="partial_committing",
        sources=("parsing", "awaiting_window", "analysing"),
    )


def claim_forward(cfg, job_id, *, expect, to, **fields) -> bool:
    sets, vals = _prepare_fields(fields)
    sets.insert(0, "state = ?")
    vals.insert(0, to)
    sets.append("updated_at = ?")
    vals.append(_now())

    placeholders = ",".join(["?"] * len(expect))
    vals.extend([job_id, *tuple(expect)])
    with _JOB_DB_LOCK:
        con = _connect_rw(cfg)
        try:
            rows = con.execute(
                f"UPDATE upload_jobs SET {', '.join(sets)} "
                f"WHERE job_id = ? AND state IN ({placeholders}) RETURNING job_id",
                vals,
            ).fetchall()
        finally:
            con.close()
    return len(rows) == 1


def claim_awaiting_commit(cfg, job_id, **fields) -> bool:
    """Enter awaiting_commit in ONE guarded write that also carries the counts."""
    return claim_forward(cfg, job_id, expect=("analysing",), to="awaiting_commit", **fields)


def cleanup_job_artifacts(cfg, job) -> None:  # noqa: ARG001 - cfg retained for API symmetry
    if not job:
        return
    for p in (getattr(job, "tmp_path", None), getattr(job, "run_db_path", None)):
        if not p:
            continue
        try:
            if os.path.exists(p):
                os.remove(p)
        except OSError:
            pass


def finalize_discard(cfg, job_id) -> None:
    job = get_job(cfg, job_id)
    cleanup_job_artifacts(cfg, job)
    set_state(cfg, job_id, "discarded")


def sweep_interrupted(cfg) -> int:
    with _JOB_DB_LOCK:
        con = _connect_rw(cfg)
        try:
            rows = con.execute(
                """
                UPDATE upload_jobs
                SET state='interrupted', updated_at=?
                WHERE state NOT IN ('awaiting_commit','done','error','discarded','expired','interrupted')
                RETURNING job_id
                """,
                [_now()],
            ).fetchall()
        finally:
            con.close()
    return len(rows)


# The active states a worker thread owns. `awaiting_commit` waits on the user (sweep_expired ends it) and an upload
# `committing` runs inside its commit request, so neither is reclaimed by the stale-active sweep.
_WORKER_STATES = ("queued", "parsing", "awaiting_window", "analysing", "partial_committing", "discarding")
_WORKER_THREAD_PREFIXES = ("upload-job-", "rerun-job-")


def live_worker_job_ids() -> set[str]:
    """The job ids whose worker thread is alive in this process (threads are named `<kind>-job-<job_id>`)."""
    out: set[str] = set()
    for t in threading.enumerate():
        for prefix in _WORKER_THREAD_PREFIXES:
            if t.name.startswith(prefix) and t.is_alive():
                out.add(t.name[len(prefix):])
    return out


def sweep_stale_active(cfg, ceiling_s, *, list_id: str | None = None, live_ids: set[str] | None = None) -> int:
    """Mark interrupted every job in a worker state whose row has not changed for `ceiling_s` seconds and whose
    worker thread is gone, so a job stuck in a live process stops blocking reruns of its list (optionally one list).
    """
    if ceiling_s <= 0 or not os.path.exists(jobstore_path(cfg)):
        return 0
    live = live_worker_job_ids() if live_ids is None else live_ids
    cutoff = _now() - timedelta(seconds=ceiling_s)
    ph = ",".join(["?"] * len(_WORKER_STATES))
    where = f"state IN ({ph}) AND updated_at < ?"
    params: list = [*_WORKER_STATES, cutoff]
    if list_id is not None:
        where += " AND list_id = ?"
        params.append(list_id)
    with rw(cfg) as con:
        stale = [r[0] for r in con.execute(f"SELECT job_id FROM upload_jobs WHERE {where}", params).fetchall()]
        ids = [j for j in stale if j not in live]
        for job_id in ids:
            con.execute(
                f"UPDATE upload_jobs SET state='interrupted', updated_at=? WHERE job_id = ? AND state IN ({ph})",
                [_now(), job_id, *_WORKER_STATES],
            )
    return len(ids)


def list_ids_with_jobs(cfg, *, exclude_states: tuple[str, ...]) -> set[str]:
    """The list ids that have at least one job in a state outside `exclude_states`."""
    if not os.path.exists(jobstore_path(cfg)):
        return set()
    ph = ",".join(["?"] * len(exclude_states))
    with ro(cfg, locked=True) as con:
        rows = con.execute(
            f"SELECT DISTINCT list_id FROM upload_jobs WHERE list_id IS NOT NULL AND state NOT IN ({ph})",
            list(exclude_states),
        ).fetchall()
    return {r[0] for r in rows}


def sweep_expired(cfg, ttl_seconds) -> int:
    if ttl_seconds <= 0:
        return 0
    cutoff = _now() - timedelta(seconds=ttl_seconds)
    with _JOB_DB_LOCK:
        con = _connect_rw(cfg)
        try:
            rows = con.execute(
                """
                SELECT job_id, list_id, list_name, commodity, state,
                       records_total, records_processed, locations_ok, locations_error,
                       run_id, run_db_path, tmp_path, window_json,
                       error_code, error_message, error_detail, list_status,
                       sizing_json, field_map_json, source_crs, geometry_source, analyses_ef,
                   ef_processed, ef_total
                FROM upload_jobs
                WHERE state='awaiting_commit' AND updated_at < ?
                """,
                [cutoff],
            ).fetchall()
            for row in rows:
                cleanup_job_artifacts(cfg, _row_to_job(row))
            ids = [r[0] for r in rows]
            if ids:
                ph = ",".join(["?"] * len(ids))
                con.execute(
                    f"UPDATE upload_jobs SET state='expired', updated_at=?, "
                    f"error_code='EXPIRED', error_message='Upload review window expired.' "
                    f"WHERE job_id IN ({ph})",
                    [_now(), *ids],
                )
        finally:
            con.close()
    return len(rows)


def sweep_orphan_run_dbs(cfg, ttl_seconds) -> int:
    if ttl_seconds <= 0:
        return 0

    cutoff = datetime.now(timezone.utc).timestamp() - ttl_seconds
    pattern = f"{cfg.output.duckdb_path}.*.run.duckdb"

    if not os.path.exists(jobstore_path(cfg)):
        referenced = set()
    else:
        con = _connect_ro(cfg)
        try:
            rows = con.execute("SELECT run_db_path FROM upload_jobs WHERE run_db_path IS NOT NULL").fetchall()
            referenced = {r[0] for r in rows if r and r[0]}
        finally:
            con.close()

    deleted = 0
    for path in glob.glob(pattern):
        if path in referenced:
            continue
        try:
            mtime = os.path.getmtime(path)
        except OSError:
            continue
        if mtime >= cutoff:
            continue
        try:
            os.remove(path)
            deleted += 1
        except OSError:
            pass
    return deleted
