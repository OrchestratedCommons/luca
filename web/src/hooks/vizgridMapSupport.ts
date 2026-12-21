// SPDX-License-Identifier: Apache-2.0
//
// Types, constants and pure helpers behind `useVizgridMap` (re-exported from there).

import type { VizCellsQuery } from '../api/endpoints';
import {
  decodeChunk,
  VIZGRID_CHUNK,
  type DecodedChunk,
  type VizCellsLayer,
  type VizCellsResponse,
  type VizEnsureResponse,
} from '../lib/vizgridWire';
import {
  FOOTPRINT_SNAP_FACTOR,
  vizgridCellCssPx,
  windowLatLngBounds,
  type NativeWindow,
} from '../lib/renderBands';
import type { ResolutionReason } from '../lib/subPixelPresence';
import { GRID_LAYER_IDS, type GridLayerId } from '../lib/layerRegistry';
import { ApiError } from '../api/client';
import type { CellDetailMode } from '../lib/cellDetailMode';

/** Today's cadence (MapView.tsx COMPUTE_RETRY_DELAY_MS / COMPUTE_RETRY_CAP), read by the
 *  one client path instead of restated at each call site. */
export const VIZGRID_POLL_MS = 3000;
/** The most re-reads after the first read (3000 ms x 20). */
export const VIZGRID_POLL_CAP = 20;
/** A readiness block is the footprint's fR window cut by a 2 x 2-chunk area. */
export const VIZGRID_READINESS_BLOCK_CHUNKS = 2;

export type VizgridStatus =
  | 'off'
  | 'zoom_floor'
  | 'loading'
  | 'computing'
  | 'gave_up'
  | 'ready'
  | 'failed';

export interface VizgridMapInput {
  enabled: boolean;
  listId: string;
  locationId: number | null;
  /** The geometry's own bbox [west, south, east, north] — not MapView's 2x `bounds`. */
  locationBounds: [number, number, number, number] | null;
  zoom: number | null;
  /** The visible map's bbox [west, south, east, north]. */
  view: [number, number, number, number] | null;
  selection: Omit<VizCellsQuery, 'factor' | 'zoom' | 'bbox' | 'job'> | null;
  /** True in the drawer only (MapView passes false and makes no readiness request). When true,
   *  `state.readiness` carries the whole-Location (footprint B) read the drawer's export readiness
   *  rides on; when false it is `null`. */
  readiness: boolean;
  /** The display's device pixel ratio, read by the surface (`useDevicePixelRatio`) and passed in,
   *  as `cellDetailMode` is.
   *
   *  It is an input so this hook stays a function of its inputs (max at ratio 1 and max at ratio 2
   *  are two values of one input, not two code paths), and a display change re-runs the request:
   *  the ratio decides which candidates the server may admit, so a stale ratio sends a wrong
   *  measurement.
   *
   *  Optional, defaulting to 1 (one CSS px per screen pixel). A caller that does not pass it gets
   *  the conservative ratio rather than a silent change of what the grid asks for. */
  devicePixelRatio?: number;
  /** The clear's re-read signal. A change drops the session rasters kept for this List (the
   *  in-memory Map) and re-reads, so no chunk served before a clear can be drawn after it. It is an
   *  input like every other field here: the caller owns when a clear happened. */
  reloadKey?: number;
  /** The shared cell-detail mode, from `cellDetailMode.ts`.
   *
   *  It is an input, not state held here: the two surfaces that draw this grid (the Location dialog
   *  and the drawer) mount the same control and share the mode per session. Reading the store inside
   *  the hook would be a second reader of one value; passing it in keeps the hook a function of its
   *  inputs, so max and auto are testable as two values of one input.
   *
   *  Optional, defaulting to `auto` (the zoom-driven tier). A caller that does not pass it gets that
   *  tier rather than a silent change of what the grid asks for. */
  cellDetailMode?: CellDetailMode;
  /** The EF tab's look-back layer. Present: ensure sends `ef_lookback=1` and cells sends `ef_tcl_years`
   *  (`years`; empty = the full pool from meta), and both are part of the request's cache key. Absent (every other
   *  surface): neither is sent and the requests and keys are the base ones. */
  efLookback?: { years: number[] } | null;
}

/** The whole-Location (footprint B) read the drawer's export readiness rides on. */
export interface VizgridReadiness {
  locationId: number;
  factor: number;
  window: NativeWindow;
  outcome: 'pending' | 'timed_out' | 'failed' | 'answered';
  layers: VizCellsLayer[];
  chunks: Partial<Record<GridLayerId, DecodedChunk[]>>;
}

