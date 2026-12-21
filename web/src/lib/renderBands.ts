// SPDX-License-Identifier: Apache-2.0
//
// Tiered rendering: band selection, load-time validation and the TS mirrors of shared constants.
//
// This module owns:
//   - the band-selection algorithm, total over the reals, plus the `cell_px` semantics
//     (a floor in CSS pixels);
//   - the six load-time checks on the band table, which fail loudly and refuse to render
//     rather than degrade;
//   - the TS mirrors of constants whose authoritative declarations live in Python. A
//     parity test (renderBandsConfig.parity.test.ts) fails the build if a mirror diverges,
//     so consumers must never restate a Python declaration.
//
// Every physical constant this arithmetic depends on has exactly one declaration per
// language layer, read by every consumer and recomputed by none. The Python declaration is
// authoritative; the TS one is the mirror, and also serves as the `/api/meta` fallback.

import { HYSTERESIS_ZOOM_DEFAULT } from "./renderBandsDefaults";
import type { RenderBand } from "./renderBandsDefaults";

export { RENDER_BAND_DEFAULTS, TIER_FACTOR_LADDER_DEFAULT, HYSTERESIS_ZOOM_DEFAULT } from "./renderBandsDefaults";
export type { RenderBand } from "./renderBandsDefaults";
export {
  LATTICE_PITCH_DEG,
  FOOTPRINT_SNAP_FACTOR,
  EDGE_TOL_PX,
  VIZGRID_DRAW_FLOOR_CSS_PX,
  nativeWindowForBounds,
  snapWindow,
  footprintB,
  windowLatLngBounds,
  cellWindowForBounds,
  cellWindowWithRim,
  vizgridCellCssPx,
  vizgridFactorForZoom,
  nativeFactorOf,
} from "./renderBandsLattice";
export type { NativeWindow, VizgridFactorArgs } from "./renderBandsLattice";

// Projection metres per pixel at zoom 0. One declaration per layer; no consumer recomputes
// it. It is the `/api/meta` fallback. renderBandsConfig.parity.test.ts checks it against
// the server value and that web/src contains exactly one TS declaration.
export const PROJECTION_M_PER_PX_Z0_DEFAULT = 156543.03;

// The zoom domain the bands must exactly partition (check 2b). Read by both validators.
// It has no YAML counterpart, deliberately. Shipped providers over-zoom to at most 19,
// inside 0-22, so the domain is covered.
export const SUPPORTED_ZOOM_DOMAIN: readonly [number, number] = [0, 22];

// TS mirrors of Python declarations; a parity test reads the Python source at build time:
//   COARSEN_STEP        <- app/tier_contract.py:11
//   NATIVE_RESOLUTION_M <- app/core/footprint.py:20 RESOLUTION_M
// Never restate these in a consumer; a divergence fails the build.
export const COARSEN_STEP = 4;
// Divisor modulus for check 3a (every agg must divide it):
// gcd(GRID_COLS, GRID_ROWS) = gcd(3,600,000, 1,800,000) = 1,800,000. The Python mirror
// lives in app/config.py and the parity test keeps the two in step.
export const GRID_GCD_MODULUS = 1_800_000;
// 11.132 = 0.0001 deg * 111_320 m/deg: the true ground size of one native cell at the
// equator, measured off three production stores. Not 10.0, which is the nominal dataset
// name and belongs to the dataset label (10m* + toggle), never to this computed constant.
export const NATIVE_RESOLUTION_M = 11.132;

// Relative tolerance for comparing the metre-based and degree-based footprint forms.
// The metre-based derived-footprint form uses NATIVE_RESOLUTION_M=11.132 with
// PROJECTION_M_PER_PX_Z0=156543.03; the renderer's degree-based form
// (cellDeviceFootprintPx) reconciles through METERS_PER_DEGREE=111_320.0, which
// disagrees with 156543.03's implication (156543.03*256/360 = 111319.488) by 4.599374e-6
// relative (0.512 m/deg). The tolerance is the next decade above that measured
// disagreement (headroom 2.17x): 1e-5. Re-derive it if METERS_PER_DEGREE changes. It
// cannot detect relative errors below 1e-5 (4.2e-5 px on a 4.19 CSS px cell); a spurious
// devicePixelRatio factor is a relative error of 1.0, i.e. 10^5 times the tolerance.
export const PARITY_REL_TOL = 1e-5;

