// SPDX-License-Identifier: Apache-2.0

import { useMemo } from 'react';
import { GRID_KEY_ORDER, GRID_LAYER_IDS, type GridLayerId } from '../lib/layerRegistry';
import { datasetVersionLines } from '../lib/datasetVersions';
import { cellReadout, Drawn } from '../lib/vizgridWire';
import { coarsestEnabledTier, enabledAggs } from '../lib/renderBands';
import { useRenderBands } from '../lib/meta';
import type { MapTranslate, VizgridProp } from './MapLayers.types';

/**
 * The per-layer capture-state disclosures, derived where layer visibility lives. The "not captured" and "partly
 * captured" labels and the two Map key row notes are one derivation over the response's layers and the live
 * visibility map: a hidden layer names nothing, so a label can never claim something about a layer the reader
 * cannot see. The data itself has one source, `vizgrid.layers` (the hook's own response); this memo only decides
 * what to say about it. Version labels and the "Data:" line live in the Datasets chip, not here.
 */
export function useVizgridDisclosures(
  vizgrid: VizgridProp | undefined,
  visible: Record<string, boolean>,
  t: MapTranslate,
) {
  return useMemo(() => {
    const layerName = (id: GridLayerId): string => t(`vizgrid.layer.${id}`);
    const layers = vizgrid?.layers ?? [];
    const isVisible = (id: GridLayerId): boolean => visible[`pixel-${id}`] ?? true;
    const labels: Array<{ key: string; label: string; info: string | null }> = [];
    const rowNotes: Record<string, { text: string; disabled: boolean }> = {};
    // Labels on the map read top-down like the map key.
    for (const id of GRID_KEY_ORDER) {
      const layer = layers.find((l) => l.id === id);
      if (!layer) continue;
      const name = layerName(id);
      if (layer.disclosure === 'not_captured') {
        // The layer has no store and cannot be calculated. The row is DISABLED with the same text, because there
        // is nothing to toggle.
        const text = t('vizgrid.notCapturedLabel', { layer: name });
        rowNotes[`pixel-${id}`] = { text, disabled: true };
        if (isVisible(id)) labels.push({ key: `not-captured-${id}`, label: text, info: null });
      } else if (layer.disclosure === 'partly_captured') {
        // Stored cells are drawn; the rest of the area cannot be read. The row stays ENABLED and reads "partly
        // captured".
        rowNotes[`pixel-${id}`] = { text: t('vizgrid.partlyCaptured'), disabled: false };
        if (isVisible(id)) {
          labels.push({
            key: `partly-captured-${id}`,
            label: t('vizgrid.notCapturedLabel', { layer: name }),
            info: t('vizgrid.partlyCapturedInfo', { layer: name, date: layer.version_date ?? '' }),
          });
        }
      }
      // There is no per-layer version label on the map: a `latest_unrecorded` layer signals on the one Datasets
      // chip (its detail) and is named on its own line inside that chip's panel. The capture-state labels above
      // are not version info and stay on the map.
    }
    // At coarse tiers only (density is what the squares encode), name exactly the VISIBLE layers whose
    // `density_exact` is false. A hidden layer is not named: the note explains what the squares on screen show,
    // and a hidden layer has no squares.
    const inexact = GRID_LAYER_IDS.filter((id) => {
      if (!isVisible(id)) return false;
      const layer = layers.find((l) => l.id === id);
      return layer != null && layer.density_exact === false;
    });
    const densityLayers = inexact.length === 0
      ? null
      : inexact.length === 1
        ? t(`vizgrid.densityLayers.${inexact[0]}`)
        : t('vizgrid.densityLayers.both');
    const densityNote = vizgrid != null && vizgrid.factor > 1 && densityLayers != null
      ? t('vizgrid.densityNote', { layers: densityLayers })
      : null;
    return {
      labels,
      rowNotes,
      densityNote,
    };
  }, [vizgrid?.layers, vizgrid?.factor, visible, t]);
}

/**
 * The Datasets sheet's rows: each dataset in use on its own line with a date stamp only. The rules live in
 * `lib/datasetVersions.ts` so the sheet's lines and the closed chip's signal come from one predicate. This hook
 * still owns the response and hands the rows to the key.
 */
export function useDatasetsRows(vizgrid: VizgridProp | undefined, t: MapTranslate) {
  return useMemo(
    () => datasetVersionLines(vizgrid?.layers, t),
    [vizgrid?.layers, t],
  );
}

/**
 * "This whole view is inside the mapped area." is a claim about EVERY cell of the view at the drawn tier, rim
 * excluded: a cell is DETERMINED when its composite is POSITIVE or NEUTRAL, and undetermined when it is GRAY,
 * NOTHING, or in no chunk at all. One `cellReadout` call per cell, the same function the paint and the tooltip
 * read, so the key cannot claim a mapped view the map does not draw.
 */
export function useVizgridWholeViewMapped(
  vizgrid: VizgridProp | undefined,
  gridVisible: Partial<Record<GridLayerId, boolean>>,
) {
  return useMemo(() => {
    if (!vizgrid || !vizgrid.view) return false;
    const { row0, col0, row1, col1 } = vizgrid.view;
    if (row1 <= row0 || col1 <= col0) return false;

    for (let row = row0; row < row1; row++) {
      for (let col = col0; col < col1; col++) {
        const composite = cellReadout(vizgrid.chunks, vizgrid.factor, row, col, gridVisible).composite;
        if (composite !== Drawn.NEUTRAL && composite !== Drawn.POSITIVE) return false;
      }
    }
    return true;
  }, [vizgrid, gridVisible]);
}

/**
 * The coarse-tier disclosure predicate: zoom below the zoom_min of the COARSEST ENABLED band. With the default
 * ladder (/api/meta marks agg > 125 disabled) the coarsest enabled band is 125 (z9-11), so the banner shows at
 * z0-8 and is absent at z9, the exact zooms where `selectBand` collapses the disabled coarse geometry onto the
 * 125 band. It is derived from the same server-authored `disabled` flags as selectBand, so the disclosure can
 * never disagree with the band the renderer picks. `zoom` is null outside a <MapContainer>, in which case the
 * predicate deliberately contributes `false`.
 */
export function useCoarseBelow(zoom: number | null) {
  const { bands: renderBands, valid: renderBandsValid } = useRenderBands();
  return useMemo(() => {
    if (!renderBandsValid) return false;
    const enabled = enabledAggs(renderBands);
    if (enabled.length === 0) return false;
    const tier = coarsestEnabledTier(enabled);
    const coarsest = renderBands.find((b) => b.agg === tier);
    return zoom != null && !!coarsest && zoom < coarsest.zoom_min;
  }, [zoom, renderBands, renderBandsValid]);
}