export interface VizgridMapState {
  status: VizgridStatus;
  requestedFactor: number | null;
  servedFactor: number | null;
  /** The zoom the drawn response was served for: the `zoom` input of the request whose answer is on
   *  screen, stamped beside `servedFactor` and changing only when a new response is committed.
   *
   *  It exists because the claim is about the cells on screen, not about the map. After a zoom the
   *  drawn cells are still the previous response's while the new request is in flight, so
   *  evaluating the forced reason at the current settled zoom would restate their cause from a zoom
   *  they were never measured at (a forced z13 8x would be blamed on the request's size at z14,
   *  where native is drawable), and that would stay false for as long as the compute poll runs.
   *  `claimPatch` therefore reads this stamp, never the effect closure's `zoom`.
   *
   *  `null` when nothing is drawn (a Location switch, the zoom-in state, the switch off). */
  servedZoom: number | null;
  /** The cell-detail mode the drawn response was requested under, stamped with `servedZoom` for the
   *  same reason: a user-chosen auto states no reason while a max-chosen view states the forced one,
   *  so the two are read from the request the cells came from, not from the mode the control shows
   *  now. */
  servedMode: CellDetailMode;
  /** Native: the finest enabled factor of the served ladder (`meta.viz.tier_factors`), from
   *  `nativeFactorOf`. Never a literal: a deployment whose ladder starts at 8 has native 8. `null`
   *  when the ladder is empty or invalid. */
  nativeFactor: number | null;
  /** True iff the drawn cells are coarser than native: no surface may then claim max resolution.
   *  This is the label predicate, and it holds for a user-chosen auto as well as for the forced
   *  state. */
  merged: boolean;
  /** Why the forced state happened, from `resolutionClaim`: `'sub_pixel'` when native itself cannot
   *  reach one screen pixel at this zoom, `'envelope'` when native is drawable and the request's
   *  size made the answer coarser, `null` when the drawn cells are native or when the user chose
   *  auto (nothing was forced on them). */
  forcedReason: ResolutionReason | null;
  response: VizCellsResponse | null;
  chunks: Partial<Record<GridLayerId, DecodedChunk[]>>;
  veil: NativeWindow | null;
  sessionOnly: boolean;
  error: boolean;
  refreshing: boolean;
  responseLocationId: number | null;
  readiness: VizgridReadiness | null;
}

// The readiness read (drawer only) is a separate loop from the drawn one: it does not depend on
// the view, the drawn tier or the draw floor, so an export can be refused for a Location whose
// footprint B is not fully calculated even when the drawn view (or a fit zoom below the floor)
// never asked for those cells. It reuses the same two routes and cadence constants.

/** fR: the largest enabled factor that divides FOOTPRINT_SNAP_FACTOR (64). B is 64-snapped, so
 *  every fR cell of B lies wholly inside B. */
export function readinessFactor(tierFactors: readonly number[]): number {
  let best = 1;
  for (const f of tierFactors) {
    if (!Number.isFinite(f) || f < 1 || Math.trunc(f) !== f) continue;
    if (FOOTPRINT_SNAP_FACTOR % f !== 0) continue;
    if (f > best) best = f;
  }
  return best;
}

/** zR: the smallest integer zoom at which an fR cell reaches the draw floor, so the
 *  draw floor can never refuse the readiness read. A non-finite floor cannot be cleared by any
 *  finite zoom, so it returns a finite zoom at which the cell is already large (the loop
 *  would otherwise never terminate). */
export function readinessZoom(fR: number, floorCssPx: number): number {
  if (!Number.isFinite(floorCssPx)) return 22;
  let z = 0;
  while (vizgridCellCssPx(fR, z) < floorCssPx) z += 1;
  return z;
}

/** One readiness block: B's fR window cut by a 2 x 2-chunk area aligned to chunk
 *  lines. Coordinates are in fR-cell units; `bbox` is the geographic [w, s, e, n] the
 *  request carries. */
export interface ReadinessBlock {
  row0: number;
  col0: number;
  row1: number;
  col1: number;
  bbox: [number, number, number, number];
}

