# SPDX-License-Identifier: Apache-2.0

"""app.ingest.reader — location-list reader + CRS sensing.

Reads shapefile/GeoJSON (pyogrio/shapely), senses the CRS, reprojects to EPSG:4326 and normalizes to a
feature list. CSV and XLSX lists (point coordinates or WKT geometry columns) are read by
`read_csv_features` and `read_xlsx_features`. Zip archives are extracted to a temp dir first. Per-feature
geometry validity is deferred to the engine's per-location try/except so one bad geometry never aborts ingest.
"""
from __future__ import annotations

import contextlib
import csv
import json
import math
import os
import shutil
import tempfile
import zipfile
from dataclasses import dataclass, field
from datetime import date, datetime, time
from decimal import Decimal
from typing import Any, Iterable, Iterator

import pyogrio
import pyproj
import shapely
from shapely.geometry import mapping, shape
from shapely.ops import transform

TARGET_CRS = pyproj.CRS("EPSG:4326")


def _crs_guard_context(crs_guard, path: str):
    """The ingest config and format carried by the contract's CRS guard, with safe defaults
    for direct reader callers (CLI/tests)."""
    ingest_cfg = getattr(crs_guard, "ingest_cfg", None)
    fmt = getattr(crs_guard, "format", None)
    if ingest_cfg is None or fmt is None:
        from app.config_ingest import IngestConfig

        if ingest_cfg is None:
            ingest_cfg = IngestConfig()
        if fmt is None:
            low = str(path).lower()
            if low.endswith((".geojson", ".json")):
                fmt = "geojson"
            elif low.endswith(".zip"):
                fmt = "shapefile"
            else:
                fmt = "shapefile"
    return ingest_cfg, fmt


def _check_area_of_use(
    geoms: list[dict],
    src_crs: pyproj.CRS,
    crs_label: str,
    fmt: str,
    ingest_cfg,
    *,
    detail_key: str,
) -> None:
    """Refuse features whose transformed bounds fall outside pyproj's area of use for their CRS.

    The area is widened on each side by `ingest.crs_area_margin_deg`. A CRS with no
    area of use is not checked. An area crossing the antimeridian (west > east) is
    treated as [west, 180] U [-180, east].
    """
    from app.ingest.contract_types import SourceCRSInvalidError

    if not getattr(ingest_cfg, "source_crs_enabled", True):
        return
    try:
        if src_crs.equals(TARGET_CRS) or src_crs.to_authority() == ("OGC", "CRS84"):
            return
    except Exception:  # noqa: BLE001 — unparseable CRS already handled by the caller
        return

    aou = src_crs.area_of_use
    if aou is None:
        # Pyproj exposes no area of use for this CRS; there is no region to check against.
        return

    west, south, east, north = (
        float(aou.west),
        float(aou.south),
        float(aou.east),
        float(aou.north),
    )
    margin = float(getattr(ingest_cfg, "crs_area_margin_deg", 2.0))
    min_lat = south - margin
    max_lat = north + margin

    def _inside(bounds: tuple[float, float, float, float]) -> bool:
        minx, miny, maxx, maxy = bounds
        if miny < min_lat or maxy > max_lat:
            return False
        if west <= east:
            return minx >= west - margin and maxx <= east + margin
        widened_west = west - margin
        widened_east = east + margin
        if widened_west <= widened_east:
            return True
        return minx >= widened_west or maxx <= widened_east

    locations = 0
    for geom in geoms:
        if not geom:
            continue
        try:
            bounds = shape(geom).bounds
        except Exception:  # noqa: BLE001 — invalid geometry is reported per-location later
            continue
        if not _inside(bounds):
            locations += 1

    if locations:
        choices = list(getattr(ingest_cfg, "source_crs_choices", []))
        raise SourceCRSInvalidError(
            f"with {crs_label}, these locations fall outside the area {crs_label} is defined for",
            detail={
                detail_key: crs_label,
                "area": [west, south, east, north],
                "locations": locations,
                "format": fmt,
                "choices": choices,
            },
        )


