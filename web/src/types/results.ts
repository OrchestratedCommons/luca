// SPDX-License-Identifier: Apache-2.0

import type { RenderBand } from '../lib/renderBands';
export type { DatasetVersionItem } from './resultsVersions';
import type { MemorySettingsResponse } from './resultsMemory';
import type { VizStatusValue } from './resultsViz';
export * from './resultsSettings';
export * from './resultsViz';
export * from './resultsMemory';

export type FormatMode = "summary" | "hectares" | "pct";
export type SortState = "asc" | "desc" | "load_order";

// The single "Data used" statement (server oracle app/results/vintage.py) that the PDF block, the CSV sidecar
// and the results page header all render. `recorded` false means the run predates vintage recording
// ("vintage not recorded"), never a guessed date.
export interface DataUsedProfile {
  name: string | null; // '__latest__' = the built-in Latest (manifest)
  state: 'applied' | 'modified' | 'none' | null;
  as_of: string | null;
}
export interface DataUsedLine {
  dataset: string;
  version_id: string | null;
  date: string | null;
  date_kind: 'manifest_updatetime' | 'copied' | null;
  edition_date?: string | null; // the edition's one date (YYYY-MM-DD); None = not known
  source_kind: string | null;
  where: 'local' | 's3' | null;
  location: string | null;
  hash: string | null;
  currency_state: string | null;
  profile_name: string | null;
}
export interface ListCheckMove {
  dataset: string;
  old_location: string;
  new_location: string;
}
// The WRI list a billed rerun read: when, whether the read succeeded, its cause if not, the read time of the list
// it used, and every source it moved. `checked_at` null = the check failed and the earlier list was used.
export interface ListCheck {
  checked_at: string | null;
  ok: boolean;
  cause: string | null;
  used_list_from: string | null;
  origin?: 'latest' | 'switch' | null;
  moved: ListCheckMove[];
}

export interface DataUsed {
  recorded: boolean;
  recorded_at: string | null;
  profile: DataUsedProfile | null;
  datasets: DataUsedLine[];
  list_check?: ListCheck | null;
}

export interface ListMeta {
  list_id: string;
  name: string;
  location_count: number;
  commodity: string | null;
  analyses: string[];
  last_run: string | null;
  created_at: string | null;
  status?: 'COMPLETE' | 'INCOMPLETE';
  computed?: number | null;
  total?: number | null;
  // ISO-8601 UTC instants: when the run was accepted, and when its last location reached a terminal state.
  // run_started_at is recorded on every run path. run_finished_at stays null unless the run committed COMPLETE
  // (a partial/INCOMPLETE commit has a start but no finish). Both are null for lists recorded before these columns existed.
  run_started_at?: string | null;
  run_finished_at?: string | null;
  data_used?: DataUsed | null;
  // A dataset now reads a different source than this list's run recorded (computed locally)
  newer_data_available?: boolean;
  // What this list's run read from S3 (measured), costed at configured prices; null = nothing read from S3
  s3_reads?: S3Reads | null;
  // An update of THIS list is in flight. The served results remain the previous run's until the in-place
  // swap; `done`/`total` are the job's honest progress.
  update_in_progress?: UpdateInProgress | null;
}

// A list's in-flight update, as the results page and the Lists table need it.
export interface UpdateInProgress {
  job_id: string;
  done: number;
  total: number;
}

export interface S3ReadsDataset { dataset: string; requests: number; bytes: number; by_op: Record<string, number>; }

// Reads served from the shared local zarr store (never billed), reported separately
export interface S3ReadsCache { requests: number; bytes: number; }

// One kind of reading: the list's analysis, or viewing its maps (app/results/s3cost.reading_kind)
export interface S3ReadsPart { requests: number; bytes: number; cost_usd: number; price_label?: string | null; price_labels?: string[]; datasets: S3ReadsDataset[]; cache?: S3ReadsCache | null; }

export interface S3Reads {
  requests: number;
  bytes: number;
  cost_usd: number;
  price_label: string | null;
  price_labels?: string[];
  datasets: S3ReadsDataset[];
  analysis?: S3ReadsPart | null;
  map?: S3ReadsPart | null;
  // The amount served from the shared local zarr store (unbilled)
  cache?: S3ReadsCache | null;
}

