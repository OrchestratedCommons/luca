# SPDX-License-Identifier: Apache-2.0
"""Characterization: a one-axis point declaration is completed by resolver defaults.

This records current behavior; it does not claim the behavior is desirable.
"""
from __future__ import annotations

from pathlib import Path

from app.config import AppConfig, DatasetConfig, IngestConfig, OutputConfig
from app.ingest.contract import validate_and_read

ROOT = Path(__file__).resolve().parents[2]
GS_DUAL = ROOT / 'tests' / 'fixtures' / 'geometry_source' / 'GS_dual_source.csv'


def _cfg(tmp_path: Path) -> AppConfig:
    return AppConfig(
        datasets=DatasetConfig(
            root='/tmp/none',
            uris={
                'pixel_area': 'pixel_area.zarr',
                'sbtn_area': 'sbtn_area.zarr',
                'jrc_area': 'jrc_area.zarr',
                'int_dist': 'int_dist.zarr',
                'tcl_drivers': 'tcl_drivers.zarr',
                'tcl_year': 'tcl_year.zarr',
            },
        ),
        output=OutputConfig(duckdb_path=str(tmp_path / 'display.duckdb')),
        ingest=IngestConfig(upload_enabled=True),
    )


def _coords_from_feats(feats):
    out: list[tuple[float, float] | None] = []
    for feat in feats:
        if feat.geometry is None:
            out.append(None)
            continue
        x, y = feat.geometry['coordinates']
        out.append((float(x), float(y)))
    return out


def test_partial_point_declaration_is_completed_by_resolver(tmp_path):
    feats = validate_and_read(
        str(GS_DUAL),
        _cfg(tmp_path),
        field_map={'latitude': 'latitude'},
        geometry_source='point',
    )

    # Characterization: user declared only one axis, resolver still derives the other
    # from exact-synonym mapping and ingest proceeds with point geometry.
    assert _coords_from_feats(feats) == [(1.0, 1.0), (3.0, 3.0)]
