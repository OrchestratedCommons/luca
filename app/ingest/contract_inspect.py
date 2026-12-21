# SPDX-License-Identifier: Apache-2.0

"""Upload preview and field-map inspection; contract.py re-exports these."""
from __future__ import annotations
from app.config import AppConfig
from app.ingest.contract_gates import (
    INTRINSIC_GEOMETRY_FORMATS,
    _apply_data_quality,
    _record_status,
    _validate_feature_gates,
    _validate_file_gates,
)
from app.ingest.contract_geometry import _apply_geometry_build
from app.ingest.contract_types import UploadPreview, _typed_parse_errors, attr_header, coerce_field_map
from app.ingest.reader import Feature, _xlsx_sheet_rows
from app.ingest.readers import detect_format as _detect_format


def preview_and_report(path: str, cfg: AppConfig, sizing=None, field_map=None,
                       source_crs=None, geometry_source=None) -> UploadPreview:
    """Deterministic pre-commit preview: gates 1-7 only, no DB writes/analysis.

    The raw manual field map is coerced by the shared helper the commit path
    uses, so preview and commit cannot disagree about an override. The
    SizingSpec is applied by the same gate-4.5 helper the commit path calls.
    """
    overrides = coerce_field_map(field_map)
    _validate_file_gates(path, cfg)
    fmt = _detect_format(path)

    with _typed_parse_errors(path):
        feats, counts = _parse_dispatch_counted(
            fmt,
            path,
            cfg,
            overrides,
            source_crs,
            geometry_source=geometry_source,
        )

    _validate_source_crs_gate(feats, cfg)          # Gate 4.4 — strictly before 4.5
    _apply_geometry_build(feats, cfg, sizing)      # Gate 4.5 — before 5/6/7
    _validate_feature_gates(feats, cfg)
    _apply_data_quality(feats, cfg)
    records = [_record_status(f) for f in feats]
    ok = sum(1 for r in records if r.status == "ok")
    err = sum(1 for r in records if r.status == "error")

    return UploadPreview(
        rows_in_file=counts.rows_in_file,
        rows_parsed=counts.rows_parsed,
        rows_dropped_pre_parse=counts.rows_dropped_pre_parse,
        records=records,
        locations_ok=ok,
        locations_error=err,
    )


def intrinsic_field_map_proposal(
    feats: list[Feature],
    cfg: AppConfig,
    overrides: dict[str, str] | None = None,
) -> dict:
    """Build an inspect proposal for formats whose geometry is intrinsic to the file."""
    from app.ingest.validators import describe_field_map_targets, propose_field_map

    header = attr_header(feats)
    limit = max(0, int(cfg.ingest.field_map_sample_rows))
    rows = [feat.attrs for feat in feats[:limit]]
    proposal = propose_field_map(
        header,
        cfg.ingest,
        rows,
        overrides=overrides,
        fuzzy=bool(cfg.ingest.validation_fuzzy_field_map),
        ef_latest_year=cfg.analysis.loss_year_max,
        geometry_rows=[],
    )
    proposal["geometry_source"] = "file"

    # Intrinsic files do not apply CSV geometry mapping, and ingest
    # still derives names via _feature_name even when no id/name column mapped.
    # Remove resolver notes that would describe those CSV-only outcomes as applied.
    proposal["notes"] = [
        note
        for note in proposal.get("notes", [])
        if note.get("code") not in {"FIELD_MAP_APPLIED", "FIELD_MAP_UNMAPPED"}
    ]

    descriptors = describe_field_map_targets("file")
    proposal["targets"] = [
        {
            **target,
            "required": bool(descriptors.get(target["target"], {}).get("required", False)),
            "group": descriptors.get(target["target"], {}).get("group"),
        }
        for target in proposal["targets"]
        if descriptors.get(target["target"], {}).get("group") != "geometry"
    ]
    proposal["size_entry_enabled"] = bool(cfg.ingest.field_map_size_entry_enabled)
    return proposal


def propose_field_map_for_file(path: str, cfg: AppConfig) -> dict:
    """The inspect step, ingest-layer side.

    Runs the same file gates as a real upload, then asks the one resolver what it
    proposes for this file's header.
    """
    import csv as _csv

    from app.ingest.validators import describe_field_map_targets, propose_field_map

    _validate_file_gates(path, cfg)
    fmt = _detect_format(path)

    if fmt in INTRINSIC_GEOMETRY_FORMATS:
        with _typed_parse_errors(path):
            feats, _counts = _parse_dispatch_counted(fmt, path, cfg)
        proposal = intrinsic_field_map_proposal(feats, cfg)
        proposal["format"] = fmt
        proposal["supported"] = True
        return proposal

    if fmt not in ("csv", "xlsx"):
        # Unreachable for registered formats: _detect_format() only returns
        # shapefile/geojson/csv/kml/xlsx, and intrinsic formats returned above.
        return {"format": fmt, "supported": False}

    limit = max(0, int(cfg.ingest.field_map_sample_rows))
    with _typed_parse_errors(path):
        if fmt == "csv":
            with open(path, newline="", encoding="utf-8-sig") as fh:
                reader = _csv.DictReader(fh)
                header = list(reader.fieldnames or [])
                all_rows = list(reader)
        else:
            with _xlsx_sheet_rows(
                path,
                max_columns=cfg.ingest.xlsx_max_columns,
            ) as (header, row_iter):
                all_rows = list(row_iter)
    rows = all_rows[:limit]

    proposal = propose_field_map(
        header,
        cfg.ingest,
        rows,
        fuzzy=bool(cfg.ingest.validation_fuzzy_field_map),
        ef_latest_year=cfg.analysis.loss_year_max,
        geometry_rows=all_rows,
    )
    descriptors = describe_field_map_targets(proposal.get("geometry_source"))
    proposal["targets"] = [
        {
            **target,
            "required": bool(descriptors.get(target["target"], {}).get("required", False)),
            "group": descriptors.get(target["target"], {}).get("group"),
        }
        for target in proposal["targets"]
    ]
    proposal["format"] = fmt
    proposal["supported"] = True
    proposal["size_entry_enabled"] = bool(cfg.ingest.field_map_size_entry_enabled)
    return proposal


# Bound at the bottom: contract.py loads this module while it is still initialising, and these names are only
# needed when the functions run.
from app.ingest.contract import _parse_dispatch_counted, _validate_source_crs_gate  # noqa: E402
