# SPDX-License-Identifier: Apache-2.0

"""app.ingest.validators — advisory data-quality checks and the field-map resolver.

Tolerant CSV field-mapping, coordinate-range +
lat/lon-swap detection, polygon self-intersection (shapely), and land/water screening
(Natural Earth 1:10m, public domain). ALL checks are ADVISORY — they return warning
dicts and NEVER raise; a validator fault must never abort ingest. No imports of
app.core / app.results / app.api (ingest-layer import fence).
"""
from __future__ import annotations

import logging
import math
import os
import re
import threading
from typing import Any

from app.ingest import ef_inputs

_LOG = logging.getLogger(__name__)


_DEFAULT_SYNONYMS: dict[str, list[str]] = {
    "latitude": ["lat", "latitude", "y", "ycoord", "ylat"],
    "longitude": ["lon", "lng", "long", "longitude", "x", "xcoord", "xlon"],
    "geometry": ["geom", "geometry", "wkt", "thegeom", "shape"],
    "id": ["id", "name", "plotid", "locationid", "locationname", "plot"],
    # Size columns use the same synonym mechanism as every other resolver target
    # (config-owned, overrideable via ingest.fuzzy_field_synonyms).
    "size_area": ["area", "area_ha", "hectares", "ha", "plot_area"],
    "size_radius": ["radius", "radius_km", "buffer_radius"],
    # Emissions-factor inputs. `yield_YYYY` columns are matched by app.ingest.ef_inputs.yield_columns (one column per year).
    "crop_yield": ["yield"],
    "commodity": ["commodity", "commodities", "crop", "product"],
}

# The user-facing target set of the manual field-map surface. `location_name` is the
# plain-language face of the `id` resolution; by default it is OVERRIDE-ONLY EFFECTIVE:
# auto-resolution stays note-only unless `ingest.field_map_name_auto_apply` is set.
OVERRIDABLE_TARGETS: tuple[str, ...] = (
    "latitude", "longitude", "geometry", "location_name", "crop_yield", "commodity")

_GEOMETRY_GROUP = "geometry"
_TARGET_DESCRIPTOR_REGISTRY: dict[str, dict[str, object]] = {
    "latitude": {"required": True, "group": _GEOMETRY_GROUP},
    "longitude": {"required": True, "group": _GEOMETRY_GROUP},
    "geometry": {"required": True, "group": _GEOMETRY_GROUP},
    # Location Name is NOT required, but it must ALWAYS be an available
    # source->destination mapping option in the list-creation UI: availability is
    # carried by OVERRIDABLE_TARGETS above, not by `required`. Optional but always offered.
    "location_name": {"required": False, "group": None},
    # Emissions-factor inputs: offered always, required only when the list opts in to that analysis (the upload form
    # and the ingest enforce that; the resolver only proposes).
    "crop_yield": {"required": False, "group": None},
    "commodity": {"required": False, "group": None},
}

_LAND_CACHE: dict[str, Any] = {"path": None, "tree": None, "geoms": None, "status": None}
_LAND_LOCK = threading.Lock()


def _warn(
    code: str,
    message: str,
    suggestion: str | None = None,
    severity: str = "warning",
) -> dict:
    return {
        "code": code,
        "severity": severity,
        "message": message,
        "suggestion": suggestion,
    }


def _normalize_token(s: str) -> str:
    """Lower, strip, remove all whitespace/underscore/hyphen chars."""
    return re.sub(r"[\s_\-]+", "", str(s).strip().lower())


def _normalized_synonyms_for(
    key: str,
    synonyms: dict[str, list[str]] | None,
) -> list[str]:
    if synonyms is None:
        return _DEFAULT_SYNONYMS.get(key, [])

    raw = synonyms.get(key)
    if raw is None:
        return _DEFAULT_SYNONYMS.get(key, [])

    out: list[str] = []
    seen: set[str] = set()
    for token in raw:
        norm = _normalize_token(token)
        if not norm or norm in seen:
            continue
        seen.add(norm)
        out.append(norm)
    return out


def _resolve_one(
    *,
    target: str,
    configured_name: str,
    header_cols: list[str],
    norm_to_original: dict[str, list[str]],
    synonyms: list[str],
    notes: list[dict],
) -> tuple[str | None, str]:
    if configured_name and configured_name in header_cols:
        return configured_name, "exact"

    cfg_norm = _normalize_token(configured_name)
    candidates = sorted(set(norm_to_original.get(cfg_norm, []))) if cfg_norm else []
    method = "normalized"
    if not candidates:
        syn_candidates: set[str] = set()
        for syn in synonyms:
            for original in norm_to_original.get(syn, []):
                syn_candidates.add(original)
        candidates = sorted(syn_candidates)
        method = "synonym"

    if not candidates:
        return None, "none"

    if len(candidates) > 1:
        notes.append(
            _warn(
                "FIELD_MAP_AMBIGUOUS",
                f"multiple CSV columns match {target}: {', '.join(candidates)}; using '{candidates[0]}'",
                suggestion="set ingest.csv_lat_column / csv_lon_column / csv_wkt_column explicitly",
            )
        )

    return candidates[0], method


