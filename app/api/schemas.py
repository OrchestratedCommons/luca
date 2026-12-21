# SPDX-License-Identifier: Apache-2.0
"""API wire models. Models live in the schemas_* modules and are re-exported here, so `schemas.X` works for all of them."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.config import (
    HYSTERESIS_ZOOM_DEFAULT,
    PROJECTION_M_PER_PX_Z0_DEFAULT,
    RENDER_BAND_DEFAULTS,
    SUPPORTED_ZOOM_DOMAIN,  # noqa: F401  # re-export
    VIZ_TIER_FACTOR_DEFAULTS,
    RenderBand,
)
from app.tier_contract import DRAW_FLOOR_CSS_PX
from app.api.schemas_versions import DatasetVersionItem  # noqa: F401
from app.results.viz_status_vocab import ALL_FAILURE_REASONS, IDLE_REASONS
from app.api.schemas_lists import (  # re-export
    DataUsedProfile,
    DataUsedLine,
    DataUsed,
    UpdateInProgress,
    ListMeta,
    S3ReadsDataset,
    S3ReadsPart,
    S3Reads,
    RerunSource,
    RerunDataset,
    RerunEstimateDataset,
    RerunEstimate,
    RerunPreview,
    RerunRequest,
    RerunAccepted,
    YieldImportPreview,
    YieldImportCommitted,
    ExportPermission,
    UploadResult,
    RecordPreviewItem,
    UploadPreviewResponse,
    FieldMapTarget,
    FieldMapSizeSuggestion,
    FieldMapProposal,
    UploadJobAccepted,
    RecordReportItem,
    AnalysisProgressItem,
    UploadJobStatus,
)
from app.api.schemas_settings import (  # re-export
    IdentifierFieldDescriptor,
    AuthenticatorFieldDescriptor,
    CredentialFieldDescriptor,
    MasterKeyStatusItem,
    CredentialSourceState,
    CredentialSourceMode,
    CredentialResolutionState,
    CredentialNameSlot,
    CredentialSourceRow,
    CredentialSkippedSource,
    CredentialStatusItem,
    CredentialStatusUpdate,
    CredentialRemoveResult,
    CredentialSourceUpdate,
    CredentialNamesUpdate,
    CredentialRemoveRequest,
    CredentialStatusList,
    ProviderStatus,
    ProviderStatusList,
    StoreCredentialRequest,
    StoreCredentialResult,
    ProviderProbeRequest,
    ProviderProbeResult,
    MemorySharesView,
    MemorySettingsResponse,
    MemorySettingsUpdate,
    LocalDataKind,
    LocalDataMaxSource,
    LocalDataEntry,
    LocalDataResponse,
    LocalDataDeleteRequest,
    LocalDataDeleteResult,
    LocalDataMaxSizeUpdate,
)
from app.api.schemas_sources import (  # re-export
    SourceConfigRequest,
    LocalCopySummary,
    UpstreamState,
    UpstreamStatus,
    DatasetVersionList,
    SourceSelectRequest,
    SourceAdoptRequest,
    ProfileDatasetEntry,
    ProfilePayload,
    DatasetProfile,
    ProfileActive,
    DatasetProfileList,
    ProfileSaveRequest,
    ProfileNameRequest,
    ProfileRenameRequest,
    ProfileApplyRequest,
    ProfilePlanItem,
    ProfilePlan,
    ProfileApplyResult,
    SourceConfigItem,
    FsEntry,
    FsListResponse,
    DownloadPreflightResponse,
    SourceSizeResponse,
    SourceDownloadRequest,
    SourceDownloadJob,
    SourceUpdateEntry,
    SourceUpdateMove,
    SourceUpdatesResponse,
    SourceUpdatesResponseWithList,
    SourceUpdatePlanItem,
    SourceUpdatePlan,
    SourceUpdateAllRequest,
    SourceUpdateAllResult,
    SourceConfigList,
    SourceConfigResult,
    SourceProbeResult,
    SourceProbeRequest,
    S3CredentialCheckRequest,
    S3CredentialSaveRequest,
    S3CredentialCheckResult,
    UpstreamReadRequest,
    UpstreamEntryItem,
    UpstreamReadResult,
)
from app.api.schemas_grid import (  # re-export
    PolygonsOverlayItem,
    PolygonsOverlayResponse,
    PreflightResponse,
    RenderLayer,
    RenderResponse,
    TierLevel,
    TierAvailableResponse,
    TierFetchResponse,
    GridCell,
    GridLayerValues,
    SERVED_GRID_STATES,
    NON_SERVED_GRID_STATES,
    UnservableReason,
    zoom_in_wire_domain,
    BindingTerm,
    GridCellsResponse,
)


# The per-analysis wire state is a TYPED enum that RESERVES `out_of_coverage` and `sub_pixel`
# beside the gate states, so two DIFFERENT empty results (outside coverage vs sub-pixel
# features) can never collapse into one generic empty later. Only the gate states are
# populated today: the two reserved values are never produced and no discrimination logic
# exists; they are reserved so adding it later is a value, not a shape change.
# Mirrors web/src/types/results.ts VizStatusValue.
# A reserved value must either be wired (a producer emits it) or be removed from the enum.
# `undetermined` is a read-only value meaning "could not determine the state"; it is never
# a gate state (VizGateState is untouched).
WireState = Literal[
    "Idle",
    "Requested",
    "Processing",
    "Complete",
    "Failed",
    "Stale",
    "out_of_coverage",  # RESERVED (not produced yet)
    "sub_pixel",  # RESERVED (not produced yet)
    "undetermined",
]

class Post2020Row(BaseModel):
    location_id: int
    name: str | None = None
    load_order: int | None = None
    status: str = "ok"
    error: str | None = None
    centroid_lat: float | None = None
    centroid_lon: float | None = None
    total_area_ha: float | None = None
    sbtn_area_ha: float | None = None
    jrc_area_ha: float | None = None
    sbtn_loss_ha: float | None = None
    jrc_loss_ha: float | None = None
    sbtn_loss_by_year: dict[int, float] | None = None
    jrc_loss_by_year: dict[int, float] | None = None
    driver_perm_agric_ha: float | None = None
    driver_hard_commod_ha: float | None = None
    driver_shift_cult_ha: float | None = None
    driver_logging_ha: float | None = None
    driver_wildfire_ha: float | None = None
    driver_settle_infra_ha: float | None = None
    driver_other_nat_ha: float | None = None
    dominant_driver: str | None = None
    dominant_driver_key: str | None = None   # winning enum key (None for none-detected / tie)
    dominant_share: float | None = None
    is_mixed: bool | None = None
    is_none: bool | None = None
    is_tie: bool | None = None
    sbtn_flag: bool | None = None        # area>0 predicate
    jrc_flag: bool | None = None
    # --- area reconciliation ---------------------------------------------------
    # `area_ha_target` = analytic area of the produced AOI; `area_deviation` = signed
    # fraction (measured - target)/target. Both null when there is no analytic target.
    # `area_not_reconciled` is the SERVER-COMPUTED verdict against
    # `ingest.aoi_area_check_warn_pct` — served precomputed so the frontend never carries
    # the threshold (config-over-hardcoding).
    area_ha_target: float | None = None
    area_deviation: float | None = None
    area_not_reconciled: bool | None = None
    wire_state: WireState | None = None
    excluded_count: int | None = None
    aggregate_scope: Literal["all", "disclosed_subset"] | None = None
    percent_computable: float | None = None
    error_code: str | None = None
    explanation: str | None = None

class Post2020Response(BaseModel):
    list_id: str
    aggregate: Post2020Row | None = None
    rows: list[Post2020Row] = []
    locations_ok: int | None = None
    locations_error: int | None = None
    # Members not finished yet (or unresolved), the same meaning as AlertsResponse.pending: a row that finished
    # in error is not pending; it is left out of the aggregate's totals and counted in `aggregate.excluded_count`.
    pending: int | None = None
    total: int | None = None
    post2020_analysis_date: str | None = None     # renamed provenance (lists.processed_date source unchanged)
    post2020_dataset_version: str | None = None  # renamed provenance (lists.dataset_version source unchanged)

class EfGases(BaseModel):
    total: float
    co2: float
    ch4: float
    n2o: float


class EfRow(BaseModel):
    """One location's emissions factor for the selected year (MgCO2e per Mg production). Every numeric field is None
    while the location is `pending`; `ef` is None unless `status` is `ok`."""
    location_id: int
    name: str | None = None
    load_order: int | None = None
    wire_state: WireState | None = None
    commodity: str | None = None           # display text; the MapSPAM code, when it has one, is `commodity_code`
    commodity_code: str | None = None
    status: Literal["ok", "yield_needed", "error", "pending"] = "pending"
    error: str | None = None
    total_area_ha: float | None = None
    yield_kg_ha: float | None = None
    production_mg: float | None = None
    ef: EfGases | None = None
    outside_tcl_coverage: bool = False


class EfResponse(BaseModel):
    list_id: str
    years_processed: list[int] = []      # descending
    year: int | None = None
    # No aggregate: a factor is per location and is never summed or averaged. Here `locations_ok` counts finished
    # locations that are not in error (a `yield_needed` one is finished) and `pending` those not finished yet.
    locations_ok: int | None = None
    locations_error: int | None = None
    pending: int | None = None
    total: int | None = None
    ef_analysis_date: str | None = None
    ef_dataset_version: str | None = None
    rows: list[EfRow] = []


class EfYieldPatch(BaseModel):
    year: int
    yield_kg_ha: float


class AlertsRow(BaseModel):
    location_id: int
    name: str | None = None
    load_order: int | None = None
    status: str = "ok"
    error: str | None = None
    centroid_lat: float | None = None     # from v_post2020_display LEFT JOIN
    centroid_lon: float | None = None
    total_area_ha: float | None = None
    sbtn_area_ha: float | None = None            # from v_post2020_display LEFT JOIN
    jrc_area_ha: float | None = None
    alert_area_ha: float | None = None
    sbtn_alert_area_ha: float | None = None
    jrc_alert_area_ha: float | None = None
    window_start: str | None = None
    window_start_mode: str | None = None
    window_end: str | None = None
    window_end_mode: str | None = None
    area_ha_target: float | None = None        # see Post2020Row
    area_deviation: float | None = None
    area_not_reconciled: bool | None = None          # server-computed verdict
    wire_state: WireState | None = None
    excluded_count: int | None = None
    aggregate_scope: Literal["all", "disclosed_subset"] | None = None
    percent_computable: float | None = None
    error_code: str | None = None
    explanation: str | None = None

    @field_validator("window_end_mode")
    @classmethod
    def _reader_end_mode(cls, value):
        """The stored mode may be 'open'/'open_run_date'; a reader sees the base vocabulary 'auto'."""
        return "auto" if value in ("open", "open_run_date") else value

class AlertsWindowMeta(BaseModel):
    start_date: str | None = None
    start_mode: str | None = None
    end_date: str | None = None
    end_mode: str | None = None
    floor: str | None = None
    stamp: str | None = None
    # WHERE the end bound came from: 'declared' (the current coverage date: every stored row is an open
    # run and its stored end still matches the coverage chain) | 'config' (any non-data bound: a stale or
    # older stored end, day bins only, or no results yet) | 'custom' (an explicit configured date). Only
    # a 'declared' bound may be captioned as "latest available data" (F-1 honesty). These wire values are
    # unchanged, so every existing caption reader stays honest without a UI change.
    stamp_source: str | None = None

class AlertsResponse(BaseModel):
    list_id: str
    aggregate: AlertsRow | None = None
    rows: list[AlertsRow] = []
    window: AlertsWindowMeta | None = None
    # The same terminal-row split Post2020Response already carries, so the "All locations" row
    # can label finished-in-error rows truthfully instead of as pending. `pending` counts genuinely-unfinished
    # members only (`queries.classify()` puts FAILED members in ALERTS_CLASS_EXCLUDED, never ALERTS_CLASS_PENDING);
    # Post2020Response.pending now means the same, and both aggregates come from `queries.aggregate_verdict()`.
    locations_ok: int | None = None
    locations_error: int | None = None
    pending: int | None = None
    total: int | None = None
    alerts_analysis_date: str | None = None    # per-analysis provenance (lists.processed_date source unchanged)
    alerts_dataset_version: str | None = None  # per-analysis provenance (lists.dataset_version source unchanged)

class LocationDetail(BaseModel):
    location_id: int
    name: str | None = None
    load_order: int | None = None       # superset field (from post2020 row)
    status: str | None = None           # superset field
    annotation: str | None = None          
    total_area_ha: float | None = None
    centroid_lat: float | None = None
    centroid_lon: float | None = None
    post2020_analysis_date: str | None = None    # per-analysis provenance
    post2020_dataset_version: str | None = None
    sbtn_area_ha: float | None = None           # superset field
    jrc_area_ha: float | None = None
    loss_by_year_sbtn: dict[int, float] | None = None
    loss_by_year_jrc: dict[int, float] | None = None
    drivers: dict[str, float] | None = None
    dominant_driver: str | None = None  # from _attach_dominant
    dominant_driver_key: str | None = None  # winning enum key (None for none-detected / tie)
    dominant_share: float | None = None
    # `dominant_driver_key` is None for BOTH no-dominant-driver states
    # ('None detected' AND 'Mixed (tie)'), so these flags are the only thing that tells
    # them apart.
    is_mixed: bool | None = None
    is_none: bool | None = None
    is_tie: bool | None = None
    alerts_analysis_date: str | None = None     # per-analysis provenance
    alerts_dataset_version: str | None = None
    data_used: DataUsed | None = None           # the PDF "Data used" block
    data_used_ef: DataUsed | None = None        # the EF analysis' "Data used" block (ef-only datasets); None without ef
    alerts_wire_state: WireState | None = None
    post2020_wire_state: WireState | None = None
    alert_area_ha: float | None = None
    sbtn_alert_area_ha: float | None = None
    jrc_alert_area_ha: float | None = None
    window_start: str | None = None
    window_end: str | None = None
    # The list's ONE resolved alerts window (the same resolution the alerts tab shows) and where its end came
    # from: the map/drawer/PDF captions read these, so an older stored end is never captioned as latest data.
    alerts_window_start: str | None = None
    alerts_window_end: str | None = None
    alerts_stamp_source: str | None = None
    geometry_geojson: dict | None = None
    area_ha_target: float | None = None        # see Post2020Row
    area_deviation: float | None = None
    area_not_reconciled: bool | None = None          # server-computed verdict

class HealthResponse(BaseModel):
    status: str                 # 'ok' | 'degraded'
    duckdb_present: bool
    list_count: int
    message: str
    parity_state: str = "production"   # machine flag; the human string is `message`
    async_uploads_ok: bool = True
    # closed tokens, never exception text: 'ok' | 'db_missing' | 'db_busy' | 'db_unavailable'
    db: str = "ok"
    # each background worker's health flag: uploads, downloads, viz_drain, viz_executor
    workers: dict[str, bool] = Field(default_factory=dict)


class RenameListRequest(BaseModel):
    name: str


class UpdateLocationRequest(BaseModel):
    name: str | None = None
    annotation: str | None = None


class MutationResult(BaseModel):
    ok: bool = True
    message: str | None = None


VizStatusValue = Literal[
    "Idle", "Requested", "Processing", "Complete", "Failed", "Stale", "undetermined"
]

# The failure-reason field is a Literal over ALL_FAILURE_REASONS, DERIVED from the
# tuple (never hand-typed) so a member added in one place cannot be missing in the other.
# `app.api.schemas -> app.results.viz_status_vocab` is a forward layer edge of the kind
# queries.py already relies on; the reverse (app.results -> app.api) edge is forbidden.
# The wire field carries the UNION of the two closed reasons: a Failed row carries an
# ALL_FAILURE_REASONS value and an Idle-with-a-reason row carries an IDLE_REASONS one, and
# the two sets are disjoint.
FailureReason = Literal[*ALL_FAILURE_REASONS, *IDLE_REASONS]


class VizStatusResponse(BaseModel):
    list_id: str
    location_id: int
    viz_status: VizStatusValue
    sort_rank: int
    est_bytes: int
    budget_bytes: int
    footprint_state: Literal["within", "near", "beyond"]
    error_message: str | None = None
    # Closed to the ALL_FAILURE_REASONS / IDLE_REASONS vocabulary. Optional with a default so
    # the client contract widens rather than breaks. One field, one meaning: the reason a
    # row is not Ready.
    failure_reason: FailureReason | None = None
    # The pinned version's date for an Idle `version_unavailable:<cause>` row. Additive
    # and defaulted, so every existing caller is unaffected.
    version_date: str | None = None
    updated_at: str | None = None


class VizStatusMutationResult(BaseModel):
    ok: bool
    viz_status: VizStatusValue
    sort_rank: int
    # The mutation result reports the SAME derived read as the routes -- an
    # old-contract Complete row reads Idle `format_changed` here too, so a refused mutation
    # never answers with a Ready claim the read routes would deny.
    failure_reason: FailureReason | None = None
    message: str | None = None


class VizStatusRowItem(BaseModel):
    location_id: int
    viz_status: VizStatusValue
    sort_rank: int
    error_message: str | None = None
    failure_reason: FailureReason | None = None
    version_date: str | None = None
    updated_at: str | None = None


class VizStatusListResponse(BaseModel):
    list_id: str
    rows: list[VizStatusRowItem]


class MetaResponse(BaseModel):
    loss_years: list[int]
    driver_keys: list[str]
    driver_labels: dict[str, str]
    none_floor_ha: float
    mixed_threshold: float
    show_eudr_badge: bool = False
    # The GET-payload memory tree (incl. max_cells_native_min), so the
    # client derives rather than hardcodes. `None` while the boot window / a fetch failure
    # has no loaded config: the client MUST distinguish "not yet loaded" from "loaded" and
    # MUST NEVER render a number it did not receive (no baked-in fallback). Defaulted, so
    # additive. Same schema as GET /api/settings/memory, so the byte
    # figure Settings shows and /api/meta publishes cannot disagree.
    memory: "MemorySettingsResponse | None" = None
    # ── the tiered-rendering surface. Defaulted, so additive. The defaults REFERENCE
    # config.py's declarations rather than restating the numbers: projection 156543.03
    # and the band table live in exactly ONE place, and MetaResponse reads it.
    render_bands: list[RenderBand] = Field(
        default_factory=lambda: [RenderBand(**b) for b in RENDER_BAND_DEFAULTS]
    )
    hysteresis_zoom: float = HYSTERESIS_ZOOM_DEFAULT
    projection_m_per_px_z0: float = PROJECTION_M_PER_PX_Z0_DEFAULT
    # The OFFERED unit domain, straight from `IngestConfig.aoi_units`. Published so
    # the web renders units from the API instead of hardcoding a rival list: the UI
    # cannot say metres are gone while the backend still accepts them if it has no
    # list of its own to drift from.
    units: dict[str, list[str]] = Field(default_factory=dict)
    # ── the grid store's client surface, on the endpoint the client already calls.
    # Defaulted, so additive; the defaults READ config.py's declaration rather than
    # restating the tier set. `draw_floor_css_px` comes from
    # tier_contract.DRAW_FLOOR_CSS_PX, the ONE declaration of the 2 CSS px floor.
    viz: "VizMeta" = Field(default_factory=lambda: VizMeta())
    # The emissions-factor look-back layer; null when filtered_tcl_year is not configured.
    ef_lookback: "EfLookbackMeta | None" = None


# ── the map-grid wire models ─────────────────────────


class EfLookbackMeta(BaseModel):
    """`/api/meta`'s `ef_lookback`: the selectable look-back years and the EF engine's window length."""

    years: list[int]
    window_years: int
    palette_anchor: Literal["absolute", "latest"] = "absolute"


class VizMeta(BaseModel):
    """`/api/meta`'s `viz` block: the tier set and the draw floor, READ-ONLY.

    Read-only is the whole point: the client derives its bands from the server rather than keeping a
    second copy of the tier set that can drift.
    """

    tier_factors: list[int] = Field(default_factory=lambda: list(VIZ_TIER_FACTOR_DEFAULTS))
    draw_floor_css_px: float = DRAW_FLOOR_CSS_PX


class VizEnsureResponse(BaseModel):
    """`POST .../viz/ensure` — the job the request started or joined."""

    job_id: str
    job_state: Literal["computing", "ready", "failed"]


class VizSelection(BaseModel):
    """The selection the response was evaluated with. `tcl_years` lists EVERY applied year."""

    tcl_years: list[int]
    alert_start: str
    alert_end: str
    conf: list[str]
    ef_tcl_years: list[int] | None = None   # the eftcl look-back years; null when the layer was not requested


class VizCellChunk(BaseModel):
    """One store chunk meeting the bbox, as a window of the u16 wire (row0/col0 are GLOBAL cell indices)."""

    factor: int
    R: int
    C: int
    row0: int
    col0: int
    h: int
    w: int
    raster: str  # base64 of a zstd frame of h*w u16 little-endian, row-major
    # eftcl only: zstd frame of h*w u8 row-major, latest selected loss year - 2000, 0 = none
    year_raster: str | None = None
    # coarse only: zstd frame of h*w u8 row-major, ceil(255 * positive share of the cell's calculated pixels);
    # 0 = share not known (the client then sizes the square from the wire's density state)
    share_raster: str | None = None
    # eftcl coarse only: the years of `year_share_raster`, ascending
    share_years: list[int] | None = None
    # eftcl coarse only: zstd frame of h*w*len(share_years) u8, cell-major (row, col, year), same code as share_raster
    year_share_raster: str | None = None


class VizCellLayer(BaseModel):
    """One layer's cells, with its pinned edition, labels, disclosure and D."""

    id: str
    edition: str | None = None
    version_date: str | None = None
    date_source: str | None = None
    disclosure: Literal["pinned", "latest_unrecorded", "not_captured", "partly_captured"]
    density_exact: bool
    last_data_included: str | None = None
    non_absent_cells: int = 0
    chunks: list[VizCellChunk] = Field(default_factory=list)


