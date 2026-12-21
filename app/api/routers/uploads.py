# SPDX-License-Identifier: Apache-2.0

"""Upload job routes: inspect a file's field map, submit an upload as a background job, poll its status,
commit, discard or halt it.
"""

from __future__ import annotations

import io
import json
import os
import threading
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.concurrency import run_in_threadpool
from ulid import ULID

from app import ingest
from app.api import schemas
from app.api.deps import connect_for_request, get_config, request_csv_dialect, request_language
from app.api.routers import _upload_common
from app.results import export, queries
from app.results.csv_format import CsvDialect

router = APIRouter(prefix="/api", tags=["uploads"])

FIELD_MAP_UI_DISABLED_REASON = "FIELD_MAP_UI_DISABLED"


# ── EXPOSURE NOTE ──────────────────────────────────────────────────────────────
# /api/uploads* accepts files and starts analyses. The app listens on the loopback interface by
# default, and on any other interface only behind the access key (app/api/access.py), so reaching
# these routes needs the key. They also need `ingest.upload_enabled`, which defaults to false (the
# Docker seed config turns it on); while it is false every route here answers UPLOADS_DISABLED.
# ───────────────────────────────────────────────────────────────────────────────


def _safe_remove(path: str | None) -> None:
    try:
        if path and os.path.exists(path):
            os.remove(path)
    except OSError:
        pass


def _stringify_ts(r: dict) -> dict:
    r = dict(r)
    for k in ("last_run", "created_at"):
        if r.get(k) is not None:
            r[k] = str(r[k])
    if r.get("analyses") is None:
        r["analyses"] = []
    if r.get("status") is None:
        r["status"] = "COMPLETE"
    if "computed" not in r:
        r["computed"] = None
    if "total" not in r:
        r["total"] = None
    return r


def _load_list_meta(cfg, list_id: str) -> dict | None:
    """Sync (it may wait out a same-process clash): the async commit handler runs it in the threadpool."""
    con = connect_for_request(cfg, read_only=True)   # clash -> 503 busy, any other failure -> clean 500
    try:
        row = queries.get_list_meta(con, list_id)
    finally:
        con.close()
    return _stringify_ts(row) if row else None


def _public_state(job_state: str):
    mapping = {
        "queued": ("queued", None),
        "parsing": ("parsing", None),
        "awaiting_window": ("awaiting_window", None),
        "analysing": ("analysing", None),
        "awaiting_commit": ("awaiting_commit", None),
        "committing": ("registering", None),
        "partial_committing": ("registering", None),
        "done": ("done", None),
        "discarding": ("error", "DISCARDED"),
        "discarded": ("error", "DISCARDED"),
        "interrupted": ("error", "INTERRUPTED"),
        "expired": ("error", "EXPIRED"),
        "error": ("error", None),
    }
    return mapping.get(job_state, ("error", "INTERNAL"))


@router.post("/uploads/inspect", response_model=schemas.FieldMapProposal)
async def inspect_upload(
    file: UploadFile = File(...),
    cfg=Depends(get_config),
):
    """Stateless header inspection: what does the ONE resolver propose?

    Streams to temp through the existing size/format checks, reads the header plus
    `ingest.field_map_sample_rows` sample rows, calls `propose_field_map`, deletes the
    temp file. No job, no jobstore row, no auth-surface change.
    """
    if not cfg.ingest.upload_enabled:
        raise _upload_common.uploads_disabled()
    if not cfg.ingest.field_map_ui_enabled:
        raise HTTPException(
            503,
            {
                "code": FIELD_MAP_UI_DISABLED_REASON,
                "message": "Field-map UI disabled (ingest.field_map_ui_enabled=false)",
            },
        )

    tmp_path = None
    try:
        tmp_path = await run_in_threadpool(_upload_common.stream_to_temp, file, cfg)
        return await run_in_threadpool(_inspect_field_map, tmp_path, cfg)
    except ingest.IngestError as e:
        return _upload_common.ingest_error_response(e)
    finally:
        _safe_remove(tmp_path)