export function readinessBlocks(B: NativeWindow, fR: number): ReadinessBlock[] {
  const blockCells = VIZGRID_READINESS_BLOCK_CHUNKS * VIZGRID_CHUNK;
  const r0 = B.row0 / fR;
  const r1 = B.row1 / fR;
  const c0 = B.col0 / fR;
  const c1 = B.col1 / fR;
  const blocks: ReadinessBlock[] = [];
  for (let br = Math.floor(r0 / blockCells) * blockCells; br < r1; br += blockCells) {
    const rowLo = Math.max(br, r0);
    const rowHi = Math.min(br + blockCells, r1);
    if (rowHi <= rowLo) continue;
    for (let bc = Math.floor(c0 / blockCells) * blockCells; bc < c1; bc += blockCells) {
      const colLo = Math.max(bc, c0);
      const colHi = Math.min(bc + blockCells, c1);
      if (colHi <= colLo) continue;
      const win: NativeWindow = { row0: rowLo, col0: colLo, row1: rowHi, col1: colHi };
      const [[south, west], [north, east]] = windowLatLngBounds(win, fR);
      blocks.push({ ...win, bbox: [west, south, east, north] });
    }
  }
  return blocks;
}

/** Merge the block answers: one metadata entry per layer (chunks stripped) and every
 *  decoded chunk, so the derivation can inspect every cell of B. */
export function mergeReadinessAnswers(answers: VizCellsResponse[]): {
  layers: VizCellsLayer[];
  chunks: Partial<Record<GridLayerId, DecodedChunk[]>>;
} {
  const byId = new Map<GridLayerId, VizCellsLayer>();
  const chunks: Partial<Record<GridLayerId, DecodedChunk[]>> = {};
  for (const response of answers) {
    for (const layer of response.layers) {
      if (!byId.has(layer.id)) byId.set(layer.id, { ...layer, chunks: [] });
      const list = chunks[layer.id] ?? (chunks[layer.id] = []);
      for (const raw of layer.chunks) list.push(decodeChunk(raw));
    }
  }
  return { layers: [...byId.values()], chunks };
}

export const OFF_STATE: VizgridMapState = {
  status: 'off',
  requestedFactor: null,
  servedFactor: null,
  servedZoom: null,
  servedMode: 'auto',
  nativeFactor: null,
  merged: false,
  forcedReason: null,
  response: null,
  chunks: {},
  veil: null,
  sessionOnly: false,
  error: false,
  refreshing: false,
  responseLocationId: null,
  readiness: null,
};

export const NO_FACTORS: readonly number[] = [];

// The in-flight ensure, joined by a second caller for the same key. The map is module-level
// because "one ensure per (List, Location, factor) per open map" is a fact about the tab, not
// about one component: MapView and the drawer hold separate hook instances, and a per-instance
// map would post twice for the one key. The entry is deleted as soon as the call settles, so the
// map never holds a completed answer (that is `jobRef`, per instance).
// The shared promise carries no caller's AbortSignal: a caller that supersedes mid-flight
// (view/zoom change) joins the pending ensure and only its own `cancelled` flag discards the
// result, so an abort of one caller can never starve another caller of the job.
export const pendingEnsures = new Map<string, Promise<VizEnsureResponse>>();

export function ensureOnce(key: string, call: () => Promise<VizEnsureResponse>): Promise<VizEnsureResponse> {
  const joined = pendingEnsures.get(key);
  if (joined) return joined;
  const started = call().finally(() => pendingEnsures.delete(key));
  pendingEnsures.set(key, started);
  return started;
}

// The session memory key is (List, layer, edition, factor, chunk, selection); the stored words are
// the decoded chunk, so a later read that has no persisted data can draw them without re-decoding.
export const KEY_SEP = '\u0000';

export function selectionKeyOf(selection: VizCellsResponse['selection'] | null | undefined): string {
  if (!selection) return '';
  return [
    selection.tcl_years.join(','),
    selection.alert_start,
    selection.alert_end,
    selection.conf.join(','),
    // Only an EF look-back response echoes it, so every other key is byte-identical to before.
    ...(selection.ef_tcl_years ? [`ef:${selection.ef_tcl_years.join(',')}`] : []),
  ].join('|');
}

export function chunkKey(
  listId: string,
  layer: GridLayerId,
  edition: string | null,
  factor: number,
  R: number,
  C: number,
  selectionKey: string,
): string {
  return [listId, layer, edition ?? '', String(factor), String(R), String(C), selectionKey].join(KEY_SEP);
}

export function isAbort(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError';
}

