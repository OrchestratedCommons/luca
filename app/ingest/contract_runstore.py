# SPDX-License-Identifier: Apache-2.0

"""Run-database handling: commit, swap, placeholder removal, progress counters and job commit."""
from __future__ import annotations
import inspect
import json
import logging
import os
import threading

from app.config import AppConfig, loss_years
from app.ingest.reader import Feature


_DISPLAY_COMMIT_LOCK = threading.Lock()


_LOG = logging.getLogger("app.ingest.contract")


def _safe_remove(path: str | None) -> None:
    try:
        if path and os.path.exists(path):
            os.remove(path)
    except OSError:
        pass


def _read_run_timing(run_db: str, run_id: str, retry_s: float) -> tuple:
    """The accept/last-terminal instants `_analyse_to_run_db` recorded in the run DB (naive UTC).
    `(None, None)` when the run record is absent or unreadable: unknown is never fabricated. The run DB is opened
    through the one connection helper (no bare duckdb.connect in the API process)."""
    from app.results import dbconnect

    try:
        con = dbconnect.connect(run_db, read_only=True, retry_s=retry_s)
    except Exception:  # noqa: BLE001 - an unreadable run record leaves both instants unrecorded
        return None, None
    try:
        row = con.execute("SELECT started_at, finished_at FROM runs WHERE run_id = ?", [run_id]).fetchone()
    except Exception:  # noqa: BLE001
        return None, None
    finally:
        con.close()
    return (row[0], row[1]) if row is not None else (None, None)


def _commit_run_db_to_list(
    cfg: AppConfig,
    *,
    run_id: str,
    run_db: str,
    list_id: str,
    list_name: str,
    window: dict,
    commodity: str | None = None,
    status: str = "COMPLETE",
    computed: int | None = None,
    total: int | None = None,
    analyses_ef: bool = False,
):
    """Commit a run DB into the display DB. The run's accept/last-terminal instants are read from the run
    record `_analyse_to_run_db` wrote them to (naive UTC) and travel onto the list row; `bridge_run_to_list` nulls
    the finish instant for anything but a COMPLETE commit."""
    from app.results.bridge import bridge_run_to_list

    run_started_at, run_finished_at = _read_run_timing(run_db, run_id, cfg.output.connect_retry_s)

    display_db = cfg.output.duckdb_path
    years = loss_years(cfg.analysis)
    with _DISPLAY_COMMIT_LOCK:
        bridge_run_to_list(
            display_db,
            run_db,
            run_id,
            list_id,
            list_name,
            window,
            commodity=commodity,
            years=years,
            status=status,
            computed=computed,
            total=total,
            connect_retry_s=cfg.output.connect_retry_s,
            run_started_at=run_started_at,
            run_finished_at=run_finished_at,
            analyses=("post2020", "alerts", "ef") if analyses_ef else ("post2020", "alerts"),
        )

    _safe_remove(run_db)


def _build_record_report(feats: list[Feature], post_rows) -> list:
    from app.core.models import JobRecordRow

    by_id = {r.location_id: r for r in post_rows}
    out: list[JobRecordRow] = []
    for feat in feats:
        result = by_id.get(feat.location_id)
        if result is None:
            continue

        lo = feat.location_id - 1
        warnings = feat.attrs.get("_validation_warnings") or None
        if feat.geometry is None:
            code = feat.attrs.get("_ingest_error_code") or "GEOMETRY_INVALID"
            out.append(
                JobRecordRow(
                    load_order=lo,
                    name=feat.name,
                    phase="parse",
                    status="error",
                    error_code=code,
                    error_codes=feat.attrs.get("_ingest_error_codes") or [code],
                    explanation=str(
                        feat.attrs.get("_ingest_error") or "record geometry could not be parsed"
                    ),
                    warnings=warnings,
                )
            )
        elif result.status == "error":
            out.append(
                JobRecordRow(
                    load_order=lo,
                    name=feat.name,
                    phase="analysis",
                    status="error",
                    error_code="ANALYSIS_ERROR",
                    error_codes=["ANALYSIS_ERROR"],
                    explanation=result.error,
                    warnings=warnings,
                )
            )
        else:
            out.append(
                JobRecordRow(
                    load_order=lo,
                    name=feat.name,
                    phase="analysis",
                    status="ok",
                    warnings=warnings,
                )
            )
    return out