@router.get("/uploads/readiness")
def upload_readiness(cfg=Depends(get_config)):
    """Whether a new list can be analysed with the datasets as currently mapped.

    The page reads this on open so a missing WRI-online AWS key is stated before a file is chosen. It also states
    the last WRI list read and the setup in force, from local files only: no request. A new list reads WRI's list
    only under applied Latest (`will_read_list`), and only then states the most that read can cost; every other
    setup reads Settings exactly and makes no list read."""
    dataset = ingest.wri_key_missing(cfg)
    will_read = ingest.rerun.will_read_list(cfg, switch_to_latest=False)
    check_fields = {
        "list_checked_at": ingest.rerun.last_list_read_at(cfg),
        "setup": ingest.rerun.run_setup(cfg),
        "will_read_list": will_read,
    }
    if will_read:
        check_fields["list_check_cost"] = ingest.rerun.list_check_cost(cfg)
    if dataset is not None:
        return {"ready": False, "code": "DATASETS_KEY_MISSING", "dataset": dataset, **check_fields}
    return {"ready": True, "code": None, "dataset": None, **check_fields}


def _inspect_field_map(tmp_path: str, cfg) -> schemas.FieldMapProposal:
    """Shape the ingest-layer proposal into the API response. All resolution happens
    behind the public ingest seam — this router owns no field-matching logic."""
    proposal = ingest.propose_field_map_for_file(tmp_path, cfg)
    if not proposal.get("supported"):
        # Every registered format returns a supported proposal; this branch is only a
        # defensive fallback for unregistered formats.
        return schemas.FieldMapProposal(format=proposal["format"], supported=False)

    return schemas.FieldMapProposal(
        format=proposal["format"],
        supported=True,
        header=proposal["header"],
        targets=[schemas.FieldMapTarget(**t) for t in proposal["targets"]],
        geometry_source=proposal["geometry_source"],
        notes=proposal["notes"],
        sample_rows=proposal.get("sample_rows", []),
        size_suggestion=proposal.get("size_suggestion"),
        size_entry_enabled=proposal["size_entry_enabled"],
        crop_yield_years=proposal.get("crop_yield_years", []),
    )