def source_crs_transform(source_crs: str | None):
    """None (no transform needed) or a pyproj transform callable into
    EPSG:4326. always_xy=True, matching the vector-file path at read_features below — inputs
    are (x, y)/(lon, lat) in that order, which is exactly what _csv_row_geometry builds.

    A 4326-equivalent declaration (including OGC:CRS84 under always_xy) returns None, so
    declaring the CRS a file already uses is a true no-op. An unparseable CRS raises
    (pyproj CRSError/ValueError); the caller maps it onto the ingest taxonomy.
    """
    if not source_crs:
        return None
    src = pyproj.CRS(source_crs)
    if src.equals(TARGET_CRS) or src.to_authority() == ("OGC", "CRS84"):
        return None
    return pyproj.Transformer.from_crs(src, TARGET_CRS, always_xy=True).transform


@dataclass
class Feature:
    location_id: int          # 1..N, stable load order
    name: str
    geometry: dict | None     # GeoJSON geometry mapping, EPSG:4326
    attrs: dict[str, Any] = field(default_factory=dict)


@dataclass
class RowCounts:
    """Raw-vs-parsed reconciliation for one upload."""

    rows_in_file: int
    rows_parsed: int

    @property
    def rows_dropped_pre_parse(self) -> int:
        return max(0, self.rows_in_file - self.rows_parsed)


# A zipped shapefile is a handful of sidecar files; an archive with more members than this is refused.
MAX_ZIP_MEMBERS = 256


def _resolve_shapefile(path: str) -> tuple[str, str | None]:
    """If path is a .zip, extract to a temp dir and return (path_to_.shp, tempdir).
    Otherwise return (path, None). Caller cleans up tempdir when not None; on any failure here the
    temp dir is removed before the error propagates."""
    if not str(path).lower().endswith(".zip"):
        return str(path), None
    tmp = tempfile.mkdtemp(prefix="luc_shp_")
    try:
        with zipfile.ZipFile(path) as z:
            members = z.infolist()
            if len(members) > MAX_ZIP_MEMBERS:
                from app.ingest.contract_types import FileTooLargeError

                raise FileTooLargeError(
                    f"zip archive has {len(members)} members; at most {MAX_ZIP_MEMBERS} are read",
                    detail={"members": len(members), "cap": MAX_ZIP_MEMBERS},
                )
            # Members whose path would land outside the temp dir (`../x`, absolute paths) are skipped.
            # Python 3.12 extractall already sanitizes names; this check does not depend on it.
            safe_members = []
            abs_tmp = os.path.abspath(tmp)
            for m in members:
                target_path = os.path.abspath(os.path.join(abs_tmp, m.filename))
                if os.path.commonpath([abs_tmp, target_path]) == abs_tmp:
                    safe_members.append(m)
            z.extractall(tmp, members=safe_members)
        shp = [f for f in os.listdir(tmp) if f.lower().endswith(".shp")]
        if not shp:
            raise FileNotFoundError(f"No .shp found inside {path}")
        return os.path.join(tmp, shp[0]), tmp
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise


def _feature_name(props: dict, fid: Any) -> str:
    """Name resolution: Location_Name | Location_N | fid."""
    return str(props.get("Location_Name") or props.get("Location_N") or fid)


