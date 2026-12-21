# SPDX-License-Identifier: Apache-2.0

"""Ingest settings: the `ingest:` block of the config.

Upload limits, CSV column names, data-quality validation, field mapping, AOI geometry production, source-CRS
handling and the async upload job queue.
"""
from __future__ import annotations
from pydantic import BaseModel, ConfigDict, Field, model_validator


class AsyncUploadConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")
    enabled: bool = True
    job_backend: str = "inprocess"
    job_store_suffix: str = ".jobs.duckdb"
    max_concurrent_jobs: int = 1
    max_inflight_jobs: int = 32
    progress_flush_ms: int = 500
    job_commit_ttl_s: int = 3600
    job_sweep_interval_s: int = 0
    job_artifact_ttl_s: int = 3600
    # A job still in an active worker state (queued, parsing, awaiting_window, analysing, partial_committing,
    # discarding) whose row has not changed for this many seconds, and whose worker thread is gone, is marked
    # interrupted so it stops blocking reruns of its list. 0 disables the check.
    job_stale_active_s: int = 3600

    @model_validator(mode="after")
    def _validate(self) -> "AsyncUploadConfig":
        if self.job_backend != "inprocess":
            raise ValueError("ingest.async_upload.job_backend must be 'inprocess'")
        if self.max_concurrent_jobs < 1:
            raise ValueError("max_concurrent_jobs must be >= 1")
        if self.max_inflight_jobs < 1:
            raise ValueError("max_inflight_jobs must be >= 1")
        if self.progress_flush_ms < 0:
            raise ValueError("progress_flush_ms must be >= 0")
        if self.job_commit_ttl_s < 0 or self.job_artifact_ttl_s < 0 or self.job_sweep_interval_s < 0:
            raise ValueError("job TTLs/intervals must be >= 0")
        if self.job_stale_active_s < 0:
            raise ValueError("job_stale_active_s must be >= 0")
        return self


class IngestConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")
    max_upload_bytes: int = 10 * 1024 * 1024     # 10 MiB; 413-class cap; config-sourced
    xlsx_max_columns: int = 512                  # 413-class width bound (actual streamed width)
    max_locations: int = 5000                     # per-list feature-count ceiling (413 sibling)
    csv_lat_column: str = "latitude"              # CSV point-geometry lat column (case-sensitive)
    csv_lon_column: str = "longitude"             # CSV point-geometry lon column (case-sensitive)
    csv_wkt_column: str = "geometry"              # CSV WKT polygon column (optional alt to lat/lon)
    upload_enabled: bool = False                  # defense-in-depth switch for POST /api/lists; default off
    kml_enabled: bool = True                      # per-format KML toggle (still behind upload_enabled)

    # --- data-quality validation (advisory) ---
    validation_enabled: bool = True
    validation_fuzzy_field_map: bool = True
    validation_coord_check: bool = True
    validation_self_intersection: bool = True
    validation_land_water: bool = True
    validation_lat_abs_max: float = 90.0
    validation_lon_abs_max: float = 180.0
    land_polygons_path: str = ""                       # "" => bundled default asset
    fuzzy_field_synonyms: dict[str, list[str]] = Field(
        default_factory=lambda: {
            # Suggestion defaults for the area/radius pre-select. latitude/longitude/
            # geometry/id keep their defaults in validators.py and can still be
            # overridden here exactly the same way.
            "size_area": ["area", "area_ha", "hectares", "ha", "plot_area"],
            "size_radius": ["radius", "radius_km", "buffer_radius"],
        }
    )

    # --- manual field-map surface ---
    field_map_ui_enabled: bool = True         # kill-switch; false => silent auto-map
    field_map_sample_rows: int = 50           # sample-value depth for the proposal
    field_map_sample_values: int = 3          # samples shown per column
    field_map_sample_value_max_chars: int = 120
    # Enables the Area/Radius entry surface. The field-map control builds no geometry itself: it posts a
    # SizingSpec and reads the result back through GET /api/geometry/size-readback
    # (guarded by tests/ingest/test_field_map_sizing_linkage.py).
    field_map_size_entry_enabled: bool = True

    # --- Apply the resolver's own name suggestion instead of publishing it and
    # dropping it. Without this the resolver identifies the source's name column,
    # reports it as `suggested_column`, and the list still displays the ROW INDEX.
    # The shipped posture is true (config.yaml / config.example.yaml).
    field_map_name_auto_apply: bool = True

    # --- AOI geometry production (centroid area/radius -> disc; opt-in buffer) ---
    geometry_build_enabled: bool = True
    aoi_quad_segs: int = 32                            # shapely default; lower values visibly polygonize the disc
    # Single owner of the OFFERED unit domain. Area is hectares, radius is kilometres and
    # buffer is metres. This dict is the one assignable source; all surfaced unit lists are
    # derived read-only views, so they cannot diverge.
    aoi_units: dict[str, list[str]] = Field(
        default_factory=lambda: {"area": ["ha"], "radius": ["km"], "buffer": ["m"]}
    )
    aoi_max_radius_m: float = 500_000.0
    aoi_max_buffer_m: float = 500_000.0
    # Whole-file refusal for an all-point list with NO sizing supplied. Defaults to false
    # so existing point lists keep ingesting; turning it on would reject every one of them
    # with a 422. See tests/ingest/test_ingest_contract.py::test_all_point_file_without_sizing_is_422.
    aoi_require_point_size: bool = False

    # --- Area reconciliation: analytic-target-vs-measured deviation threshold ---
    # A produced AOI has an ANALYTIC area (a disc of radius_m is exactly pi*r^2; an annulus
    # is the difference of two such discs) that is INDEPENDENT of the measurement path
    # (engine.py sums `pixel_area` over a center-in raster clip). When the two cannot be
    # reconciled within this fraction, the deviation is logged fail-loud at finalize AND the
    # displayed value is visibly MARKED as not-reconciled — never silently displayed.
    # 0.10 = 10%: comfortably above the bounded rasterization-quantization spread of a
    # ~11-cell-radius disc, far below the 1x1-degenerate-path signature (~-99.7%).
    # Config-sourced: the frontend receives a server-computed verdict, never this number
    # hardcoded (config-over-hardcoding).
    aoi_area_check_warn_pct: float = 0.10

    # --- Source-CRS declaration + reprojection on ingest ---
    # There is no default source CRS anywhere in the stack; the user must declare one
    # (like units, which also have no default; see contract.py).
    source_crs_enabled: bool = True                    # kill-switch for BOTH the accept path and the CRS check
    source_crs_choices: list[str] = Field(default_factory=lambda: [
        "EPSG:4326", "OGC:CRS84", "EPSG:3857", "EPSG:24818",
    ])                                                 # the CRS values offered for declaration
    crs_projected_magnitude_threshold: float = 360.0   # |coord| above this cannot be angular
    crs_hint_min_abs_x: float = 1_000_000.0            # above any UTM easting
    crs_area_margin_deg: float = 2.0                   # widen a CRS area-of-use check by this many degrees

    async_upload: AsyncUploadConfig = AsyncUploadConfig()

    # ── Derived, read-only views over `aoi_units` ─────────────────────────────────
    # Deliberately PROPERTIES, not fields: every existing consumer
    # (`app/ingest/contract.py`, `app/api/routers/geometry.py`) keeps its exact contract
    # with zero call-site churn, while assignment is structurally impossible — a
    # `IngestConfig(aoi_size_units=[...])` kwarg is dropped by `extra="ignore"` instead
    # of quietly becoming a rival source of truth.
    @property
    def aoi_size_units(self) -> list[str]:
        """The flattened SIZE domain: area units then radius units, de-duplicated."""
        out: list[str] = []
        for kind in ("area", "radius"):
            for unit in self.aoi_units.get(kind, []):
                if unit not in out:
                    out.append(unit)
        return out

    @property
    def aoi_buffer_units(self) -> list[str]:
        """The BUFFER domain the API OFFERS for new entry."""
        return list(self.aoi_units.get("buffer", []))

    @property
    def aoi_buffer_accepted_units(self) -> list[str]:
        """Buffer units accepted at validation/conversion time.

        ACCEPTED is intentionally a superset of OFFERED so persisted pre-switch jobs
        tagged with "km" continue to round-trip correctly on the async worker path.
        """
        out: list[str] = []
        for unit in [*self.aoi_buffer_units, "km"]:
            if unit not in out:
                out.append(unit)
        return out

    @model_validator(mode="after")
    def _check_positive_caps(self) -> "IngestConfig":
        if self.max_upload_bytes <= 0:
            raise ValueError(f"ingest.max_upload_bytes must be > 0, got {self.max_upload_bytes}")
        if self.xlsx_max_columns <= 0:
            raise ValueError(f"ingest.xlsx_max_columns must be > 0, got {self.xlsx_max_columns}")
        if self.max_locations <= 0:
            raise ValueError(f"ingest.max_locations must be > 0, got {self.max_locations}")
        if self.aoi_area_check_warn_pct <= 0:
            raise ValueError(
                "ingest.aoi_area_check_warn_pct must be > 0 (a non-positive threshold would "
                f"mark every reconciled value), got {self.aoi_area_check_warn_pct}")
        if self.field_map_sample_value_max_chars <= 0:
            raise ValueError(
                "ingest.field_map_sample_value_max_chars must be > 0, got "
                f"{self.field_map_sample_value_max_chars}"
            )
        if self.crs_area_margin_deg < 0:
            raise ValueError(
                "ingest.crs_area_margin_deg must be >= 0, got "
                f"{self.crs_area_margin_deg}"
            )
        return self
