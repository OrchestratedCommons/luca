# SPDX-License-Identifier: Apache-2.0

"""List routes: upload and preview, the list index, rerun, results and overlays, rename and delete, and the
exports. Results and exports pass through the finished-state checks in app/results/integrity.py.
"""

import functools
import os
import threading
from pathlib import Path

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form
from fastapi.responses import StreamingResponse, JSONResponse
import io
from starlette.concurrency import run_in_threadpool
from ulid import ULID
import json
from app import i18n
from app.api.deps import get_db, get_db_rw, get_config, memory_settings_response, request_csv_dialect, request_language
from app.api import schemas
from app.config import loss_years
from app.results import bridge, integrity, queries, export, vintage, window, s3cost
from app.results.csv_format import CsvDialect
from app.results import dbconnect
from app.results.export_gate import export_permission, export_refusal_response
from app.results.drivers import DRIVER_KEYS, DRIVER_LABELS
from app.results.integrity import normalize_list_status
from app.results.alerts_dates import alert_day_number_from_date
from app.tier_contract import DRAW_FLOOR_CSS_PX, enabled_render_bands

from app import ingest
from app.api.routers import _upload_common

# Explicit proxies for taxonomy and headless entrypoint
IngestError = ingest.IngestError
FileTooLargeError = ingest.FileTooLargeError
run_uploaded_list = ingest.run_uploaded_list
preview_and_report = ingest.preview_and_report
rerun = ingest.rerun   # "Run again with current data", through the ingest package

router = APIRouter(prefix="/api", tags=["lists"])

# ONE per-list lock registry, so a rerun's check-then-act guard (`active_job_for_list` ..
# `create_job`) is atomic per list. FastAPI runs these sync endpoints in a threadpool, so two requests for the SAME
# list (a double click) could otherwise both pass the check and both create a job, billing the S3 reads twice.
# Different lists stay fully parallel: one lock per list id, never one global lock.
_rerun_locks_guard = threading.Lock()
_rerun_locks: dict[str, threading.Lock] = {}


def _rerun_lock(list_id: str) -> threading.Lock:
    with _rerun_locks_guard:
        lock = _rerun_locks.get(list_id)
        if lock is None:
            lock = threading.Lock()
            _rerun_locks[list_id] = lock
        return lock

_safe_suffix = _upload_common._safe_suffix
_ingest_error_response = _upload_common.ingest_error_response


# ── EXPOSURE NOTE ──────────────────────────────────────────────────────────────
# POST /api/lists and POST /api/lists/preview accept uploads and start analyses. The app listens on the
# loopback interface by default, and on any other interface only behind the access key (app/api/access.py).
# They also need `ingest.upload_enabled`, which defaults to false (the Docker seed config turns it on).
# ───────────────────────────────────────────────────────────────────────────────
@router.post("/lists", response_model=schemas.UploadResult, status_code=201)
async def upload_list_endpoint(
    file: UploadFile = File(...),
    list_name: str | None = Form(None),
    commodity: str | None = Form(None),
    cfg=Depends(get_config),
):
    """Multipart upload → input contract → synchronous demo-scale run → registered list.
    The API owns ZERO validation: every rule lives in app/ingest/contract.py; this
    router only streams-to-temp (config size cap), opens datasets, and maps the
    IngestError taxonomy to {code,message,detail} responses."""
    if not cfg.ingest.upload_enabled:
        raise _upload_common.uploads_disabled()
    list_id = str(ULID())                      # never from user input
    name = (list_name or "").strip() or (Path(file.filename or "").stem or list_id)
    tmp_path = None

    try:
        tmp_path = await run_in_threadpool(_upload_common.stream_to_temp, file, cfg)   # file IO off the loop

        # 2. Blocking section offloaded to a threadpool worker so the event loop is
        #    not starved. Returns the RunManifest.
        manifest = await run_in_threadpool(
            run_uploaded_list, tmp_path, cfg, list_id, name, commodity
        )
    except IngestError as e:
        return _ingest_error_response(e)       # taxonomy → http_status (top-level body)
    finally:
        try:
            if tmp_path:
                os.remove(tmp_path)                # ALWAYS clean up
        except OSError:
            pass

    # 3. Read the registered row back via a fresh READ-ONLY connection (we never hold
    #    an RW conn during ingest — bridge_run_to_list opens display_db RW internally
    #    and DuckDB permits one writer).
    try:  # in the threadpool: the connect may wait out a same-process clash (never on the event loop)
        row = await run_in_threadpool(_read_back_list_meta, cfg, list_id)
    except Exception:  # noqa: BLE001 — read-back is best-effort; run already persisted
        row = None

    if row:
        base = _stringify_ts(row)              # persisted lists row is authoritative
    else:
        base = {
            "list_id": list_id,
            "name": name,
            "location_count": manifest.locations_ok + manifest.locations_error,
        }
    return schemas.UploadResult(
        **base,
        run_id=manifest.run_id,
        locations_ok=manifest.locations_ok,
        locations_error=manifest.locations_error,
    )