// Collapse rule: a band whose tier (agg) is not in the enabled ladder resolves to the
// coarsest enabled tier. This is a defined fallback, not an error and not a skip. With the
// default ladder the z0-8 bands (agg 960/7500/60000) resolve to 125. A finer-than-intended
// tier is safe because it never hides data; it only risks a cell below the rendering
// floor, which the disclosure predicate covers.
//
// The enabled set comes from the server (`/api/meta` marks disabled bands) and is never
// duplicated as a client ladder; `enabledAggs(bands)` rebuilds it from the per-band
// `disabled` flags.
export function coarsestEnabledTier(enabled: readonly number[]): number {
  return enabled.length === 0 ? 1 : Math.max(...enabled);
}

/** The enabled aggs, derived from the server-authored per-band `disabled` flags. */
export function enabledAggs(bands: readonly RenderBand[]): number[] {
  return bands.filter(b => !b.disabled).map(b => b.agg);
}

// The agg a band renders at: its own agg if that tier is enabled, otherwise the coarsest
// enabled tier (the collapse rule). `enabled` comes from `enabledAggs(bands)`.
export function effectiveAggForBand(
  band: RenderBand,
  enabled: readonly number[],
): number {
  const enabledSet = new Set(enabled);
  if (enabledSet.has(band.agg)) return band.agg;
  return coarsestEnabledTier(enabled);
}

// Hold-window predicate, shared by `selectBand` (step 1) and other callers so the band
// inequality exists in one place.
//
// True for an enabled band whose closed window [zoom_min - h, zoom_max + h] contains
// `zoom`. The window is closed on both ends: ties resolve toward holding.
export function inHoldWindow(band: RenderBand, zoom: number, hysteresisZoom: number): boolean {
  return !band.disabled
    && zoom >= band.zoom_min - hysteresisZoom
    && zoom <= band.zoom_max + hysteresisZoom;
}

// The finest enabled band, which is what the MAX state asks the server for.
//
// This is deliberately not `selectBand`'s question. `selectBand` is stateful: it holds the
// band already displayed through the hysteresis window. This function has no current-band
// input and no hold, so the two answers differ whenever a finer band's window has opened
// while the displayed band is still held.
//
// The answer is independent of zoom (zoom is never an admission criterion) and of
// hysteresis. Bands are finest-first (`RENDER_BAND_DEFAULTS`, agg ascending), so the
// finest enabled band is the lowest index whose row is not disabled. The server does not
// refuse a tuple because of its zoom, so a zoom outside every hold window is no reason to
// send no tuple.
//
// The two `null` returns are both load-bearing:
// 1. `null` when `zoom` is not finite. A non-finite zoom is not a position and cannot
//    parameterise a tuple (`endpoints.ts`'s all-or-none guard would still send it).
// 2. `null` when no band is enabled. There is no band to name, and sending no tuple
//    correctly falls back to the server's own selection.
// A caller that cannot name an enabled band must send no tuple and stay on the server's
// own selection, never fall back to index 0.
//
// Returns the index as well as the band because the wire requires the full tuple: `agg`
// alone is refused (`parameter_missing`), and the index is the `band` member.
export function finestAdmissibleBand(
  bands: readonly RenderBand[],
  zoom: number,
  // Retained for call-site compatibility. The answer does not depend on hysteresis, so
  // it is not read here; callers (MapView, LocationDetailDrawer) still pass it by position.
  _hysteresisZoom: number,
): { index: number; band: RenderBand } | null {
  // A non-finite zoom is not a position; `null` keeps the caller on the server's selection.
  if (!Number.isFinite(zoom)) return null;
  const enabled = enabledAggs(bands);
  // No enabled band means no band to name (second `null` above). `enabledAggs` is the
  // single source of the enabled set.
  if (enabled.length === 0) return null;
  for (let i = 0; i < bands.length; i++) {
    if (!bands[i].disabled) return { index: i, band: bands[i] };
  }
  // Unreachable while `enabled.length > 0` (enabledAggs derives from `!disabled`); kept so
  // the function is total.
  return null;
}

