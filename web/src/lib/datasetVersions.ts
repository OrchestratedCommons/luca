// SPDX-License-Identifier: Apache-2.0
//
// The dataset version rules, in one place.
//
// A single Datasets chip shows one version line per dataset in one panel when opened, rather than many discrete
// chips obscuring the UI: the per-layer "[Showing Latest Data]" labels do not appear on the map, and the existing
// Datasets chip and its panel carry one line per dataset. This module owns the two rules those surfaces share, so
// the panel's lines and the closed chip's signal cannot disagree:
//
//   1. `datasetVersionLines` — one line per layer IN THE RESPONSE, in map key order (top first):
//        a `latest_unrecorded` layer  -> "{layer}: latest data, version not recorded" (wins over a
//                                        date: the disclosure is the fact that no version was recorded);
//        a layer with a recorded date -> "{layer}: {date}" (date-only through the ONE `day()` helper);
//        a layer with no date         -> "{layer}: date not recorded" (a pinned layer missing its date
//                                        is NOT the same fact as `latest_unrecorded`, so it carries no signal).
//
//   2. `hasLatestUnrecorded` — the ONE closed-chip signal rule. TRUE iff some layer's disclosure is
//      `latest_unrecorded`; an undated PINNED layer alone never lights the chip (not "any layer with no
//      recorded version").
//
// Why a module and not a second derivation: `MapLayers` owns the served response and composes the panel's rows;
// `MapView` and `LocationBoundaryMap` own the chip and read the signal from the SAME predicate. Two inline copies of
// "disclosure === 'latest_unrecorded'" would be a duplicate source: the chip could signal while the panel listed
// nothing (or the reverse) and no test would see them disagree.

import { GRID_KEY_ORDER, type GridLayerId } from './layerRegistry';
import { day } from './dataUsed';
import type { VizCellsLayer } from './vizgridWire';

/** The translator shape this module composes with (the same one `dataUsed.ts` declares). */
type T = (key: string, opts?: Record<string, unknown>) => string;

export interface DatasetVersionLine {
  id: GridLayerId;
  /** The composed line, ready for the panel: "{layer}: {date}" | "{layer}: date not recorded" | the latest line. */
  text: string;
  /** TRUE iff this layer's disclosure is `latest_unrecorded` — the closed chip's signal and the panel explanation. */
  latest: boolean;
}

/** One line per layer in the served response, in map key order, top first. */
export function datasetVersionLines(
  layers: readonly VizCellsLayer[] | undefined,
  t: T,
): DatasetVersionLine[] {
  return GRID_KEY_ORDER.flatMap((id) => {
    const layer = (layers ?? []).find((l) => l.id === id);
    if (!layer) return [];
    const name = t(`vizgrid.layer.${id}`);
    const latest = layer.disclosure === 'latest_unrecorded';
    const date = day(layer.version_date);
    const text = latest
      ? t('vizgrid.datasets.latest', { layer: name })
      : date != null
        ? t('vizgrid.datasets.line', { layer: name, date })
        : t('vizgrid.datasets.noDate', { layer: name });
    return [{ id, text, latest }];
  });
}

/** The ONE closed-chip signal: TRUE iff some layer's disclosure is `latest_unrecorded`. */
export function hasLatestUnrecorded(layers: readonly VizCellsLayer[] | undefined): boolean {
  return (layers ?? []).some((layer) => layer.disclosure === 'latest_unrecorded');
}