def _validate_overrides(header_cols: list[str], overrides: dict[str, str]) -> None:
    """An override is an EXACT, case-sensitive header match. No fuzzing,
    no normalization, no synonyms, and NO silent fallback: a bad override raises."""
    from app.ingest.contract import FieldMapInvalidError  # lazy: avoid import cycle

    for target, column in overrides.items():
        if target not in OVERRIDABLE_TARGETS:
            raise FieldMapInvalidError(
                f"unknown field-map target {target!r}",
                detail={
                    "target": target,
                    "column": column,
                    "targets": list(OVERRIDABLE_TARGETS),
                    "columns": sorted(header_cols),
                },
            )
        if column not in header_cols:
            raise FieldMapInvalidError(
                f"field-map override for {target!r} names column {column!r}, "
                f"which is not in the file header",
                detail={
                    "target": target,
                    "column": column,
                    "columns": sorted(header_cols),
                },
            )


def validate_field_map_overrides(header_cols: list[str], overrides: dict[str, str]) -> None:
    """The owner's PUBLIC override check for callers outside this module (the intrinsic-geometry
    readers' `location_name` override in app/ingest/contract.py). The rule stays here, in the one
    resolver; callers never import its private helpers."""
    _validate_overrides(header_cols, overrides)


def _apply_overrides(
    resolved: dict[str, dict],
    overrides: dict[str, str],
    notes: list[dict],
) -> tuple[dict[str, dict], list[dict]]:
    """The user's choice wins, applied by the ONE resolver — no second code path.

    Emits ``FIELD_MAP_OVERRIDDEN`` (info, record-1-only attach discipline) so the
    artifact records that the USER chose the mapping.
    """
    if not overrides:
        return resolved, notes

    parts: list[str] = []
    for target in OVERRIDABLE_TARGETS:
        column = overrides.get(target)
        if column is None:
            continue
        resolved[target] = {
            "column": column,
            "method": "override",
            "suggested_column": resolved[target]["suggested_column"],
        }
        parts.append(f"{target}←'{column}' (override)")

    notes.append(
        _warn(
            "FIELD_MAP_OVERRIDDEN",
            "applied the user's field mapping",
            suggestion="; ".join(parts) if parts else None,
            severity="info",
        )
    )
    return resolved, notes


_GEOMETRY_SOURCE_SUPPRESSES: dict[str, tuple[str, ...]] = {
    "point": ("geometry",),
    "wkt": ("latitude", "longitude"),
}


def _apply_geometry_source(
    resolved: dict[str, dict],
    geometry_source: str | None,
) -> dict[str, dict]:
    """Enforce an explicit geometry source at the end of resolution."""
    for target in _GEOMETRY_SOURCE_SUPPRESSES.get(geometry_source or "", ()):
        if target not in resolved:
            continue
        resolved[target] = {
            "column": None,
            "method": "none",
            "suggested_column": resolved[target]["suggested_column"],
        }
    return resolved


