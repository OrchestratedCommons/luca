# SPDX-License-Identifier: Apache-2.0

"""The rerun worker; contract.py re-exports run_rerun_job."""
from __future__ import annotations
import inspect
import json
import logging
import time

from app.config import AppConfig, loss_years, resolve_alerts_window
from app.ingest.contract_runstore import (
    _apply_annotations,
    _commit_run_db_to_list,
    _remove_placeholder,
    _safe_remove,
    _swap_run_db_into_list,
    _update_pending_progress,
    fail_rerun,
)
from app.ingest.reader import Feature

_LOG = logging.getLogger(__name__)


def run_rerun_job(
    cfg: AppConfig,
    *,
    job_id: str,
    list_id: str,
    list_name: str,
    commodity: str | None,
    feats: list[Feature],
    annotations: dict[int, str],
    origin_list_id: str,
    run_started_at=None,
    mode: str = "copy",
    carry_viz_tags: bool = False,
    analyses_ef: bool = False,
    ef_only: bool = False,
    list_check: dict | None = None,
) -> None:
    """The normal processing path (open -> window -> _analyse_to_run_db -> commit) fed from an existing list's
    stored locations instead of a file, committed on completion (the locations were validated when the original was
    made, so there is no report to review).

    `mode="copy"` (default): writes ONLY the new list; the original is read once, by the caller.
    `mode="in_place"`: `list_id` is the list the user keeps. Nothing of its display rows is written while the
    run proceeds (no placeholder counter write either); at completion ONE transaction swaps its results to the new
    run (bridge.swap_run_into_list) and every failure path leaves it exactly as it was.

    `ef_only` (in place only; the list had no ef): ADD the emissions-factor analysis. Only the pixel area and the ef
    layers are opened, only the ef pass runs, and ONE display transaction (`bridge.add_ef_to_list`) replaces the
    list's ef rows; the list's status, counts, dates, run ids and post2020/alerts rows are not touched.

    `run_started_at` is the instant the rerun request was accepted (captured by rerun.start before the seed)."""
    from fastapi import HTTPException
    from app.core.secretstore import CredentialSourceBlocked
    from app.core.gridcells import SourceCrsRefused
    from app.core import s3meter
    from app.core.datasets import (
        DatasetsMissing,
        open_datasets as open_datasets_fn,
        read_dataset_meta as read_dataset_meta_fn,
    )
    from app.results.bridge import EfAlreadyPresent, ListDeleted
    import app.ingest.jobstore as jobstore

    in_place = mode == "in_place"
    au = cfg.ingest.async_upload
    _open = open_datasets_fn
    _meta_fn = read_dataset_meta_fn
    last = [0.0]

    def _cb(done: int, total: int) -> None:
        now = time.monotonic() * 1000
        if au.progress_flush_ms == 0 or now - last[0] >= au.progress_flush_ms or done == total:
            last[0] = now
            jobstore.set_progress(cfg, job_id, records_processed=done, records_total=total)
            # The served counter climbs with the run, instead of freezing at 0 until the commit.
            # An in-place list's row stays the previous run's until the swap, so this write never targets it;
            # the progress the page shows comes from the jobstore (`update_in_progress`), not from the list row.
            if not in_place:
                _update_pending_progress(cfg, list_id, done, total)

    def _forward(expect: tuple[str, ...], to: str, **fields) -> None:
        if not jobstore.claim_forward(cfg, job_id, expect=expect, to=to, **fields):
            raise _RerunPreempted()

    run_db = None
    sem = _job_semaphore(au.max_concurrent_jobs)
    with sem, s3meter.metering(list_id, "analysis"):
        try:
            _forward(("queued",), "parsing")
            if ef_only:
                _run_ef_only(cfg, job_id=job_id, list_id=list_id, feats=feats, run_started_at=run_started_at,
                             origin_list_id=origin_list_id, forward=_forward, list_check=list_check)
                return
            datasets = _open(cfg)
            try:
                _accepts_cfg = "cfg" in inspect.signature(_meta_fn).parameters
            except (TypeError, ValueError):
                _accepts_cfg = False
            meta = _meta_fn(datasets, cfg=cfg) if _accepts_cfg else _meta_fn(datasets)
            window = resolve_alerts_window(cfg.analysis, meta.get("derived_floor"), meta.get("derived_stamp"))
            _forward(("parsing",), "awaiting_window", window_json=json.dumps(window))
            _forward(("awaiting_window",), "analysing", records_total=len(feats))
            run_id, run_db, _feats, post_rows, _alert_rows, _started, _finished = _analyse_to_run_db(
                f"<rerun:{origin_list_id}>",
                cfg,
                list_id=list_id,
                list_name=list_name,
                datasets=datasets,
                window=window,
                commodity=commodity,
                progress_cb=_cb,
                feats=feats,
                run_started_at=run_started_at,
                analyses_ef=analyses_ef,
                list_check=list_check,
            )
            _forward(("analysing",), "committing", run_id=run_id, run_db_path=run_db)
            n = _processed_count(run_db, run_id, post_rows, analyses_ef)
            st = "INCOMPLETE" if n < len(feats) else "COMPLETE"    # as the upload's partial commit: a halted ef pass is partial
            if in_place:
                _swap_run_db_into_list(cfg, run_id=run_id, run_db=run_db, list_id=list_id, window=window,
                                       status=st, computed=n, total=len(feats))
            else:
                _commit_run_db_to_list(cfg, run_id=run_id, run_db=run_db, list_id=list_id, list_name=list_name,
                                       window=window, commodity=commodity, status=st, computed=n,
                                       total=len(feats), analyses_ef=analyses_ef)
            run_db = None
            if carry_viz_tags:
                # The carry happens at the commit or the swap, never before,
                # so a failed or discarded run leaves no Requested row behind. It is best-effort and guarded
                # on its own: the commit/swap above has already landed, so a carry failure must never reach
                # the generic `except Exception` below (which would fail the job and, for a copy, delete the
                # list just committed).
                _carry_viz_tags_best_effort(cfg, origin_list_id=origin_list_id, target_list_id=list_id)
            if not in_place:
                _apply_annotations(cfg, list_id, annotations)
            jobstore.set_state(
                cfg, job_id, "done", list_status=st, records_total=len(feats), records_processed=n,
                locations_ok=sum(1 for r in post_rows if r.status == "ok"),
                locations_error=sum(1 for r in post_rows if r.status == "error"),
            )
        except ListDeleted:
            # The list was deleted while its in-place update ran: the swap is abandoned and the list is
            # not recreated (the user sees the named terminal error code).
            _safe_remove(run_db)
            jobstore.set_error(cfg, job_id, error_code="RERUN_LIST_DELETED",
                               message="This list was deleted while it was being updated.", detail={})
        except EfAlreadyPresent:
            fail_rerun(cfg, job_id, list_id, "RERUN_EF_ALREADY_PRESENT",
                       "This list already has emissions factors; nothing was changed.", remove_placeholder=False)
        except _RerunPreempted:
            _safe_remove(run_db)
            if not in_place:
                _remove_placeholder(cfg, list_id)
            if getattr(jobstore.get_job(cfg, job_id), "state", None) == "discarding":
                jobstore.finalize_discard(cfg, job_id)
        except HTTPException as e:
            _safe_remove(run_db)
            fail_rerun(cfg, job_id, list_id, "DATASETS_UNAVAILABLE",
                       f"Datasets are temporarily unavailable ({e.status_code}).",
                       remove_placeholder=not in_place)
        except CredentialSourceBlocked as e:
            _LOG.warning("rerun job %s: storage credential could not be read (token=%s)", job_id, e.token)
            _safe_remove(run_db)
            fail_rerun(cfg, job_id, list_id, "DATASETS_UNAVAILABLE",
                       "Datasets are temporarily unavailable: the storage credential could not be read.",
                       remove_placeholder=not in_place, detail={"credential_token": e.token})
        except DatasetsMissing as e:
            _LOG.error("rerun job %s: %s", job_id, e)
            _safe_remove(run_db)
            fail_rerun(cfg, job_id, list_id, "DATASETS_MISSING",
                       "Analysis datasets were not found. Set the dataset location in Settings, then try again.",
                       remove_placeholder=not in_place)
        except SourceCrsRefused as e:
            from app.results.queries import with_error_number

            if e.reason == "area":
                error_code_value = "SOURCE_AREA_CRS"
                fix = "re-export this area dataset in EPSG:4326, then try again."
            else:
                error_code_value = "SOURCE_CRS_UNREADABLE"
                fix = "fix the CRS declaration or re-export this dataset in EPSG:4326, then try again."
            _LOG.error(
                "rerun job %s: dataset %s at %s declares CRS %s (%s)",
                job_id, e.dataset, e.uri, e.declared_crs, e.reason,
            )
            _safe_remove(run_db)
            fail_rerun(
                cfg, job_id, list_id, error_code_value,
                with_error_number(error_code_value, f"{e.dataset} declares {e.declared_crs}: {fix}"),
                remove_placeholder=not in_place,
                detail={"dataset": e.dataset, "declared_crs": e.declared_crs},
            )
        except Exception:  # noqa: BLE001
            _LOG.exception("rerun job %s failed", job_id)
            _safe_remove(run_db)
            fail_rerun(cfg, job_id, list_id, "INTERNAL", "An unexpected error occurred during analysis.",
                       remove_placeholder=not in_place)


