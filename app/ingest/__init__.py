# SPDX-License-Identifier: Apache-2.0

"""app.ingest — the location-list ingest contract.

Accepts shapefile-zip / GeoJSON / CSV / XLSX / KML, validates fail-loud against a typed
error taxonomy, normalizes to a Feature list and registers it through public seams.
See contract.py."""
from app.ingest import ef_inputs  # noqa: F401  (the emissions-factor input rules, shared with the API's yield bounds)
from app.ingest.reader import Feature, RowCounts, read_features, read_csv_features, read_xlsx_features
from app.ingest.contract import (
    validate_and_read,
    ingest_and_register,
    run_uploaded_list,
    run_upload_job,
    commit_upload_job,
    reset_async_state,
    preview_and_report,
    RecordStatus,
    UploadPreview,
    _validate_file_gates,
    _validate_feature_gates,
    IngestError,
    UnsupportedFormatError,
    FileTooLargeError,
    XlsxTooWideError,
    TooManyLocationsError,
    EmptyListError,
    CorruptArchiveError,
    CSVMissingColumnsError,
    NoValidGeometryError,
    GeometrySourceAmbiguousError,
    MalformedKMLError,
    # manual field map
    FieldMapInvalidError,
    coerce_field_map,
    propose_field_map_for_file,
    # AOI geometry production (point size, buffer)
    PointSizeRequiredError,
    SizeUnitRequiredError,
    SizeColumnNotFoundError,
    SizeValueInvalidError,
    _apply_geometry_build,
    validate_sizing_spec,
    # source-CRS declaration and validation
    ShapefilePrjMissingError,
    SourceCRSRequiredError,
    SourceCRSInvalidError,
    validate_source_crs,
    validate_geometry_source,
    _validate_source_crs_gate,
)
from app.ingest.geometry_build import SizingSpec, derive_readback
from app.ingest.readers import supported_extensions
# "Run again with current data" rides the same job path; the router reaches it through this module
# (its app.core reads are function-local, so importing it adds nothing to this module's import closure).
from app.ingest import rerun
from app.ingest import yield_import  # noqa: F401  (the yield CSV reader of an existing list)


def ef_lookback_ceiling(cfg) -> int | None:
    """The filtered-TCL-year encoding ceiling when that source is configured, else None (function-local core reads)."""
    from app.core import datasets, sourceconfig

    if not sourceconfig.is_configured(cfg, "filtered_tcl_year"):
        return None
    return int(datasets._ENCODING_CEILING[("filtered_tcl_zarr", "band_data")])


def wri_key_missing(cfg):
    """The WRI-online dataset lacking an AWS key, else None (function-local core reads)."""
    from app.core import sourceconfig

    return sourceconfig.wri_key_missing(cfg)


def _jobstore():
    from app.ingest import jobstore as _m

    return _m


def jobstore_path(cfg):
    return _jobstore().jobstore_path(cfg)


def init_jobstore(cfg):
    return _jobstore().init_jobstore(cfg)


def count_inflight(cfg):
    return _jobstore().count_inflight(cfg)


def active_job_for_list(cfg, list_id):
    return _jobstore().active_job_for_list(cfg, list_id)


def inflight_by_list(cfg):
    return _jobstore().inflight_by_list(cfg)


def create_job(cfg, **kwargs):
    return _jobstore().create_job(cfg, **kwargs)


def delete_job(cfg, job_id):
    return _jobstore().delete_job(cfg, job_id)


def get_job(cfg, job_id):
    return _jobstore().get_job(cfg, job_id)


def set_state(cfg, job_id, state, **fields):
    return _jobstore().set_state(cfg, job_id, state, **fields)


def set_progress(cfg, job_id, records_processed, records_total):
    return _jobstore().set_progress(cfg, job_id, records_processed, records_total)


def write_records(cfg, job_id, records):
    return _jobstore().write_records(cfg, job_id, records)


def get_records(cfg, job_id):
    return _jobstore().get_records(cfg, job_id)


def set_error(cfg, job_id, **kwargs):
    return _jobstore().set_error(cfg, job_id, **kwargs)


def set_error_fields(cfg, job_id, **kwargs):
    return _jobstore().set_error_fields(cfg, job_id, **kwargs)


def claim_commit(cfg, job_id):
    return _jobstore().claim_commit(cfg, job_id)


def claim_discard(cfg, job_id):
    return _jobstore().claim_discard(cfg, job_id)


def claim_partial_commit(cfg, job_id):
    return _jobstore().claim_partial_commit(cfg, job_id)


def claim_awaiting_commit(cfg, job_id, **fields):
    return _jobstore().claim_awaiting_commit(cfg, job_id, **fields)


def claim_forward(cfg, job_id, **kwargs):
    return _jobstore().claim_forward(cfg, job_id, **kwargs)


def finalize_discard(cfg, job_id):
    return _jobstore().finalize_discard(cfg, job_id)


def sweep_interrupted(cfg):
    return _jobstore().sweep_interrupted(cfg)


def sweep_expired(cfg, ttl_seconds):
    return _jobstore().sweep_expired(cfg, ttl_seconds)


def sweep_orphan_run_dbs(cfg, ttl_seconds):
    return _jobstore().sweep_orphan_run_dbs(cfg, ttl_seconds)


def cleanup_job_artifacts(cfg, job):
    return _jobstore().cleanup_job_artifacts(cfg, job)