def resolve_field_map(
    header_cols: list[str],
    cfg_lat: str,
    cfg_lon: str,
    cfg_wkt: str,
    synonyms: dict[str, list[str]] | None = None,
    overrides: dict[str, str] | None = None,
    fuzzy: bool = True,
    name_auto_apply: bool = False,
    *,
    geometry_source: str | None = None,
    ef_latest_year: int | None = None,
) -> tuple[dict[str, dict], list[dict]]:
    """THE resolver core — the single owner of field resolution.

    Returns ``(resolved, notes)`` where ``resolved`` maps every user-facing target to
    ``{"column", "method", "suggested_column"}``. ``column`` is the column that WILL BE
    USED at ingest, so a proposal built from this dict cannot drift from what runs.

    ``resolve_csv_columns`` and ``propose_field_map`` are both thin views over this one
    call: there is no second implementation to diverge.

    ``name_auto_apply`` (``ingest.field_map_name_auto_apply``) makes the resolved
    name column EFFECTIVE instead of note-only: without it the resolver identifies the
    source's name column, publishes it as ``suggested_column``, and nothing applies it,
    so the list displays the row index rather than the source document's own value.
    """
    if not header_cols:
        empty = {
            target: {"column": None, "method": "none", "suggested_column": None}
            for target in OVERRIDABLE_TARGETS
        }
        return _apply_geometry_source(empty, geometry_source), []

    overrides = {k: v for k, v in (overrides or {}).items() if v is not None}
    if overrides:
        _validate_overrides(header_cols, overrides)

    if not fuzzy:
        # Tolerant matching disabled (ingest.validation_fuzzy_field_map=false): the
        # configured names are used verbatim. Overrides still
        # apply on top — that is the whole point of a manual map.
        out = {
            "latitude": {"column": cfg_lat, "method": "exact", "suggested_column": None},
            "longitude": {"column": cfg_lon, "method": "exact", "suggested_column": None},
            "geometry": {"column": cfg_wkt, "method": "exact", "suggested_column": None},
            "location_name": {"column": None, "method": "none", "suggested_column": None},
            "crop_yield": {"column": None, "method": "none", "suggested_column": None},
            "commodity": {"column": None, "method": "none", "suggested_column": None},
        }
        out, notes = _apply_overrides(out, overrides, [])
        return _apply_geometry_source(out, geometry_source), notes

    norm_to_original: dict[str, list[str]] = {}
    for original in header_cols:
        norm = _normalize_token(original)
        if not norm:
            continue
        norm_to_original.setdefault(norm, [])
        if original not in norm_to_original[norm]:
            norm_to_original[norm].append(original)

    notes: list[dict] = []

    lat_syn = _normalized_synonyms_for("latitude", synonyms)
    lon_syn = _normalized_synonyms_for("longitude", synonyms)
    geom_syn = _normalized_synonyms_for("geometry", synonyms)
    id_syn = _normalized_synonyms_for("id", synonyms)

    lat_col, lat_method = _resolve_one(
        target="latitude",
        configured_name=cfg_lat,
        header_cols=header_cols,
        norm_to_original=norm_to_original,
        synonyms=lat_syn,
        notes=notes,
    )
    lon_col, lon_method = _resolve_one(
        target="longitude",
        configured_name=cfg_lon,
        header_cols=header_cols,
        norm_to_original=norm_to_original,
        synonyms=lon_syn,
        notes=notes,
    )
    wkt_col, wkt_method = _resolve_one(
        target="geometry",
        configured_name=cfg_wkt,
        header_cols=header_cols,
        norm_to_original=norm_to_original,
        synonyms=geom_syn,
        notes=notes,
    )

    id_col, id_method = _resolve_one(
        target="id",
        configured_name="id",
        header_cols=header_cols,
        norm_to_original=norm_to_original,
        synonyms=id_syn,
        notes=notes,
    )

    resolved = {
        "latitude": (lat_col, lat_method),
        "longitude": (lon_col, lon_method),
        "geometry": (wkt_col, wkt_method),
        "id": (id_col, id_method),
    }

    if any(method not in ("exact", "none") for _, method in resolved.values()):
        parts: list[str] = []
        for key, (col, method) in resolved.items():
            if col is None:
                continue
            parts.append(f"{key}←'{col}' ({method})")
        notes.append(
            _warn(
                "FIELD_MAP_APPLIED",
                "applied fuzzy CSV field mapping",
                suggestion="; ".join(parts) if parts else None,
                severity="info",
            )
        )

    if id_col is None:
        notes.append(
            _warn(
                "FIELD_MAP_UNMAPPED",
                "no id/name column detected; using row order for names",
                severity="info",
            )
        )

    commodity_col, commodity_method = _resolve_one(
        target="commodity",
        configured_name="",
        header_cols=header_cols,
        norm_to_original=norm_to_original,
        synonyms=_normalized_synonyms_for("commodity", synonyms),
        notes=notes,
    )
    yields = ef_inputs.yield_columns(header_cols, ef_latest_year, (overrides or {}).get("crop_yield"))
    if yields["primary"] is None:
        yield_col, yield_method = None, "none"
    else:
        yield_col, yield_method = yields["primary"], "synonym"
    for year, col in sorted(yields["out_of_window"].items()):
        notes.append(
            _warn(
                "EF_YIELD_YEAR_UNSUPPORTED",
                f"column '{col}' is a yield for {year}, outside the supported years "
                f"{ef_inputs.supported_years(ef_latest_year)[0]}-{ef_latest_year}; it is not used",
                severity="info",
            )
        )

    out: dict[str, dict] = {
        "latitude": {"column": lat_col, "method": lat_method, "suggested_column": None},
        "longitude": {"column": lon_col, "method": lon_method, "suggested_column": None},
        "geometry": {"column": wkt_col, "method": wkt_method, "suggested_column": None},
        # By default `id` resolution is NOTE-ONLY: it never changes _feature_name, so the value
        # the resolver identified does not reach the list. With
        # `ingest.field_map_name_auto_apply` the suggestion is APPLIED — `column` is the
        # column that WILL BE USED, exactly like every other target. `suggested_column`
        # is retained in BOTH branches so the UI keeps its provenance signal.
        "location_name": (
            {"column": id_col, "method": id_method, "suggested_column": id_col}
            if (name_auto_apply and id_col)
            else {"column": None, "method": "none", "suggested_column": id_col}
        ),
        "crop_yield": {"column": yield_col, "method": yield_method, "suggested_column": None},
        "commodity": {"column": commodity_col, "method": commodity_method, "suggested_column": None},
    }

    out, notes = _apply_overrides(out, overrides, notes)
    return _apply_geometry_source(out, geometry_source), notes


