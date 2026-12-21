// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { GRID_LAYER_IDS, buildLayerRegistry, gridLayerIdOf } from './layerRegistry';
import { sortLayersForKey } from './templateLayerIds';

// Operator 2026-10-19: the map paints layers in the order of the Layers key, top of the key on top.
describe('grid layer stack order follows the map key', () => {
  const byZ = (ef?: boolean) => {
    const pixel = buildLayerRegistry('production', ef ? { ef: true } : undefined).filter((l) => l.type === 'pixel-window');
    return [...pixel].sort((a, b) => a.z - b.z).map((l) => gridLayerIdOf(l.id));
  };

  it('GRID_LAYER_IDS is the registry pixel layers by z ascending (bottom to top), with the EF option', () => {
    expect([...GRID_LAYER_IDS]).toEqual(byZ(true));
  });

  it('GRID_LAYER_IDS minus eftcl is the no-ef registry by z ascending', () => {
    expect(GRID_LAYER_IDS.filter((id) => id !== 'eftcl')).toEqual(byZ());
  });

  it('the key lists the grid layers in reverse paint order (top of the key paints on top)', () => {
    const keyGrid = sortLayersForKey(buildLayerRegistry('production'))
      .filter((l) => l.type === 'pixel-window')
      .map((l) => gridLayerIdOf(l.id));
    expect(keyGrid).toEqual([...GRID_LAYER_IDS].filter((id) => id !== 'eftcl').reverse());
    expect(keyGrid).toEqual(['tcl', 'alerts', 'sbtn', 'jrc']);
  });

  it('with the EF option the key lists eftcl on top of the grid layers', () => {
    const keyGrid = sortLayersForKey(buildLayerRegistry('production', { ef: true }))
      .filter((l) => l.type === 'pixel-window')
      .map((l) => gridLayerIdOf(l.id));
    expect(keyGrid).toEqual([...GRID_LAYER_IDS].reverse());
    expect(keyGrid).toEqual(['eftcl', 'tcl', 'alerts', 'sbtn', 'jrc']);
  });
});