def _read_back_list_meta(cfg, list_id: str):
    conn = dbconnect.connect(cfg.output.duckdb_path, read_only=True, retry_s=cfg.output.connect_retry_s)
    try:
        return queries.get_list_meta(conn, list_id)
    finally:
        conn.close()


@router.post("/lists/preview", response_model=schemas.UploadPreviewResponse, status_code=200)
async def preview_list_endpoint(
    file: UploadFile = File(...),
    field_map_json: str | None = Form(None),
    # the caller-DECLARED source CRS. Never inferred.
    source_crs: str | None = Form(None),
    # explicit geometry source declaration (point|wkt). Never inferred.
    geometry_source: str | None = Form(None),
    cfg=Depends(get_config),
):
    """Deterministic pre-commit preview (validation checks only, no DB row creation)."""
    if not cfg.ingest.upload_enabled:
        raise _upload_common.uploads_disabled()

    tmp_path = None

    try:
        tmp_path = await run_in_threadpool(_upload_common.stream_to_temp, file, cfg)   # file IO off the loop
        # Preview takes the SAME raw override the commit path takes, coerced by the
        # same shared helper inside preview_and_report.
        # BY KEYWORD, deliberately: preview_and_report's third POSITIONAL parameter is
        # `sizing`, so passing the field map positionally would hand a raw JSON
        # string to the geometry-build stage. The SAME discipline applies to
        # `source_crs`, the FIFTH parameter: never pass it positionally.
        preview = await run_in_threadpool(
            functools.partial(
                preview_and_report,
                tmp_path,
                cfg,
                field_map=field_map_json if cfg.ingest.field_map_ui_enabled else None,
                source_crs=source_crs,
                geometry_source=geometry_source,
            )
        )
    except IngestError as e:
        return _ingest_error_response(e)
    finally:
        try:
            if tmp_path:
                os.remove(tmp_path)
        except OSError:
            pass

    return schemas.UploadPreviewResponse(
        rows_in_file=preview.rows_in_file,
        rows_parsed=preview.rows_parsed,
        rows_dropped_pre_parse=preview.rows_dropped_pre_parse,
        locations_ok=preview.locations_ok,
        locations_error=preview.locations_error,
        records=[
            schemas.RecordPreviewItem(
                load_order=r.load_order,
                name=r.name,
                status=r.status,
                error_code=r.error_code,
                explanation=r.explanation,
                warnings=r.warnings,
            ) for r in preview.records
        ],
    )


def _ef_lookback_meta(cfg) -> schemas.EfLookbackMeta | None:
    from app.results import ef_factors

    ceiling = ingest.ef_lookback_ceiling(cfg)
    if ceiling is None:
        return None
    return schemas.EfLookbackMeta(
        years=list(range(2001, 2001 + ceiling)),
        window_years=ef_factors.WINDOW_YEARS,
        palette_anchor=cfg.ui.ef_palette_anchor,
    )


@router.get("/meta", response_model=schemas.MetaResponse)
def meta(cfg=Depends(get_config)):
    """Expose config-derived display years so the web derives, never hardcodes."""
    # The enabled set is the ENABLED ladder, read through the ONE shared reader
    # (enabled_render_bands, which composes materialisation_factors). Each band whose agg is NOT enabled is
    # marked disabled so the client derives the collapse-to-coarsest-enabled tier from
    # the server instead of duplicating the rule. ONE derivation, never re-spelled here.
    enabled = {int(b.agg) for b in enabled_render_bands(cfg)}
    render_bands = [
        {**b.model_dump(), "disabled": int(b.agg) not in enabled}
        for b in cfg.ui.render_bands
    ]
    return schemas.MetaResponse(
        loss_years=loss_years(cfg.analysis),
        driver_keys=list(DRIVER_KEYS),
        driver_labels=dict(DRIVER_LABELS),
        none_floor_ha=cfg.analysis.none_floor_ha,
        mixed_threshold=cfg.analysis.mixed_threshold,
        show_eudr_badge=cfg.ui.show_eudr_badge, 
        render_bands=render_bands,  # the band table + per-band disabled flag
        hysteresis_zoom=cfg.ui.hysteresis_zoom,                
        projection_m_per_px_z0=cfg.ui.projection_m_per_px_z0,  
        units={kind: list(units) for kind, units in cfg.ingest.aoi_units.items()},
        # The grid store's read-only client surface. The tier set is the VALIDATED config value
        # (tier_contract checks it at load) and the floor is tier_contract's one declaration, so
        # neither can drift from the server's own admission rule.
        ef_lookback=_ef_lookback_meta(cfg),
        viz=schemas.VizMeta(
            tier_factors=[int(f) for f in cfg.viz.tier_factors],
            draw_floor_css_px=DRAW_FLOOR_CSS_PX,
        ),
        # The GET-payload memory tree (incl. max_cells_native_min), so the client derives rather
        # than hardcodes. `None` in the boot window / after a
        # fetch failure — the client MUST distinguish "not yet loaded" from "loaded" and
        # MUST NEVER render a number it did not receive (no baked-in fallback).
        memory=memory_settings_response(cfg),
    )

