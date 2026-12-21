# SPDX-License-Identifier: Apache-2.0

"""The ingest contract: accept, validate and register an uploaded location list.

Accepts shapefile-zip / GeoJSON / CSV / XLSX / KML location lists, validates them fail-loud against a
typed error taxonomy (every invalid-input class raises with a code), enforces the size and count caps
from configuration (`ingest.max_upload_bytes` and the location-count cap), normalizes to the canonical
Feature list, and registers a validated list through the public store and bridge functions only.
Geometry lands in `geometry_geojson` byte-consistent with the command-line path. Headless-callable;
the upload path runs in a background worker (`app/ingest/jobstore.py` and `run_upload_job`).

A nonexistent path raises the stdlib FileNotFoundError: that is a caller precondition, not an
invalid-input taxonomy class. The taxonomy governs the content of a supplied file.

The error classes, the gate helpers, geometry building and run-store persistence live in the
`contract_*` sibling modules and are re-exported here, so `app.ingest.contract` stays the single
import path.
"""
from __future__ import annotations
import inspect
import json
import logging
import time
from datetime import datetime, timezone

from app.config import AppConfig, loss_years, resolve_alerts_window
from app.ingest.reader import (
    Feature,
    RowCounts,
    _check_area_of_use,
    _feature_name,
    read_csv_features,
    read_xlsx_features,
)
# Engine and results imports are lazy (inside functions) to keep the ingest -> core direction and avoid cycles.
from app.ingest.contract_types import (  # re-export
    CorruptArchiveError,
    CSVMissingColumnsError,
    EmptyListError,
    FieldMapInvalidError,
    FileTooLargeError,
    GEOMETRY_SOURCE_CHOICES,
    GeometrySourceAmbiguousError,
    IngestError,
    MalformedKMLError,
    NoValidGeometryError,
    PointSizeRequiredError,
    RecordStatus,
    ShapefilePrjMissingError,
    SizeColumnNotFoundError,
    SizeUnitRequiredError,
    SizeValueInvalidError,
    SourceCRSInvalidError,
    SourceCRSRequiredError,
    TooManyLocationsError,
    UnsupportedFormatError,
    UploadPreview,
    XlsxTooWideError,
    _typed_parse_errors,
    attr_header,
    coerce_field_map,
    validate_geometry_source,
)
from app.ingest.contract_gates import (  # re-export
    INTRINSIC_GEOMETRY_FORMATS,
    _apply_data_quality,
    _default_land_path,
    _record_status,
    _validate_feature_gates,
    _validate_file_gates,
)
from app.ingest.contract_geometry import (  # re-export
    _POINT_TYPES,
    _apply_geometry_build,
    _area_ha_target,
    _coerce_sizing,
    _record_geometry_error,
    validate_sizing_spec,
)
from app.ingest.contract_runstore import (  # re-export
    _DISPLAY_COMMIT_LOCK,
    _apply_annotations,
    _build_record_report,
    _commit_run_db_to_list,
    _read_run_timing,
    _reconcile_preempted,
    _remove_placeholder,
    _run_uploaded_list_measured,
    _safe_remove,
    _swap_run_db_into_list,
    _update_pending_progress,
    commit_upload_job,
    fail_rerun,
)

from app.ingest.contract_gate import JobGate
from app.ingest.readers import detect_format as _detect_format
from app.ingest.readers import FORMAT_READERS

_JOB_GATE = JobGate()
_LOG = logging.getLogger(__name__)


def _job_semaphore(size: int) -> JobGate:
    """The shared job gate at the configured limit (the name predates the gate and stays for its callers)."""
    _JOB_GATE.set_limit(size)
    return _JOB_GATE


def reset_async_state() -> None:
    """Back to the default limit; jobs still running keep their place in the count."""
    _JOB_GATE.set_limit(1)


def run_clock() -> datetime:
    """The one clock seam for a run's accept and last-terminal instants (tests replace it). Every run
    path reads its timestamps from here and nowhere else, so a run's recorded time is the injected clock's value."""
    return datetime.now(timezone.utc)