def resolve_csv_columns(
    header_cols: list[str],
    cfg_lat: str,
    cfg_lon: str,
    cfg_wkt: str,
    synonyms: dict[str, list[str]] | None = None,
    overrides: dict[str, str] | None = None,
) -> tuple[str | None, str | None, str | None, list[dict]]:
    """Resolve real header names for (lat, lon, wkt) tolerantly; also note id mapping.

    Thin view over :func:`resolve_field_map` (the one resolver). ``overrides`` maps a
    target to an EXACT header name and wins verbatim; an override naming an absent
    column raises ``FieldMapInvalidError`` rather than falling back to fuzzy matching.
    """
    resolved, notes = resolve_field_map(
        header_cols, cfg_lat, cfg_lon, cfg_wkt, synonyms=synonyms, overrides=overrides
    )
    return (
        resolved["latitude"]["column"],
        resolved["longitude"]["column"],
        resolved["geometry"]["column"],
        notes,
    )


def _cap_sample_value(text: str, max_chars: int) -> str:
    if max_chars <= 0:
        return ""
    return text[:max_chars] if len(text) > max_chars else text


def _sample_values(
    rows: list[dict],
    column: str | None,
    limit: int,
    *,
    max_chars: int,
) -> list[str]:
    """Up to `limit` non-empty values for `column`, in file order, so the user can
    validate a mapping by recognising its values."""
    if not column or limit <= 0:
        return []
    out: list[str] = []
    for row in rows:
        value = row.get(column)
        if value is None:
            continue
        text = str(value).strip()
        if not text:
            continue
        out.append(_cap_sample_value(text, max_chars))
        if len(out) >= limit:
            break
    return out


def _sample_rows_full_width(
    header_cols: list[str],
    rows: list[dict],
    *,
    max_chars: int,
) -> list[list[str]]:
    """Full-width sample rows in header order, including never-resolved columns."""
    out: list[list[str]] = []
    for row in rows:
        out.append(
            [
                _cap_sample_value("" if row.get(col) is None else str(row.get(col)), max_chars)
                for col in header_cols
            ]
        )
    return out


def _column_numeric_sanity(
    rows: list[dict],
    column: str,
    *,
    sample_limit: int,
) -> bool:
    """Size suggestions require positive finite numeric samples, never name-match alone."""
    seen = 0
    for row in rows:
        value = row.get(column)
        if value is None:
            continue
        text = str(value).strip()
        if not text:
            continue
        seen += 1
        try:
            parsed = float(text)
        except Exception:
            return False
        if not math.isfinite(parsed) or parsed <= 0:
            return False
        if seen >= sample_limit:
            break
    return seen > 0


def _size_kind_candidate(
    header_cols: list[str],
    rows: list[dict],
    *,
    kind_key: str,
    synonyms: dict[str, list[str]] | None,
    sample_limit: int,
) -> str | None:
    tokens = set(_normalized_synonyms_for(kind_key, synonyms))
    if not tokens:
        return None
    for column in header_cols:
        if _normalize_token(column) not in tokens:
            continue
        if _column_numeric_sanity(rows, column, sample_limit=sample_limit):
            return column
    return None


def _detect_size_suggestion(
    header_cols: list[str],
    rows: list[dict],
    *,
    synonyms: dict[str, list[str]] | None,
    sample_limit: int,
    notes: list[dict],
) -> dict | None:
    area_col = _size_kind_candidate(
        header_cols,
        rows,
        kind_key="size_area",
        synonyms=synonyms,
        sample_limit=sample_limit,
    )
    radius_col = _size_kind_candidate(
        header_cols,
        rows,
        kind_key="size_radius",
        synonyms=synonyms,
        sample_limit=sample_limit,
    )

    if area_col and radius_col and area_col != radius_col:
        notes.append(
            _warn(
                "SIZE_COLUMN_AMBIGUOUS",
                f"both an area-like column ({area_col}) and a radius-like column ({radius_col}) matched",
                suggestion="pick one on the size form; no server-side default is applied",
                severity="info",
            )
        )
        return None

    if area_col and not radius_col:
        return {"column": area_col, "kind": "area"}
    if radius_col and not area_col:
        return {"column": radius_col, "kind": "radius"}
    return None


