// SPDX-License-Identifier: Apache-2.0

import { HYSTERESIS_ZOOM_DEFAULT, RENDER_BAND_DEFAULTS } from "./renderBandsDefaults";

// Client half of the global-grid lattice.
//
// These pure functions decide the drawn tier, the 2 CSS px draw floor, footprint B and the
// response rim. They are the single client declaration of those rules; MapLayers paints
// what they answer. The constants mirror the Python declarations: LATTICE_PITCH_DEG is held
// equal by a shared fixture (tests/fixtures/vizgrid_wire_v1.json), and
// FOOTPRINT_SNAP_FACTOR, EDGE_TOL_PX and VIZGRID_CHUNK by source-parity tests.

// The lattice pitch. Bitwise equal to LATTICE_PITCH_DEG in `app/tier_contract.py`
// (= footprint.RESOLUTION_M / footprint.METERS_PER_DEGREE = 11.132 / 111_320.0).
// There is deliberately no TS METERS_PER_DEGREE: the pitch is a single mirrored value, held
// equal by the fixture's `lattice` block and never re-derived here.
export const LATTICE_PITCH_DEG = 9.999999999999999e-05;
// Footprint B snaps out to whole 64-cell windows (mirror: app/tier_contract.py).
export const FOOTPRINT_SNAP_FACTOR = 64;
// A bound within this many native px of a pixel edge snaps to that edge
// (mirror: EDGE_TOL_PX in app/tier_contract.py).
export const EDGE_TOL_PX = 1e-6;
// The 2 CSS px draw floor. The drawn-tier floor and the coarse glyph minimum both read it;
// no consumer restates the literal 2.
export const VIZGRID_DRAW_FLOOR_CSS_PX = 2;

/** Global native px, half-open [row0, row1) x [col0, col1) — the Python NativeWindow. */
export interface NativeWindow {
  row0: number;
  col0: number;
  row1: number;
  col1: number;
}

// Derived from the one declared pitch, never declared twice (the Python derivation is
// int(round(180/pitch)) / int(round(360/pitch)) in app/tier_contract.py).
const latticeRows = (): number => Math.round(180 / LATTICE_PITCH_DEG);
const latticeCols = (): number => Math.round(360 / LATTICE_PITCH_DEG);

const isPixelEdge = (u: number): boolean => Math.abs(u - Math.round(u)) <= EDGE_TOL_PX;
const boundLo = (u: number): number => (isPixelEdge(u) ? Math.round(u) : Math.floor(u));
const boundHi = (u: number): number => (isPixelEdge(u) ? Math.round(u) : Math.floor(u) + 1);

/** The native px a bbox meets, snapped out to whole px; bounds clamp to the lattice
 *  (the TS mirror of `app/tier_contract.native_window_for_bounds`). */
export function nativeWindowForBounds(minx: number, miny: number, maxx: number, maxy: number): NativeWindow {
  minx = Math.min(Math.max(Number(minx), -180), 180);
  maxx = Math.min(Math.max(Number(maxx), -180), 180);
  miny = Math.min(Math.max(Number(miny), -90), 90);
  maxy = Math.min(Math.max(Number(maxy), -90), 90);
  if (minx > maxx) maxx = minx;
  if (miny > maxy) maxy = miny;

  let col0 = boundLo((minx + 180) / LATTICE_PITCH_DEG);
  let col1 = boundHi((maxx + 180) / LATTICE_PITCH_DEG);
  let row0 = boundLo((90 - maxy) / LATTICE_PITCH_DEG);
  let row1 = boundHi((90 - miny) / LATTICE_PITCH_DEG);

  const rows = latticeRows();
  const cols = latticeCols();
  col0 = Math.min(Math.max(col0, 0), cols);
  col1 = Math.min(Math.max(col1, 0), cols);
  row0 = Math.min(Math.max(row0, 0), rows);
  row1 = Math.min(Math.max(row1, 0), rows);
  if (col1 <= col0) {
    col1 = Math.min(col0 + 1, cols);
    col0 = Math.max(col1 - 1, 0);
  }
  if (row1 <= row0) {
    row1 = Math.min(row0 + 1, rows);
    row0 = Math.max(row1 - 1, 0);
  }
  return { row0, col0, row1, col1 };
}