// Band selection, total over the reals.
//
// Precondition: `bands` satisfies `validateRenderBands`. `selectBand` is not defined on an
// unvalidated table; validation refuses before selection.
//
// Domain: any real zoom (integral or not, in-domain or not). Codomain: [0, bands.length).
// For every zoom and every `currentBandId` (including one indexing no band) it returns an
// index that exists in `bands`; it never returns undefined, never goes out of range and
// never throws.
//
// Step 1, hysteresis hold (always evaluated first). If currentBandId is non-null and
// `bands[currentBandId]` exists, let b = bands[currentBandId]. If
// zoom >= b.zoom_min - h and zoom <= b.zoom_max + h, return currentBandId. The widened
// window is closed on both ends: a zoom exactly on zoom_max + h holds.
//
// Step 2, direct match (reached once the hold is released, or on first render). Return the
// index i with zoom >= bands[i].zoom_min and zoom < bands[i].zoom_max + 1, i.e. the
// half-open window [zoom_min, zoom_max + 1). No hysteresis widening applies here. Given
// check 2a's integral, in-domain bounds, these windows are disjoint with union [0, 23), so
// the real-valued partition holds by construction.
//
// Step 3, no-match fallback (hold released and no match, i.e. zoom is outside the declared
// domain):
//   (a) if currentBandId is non-null and `bands[currentBandId]` exists, return it (same
//       existence guard as step 1, so an out-of-range id is never returned);
//   (b) otherwise, including when currentBandId does not index an existing band, return the
//       band containing clamp(Math.round(zoom), SUPPORTED_ZOOM_DOMAIN), which
//       exists because check 2b guarantees the bands cover the domain.
//
// Pure and referentially transparent: no clock, no randomness, no module state.
export function selectBand(
  zoom: number,
  bands: RenderBand[],
  currentBandId: number | null,
  hysteresisZoom: number,
): number {
  // Enabled-only selection (the collapse rule). The enabled set comes from the
  // server-authored per-band `disabled` flags (`/api/meta`), never from a client ladder.
  //
  // A band whose tier is not enabled resolves to the coarsest enabled band. With the
  // default ladder the z0-8 geometry (agg 960/7500/60000) resolves to the 125 band, which
  // is the set the server materialises; requesting 960/7500/60000 directly would get
  // HTTP 400. `selectBand` never returns a disabled band and never throws.
  const enabled = enabledAggs(bands);
  // The coarsest enabled tier (1 when nothing is enabled).
  const collapseTier = coarsestEnabledTier(enabled);
  // Index of the band carrying the collapse tier. Bands are finest-first, so this is the
  // last band in array order whose agg equals it. If no band carries the tier (an
  // all-disabled config) fall back to index 0, the finest band: finer-than-intended is
  // safe (see the collapse rule above).
  let collapseBandIndex = 0;
  for (let i = bands.length - 1; i >= 0; i--) {
    if (bands[i].agg === collapseTier) {
      collapseBandIndex = i;
      break;
    }
  }

  // Step 1: hysteresis hold, closed window [zoom_min - h, zoom_max + h]. The hold applies
  // only to an enabled band; a disabled band is never held or returned, even mid-window.
  if (currentBandId !== null && Number.isFinite(currentBandId) && currentBandId >= 0 && currentBandId < bands.length) {
    const b = bands[currentBandId];
    // The inequality lives in `inHoldWindow` so the MAX state and the hysteresis hold
    // cannot drift apart: `b && !b.disabled && zoom >= min - h && zoom <= max + h`.
    if (b && inHoldWindow(b, zoom, hysteresisZoom)) {
      return currentBandId;
    }
  }

  // Step 2: direct match over the half-open partition [zoom_min, zoom_max + 1). A matched
  // disabled band resolves to the coarsest enabled band (collapse rule).
  for (let i = 0; i < bands.length; i++) {
    if (zoom >= bands[i].zoom_min && zoom < bands[i].zoom_max + 1) {
      return bands[i].disabled ? collapseBandIndex : i;
    }
  }

  // Step 3: no-match fallback (zoom outside the declared domain).
  // (a) hold the current band if it still indexes an existing, enabled band.
  if (currentBandId !== null && Number.isFinite(currentBandId) && currentBandId >= 0 && currentBandId < bands.length) {
    const b = bands[currentBandId];
    if (b && !b.disabled) {
      return currentBandId;
    }
  }
  // (b) otherwise return the band containing the clamped, rounded zoom. Check 2b
  // guarantees it exists. A disabled match here also resolves to the coarsest enabled
  // band, so selection stays total out of domain.
  const [lo, hi] = SUPPORTED_ZOOM_DOMAIN;
  const clamped = Math.min(hi, Math.max(lo, Math.round(zoom)));
  for (let i = 0; i < bands.length; i++) {
    if (clamped >= bands[i].zoom_min && clamped < bands[i].zoom_max + 1) {
      return bands[i].disabled ? collapseBandIndex : i;
    }
  }
  // Unreachable on a validated table (check 2b guarantees coverage of the domain). The
  // function stays total: return the last band rather than throw.
  return bands.length - 1;
}