def _geojson_crs_statement(path: str) -> tuple[bool, bool, str | None]:
    """Read a GeoJSON top-level `crs` member directly from the file.

    Returns (present, readable, raw_text). The member is readable only when it is of
    type "name" with a properties.name string that pyproj can resolve; any other present
    member is reported as unreadable with its text (first 200 characters).
    """
    try:
        with open(path, encoding="utf-8-sig") as fh:
            payload = json.load(fh)
    except Exception:  # noqa: BLE001 — malformed JSON is reported by the vector reader
        return False, False, None
    if not isinstance(payload, dict) or "crs" not in payload:
        return False, False, None
    member = payload["crs"]
    text = (
        member
        if isinstance(member, str)
        else json.dumps(member, ensure_ascii=False, default=str)
    )[:200]
    name = None
    if isinstance(member, dict) and member.get("type") == "name":
        props = member.get("properties")
        if isinstance(props, dict):
            candidate = props.get("name")
            if isinstance(candidate, str) and candidate.strip():
                name = candidate
    if name is None:
        return True, False, text
    try:
        pyproj.CRS(name)
    except Exception:  # noqa: BLE001 — unresolvable member name
        return True, False, text
    return True, True, text


def _shapefile_prj_text(shp_path: str) -> str | None:
    """Text of the .prj sidecar next to a shapefile, or None when no .prj is present."""
    directory = os.path.dirname(os.path.abspath(shp_path))
    base = os.path.splitext(os.path.basename(shp_path))[0]
    try:
        entries = os.listdir(directory)
    except OSError:
        return None
    prj_names = [name for name in entries if name.lower().endswith(".prj")]
    if not prj_names:
        return None
    match = next(
        (name for name in prj_names if os.path.splitext(name)[0] == base),
        prj_names[0],
    )
    try:
        with open(os.path.join(directory, match), encoding="utf-8-sig", errors="replace") as fh:
            return fh.read()
    except OSError:
        return None


def _normalize_geometry(geom_mapping: dict, reproject=None) -> tuple[dict | None, str | None]:
    """The ONE geometry pipeline: shapely.shape -> optional reproject -> mapping().
    Returns (GeoJSON dict in EPSG:4326, None) on success, or (None, reason_str) if
    unparseable. Used by BOTH the vector-file reader and the CSV reader so geometry_geojson
    is byte-identical regardless of input format."""
    try:
        geom = shape(geom_mapping)
        if reproject is not None:
            geom = transform(reproject, geom)
        return mapping(geom), None
    except Exception as e:
        return None, str(e)


def _plain(value: Any, declared: str) -> Any:
    """One attribute value as a plain Python value: numpy scalars become int/float/bool/str, and NaN becomes None
    (pyogrio reports a null float, and a null in an integer column, as NaN; fiona gave None). A column the file
    declares as integer stays int even when its nulls made pyogrio return floats."""
    if hasattr(value, "item"):
        value = value.item()
    if isinstance(value, float):
        if math.isnan(value):
            return None
        if declared.startswith(("int", "uint")):
            return int(value)
    return value


def _open_vector(path: str) -> tuple[Any, list[dict]]:
    """(source CRS or None, records) for one vector file, read with pyogrio. Each record is
    {"id": fid as str, "properties": {name: plain value}, "geometry": GeoJSON mapping or None}.
    Dates and datetimes stay ISO strings."""
    meta, fids, geoms, field_data = pyogrio.raw.read(path, return_fids=True, datetime_as_string=True)
    names = list(meta["fields"])
    declared = [str(t) for t in meta["dtypes"]]
    records = []
    for i, wkb in enumerate(geoms):
        records.append({
            "id": str(fids[i]),
            "properties": {name: _plain(field_data[j][i], declared[j]) for j, name in enumerate(names)},
            "geometry": mapping(shapely.from_wkb(wkb)) if wkb is not None else None,
        })
    return meta.get("crs"), records