def _stringify_ts(r: dict) -> dict:
    """DuckDB datetime/array -> JSON-friendly. last_run/created_at -> ISO str;
    analyses passes through as list[str].

    run_started_at/run_finished_at are left as the stored naive-UTC datetimes; ListMeta's validator is the
    ONE place that renders them as ISO-8601 UTC strings, so both list read-back routes agree."""
    r = dict(r)
    for k in ("last_run", "created_at"):
        if r.get(k) is not None:
            r[k] = str(r[k])
    if r.get("analyses") is None:
        r["analyses"] = []
    r["status"] = normalize_list_status(r.get("status"))
    if "computed" not in r:
        r["computed"] = None
    if "total" not in r:
        r["total"] = None
    return r

def _served_list_meta(meta_row: dict, *, recorded, current, reads, update_in_progress=None) -> schemas.ListMeta:
    """THE one builder of a list's served `ListMeta`. Both the index and the rename response go through
    it, so a rename can never serve a row missing the DERIVED fields the index computes (the newer-data chip,
    the data-used statement and the S3 figures)."""
    return schemas.ListMeta(
        **_stringify_ts(meta_row),
        data_used=vintage.data_used(recorded),
        newer_data_available=bool(current) and rerun.newer_data_available(recorded, current),
        s3_reads=reads,
        update_in_progress=update_in_progress,
    )


@router.get("/lists", response_model=list[schemas.ListMeta])
def list_index(conn=Depends(get_db), cfg=Depends(get_config)):
    # a fresh install has no results tables until the first list is created: that is an empty index, not an error
    if not queries.display_tables_exist(conn):
        return []
    # each list carries its "Data used" statement (the results page header: profile + vintage summary)
    versions_by_list = queries.get_list_dataset_versions(conn)
    # the "Newer data available" marker (recorded vintage vs what each dataset reads now, all local) and
    # the measured S3 reads of each list's run
    current = _current_sources_or_none(cfg)
    reads = s3cost.list_reads(conn, cfg.datasets.cost_model)
    # which lists have an update in flight, and its honest progress (the page's previous-run label)
    inflight = ingest.inflight_by_list(cfg)
    out = []
    for r in queries.get_lists(conn):
        recorded = versions_by_list.get(r["list_id"])
        out.append(_served_list_meta(
            r,
            recorded=recorded,
            current=current,
            reads=reads.get(r["list_id"]),
            update_in_progress=inflight.get(r["list_id"]),
        ))
    return out


def _current_sources_or_none(cfg):
    try:
        return rerun.current_sources(cfg, with_versions=False)
    except Exception:  # noqa: BLE001 - an unreadable source store leaves the marker off, never claimed
        return None


@router.get("/lists/{list_id}/rerun/preview", response_model=schemas.RerunPreview)
def rerun_preview(list_id: str, add_analyses: list[Literal["ef"]] | None = Query(None),
                  switch_to_latest: bool = Query(False),
                  conn=Depends(get_db), cfg=Depends(get_config)):
    """Before "Run again with current data": which datasets changed since the list was run, which are
    billed, what a COPY will be called, and the measured cost estimate. Reads nothing remote.

    A copy's name is the source name plus the first free numeric suffix ("<name> (2)"/" (3)"), never a
    locale date; a `date_label` query parameter sent by an old client is ignored. The same preview serves the
    in-place option, which keeps the list's own name. `add_analyses=ef` previews ADDING emissions factors: the datasets
    and the cost are those of the ef-only pass; a list that already has ef is refused by name."""
    try:
        body = rerun.preview(cfg, conn, list_id, add_ef="ef" in (add_analyses or []),
                             switch_to_latest=switch_to_latest)
    except rerun.RerunRefused as e:
        raise HTTPException(409, {"code": e.code, "message": str(e), **e.detail}) from e
    if body is None:
        raise HTTPException(404, f"List '{list_id}' not found")
    return body


