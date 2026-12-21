// SPDX-License-Identifier: Apache-2.0
//
// ONE derivation of the template layer-id sets, for TWO surfaces.
//
// MapKey derives these for MapKeyTemplateBar, and the top-left subject strip needs the SAME three lists. Writing
// them a second time would duplicate the logic at its first repeat, so both surfaces take this one function.
//
// THE SORT IS PART OF THE CONTRACT, NOT AN IMPLEMENTATION DETAIL. Both surfaces resolve a saved template against
// these ordered id sets. If the switch and the management bar sorted differently they would disagree about WHICH
// layers a saved configuration touches — a two-sources drift.

import type { MapLayer } from './layerRegistry';

/** The layers whose colour the user may choose. */
const COLOR_SELECTABLE_IDS = new Set(['parcels', 'selection']);

export function isColorSelectable(layer: MapLayer): boolean {
  return COLOR_SELECTABLE_IDS.has(layer.id);
}

/** Map-key display order: the explicit `keyOrder` group first (ascending), then the rest by `z` descending. */
export function sortLayersForKey(layers: readonly MapLayer[]): MapLayer[] {
  return [...layers].sort((a, b) => {
    const aHasKeyOrder = a.keyOrder != null;
    const bHasKeyOrder = b.keyOrder != null;
    if (aHasKeyOrder && bHasKeyOrder) return (a.keyOrder as number) - (b.keyOrder as number);
    if (!aHasKeyOrder && !bHasKeyOrder) return b.z - a.z;
    // Deterministic interleave for mixed sets: explicit keyOrder group first.
    return aHasKeyOrder ? -1 : 1;
  });
}

export interface TemplateLayerIds {
  layerIds: string[];
  opacityLayerIds: string[];
  colorLayerIds: string[];
}

/** The three id sets a saved-configuration patch resolves against, in key display order. */
export function templateLayerIds(layers: readonly MapLayer[]): TemplateLayerIds {
  const sorted = sortLayersForKey(layers);
  return {
    layerIds: sorted.map((layer) => layer.id),
    opacityLayerIds: sorted.filter((layer) => layer.type === 'pixel-window').map((layer) => layer.id),
    colorLayerIds: sorted.filter((layer) => isColorSelectable(layer)).map((layer) => layer.id),
  };
}