@router.post("/uploads", response_model=schemas.UploadJobAccepted, status_code=202)
async def submit_upload(
    request: Request,
    file: UploadFile = File(...),
    list_name: str | None = Form(None),
    commodity: str | None = Form(None),
    # manual field map (the source→destination override the user confirmed).
    field_map_json: str | None = Form(None),
    # Sizing. ABSENT fields => size_source="none" => no sizing is applied.
    # No field has a default UNIT.
    size_source: str | None = Form(None),
    size_value: float | None = Form(None),
    size_column: str | None = Form(None),
    size_unit: str | None = Form(None),
    buffer_enabled: bool = Form(False),
    buffer_value: float | None = Form(None),
    buffer_unit: str | None = Form(None),
    # the caller-DECLARED source CRS. ABSENT => no reprojection and, for a
    # projected file, a loud SOURCE_CRS_REQUIRED refusal at validation. Never inferred.
    source_crs: str | None = Form(None),
    # explicit geometry source declaration (point|wkt). ABSENT/empty => not declared. Never inferred.
    geometry_source: str | None = Form(None),
    # opt in to the emissions-factor analysis (yields come from the mapped `crop_yield` column). ABSENT => not run.
    analyses_ef: bool = Form(False),
    # the previous WRI list read's instant: the only way to run on that earlier list after a failed check.
    use_list_from: str | None = Form(None),
    # acknowledge the stated cost of reading WRI's list when the applied setup is Latest (manifest).
    acknowledge_cost: bool = Form(False),
    cfg=Depends(get_config),
):
    if not cfg.ingest.upload_enabled:
        raise _upload_common.uploads_disabled()
    if not cfg.ingest.async_upload.enabled:
        raise HTTPException(503, "Async uploads disabled (ingest.async_upload.enabled=false)")
    missing_dataset = await run_in_threadpool(ingest.wri_key_missing, cfg)
    if missing_dataset is not None:
        return JSONResponse(
            status_code=409,
            content={
                "code": "DATASETS_KEY_MISSING",
                "message": "No AWS key is set for the WRI online datasets.",
                "dataset": missing_dataset,
                "detail": {"dataset": missing_dataset},
            },
        )

    # Soft note: absent app.state.async_uploads_ok defaults to healthy (True).
    async_uploads_ok = getattr(request.app.state, "async_uploads_ok", True)
    if not async_uploads_ok:
        raise HTTPException(503, "Async uploads degraded: initialization failed (unexpected state)")
    # every jobs-DB call of this async handler runs in the threadpool (a DuckDB open is ~30 ms on drvfs)
    if await run_in_threadpool(ingest.count_inflight, cfg) >= cfg.ingest.async_upload.max_inflight_jobs:
        raise HTTPException(503, "Too many uploads in progress; try again shortly")

    # Shape-validate the manual field map BEFORE any file is streamed — a malformed
    # map is a 422 the user can act on, not a job that fails later in a worker thread.
    # Column existence is checked by the resolver, the only thing that sees the header.
    if not cfg.ingest.field_map_ui_enabled:
        field_map_json = None          # kill-switch: today's silent auto-map
    try:
        field_map = ingest.coerce_field_map(field_map_json)
    except ingest.IngestError as e:
        return _upload_common.ingest_error_response(e)

    # Validate the declaration at POST time through the SAME helper the contract
    # uses, so the form shows SOURCE_CRS_INVALID immediately rather than failing later
    # in a worker thread (the validate_sizing_spec pattern below).
    try:
        source_crs = ingest.validate_source_crs(source_crs, cfg)
        geometry_source = ingest.validate_geometry_source(geometry_source)
    except ingest.IngestError as e:
        return _upload_common.ingest_error_response(e)

    sizing = ingest.SizingSpec(
        size_source=(size_source or "none").strip() or "none",
        size_value=size_value,
        size_column=size_column,
        size_unit=size_unit,
        buffer_enabled=bool(buffer_enabled),
        buffer_value=buffer_value,
        buffer_unit=buffer_unit,
    )
    # Reject a missing unit / bad value HERE rather than in the background worker, so the
    # form can show the reason immediately (422 SIZE_UNIT_REQUIRED at POST time).
    if sizing.active:
        try:
            ingest.validate_sizing_spec(sizing, cfg)
        except ingest.IngestError as e:
            return _upload_common.ingest_error_response(e)

    # A new list has no switch; under applied Latest it reads WRI's list (the one rule, LISTUPDh6a R0).
    will_read = ingest.rerun.will_read_list(cfg, switch_to_latest=False)
    # The new-list billed acknowledgement is unchanged and out of scope (ruling C4): pass billed=[]
    # so only a run that will read WRI's list needs the acknowledgement.
    if ingest.rerun.needs_ack(billed=[], will_read_list=will_read) and not acknowledge_cost:
        raise HTTPException(409, {
            "code": ingest.rerun.COST_NOT_ACKNOWLEDGED,
            "message": "This run reads from WRI online, billed to your AWS account: acknowledge the cost to start it.",
            "billed": [],
        })

    job_id = str(ULID())
    list_id = str(ULID())
    name = (list_name or "").strip() or (Path(file.filename or "").stem or list_id)

    tmp_path = None
    try:
        tmp_path = await run_in_threadpool(_upload_common.stream_to_temp, file, cfg)
    except ingest.IngestError as e:
        if tmp_path:
            _safe_remove(tmp_path)
        return _upload_common.ingest_error_response(e)

    # Every step that can raise before acceptance (the job insert) runs here: the read, the copy rule and the
    # run-scoped config pinning the editions the read named. Under applied Latest the persisting reader writes the
    # read record; every other setup makes no list read and writes nothing (BC-6).
    list_check = None
    run_cfg = cfg
    try:
        if will_read:
            sources = ingest.rerun.run_sources(cfg, analyses_ef=bool(analyses_ef), add_ef=False)
            list_check, snapshot = await run_in_threadpool(
                ingest.rerun.check_wri_list, cfg, billed=[], use_list_from=use_list_from,
                origin="latest",
            )
            run_cfg = await run_in_threadpool(
                ingest.rerun.latest_run_config, cfg, keys=list(sources),
                snapshot=snapshot, switch_to_latest=False,
            )
    except ingest.rerun.RerunRefused as e:
        _safe_remove(tmp_path)
        raise HTTPException(409, {"code": e.code, "message": str(e), **e.detail}) from e
    except BaseException:
        _safe_remove(tmp_path)
        raise

    def _worker(run_cfg=run_cfg, list_check=list_check) -> None:
        ingest.run_upload_job(
            tmp_path, run_cfg,
            job_id=job_id,
            list_id=list_id,
            list_name=name,
            commodity=commodity,
            field_map=field_map,
            list_check=list_check,
        )

    try:
        # the cap is checked atomically with the insert: the early check above can race another upload
        created = await run_in_threadpool(
            ingest.create_job,
            cfg,
            job_id=job_id,
            list_id=list_id,
            list_name=name,
            commodity=commodity,
            tmp_path=tmp_path,
            # Both persisted, NOT held in request scope: the worker re-reads the file in a
            # background thread and must see the same sizing spec and the
            # same field-map override the user confirmed.
            sizing_json=json.dumps(sizing.to_dict()) if sizing.active else None,
            field_map_json=json.dumps(field_map) if field_map else None,
            # Persisted for the SAME reason — the worker reads it off the row, not from
            # request scope. Deliberately NOT added to the thread kwargs below.
            source_crs=source_crs or None,
            # Persisted and read by the worker from the row, never from thread kwargs.
            geometry_source=geometry_source or None,
            analyses_ef=bool(analyses_ef),
            max_inflight=cfg.ingest.async_upload.max_inflight_jobs,
        )
    except BaseException:
        # no job row will ever name this file, so nothing else would delete it
        _safe_remove(tmp_path)
        raise
    if created is False:
        _safe_remove(tmp_path)
        raise HTTPException(503, "Too many uploads in progress; try again shortly")

    # Acceptance is the job insert: Settings advance right after it. If that raises, remove the job row and the
    # temp file and start no worker (ruling 3, ruling C2).
    try:
        await run_in_threadpool(ingest.rerun.advance_after_read, cfg, list_check)
    except BaseException:
        try:
            await run_in_threadpool(ingest.delete_job, cfg, job_id)
        finally:
            _safe_remove(tmp_path)
        raise

    try:
        threading.Thread(target=_worker, daemon=True, name=f"upload-job-{job_id}").start()
    except RuntimeError:
        await run_in_threadpool(ingest.delete_job, cfg, job_id)
        _safe_remove(tmp_path)
        raise HTTPException(503, "Upload worker unavailable")

    return schemas.UploadJobAccepted(job_id=job_id, list_id=list_id, state="queued", list_check=list_check)


