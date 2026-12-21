// SPDX-License-Identifier: Apache-2.0

// ── The memory settings wire (GET + PUT /api/settings/memory, and
// `/api/meta.memory`, which publish the same builder so the byte figure Settings shows
// and /api/meta publishes cannot disagree). The three shares are read-only derived:
// `shares_editable` is a constant `false` whose whole job is to deny editability —
// the client must read it, never infer editability from the presence of a value.
export type LayerRole =
  | 'field_default'
  | 'packaged_example'
  | 'operator_config'
  | 'runtime_overlay';

export type CapVsHost = 'exceeds' | 'within_limit' | 'unknown';

export interface HostLimitResolution {
  state: string;
  value_gb: number | null;
  probe: string | null;
  source_path: string | null;
}

export interface MemorySharesView {
  analysis_working_set: number;
  native_render: number;
  reserve: number;
}

/** The CONFIG-level 3-member sibling of BindingTerm (same labels, smaller domain). */
export type MemoryCeilingTerm = 'analysis_working_set' | 'native_render' | 'max_cells';

export interface MemorySettingsResponse {
  memory_budget_gb: number;
  effective_source: LayerRole;
  host_limit: HostLimitResolution;
  cap_vs_host: CapVsHost;
  shares: MemorySharesView;
  shares_editable: false;
  analysis_budget_bytes: number;
  render_budget_bytes: number;
  affordable: number;
  render_bound: number;
  memory_headroom: number;
  max_cells_native: number;
  max_cells_native_min: number;
  effective_ceiling: number;
  max_cells_native_clamped: boolean;
  ceiling_term: MemoryCeilingTerm;
  // The bounds around the allocation; mirrors app/api/schemas.py.
  host_ceiling_gb: number | null;
  host_ceiling_source: HostCeilingSource;
  host_limit_override_gb: number | null;
  os_reserve_gb: number;
  os_reserve_source: BoundSource;
  os_reserve_default_gb: number;
  app_min_gb: number;
  app_min_source: AppMinSource;
  app_min_provisional: boolean;
  allocation_max_gb: number | null;
  allocation_below_min: boolean;
  allocation_exceeds_max: boolean;
}

export type HostCeilingSource = 'detected' | 'override' | 'entered' | 'unknown';
/** One literal per bound: the OS reserve is default | overlay, the read-only app minimum
 *  default | config (mirrors app/runtime_settings.py BoundSource / AppMinSource). */
export type BoundSource = 'default' | 'overlay';
export type AppMinSource = 'default' | 'config';

/** PUT /api/settings/memory — every key OPTIONAL and independently omittable (None == OMITTED);
 *  two clear operations remove a stored key: `clear_host_limit` ("Use detected" removes the stored override) and
 *  `clear_os_reserve` (the default reserve applies again). */
export interface MemorySettingsUpdate {
  memory_budget_gb?: number | null;
  max_cells_native?: number | null;
  host_limit_gb?: number | null;
  os_reserve_gb?: number | null;
  // app_min_gb is NOT a member: the recommended minimum is read-only config (a body carrying it is 422).
  clear_host_limit?: boolean | null;
  clear_os_reserve?: boolean | null;
}

// ── Settings "Local data" (mirrors app/api/schemas.py) ──────────────────────────────
// The wire shell over the zarr_store `inventory` / `delete` contract: every key it produces rides
// through unchanged, and `first_cached` is the one added field (the date a "First saved <date>" row renders).
// A size that was not fully measured is `null`, each total is `null` when any
// of its parts is, and `over_limit` is a tri-state. `size_complete` is an inventory-only flag: never on the wire.
export type LocalDataKind = 'shared' | 'download' | 'manual';
export type LocalDataDateSource = 'registry' | 'upstream' | 'first_cached' | 'unknown';
export type LocalDataMaxSource = 'overlay' | 'config' | 'default';

export interface LocalDataEntry {
  id: string;
  dataset: string;
  kind: LocalDataKind;
  version_date: string | null;
  date_source: string;
  first_cached: string | null;
  size_bytes: number | null;
  current: boolean;
  in_use: boolean;
  deletable: boolean;
  refusal: string | null;
  path: string;
}

export interface LocalDataResponse {
  entries: LocalDataEntry[];
  cache_used_bytes: number | null;
  other_bytes: number | null;
  over_limit: boolean | null;
  max_gb: number;
  max_gb_source: LocalDataMaxSource;
}

/** The zarr_store `delete` outcome, unchanged: `deleted` in request order; `refused` keyed by id, token as value (open, so
 *  an unmapped token falls to `refusalOther` rather than vanishing). */
export interface LocalDataDeleteResult {
  deleted: string[];
  refused: Record<string, string>;
}
