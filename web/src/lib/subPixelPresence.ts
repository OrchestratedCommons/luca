// SPDX-License-Identifier: Apache-2.0
//
// THE PDF EXPORT'S SUB-PIXEL PRESENCE DISCLOSURE, derived from cell pitch.
//
// The PDF export states when the exported detail is Max and cell pitch at the exported zoom is below one
// device pixel, i.e. isolated presence may not be visible. The on-screen text stays retired.
//
// The predicate is a pure function of FOUR facts the exporting map already holds: the cell-detail mode, the
// zoom, the printed pitch scale and the served cells' pitch in degrees. It reads no paint state (there is no
// floor state to read) and no clock; MapLayers evaluates it AT THE EXPORT INSTANT through the
// `readSubPixelPresenceDisclosed` thunk on `MapKeyLiveState` (pdfLegend.ts).
//
// WHY THE SERVED PITCH AND NOT A NATIVE CONSTANT: at Max the served pitch IS the 1x pitch (band 0, agg 1 — the
// finest enabled band). When the server coarsens a Max request under its budget the painted cells are LARGER
// than 1x and the disclosure correctly stays off — the statement is about the cells in the exported image.
// Auto never discloses: Auto is the presence-preserving detail; its bands keep a cell at or
// above ~2 device pixels at every zoom by the band table's own invariant.

import { cellDeviceFootprintPx } from './compositeGrid';
import type { CellDetailMode } from './cellDetailMode';

/** One device pixel — the pitch below which an isolated cell may rasterise to nothing. */
export const SUB_PIXEL_PITCH_DEVICE_PX = 1;

export interface SubPixelPresenceInputs {
  /** The shared session cell-detail mode at the export instant. */
  cellDetailMode: CellDetailMode;
  /** The exporting map's zoom; `null` outside a map (nothing to state). */
  zoom: number | null;
  /**
   * THE QUANTITY THIS PREDICATE COMPARES, STATED ONCE.
   *
   * The predicate compares the PRINTED pitch against one pixel OF THE PRINTED RASTER:
   *
   *     printed pitch (printed px) = cell pitch (CSS px) x printedPitchScale
   *
   * and the claim is made when that product is below `SUB_PIXEL_PITCH_DEVICE_PX`.
   *
   * `printedPitchScale` is therefore NOT "the device pixel ratio" in the general case: it is the scale
   * the image is actually rasterised at. For the PDF export that scale is `pdfCaptureScale(dpr)`
   * (`lib/pdfCapture.ts` — `min(dpr, PDF_CAPTURE_MAX_SCALE)`), so at DPR <= 2 it equals the DPR and the
   * two readings agree; at DPR > 2 the capture is capped and only the PRINTED reading is right. The
   * on-screen (DPR) reading and the printed reading are the same quantity exactly while the capture is
   * uncapped, and this field is the one the export passes.
   */
  printedPitchScale: number;
  /** The served cells' width in degrees (`renderData.grid_resolution[0]`); `null` when no grid is rendered. */
  cellWidthDeg: number | null;
}

/** The served cell's width in the printed image's own pixels at the given zoom / printed scale. */
export function servedCellPitchDevicePx(args: { cellWidthDeg: number; zoom: number; printedPitchScale: number }): number {
  return cellDeviceFootprintPx({
    cellWidthDeg: args.cellWidthDeg,
    zoom: args.zoom,
    devicePixelRatio: args.printedPitchScale,
  });
}

/** Why a view's drawn cells are coarser than native. */
export type ResolutionReason = 'sub_pixel' | 'envelope';

/** The ONE answer to "is this view merged, and why" — see `resolutionClaim` below. */
export interface ResolutionClaim {
  /** TRUE iff the cells actually drawn are coarser than native: NO surface may then claim Max resolution. */
  merged: boolean;
  /**
   * The FORCED state's reason — non-null only when the user's choice is Max AND the screen cannot show it — or
   * `null` when the view is native, when the merge is the user's OWN choice (Auto chosen deliberately states no
   * reason: nothing was forced on them, and the two must be distinguishable), or when the native cell's
   * size at the served zoom is NOT evaluable: no measurement, no cause claimed.
   */
  reason: ResolutionReason | null;
}