export interface RerunSource { kind: string; location: string; version: string | null; updatetime: string | null; }

export interface RerunDataset {
  cfg_key: string;
  name: string;
  original: RerunSource | null;   // what the original run recorded; null = not recorded
  current: RerunSource | null;    // what the dataset reads now
  changed: boolean | null;        // null = unknown, never claimed
  billed: boolean;
}

export interface RerunEstimate {
  bytes: number;
  requests: number;
  by_op: Record<string, number>;
  cost_usd: number;
  price_label: string;
  datasets: { cfg_key: string; bytes: number; requests: number; basis_list_id: string; bytes_per_location: number }[];
}

export interface RerunListCheckCost {
  requests: number;
  max_bytes: number;
  max_cost_usd: number;
  price_label: string;
}

// The setup a run will use, as the server states it before consent. For "latest" the name is the built-in
// machine name (__latest__), which the UI labels Latest (manifest) and never shows raw.
export interface RunSetup {
  kind: 'latest' | 'saved' | 'modified' | 'none';
  name: string | null;
}

// One row of the run's dataset grid: which group it belongs to, whether the run-only switch can mark it, why
// it is unmarked, and the edition read now beside the edition the last saved WRI list names.
export interface RunDatasetRow {
  dataset: string;
  group: 'main' | 'emissions_factor';
  marked: boolean;
  reason: 'local' | 'not_in_list' | null;
  current_edition: string | null;
  list_edition: string | null;
  last_edition: string | null;
  last_date: string | null;
  this_edition: string | null;
  this_date: string | null;
  newer: boolean | null;
  from: 's3' | 'local' | null;
  last_from?: 's3' | 'local' | null;
}

export interface RerunPreview {
  list_id: string;
  name: string;
  new_name: string;
  location_count: number;
  datasets: RerunDataset[];
  billed: string[];
  estimate: RerunEstimate | null;
  price_label: string;
  // The carried visualization tags, else null.
  viz_tags?: number | null;
  // The last successful WRI list read recorded locally (null = not read yet), and the most a billed check can cost.
  list_checked_at?: string | null;
  list_check_cost?: RerunListCheckCost | null;
  // The setup the run will use; absent reads as none (an older server without the field), and one row per
  // dataset the run reads.
  setup?: RunSetup | null;
  dataset_rows?: RunDatasetRow[];
  marked_estimate?: RerunEstimate | null;
  will_read_list?: boolean;
  local_may_bill?: boolean;
}

export interface RerunAccepted { list_id: string; job_id: string; name: string; billed: string[]; list_check?: ListCheck | null; }

// How a rerun is applied: in place (the same list, swapped atomically at completion) or as a copy.
export type RerunMode = 'in_place' | 'copy';

// The one analysis of a yield CSV for an existing list (POST /api/lists/{id}/yields/preview); mirrors
// app/api/schemas_lists.YieldImportPreview. A commit is refused while `refusals` is not empty.
export interface YieldImportRefusal { code: string; message: string; [k: string]: unknown }
export interface YieldImportPreview {
  list_id: string;
  matched: number;
  unmatched: Array<{ row: number; value: string | null }>;
  invalid: Array<{ row: number; location_id: number; year: number | null; column: string | null; value: string; reason: string }>;
  unfinished: Array<{ row: number; location_id: number }>;
  out_of_window: Array<{ year: number; column: string }>;
  new_years: number[];
  replaced: number;
  rows: Array<{ row: number; location_id: number; year: number; yield_kg_ha: number; replaces: boolean }>;
  refusals: YieldImportRefusal[];
  can_commit: boolean;
}
export interface YieldImportCommitted { list_id: string; written: number; replaced: number; new_years: number[]; }