@router.post("/lists/{list_id}/rerun", response_model=schemas.RerunAccepted, status_code=202)
def rerun_list(list_id: str, body: schemas.RerunRequest, cfg=Depends(get_config)):
    """A rerun of this list on today's sources. `mode` chooses between updating the list IN
    PLACE (the same id, atomically swapped at completion) and today's COPY (a new list named "<name> (2)", never a
    date). An absent `mode` means copy.
    Refused BY NAME when a run of this list is already in flight, when a current source is billed and the cost was
    not acknowledged, or when the list has no stored locations."""
    if not cfg.ingest.upload_enabled:
        raise _upload_common.uploads_disabled()
    if body.add_analyses and body.mode != "in_place":
        raise HTTPException(422, {"code": rerun.ADD_NEEDS_IN_PLACE,
                                  "message": "Adding an analysis updates the list in place; choose the in-place mode."})
    # The per-list refusal is checked BEFORE the fleet cap, so a second request on a busy list is always
    # the named 409 (never a 503 that hides which list is busy). The per-list lock makes that check and
    # the job creation ONE atomic step (the router is the only caller of `rerun.start`), so a concurrent second
    # request for this list cannot slip through between the check and `create_job`; it is refused by name instead.
    with _rerun_lock(list_id):
        active = ingest.active_job_for_list(cfg, list_id)
        if active is not None:
            raise HTTPException(409, {"code": rerun.ALREADY_RUNNING,
                                      "message": "A run of this list is already in progress; wait for it to finish or discard it.",
                                      "job_id": active["job_id"]})
        # the jobstore the upload jobs share (`ingest` = `from app import ingest` above): a rerun is one more job under it
        if ingest.count_inflight(cfg) >= cfg.ingest.async_upload.max_inflight_jobs:
            raise HTTPException(503, "Too many analyses in progress; try again shortly")
        try:
            started = rerun.start(cfg, list_id, acknowledge_cost=body.acknowledge_cost, mode=body.mode or "copy",
                                  carry_viz_tags=body.carry_viz_tags is True,
                                  add_analyses=tuple(body.add_analyses or ()),
                                  use_list_from=body.use_list_from,
                                  switch_to_latest=body.switch_to_latest)
        except rerun.RerunRefused as e:
            raise HTTPException(409, {"code": e.code, "message": str(e), **e.detail}) from e
        if started is None:
            raise HTTPException(404, f"List '{list_id}' not found")
        return started


def _ef_year(cfg, year: int | None) -> int | None:
    """A requested emissions-factor year must be one of the supported years (the most recent ones)."""
    if year is not None and year not in ingest.ef_inputs.supported_years(cfg.analysis.loss_year_max):
        raise HTTPException(422, f"Year {year} is not a supported emissions-factor year "
                                 f"({ingest.ef_inputs.supported_years(cfg.analysis.loss_year_max)[0]}-"
                                 f"{cfg.analysis.loss_year_max})")
    return year


@router.patch("/lists/{list_id}/locations/{location_id}/ef-yield", response_model=schemas.EfRow)
def patch_ef_yield(list_id: str, location_id: int, body: schemas.EfYieldPatch,
                   conn=Depends(get_db_rw), cfg=Depends(get_config), lang: str = Depends(request_language)):
    """Store one location's yield (kg/ha, above zero, at most 4 decimals) for a supported year and return the
    location's row for that year. The factor is formed from the stored per-loss-year rows, so no dataset is read."""
    if queries.get_list_meta(conn, list_id) is None:
        raise HTTPException(404, i18n.t(lang, "errors.listNotFound", list_id=list_id))
    _ef_year(cfg, body.year)
    value = ingest.ef_inputs.parse_yield(body.yield_kg_ha)
    if value is None:
        raise HTTPException(422, f"The yield must be a number above zero with at most {ingest.ef_inputs.YIELD_MAX_DECIMALS} decimals")
    state = integrity.resolve_object_state(conn, list_id, location_id, analysis="ef")
    if state != integrity.COMPLETE:
        raise HTTPException(409, "This location's emissions analysis has not finished, so a yield cannot be added yet")
    conn.execute("BEGIN")
    try:
        bridge.write_ef_yields(conn, list_id, [(location_id, body.year, value)])
        bridge.refresh_ef_yield_status(conn, list_id)
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    data = queries.get_ef_results(conn, list_id, cfg, year=body.year, location_id=location_id)
    return schemas.EfRow(**data["rows"][0])