def describe_field_map_targets(geometry_source: str | None) -> dict[str, dict[str, object]]:
    """Registry-driven target descriptors for the field-map payload.

    Geometry alternatives are grouped under ``group='geometry'``. Requiredness is
    dynamic by resolved source: when one branch already satisfies the group, the other
    branch is published as not-required.
    """
    out: dict[str, dict[str, object]] = {}
    for target, meta in _TARGET_DESCRIPTOR_REGISTRY.items():
        required = bool(meta["required"])
        group = meta["group"]

        if group == _GEOMETRY_GROUP:
            if geometry_source == "wkt":
                required = target == "geometry"
            elif geometry_source == "point":
                required = target in {"latitude", "longitude"}
            elif geometry_source == "file":
                required = False

        out[target] = {"required": required, "group": group}
    return out


def _looks_like_wkt(text: str) -> bool:
    from shapely import wkt as _wkt  # lazy: keep module import light

    try:
        _wkt.loads(text)
    except Exception:  # noqa: BLE001 — any parse failure is a non-WKT value
        return False
    return True


def _numeric_pair(row: dict, lat_col: str, lon_col: str) -> bool:
    try:
        lat = float(str(row.get(lat_col)).strip())
        lon = float(str(row.get(lon_col)).strip())
    except (TypeError, ValueError):
        return False
    return math.isfinite(lat) and math.isfinite(lon)


def resolve_geometry_source(
    resolved: dict[str, dict],
    rows: list[dict],
    *,
    notes: list[dict] | None = None,
    geometry_source: str | None = None,
) -> str | None:
    """Choose the geometry source the resolved columns' VALUES support.

    Mutates ``resolved`` (unmapping the geometry target for D2) and appends any
    note to ``notes``. Raises when the values are ambiguous or unusable. D1-D5
    apply only when the resolved geometry column has at least one non-empty cell.
    """
    from app.ingest.contract import GeometrySourceAmbiguousError, NoValidGeometryError

    geom_col = (resolved.get("geometry") or {}).get("column")
    lat_col = (resolved.get("latitude") or {}).get("column")
    lon_col = (resolved.get("longitude") or {}).get("column")

    if not geom_col:
        return "point" if (lat_col and lon_col) else None

    nonempty = 0
    wkt_rows = 0
    point_rows = 0
    total_rows = 0
    for row in rows:
        total_rows += 1
        value = row.get(geom_col)
        text = "" if value is None else str(value).strip()
        if text:
            nonempty += 1
            if _looks_like_wkt(text):
                wkt_rows += 1
        if lat_col and lon_col and _numeric_pair(row, lat_col, lon_col):
            point_rows += 1

    if nonempty == 0:
        # An all-empty geometry column is no evidence: preserve today's behaviour.
        return "wkt"

    geometry_overridden = (resolved.get("geometry") or {}).get("method") == "override"
    stated_wkt = geometry_source == "wkt"

    if stated_wkt or geometry_overridden:
        # A stated source (or explicit mapping of the geometry column) is honoured.
        # D2 and D3 are skipped, including when only some cells parse.
        if wkt_rows == 0 and (stated_wkt or point_rows == 0):
            raise NoValidGeometryError(
                f"column '{geom_col}' holds no readable WKT (0 of {nonempty} values); "
                "expected for example POLYGON((lon lat, ...))",
                detail={"geometry_column": geom_col},
            )
        return "wkt"

    if wkt_rows == nonempty:
        return "wkt"  # D1 — valid WKT in every non-empty cell wins

    if wkt_rows == 0:
        if point_rows > 0:
            # D2 — elimination: the geometry column holds no WKT, points are usable.
            resolved["geometry"] = {
                "column": None,
                "method": "none",
                "suggested_column": (resolved.get("geometry") or {}).get("suggested_column"),
            }
            if notes is not None:
                notes.append(
                    _warn(
                        "FIELD_MAP_GEOMETRY_NOT_WKT",
                        f"column '{geom_col}' does not hold WKT; using "
                        f"'{lat_col}'/'{lon_col}' points",
                    )
                )
            return "point"
        # D4 — no readable WKT and no usable coordinate pair.
        raise NoValidGeometryError(
            f"column '{geom_col}' holds no readable WKT (0 of {nonempty} values); "
            "expected for example POLYGON((lon lat, ...))",
            detail={"geometry_column": geom_col},
        )

    if point_rows > 0:
        # D3 — mixed WKT/non-WKT values plus usable coordinates: refuse, never guess.
        raise GeometrySourceAmbiguousError(
            f"column '{geom_col}' holds WKT in {wkt_rows} of {nonempty} rows and "
            f"'{lat_col}'/'{lon_col}' hold coordinates in {point_rows} rows; "
            "choose one in the field mapping",
            detail={
                "geometry_column": geom_col,
                "latitude_column": lat_col,
                "longitude_column": lon_col,
                "wkt_rows": wkt_rows,
                "point_rows": point_rows,
                "rows": total_rows,
            },
        )

    return "wkt"  # D5 — some WKT cells parse, no point pair: per-row errors as before


