# SPDX-License-Identifier: Apache-2.0

"""File- and feature-level ingest gates, advisory data-quality pass and per-record status."""
from __future__ import annotations
import os

from app.config import AppConfig
from app.ingest.contract_types import (
    EmptyListError,
    FileTooLargeError,
    NoValidGeometryError,
    RecordStatus,
    TooManyLocationsError,
)
from app.ingest.reader import Feature


def _validate_file_gates(path: str, cfg: AppConfig) -> None:
    """File-level gates (byte guards, no parse). Gate 1: existence — raises stdlib
    FileNotFoundError (caller precondition, NOT taxonomy). Gate 2: size cap + zip-bomb
    uncompressed cap (413) — raises FileTooLargeError. Config-sourced caps; no parse."""
    # Gate 1: existence (precondition, NOT taxonomy)
    if not os.path.exists(path):
        raise FileNotFoundError(path)

    # Gate 2: size cap (413) before any parse — config-sourced.
    size = os.path.getsize(path)
    if size > cfg.ingest.max_upload_bytes:
        raise FileTooLargeError(
            f"upload {size} bytes exceeds cap {cfg.ingest.max_upload_bytes}",
            detail={"size": size, "cap": cfg.ingest.max_upload_bytes})

    if path.lower().endswith((".zip", ".xlsx")):
        import zipfile
        try:
            with zipfile.ZipFile(path) as z:
                uncompressed = sum(info.file_size for info in z.infolist())
            if uncompressed > cfg.ingest.max_upload_bytes:
                raise FileTooLargeError(
                    f"uncompressed {uncompressed} bytes exceeds cap {cfg.ingest.max_upload_bytes}",
                    detail={"compressed": size, "uncompressed": uncompressed, "cap": cfg.ingest.max_upload_bytes})
        except zipfile.BadZipFile:
            pass


def _validate_feature_gates(feats: list[Feature], cfg: AppConfig) -> list[Feature]:
    """Feature-level gates on an already-parsed list. Gate 5: emptiness (422) ->
    EmptyListError. Gate 6: count cap (413 sibling) -> TooManyLocationsError. Gate 7:
    whole-file geometry validity (422) -> NoValidGeometryError. Returns feats unchanged
    on pass; the preview and commit paths reuse this same gate set."""
    # Gate 5: emptiness (422) — path-free message (feature layer has no path)
    if not feats:
        raise EmptyListError("no valid features")

    # Gate 6: count cap (413 sibling)
    if len(feats) > cfg.ingest.max_locations:
        raise TooManyLocationsError(
            f"{len(feats)} locations exceeds cap {cfg.ingest.max_locations}",
            detail={"count": len(feats), "cap": cfg.ingest.max_locations})

    # Gate 7: whole-file geometry validity (422) — per-location tolerance retained
    if all(f.geometry is None for f in feats):
        raise NoValidGeometryError(f"no valid geometry in any of {len(feats)} features")

    return feats


INTRINSIC_GEOMETRY_FORMATS = frozenset({"geojson", "kml", "shapefile"})


def _default_land_path() -> str:
    import os

    return os.path.join(os.path.dirname(__file__), "assets", "ne_10m_land.geojson")


def _apply_data_quality(feats: list[Feature], cfg: AppConfig) -> None:
    """Run the advisory validators over features in place; never raises."""
    ing = cfg.ingest
    if not getattr(ing, "validation_enabled", False):
        return

    from app.ingest.validators import load_land_index, validate_feature

    land_index = None
    if getattr(ing, "validation_land_water", False):
        path = ing.land_polygons_path or _default_land_path()
        land_index = load_land_index(path)

    for feat in feats:
        try:
            new = validate_feature(feat, ing, land_index)
        except Exception:  # noqa: BLE001
            new = []
        if new:
            feat.attrs.setdefault("_validation_warnings", []).extend(new)


def _record_status(feat: Feature) -> RecordStatus:
    warnings = feat.attrs.get("_validation_warnings") or None
    if feat.geometry is None:
        code = feat.attrs.get("_ingest_error_code") or "GEOMETRY_INVALID"
        return RecordStatus(
            load_order=feat.location_id,
            name=feat.name,
            status="error",
            error_code=code,
            error_codes=feat.attrs.get("_ingest_error_codes") or [code],
            explanation=str(feat.attrs.get("_ingest_error") or "invalid or missing geometry"),
            warnings=warnings,
        )
    return RecordStatus(
        load_order=feat.location_id,
        name=feat.name,
        status="ok",
        error_code=None,
        error_codes=None,
        explanation=None,
        warnings=warnings,
    )
