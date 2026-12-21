// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { LATTICE_PITCH_DEG } from '../lib/renderBands';
import { pdfCaptureScale } from '../lib/pdfCapture';
import { subPixelPresenceDisclosed, type ResolutionReason } from '../lib/subPixelPresence';
import type { CellDetailMode } from '../lib/cellDetailMode';
import type { PdfResolutionLine } from '../lib/pdfLegend';
import type { VizgridProp } from './MapLayers.types';

/**
 * The PDF export's capture-time readers: the sub-pixel presence disclosure (re-derived from cell pitch) and the
 * legend's resolution line. Both are identity-stable thunks over a latest-inputs ref, refreshed by an effect with
 * no dependency array (it runs after every commit), so the export reads the CURRENT zoom / printed pitch scale /
 * served pitch / cell-detail mode at the export instant. The ref write is idempotent, so StrictMode's
 * double-invoked effects cannot change the result. Nothing here feeds the paint path.
 */
export function usePdfCaptureReaders(
  vizgrid: VizgridProp | undefined,
  zoom: number | null,
  dpr: number,
  cellDetailMode: CellDetailMode,
) {
  const disclosureInputs = useRef<{
    zoom: number | null;
    dpr: number;
    cellWidthDeg: number | null;
    cellDetailMode: CellDetailMode;
    /** The DRAWN cells' ratio (the vizgrid served factor), for the PDF legend's resolution line.
     *  `null` means nothing served, so no line. */
    servedRatio: number | null;
    /** The hook's stamped claim for the drawn cells; `null` means the prop carries NO stamp (a shape that
     *  predates it), and then the line is WITHHELD rather than recomputed from the live zoom. */
    stamped: { merged: boolean; reason: ResolutionReason | null } | null;
  }>({
    zoom: null,
    dpr: 1,
    cellWidthDeg: null,
    cellDetailMode,
    servedRatio: null,
    stamped: null,
  });

  // The served cell width. The global grid carries the factor the SERVER served, and the served cell's width in
  // degrees is `servedFactor x LATTICE_PITCH_DEG` (the one declared lattice pitch, never a second literal here).
  // A null `servedFactor` (a refresh supersedes the response, or none yet) WITHHOLDS the claim; it never
  // substitutes one.
  const servedCellWidthDeg = useMemo(() => {
    const f = vizgrid?.servedFactor;
    return typeof f === 'number' && Number.isFinite(f) && f > 0 ? f * LATTICE_PITCH_DEG : null;
  }, [vizgrid?.servedFactor]);

  useEffect(() => {
    disclosureInputs.current = {
      zoom,
      dpr,
      cellWidthDeg: servedCellWidthDeg,
      cellDetailMode,
      // The claim is the hook's stamp, measured at the zoom and mode the DRAWN cells were served for. A prop
      // WITHOUT a stamp is a shape that predates it: the claim cannot be grounded there, so the line is withheld
      // rather than recomputed from the LIVE zoom or invented.
      servedRatio: vizgrid?.servedFactor ?? null,
      stamped:
        vizgrid && typeof vizgrid.merged === 'boolean'
          ? { merged: vizgrid.merged, reason: vizgrid.forcedReason ?? null }
          : null,
    };
  });

  // The thunk is identity-stable by construction (`useCallback(fn, [])`) and is called exactly once by
  // buildLegendSnapshot at the capture instant. `zoom === null` gives false (no map to measure against); no
  // rendered grid gives false (nothing in the image to disclose).
  //
  // The pitch is the PRINTED pitch: the map images are rasterised at `pdfCaptureScale(dpr)` --
  // `min(dpr, PDF_CAPTURE_MAX_SCALE)` -- so the predicate compares `pitch x capture scale` in the printed
  // raster's pixels. At DPR <= 2 the capture is uncapped and this equals the on-screen reading; at DPR > 2 only
  // the printed reading is right, and it is the one the exported figure is judged by.
  const readSubPixelPresenceDisclosed = useCallback(() => {
    const { zoom: z, dpr: d, cellWidthDeg, cellDetailMode: mode } = disclosureInputs.current;
    return subPixelPresenceDisclosed({
      cellDetailMode: mode,
      zoom: z,
      printedPitchScale: pdfCaptureScale(d),
      cellWidthDeg,
    });
  }, []);

  // The PDF legend's resolution line, at the same capture instant (read once by `buildLegendSnapshot`, never per
  // render). It answers what the exported IMAGES are.
  //
  // It reads the claim the screen shows for the drawn cells: the hook's stamp (`merged`/`forcedReason`, taken with
  // `servedFactor`/`servedZoom`/`servedMode`), never a second answer recomputed from the LIVE zoom, which would
  // restate the cause of a merge from a zoom those cells were never measured at. A prop that carries no stamp
  // therefore withholds the line.
  //
  // `kind` is the label: Max only for an unmerged Max view. `merged` travels beside it so the export can state
  // that a chosen-Auto view's native cells ARE native and never call them merged. `servedRatio` null (nothing
  // served, or a refresh superseding the response) claims nothing.
  const readResolutionAtCapture = useCallback((): PdfResolutionLine | null => {
    const { servedRatio, cellDetailMode: mode, stamped } = disclosureInputs.current;
    if (servedRatio === null || !Number.isFinite(servedRatio)) return null;
    // The grid store is the only path, so the claim is the hook's stamp.
    // A prop that carries no stamp WITHHOLDS the line rather than recomputing it from the live zoom.
    if (stamped === null) return null;
    return {
      // Only an unmerged MAX view may claim Max resolution.
      kind: mode === 'max' && !stamped.merged ? 'max' : 'auto',
      ratio: servedRatio,
      merged: stamped.merged,
      // The forced state's reason only: a user-chosen Auto states none.
      reason: stamped.reason,
    };
  }, []);

  return { readSubPixelPresenceDisclosed, readResolutionAtCapture };
}