def validate_source_crs(source_crs: str | None, cfg: AppConfig) -> str | None:
    """Shared gate for a declared source CRS. Returns the normalized declaration (or None).

    Used at POST time by the API routers and again inside the parse dispatch, so a
    caller that reaches the contract directly cannot bypass it. Fails loud rather than
    silently discarding a declaration the caller made (as FieldMapInvalidError does).
    Never infers or defaults a CRS.
    """
    if source_crs is None:
        return None
    if not getattr(cfg.ingest, "source_crs_enabled", True):
        return None            # kill-switch: the declaration is ignored
    declared = str(source_crs).strip()
    if not declared:
        return None

    choices = list(cfg.ingest.source_crs_choices)
    if declared not in choices:
        raise SourceCRSInvalidError(
            f"unsupported source CRS {declared!r}",
            detail={"source_crs": declared, "choices": choices},
        )
    try:
        import pyproj

        pyproj.CRS(declared)
    except Exception as exc:  # noqa: BLE001 — pyproj raises CRSError/ValueError
        raise SourceCRSInvalidError(
            f"source CRS {declared!r} could not be resolved: {type(exc).__name__}",
            detail={"source_crs": declared, "choices": choices},
        ) from exc
    return declared


def _guard_declared_source_crs(
    geoms: list[dict],
    fmt: str,
    declared_crs: str,
    cfg: AppConfig,
) -> None:
    """A non-4326 declaration is applied only when the untransformed coordinates actually
    need a CRS. Angular coordinates with a projected declaration are refused, not moved."""
    from app.ingest.validators import detect_source_crs_need

    need = detect_source_crs_need(
        geoms,
        threshold=cfg.ingest.crs_projected_magnitude_threshold,
        hint_min_abs_x=cfg.ingest.crs_hint_min_abs_x,
    )
    if need is None:
        raise SourceCRSInvalidError(
            f"these coordinates are already latitude/longitude; a source CRS is not needed for this {fmt} file",
            detail={
                "format": fmt,
                "source_crs": declared_crs,
                "choices": list(cfg.ingest.source_crs_choices),
            },
        )


def _check_declared_area_of_use(
    feats: list[Feature],
    fmt: str,
    declared_crs: str | None,
    cfg: AppConfig,
) -> None:
    """Refuse a declared CRS whose transformed locations fall outside its area of use."""
    if not declared_crs:
        return
    import pyproj  # lazy, as validate_source_crs

    _check_area_of_use(
        [f.geometry for f in feats if f.geometry],
        pyproj.CRS(declared_crs),
        declared_crs,
        fmt,
        cfg.ingest,
        detail_key="source_crs",
    )


def _parse_dispatch_counted(
    fmt: str,
    path: str,
    cfg: AppConfig,
    overrides: dict[str, str] | None = None,
    source_crs: str | None = None,
    *,
    geometry_source: str | None = None,
) -> tuple[list[Feature], RowCounts]:
    """Parse dispatch (gate 4) plus per-format policy gates, with row reconciliation."""
    if fmt == "kml" and not cfg.ingest.kml_enabled:
        raise UnsupportedFormatError(
            "KML upload is disabled (ingest.kml_enabled=false)",
            detail={"format": "kml"},
        )

    # Validate the declaration before parsing, through the same helper the API
    # routers use at POST time, so preview / commit / headless cannot disagree.
    declared_crs = validate_source_crs(source_crs, cfg)
    declared_geometry_source = validate_geometry_source(geometry_source)
    choices = list(cfg.ingest.source_crs_choices)

    def crs_guard(geoms):
        if declared_crs:
            _guard_declared_source_crs(geoms, fmt, declared_crs, cfg)

    # The reader uses the same guard call to reach the ingest config (thresholds, margin,
    # choices) and the detected format without widening the per-format reader signatures.
    crs_guard.ingest_cfg = cfg.ingest
    crs_guard.format = fmt

    if fmt in ("csv", "xlsx"):
        reader = read_csv_features if fmt == "csv" else read_xlsx_features
        feats, counts = reader(
            path,
            cfg.ingest,
            overrides=overrides,
            source_crs=declared_crs,
            geometry_source=declared_geometry_source,
            crs_guard=crs_guard,
        )
        _check_declared_area_of_use(feats, fmt, declared_crs, cfg)
        return feats, counts

    if declared_geometry_source:
        raise FieldMapInvalidError(
            f"a geometry source is not supported for {fmt} files",
            detail={
                "format": fmt,
                "geometry_source": declared_geometry_source,
                "choices": list(GEOMETRY_SOURCE_CHOICES),
                "columns": [],
            },
        )

    reader = FORMAT_READERS.get(fmt)
    if reader is None:
        raise UnsupportedFormatError(
            f"no reader registered for format {fmt!r}",
            detail={"format": fmt},
        )
    try:
        feats = reader(path, assume_crs=declared_crs, crs_guard=crs_guard)
    except SourceCRSInvalidError as exc:
        if "file_crs" in exc.detail:
            detail = {
                "format": fmt,
                "source_crs": declared_crs,
                "choices": choices,
                **exc.detail,
            }
            raise SourceCRSInvalidError(str(exc), detail=detail) from exc
        raise
    except SourceCRSRequiredError as exc:
        if "file_crs" in exc.detail:
            detail = {**exc.detail, "choices": choices}
            raise SourceCRSRequiredError(str(exc), detail=detail) from exc
        raise

    _check_declared_area_of_use(feats, fmt, declared_crs, cfg)

    if fmt in INTRINSIC_GEOMETRY_FORMATS:
        if overrides and (set(overrides) - {"location_name", "crop_yield", "commodity"}):
            raise FieldMapInvalidError(
                f"manual field mapping is not supported for {fmt} files",
                detail={"format": fmt, "columns": []},
            )

        from app.ingest.validators import validate_field_map_overrides

        # the emissions-factor columns are read from the feature attributes after the parse (`_attach_ef_inputs`)
        _ef_overrides = {k: v for k, v in (overrides or {}).items() if k in ("crop_yield", "commodity")}
        if _ef_overrides:
            validate_field_map_overrides(attr_header(feats), _ef_overrides)
        name_column = (overrides or {}).get("location_name")
        if name_column:
            validate_field_map_overrides(attr_header(feats), {"location_name": name_column})
            for feature in feats:
                value = str(feature.attrs.get(name_column) or "").strip()
                feature.name = value or _feature_name(feature.attrs, feature.location_id)
    elif overrides:
        # Manual resolution is only for tabular sources (csv/xlsx). Fail loud
        # rather than silently discarding the user's choice.
        raise FieldMapInvalidError(
            f"manual field mapping is not supported for {fmt} files",
            detail={"format": fmt, "columns": []},
        )

    return feats, RowCounts(rows_in_file=len(feats), rows_parsed=len(feats))