class VizCellsResponse(BaseModel):
    """`GET .../viz/cells` — the served raster set, the selection, and the job's state."""

    state: Literal["served", "substituted", "below_draw_floor"]
    requested_factor: int
    served_factor: int | None = None
    max_cells: int
    selection: VizSelection
    job_state: Literal["computing", "ready", "failed", "expired"] | None = None
    persist: Literal["stored", "session_only"] | None = None
    layers: list[VizCellLayer] = Field(default_factory=list)


# ── the clear routes and the Settings "Map visualizations" card ─────
# The core's `ClearResult` is the ONE source of a clear's numbers (app/core/vizgrid.py); these models
# are the wire shape of the SAME numbers, never a second accounting. Every clear route answers a refusal
# through `{"detail": {"code": ...}}` (as `render._viz_refusal` does) or, for the limit
# PUT, the max-size route's own `max_gb: <reason>` string.


class VizClearRequest(BaseModel):
    """`POST .../viz-clear` — the Clear/Hard-clear switch and the consent, shape only."""

    model_config = ConfigDict(extra="forbid")
    hard: bool = False
    acknowledged: list[str] = []


class VizClearListsRequest(VizClearRequest):
    """`POST /api/settings/map-data/clear-lists` — `list_ids` is SHAPE ONLY: the empty / > 500 /
    duplicate checks run in the handler and answer with a `detail.code`, exactly as
    `delete_local_data`'s ids do."""

    list_ids: list[str]