def _yield_file_analysis(conn, cfg, list_id: str, file: UploadFile, yield_column, name_column) -> dict:
    """The ONE read of an uploaded yield CSV, for the preview and the commit alike (`yield_import.analyse`)."""
    tmp_path = None
    try:
        tmp_path = _upload_common.stream_to_temp(file, cfg)
        return ingest.yield_import.analyse(conn, cfg, list_id, tmp_path, yield_column=yield_column or None,
                                    name_column=name_column or None)
    finally:
        _upload_common.remove_quietly(tmp_path)


@router.post("/lists/{list_id}/yields/preview", response_model=schemas.YieldImportPreview)
def preview_yield_import(list_id: str, file: UploadFile = File(...), yield_column: str | None = Form(None),
                         name_column: str | None = Form(None), conn=Depends(get_db), cfg=Depends(get_config),
                         lang: str = Depends(request_language)):
    """What importing this yield CSV would do, written nowhere: the matched / unmatched / invalid / unfinished /
    out-of-window counts and rows, the years it adds, how many stored yields it replaces, and why a commit would be
    refused (`refusals`; `can_commit` is false while there is one)."""
    if not cfg.ingest.upload_enabled:
        raise _upload_common.uploads_disabled()
    if queries.get_list_meta(conn, list_id) is None:
        raise HTTPException(404, i18n.t(lang, "errors.listNotFound", list_id=list_id))
    try:
        found = _yield_file_analysis(conn, cfg, list_id, file, yield_column, name_column)
    except IngestError as e:
        return _ingest_error_response(e)
    found.pop("writes")
    return schemas.YieldImportPreview(**found, can_commit=not found["refusals"])


@router.post("/lists/{list_id}/yields", response_model=schemas.YieldImportCommitted)
def commit_yield_import(list_id: str, file: UploadFile = File(...), yield_column: str | None = Form(None),
                        name_column: str | None = Form(None), conn=Depends(get_db_rw), cfg=Depends(get_config),
                        lang: str = Depends(request_language)):
    """Re-reads the same file with the same function as the preview and writes ALL its yields in ONE transaction
    (`bridge.write_ef_yields`, then one `refresh_ef_yield_status`), or refuses the whole file by name: any unmatched,
    invalid, unfinished or out-of-window row means nothing is written. A year already stored is replaced; a new
    supported year is added."""
    if not cfg.ingest.upload_enabled:
        raise _upload_common.uploads_disabled()
    if queries.get_list_meta(conn, list_id) is None:
        raise HTTPException(404, i18n.t(lang, "errors.listNotFound", list_id=list_id))
    try:
        found = _yield_file_analysis(conn, cfg, list_id, file, yield_column, name_column)
    except IngestError as e:
        return _ingest_error_response(e)
    if found["refusals"]:
        first = found["refusals"][0]
        found.pop("writes")
        raise HTTPException(409, {"code": first["code"], "message": first["message"], "refusals": found["refusals"],
                                  "unmatched": found["unmatched"], "invalid": found["invalid"],
                                  "unfinished": found["unfinished"], "out_of_window": found["out_of_window"]})
    conn.execute("BEGIN")
    try:
        bridge.write_ef_yields(conn, list_id, found["writes"])
        bridge.refresh_ef_yield_status(conn, list_id)
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    return schemas.YieldImportCommitted(list_id=list_id, written=len(found["writes"]), replaced=found["replaced"],
                                        new_years=found["new_years"])