/** Snap a window OUT to whole `factor` cells (the TS mirror of `tier_contract.snap_window`). */
export function snapWindow(win: NativeWindow, factor: number): NativeWindow {
  const f = Math.trunc(factor);
  if (!Number.isFinite(f) || f < 1) throw new Error(`factor must be >= 1, got ${factor}`);
  return {
    row0: Math.floor(win.row0 / f) * f,
    col0: Math.floor(win.col0 / f) * f,
    row1: Math.ceil(win.row1 / f) * f,
    col1: Math.ceil(win.col1 / f) * f,
  };
}

/** Footprint B — the geometry bbox snapped OUT to whole `FOOTPRINT_SNAP_FACTOR` cells
 *  (the TS mirror of `app.core.vizgrid.footprint`). */
export function footprintB(minx: number, miny: number, maxx: number, maxy: number): NativeWindow {
  return snapWindow(nativeWindowForBounds(minx, miny, maxx, maxy), FOOTPRINT_SNAP_FACTOR);
}

/** The geographic bounds of a window whose coordinates are in `factor`-cell units
 *  (factor defaults to 1, i.e. native px). Leaflet [[south, west], [north, east]]. */
export function windowLatLngBounds(
  win: NativeWindow,
  factor = 1,
): [[number, number], [number, number]] {
  const f = factor;
  const west = -180 + win.col0 * f * LATTICE_PITCH_DEG;
  const east = -180 + win.col1 * f * LATTICE_PITCH_DEG;
  const north = 90 - win.row0 * f * LATTICE_PITCH_DEG;
  const south = 90 - win.row1 * f * LATTICE_PITCH_DEG;
  return [[south, west], [north, east]];
}

/** The `factor`-cell window a bbox meets, clamped to the lattice: `cellWindowWithRim`
 *  without the one-cell rim. This is "the view's cells at the drawn tier, rim excluded";
 *  the request window (`cellWindowWithRim`) is this window grown by one ring. Using one
 *  derivation keeps the cells the map requests and the cells the key calls "the view" in
 *  agreement. Returned in tier-cell units. */
export function cellWindowForBounds(
  bounds: [number, number, number, number],
  factor: number,
): NativeWindow {
  const f = Math.max(1, Math.trunc(factor));
  const win = nativeWindowForBounds(bounds[0], bounds[1], bounds[2], bounds[3]);
  const rows = Math.ceil(latticeRows() / f);
  const cols = Math.ceil(latticeCols() / f);
  const clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, v));
  return {
    row0: clamp(Math.floor(win.row0 / f), rows),
    col0: clamp(Math.floor(win.col0 / f), cols),
    row1: clamp(Math.ceil(win.row1 / f), rows),
    col1: clamp(Math.ceil(win.col1 / f), cols),
  };
}

/** The view's tier cells plus one ring, clamped to the lattice. The request covers the view
 *  plus one cell so the rim edge is known. Returned in tier-cell units. */
export function cellWindowWithRim(
  bounds: [number, number, number, number],
  factor: number,
): NativeWindow {
  const f = Math.max(1, Math.trunc(factor));
  const win = cellWindowForBounds(bounds, f);
  const rows = Math.ceil(latticeRows() / f);
  const cols = Math.ceil(latticeCols() / f);
  return {
    row0: Math.max(0, win.row0 - 1),
    col0: Math.max(0, win.col0 - 1),
    row1: Math.min(rows, win.row1 + 1),
    col1: Math.min(cols, win.col1 + 1),
  };
}

/** The on-screen x-extent, in CSS px, of one `factor`-cell at `zoom`.
 *  s(f, z) = f · LATTICE_PITCH_DEG · 256 · 2^z / 360. The same x-extent is used for both
 *  the tier rule and the glyph side. */