def _run_uploaded_list_measured(tmp_path, cfg, list_id, name, commodity, sizing,
                                open_datasets_fn, read_dataset_meta_fn, ingest_and_register_fn) -> RunManifest:
    from fastapi import HTTPException
    from app.config import resolve_alerts_window

    # The 503 scope is just dataset acquisition: an infrastructure failure, not a taxonomy error.
    try:
        datasets = open_datasets_fn(cfg)
        _meta_fn = read_dataset_meta_fn
        try:
            _accepts_cfg = "cfg" in inspect.signature(_meta_fn).parameters
        except (TypeError, ValueError):
            _accepts_cfg = False
        meta = _meta_fn(datasets, cfg=cfg) if _accepts_cfg else _meta_fn(datasets)
    except Exception as exc:  # noqa: BLE001 — datasets unavailable → 503, not 500
        raise HTTPException(
            status_code=503,
            detail="Analysis datasets unavailable; cannot run synchronously.",
        ) from exc

    # Window resolution is outside the 503 scope: with default config it does not
    # raise; a config-bound ValueError here is an honest 500, not a mislabeled 503.
    window = resolve_alerts_window(
        cfg.analysis, meta.get("derived_floor"), meta.get("derived_stamp")
    )

    # Contract does everything: validate → process → store → bridge.
    kwargs = dict(
        list_id=list_id, list_name=name,
        datasets=datasets, window=window, commodity=commodity,
    )
    # Tolerate replacement callables (e.g. test doubles) that do not accept the sizing kwarg.
    try:
        if "sizing" in inspect.signature(ingest_and_register_fn).parameters:
            kwargs["sizing"] = sizing
    except (TypeError, ValueError):
        pass
    return ingest_and_register_fn(tmp_path, cfg, **kwargs)


def _reconcile_preempted(cfg: AppConfig, job_id: str, tmp_path: str) -> bool:
    import app.ingest.jobstore as jobstore

    ctl = getattr(jobstore.get_job(cfg, job_id), "state", None)
    if ctl == "discarding":
        _safe_remove(tmp_path)
        jobstore.finalize_discard(cfg, job_id)
        return True
    return False


def commit_upload_job(cfg: AppConfig, job_id: str) -> None:
    import app.ingest.jobstore as jobstore

    if not jobstore.claim_commit(cfg, job_id):
        raise RuntimeError("job not in awaiting_commit")

    job = jobstore.get_job(cfg, job_id)
    if not job:
        raise RuntimeError("job not found")

    window = json.loads(job.window_json) if job.window_json else {}
    try:
        _commit_run_db_to_list(
            cfg,
            run_id=job.run_id,
            run_db=job.run_db_path,
            list_id=job.list_id,
            list_name=job.list_name,
            window=window,
            commodity=job.commodity,
            status="COMPLETE",
            computed=job.records_total,
            total=job.records_total,
            analyses_ef=bool(getattr(job, "analyses_ef", False)),
        )
    except Exception as e:  # noqa: BLE001
        jobstore.set_state(cfg, job_id, "awaiting_commit")
        jobstore.set_error_fields(cfg, job_id, error_code="COMMIT_FAILED", message=str(e))
        raise

    jobstore.set_state(cfg, job_id, "done", list_status="COMPLETE")


def _remove_placeholder(cfg: AppConfig, list_id: str) -> None:
    from app.results import dbconnect
    from app.results.bridge import remove_pending_list

    with _DISPLAY_COMMIT_LOCK:
        con = dbconnect.connect(cfg.output.duckdb_path, retry_s=cfg.output.connect_retry_s)
        try:
            remove_pending_list(con, list_id)
        finally:
            con.close()


