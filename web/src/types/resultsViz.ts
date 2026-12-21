// SPDX-License-Identifier: Apache-2.0

// ── Overlay types — mirror the overlay models in app/api/schemas.py ─────────
// Minimal GeoJSON geometry alias, matching the existing `geometry: any` convention.
export type GeoJsonGeometry = { type: string; coordinates: unknown } | Record<string, unknown>;

export interface PolygonsOverlayItem {
  location_id: number;
  load_order: number | null;
  name: string | null;
  status: string;                 // server default "ok"; always present
  centroid_lat: number | null;
  centroid_lon: number | null;
  total_area_ha: number;
  sbtn_loss_ha?: number;
  jrc_loss_ha?: number;
  geometry_geojson: GeoJsonGeometry | null;  // parsed GeoJSON, or null when absent/unparseable
}

export interface PolygonsOverlayResponse {
  list_id: string;
  features: PolygonsOverlayItem[];
}

// The result-surface wire state reserves two empty-result meanings (out_of_coverage / sub_pixel) beside
// the gate states, so a location outside coverage and a location whose features are below pixel size
// never collapse into one generic empty. Only the gate states are produced today: the two reserved
// values are never emitted and nothing discriminates between them yet. Mirrors app/api/schemas.py
// WireState.
// The gate-state-only subtype is what the gate-state rendering/label maps are keyed on, so
// reserving the two values on the wire type does not force a message or token onto them.
export type VizGateState =
  | 'Idle'
  | 'Requested'
  | 'Processing'
  | 'Complete'
  | 'Failed'
  | 'Stale';

export type VizStatusValue = VizGateState | 'out_of_coverage' | 'sub_pixel' | 'undetermined';

// The Idle-with-reason vocabulary on the wire (`app/results/viz_status_vocab.py` IDLE_REASONS): four
// fixed values plus the `version_unavailable:<cause>` shape with its closed cause list. Mirrored here so
// the client names every value it can render instead of handling the field as opaque text.
// The wire fields themselves stay `string`: a value a newer server sends must render the
// safe fallback, never become a type error at the boundary.
export type VizIdleReason =
  | 'cleared'
  | 'lost'
  | 'storage_full'
  | 'format_changed'
  | `version_unavailable:${'edition_not_current' | 'source_unreadable'}`;

export interface VizStatusResponse {
  list_id: string;
  location_id: number;
  viz_status: VizStatusValue;
  sort_rank: number;
  est_bytes: number;
  budget_bytes: number;
  footprint_state: 'within' | 'near' | 'beyond';
  error_message?: string | null;
  // The closed reason a row is not Ready (Idle reasons + failure reasons).
  failure_reason?: string | null;
  // The pinned version's date for an Idle `version_unavailable:<cause>` row.
  version_date?: string | null;
  updated_at?: string | null;
}

export interface VizStatusMutationResult {
  ok: boolean;
  viz_status: VizStatusValue;
  sort_rank: number;
  failure_reason?: string | null;
  version_date?: string | null;
  message?: string | null;
}

export interface VizStatusListItem {
  location_id: number;
  viz_status: VizStatusValue;
  sort_rank: number;
  error_message?: string | null;
  failure_reason?: string | null;
  version_date?: string | null;
  updated_at?: string | null;
}

export interface VizStatusListResponse {
  list_id: string;
  rows: VizStatusListItem[];
}

// ── The Clear wire (mirrors the models in `app/api/schemas.py` verbatim). One type per model, no
//    derived shape: a field the server does not send is absent here, so a client cannot invent one.

/** `POST .../viz-clear` and `POST /api/settings/map-data/clear-lists` request bodies. */
export interface VizClearRequest {
  hard?: boolean;
  acknowledged?: string[];
}

/** `POST /api/settings/map-data/clear-lists` — `list_ids` is shape only: the empty / > 500 /
 *  duplicate checks run in the handler and answer with the route's error. */
export interface VizClearListsRequest extends VizClearRequest {
  list_ids: string[];
}

/** One List as the wire names it (`(list_id, name)`, the core's sort already applied). */
export interface VizListRef {
  list_id: string;
  name: string;
}

/** `GET .../viz-clear/overlap` and `GET /api/settings/map-data/overlap`. */
export interface VizOverlapResponse {
  lists: VizListRef[];
}

/** A clear that COMPLETED (`outcome` is `Literal["cleared"]`; every other core outcome is a refusal
 *  with `detail.code`, carried beside the numbers that a partial `clear_failed` already removed).
 *  `freed_bytes` is `null` when the measurement before or after the clear was incomplete. */
export interface VizClearResponse {
  outcome: 'cleared';
  freed_bytes: number | null;
  kept_cells: number;
  kept_lists: VizListRef[];
  rows_cleared: number;
  files_removed: number;
}

/** One stored `(layer, edition)`: its bytes summed over every factor, and its data version date.
 *  `size_bytes` is `null` when one of its rows was not fully measured. */
export interface MapDataEdition {
  layer: string;
  edition: string;
  version_date: string | null;
  size_bytes: number | null;
}

/** `GET`/`PUT /api/settings/map-data` — `used_bytes` is the one usage figure.
 *  `earlier_format_bytes` is a PART of it, shown as a breakdown, never added to it. Both are `null`
 *  when the walk that measures them was not complete. */
export interface MapDataResponse {
  used_bytes: number | null;
  max_gb: number;
  editions: MapDataEdition[];
  earlier_format_bytes: number | null;
}

/** `GET /api/settings/map-data/damaged` — what the store's decode walk lists right now. */
export interface MapDataDamagedResponse {
  count: number;
  size_bytes: number;
}