def propose_field_map(
    header_cols: list[str],
    cfg_ingest,
    sample_rows: list[dict],
    overrides: dict[str, str] | None = None,
    fuzzy: bool = True,
    ef_latest_year: int | None = None,
    *,
    geometry_rows: list[dict] | None = None,
) -> dict:
    """The user-facing proposal, produced BY the resolver.

    Load-bearing: this reports WHAT ``resolve_field_map`` ACTUALLY RETURNED for
    these inputs — the same call that runs at ingest. A proposal computed any other way
    would be a second resolver.
    """
    synonyms = getattr(cfg_ingest, "fuzzy_field_synonyms", None) or None
    resolved, notes = resolve_field_map(
        list(header_cols),
        cfg_ingest.csv_lat_column,
        cfg_ingest.csv_lon_column,
        cfg_ingest.csv_wkt_column,
        synonyms=synonyms,
        overrides=overrides,
        fuzzy=fuzzy,
        name_auto_apply=bool(getattr(cfg_ingest, "field_map_name_auto_apply", False)),
        ef_latest_year=ef_latest_year,
    )

    sample_values_limit = int(getattr(cfg_ingest, "field_map_sample_values", 3))
    max_chars = int(getattr(cfg_ingest, "field_map_sample_value_max_chars", 120))
    rows = list(sample_rows or [])
    decision_rows = list(geometry_rows) if geometry_rows is not None else rows
    resolve_geometry_source(resolved, decision_rows, notes=notes)
    targets = [
        {
            "target": target,
            "column": resolved[target]["column"],
            "method": resolved[target]["method"],
            "sample_values": _sample_values(
                rows,
                resolved[target]["column"],
                sample_values_limit,
                max_chars=max_chars,
            ),
            "suggested_column": resolved[target]["suggested_column"],
        }
        for target in OVERRIDABLE_TARGETS
    ]
    by_target = {t["target"]: t for t in targets}

    if by_target["geometry"]["column"]:
        geometry_source = "wkt"
    elif by_target["latitude"]["column"] and by_target["longitude"]["column"]:
        geometry_source = "point"
    else:
        geometry_source = None

    size_suggestion = _detect_size_suggestion(
        list(header_cols),
        rows,
        synonyms=synonyms,
        sample_limit=max(1, sample_values_limit),
        notes=notes,
    )

    return {
        "header": list(header_cols),
        "targets": targets,
        "geometry_source": geometry_source,
        "notes": notes,
        "sample_rows": _sample_rows_full_width(list(header_cols), rows, max_chars=max_chars),
        "size_suggestion": size_suggestion,
        # years detected from `yield_YYYY` columns; empty for a single `yield` column
        "crop_yield_years": ef_inputs.yield_columns(
            list(header_cols), ef_latest_year, (overrides or {}).get("crop_yield"))["dated_years"],
    }


def check_coord_validity(
    lat: float,
    lon: float,
    *,
    lat_abs_max: float = 90.0,
    lon_abs_max: float = 180.0,
) -> list[dict]:
    """Range check + lat/lon swap detection for a single POINT."""
    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except Exception:
        return [_warn("COORD_OUT_OF_RANGE", "non-finite coordinate")]

    if not math.isfinite(lat_f) or not math.isfinite(lon_f):
        return [_warn("COORD_OUT_OF_RANGE", "non-finite coordinate")]

    out_of_range = abs(lat_f) > lat_abs_max or abs(lon_f) > lon_abs_max
    swap_valid = (
        abs(lat_f) > lat_abs_max
        and abs(lon_f) <= lat_abs_max
        and abs(lat_f) <= lon_abs_max
    )

    if swap_valid:
        return [
            _warn(
                "LATLON_SWAP",
                f"coordinate values may be swapped (lat={lat_f}, lon={lon_f})",
                suggestion=(
                    f"values may be swapped — interpret as latitude={lon_f}, longitude={lat_f}"
                ),
            )
        ]

    if out_of_range:
        return [
            _warn(
                "COORD_OUT_OF_RANGE",
                f"coordinate out of range (lat={lat_f}, lon={lon_f})",
            )
        ]

    return []