// Export permission verdict: no exports until the analysis has finished.
export interface ExportPermission {
  permitted: boolean;
  reason: 'NOTHING_COMPUTED' | 'LIST_NOT_FINISHED' | 'LOCATION_NOT_FINISHED' | 'LIST_NOT_FOUND' | null;
  list_status: 'COMPLETE' | 'INCOMPLETE';
  computed: number | null;
  total: number | null;
  counts_trustworthy: boolean;
}

// POST /api/lists success body; mirrors app/api/schemas.UploadResult
export interface UploadResult extends ListMeta {
  run_id: string | null;
  locations_ok: number | null;
  locations_error: number | null;
}

// Taxonomy error body; mirrors the flat shape of _ingest_error_response(): {code, message, detail} at top level.
// `status` is attached by uploadList from res.status.
export interface UploadError {
  status: number;
  code: string;
  message: string;
  detail: Record<string, unknown>;
}

export interface SourceCrsRequiredDetail {
  max_abs_coordinate: number;
  locations: number;
  hint: string | null;
  choices: string[];
}

export interface SourceCrsInvalidDetail {
  source_crs: string;
  choices: string[];
}

// The manual source-to-destination field map. Shapes mirror app/api/schemas.py (FieldMapTarget / FieldMapProposal).
// The frontend renders what the backend resolver proposed and never matches column names itself.
export type FieldMapMethod = 'exact' | 'normalized' | 'synonym' | 'override' | 'none';

export interface FieldMapTarget {
  target: string;
  column: string | null;
  method: FieldMapMethod;
  sample_values: string[];
  suggested_column: string | null;
  required: boolean;
  group: string | null;
}

export interface FieldMapSizeSuggestion {
  column: string;
  kind: 'area' | 'radius';
}

export interface FieldMapProposal {
  format: string;
  supported: boolean;
  header: string[];
  targets: FieldMapTarget[];
  geometry_source: 'point' | 'wkt' | 'file' | null;
  notes: Array<Record<string, unknown>>;
  sample_rows: string[][];
  size_suggestion: FieldMapSizeSuggestion | null;
  size_entry_enabled: boolean;
  /** Years detected from `yield_YYYY` columns by the backend resolver; empty for a single `yield` column. */
  crop_yield_years?: number[];
}

// There is no separate sizing object for the field map: Area/Radius entry writes into the one client-side
// sizing type, `SizingSpec` below.

export type UploadJobState =
  | 'queued'
  | 'parsing'
  | 'awaiting_window'
  | 'analysing'
  | 'awaiting_commit'
  | 'registering'
  | 'done'
  | 'error';

export interface UploadJobAccepted {
  job_id: string;
  list_id: string;
  state: UploadJobState;
  /** The WRI list a billed new list read, when it ran one. */
  list_check?: ListCheck | null;
}

/** Per-upload sizing options. Mirrors app/ingest/geometry_build.py::SizingSpec. */
export interface SizingSpec {
  size_source: 'none' | 'manual' | 'column';
  size_value: string;
  size_column: string;
  /**
   * '' means NOT CHOSEN. There is no default unit anywhere in the stack.
   *
   * Deliberately a plain `string` rather than a closed union: the unit domain has one owner,
   * `IngestConfig.aoi_units`, published on `/api/meta`, and the backend converter is the
   * fail-closed check on what is actually accepted.
   */
  size_unit: string;
  buffer_enabled: boolean;
  buffer_value: string;
  buffer_unit: string;
}

/**
 * The derived readback, as served by GET /api/geometry/size-readback.
 * The frontend NEVER computes these — see app/api/routers/geometry.py.
 */
export interface SizeReadback {
  radius_m: number | null;
  area_ha: number | null;
  ring_inner_m: number | null;
  ring_outer_m: number | null;
  ring_area_ha: number | null;
  size_units?: string[];
  buffer_units?: string[];
}

export interface RecordReportItem {
  load_order: number;
  name: string;
  phase: 'parse' | 'analysis';
  status: 'ok' | 'error';
  error_code: string | null;
  /** Every code this record carries, in order. Absent or null on an old row, which has only error_code. */
  error_codes?: string[] | null;
  /** The standard number of `error_code`, served by the server's one registry (app/results/queries.py).
   *  The review screen leads the explanation with it, exactly as the CSV and the user guide do. */
  error_number?: number | null;
  /** The standard number of each entry of `error_codes`, in the same order; null where none exists. */
  error_numbers?: (number | null)[] | null;
  explanation: string | null;
}