class VizListRef(BaseModel):
    """One List as the wire names it: `(list_id, name)`, in the order the core sorted them."""

    model_config = ConfigDict(extra="forbid")
    list_id: str
    name: str


class VizOverlapResponse(BaseModel):
    """`GET .../viz-clear/overlap` and `GET /api/settings/map-data/overlap` — the Lists a Hard clear
    would also remove pixels from."""

    model_config = ConfigDict(extra="forbid")
    lists: list[VizListRef]


class VizClearResponse(BaseModel):
    """A clear that COMPLETED. Every other core outcome is a refusal with `detail.code` (so a partial
    `clear_failed` carries its numbers beside the code instead of claiming nothing was removed).

    `freed_bytes` is `None` when the measurement before or after the clear was incomplete: the
    client then says the freed space could not be measured, never a partial figure."""

    model_config = ConfigDict(extra="forbid")
    outcome: Literal["cleared"]
    freed_bytes: int | None
    kept_cells: int
    kept_lists: list[VizListRef]
    rows_cleared: int
    files_removed: int = 0


class MapDataEdition(BaseModel):
    """One stored `(layer, edition)`: its bytes summed over every factor, and its data version date.

    `size_bytes` is `None` when one of its store rows was not fully measured, or when a directory the map
    walk could not list lies in this edition's folder."""

    model_config = ConfigDict(extra="forbid")
    layer: str
    edition: str
    version_date: str | None = None
    size_bytes: int | None