def _parse_dispatch(
    fmt: str,
    path: str,
    cfg: AppConfig,
    overrides: dict[str, str] | None = None,
    source_crs: str | None = None,
    *,
    geometry_source: str | None = None,
) -> list[Feature]:
    """Parse dispatch (gate 4) plus per-format policy gates."""
    feats, _counts = _parse_dispatch_counted(
        fmt,
        path,
        cfg,
        overrides,
        source_crs,
        geometry_source=geometry_source,
    )
    return feats


# ── Gate 4.4 · source-CRS no-guess gate ────────────────────────────────────────
# One shared helper called by both preview_and_report and validate_and_read, so preview
# and commit cannot disagree about it.


def _validate_source_crs_gate(feats: list[Feature], cfg: AppConfig) -> None:
    """Gate 4.4 — no-guess CRS gate. Runs AFTER parse (so a declared source_crs has
    already been applied) and BEFORE Gate 4.5, so geometry_build never buffers metres.
    Format-agnostic by design: it also catches an UNDECLARED projected GeoJSON, which
    read_features silently assumes is 4326.

    Refuses; never converts. The `hint` in the detail is advisory copy for the operator
    and has no call site that selects a CRS.
    """
    if not getattr(cfg.ingest, "source_crs_enabled", True):
        return

    from app.ingest.validators import detect_source_crs_need

    need = detect_source_crs_need(
        [f.geometry for f in feats if f.geometry],
        threshold=cfg.ingest.crs_projected_magnitude_threshold,
        hint_min_abs_x=cfg.ingest.crs_hint_min_abs_x,
    )
    if need is None:
        return
    raise SourceCRSRequiredError(
        "these coordinates are not latitude/longitude; declare the source CRS of this file",
        detail={**need, "choices": list(cfg.ingest.source_crs_choices)},
    )


def validate_and_read(path: str, cfg: AppConfig, sizing=None, field_map=None,
                      source_crs=None, geometry_source=None) -> list[Feature]:
    """THE ingest contract. Validate `path` fail-loud against the taxonomy and return
    the canonical Feature list. Raises an IngestError subclass on any invalid-input
    class; never returns a partially-valid list silently. A nonexistent path raises
    stdlib FileNotFoundError (caller precondition, outside the taxonomy).

    The manual field map is coerced by the same shared helper the preview path
    uses. None means no manual mapping (automatic column resolution)."""
    overrides = coerce_field_map(field_map)
    _validate_file_gates(path, cfg)                # Gate 1 (existence) + Gate 2 (size/zip-bomb)

    # Gate 3: format detection (415)
    fmt = _detect_format(path)

    # Gate 4: parse via registry dispatch, mapping low-level errors -> taxonomy
    with _typed_parse_errors(path):
        feats = _parse_dispatch(
            fmt,
            path,
            cfg,
            overrides,
            source_crs,
            geometry_source=geometry_source,
        )

    # Gate 4.4: source-CRS no-guess gate. The same helper preview_and_report calls,
    # and strictly before gate 4.5 so geometry_build never buffers metres.
    _validate_source_crs_gate(feats, cfg)

    # Gate 4.5: AOI geometry production, via the same helper the preview path calls
    _apply_geometry_build(feats, cfg, sizing)

    # Gate 5/6/7: feature-level validity (shared with preview + commit paths)
    return _validate_feature_gates(feats, cfg)