def _run_ef_only(cfg: AppConfig, *, job_id: str, list_id: str, feats: list[Feature], run_started_at,
                 origin_list_id: str, forward, list_check: dict | None = None) -> None:
    """The ef-only run: open the pixel area + ef layers, run the ef pass over the list's stored locations, then add
    the ef rows to the list. A run that ends before every location has an ef row changes nothing (named error)."""
    from app.core.datasets import open_datasets
    import app.ingest.jobstore as jobstore
    from app.ingest.contract_runstore import _DISPLAY_COMMIT_LOCK
    from app.results import dbconnect
    from app.results.bridge import add_ef_to_list

    run_db = None
    try:
        datasets = open_datasets(cfg, keys=("pixel_area",))
        forward(("parsing",), "analysing", records_total=len(feats))    # no alerts window to settle: ef reads none
        run_id, run_db, *_ = _analyse_to_run_db(
            f"<rerun:{origin_list_id}>", cfg, list_id=list_id, list_name="", datasets=datasets, window={},
            feats=feats, run_started_at=run_started_at, analyses_ef=True, ef_only=True, list_check=list_check)
        forward(("analysing",), "committing", run_id=run_id, run_db_path=run_db)
        con = dbconnect.connect(run_db, read_only=True, retry_s=0.0)
        try:
            statuses = [r[0] for r in con.execute("SELECT status FROM run_ef_results WHERE run_id = ?",
                                                  [run_id]).fetchall()]
        finally:
            con.close()
        if len(statuses) < len(feats):
            _safe_remove(run_db)
            run_db = None
            fail_rerun(cfg, job_id, list_id, "RERUN_EF_INCOMPLETE",
                       "The emissions-factor pass did not finish every location; the list is unchanged.",
                       remove_placeholder=False)
            return
        with _DISPLAY_COMMIT_LOCK:
            add_ef_to_list(cfg.output.duckdb_path, run_db, run_id, list_id, years=loss_years(cfg.analysis),
                           connect_retry_s=cfg.output.connect_retry_s)
        _safe_remove(run_db)
        run_db = None
        jobstore.set_state(
            cfg, job_id, "done", records_total=len(feats), records_processed=len(statuses),
            locations_ok=sum(1 for st in statuses if st != "error"),
            locations_error=sum(1 for st in statuses if st == "error"))
    except BaseException:
        _safe_remove(run_db)
        raise


class _RerunPreempted(Exception):
    """The job left the state the worker expected (the user discarded it): stop, leave nothing behind."""


# Bound at the bottom: contract.py loads this module while it is still initialising, and these names are only
# needed when the function runs.
from app.ingest.contract import (  # noqa: E402
    _analyse_to_run_db, _carry_viz_tags_best_effort, _job_semaphore, _processed_count)
