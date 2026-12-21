# SPDX-License-Identifier: Apache-2.0
# Adapted from post2020.py in World Resources Institute's GNW Self-Hosted
# Monitoring scripts (https://github.com/wri/gnw-self-hosted-monitoring),
# licensed under Apache-2.0. Modified for LUC Analytics; see NOTICE.
# Alignment with the upstream script: app/core/wri_alignment.py

"""app.core.models: result models (pydantic v2), adapted from post2020.py (WRI GNW Self-Hosted Monitoring).

Post2020Result / AlertsResult / RunManifest. These models drive the DuckDB DDL, the CSV
column order and the engine output, so there is one source of truth. No excluded metrics
appear here (neutral language).

Two fields go beyond the original script's output: `name` (the script derives a name and the
CSV needs it) and `wall_time_s` (per-location wall time; RunManifest has no per-location slot).
"""
from __future__ import annotations
from typing import Literal, Optional
from datetime import datetime
from pydantic import BaseModel, Field


class Post2020Result(BaseModel):
    location_id: int
    name: str
    status: Literal["ok", "error"]
    error: Optional[str] = None
    total_area_ha: float = 0.0
    sbtn_area_ha: float = 0.0
    jrc_area_ha: float = 0.0
    sbtn_loss_ha: float = 0.0
    jrc_loss_ha: float = 0.0
    sbtn_loss_by_year: dict[int, float] = Field(default_factory=dict)   # {2021:.., 2025:..}
    jrc_loss_by_year: dict[int, float] = Field(default_factory=dict)
    driver_area_ha: dict[str, float] = Field(default_factory=dict)      # keys=DRIVER_KEYS
    geometry_geojson: Optional[dict] = None
    # Area reconciliation. `area_ha_target` is the ANALYTIC area of a produced AOI
    # (disc/annulus from the requested size); `area_deviation` is the SIGNED fraction
    # (measured - target)/target. Both are None when there is no analytic target (a source
    # polygon has no requested size) — which is exactly the no-mark case downstream.
    area_ha_target: Optional[float] = None
    area_deviation: Optional[float] = None
    wall_time_s: float = 0.0


class AlertsResult(BaseModel):
    location_id: int
    name: str
    status: Literal["ok", "error"]
    error: Optional[str] = None
    total_area_ha: float = 0.0
    alert_area_ha: float = 0.0          # confidence >= 3 (high and highest merged)
    sbtn_alert_area_ha: float = 0.0
    jrc_alert_area_ha: float = 0.0
    window: dict = Field(default_factory=dict)   # {start_date, confidence_min}
    area_ha_target: Optional[float] = None       # see Post2020Result
    area_deviation: Optional[float] = None       # signed fraction
    wall_time_s: float = 0.0


class AlertsDayBin(BaseModel):
    location_id: int
    day_number: int                 # days since _ALERTS_EPOCH (2014-12-31), in-window only
    alert_area_ha: float = 0.0
    sbtn_alert_area_ha: float = 0.0
    jrc_alert_area_ha: float = 0.0


class EfResult(BaseModel):
    """One location's emissions-factor inputs: the pixel-centre area, the per-gas, per-loss-year emissions
    (EfLossYearBin; the per-year view, map and exports) and the per-gas, per-target-year exact weighted sums
    (the factors, app.results.ef_factors)."""
    location_id: int
    name: str
    status: Literal["ok", "error"]
    error: Optional[str] = None
    total_area_ha: float = 0.0          # ALL AOI pixels, full precision (rounded only when a factor is formed)
    outside_tcl_coverage: bool = False  # the AOI has no filtered-loss coverage at all
    target_year_sums: dict[str, dict[int, float]] = Field(default_factory=dict)  # {gas: {year: mgco2e}}
    area_ha_target: Optional[float] = None       # see Post2020Result
    area_deviation: Optional[float] = None       # signed fraction
    wall_time_s: float = 0.0
    commodity: Optional[str] = None              # the location's commodity as displayed
    commodity_code: Optional[str] = None         # MapSPAM 4-character crop code, when the commodity has one


class EfLossYearBin(BaseModel):
    location_id: int
    gas: Literal["co2", "ch4", "n2o"]
    loss_year: int                  # calendar year of the loss (2001..)
    mgco2e: float = 0.0             # sum(emissions x pixel area)/1e4, full precision


class RunManifest(BaseModel):
    run_id: str                          # ULID
    input_file: str
    analysis: Literal["post2020", "alerts"] = "post2020"
    started: datetime
    finished: Optional[datetime] = None
    dataset_versions: dict[str, dict] = Field(default_factory=dict)
    locations_ok: int = 0
    locations_error: int = 0
    window_start_date: Optional[str] = None
    window_start_mode: Optional[str] = None
    window_end_date:   Optional[str] = None
    window_end_mode:   Optional[str] = None


class JobRecordRow(BaseModel):
    load_order: int
    name: str
    phase: Literal["parse", "analysis"]
    status: Literal["ok", "error"]
    error_code: Optional[str] = None
    error_codes: Optional[list[str]] = None
    explanation: Optional[str] = None
    warnings: Optional[list[dict]] = None


class JobRecord(BaseModel):
    job_id: str
    list_id: str
    state: str
    list_name: Optional[str] = None
    commodity: Optional[str] = None
    records_total: int = 0
    records_processed: int = 0
    locations_ok: int = 0
    locations_error: int = 0
    run_id: Optional[str] = None
    run_db_path: Optional[str] = None
    tmp_path: Optional[str] = None
    window_json: Optional[str] = None
    list_status: Optional[str] = None
    error_code: Optional[str] = None
    error_message: Optional[str] = None
    error_detail: Optional[dict] = None
    # These trailing persisted declaration columns are append-only and ordered
    # deterministically in app/ingest/jobstore.py.
    sizing_json: Optional[str] = None      # per-upload SizingSpec, persisted
    field_map_json: Optional[str] = None   # the user's manual source->destination map
    source_crs: Optional[str] = None       # caller-declared source CRS (never inferred)
    geometry_source: Optional[str] = None  # caller-declared geometry source (point|wkt)
    analyses_ef: bool = False              # the list opted in to the emissions-factor analysis
    ef_processed: Optional[int] = None     # EF pass progress (null = not started / legacy row)
    ef_total: Optional[int] = None


class GridCell(BaseModel):
    """One cell of a map grid: its index, position on the lattice and bounds [west, south, east, north].

    Lives in the core because the grid maths builds these; the API schemas re-export it."""

    index: int
    col: int
    row: int
    bounds: list[float]