export interface AnalysisProgressItem {
  ids: string[];
  label_keys: string[];
  done: number;
  total: number;
  state: 'pending' | 'running' | 'done';
}

export interface UploadJobStatus {
  job_id: string;
  state: UploadJobState;
  records_total: number;
  records_processed: number;
  locations_ok: number | null;
  locations_error: number | null;
  report_ready: boolean;
  records: RecordReportItem[] | null;
  list_id: string | null;
  run_id: string | null;
  list_status: 'COMPLETE' | 'INCOMPLETE' | null;
  computed: number | null;
  total: number | null;
  code: string | null;
  message: string | null;
  detail: Record<string, unknown> | null;
  /** Per-analysis completion rows (server-derived); absent on an old server. */
  analysis_progress?: AnalysisProgressItem[];
  progress_step?: 'analysing' | 'saving' | 'committing' | null;
}

export interface Post2020Row {
  location_id: number;
  name: string | null;
  load_order: number | null;
  status: string;
  error: string | null;
  wire_state?: VizStatusValue | null;
  pending?: number | null;
  total?: number | null;
  // Count of terminal-error locations, carried onto the aggregate row for a truthful label.
  locations_error?: number | null;
  // Aggregate row only (app/results/queries.py aggregate_verdict()): members that finished in error and are left
  // out of the totals, and whether the totals cover every member ('all') or the members with results.
  excluded_count?: number | null;
  aggregate_scope?: 'all' | 'disclosed_subset' | null;
  percent_computable?: number | null;
  centroid_lat: number | null;
  centroid_lon: number | null;
  total_area_ha: number;
  sbtn_area_ha: number;
  jrc_area_ha: number;
  sbtn_loss_ha: number;
  jrc_loss_ha: number;
  sbtn_loss_by_year: Record<number, number>;
  jrc_loss_by_year: Record<number, number>;
  driver_perm_agric_ha: number;
  driver_hard_commod_ha: number;
  driver_shift_cult_ha: number;
  driver_logging_ha: number;
  driver_wildfire_ha: number;
  driver_settle_infra_ha: number;
  driver_other_nat_ha: number;
  dominant_driver: string;
  dominant_driver_key?: string | null;   // winning enum key (null for none-detected / tie)
  dominant_share: number | null;
  is_mixed: boolean;
  is_none: boolean;
  is_tie?: boolean;
  sbtn_flag: boolean;            // area>0 predicate
  jrc_flag: boolean;
  // --- Area reconciliation ----------------------------------------------------------------
  // `area_ha_target` = the analytic area the produced AOI is supposed to have;
  // `area_deviation` = signed fraction (measured - target)/target. Both null when there is
  // no analytic target (a source polygon has no requested size).
  // `area_not_reconciled` is the SERVER-COMPUTED verdict against
  // `ingest.aoi_area_check_warn_pct`; the threshold never reaches the frontend.
  area_ha_target?: number | null;
  area_deviation?: number | null;
  area_not_reconciled?: boolean;
}

export interface Post2020Response {
  list_id: string;
  aggregate: Post2020Row | null;
  rows: Post2020Row[];
  locations_ok?: number | null;
  locations_error?: number | null;
  pending?: number | null;
  total?: number | null;
  post2020_analysis_date?: string | null;    // analysis date (same RunManifest source)
  post2020_dataset_version?: string | null;  // dataset version
}

/** Row state of the emissions factor analysis: a factor needs a yield, so a row can wait for one. */
export type EfStatus = 'ok' | 'yield_needed' | 'error' | 'pending';

export interface EfGases {
  total: number;
  co2: number;
  ch4: number;
  n2o: number;
}