/** "The server refused this request", as distinct from "the request failed".
 *
 *  The wire carries no further discriminator: `fetchJson` throws `ApiError(status, detail)` and does
 *  not propagate the route's `detail.code`, so the status is the contract available here. 400 is
 *  the class the grid routes use for a refusal the caller can act on (`bbox_too_large`,
 *  `factor_not_enabled`, `bbox_invalid`, `zoom_invalid`); the other refusals the routes raise are
 *  404/409/503 (disabled store, missing geometry, no executor), and retrying those at a coarser
 *  factor would be a guess dressed as a retry. A network error is not an `ApiError` at all and is
 *  never a refusal, which keeps the coarser-factor fallback from masking a transport failure. */
export function isServerRefusal(err: unknown): boolean {
  return err instanceof ApiError && err.status === 400;
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/** Overlay the kept session-only words onto the served chunk of the SAME store chunk (R, C),
 *  cell by cell, so the kept word wins wherever it covers and the served word fills the rest.
 *  The result keeps the served chunk's window: it is the CURRENT request's window, so no cell
 *  in view can fall into a gap between two windows. One chunk out per (R, C), which is the ONE
 *  precedence rule both consumers (`cellReadout` and the native painter) then read. */
export function overlayKept(served: DecodedChunk, kept: DecodedChunk): DecodedChunk {
  const out: DecodedChunk = {
    factor: served.factor,
    R: served.R,
    C: served.C,
    row0: served.row0,
    col0: served.col0,
    h: served.h,
    w: served.w,
    state: served.state.slice(),
    highest: served.highest.slice(),
    coverage: served.coverage.slice(),
    known: served.known.slice(),
    drawn: served.drawn.slice(),
  };
  for (let r = 0; r < kept.h; r++) {
    const gr = kept.row0 + r - out.row0;
    if (gr < 0 || gr >= out.h) continue;
    for (let c = 0; c < kept.w; c++) {
      const gc = kept.col0 + c - out.col0;
      if (gc < 0 || gc >= out.w) continue;
      const si = r * kept.w + c;
      const ti = gr * out.w + gc;
      out.state[ti] = kept.state[si];
      out.highest[ti] = kept.highest[si];
      out.coverage[ti] = kept.coverage[si];
      out.known[ti] = kept.known[si];
      out.drawn[ti] = kept.drawn[si];
    }
  }
  return out;
}

/** Decode one layer's chunks, letting the kept session-only words win for the chunks they
 *  hold. The kept chunk is overlaid onto the served chunk of the same store chunk (R, C), so
 *  exactly one chunk per (R, C) leaves this function: the hook cannot hand the painter and
 *  `cellReadout` two different answers for one cell. */
export function decodeLayerChunks(
  listId: string,
  layer: VizCellsLayer,
  selectionKey: string,
  session: Map<string, DecodedChunk>,
  useSession: boolean,
): DecodedChunk[] {
  const out: DecodedChunk[] = [];
  for (const raw of layer.chunks) {
    const served = decodeChunk(raw);
    if (!useSession) {
      out.push(served);
      continue;
    }
    const kept = session.get(chunkKey(listId, layer.id, layer.edition, raw.factor, raw.R, raw.C, selectionKey));
    out.push(kept ? overlayKept(served, kept) : served);
  }
  return out;
}

export function decodeLayers(
  listId: string,
  response: VizCellsResponse,
  session: Map<string, DecodedChunk>,
  useSession: boolean,
): Partial<Record<GridLayerId, DecodedChunk[]>> {
  const key = selectionKeyOf(response.selection);
  const out: Partial<Record<GridLayerId, DecodedChunk[]>> = {};
  for (const id of GRID_LAYER_IDS) {
    const layer = response.layers.find((l) => l.id === id);
    if (!layer) continue;
    out[id] = decodeLayerChunks(listId, layer, key, session, useSession);
  }
  return out;
}

/** Every decoded chunk of a `session_only` response is kept for the tab's life. */
export function rememberLayers(
  listId: string,
  response: VizCellsResponse,
  session: Map<string, DecodedChunk>,
): void {
  const key = selectionKeyOf(response.selection);
  for (const layer of response.layers) {
    for (const raw of layer.chunks) {
      const decoded = decodeChunk(raw);
      session.set(chunkKey(listId, layer.id, layer.edition, raw.factor, raw.R, raw.C, key), decoded);
    }
  }
}

export interface JobHandle {
  key: string;
  jobId: string;
  state: string;
  persist: string | null;
}

