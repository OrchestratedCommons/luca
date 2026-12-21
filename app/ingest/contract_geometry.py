# SPDX-License-Identifier: Apache-2.0

"""AOI geometry production (the sizing gate) applied to parsed features."""
from __future__ import annotations
import json

from app.config import AppConfig
from app.ingest.contract_types import (
    PointSizeRequiredError,
    SizeColumnNotFoundError,
    SizeUnitRequiredError,
    SizeValueInvalidError,
    attr_header,
)
from app.ingest.reader import Feature


# ── Gate 4.5 · AOI geometry production ─────────────────────────────────────────
# One stage, applied through one shared helper called by both preview_and_report and
# validate_and_read, so preview and commit agree by construction.

_POINT_TYPES = ("Point", "MultiPoint")


def _coerce_sizing(sizing) -> "SizingSpec | None":
    """Accept a SizingSpec, a plain dict, a JSON string, or None."""
    from app.ingest.geometry_build import SizingSpec

    if sizing is None:
        return None
    if isinstance(sizing, SizingSpec):
        return sizing
    if isinstance(sizing, str):
        if not sizing.strip():
            return None
        try:
            sizing = json.loads(sizing)
        except ValueError:
            return None
    if isinstance(sizing, dict):
        return SizingSpec.from_dict(sizing)
    return None


def validate_sizing_spec(sizing, cfg: AppConfig) -> None:
    """Sizing-level gates that do not need the file: unit presence + cap sanity.

    The unit is required whenever a size or a buffer is asked for. There is no default
    unit anywhere in the stack.
    """
    from app.ingest import geometry_build as gb

    ing = cfg.ingest
    if sizing.size_source != "none":
        if not (sizing.size_unit or "").strip():
            raise SizeUnitRequiredError(
                "a size unit is required; there is no default unit",
                detail={"field": "size_unit", "units": list(ing.aoi_size_units)},
            )
        if sizing.size_unit not in ing.aoi_size_units:
            raise SizeUnitRequiredError(
                f"unknown size unit {sizing.size_unit!r}",
                detail={"field": "size_unit", "units": list(ing.aoi_size_units)},
            )
    if sizing.size_source == "manual":
        try:
            gb.radius_m_from_size(sizing.size_value, sizing.size_unit)
        except gb.SizeUnitError as e:
            raise SizeUnitRequiredError(str(e), detail={"field": "size_unit"}) from e
        except gb.SizeValueError as e:
            raise SizeValueInvalidError(str(e), detail={"field": "size_value"}) from e
    if sizing.size_source == "column" and not (sizing.size_column or "").strip():
        raise SizeColumnNotFoundError(
            "a column name is required when sizing from a column",
            detail={"field": "size_column", "columns": []},
        )

    if sizing.buffer_enabled:
        if not (sizing.buffer_unit or "").strip():
            raise SizeUnitRequiredError(
                "a buffer unit is required; there is no default unit",
                detail={"field": "buffer_unit", "units": list(ing.aoi_buffer_units)},
            )
        accepted_buffer_units = list(ing.aoi_buffer_accepted_units)
        if sizing.buffer_unit not in accepted_buffer_units:
            raise SizeUnitRequiredError(
                f"unknown buffer unit {sizing.buffer_unit!r}",
                detail={"field": "buffer_unit", "units": accepted_buffer_units},
            )
        try:
            buf = gb.buffer_m_from_size(sizing.buffer_value, sizing.buffer_unit)
        except gb.SizeUnitError as e:
            raise SizeUnitRequiredError(str(e), detail={"field": "buffer_unit"}) from e
        except gb.SizeValueError as e:
            raise SizeValueInvalidError(str(e), detail={"field": "buffer_value"}) from e
        if buf > ing.aoi_max_buffer_m:
            raise SizeValueInvalidError(
                f"buffer {buf} m exceeds cap {ing.aoi_max_buffer_m} m",
                detail={"field": "buffer_value", "value_m": buf, "cap_m": ing.aoi_max_buffer_m},
            )


