// SPDX-License-Identifier: Apache-2.0

// Global-grid helpers of the location detail drawer.

import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import { cellWindowForBounds } from '../lib/renderBands';
import { compute2xBboxBounds, computeBbox } from '../lib/mapBounds';
import type { useVizgridMap } from '../hooks/useVizgridMap';

type VizgridState = ReturnType<typeof useVizgridMap>;
type Bbox = [number, number, number, number];

/**
 * The geometry bbox as [minLon, minLat, maxLon, maxLat], or null without geometry. A zero-span
 * bbox (point or zero-area geometry) is not a valid view, so it takes the same 2x-expanded
 * fallback the map's own bounds use; the read then still covers the area the map is fitted to.
 */
export function vizgridBoundsFor(geometry: unknown): Bbox | null {
  if (!geometry) return null;
  const tight = computeBbox(geometry);
  const fallback = (): Bbox | null => {
    const b = compute2xBboxBounds(geometry);
    return b ? [b[0][1], b[0][0], b[1][1], b[1][0]] : null;
  };
  if (!tight) return fallback();
  const [minLon, minLat, maxLon, maxLat] = tight;
  if (maxLon - minLon === 0 || maxLat - minLat === 0) return fallback();
  return tight;
}

/**
 * The prop object handed to the boundary map, memoised on the vizgrid state fields: the map's
 * paint memos depend on its identity, so a fresh object on every drawer render (including every
 * keystroke in the name and notes inputs) would rebuild the full per-cell paint plan.
 */
export function useVizgridProp(isOpen: boolean, vizgrid: VizgridState, vizgridViewWindow: ReturnType<typeof cellWindowForBounds> | null) {
  return useMemo(
    () =>
      isOpen && (vizgrid.veil != null || vizgrid.requestedFactor != null)
        ? {
            factor: vizgrid.servedFactor ?? vizgrid.requestedFactor ?? 1,
            // The factor the chip names: the served one, withheld while a refresh supersedes it.
            // It is separate from `factor`, which falls back to the request so the paint has a window.
            servedFactor: vizgrid.refreshing ? null : vizgrid.servedFactor,
            // The zoom the drawn response was served for, straight off the hook's stamp (never
            // the live zoom): the map measures the chip's forced reason at this zoom because the
            // cells on screen are the ones this response drew.
            //
            // Deliberately not gated on `refreshing`, unlike `servedFactor`. The chip may not
            // name a factor a refresh supersedes, but the claim is about the cells still drawn,
            // and this stamp is exactly the zoom those cells were served for.
            servedZoom: vizgrid.servedZoom,
            // The hook's stamped claim for the drawn cells travels with the prop, so the PDF
            // legend's resolution line reads the same claim the chip reads (measured at the
            // served zoom and mode), never a second answer recomputed from the live zoom. Like
            // `servedZoom`, it is not gated on `refreshing`.
            merged: vizgrid.merged,
            forcedReason: vizgrid.forcedReason,
            chunks: vizgrid.chunks,
            veil: vizgrid.veil,
            layers: vizgrid.response?.layers ?? [],
            view: vizgridViewWindow,
          }
        : undefined,
    [
      isOpen,
      vizgrid.veil,
      vizgrid.requestedFactor,
      vizgrid.servedFactor,
      vizgrid.servedZoom,
      vizgrid.merged,
      vizgrid.forcedReason,
      vizgrid.refreshing,
      vizgrid.chunks,
      vizgrid.response,
      vizgridViewWindow,
    ],
  );
}

/** The drawer map's state text, or null when the grid needs no message. */
export function vizgridStatusTextFor(t: TFunction, vizgrid: VizgridState): string | null {
  return vizgrid.status === 'loading'
    ? t('view.gridLoading', { ns: 'map' })
    : vizgrid.status === 'computing'
      ? t(vizgrid.refreshing ? 'view.gridRefreshing' : 'view.computing', { ns: 'map' })
      : vizgrid.status === 'gave_up'
        ? t('view.computeGaveUp', { ns: 'map' })
        : vizgrid.status === 'failed'
          ? t('vizgrid.loadFailed', { ns: 'map' })
          : vizgrid.status === 'zoom_floor'
            ? t('vizgrid.zoomFloor', { ns: 'map' })
            : null;
}