# ── source-CRS need detection ─────────────────────────────────────────────────
# Disjoint from check_coord_validity above. That function owns the ADVISORY question
# "these degrees look wrong" (COORD_OUT_OF_RANGE / LATLON_SWAP, |lat|>90 / |lon|>180).
# These helpers own the strictly stronger, disjoint question "this is not an angle at
# all" (|coord| > 360), which is a REFUSAL, not a warning. The two thresholds must not
# be unified, so check_coord_validity stays as it is.

# EPSG:3857 world extent (mathematical constants, not policy).
_WEB_MERCATOR_MAX_X = 20037508.342789244
_WEB_MERCATOR_MAX_Y = 20048966.104014594


def max_abs_coordinate(geom_geojson: dict) -> float | None:
    """Largest |ordinate| in a GeoJSON geometry, via shapely bounds. None if unusable."""
    try:
        from shapely.geometry import shape

        geom = shape(geom_geojson)
        if geom.is_empty:
            return None
        minx, miny, maxx, maxy = geom.bounds
    except Exception:  # noqa: BLE001 — an unusable geometry is not a CRS signal
        return None

    vals = [v for v in (minx, miny, maxx, maxy) if isinstance(v, (int, float)) and math.isfinite(v)]
    if not vals:
        return None
    return max(abs(v) for v in vals)


def _geometry_bounds(geom_geojson: dict):
    """(minx, miny, maxx, maxy) or None. Local helper for the 3857-extent hint test."""
    try:
        from shapely.geometry import shape

        geom = shape(geom_geojson)
        if geom.is_empty:
            return None
        b = geom.bounds
    except Exception:  # noqa: BLE001
        return None
    if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in b):
        return None
    return b


def detect_source_crs_need(
    geoms: list[dict],
    *,
    threshold: float = 360.0,
    hint_min_abs_x: float = 1_000_000.0,
) -> dict | None:
    """Returns None when every geometry is plausibly angular. Otherwise
    {"max_abs_coordinate": float, "locations": int, "hint": "EPSG:3857" | None}.

    NEVER returns a CRS to apply — `hint` is advisory. The
    caller refuses; it does not convert. `locations` counts the geometries whose own
    max|ordinate| exceeds the threshold.
    """
    worst: float | None = None
    offenders = 0
    inside_3857_extent = True
    max_abs_x = 0.0

    for geom in geoms:
        if not geom:
            continue
        bounds = _geometry_bounds(geom)
        if bounds is None:
            continue
        minx, miny, maxx, maxy = bounds
        this_max = max(abs(minx), abs(miny), abs(maxx), abs(maxy))
        if worst is None or this_max > worst:
            worst = this_max
        if this_max > threshold:
            offenders += 1
        max_abs_x = max(max_abs_x, abs(minx), abs(maxx))
        if (max(abs(minx), abs(maxx)) > _WEB_MERCATOR_MAX_X
                or max(abs(miny), abs(maxy)) > _WEB_MERCATOR_MAX_Y):
            inside_3857_extent = False

    if worst is None or worst <= threshold:
        return None

    # Hint ONLY when the whole file sits inside the 3857 world extent AND
    # max|x| is above any plausible UTM easting. max|x| is a WHOLE-FILE
    # statistic, so a single Mercator-scale outlier in a mixed file lifts it and the
    # file is hinted. That is the defined behaviour: the refusal is unconditional and
    # the hint is never applied.
    hint = "EPSG:3857" if (inside_3857_extent and max_abs_x > hint_min_abs_x) else None

    return {
        "max_abs_coordinate": worst,
        "locations": offenders,
        "hint": hint,
    }


def check_self_intersection(geom_geojson: dict) -> list[dict]:
    """Polygon validity via shapely. Points/lines skipped. Never raises."""
    try:
        from shapely.geometry import shape
        from shapely.validation import explain_validity

        geom = shape(geom_geojson)
    except Exception:
        return []

    if geom.geom_type not in {"Polygon", "MultiPolygon", "GeometryCollection"}:
        return []

    try:
        if geom.is_valid:
            return []
        reason = explain_validity(geom) or "self-intersection detected"
        return [
            _warn(
                "SELF_INTERSECTION",
                reason,
                suggestion="run a geometry repair (e.g. buffer(0)) or fix source",
            )
        ]
    except Exception:
        return []


def _cache_land(path: str, tree: Any, geoms: list[Any], status: str) -> None:
    _LAND_CACHE["path"] = path
    _LAND_CACHE["tree"] = tree
    _LAND_CACHE["geoms"] = geoms
    _LAND_CACHE["status"] = status