def _record_geometry_error(feat: Feature, code: str | list[str], reason: str) -> None:
    """Per-record tolerance: one bad size never aborts the list (mirrors GEOMETRY_INVALID).

    A record can carry several codes (an item with several issues); the first is the legacy single
    `_ingest_error_code` every existing reader uses, and the ordered list travels beside it.
    """
    codes = [code] if isinstance(code, str) else [str(c) for c in code]
    feat.geometry = None
    feat.attrs["_ingest_error"] = reason
    feat.attrs["_ingest_error_codes"] = codes
    feat.attrs["_ingest_error_code"] = codes[0] if codes else "GEOMETRY_INVALID"


def _area_ha_target(shape_kind: str, radius_m, buffer_m) -> float | None:
    """The analytic area (ha) a produced AOI is supposed to have, or None.

    disc    -> pi*r^2                              (the requested size, exactly)
    annulus -> pi*(r+buffer)^2 - pi*r^2            (the ring, exactly)
    collar / polygon -> None                        (no requested size => nothing to reconcile)

    Pure read of already-computed values through the one owning readback formula
    (`geometry_build.area_ha_from_radius_m`) — this never re-derives the conversion.
    """
    from app.ingest import geometry_build as gb

    if shape_kind == "disc" and radius_m is not None:
        return gb.area_ha_from_radius_m(radius_m)
    if shape_kind == "annulus" and radius_m is not None and buffer_m is not None:
        return (gb.area_ha_from_radius_m(radius_m + buffer_m)
                - gb.area_ha_from_radius_m(radius_m))
    return None