@router.get("/lists/{list_id}/results/{analysis}")
def results(list_id: str, analysis: str,
            start: str | None = Query(None), end: str | None = Query(None),
            year: int | None = Query(None),    # the emissions-factor year (ef only; default: the latest)
            location_id: int | None = Query(None),    # limits the emissions-factor rows to one location (ef only)
            format: str = Query("hectares"),   # accepted, client toggles; forward-compat
            page: int = Query(1), sort: str | None = Query(None),
            conn=Depends(get_db),
            cfg=Depends(get_config)):
    """format/page/sort are accepted for forward compatibility and NOT applied
    (client-side transforms; rows always returned load_order-ordered)."""
    if queries.get_list_meta(conn, list_id) is None:
        raise HTTPException(404, f"List '{list_id}' not found")
    if analysis == "post2020":
        data = queries.get_post2020_results(conn, list_id, cfg)
        years = loss_years(cfg.analysis)
        _rows = data["rows"]
        _ok = sum(1 for r in _rows if r.get("status") == "ok")
        _err = sum(1 for r in _rows if r.get("status") == "error")
        return schemas.Post2020Response(
            list_id=list_id,
            aggregate=_p2020(data["aggregate"], years) if data["aggregate"] else None,
            rows=[_p2020(r, years) for r in _rows],
            locations_ok=_ok,
            locations_error=_err,
            pending=data.get("pending"),
            total=data.get("total"),
            post2020_analysis_date=data.get("post2020_analysis_date"),    # provenance
            post2020_dataset_version=data.get("post2020_dataset_version"))
    if analysis == "ef":
        data = queries.get_ef_results(conn, list_id, cfg, year=_ef_year(cfg, year), location_id=location_id)
        return schemas.EfResponse(list_id=list_id, **data)
    if analysis == "alerts":
        # ONE resolved window for every surface (the tab, the Location Map, the all-locations map, the
        # grid's edition end and the CSV/PDF captions): the list's stored window when it has one, else the
        # publisher's content date for the version in use, else the configured default, with the operator's
        # override on top.
        win = window.resolve_window(conn, cfg, list_id)
        floor_str, stamp_str = win.floor, win.stamp

        try:
            window_meta = schemas.AlertsWindowMeta(
                start_date=win.start,
                start_mode=win.start_mode,
                end_date=win.end,
                end_mode=win.end_mode,
                floor=win.floor,
                stamp=win.stamp,
                stamp_source=win.stamp_source,
            )
        except Exception:  # noqa: BLE001 - degrade: window meta is optional
            window_meta = None

        if start is not None and end is not None:
            s, e = window.validate_custom_window(start, end, floor_str, stamp_str)
            data = queries.reaggregate_alerts_custom_window(
                conn,
                list_id,
                alert_day_number_from_date(s),
                alert_day_number_from_date(e),
                start,
                end,
                cfg,
            )

            if window_meta:
                window_meta = schemas.AlertsWindowMeta(
                    start_date=start,
                    start_mode="custom",
                    end_date=end,
                    end_mode="custom",
                    floor=floor_str,
                    stamp=stamp_str,
                    stamp_source="custom",
                )

            return schemas.AlertsResponse(
                list_id=list_id,
                aggregate=_alerts(data["aggregate"]) if data.get("aggregate") else None,
                rows=[_alerts(r) for r in data.get("rows", [])],
                window=window_meta,
                **_terminal_counts(data.get("rows", [])),
                pending=data.get("pending"),
                total=data.get("total"),
                alerts_analysis_date=data.get("alerts_analysis_date"),
                alerts_dataset_version=data.get("alerts_dataset_version"),
            )

        data = queries.get_alerts_results(conn, list_id, cfg)
        return schemas.AlertsResponse(
            list_id=list_id,
            aggregate=_alerts(data["aggregate"]) if data.get("aggregate") else None,
            rows=[_alerts(r) for r in data.get("rows", [])],
            window=window_meta,
            **_terminal_counts(data.get("rows", [])),
            pending=data.get("pending"),
            total=data.get("total"),
            alerts_analysis_date=data.get("alerts_analysis_date"),         # per-analysis provenance
            alerts_dataset_version=data.get("alerts_dataset_version"))
    raise HTTPException(400, f"Unknown analysis '{analysis}' (expected post2020|alerts)")

def _p2020(r: dict, years: list[int]) -> schemas.Post2020Row:
    r = dict(r)
    if "sbtn_loss_by_year" not in r:
        r["sbtn_loss_by_year"] = {y: r.get(f"sbtn_loss_{y}") or 0.0 for y in years}
        r["jrc_loss_by_year"] = {y: r.get(f"jrc_loss_{y}") or 0.0 for y in years}
    return schemas.Post2020Row(**{k: v for k, v in r.items()
                                  if k in schemas.Post2020Row.model_fields})

def _alerts(r: dict) -> schemas.AlertsRow:
    r = dict(r)
    r["window_start"] = str(r["window_start"]) if r.get("window_start") else None
    r["window_end"] = str(r["window_end"]) if r.get("window_end") else None
    return schemas.AlertsRow(**{k: v for k, v in r.items()
                                if k in schemas.AlertsRow.model_fields})


def _terminal_counts(rows: list[dict]) -> dict:
    """The terminal-row split the results payloads carry (same shape Post2020Response already
    uses): how many rows finished ok and how many finished in error. The aggregate row (location_id == -1) is not a
    location and is never counted."""
    return {
        "locations_ok": sum(1 for r in rows if r.get("location_id") != -1 and r.get("status") == "ok"),
        "locations_error": sum(1 for r in rows if r.get("location_id") != -1 and r.get("status") == "error"),
    }