# Analysis ids -> the three EXISTING web label keys (results.postTab / alerts:tab.recentDisturbanceAlerts / alerts:tab.emissionsFactor).
_ANALYSIS_LABEL_KEYS = {
    "post2020": "results.postTab",
    "alerts": "tab.recentDisturbanceAlerts",
    "ef": "tab.emissionsFactor",
}


def _analysis_progress(job, public_state: str):
    """The ONE derivation of the per-analysis rows and the labelled step from a job row."""
    from app.results.integrity import VALID_ANALYSES

    if not job.records_total:
        plan = []
    else:
        plan = [["post2020", "alerts"]] + ([["ef"]] if job.analyses_ef else [])
    rows = []
    for ids in plan:
        assert set(ids) <= set(VALID_ANALYSES)
        if ids == ["ef"]:
            total = job.ef_total if job.ef_total is not None else job.records_total
            done = job.ef_processed or 0 if job.ef_total is not None else 0
            counting = job.ef_total is not None
        else:
            total, done = job.records_total, job.records_processed
            counting = True
        state = "done" if total > 0 and done == total else ("running" if counting else "pending")
        rows.append(schemas.AnalysisProgressItem(
            ids=ids, label_keys=[_ANALYSIS_LABEL_KEYS[i] for i in ids], done=done, total=total, state=state))
    if public_state == "registering":
        step = "committing"
    elif public_state == "analysing" and rows and all(r.state == "done" for r in rows):
        step = "saving"
    elif public_state == "analysing":
        step = "analysing"
    else:
        step = None
    return rows, step