class MapDataResponse(BaseModel):
    """`GET/PUT /api/settings/map-data` — the map store's usage, its live limit, its editions and the
    earlier-format breakdown. `used_bytes` is `vizgrid._store_usage` (the one measure of store usage), of which
    `earlier_format_bytes` is a PART, never an addition.

    `used_bytes` and `earlier_format_bytes` are `None` when the walk that measures them was not complete:
    a figure that could include an unreadable file is stated as unknown, never as a number."""

    model_config = ConfigDict(extra="forbid")
    used_bytes: int | None
    max_gb: float
    editions: list[MapDataEdition]
    earlier_format_bytes: int | None


class MapDataDamagedResponse(BaseModel):
    """`GET /api/settings/map-data/damaged` — what `vizgrid.damaged_files` lists right now."""

    model_config = ConfigDict(extra="forbid")
    count: int
    size_bytes: int


class MapDataLimitUpdate(BaseModel):
    """`PUT /api/settings/map-data/limit` — `max_gb` as RECEIVED (`object`, like
    `LocalDataMaxSizeUpdate`), so a bool or a string reaches the route's own `validate_positive_gb`
    vocabulary instead of a schema-shaped error list."""

    model_config = ConfigDict(extra="forbid")
    max_gb: object


class SatelliteBasemapConfig(BaseModel):
    configured: bool = False
    tile_url: str | None = None
    attribution: str | None = None


