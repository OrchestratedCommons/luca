// SPDX-License-Identifier: Apache-2.0

// The analysis derivation as a pure function.
// The derivation is an EXPORTED PURE FUNCTION, and the drawer writes its result
// only through the existing commit path. `analysisRef` holds an `AnalysisReadyState` (the
// DERIVED value), never a raw input — so the other reading is made
// unrepresentable, not merely rejected: there is no place a raw input could be stored.
//
// The global grid is the only map path: `vizgridAnalysisStateFor` below is the one derivation, and
// `composeCaptureReadiness` reads its answer.

import type { AnalysisReadyState } from './captureReady';
import type { DecodedChunk } from './vizgridWire';
import type { GridLayerId } from './layerRegistry';
import type { VizgridMapState } from '../hooks/useVizgridMap';

/**
 * One cell of the Location footprint is determined for a counted layer. At a coarse tier a cell is
 * determined when its word is known and its state is 2 (neutral) or 3/4/5 at coverage
 * 100; at native it is 2 or 5. Anything else is undetermined: state 0, 1, 6 or 7, an
 * unknown word, or a cell in no chunk. The words come from the SAME `decodeChunk` the
 * painter and `cellReadout` read, so the export gate cannot disagree with the map about
 * what a cell holds.
 */
function cellDetermined(chunks: DecodedChunk[], factor: number, row: number, col: number): boolean {
  for (const ch of chunks) {
    if (row < ch.row0 || row >= ch.row0 + ch.h) continue;
    if (col < ch.col0 || col >= ch.col0 + ch.w) continue;
    const i = (row - ch.row0) * ch.w + (col - ch.col0);
    if (ch.known[i] !== 1) return false;
    const state = ch.state[i];
    const coverage = ch.coverage[i];
    if (factor > 1) {
      if (state === 2) return true;
      if ((state === 3 || state === 4 || state === 5) && coverage === 100) return true;
      return false;
    }
    return state === 2 || state === 5;
  }
  return false; // in no chunk
}

/**
 * The no-metrics-until-finished derivation for the global grid.
 *
 * The readiness read is a whole-Location (footprint B) read at fR, independent of the
 * drawn view and the draw floor. This function reads ONLY that read:
 *
 *   - no readiness, or a pending one      -> PENDING (STALE_PENDING for another Location)
 *   - timed_out / failed                  -> TIMED_OUT / FAILED
 *   - answered for another Location       -> STALE_TERMINAL
 *   - answered, one undetermined cell of B in a COUNTED layer -> UNAVAILABLE
 *   - answered, every counted cell determined -> READY at a native draw, else DOWNSAMPLED
 *
 * `not_captured` and `partly_captured` layers are NOT counted: the export proceeds with them
 * labelled. Every OTHER layer of the answers is counted whether or not
 * it is visible on the map, because hiding a layer must not unlock export (no metrics or exports
 * until the analysis has finished). There is deliberately no `visible` input.
 *
 * A vacuous answer is never ready. The derivation refuses on an empty cells
 * list and on a missing requested layer:
 *
 *   - an EMPTY window (`row1 <= row0 || col1 <= col0`) checked no cell, because
 *     `readinessBlocks` yields no block for it, so an `answered` outcome over it is vacuous;
 *   - ZERO COUNTED LAYERS (no layers at all, or every layer not_captured / partly_captured)
 *     checked no cell either;
 *   - a layer the DRAWN response of the SAME Location served but the readiness answers omit
 *     is a gap in the whole-footprint read. The layer set is a LIST-level fact (it does not depend on
 *     the selection or the view), so the drawn read is a valid cross-check for it; the readiness
 *     read itself stays independent of the drawn view, tier and floor.
 */
export function vizgridAnalysisStateFor(
  s: VizgridMapState,
  expectedLocationId: number,
): AnalysisReadyState {
  const r = s.readiness;
  if (r == null) return 'PENDING';
  if (r.outcome === 'pending') {
    return r.locationId === expectedLocationId ? 'PENDING' : 'STALE_PENDING';
  }
  if (r.outcome === 'timed_out') return 'TIMED_OUT';
  if (r.outcome === 'failed') return 'FAILED';
  if (r.locationId !== expectedLocationId) return 'STALE_TERMINAL';

  // A non-empty window is required. `readinessBlocks` produces no block for an empty one, so
  // no read is made and the merged answer is empty; that must never reach READY.
  if (r.window.row1 <= r.window.row0 || r.window.col1 <= r.window.col0) return 'UNAVAILABLE';

  // Every EXPECTED layer is present. The drawn response of this Location carries
  // the list's enabled layer set; a layer it served that the readiness answers omit means
  // the whole-footprint read did not cover it.
  // `not_captured` / `partly_captured` layers are EXCLUDED from
  // counting on purpose (the export proceeds with them labelled), so they must
  // not be demanded of the readiness answers either: omitting one is not a gap in the read.
  if (s.responseLocationId === expectedLocationId && s.response) {
    const present = new Set<GridLayerId>(r.layers.map((layer) => layer.id));
    for (const layer of s.response.layers) {
      if (layer.disclosure === 'not_captured' || layer.disclosure === 'partly_captured') continue;
      if (!present.has(layer.id)) return 'UNAVAILABLE';
    }
  }

  let counted = 0;
  for (const layer of r.layers) {
    if (layer.disclosure === 'not_captured' || layer.disclosure === 'partly_captured') continue;
    counted += 1;
    const chunks = r.chunks[layer.id] ?? [];
    for (let row = r.window.row0; row < r.window.row1; row++) {
      for (let col = r.window.col0; col < r.window.col1; col++) {
        if (!cellDetermined(chunks, r.factor, row, col)) return 'UNAVAILABLE';
      }
    }
  }
  // Zero counted layers checked no cell: a vacuous answer is UNAVAILABLE.
  if (counted === 0) return 'UNAVAILABLE';
  return s.servedFactor === 1 ? 'READY' : 'DOWNSAMPLED';
}