def _attach_ef_inputs(feats: list[Feature], cfg: AppConfig, field_map, list_commodity: str | None) -> None:
    """The emissions-factor inputs of an uploaded list: the columns the ONE resolver proposes (or the user's override)
    for `crop_yield` and `commodity`, read into each feature (`_ef_yield`, `_ef_commodity`). A list that opted in
    must have a yield column: without one nothing could ever be computed, so it is refused by name."""
    from app.ingest import ef_inputs
    from app.ingest.validators import resolve_field_map

    overrides = coerce_field_map(field_map) or {}
    header = attr_header(feats)
    ing = cfg.ingest
    resolved, _notes = resolve_field_map(
        header, ing.csv_lat_column, ing.csv_lon_column, ing.csv_wkt_column,
        synonyms=getattr(ing, "fuzzy_field_synonyms", None) or None, overrides=overrides or None,
        fuzzy=bool(ing.validation_fuzzy_field_map), ef_latest_year=cfg.analysis.loss_year_max)
    # The yield follows the inspect resolution as the commodity does: unmapped (fuzzy off, no override) maps no column.
    columns = ef_inputs.yield_columns(header if resolved["crop_yield"]["column"] else [], cfg.analysis.loss_year_max,
                                      overrides.get("crop_yield"))
    if not columns["by_year"]:
        raise CSVMissingColumnsError(
            "emissions factors need a yield column (yield or yield_YYYY for a supported year); got "
            f"{sorted(header)}",
            detail={"columns": sorted(header), "target": "crop_yield"},
        )
    ef_inputs.attach_ef_inputs(feats, columns, resolved["commodity"]["column"], list_commodity)