def _polygon_feature(r: dict) -> schemas.PolygonsOverlayItem:
    r = dict(r)
    raw = r.get("geometry_geojson")
    if raw:
        try:
            r["geometry_geojson"] = json.loads(raw)
        except (ValueError, TypeError):
            r["geometry_geojson"] = None   # malformed stored geometry -> omit, never 500
    else:
        r["geometry_geojson"] = None
    return schemas.PolygonsOverlayItem(
        **{k: v for k, v in r.items() if k in schemas.PolygonsOverlayItem.model_fields})


@router.get("/lists/{list_id}/overlays/{kind}")
def overlay(list_id: str, kind: str,
            conn=Depends(get_db)):
    """Map-ready overlay payloads from the LANDED display substrate.

    kind=polygons -> per-location geometry + identity + status (v_post2020_display).
    NO dataset scan, NO analysis (fence: only queries/config/schemas imported).
    """
    if queries.get_list_meta(conn, list_id) is None:
        raise HTTPException(404, f"List '{list_id}' not found")

    if kind == "polygons":
        rows = queries.get_polygons_overlay(conn, list_id)
        features = [_polygon_feature(r) for r in rows]
        return schemas.PolygonsOverlayResponse(list_id=list_id, features=features)

    raise HTTPException(400,
        f"Unknown overlay kind '{kind}' (expected polygons)")


@router.patch("/lists/{list_id}", response_model=schemas.ListMeta)
def rename_list_endpoint(list_id: str, body: schemas.RenameListRequest,
                         conn=Depends(get_db_rw), cfg=Depends(get_config), lang: str = Depends(request_language)):
    name = (body.name or "").strip()
    if not name:
        raise HTTPException(400, i18n.t(lang, "errors.listNameEmpty"))
    if len(name) > 200:
        raise HTTPException(400, i18n.t(lang, "errors.listNameTooLong", max=200))
    if not queries.rename_list(conn, list_id, name):
        raise HTTPException(404, i18n.t(lang, "errors.listNotFound", list_id=list_id))
    meta = queries.get_list_meta(conn, list_id)
    # The rename response is built by the SAME builder as the index, so every DERIVED field (the newer-data
    # chip, the data-used statement, the S3 figures, the in-flight update) survives the rename.
    return _served_list_meta(
        meta,
        recorded=queries.get_list_dataset_versions(conn).get(list_id),
        current=_current_sources_or_none(cfg),
        reads=s3cost.list_reads(conn, cfg.datasets.cost_model).get(list_id),
        update_in_progress=ingest.inflight_by_list(cfg).get(list_id),
    )


@router.delete("/lists/{list_id}", response_model=schemas.MutationResult)
def delete_list_endpoint(list_id: str, conn=Depends(get_db_rw)):
    if not queries.delete_list(conn, list_id):
        raise HTTPException(404, f"List '{list_id}' not found")
    return schemas.MutationResult(ok=True, message=f"Deleted list '{list_id}'")


def _refuse_unless_list_export_permitted(conn, list_id: str, analysis: str) -> None:
    """Raise the refusal for a whole-list export that is not permitted (the list is not COMPLETE).

    Fail closed: an unexpected server error or a LIST_NOT_FOUND that slipped past the 404
    check must refuse (500), never fall through to a 200.
    """
    perm = export_permission(conn, list_id, analysis=analysis)
    if not perm.permitted:
        status, detail = export_refusal_response(perm)
        raise HTTPException(status_code=status, detail=detail)