class BasemapProviderCapability(BaseModel):
    id: str
    label: str
    auth: Literal["keyless", "key", "key+user"]
    temporal: bool
    scope: Literal["all", "single-location"]
    configured: bool
    disabled_reason: str | None = None
    max_native_zoom: int | None = 15   # per-provider native tile ceiling; sourced from MapsConfig.basemap_provider_max_zoom
    temporal_granularity: Literal["day", "month", "year"] | None = None
    temporal_values: list[str] | None = None
    attribution: str | None = None     # server-sourced attribution: single source is MapsConfig
    # The client needs a floor for its date input. The server floor is the configurable
    # `cdse_min_date`; a client-side copy would drift when the config is edited, and the client
    # would keep composing windows the server refuses (400, grey map, no error). So the floor is
    # served on the SAME channel as `attribution`, for the same reason: one source, and the
    # client reads it rather than restating it.
    temporal_min_date: str | None = None


class BasemapCapabilitiesResponse(BaseModel):
    providers: list[BasemapProviderCapability] = []
    satellite: SatelliteBasemapConfig = Field(default_factory=SatelliteBasemapConfig)


class MapsLoaderConfigResponse(BaseModel):
    configured: bool                 # True when Google is configured server-side
    key: str | None = None           # retained for back-compat; ALWAYS None
    message: str | None = None       # human note when unconfigured (no stack trace, no echo)
    satellite: SatelliteBasemapConfig = Field(default_factory=SatelliteBasemapConfig)