@router.get("/uploads/{job_id}", response_model=schemas.UploadJobStatus)
def get_upload_status(job_id: str, cfg=Depends(get_config)):
    job = ingest.get_job(cfg, job_id)
    if not job:
        raise HTTPException(404, "Upload job not found")

    state, mapped_code = _public_state(job.state)
    records = None
    if job.state in ("awaiting_commit", "done"):
        # `error_number` is the standard number of the record's code, served from the ONE registry
        # (app/results/queries.py:ERROR_CODES) so the screen leads its explanation with the same number
        # the CSV and the user guide use.
        records = [
            schemas.RecordReportItem(
                **r.model_dump(),
                error_number=queries.error_number(r.error_code),
                error_numbers=[
                    queries.error_number(code)
                    for code in (r.error_codes or ([r.error_code] if r.error_code else []))
                ] or None,
            )
            for r in ingest.get_records(cfg, job_id)
        ]

    code = mapped_code
    message = None
    detail = None
    if state == "error":
        code = code or job.error_code
        message = job.error_message
        detail = job.error_detail

    analysis_progress, progress_step = _analysis_progress(job, state)
    return schemas.UploadJobStatus(
        analysis_progress=analysis_progress,
        progress_step=progress_step,
        job_id=job.job_id,
        state=state,
        records_total=job.records_total,
        records_processed=job.records_processed,
        locations_ok=job.locations_ok,
        locations_error=job.locations_error,
        report_ready=(state == "awaiting_commit"),
        records=records,
        list_id=job.list_id,
        run_id=job.run_id,
        list_status=job.list_status,
        computed=job.records_processed,
        total=job.records_total,
        code=code,
        message=message,
        detail=detail,
    )


def _errors_csv_refused(code: str, message: str) -> HTTPException:
    """A named 409 for the error file: an export of a FINISHED import only (F-1)."""
    return HTTPException(409, {"code": code, "message": message})


