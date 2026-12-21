# SPDX-License-Identifier: Apache-2.0

"""Typed ingest errors, record/preview dataclasses and small shared helpers."""
from __future__ import annotations
import contextlib
import json
from dataclasses import dataclass
from typing import Literal

from app.ingest.reader import Feature


class IngestError(Exception):
    code: str = "INGEST_ERROR"
    http_status: int = 400
    def __init__(self, message: str, *, detail: dict | None = None):
        super().__init__(message)
        self.detail = detail or {}

class UnsupportedFormatError(IngestError):
    code = "UNSUPPORTED_FORMAT"; http_status = 415
class FileTooLargeError(IngestError):
    code = "FILE_TOO_LARGE"; http_status = 413        # 413 class
class XlsxTooWideError(FileTooLargeError):
    code = "XLSX_TOO_WIDE"; http_status = 413
class TooManyLocationsError(IngestError):
    code = "TOO_MANY_LOCATIONS"; http_status = 413    # 413 sibling
class EmptyListError(IngestError):
    code = "EMPTY_LIST"; http_status = 422
class CorruptArchiveError(IngestError):
    code = "CORRUPT_ARCHIVE"; http_status = 422
class CSVMissingColumnsError(IngestError):
    code = "CSV_MISSING_COLUMNS"; http_status = 422
class NoValidGeometryError(IngestError):
    code = "NO_VALID_GEOMETRY"; http_status = 422
class GeometrySourceAmbiguousError(IngestError):
    code = "GEOMETRY_SOURCE_AMBIGUOUS"; http_status = 422
class MalformedKMLError(IngestError):
    code = "MALFORMED_KML"; http_status = 422
class YieldImportUnreadableError(IngestError):
    code = "YIELD_IMPORT_UNREADABLE"; http_status = 422
class FieldMapInvalidError(IngestError):
    # An override names a column absent from the header, or an unknown
    # target. detail.columns lists the real headers so the UI can re-offer the choice.
    code = "FIELD_MAP_INVALID"; http_status = 422


@contextlib.contextmanager
def _typed_parse_errors(path: str):
    """Map low-level parse failures onto the typed ingest taxonomy.

    Clause order is load-bearing: existing typed IngestError subclasses MUST pass
    through first, preserving status/code semantics.
    """
    try:
        yield
    except IngestError:
        raise
    except FileNotFoundError:
        raise CorruptArchiveError("no readable layer in the uploaded file")
    except Exception as e:
        raise CorruptArchiveError(
            f"cannot read the uploaded file: {type(e).__name__}")


def coerce_field_map(raw) -> dict[str, str] | None:
    """The shared override entry point: the preview and commit paths both use this
    helper, never a private copy.

    Accepts the raw `field_map_json` form value (JSON object string) or an already
    decoded mapping, and returns `{target: exact_header}` or None. Shape violations
    raise FieldMapInvalidError; COLUMN existence is checked later by the resolver,
    which is the only component that has seen the header.
    """
    if raw is None or raw == "":
        return None

    value = raw
    if isinstance(raw, (str, bytes)):
        try:
            value = json.loads(raw)
        except (ValueError, TypeError) as exc:
            raise FieldMapInvalidError(
                "field_map_json is not valid JSON", detail={"columns": []}
            ) from exc

    if not isinstance(value, dict):
        raise FieldMapInvalidError(
            "field_map_json must be a JSON object of {target: column}",
            detail={"columns": []},
        )

    from app.ingest.validators import OVERRIDABLE_TARGETS

    out: dict[str, str] = {}
    for target, column in value.items():
        if column is None or column == "":
            continue
        if target not in OVERRIDABLE_TARGETS or not isinstance(column, str):
            raise FieldMapInvalidError(
                f"invalid field-map entry {target!r}",
                detail={
                    "target": target,
                    "column": column if isinstance(column, str) else None,
                    "targets": list(OVERRIDABLE_TARGETS),
                    "columns": [],
                },
            )
        out[target] = column
    return out or None


# --- AOI geometry-production taxonomy (Gate 4.5) ---------------------
class PointSizeRequiredError(IngestError):
    code = "POINT_SIZE_REQUIRED"; http_status = 422    # all-point file, no sizing supplied
class SizeUnitRequiredError(IngestError):
    code = "SIZE_UNIT_REQUIRED"; http_status = 422     # a value with no unit — NEVER defaulted
class SizeColumnNotFoundError(IngestError):
    code = "SIZE_COLUMN_NOT_FOUND"; http_status = 422  # detail.columns lists the real headers
class SizeValueInvalidError(IngestError):
    code = "SIZE_VALUE_INVALID"; http_status = 422     # non-numeric / <= 0 / above the cap

# --- Source-CRS declaration taxonomy (Gate 4.4) --------------------
class SourceCRSRequiredError(IngestError):
    code = "SOURCE_CRS_REQUIRED"; http_status = 422   # not angular, and nothing declared a CRS
class SourceCRSInvalidError(IngestError):
    code = "SOURCE_CRS_INVALID"; http_status = 422    # declared CRS unparseable or not allow-listed
class ShapefilePrjMissingError(IngestError):
    code = "SHAPEFILE_PRJ_MISSING"; http_status = 422  # zipped shapefile has no .prj and no stated CRS


GEOMETRY_SOURCE_CHOICES: tuple[str, ...] = ("point", "wkt")


def validate_geometry_source(geometry_source) -> str | None:
    """Shared declaration gate for an explicit geometry source selection."""
    if geometry_source is None:
        return None
    declared = str(geometry_source).strip()
    if not declared:
        return None
    if declared not in GEOMETRY_SOURCE_CHOICES:
        raise FieldMapInvalidError(
            f"unsupported geometry source {declared!r}",
            detail={
                "geometry_source": declared,
                "choices": list(GEOMETRY_SOURCE_CHOICES),
                "columns": [],
            },
        )
    return declared


@dataclass
class RecordStatus:
    load_order: int
    name: str
    status: Literal["ok", "error"]
    error_code: str | None = None
    error_codes: list[str] | None = None
    explanation: str | None = None
    warnings: list[dict] | None = None


@dataclass
class UploadPreview:
    rows_in_file: int
    rows_parsed: int
    rows_dropped_pre_parse: int
    records: list[RecordStatus]
    locations_ok: int
    locations_error: int


def attr_header(feats: list[Feature]) -> list[str]:
    """Union attribute keys across ALL features, preserving first-seen order."""
    header: list[str] = []
    seen: set[str] = set()
    for feat in feats:
        for key in feat.attrs:
            if key.startswith("_") or key in seen:
                continue
            seen.add(key)
            header.append(key)
    return header