def read_features(
    path: str,
    *,
    assume_crs: str | None = None,
    crs_guard=None,
) -> list[Feature]:
    """Open a shapefile/GeoJSON/zip, CRS-sense → EPSG:4326, return Feature list.

    A readable, convertible non-4326 file CRS wins: it is used for conversion and any
    `assume_crs` declaration is refused. When the file CRS is absent, 4326-equivalent or
    unreadable/unconvertible, `assume_crs` is applied after `crs_guard` accepts the
    untransformed coordinates. Without a declaration an unreadable/unconvertible file CRS
    raises SOURCE_CRS_REQUIRED instead of escaping as a generic parse failure.

    Raises FileNotFoundError / pyogrio.errors.DataSourceError for unopenable inputs (fatal).
    Individual malformed geometries are NOT raised here; they pass through and fail
    per-location in the engine.
    """
    from app.ingest.contract_types import (
        ShapefilePrjMissingError,
        SourceCRSInvalidError,
        SourceCRSRequiredError,
    )

    src_path, tmpdir = _resolve_shapefile(path)
    ingest_cfg, fmt = _crs_guard_context(crs_guard, path)
    try:
        crs, records = _open_vector(src_path)
        file_crs_text = str(crs)[:200] if crs else None
        file_crs_state = "absent"
        file_transform = None
        src_crs = None
        stated_unreadable = False
        if fmt == "geojson":
            present, readable, text = _geojson_crs_statement(src_path)
            if present and not readable:
                stated_unreadable = True
                # Detail the member itself, not pyogrio's EPSG:4326 fallback.
                file_crs_text = text
        elif fmt == "shapefile" and not crs:
            prj_text = _shapefile_prj_text(src_path)
            if prj_text is not None:
                stated_unreadable = True
                file_crs_text = prj_text[:200]
            elif assume_crs is None:
                raise ShapefilePrjMissingError(
                    "the shapefile has no .prj file, so its map projection is unknown; "
                    "add the .prj file to the zip, or state the source CRS of this file",
                    detail={
                        "missing": ".prj",
                        "format": "shapefile",
                        "choices": list(ingest_cfg.source_crs_choices),
                    },
                )
        if stated_unreadable:
            file_crs_state = "unreadable"
        elif crs:
            try:
                src_crs = pyproj.CRS(crs)
            except Exception:  # noqa: BLE001 — unreadable CRS text
                file_crs_state = "unreadable"
            else:
                try:
                    if src_crs.equals(TARGET_CRS):
                        file_crs_state = "4326"
                    else:
                        if (
                            src_crs.is_projected
                            and getattr(ingest_cfg, "source_crs_enabled", True)
                        ):
                            from app.ingest.validators import detect_source_crs_need

                            raw_geoms = [
                                feat["geometry"] for feat in records if feat["geometry"]
                            ]
                            need = detect_source_crs_need(
                                raw_geoms,
                                threshold=ingest_cfg.crs_projected_magnitude_threshold,
                                hint_min_abs_x=ingest_cfg.crs_hint_min_abs_x,
                            )
                            if need is None:
                                raise SourceCRSInvalidError(
                                    f"the file states {file_crs_text} but its coordinates are latitude/longitude",
                                    detail={
                                        "file_crs": file_crs_text,
                                        "format": fmt,
                                        "choices": list(ingest_cfg.source_crs_choices),
                                    },
                                )
                        file_transform = pyproj.Transformer.from_crs(
                            src_crs, TARGET_CRS, always_xy=True
                        ).transform
                        file_crs_state = "readable_non4326"
                except SourceCRSInvalidError:
                    raise
                except Exception:  # noqa: BLE001 — CRS cannot be converted
                    file_crs_state = "unreadable"

        reproject = None
        if file_crs_state == "readable_non4326":
            if assume_crs is not None:
                raise SourceCRSInvalidError(
                    f"the file declares its own CRS {file_crs_text}",
                    detail={"file_crs": file_crs_text, "source_crs": assume_crs},
                )
            reproject = file_transform
        else:
            if file_crs_state == "unreadable" and assume_crs is None:
                raise SourceCRSRequiredError(
                    f"the file's CRS statement {file_crs_text!r} cannot be read; "
                    "declare the source CRS of this file",
                    detail={"file_crs": file_crs_text},
                )
            if assume_crs is not None:
                declaration_transform = source_crs_transform(assume_crs)
                if declaration_transform is not None:
                    if crs_guard is not None:
                        crs_guard([feat["geometry"] for feat in records if feat["geometry"]])
                    reproject = declaration_transform
        features: list[Feature] = []
        for i, feat in enumerate(records, start=1):
            props = dict(feat["properties"])
            geom_dict, reason = _normalize_geometry(feat["geometry"], reproject)
            if geom_dict is None:
                props["_ingest_error"] = reason
            features.append(Feature(
                location_id=i,
                name=_feature_name(props, feat.get("id", i)),
                geometry=geom_dict,
                attrs=props,
            ))
        transformed_geoms = [feat.geometry for feat in features if feat.geometry]
        if file_crs_state == "readable_non4326":
            _check_area_of_use(
                transformed_geoms,
                src_crs,
                file_crs_text,
                fmt,
                ingest_cfg,
                detail_key="file_crs",
            )
        return features
    finally:
        if tmpdir:
            shutil.rmtree(tmpdir, ignore_errors=True)


