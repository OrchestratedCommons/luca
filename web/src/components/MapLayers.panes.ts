// SPDX-License-Identifier: Apache-2.0

import type { MapLayer } from '../lib/layerRegistry';

export const PANE_Z_BASE = 410;

export type SelectionEmphasisPreset = 'option-a' | 'option-b' | 'option-c';

export const SELECTION_EMPHASIS_PRESET: SelectionEmphasisPreset = 'option-a';
// The preset is kept only as the blur-radius selector: the stroke/glow colour is user-chosen via the palette,
// cached here as the no-pref default.
export const SELECTION_COLOR_BY_PRESET: Record<SelectionEmphasisPreset, string> = {
  'option-a': '#ffd400',
  'option-b': '#c6ec6a',
  'option-c': '#ffffff',
};

export const paneName = (id: string) => `luc-${id}`;
export const paneZ = (layer: MapLayer) => PANE_Z_BASE + (layer.renderZ ?? layer.z);