def _analyse_to_run_db(
    path: str,
    cfg: AppConfig,
    *,
    list_id: str,
    list_name: str,
    datasets,
    window: dict,
    commodity: str | None = None,
    progress_cb=None,
    ef_progress_cb=None,
    on_feats=None,
    should_halt=None,
    sizing=None,
    field_map=None,
    source_crs=None,
    geometry_source=None,
    feats=None,
    run_started_at=None,
    analyses_ef: bool = False,
    ef_only: bool = False,
    list_check: dict | None = None,
):
    """Validate/process and persist run-shaped rows to an ephemeral run DB.

    `ef_only` (adding emissions factors to an existing list; `feats` required, `analyses_ef` true): the
    post2020/alerts pass is skipped and only the ef pass runs, so the run carries ef rows and no post2020/alerts rows.

    `analyses_ef`: the list opted in to the emissions-factor analysis. The yields and commodity are read from the
    uploaded rows (a rerun's `feats` already carry the stored ones) and the ef rows are written with the others.

    `feats` given (a rerun: the locations of an existing list, already validated when that list was made)
    -> the file gates are skipped and the same processing/persistence path runs on them. The S3 measurement of the
    meter in force (app/core/s3meter.py) is written into the run DB with the rows.
    `run_started_at` is the instant the caller accepted this run; `finished` is read from `run_clock()`
    the moment `process_features` returns (the last location reached a terminal state). Both are stored naive UTC
    in the run record, from which the commit reads its list timestamps."""
    from ulid import ULID
    from app.core import s3meter
    from app.core.engine import process_features
    from app.core.datasets import dataset_versions
    from app.results import store
    from app.results.bridge import utc_naive

    # The dataset vintage is captured first (the caller opened the stores just before): recorded after
    # processing, a version/profile switch made mid-run would be recorded as what this run read.
    if ef_only:
        from app.core.datasets import ef_only_keys
        ef_keys = tuple(ef_only_keys())
        if list_check is not None:
            run_dataset_versions = dataset_versions(cfg, ef=True, keys=ef_keys, list_check=list_check)
        else:
            run_dataset_versions = dataset_versions(cfg, ef=True, keys=ef_keys)
    elif list_check is not None:
        run_dataset_versions = dataset_versions(cfg, ef=bool(analyses_ef), list_check=list_check)
    else:
        run_dataset_versions = dataset_versions(cfg, ef=bool(analyses_ef))
    if feats is None:
        feats = validate_and_read(path, cfg, sizing, field_map, source_crs, geometry_source)
        if analyses_ef:
            _attach_ef_inputs(feats, cfg, field_map, commodity)
    if on_feats is not None:
        on_feats(feats)

    years = loss_years(cfg.analysis)
    run_id = str(ULID())
    display_db = cfg.output.duckdb_path
    run_db = f"{display_db}.{run_id}.run.duckdb"

    started = utc_naive(run_started_at) if run_started_at is not None else utc_naive(datetime.now(timezone.utc))
    pf_kwargs = {}
    if progress_cb is not None:
        pf_kwargs["progress_cb"] = progress_cb
    if should_halt is not None:
        pf_kwargs["should_halt"] = should_halt

    ef_datasets = None
    if analyses_ef:
        from app.core.datasets import open_ef_datasets
        ef_datasets = open_ef_datasets(cfg)      # before the billed post2020/alerts pass: a missing layer fails fast

    if ef_only:
        post_rows, alert_rows, alert_bins = [], [], []
    else:
        post_rows, alert_rows, alert_bins = process_features(
            feats,
            datasets,
            cfg,
            window,
            **pf_kwargs,
        )
    ef_rows = ef_bins = None
    if analyses_ef:
        from app.core.engine import process_features_ef
        if ef_progress_cb is not None:
            ef_progress_cb(0, len(feats))            # unthrottled start write: the EF row turns "running" at 0/N
        ef_rows, ef_bins = process_features_ef(
            feats, datasets, ef_datasets, cfg,
            **({"should_halt": should_halt} if should_halt is not None else {}),
            **({"progress_cb": ef_progress_cb} if ef_progress_cb is not None else {}))
    finished = utc_naive(run_clock())
    ok = sum(1 for r in post_rows if r.status == "ok")
    err = sum(1 for r in post_rows if r.status == "error")

    con = store.init_db(run_db, years)
    try:
        store.insert_run(con, run_id, path, started, finished, ok, err, run_dataset_versions)
        if not ef_only:
            store.insert_post2020(con, run_id, post_rows, years)
            store.insert_alerts(con, run_id, alert_rows)
            store.insert_alert_bins(con, run_id, alert_bins)
        if analyses_ef:
            store.insert_ef(con, run_id, ef_rows)
            store.insert_ef_loss_year_bins(con, run_id, ef_bins)
            store.insert_ef_yield(con, run_id, feats)
        s3meter.write_run(con, run_id, s3meter.active(), cfg.datasets.cost_model)
    finally:
        con.close()

    return run_id, run_db, feats, post_rows, alert_rows, started, finished


def _processed_count(run_db: str, run_id: str, post_rows, analyses_ef: bool) -> int:
    """Locations processed in this run. For a list with ef a location counts only when its post2020 row AND its ef row
    exist (a run halted in the ef pass is partial, never COMPLETE); otherwise the post2020 rows, as before."""
    if not analyses_ef:
        return len(post_rows)
    from app.results import dbconnect

    con = dbconnect.connect(run_db, read_only=True, retry_s=0.0)
    try:
        have_ef = {int(r[0]) for r in con.execute(
            "SELECT location_id FROM run_ef_results WHERE run_id = ?", [run_id]).fetchall()}
    finally:
        con.close()
    return sum(1 for r in post_rows if int(r.location_id) in have_ef)


def ingest_and_register(
    path: str,
    cfg: AppConfig,
    *,
    list_id: str,
    list_name: str,
    datasets,
    window: dict,
    commodity: str | None = None,
    sizing=None,
    field_map=None,
    source_crs=None,
    geometry_source=None,
    analyses_ef: bool = False,
) -> "RunManifest":
    """End-to-end headless path (synchronous)."""
    from app.core.models import RunManifest

    # The synchronous request enters the run path here: this instant is the list's run_started_at.
    run_started_at = run_clock()
    run_id, run_db, _feats, post_rows, _alert_rows, started, finished = _analyse_to_run_db(
        path,
        cfg,
        list_id=list_id,
        list_name=list_name,
        datasets=datasets,
        window=window,
        commodity=commodity,
        sizing=sizing,
        field_map=field_map,
        source_crs=source_crs,
        geometry_source=geometry_source,
        run_started_at=run_started_at,
        analyses_ef=analyses_ef,
    )
    _commit_run_db_to_list(
        cfg,
        run_id=run_id,
        run_db=run_db,
        list_id=list_id,
        list_name=list_name,
        window=window,
        commodity=commodity,
        analyses_ef=analyses_ef,
    )
    ok = sum(1 for r in post_rows if r.status == "ok")
    err = sum(1 for r in post_rows if r.status == "error")
    return RunManifest(
        run_id=run_id,
        input_file=path,
        started=started,
        finished=finished,
        locations_ok=ok,
        locations_error=err,
    )