def _update_pending_progress(cfg: AppConfig, list_id: str, computed: int, total: int | None) -> None:
    """A rerun's INCOMPLETE placeholder advances its served `computed`/`total` as locations reach a
    terminal state, on the same throttled cadence as the job's progress. A row that is no longer the INCOMPLETE
    placeholder is never touched (bridge.update_pending_progress gates on status).

    Best-effort by design: this is a UI convenience, so it must never fail or abort the run. A tick is skipped when
    another writer holds the commit lock (a commit is in flight; the next flushed tick carries the newer count)
    rather than blocking the analysis worker behind it, and any error is logged and swallowed — it never propagates
    into `process_features` and never reaches `fail_rerun`."""
    from app.results import dbconnect
    from app.results.bridge import update_pending_progress

    if not _DISPLAY_COMMIT_LOCK.acquire(blocking=False):
        return
    try:
        con = dbconnect.connect(cfg.output.duckdb_path, retry_s=cfg.output.connect_retry_s)
        try:
            update_pending_progress(con, list_id, computed, total)
        finally:
            con.close()
    except Exception:  # noqa: BLE001 - a best-effort UI counter never fails the rerun
        _LOG.warning("rerun progress counter update failed; run continues (list_id=%s computed=%s)",
                     list_id, computed, exc_info=True)
    finally:
        _DISPLAY_COMMIT_LOCK.release()


def fail_rerun(cfg: AppConfig, job_id: str, list_id: str, code: str, message: str,
               *, remove_placeholder: bool = True, detail: dict | None = None) -> None:
    """A rerun that did not reach its commit: the copy placeholder list goes, the job carries the reason.

    `remove_placeholder=False` for an in-place update: `_remove_placeholder` deletes every display row of
    the job's list_id, which for an in-place update is the list the user keeps. The failure paths of an
    in-place update must not touch it: the list is exactly as it was before the run."""
    import app.ingest.jobstore as jobstore

    try:
        if remove_placeholder:
            _remove_placeholder(cfg, list_id)
    finally:
        jobstore.set_error(cfg, job_id, error_code=code, message=message, detail=detail or {})


def _swap_run_db_into_list(
    cfg: AppConfig,
    *,
    run_id: str,
    run_db: str,
    list_id: str,
    window: dict,
    status: str = "COMPLETE",
    computed: int | None = None,
    total: int | None = None,
) -> None:
    """An in-place update's atomic swap (bridge.swap_run_into_list) under the one display commit lock.
    The run's accept/finish instants are read from its run record, exactly as the copy commit does."""
    from app.results.bridge import swap_run_into_list

    run_started_at, run_finished_at = _read_run_timing(run_db, run_id, cfg.output.connect_retry_s)
    with _DISPLAY_COMMIT_LOCK:
        swap_run_into_list(
            cfg.output.duckdb_path,
            run_db,
            run_id,
            list_id,
            window,
            years=loss_years(cfg.analysis),
            status=status,
            computed=computed,
            total=total,
            connect_retry_s=cfg.output.connect_retry_s,
            run_started_at=run_started_at,
            run_finished_at=run_finished_at,
        )
    _safe_remove(run_db)


def _apply_annotations(cfg: AppConfig, list_id: str, annotations: dict[int, str]) -> None:
    """The original's per-location notes, carried to the new list (the bridge does not carry annotations)."""
    if not annotations:
        return
    from app.results import dbconnect

    with _DISPLAY_COMMIT_LOCK:
        con = dbconnect.connect(cfg.output.duckdb_path, retry_s=cfg.output.connect_retry_s)
        try:
            con.executemany("UPDATE post2020_results SET annotation = ? WHERE list_id = ? AND location_id = ?",
                            [[text, list_id, loc_id] for loc_id, text in annotations.items()])
        finally:
            con.close()