export interface EfRow {
  location_id: number;
  name: string | null;
  load_order: number | null;
  wire_state?: VizStatusValue | null;
  /** Display name, or null when the location has no commodity. */
  commodity: string | null;
  /** MapSPAM 4-character crop code, or null. */
  commodity_code: string | null;
  status: EfStatus;
  error: string | null;
  centroid_lat?: number | null;    // not served by the emissions factor response; the map falls back to the geometry
  centroid_lon?: number | null;
  total_area_ha: number | null;
  yield_kg_ha: number | null;
  production_mg: number | null;
  ef: EfGases | null;
  outside_tcl_coverage: boolean;
}

/** The Post2020Response envelope without an aggregate: factors are per location and are never summed. */
export interface EfResponse {
  list_id: string;
  /** Descending. */
  years_processed: number[];
  year: number;
  locations_ok?: number | null;
  locations_error?: number | null;
  pending?: number | null;
  total?: number | null;
  ef_analysis_date?: string | null;
  ef_dataset_version?: string | null;
  rows: EfRow[];
}

export interface AlertsRow {
  location_id: number;
  name: string | null;
  load_order: number | null;
  status: string;
  error: string | null;
  wire_state?: VizStatusValue | null;
  pending?: number | null;
  total?: number | null;
  // Count of terminal-error locations, carried onto the aggregate row for a truthful label.
  locations_error?: number | null;
  // Aggregate row only (app/results/queries.py aggregate_verdict()): members that finished in error and are left
  // out of the totals, and whether the totals cover every member ('all') or the members with results.
  excluded_count?: number | null;
  aggregate_scope?: 'all' | 'disclosed_subset' | null;
  percent_computable?: number | null;
  centroid_lat?: number | null;    // from v_post2020_display LEFT JOIN (per-analysis area)
  centroid_lon?: number | null;    // from v_post2020_display LEFT JOIN
  total_area_ha: number;
  sbtn_area_ha?: number;           // from v_post2020_display LEFT JOIN
  jrc_area_ha?: number;           // from v_post2020_display LEFT JOIN
  alert_area_ha: number;
  sbtn_alert_area_ha: number;     // the CSV header names this column alert_sbtn_area_ha
  jrc_alert_area_ha: number;      // the CSV header names this column alert_jrc_area_ha
  window_start: string | null;
  window_start_mode?: string | null;
  window_end?: string | null;
  window_end_mode?: string | null;
  area_ha_target?: number | null;      // see Post2020Row
  area_deviation?: number | null;
  area_not_reconciled?: boolean;       // server-computed verdict
}

export interface AlertsWindowMeta {
  start_date: string | null; start_mode: string | null;
  end_date: string | null;   end_mode: string | null;
  floor: string | null;      stamp: string | null;
  // WHERE the end bound came from: 'declared' (the current data coverage date), 'config' (any non-data
  // bound: an older stored end, day bins only, or the run date), or 'custom' (an explicit configured
  // date). Only 'declared' may be captioned as the latest date in the alerts data (F-1).
  stamp_source?: 'declared' | 'config' | 'custom' | null;
}

export interface AlertsResponse {
  list_id: string;
  aggregate: AlertsRow | null;
  rows: AlertsRow[];
  locations_ok?: number | null;
  locations_error?: number | null;
  pending?: number | null;
  total?: number | null;
  window?: AlertsWindowMeta | null;
  alerts_analysis_date?: string | null;    // per-analysis provenance (same RunManifest source)
  alerts_dataset_version?: string | null;  // dataset version
}