def run_uploaded_list(
    tmp_path: str,
    cfg: AppConfig,
    list_id: str,
    name: str,
    commodity: str | None = None,
    sizing=None,
) -> RunManifest:
    """Synchronous blocking section: open datasets → resolve window → contract.
    Runs in a threadpool worker (called via run_in_threadpool). Raises IngestError
    (caught + mapped by the endpoint) or HTTPException(503) if datasets are down."""
    from fastapi import HTTPException
    from app.core.datasets import open_datasets, read_dataset_meta
    from app.config import resolve_alerts_window

    # Everything this run reads from S3 (the opens included) is measured into its run record.
    from app.core import s3meter

    with s3meter.metering(list_id, "analysis"):
        manifest = _run_uploaded_list_measured(tmp_path, cfg, list_id, name, commodity, sizing,
                                               open_datasets, read_dataset_meta, ingest_and_register)
    return manifest


def run_upload_job(
    tmp_path: str,
    cfg: AppConfig,
    *,
    job_id: str,
    list_id: str,
    list_name: str,
    commodity: str | None = None,
    field_map=None,
    list_check: dict | None = None,
) -> None:
    from fastapi import HTTPException
    from app.core.secretstore import CredentialSourceBlocked
    from app.core.gridcells import SourceCrsRefused
    from app.core.datasets import (
        DatasetsMissing,
        open_datasets as open_datasets_fn,
        read_dataset_meta as read_dataset_meta_fn,
    )
    import app.ingest.jobstore as jobstore

    # The worker enters the run path here: this instant is the list's run_started_at, carried in the run
    # record until the commit (which may be a later, separate request) reads it back.
    run_started_at = run_clock()

    # The worker re-reads the file in a background thread, so sizing must come from the
    # persisted job row, never from request scope; otherwise the preview and the committed
    # list can disagree.
    _job0 = jobstore.get_job(cfg, job_id)
    sizing = _coerce_sizing(getattr(_job0, "sizing_json", None))
    # Same for the declared source CRS: it comes from the persisted job row.
    source_crs = getattr(_job0, "source_crs", None)
    # Same for an explicit geometry source selection.
    geometry_source = getattr(_job0, "geometry_source", None)
    # Same for the emissions-factor opt-in: the commit may be a later, separate request that has only the row.
    analyses_ef = bool(getattr(_job0, "analyses_ef", False))
    # The field map is the same kind of request-scope state as sizing: a dispatch that
    # did not carry it would silently re-map automatically and commit values the user
    # never chose. The persisted row wins when present.
    field_map = coerce_field_map(getattr(_job0, "field_map_json", None)) or field_map

    au = cfg.ingest.async_upload
    _open = open_datasets_fn
    _meta_fn = read_dataset_meta_fn

    last = [0.0]

    def _cb(done: int, total: int) -> None:
        now = time.monotonic() * 1000
        if au.progress_flush_ms == 0 or now - last[0] >= au.progress_flush_ms or done == total:
            last[0] = now
            jobstore.set_progress(cfg, job_id, records_processed=done, records_total=total)

    ef_last = [0.0]

    def _ef_cb(done: int, total: int) -> None:
        now = time.monotonic() * 1000
        if au.progress_flush_ms == 0 or now - ef_last[0] >= au.progress_flush_ms or done in (0, total):
            ef_last[0] = now
            jobstore.set_progress(cfg, job_id, ef_processed=done, ef_total=total)

    def _on_feats(feats: list[Feature]) -> None:
        # Persist records_total as soon as the parsed feature set is known.
        jobstore.claim_forward(
            cfg,
            job_id,
            expect=("parsing", "awaiting_window"),
            to="analysing",
            records_total=len(feats),
        )

    halt_last = [0.0]

    def _should_halt() -> bool:
        now = time.monotonic() * 1000
        if au.progress_flush_ms > 0 and now - halt_last[0] < au.progress_flush_ms:
            return False
        halt_last[0] = now
        try:
            j = jobstore.get_job(cfg, job_id)
            return bool(j and j.state in ("discarding", "partial_committing"))
        except Exception:  # noqa: BLE001
            return False

    from app.core import s3meter

    sem = _job_semaphore(au.max_concurrent_jobs)
    # Everything this job reads from S3 (the opens included) is measured into its run record.
    with sem, s3meter.metering(list_id, "analysis"):
        try:
            if not jobstore.claim_forward(cfg, job_id, expect=("queued",), to="parsing"):
                _reconcile_preempted(cfg, job_id, tmp_path)
                return

            datasets = _open(cfg)
            try:
                _accepts_cfg = "cfg" in inspect.signature(_meta_fn).parameters
            except (TypeError, ValueError):
                _accepts_cfg = False
            meta = _meta_fn(datasets, cfg=cfg) if _accepts_cfg else _meta_fn(datasets)
            window = resolve_alerts_window(
                cfg.analysis,
                meta.get("derived_floor"),
                meta.get("derived_stamp"),
            )
            if not jobstore.claim_forward(
                cfg,
                job_id,
                expect=("parsing",),
                to="awaiting_window",
                window_json=json.dumps(window),
            ):
                if _reconcile_preempted(cfg, job_id, tmp_path):
                    return

            run_id, run_db, feats, post_rows, _alert_rows, _started, _finished = _analyse_to_run_db(
                tmp_path,
                cfg,
                list_id=list_id,
                list_name=list_name,
                datasets=datasets,
                window=window,
                commodity=commodity,
                progress_cb=_cb,
                ef_progress_cb=_ef_cb if analyses_ef else None,
                on_feats=_on_feats,
                should_halt=_should_halt,
                sizing=sizing,
                field_map=field_map,
                source_crs=source_crs,
                geometry_source=geometry_source,
                run_started_at=run_started_at,
                analyses_ef=analyses_ef,
                list_check=list_check,
            )
            # Persist run handles without changing state (state=None => fields-only write).
            jobstore.set_state(cfg, job_id, None, run_id=run_id, run_db_path=run_db)
            _safe_remove(tmp_path)

            ok = sum(1 for r in post_rows if r.status == "ok")
            err = sum(1 for r in post_rows if r.status == "error")
            n = _processed_count(run_db, run_id, post_rows, analyses_ef)
            _apply_data_quality(feats, cfg)
            records = _build_record_report(feats, post_rows)
            jobstore.write_records(cfg, job_id, records)

            if jobstore.claim_awaiting_commit(
                cfg,
                job_id,
                records_total=len(feats),
                records_processed=n,
                locations_ok=ok,
                locations_error=err,
            ):
                return

            ctl = getattr(jobstore.get_job(cfg, job_id), "state", None)
            if ctl == "partial_committing":
                st = "INCOMPLETE" if n < len(feats) else "COMPLETE"
                _commit_run_db_to_list(
                    cfg,
                    run_id=run_id,
                    run_db=run_db,
                    list_id=list_id,
                    list_name=list_name,
                    window=window,
                    commodity=commodity,
                    status=st,
                    computed=n,
                    total=len(feats),
                    analyses_ef=analyses_ef,
                )
                jobstore.set_state(
                    cfg,
                    job_id,
                    "done",
                    list_status=st,
                    records_total=len(feats),
                    records_processed=n,
                    locations_ok=ok,
                    locations_error=err,
                )
            elif ctl == "discarding":
                jobstore.finalize_discard(cfg, job_id)
        except IngestError as e:
            jobstore.set_error(cfg, job_id, error_code=e.code, message=str(e), detail=getattr(e, "detail", {}))
            jobstore.cleanup_job_artifacts(cfg, jobstore.get_job(cfg, job_id))
        except HTTPException as e:
            jobstore.set_error(
                cfg,
                job_id,
                error_code="DATASETS_UNAVAILABLE",
                message="Datasets are temporarily unavailable.",
                detail={"http_status": e.status_code},
            )
            jobstore.cleanup_job_artifacts(cfg, jobstore.get_job(cfg, job_id))
        except CredentialSourceBlocked as e:
            _LOG.warning("upload job %s: storage credential could not be read (token=%s)", job_id, e.token)
            jobstore.set_error(
                cfg,
                job_id,
                error_code="DATASETS_UNAVAILABLE",
                message="Datasets are temporarily unavailable: the storage credential could not be read.",
                detail={"credential_token": e.token},
            )
            jobstore.cleanup_job_artifacts(cfg, jobstore.get_job(cfg, job_id))
        except DatasetsMissing as e:
            _LOG.error("upload job %s: %s", job_id, e)
            jobstore.set_error(
                cfg,
                job_id,
                error_code="DATASETS_MISSING",
                message="Analysis datasets were not found. Set the dataset location in Settings, then try again.",
                detail={"dataset": e.dataset},
            )
            jobstore.cleanup_job_artifacts(cfg, jobstore.get_job(cfg, job_id))
        except SourceCrsRefused as e:
            from app.results.queries import with_error_number

            if e.reason == "area":
                error_code_value = "SOURCE_AREA_CRS"
                fix = "re-export this area dataset in EPSG:4326, then try again."
            else:
                error_code_value = "SOURCE_CRS_UNREADABLE"
                fix = "fix the CRS declaration or re-export this dataset in EPSG:4326, then try again."
            _LOG.error(
                "upload job %s: dataset %s at %s declares CRS %s (%s)",
                job_id, e.dataset, e.uri, e.declared_crs, e.reason,
            )
            jobstore.set_error(
                cfg,
                job_id,
                error_code=error_code_value,
                message=with_error_number(error_code_value, f"{e.dataset} declares {e.declared_crs}: {fix}"),
                detail={"dataset": e.dataset, "declared_crs": e.declared_crs},
            )
            jobstore.cleanup_job_artifacts(cfg, jobstore.get_job(cfg, job_id))
        except Exception:  # noqa: BLE001
            _LOG.exception("upload job %s failed", job_id)
            jobstore.set_error(
                cfg,
                job_id,
                error_code="INTERNAL",
                message="An unexpected error occurred during analysis.",
                detail={},
            )
            jobstore.cleanup_job_artifacts(cfg, jobstore.get_job(cfg, job_id))