@router.get("/uploads/{job_id}/errors.csv")
def download_upload_errors(
    job_id: str,
    cfg=Depends(get_config),
    lang: str = Depends(request_language),
    dialect: CsvDialect = Depends(request_csv_dialect),
):
    """The import review's "Download errors (CSV)": the error rows of a FINISHED import.

    F-1: the file exists only for a finished analysis, so it carries the finished denominator
    ("8 errors of 278") in its first comment line. It is built by app/results/export.py — the same
    export module as every list CSV, with the same BOM, RFC-4180 quoting, formula guard and machine
    header — never by a second writer. The stable `error_code` column lets a sheet be filtered in any
    language; the header and explanations are in the UI language.

    F-1 refuses BY NAME (409 with a `code`) every import whose analysis is not fully finished: a run that
    is still analysing, a halted run that reached `done` with a partial list (INCOMPLETE) or fewer
    processed records than the total, and a job with no record report of its own (a re-run writes none).
    """
    job = ingest.get_job(cfg, job_id)
    if not job:
        raise HTTPException(404, "Upload job not found")
    if job.state not in ("awaiting_commit", "done"):
        raise _errors_csv_refused(
            "IMPORT_NOT_FINISHED",
            "The analysis has not finished; the error file is available when it does.",
        )
    # A halt-and-commit ends in `done` with a partial list; the rows on disk are only the processed ones,
    # so the file's denominator would be a partial aggregate presented as finished.
    if job.state == "done" and job.list_status != "COMPLETE":
        raise _errors_csv_refused(
            "IMPORT_INCOMPLETE",
            "The import was halted before it finished; the error file is available only for a finished analysis.",
        )
    if job.records_processed != job.records_total:
        raise _errors_csv_refused(
            "IMPORT_INCOMPLETE",
            f"The import is only partly analyzed ({job.records_processed} of {job.records_total} records); "
            "the error file is available only for a finished analysis.",
        )
    records = ingest.get_records(cfg, job_id)
    # The re-run path also sets `done` but writes no upload record report, so an empty report for a job that
    # processed records is not this job's report: refuse rather than emit a false "0 errors of N".
    if len(records) != job.records_processed:
        raise _errors_csv_refused(
            "IMPORT_RECORDS_MISMATCH",
            "This job has no record report of its own; the error file is available only for an import.",
        )
    payload = export.import_errors_csv_bytes(
        records,
        total=job.records_total,
        lang=lang,
        dialect=dialect,
    )
    filename = f"import-errors-{job_id}.csv"
    return StreamingResponse(
        io.BytesIO(payload),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/uploads/{job_id}/commit", response_model=schemas.UploadResult, status_code=201)
async def commit_upload(job_id: str, cfg=Depends(get_config)):
    job = await run_in_threadpool(ingest.get_job, cfg, job_id)   # jobs-DB reads off the loop
    if not job:
        raise HTTPException(404, "Upload job not found")

    if job.state == "done":
        row = await run_in_threadpool(_load_list_meta, cfg, job.list_id)
        if not row:
            raise HTTPException(404, "Committed list not found")
        return schemas.UploadResult(
            **row,
            run_id=job.run_id,
            locations_ok=job.locations_ok,
            locations_error=job.locations_error,
        )

    if job.state != "awaiting_commit":
        raise HTTPException(409, f"Job not ready to commit (state={job.state})")

    try:
        await run_in_threadpool(ingest.commit_upload_job, cfg, job_id)
    except RuntimeError as e:
        if str(e) == "job not in awaiting_commit":
            raise HTTPException(409, f"Job not ready to commit (state={job.state})") from e
        raise

    done = await run_in_threadpool(ingest.get_job, cfg, job_id)
    row = await run_in_threadpool(_load_list_meta, cfg, done.list_id)
    if not row:
        raise HTTPException(500, "Commit completed but list metadata is missing")

    return schemas.UploadResult(
        **row,
        run_id=done.run_id,
        locations_ok=done.locations_ok,
        locations_error=done.locations_error,
    )


@router.delete("/uploads/{job_id}")
def discard_upload(job_id: str, cfg=Depends(get_config)):
    job = ingest.get_job(cfg, job_id)
    if not job:
        raise HTTPException(404, "Upload job not found")

    pre = job.state
    if not ingest.claim_discard(cfg, job_id):
        raise HTTPException(409, "Upload cannot be canceled in its current state")

    if pre == "awaiting_commit":
        ingest.finalize_discard(cfg, job_id)
        return JSONResponse(status_code=200, content={"state": "discarded"})

    return JSONResponse(status_code=200, content={"state": "discarding"})


@router.post("/uploads/{job_id}/halt", status_code=202)
def halt_upload(job_id: str, cfg=Depends(get_config)):
    job = ingest.get_job(cfg, job_id)
    if not job:
        raise HTTPException(404, "Upload job not found")

    # While the labelled saving step shows, the run is writing its results: a halt would only race that write.
    if _analysis_progress(job, _public_state(job.state)[0])[1] == "saving":
        raise HTTPException(409, "Results are being saved — halting is not possible now")

    if ingest.claim_partial_commit(cfg, job_id):
        return JSONResponse(status_code=202, content={"state": "partial_committing"})

    state = ingest.get_job(cfg, job_id).state
    if state == "awaiting_commit":
        raise HTTPException(409, "Analysis already complete — use commit")
    raise HTTPException(409, "Upload cannot be halted in its current state")