def load_land_index(path: str) -> tuple[Any, list] | None:
    """Load, cache, and return a land STRtree index by path. Never raises."""
    if _LAND_CACHE["path"] == path:
        if _LAND_CACHE["status"] == "ok" and _LAND_CACHE["tree"] is not None:
            return _LAND_CACHE["tree"], _LAND_CACHE["geoms"]
        if _LAND_CACHE["status"] in {"missing", "error"}:
            return None

    with _LAND_LOCK:
        if _LAND_CACHE["path"] == path:
            if _LAND_CACHE["status"] == "ok" and _LAND_CACHE["tree"] is not None:
                return _LAND_CACHE["tree"], _LAND_CACHE["geoms"]
            if _LAND_CACHE["status"] in {"missing", "error"}:
                return None

        if not os.path.exists(path):
            _LOG.warning("land dataset not found: %s; land/water check skipped", path)
            _cache_land(path, None, None, "missing")
            return None

        try:
            import pyogrio
            import shapely

            wkbs = pyogrio.raw.read(path, columns=[])[2]
            geoms = [shapely.from_wkb(wkb) for wkb in wkbs if wkb is not None]
            if not geoms:
                _LOG.warning("land dataset has no geometries: %s; land/water check skipped", path)
                _cache_land(path, None, None, "error")
                return None

            tree = shapely.STRtree(geoms)
            _cache_land(path, tree, geoms, "ok")
            return tree, geoms
        except Exception as exc:
            _LOG.warning("land dataset unreadable: %s; land/water check skipped (%s)", path, type(exc).__name__)
            _cache_land(path, None, None, "error")
            return None


def check_land_water(
    geom_geojson: dict,
    land_index: tuple[Any, list] | None,
) -> list[dict]:
    """Flag a point (or polygon centroid) falling in WATER. Never raises."""
    if land_index is None:
        return []

    try:
        from shapely.geometry import Point, shape

        geom = shape(geom_geojson)
        if geom.geom_type == "Point":
            pt = Point(geom.x, geom.y)
        elif geom.geom_type in {"Polygon", "MultiPolygon", "GeometryCollection"}:
            pt = geom.centroid
        else:
            return []

        if not (math.isfinite(pt.x) and math.isfinite(pt.y)):
            return []

        tree, geoms = land_index
        idxs = tree.query(pt)
        on_land = False
        for idx in idxs:
            try:
                cand = geoms[int(idx)]
            except Exception:
                cand = idx
            if cand.contains(pt) or cand.intersects(pt):
                on_land = True
                break

        if on_land:
            return []

        return [
            _warn(
                "IN_WATER",
                "coordinate falls in water (Natural Earth 1:10m land) — likely bad coordinates",
            )
        ]
    except Exception:
        return []


def _validator_error(name: str) -> dict:
    """Finding for an enabled validator that crashed, so the record is not reported as clean."""
    return _warn(
        "VALIDATOR_ERROR",
        f"validator '{name}' failed to run on this record; it was not checked",
    )


def validate_feature(feat, cfg_ingest, land_index) -> list[dict]:
    """Run enabled per-record validators against one parsed Feature. Never raises.

    A validator that crashes yields a VALIDATOR_ERROR finding (and a logged warning)
    rather than silently counting as validated.
    """
    if not getattr(cfg_ingest, "validation_enabled", False):
        return []

    out: list[dict] = []
    geom = getattr(feat, "geometry", None)

    if not geom:
        return out

    if getattr(cfg_ingest, "validation_coord_check", False):
        try:
            if geom.get("type") == "Point":
                coords = geom.get("coordinates")
                if isinstance(coords, (list, tuple)) and len(coords) >= 2:
                    lon, lat = coords[0], coords[1]
                    out.extend(
                        check_coord_validity(
                            lat,
                            lon,
                            lat_abs_max=getattr(cfg_ingest, "validation_lat_abs_max", 90.0),
                            lon_abs_max=getattr(cfg_ingest, "validation_lon_abs_max", 180.0),
                        )
                    )
        except Exception:
            _LOG.warning("validator check_coord_validity failed", exc_info=True)
            out.append(_validator_error("check_coord_validity"))

    if getattr(cfg_ingest, "validation_self_intersection", False):
        try:
            out.extend(check_self_intersection(geom))
        except Exception:
            _LOG.warning("validator check_self_intersection failed", exc_info=True)
            out.append(_validator_error("check_self_intersection"))

    if getattr(cfg_ingest, "validation_land_water", False):
        try:
            out.extend(check_land_water(geom, land_index))
        except Exception:
            _LOG.warning("validator check_land_water failed", exc_info=True)
            out.append(_validator_error("check_land_water"))

    return out