// The six load-time checks (fail loudly; refuse rather than degrade).
export interface ValidateRenderBandsOptions {
  hysteresisZoom?: number;
  projectionMPerPxZ0?: number;
  domain?: readonly [number, number];
}

/**
 * Validate the fetched band table at load. Throws a descriptive Error on the first
 * violated check. On refusal the map must render nothing and show an explicit error:
 * never a best-effort band, and never RENDER_BAND_DEFAULTS in place of a table that was
 * present but invalid (absent means defaults; invalid means refuse).
 */
export function validateRenderBands(bands: RenderBand[], opts: ValidateRenderBandsOptions = {}): void {
  const hysteresisZoom = opts.hysteresisZoom ?? HYSTERESIS_ZOOM_DEFAULT;
  const projectionMPerPxZ0 = opts.projectionMPerPxZ0 ?? PROJECTION_M_PER_PX_Z0_DEFAULT;
  const [domainLo, domainHi] = opts.domain ?? SUPPORTED_ZOOM_DOMAIN;

  // check 4: numeric-only columns, finite.
  for (const b of bands) {
    for (const [name, value] of Object.entries({ zoom_min: b.zoom_min, zoom_max: b.zoom_max, agg: b.agg, cell_px: b.cell_px }) as Array<[string, number]>) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`ui.render_bands: ${name} must be a finite number, got ${value} (check 4)`);
      }
    }
  }

  // check 1: cell_px >= 1.
  for (const b of bands) {
    if (b.cell_px < 1) {
      throw new Error(`ui.render_bands band ${b.zoom_min}-${b.zoom_max}: cell_px must be >= 1, got ${b.cell_px} (check 1)`);
    }
  }

  // check 2a: well-formedness — integral, ordered, in-domain bounds.
  for (const b of bands) {
    if (!Number.isInteger(b.zoom_min)) {
      throw new Error(`ui.render_bands: zoom_min must be an integer, got ${b.zoom_min} (check 2a)`);
    }
    if (!Number.isInteger(b.zoom_max)) {
      throw new Error(`ui.render_bands: zoom_max must be an integer, got ${b.zoom_max} (check 2a)`);
    }
    if (b.zoom_min > b.zoom_max) {
      throw new Error(`ui.render_bands band ${b.zoom_min}-${b.zoom_max}: zoom_min must be <= zoom_max (check 2a)`);
    }
    if (b.zoom_min < domainLo || b.zoom_max > domainHi) {
      throw new Error(
        `ui.render_bands band ${b.zoom_min}-${b.zoom_max}: bounds must lie within SUPPORTED_ZOOM_DOMAIN [${domainLo}, ${domainHi}] (check 2a)`,
      );
    }
  }

  // check 2b: every integer zoom in the domain matches exactly one band.
  for (let z = domainLo; z <= domainHi; z++) {
    const matches = bands.filter((b) => b.zoom_min <= z && z < b.zoom_max + 1);
    if (matches.length !== 1) {
      throw new Error(
        `ui.render_bands: zoom ${z} must match exactly one band, got ${matches.length} (check 2b — a gap or overlap in the partition)`,
      );
    }
  }

  // check 3a: every band agg is a positive integer dividing the native-grid gcd.
  for (const b of bands) {
    if (!Number.isInteger(b.agg) || b.agg < 1 || GRID_GCD_MODULUS % b.agg !== 0) {
      throw new Error(
        `ui.render_bands band ${b.zoom_min}-${b.zoom_max}: agg ${b.agg} does not divide the native-grid gcd (${GRID_GCD_MODULUS}) (check 3a)`,
      );
    }
  }

  // check 5: hysteresis_zoom >= 0 and finite.
  if (typeof hysteresisZoom !== 'number' || !Number.isFinite(hysteresisZoom) || hysteresisZoom < 0) {
    throw new Error(`ui.hysteresis_zoom must be a finite number >= 0, got ${hysteresisZoom} (check 5)`);
  }

  // check 6: derived-footprint floor, in CSS px. NATIVE_RESOLUTION_M and
  // projectionMPerPxZ0 are read, never inlined. Every offending band is named, with both
  // numbers per band.
  const check6: string[] = [];
  for (const b of bands) {
    const derived = (b.agg * NATIVE_RESOLUTION_M) / (projectionMPerPxZ0 / 2 ** b.zoom_min);
    if (derived < b.cell_px) {
      check6.push(
        `band ${b.zoom_min}-${b.zoom_max}: derived footprint ${derived.toFixed(4)} CSS px < cell_px ${b.cell_px}`,
      );
    }
  }
  if (check6.length > 0) {
    throw new Error(
      `ui.render_bands fails check 6 (derived-footprint floor, invariant 4): ${check6.join('; ')}`,
    );
  }
}