export interface LocationDetail {
  location_id: number;
  name: string | null;
  load_order?: number | null;            // from the _attach_dominant source row
  status?: string;                       // also present on the table rows
  annotation?: string | null;           // free-text annotation
  centroid_lat: number | null;
  centroid_lon: number | null;
  post2020_analysis_date?: string | null;    // per-analysis provenance
  post2020_dataset_version?: string | null;  // dataset version
  post2020_wire_state?: VizStatusValue | null;
  total_area_ha: number;
  sbtn_area_ha?: number;                // also present on the table rows
  jrc_area_ha?: number;                // also present on the table rows
  loss_by_year_sbtn: Record<number, number>;
  loss_by_year_jrc: Record<number, number>;
  drivers: Record<string, number>;
  dominant_driver?: string;              // from _attach_dominant
  dominant_driver_key?: string | null;   // winning enum key (null for none-detected / tie)
  dominant_share?: number | null;
  is_mixed?: boolean;
  is_none?: boolean;
  is_tie?: boolean;
  alerts_analysis_date?: string | null;    // per-analysis provenance
  alerts_dataset_version?: string | null;  // dataset version
  data_used?: DataUsed | null;             // feeds the PDF "Data used" block
  data_used_ef?: DataUsed | null;          // the EF analysis' "Data used" block (ef-only datasets); null without ef
  alerts_wire_state?: VizStatusValue | null;
  alert_area_ha: number | null;
  sbtn_alert_area_ha: number | null;
  jrc_alert_area_ha: number | null;
  window_start: string | null;
  window_end?: string | null;
  // The list's ONE resolved alerts window (the same resolution the alerts tab shows) and where its end came
  // from; the map/drawer/PDF captions read these.
  alerts_window_start?: string | null;
  alerts_window_end?: string | null;
  alerts_stamp_source?: 'declared' | 'config' | 'custom' | null;
  analyses?: string[];                 // not from the API: injected by the parent to gate per-analysis sections
  geometry_geojson?: any;
  area_ha_target?: number | null;      // see Post2020Row
  area_deviation?: number | null;
  area_not_reconciled?: boolean;       // server-computed verdict
}

export interface Health {
  status: string;
  duckdb_present: boolean;
  list_count: number;
  message: string;
  parity_state: string;   // machine-readable flag; the human-readable string is `message`
}

export interface Meta {
  loss_years: number[];
}

export interface AppMeta {
  loss_years: number[];
  driver_keys: string[];
  driver_labels: Record<string, string>;
  none_floor_ha: number;
  mixed_threshold: number;
  show_eudr_badge: boolean;
  // The tiered-rendering surface rides the same /api/meta chain. OPTIONAL so an older /api/meta
  // collapses to the documented defaults (RENDER_BAND_DEFAULTS / HYSTERESIS_ZOOM_DEFAULT /
  // PROJECTION_M_PER_PX_Z0_DEFAULT) rather than erroring on the additive fields. When PRESENT, the
  // client validates the table at load (validateRenderBands) and refuses an invalid table: absent
  // means defaults, invalid means refuse (never a silent fallback to RENDER_BAND_DEFAULTS).
  render_bands?: RenderBand[];
  hysteresis_zoom?: number;
  projection_m_per_px_z0?: number;
  /**
   * The OFFERED unit domain per sizing kind, served from `IngestConfig.aoi_units`
   * (`{area, radius, buffer}`). The frontend renders units from THIS and owns no list of
   * its own: a baked-in fallback is how the UI could claim metres were gone while the
   * backend still accepted them.
   */
  units: Record<string, string[]>;
  /**
   * The GET-payload memory tree, served by the same builder as `GET /api/settings/memory`.
   * `null`/absent means the memory resolution is unavailable (no runtime_resolution). The client
   * must distinguish "not yet loaded" from "loaded" and must never render a figure it did not
   * receive: there is no baked-in fallback for any derived number. OPTIONAL so an older
   * /api/meta collapses cleanly.
   */
  memory?: MemorySettingsResponse | null;
  /**
   * The global-grid tier ladder, served additively by `/api/meta`. The grid store is the only
   * map path, so no switch is read here: `tier_factors` is the enabled ladder the drawn tier is
   * chosen from, and `draw_floor_css_px` is the floor below which no cells are drawn.
   */
  viz?: { tier_factors: number[]; draw_floor_css_px: number };
  /** The EF map look-back layer: the pool (2001..ceiling) and the EF window length, or `null` when the
   *  filtered-TCL source is not configured (no Map on the EF tab). Absent = an older /api/meta = null. */
  ef_lookback?: { years: number[]; window_years: number; palette_anchor?: 'absolute' | 'latest' } | null;
}

export interface SatelliteLoaderConfig {
  configured: boolean;
  tile_url: string | null;
  attribution: string | null;
}