def _carry_viz_tags_best_effort(cfg: AppConfig, *, origin_list_id: str, target_list_id: str) -> int:
    """Best-effort carry: the commit or swap it follows has already succeeded.

    A carry failure (a DB/connect error, a `VizStatusSchemaUnavailable` from the requeue heal, a `ValueError`)
    must never reach `run_rerun_job`'s generic `except Exception`: that would mark the job INTERNAL and, for a
    COPY, delete the list that was just committed. Log and continue instead, so the run stays done and
    `_apply_annotations` still runs.
    """
    try:
        return _carry_viz_tags(cfg, origin_list_id=origin_list_id, target_list_id=target_list_id)
    except Exception:  # noqa: BLE001
        _LOG.exception("viz tag carry failed for list %s (origin %s); the committed run is left as it is",
                       target_list_id, origin_list_id)
        return 0


def _carry_viz_tags(cfg: AppConfig, *, origin_list_id: str, target_list_id: str) -> int:
    """The origin's carried tags become Requested on the target list.

    Read at the copy's commit (or the in-place swap): `viz_status.carried_tags` names the origin's rows that
    claim work, and each one is re-queued under the SAME `location_id` (the copy keeps the origin's ids). An id
    with no row in the target list is SKIPPED — a carried id never invents a Location (the `present_in` selector
    is the same one `rerun.preview` counts, so the dialog's number is the number of rows tagged).

    Returns the number of carried rows left Requested on the target. One connection, under the display commit
    lock, so the carry lands as one step beside the commit it belongs to.
    """
    from app.core import viz_status
    from app.results import dbconnect

    with _DISPLAY_COMMIT_LOCK:
        con = dbconnect.connect(cfg.output.duckdb_path, retry_s=cfg.output.connect_retry_s)
        try:
            carried = viz_status.carried_tags(con, origin_list_id, present_in=target_list_id)
            for loc_id in carried:
                # The origin row may be in any carrying state. A fresh target row is inserted Idle by
                # the copy commit and then moved; an existing target row (the in-place swap) is moved from its
                # own state. An already-Requested row needs no move.
                viz_status.requeue(
                    con,
                    target_list_id,
                    loc_id,
                    sources=(viz_status.PROCESSING, viz_status.COMPLETE, viz_status.FAILED, viz_status.IDLE),
                )
            return len(carried)
        finally:
            con.close()



# Imported last: these modules take names defined above (see their module docstrings).
from app.ingest.contract_inspect import (  # noqa: E402  # re-export
    intrinsic_field_map_proposal,
    preview_and_report,
    propose_field_map_for_file,
)
from app.ingest.contract_rerun import _RerunPreempted, run_rerun_job  # noqa: E402  # re-export