@router.get("/lists/{list_id}/export")
def export_list(
    list_id: str,
    analysis: str = Query("post2020"),
    start: str | None = Query(None),
    end: str | None = Query(None),
    year: int | None = Query(None),     # the emissions-factor year (ef only; default: the latest)
    conn=Depends(get_db),
    cfg=Depends(get_config),
    lang: str = Depends(request_language),
    dialect: CsvDialect = Depends(request_csv_dialect),
):
    if analysis not in ("post2020", "alerts", "ef"):
        raise HTTPException(400, f"Unknown analysis '{analysis}' (expected post2020|alerts|ef)")
    if queries.get_list_meta(conn, list_id) is None:
        raise HTTPException(404, i18n.t(lang, "errors.listNotFound", list_id=list_id))

    start_day: int | None = None
    end_day: int | None = None
    if analysis == "alerts":
        if (start is None) != (end is None):
            raise HTTPException(400, "start/end must be provided together")
        if start is not None and end is not None:
            floor_str, stamp_str, _ = window.resolve_list_window(conn, cfg, list_id)
            s, e = window.validate_custom_window(start, end, floor_str, stamp_str)
            start_day = alert_day_number_from_date(s)
            end_day = alert_day_number_from_date(e)

    _refuse_unless_list_export_permitted(conn, list_id, analysis)

    years = loss_years(cfg.analysis)
    payload = export.unified_csv_bytes(
        conn,
        list_id,
        analysis,
        years,
        start_day=start_day,
        end_day=end_day,
        lang=lang,
        dialect=dialect,
        year=_ef_year(cfg, year) if analysis == "ef" else None,
        cfg=cfg,
    )
    filename = f"list-{list_id}-{analysis}.csv" if analysis != "ef" or year is None else f"list-{list_id}-ef-{year}.csv"
    return StreamingResponse(io.BytesIO(payload), media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@router.get("/lists/{list_id}/export/data-used")
def export_data_used(
    list_id: str,
    analysis: str = Query("post2020"),
    loc_id: int | None = Query(None),
    conn=Depends(get_db),
    cfg=Depends(get_config),
    lang: str = Depends(request_language),
    dialect: CsvDialect = Depends(request_csv_dialect),
):
    """The CSV SIDECAR every CSV export carries (list AND location exports): one row
    per source dataset (version, date stamp, local or S3, profile, currency at run time), the same statement as the PDF
    "Data used" block. It stays under /export and calls the export chokepoint with the SAME scope as the export it
    accompanies: with `loc_id`, it is gated like that location's export (permitted when that location is finished,
    whatever the list's state); otherwise it is gated like the list export.

    The rows include a run recorded before vintage markers existed (`legacy=True`): the CSV's per-row version cell is a
    stamp that keys into this file, so this file is where that run's recorded detail has to be."""
    if analysis not in ("post2020", "alerts", "ef"):
        raise HTTPException(400, f"Unknown analysis '{analysis}' (expected post2020|alerts|ef)")
    if queries.get_list_meta(conn, list_id) is None:
        raise HTTPException(404, i18n.t(lang, "errors.listNotFound", list_id=list_id))
    years = loss_years(cfg.analysis)
    if loc_id is not None:
        # the location export's chokepoint (404 precedence, then ExportBlocked -> the boundary handler's 409)
        if export.unified_csv_bytes(conn, list_id, "detail", years, loc_id=loc_id) is None:
            raise HTTPException(404, i18n.t(lang, "errors.locationNotFound", loc_id=loc_id, list_id=list_id))
        filename = f"location-{loc_id}-detail.data-used.csv"
    else:
        # the list export's gate and chokepoint, with the same scope as the list export it accompanies
        _refuse_unless_list_export_permitted(conn, list_id, analysis)
        export.unified_csv_bytes(conn, list_id, analysis, years)
        filename = f"list-{list_id}-{analysis}.data-used.csv"
    is_ef = loc_id is None and analysis == "ef"
    used = vintage.ef_data_used if is_ef else vintage.data_used
    payload = vintage.sidecar_csv(
        used(queries.get_list_dataset_versions(conn, ef_wins=is_ef).get(list_id), legacy=True), lang, dialect
    )
    return StreamingResponse(io.BytesIO(payload), media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@router.get("/lists/{list_id}/export/permission", response_model=schemas.ExportPermission)
def export_permission_endpoint(
    list_id: str,
    analysis: str = Query("post2020"),
    start: str | None = Query(None),
    end: str | None = Query(None),
    loc_id: int | None = Query(None),
    conn=Depends(get_db),
    cfg=Depends(get_config),
):
    """Export verdict for the (list_id, analysis, window[, loc_id]) tuple: whether an export is permitted yet.

    The CSV path and the PDF path call the same `export_permission` with the same scope, so they
    cannot disagree about whether the object has finished. Without `loc_id` the scope is the whole
    list (permitted once the list is COMPLETE); with `loc_id` it is that location (permitted once
    its `analysis` is finished), which is the scope of the location PDF.
    The window is validated here (a bad window is a 400) but does not change the verdict.
    """
    if analysis not in ("post2020", "alerts", "ef"):
        raise HTTPException(400, f"Unknown analysis '{analysis}' (expected post2020|alerts|ef)")
    if queries.get_list_meta(conn, list_id) is None:
        raise HTTPException(404, f"List '{list_id}' not found")

    if analysis == "alerts":
        if (start is None) != (end is None):
            raise HTTPException(400, "start/end must be provided together")
        if start is not None and end is not None:
            floor_str, stamp_str, _ = window.resolve_list_window(conn, cfg, list_id)
            window.validate_custom_window(start, end, floor_str, stamp_str)

    perm = export_permission(conn, list_id, analysis=analysis, loc_id=loc_id)
    return schemas.ExportPermission(
        permitted=perm.permitted,
        reason=perm.reason,
        list_status=perm.list_status,
        computed=perm.computed,
        total=perm.total,
        counts_trustworthy=perm.counts_trustworthy,
    )