export interface BasemapProviderCapability {
  id: string;
  label: string;
  auth: 'keyless' | 'key' | 'key+user';
  temporal: boolean;
  scope: 'all' | 'single-location';
  configured: boolean;
  disabled_reason?: string | null;
  max_native_zoom?: number | null;   // per-provider native zoom ceiling, from /capabilities
  temporal_granularity?: 'day' | 'month' | 'year' | null;
  temporal_values?: string[] | null;
  attribution?: string | null;        // server-sourced attribution
  temporal_min_date?: string | null;  // server-sourced input floor (cdse_min_date)
}

export interface BasemapCapabilitiesResponse {
  providers: BasemapProviderCapability[];
  satellite: SatelliteLoaderConfig;
}

export interface MapsLoaderConfig {
  configured: boolean;
  key: string | null;
  message: string | null;
  satellite?: SatelliteLoaderConfig;
}



export type PreflightState = 'within' | 'near' | 'beyond';

export interface PreflightResponse {
  est_bytes: number;
  budget_bytes: number;
  state: PreflightState;
  cell_count: number;
  n_datasets: number;
}

export interface GridCell {
  index: number;
  col: number;
  row: number;
  bounds: [number, number, number, number]; // [west,south,east,north]
}

export interface GridLayerValues {
  id: 'sbtn' | 'jrc' | 'tcl' | 'alerts' | 'eftcl';
  label: string;
  hue: string;
  validated: boolean;
  empty: boolean;
  values: Record<string, number>;
  dated?: Record<string, number> | null;
  saturation_semantics?: 'coverage_fraction' | 'confidence' | 'presence' | null;
}

export type GridState = 'within' | 'near' | 'substituted' | 'beyond' | 'no_geometry' | 'needs_hydration' | 'computing' | 'unservable';

export type UnservableReason =
  | 'parameter_missing'
  | 'parameter_unparseable'
  | 'zoom_out_of_domain'
  | 'band_index_out_of_range'
  | 'agg_not_in_band_set'
  | 'agg_band_mismatch'
  | 'zoom_outside_hold_window'
  | 'budget_exceeded';

// The four-member `binding_term` vocabulary (backend-owned wire, kept in lockstep with the Python wire by
// gridWireParity.test.ts). `binding_term` says WHICH node is the limit, `binding_cells` says WHAT that
// limit is, and `UnservableReason` stays at exactly eight members (WHY the request was refused).
// The two vocabularies are independent.
// request was refused) — the two vocabularies are pinned independently.
export type BindingTerm =
  | 'analysis_working_set'
  | 'native_render'
  | 'max_cells'
  | 'zoom_curve';


// The wire coherence contract, mirrored from Python. The response is a discriminated union on `state`,
// so the type rejects what the Python validator rejects: a served state cannot carry null
// aggregation fields, and only `unservable` carries a reason/message or an empty data set.
// Equality of requested and served aggregation and the message-content checks are runtime checks
// only the Python validator can enforce, so tests/api/test_grid_wire_schema.py anchors them on the
// real validator.
export interface ServedGridCellsResponse {
  state: 'within' | 'near';
  crs: string;
  grid_resolution: [number, number] | null;
  bounds: [[number, number], [number, number]] | null;
  cells: GridCell[];
  layers: GridLayerValues[];
  est_bytes: number;
  budget_bytes: number;
  downsampled: boolean;
  overview?: boolean;    // honestly coarser than the finest band. Absent is handled per surface (banner: no banner, export: DOWNSAMPLED)
  requested_agg: number;    // a served response requires a non-null value
  served_agg: number;       // a served response requires a non-null value
  unservable_reason: null;  // only an unservable response carries a reason
  unservable_message: null; // only an unservable response carries a message
  // The four wire fields. render_budget_bytes/binding_term/binding_cells ride every response and are
  // REQUIRED here to mirror the Python contract (app/api/schemas.py, whose runtime guards raise on any
  // response that lacks them). est_render_cells is the render-cell count this request resolves to and
  // equals len(cells) on a served response, nullable where no request grid exists.
  render_budget_bytes: number; // always present on the wire
  binding_term: BindingTerm;   // always present on the wire
  binding_cells: number;       // always present on the wire, > 0
  est_render_cells?: number | null;    // == len(cells) on served; null where no request grid exists
}