export function vizgridCellCssPx(factor: number, zoom: number): number {
  return (factor * LATTICE_PITCH_DEG * 256 * 2 ** zoom) / 360;
}

/** The zoom at which `factor`'s cell reaches `switchCssPx`. */
const zoomAtSwitch = (factor: number, switchCssPx: number): number =>
  Math.log2((switchCssPx * 360) / (factor * LATTICE_PITCH_DEG * 256));

export interface VizgridFactorArgs {
  zoom: number;
  factors: readonly number[];
  current: number | null;
  hysteresisZoom?: number;
  switchCssPx?: number;
}

/**
 * The drawn tier for a zoom: the finest enabled factor whose cell is at least
 * `switchCssPx` CSS px wide, held on `current` while any zoom in the hysteresis window
 * still resolves to it. Returns `null` when the result's cell is under
 * `VIZGRID_DRAW_FLOOR_CSS_PX`, the zoom is not finite, or the list is empty.
 */
export function vizgridFactorForZoom(a: VizgridFactorArgs): number | null {
  const { zoom, factors, current } = a;
  const hysteresisZoom = a.hysteresisZoom ?? HYSTERESIS_ZOOM_DEFAULT;
  const switchCssPx = a.switchCssPx ?? RENDER_BAND_DEFAULTS[0].cell_px;

  if (!Number.isFinite(zoom)) return null;
  if (factors.length === 0) return null;

  const sorted = [...factors].sort((x, y) => x - y);
  const ruleAt = (z: number): number => {
    for (const f of sorted) {
      if (vizgridCellCssPx(f, z) >= switchCssPx) return f;
    }
    return sorted[sorted.length - 1];
  };

  let result: number;
  if (current !== null && sorted.includes(current)) {
    const idx = sorted.indexOf(current);
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const isCoarsest = idx === sorted.length - 1;
    // The z' interval where ruleAt(z') === current: bounded below by where current
    // reaches the switch (unbounded when current is the coarsest, since it is the
    // fallback), above by where the next finer factor reaches it.
    const lo = isCoarsest ? Number.NEGATIVE_INFINITY : zoomAtSwitch(current, switchCssPx);
    const hi = prev === null ? Number.POSITIVE_INFINITY : zoomAtSwitch(prev, switchCssPx);
    const windowLo = zoom - hysteresisZoom;
    const windowHi = zoom + hysteresisZoom;
    const holds = Math.max(windowLo, lo) <= Math.min(windowHi, hi) + 1e-12;
    result = holds ? current : ruleAt(zoom);
  } else {
    result = ruleAt(zoom);
  }

  if (vizgridCellCssPx(result, zoom) < VIZGRID_DRAW_FLOOR_CSS_PX) return null;
  return result;
}

// There is deliberately no separate "forced size" function. `vizgridFactorForZoom` already
// answers the settled tier with the hysteresis hold, and the forced view asks exactly that
// at the same settled zoom with the same history (see `useVizgridMap`). "Can native be drawn
// here?" is not a size question with its own ladder walk: it compares native's own cell
// (`nativeFactorOf` x `vizgridCellCssPx`) against one device pixel, at the one call site that
// has the ratio. A second stateless "finest drawable factor" function would be a duplicate
// answer to a question the tier rule already settles. A test greps for the removed
// function's identifier, so it is not named here.

/**
 * Native, in one place: the finest enabled factor of the served ladder.
 *
 * The ladder is `meta.viz.tier_factors`. The shipped ladder is [1, 8, 16, 64], so native is
 * 1, but nothing here assumes that: a deployment whose ladder starts at 8 has native 8. A
 * non-finite or non-positive entry is not a factor, and an empty (or all-invalid) ladder
 * has no native: the result is `null`, never a literal.
 */
export function nativeFactorOf(factors: readonly number[]): number | null {
  let best: number | null = null;
  for (const f of factors) {
    if (!Number.isFinite(f) || f < 1) continue;
    if (best === null || f < best) best = f;
  }
  return best;
}