/**
 * The one field the Live-zoom panel's data figures read. `cellGroundMeters`, `nativeRatio`
 * and the effective-band caption are all functions of `agg` alone (PixelScaleReadout.tsx),
 * and the vizgrid path has a served factor to hand it, not a band. Typing the panel's
 * input as this narrower shape makes that dependency checkable by the compiler. A full
 * `RenderBand` still satisfies it.
 */
export interface AggOnlyBand {
  agg: number;
}

/**
 * Derived footprint in CSS px for a band at its coarsest zoom. Shared by
 * the validator and the projection parity test. Reads the declared constants, never inline
 * literals.
 */
export function derivedFootprintCssPx(band: RenderBand, projectionMPerPxZ0: number = PROJECTION_M_PER_PX_Z0_DEFAULT): number {
  return (band.agg * NATIVE_RESOLUTION_M) / (projectionMPerPxZ0 / 2 ** band.zoom_min);
}

// The two helpers the calibration readout reads. Both derive from the live band selection
// (`RenderBand.agg`) and the declared NATIVE_RESOLUTION_M, never from per-zoom literals, so
// changing the band table changes the readout with no other edit.
//
// `agg` is a linear coarsening factor over the 10 m native grid, not an area factor: the
// ground size of one rendered analysis cell is `band.agg * NATIVE_RESOLUTION_M`. The server's
// grid builder confirms this by stepping each axis separately by the factor
// (`app/core/gridcells.py:191-192`: `cdx = dx * factor; cdy = dy * factor`).
//
// The figure is only equator-nominal: grid steps in degrees and metres are recovered with
// the fixed `METERS_PER_DEGREE = 111_320.0` (`app/core/footprint.py:21`), so it is exact
// north-south at every latitude and exact east-west only at the equator. The readout must
// state that bound on the surface.
export function cellGroundMeters(band: AggOnlyBand): number {
  return band.agg * NATIVE_RESOLUTION_M;
}

/**
 * The ratio of one cell's ground size to the native resolution. Computed from the two
 * declared values (`cellGroundMeters` / `NATIVE_RESOLUTION_M`), never restated as a
 * literal, so it stays correct if NATIVE_RESOLUTION_M changes.
 */
export function nativeRatio(band: AggOnlyBand): number {
  return cellGroundMeters(band) / NATIVE_RESOLUTION_M;
}

/**
 * The factor the Cell-detail chip may state, or `null` when it may state none.
 *
 * The dialog keeps the previous response while a refresh is in flight (that is what
 * `refreshing` means), so `servedBand` still resolves to the previous band after a MAX
 * toggle. Reading it then would make the chip present a superseded factor as current. One
 * label must never mix two states: the mode word comes from the store and changes
 * immediately, so the factor must come from a completed response or not at all.
 *
 * This is a function rather than an inline ternary so a test can drive it directly. It
 * derives the number from `nativeRatio`, so the chip and the Live-zoom panel cannot
 * disagree about what was served.
 */
export function servedRatioForChip(refreshing: boolean, servedBand: RenderBand | null): number | null {
  if (refreshing) return null;
  return servedBand ? nativeRatio(servedBand) : null;
}

// Screen metres per pixel at a zoom and latitude, declared here beside the projection
// constant:
//
// screenMetresPerPixel(zoom, latDeg, projectionMPerPxZ0)
//   = projectionMPerPxZ0 / 2**zoom * cos(latDeg * Math.PI / 180)
//
// - A view property (per screen pixel), not the data cell size: `cellGroundMeters` is a
//   data-grid property, constant across every zoom inside a band and independent of
//   latitude. The panel must not receive the zoom operand, so no `z` / `min` / `max`
//   operands appear here.
// - projectionMPerPxZ0 is a parameter, read from the surface
//   (renderBandsSurface.projectionMPerPxZ0), never the constant at the call site, because
//   the server may ship a different projection.
// - CSS pixels; devicePixelRatio is not involved anywhere.
// - The three parameters have no default values, so `Function.length === 3` mechanically
//   guarantees the whole parameter list travels with the real wiring. A defaulted
//   projectionMPerPxZ0 would be exactly the hardcode the projection parity test forbids.
export function screenMetresPerPixel(
  zoom: number,
  latDeg: number,
  projectionMPerPxZ0: number,
): number {
  return (projectionMPerPxZ0 / 2 ** zoom) * Math.cos((latDeg * Math.PI) / 180);
}