def _is_blank_csv_record(row: list[str]) -> bool:
    return len(row) == 0


def _count_csv_data_rows(path: str) -> int:
    """Count LOGICAL non-header CSV rows.

    - quoted embedded newlines remain ONE row,
    - interior blank records are counted,
    - trailing blank records from terminal newlines are ignored.
    """
    with open(path, newline="", encoding="utf-8-sig") as fh:
        rows = list(csv.reader(fh))
    if not rows:
        return 0
    data_rows = rows[1:]  # minus header
    while data_rows and _is_blank_csv_record(data_rows[-1]):
        data_rows.pop()
    return len(data_rows)


def _xlsx_cell_to_str(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return str(value)
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    return str(value)


def _guard_xlsx_row_width(row_width: int, max_columns: int) -> None:
    """Refuse rows wider than the configured bound."""
    if row_width > max_columns:
        from app.ingest.contract import XlsxTooWideError  # lazy: avoid import cycle

        raise XlsxTooWideError(
            f"row width {row_width} exceeds cap {max_columns}",
            detail={"observed": row_width, "cap": max_columns},
        )


@contextlib.contextmanager
def _xlsx_open_guarded(path: str, *, max_columns: int):
    """Open XLSX read-only, reset declared dimensions, and always close."""
    import openpyxl

    wb = None
    try:
        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
        ws = wb.worksheets[0] if wb.worksheets else None
        if ws is not None:
            ws.reset_dimensions()
        yield ws
    finally:
        if wb is not None:
            wb.close()


def _count_xlsx_data_rows(path: str, *, max_columns: int) -> int:
    """Count LOGICAL non-header XLSX rows (interior blanks kept, trailing blanks dropped)."""
    with _xlsx_open_guarded(path, max_columns=max_columns) as ws:
        if ws is None:
            return 0

        rows_seen = 0
        trailing_blank_rows = 0
        for index, raw_row in enumerate(ws.iter_rows(min_row=1, values_only=True)):
            _guard_xlsx_row_width(len(raw_row), max_columns)
            if index == 0:
                continue

            cells = [_xlsx_cell_to_str(v) for v in raw_row]
            rows_seen += 1
            if all(cell == "" for cell in cells):
                trailing_blank_rows += 1
            else:
                trailing_blank_rows = 0

        return max(0, rows_seen - trailing_blank_rows)


@contextlib.contextmanager
def _xlsx_sheet_rows(
    path: str,
    *,
    max_columns: int,
    limit: int | None = None,
    rows_in_file: int | None = None,
) -> Iterator[tuple[list[str], Iterable[dict[str, str]]]]:
    """Return (header, iterable row-dicts) from the first worksheet."""
    with _xlsx_open_guarded(path, max_columns=max_columns) as ws:
        if ws is None:
            yield [], iter(())
            return

        first_row = next(ws.iter_rows(min_row=1, max_row=1, values_only=True), ())
        _guard_xlsx_row_width(len(first_row), max_columns)
        header = [_xlsx_cell_to_str(v).strip() for v in first_row]
        while header and header[-1] == "":
            header.pop()

        header_width = len(header)
        if rows_in_file is None:
            logical_rows: int | None = _count_xlsx_data_rows(path, max_columns=max_columns)
        elif rows_in_file <= 0:
            logical_rows = None
        else:
            logical_rows = rows_in_file

        def _iter_rows() -> Iterable[dict[str, str]]:
            seen_logical = 0
            yielded = 0
            for raw_row in ws.iter_rows(min_row=2, values_only=True):
                _guard_xlsx_row_width(len(raw_row), max_columns)
                if logical_rows is not None and seen_logical >= logical_rows:
                    break

                cells = [_xlsx_cell_to_str(v) for v in raw_row]
                if header_width:
                    if len(cells) < header_width:
                        cells.extend([""] * (header_width - len(cells)))
                    elif len(cells) > header_width:
                        cells = cells[:header_width]
                else:
                    cells = []

                seen_logical += 1
                if all(cell == "" for cell in cells):
                    continue

                row: dict[str, str] = {}
                for i, col in enumerate(header):
                    row[col] = cells[i] if i < len(cells) else ""
                yield row

                yielded += 1
                if limit is not None and yielded >= limit:
                    break

        yield header, _iter_rows()


def _features_from_rows(
    header: list[str],
    rows: Iterable[dict[str, str]],
    ingest_cfg,
    overrides: dict[str, str] | None,
    *,
    reproject,
    rows_in_file: int,
    geometry_source: str | None = None,
    crs_guard=None,
) -> tuple[list[Feature], RowCounts]:
    from app.ingest.contract import CSVMissingColumnsError  # lazy: avoid import cycle

    lat_c0, lon_c0, wkt_c0 = ingest_cfg.csv_lat_column, ingest_cfg.csv_lon_column, ingest_cfg.csv_wkt_column
    overrides = overrides or None
    name_c = None

    from app.ingest.validators import resolve_field_map, resolve_geometry_source

    fuzzy = bool(getattr(ingest_cfg, "validation_fuzzy_field_map", False))
    if fuzzy or overrides or geometry_source:
        syn = getattr(ingest_cfg, "fuzzy_field_synonyms", None) or None
        resolved, field_notes = resolve_field_map(
            header,
            lat_c0,
            lon_c0,
            wkt_c0,
            synonyms=syn,
            overrides=overrides,
            fuzzy=fuzzy,
            name_auto_apply=bool(getattr(ingest_cfg, "field_map_name_auto_apply", False)),
            geometry_source=geometry_source,
        )
    else:
        resolved = {
            "latitude": {"column": lat_c0, "method": "exact", "suggested_column": None},
            "longitude": {"column": lon_c0, "method": "exact", "suggested_column": None},
            "geometry": {"column": wkt_c0, "method": "exact", "suggested_column": None},
            "location_name": {"column": None, "method": "none", "suggested_column": None},
            "crop_yield": {"column": None, "method": "none", "suggested_column": None},
            "commodity": {"column": None, "method": "none", "suggested_column": None},
        }
        field_notes = []
    all_rows = list(rows)
    resolve_geometry_source(
        resolved,
        all_rows,
        notes=field_notes,
        geometry_source=geometry_source,
    )
    lat_c = resolved["latitude"]["column"]
    lon_c = resolved["longitude"]["column"]
    wkt_c = resolved["geometry"]["column"]
    name_c = resolved["location_name"]["column"]
    if not getattr(ingest_cfg, "validation_enabled", False):
        field_notes = []

    has_pt = bool(lat_c) and bool(lon_c) and lat_c in header and lon_c in header
    has_wkt = bool(wkt_c) and wkt_c in header
    if not (has_pt or has_wkt):
        raise CSVMissingColumnsError(
            f"CSV needs ({lat_c0},{lon_c0}) or {wkt_c0}; got {sorted(header)}",
            detail={"columns": sorted(header)},
        )

    parsed_rows: list[tuple[int, dict[str, str], dict | None, str, str]] = []
    for i, row in enumerate(all_rows, start=1):
        props = dict(row)
        geom_mapping, row_reason = _csv_row_geometry(row, lat_c, lon_c, wkt_c, has_wkt)
        name = str(row.get(name_c) or "").strip() if name_c else ""
        parsed_rows.append((i, props, geom_mapping, name, row_reason))

    if reproject is not None and crs_guard is not None:
        crs_guard([
            geom_mapping
            for _i, _props, geom_mapping, _name, _reason in parsed_rows
            if geom_mapping
        ])

    feats: list[Feature] = []
    for i, props, geom_mapping, name, row_reason in parsed_rows:
        geom_dict, reason = (
            _normalize_geometry(geom_mapping, reproject) if geom_mapping
            else (None, row_reason)
        )
        if geom_dict is None:
            props["_ingest_error"] = reason
        if i == 1 and field_notes:
            props.setdefault("_validation_warnings", []).extend(field_notes)
        feats.append(Feature(location_id=i, name=name or _feature_name(props, i), geometry=geom_dict, attrs=props))

    return feats, RowCounts(rows_in_file=rows_in_file, rows_parsed=len(feats))


def read_csv_features(
    path: str,
    ingest_cfg,
    overrides: dict[str, str] | None = None,
    *,
    source_crs: str | None = None,
    geometry_source: str | None = None,
    crs_guard=None,
) -> tuple[list[Feature], RowCounts]:
    """Read a CSV location list -> Feature list + row counts."""
    reproject = source_crs_transform(source_crs)
    rows_in_file = _count_csv_data_rows(path)

    with open(path, newline="", encoding="utf-8-sig") as fh:
        reader = csv.DictReader(fh)
        header = list(reader.fieldnames or [])
        feats, counts = _features_from_rows(
            header,
            reader,
            ingest_cfg,
            overrides,
            reproject=reproject,
            rows_in_file=rows_in_file,
            geometry_source=geometry_source,
            crs_guard=crs_guard,
        )
    return feats, counts


def read_xlsx_features(
    path: str,
    ingest_cfg,
    overrides: dict[str, str] | None = None,
    *,
    source_crs: str | None = None,
    geometry_source: str | None = None,
    crs_guard=None,
) -> tuple[list[Feature], RowCounts]:
    """Read an XLSX location list -> Feature list + row counts."""
    reproject = source_crs_transform(source_crs)
    max_columns = ingest_cfg.xlsx_max_columns
    rows_in_file = _count_xlsx_data_rows(path, max_columns=max_columns)
    with _xlsx_sheet_rows(
        path,
        rows_in_file=rows_in_file,
        max_columns=max_columns,
    ) as (header, rows):
        feats, counts = _features_from_rows(
            header,
            rows,
            ingest_cfg,
            overrides,
            reproject=reproject,
            rows_in_file=rows_in_file,
            geometry_source=geometry_source,
            crs_guard=crs_guard,
        )
    return feats, counts


def _csv_row_geometry(row, lat_c, lon_c, wkt_c, has_wkt) -> tuple[dict | None, str]:
    if has_wkt:
        value = row.get(wkt_c)
        text = "" if value is None else str(value).strip()
        if text:
            from shapely import wkt as _wkt                   # lazy

            try:
                return mapping(_wkt.loads(text)), ""
            except Exception:
                return None, f"column '{wkt_c}' value is not WKT"
    try:
        lon = float(row[lon_c])
        lat = float(row[lat_c])
    except (TypeError, ValueError, KeyError):
        return None, "no geometry in row"
    return {"type": "Point", "coordinates": [lon, lat]}, ""