export interface UnservableGridCellsResponse {
  state: 'unservable';
  crs: string;
  grid_resolution: null;    // an unservable response carries no data
  bounds: [[number, number], [number, number]] | null;
  cells: [];                // always empty
  layers: [];               // always empty
  est_bytes: number;
  budget_bytes: number;
  downsampled: boolean;
  overview?: false;     // a refusal cannot claim to be an overview render (also enforced server-side)
  requested_agg: null;      // a non-served response carries null aggregations
  served_agg: null;
  unservable_reason: UnservableReason; // only unservable carries a reason
  unservable_message: string;          // non-blank is a runtime check
  render_budget_bytes: number;         // always present on the wire
  binding_term: BindingTerm;           // always present on the wire
  binding_cells: number;               // always present on the wire, > 0
  est_render_cells?: number | null;     // the refused cell count, or null when the request could not be examined
}

export interface ProcessingGridCellsResponse {
  state: 'beyond' | 'no_geometry' | 'needs_hydration' | 'computing';
  crs: string;
  grid_resolution: [number, number] | null;
  bounds: [[number, number], [number, number]] | null;
  cells: GridCell[];
  layers: GridLayerValues[];
  est_bytes: number;
  budget_bytes: number;
  downsampled: boolean;
  overview?: false;     // a non-served state cannot claim to be an overview render
  requested_agg: null;
  served_agg: null;
  unservable_reason: null;
  unservable_message: null;
  render_budget_bytes: number;  // always present on the wire
  binding_term: BindingTerm;    // always present on the wire
  binding_cells: number;        // always present on the wire, > 0
  est_render_cells?: number | null;  // null where no request grid exists
}

export interface SubstitutedGridCellsResponse {
  state: 'substituted';  // the literal discriminator: without it TS cannot narrow the GridCellsResponse union to this arm
  crs: string;
  grid_resolution: [number, number] | null;
  bounds: [[number, number], [number, number]] | null;
  cells: GridCell[];
  layers: GridLayerValues[];
  est_bytes: number;
  budget_bytes: number;
  downsampled: boolean;
  overview?: boolean;    // honestly coarser than the finest band. Absent is handled per surface
  requested_agg: number;    // a served response requires a non-null value
  served_agg: number;       // a served response requires a non-null value. served_agg > requested_agg is a runtime check TS cannot express
  unservable_reason: null;  // only an unservable response carries a reason
  unservable_message: null; // only an unservable response carries a message
  render_budget_bytes: number;  // always present on the wire
  binding_term: BindingTerm;    // always present on the wire
  binding_cells: number;        // always present on the wire, > 0
  est_render_cells?: number | null;     // == len(cells) on served; null where no request grid exists
}

export type GridCellsResponse =
  | ServedGridCellsResponse
  | SubstitutedGridCellsResponse
  | UnservableGridCellsResponse
  | ProcessingGridCellsResponse;

// The client disposition: a union over outcomes (the UI can paint it, come back for it, or say
// something), never over states, so it is closed under new server states.
export type DisclosureReason = 'beyond' | 'no_geometry' | 'not_computed' | 'refused' | 'unrecognised';

export type GridDisposition =
  | { kind: 'render' }
  | { kind: 'retry'; after: 'poll' }
  | { kind: 'disclose'; reason: DisclosureReason };

export type RenderState = 'within' | 'near' | 'beyond' | 'no_geometry';

export interface RenderLayer {
  id: 'sbtn' | 'jrc' | 'tcl' | 'alerts' | 'eftcl';
  label: string;
  hue: string;
  validated: boolean;
  empty: boolean;
  png_data_uri: string | null;
}

export interface LocationRenderResponse {
  state: RenderState;
  bounds: [[number, number], [number, number]] | null;
  layers: RenderLayer[];
  est_bytes: number;
  budget_bytes: number;
  downsampled: boolean;
}