def _apply_geometry_build(feats: list[Feature], cfg: AppConfig, sizing) -> None:
    """Produce AOI geometry in place, index- and identity-preserving.

    Runs before gates 5/6/7 so an all-unsized list is reported honestly. Never
    renumbers, reorders or drops rows: `location_id` and load order are untouched.
    """
    from shapely.geometry import mapping, shape
    from app.ingest import geometry_build as gb
    from app.core.engine import geometry_problems
    from app.results.queries import ERROR_CODE_EXPLANATION_MAP

    # Refuse a bad polygon outline before any shape-changing step: an unsized polygon list is
    # checked too, and an invalid outline is never buffered or repaired into a different shape.
    for feat in feats:
        geom_mapping = feat.geometry
        if not geom_mapping or geom_mapping.get("type") not in (
            "Polygon", "MultiPolygon", "GeometryCollection"
        ):
            continue
        try:
            geom = shape(geom_mapping)
        except Exception:  # noqa: BLE001 — a parse failure keeps its existing classification
            continue
        codes = geometry_problems(geom)
        if codes:
            reason = "; ".join(ERROR_CODE_EXPLANATION_MAP.get(code) or code for code in codes)
            _record_geometry_error(feat, codes, reason)

    ing = cfg.ingest
    if not getattr(ing, "geometry_build_enabled", True):
        return

    sizing = _coerce_sizing(sizing)

    # An all-point list with no sizing is invalid and must prompt. Config-gated so
    # existing lists do not regress; see IngestConfig.aoi_require_point_size.
    if sizing is None or not sizing.active:
        if getattr(ing, "aoi_require_point_size", False) and feats and all(
            (f.geometry or {}).get("type") in _POINT_TYPES for f in feats
        ):
            raise PointSizeRequiredError(
                f"all {len(feats)} locations are points and no size was supplied",
                detail={"count": len(feats)},
            )
        return

    validate_sizing_spec(sizing, cfg)

    buffer_m = None
    if sizing.buffer_enabled:
        buffer_m = gb.buffer_m_from_size(sizing.buffer_value, sizing.buffer_unit)

    manual_radius_m = None
    if sizing.size_source == "manual":
        manual_radius_m = gb.radius_m_from_size(sizing.size_value, sizing.size_unit)
        if manual_radius_m > ing.aoi_max_radius_m:
            raise SizeValueInvalidError(
                f"radius {manual_radius_m} m exceeds cap {ing.aoi_max_radius_m} m",
                detail={"field": "size_value", "value_m": manual_radius_m,
                        "cap_m": ing.aoi_max_radius_m},
            )

    # Exact, case-sensitive header match. No fuzzy matching, no synonyms, no sniffing:
    # fuzzy resolution has exactly one owner (validators.resolve_csv_columns), and
    # a second one here would duplicate it.
    if sizing.size_source == "column":
        headers = attr_header(feats)
        if sizing.size_column not in headers:
            raise SizeColumnNotFoundError(
                f"column {sizing.size_column!r} not found",
                detail={"column": sizing.size_column, "columns": headers},
            )

    quad_segs = int(getattr(ing, "aoi_quad_segs", 32))

    for feat in feats:
        geom_mapping = feat.geometry
        if not geom_mapping:
            continue
        is_point = geom_mapping.get("type") in _POINT_TYPES

        radius_m = None
        if is_point:
            if sizing.size_source == "none":
                _record_geometry_error(
                    feat, "POINT_SIZE_REQUIRED",
                    "this location is a point and needs a size before it can become an area",
                )
                continue
            raw = sizing.size_value if sizing.size_source == "manual" else feat.attrs.get(sizing.size_column)
            if sizing.size_source == "manual":
                radius_m = manual_radius_m
            else:
                try:
                    radius_m = gb.radius_m_from_size(raw, sizing.size_unit)
                except (gb.SizeValueError, gb.SizeUnitError) as e:
                    _record_geometry_error(feat, "SIZE_VALUE_INVALID", str(e))
                    continue
                if radius_m > ing.aoi_max_radius_m:
                    _record_geometry_error(
                        feat, "SIZE_VALUE_INVALID",
                        f"radius {radius_m:.1f} m exceeds cap {ing.aoi_max_radius_m:.0f} m",
                    )
                    continue
        elif buffer_m is None:
            # Polygon + buffer off => unchanged. True no-op: the mapping is not
            # rebuilt, so geometry_geojson stays byte-identical to the source.
            continue

        try:
            built = gb.build_aoi(
                shape(geom_mapping),
                radius_m=radius_m,
                buffer_m=buffer_m,
                quad_segs=quad_segs,
            )
        except gb.PointWithoutSizeError as e:
            _record_geometry_error(feat, "POINT_SIZE_REQUIRED", str(e))
            continue
        except gb.GeometryBuildError as e:
            _record_geometry_error(feat, "SIZE_VALUE_INVALID", str(e))
            continue
        except Exception as e:  # noqa: BLE001 — a shapely failure is per-record, not fatal
            _record_geometry_error(feat, "SIZE_VALUE_INVALID", f"{type(e).__name__}: {e}")
            continue

        if built.is_empty:
            _record_geometry_error(
                feat, "SIZE_VALUE_INVALID", "the derived area came out empty")
            continue

        # Audit trail: the source geometry is recorded, never dropped.
        feat.attrs["_aoi_source_geometry"] = geom_mapping
        shape_kind = ("annulus" if (is_point and buffer_m) else
                      "disc" if is_point else
                      "collar" if buffer_m else "polygon")
        feat.attrs["_aoi_derived"] = {
            "radius_m": radius_m,
            "buffer_m": buffer_m,
            "shape": shape_kind,
            # The analytic area this AOI is supposed to have, recorded at production
            # time as a pure read of the already-computed radius/buffer. It is the second
            # instrument the measurement path (engine.py pixel_area sum) is reconciled
            # against at finalize. None for polygon-derived shapes: a source polygon has no
            # requested size, so there is no analytic target to reconcile with.
            "area_ha_target": _area_ha_target(shape_kind, radius_m, buffer_m),
        }
        feat.geometry = mapping(built)