/**
 * THE ONE DECLARATION OF THE FORCED (MERGED) STATE AND ITS REASON.
 *
 * `servedRatio` is the ratio of the cells ACTUALLY DRAWN (the vizgrid served factor, or the legacy
 * `/grid` `served_agg`); `nativeRatio` is the finest enabled factor of the served ladder — NATIVE.
 * A view is MERGED iff the drawn ratio is strictly above native, and then no surface text may claim
 * "Max resolution". This is a fact about the drawn cells, so it holds on BOTH paths and for
 * every cause of the merge (a sub-pixel zoom, a budget `substituted` answer, a 400 the retry ladder
 * answered coarser, a disabled-band collapse): the caller never has to name the cause.
 *
 * The REASON is derived from the same one threshold: when the native cell at the settled zoom is
 * itself under one screen pixel (`nativeCellCssPx x devicePixelRatio < SUB_PIXEL_PITCH_DEVICE_PX`)
 * the view is merged because native CANNOT be shown at this zoom — the sub-pixel statement, which
 * names the zoom as the remedy. Otherwise native IS drawable and the merge came from the request's
 * SIZE (the envelope: a budget substitution or a too-large refusal) — the envelope statement.
 *
 * THE REASON IS STATED ONLY WHEN IT WAS MEASURED, AND `nativeCellCssPx` IS THE MEASUREMENT. When the native
 * cell's size is NOT evaluable (no zoom known yet — e.g. a surface whose live map has not reported one — or a
 * non-finite value), `envelope` would be a definite cause asserted from no measurement at all, and the two
 * statements are not interchangeable: `envelope` tells the reader the request was too LARGE for the budget, which
 * is false at a zoom where native could not be drawn anyway. So a merged view with an unknown native cell size
 * claims the LABEL (`merged: true` — the drawn ratio IS above native, and that is measured) and WITHHOLDS the
 * reason. Same rule as the non-evaluable ratios above: a claim that cannot be grounded is not made.
 *
 * THE REASON IS THE FORCED STATE'S, AND THAT IS WHY THE MODE IS AN INPUT. A user-chosen Auto is merged too —
 * it may not claim Max resolution — but nothing was forced on the reader, so it carries NO reason (one
 * state distinguishes 'Auto because native cannot be drawn' (forced, with its reason) from 'Auto because the user
 * chose it'). Collapsing the two would make that statement unstateable.
 *
 * Non-evaluable inputs (no served ratio, no native ratio, a non-finite ratio) claim NOTHING: a claim
 * that cannot be grounded in measured ratios is not made.
 */
export function resolutionClaim(args: {
  /** The user's choice at the settled zoom. A merged view the user CHOSE carries no reason. */
  mode: CellDetailMode;
  servedRatio: number | null;
  nativeRatio: number | null;
  /** The native cell's on-screen width in CSS px at the settled zoom (`vizgridCellCssPx(native, zoom)`). */
  nativeCellCssPx: number | null;
  /** The scale the image is rasterised at — the display's device pixel ratio, read by the surface. The EXPORT's
   *  own claim (the PDF legend's resolution line) passes the PRINTED scale, `pdfCaptureScale(dpr)`. */
  devicePixelRatio: number;
}): ResolutionClaim {
  const { mode, servedRatio, nativeRatio, nativeCellCssPx, devicePixelRatio } = args;
  if (
    servedRatio === null || nativeRatio === null ||
    !Number.isFinite(servedRatio) || !Number.isFinite(nativeRatio) || nativeRatio <= 0
  ) {
    return { merged: false, reason: null };
  }
  if (servedRatio <= nativeRatio) return { merged: false, reason: null };
  // MERGED — and then the reason is stated ONLY for the forced state: a user-chosen Auto is merged by the user's
  // own decision, so no reason is claimed for it.
  if (mode !== 'max') return { merged: true, reason: null };
  // The native cell's size is the reason's ONLY measurement: without it there is no ground for either statement
  // (see the block above). `envelope` is therefore reachable only when native WAS drawable at the served zoom and
  // the served ratio is still above native — the merge came from the request's size, and that was measured.
  const nativeCellEvaluable =
    nativeCellCssPx !== null && Number.isFinite(nativeCellCssPx) && nativeCellCssPx > 0 &&
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0;
  if (!nativeCellEvaluable) return { merged: true, reason: null };
  const subPixel = nativeCellCssPx * devicePixelRatio < SUB_PIXEL_PITCH_DEVICE_PX;
  return { merged: true, reason: subPixel ? 'sub_pixel' : 'envelope' };
}

/**
 * TRUE iff the exported detail is Max AND the served cell pitch at the exported zoom is below one PRINTED pixel.
 * Non-evaluable inputs (no map, no grid, non-finite numbers) ⇒ false: a disclosure that cannot be grounded in a
 * measured pitch is not made.
 */
export function subPixelPresenceDisclosed(args: SubPixelPresenceInputs): boolean {
  if (args.cellDetailMode !== 'max') return false;
  if (args.zoom === null || !Number.isFinite(args.zoom)) return false;
  if (args.cellWidthDeg === null || !Number.isFinite(args.cellWidthDeg) || args.cellWidthDeg <= 0) return false;
  if (!Number.isFinite(args.printedPitchScale) || args.printedPitchScale <= 0) return false;
  const pitch = servedCellPitchDevicePx({
    cellWidthDeg: args.cellWidthDeg,
    zoom: args.zoom,
    printedPitchScale: args.printedPitchScale,
  });
  return Number.isFinite(pitch) && pitch < SUB_PIXEL_PITCH_DEVICE_PX;
}
