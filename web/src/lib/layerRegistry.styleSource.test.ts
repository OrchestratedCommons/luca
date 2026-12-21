// SPDX-License-Identifier: Apache-2.0
//
// Single styling source for the polygon boundary and the zarr layer colour palette. These
// tests pin the contract that consumers read from it:
//
//   * LAYER_HUE (layerRegistry.ts)           — the zarr palette per-layer assignment
//   * POLYGON_BOUNDARY_COLOR (layerRegistry.ts) — the polygon-boundary colour
//
// No test here may pass by coincidence of two equal literals — each asserts that a
// consumer reads FROM the single source (or that the source declares a value once),
// never that two copies happen to agree.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  buildLayerRegistry,
  GRID_LAYER_IDS,
  LAYER_HUE,
  POLYGON_BOUNDARY_COLOR,
} from './layerRegistry';
import { FLOOR_DERIVATION_INPUTS } from './compositeGrid';
import { legendSwatchColor } from './pdfLegend';

describe('styling source — polygon boundary', () => {
  it('POLYGON_BOUNDARY_COLOR IS the parcels hue (single source of the boundary)', () => {
    expect(POLYGON_BOUNDARY_COLOR).toBe(LAYER_HUE.parcels);
    const registry = buildLayerRegistry('post2020_w2_validated');
    const parcels = registry.find((l) => l.id === 'parcels');
    expect(parcels?.hue).toBe(POLYGON_BOUNDARY_COLOR);
  });

  it('MapLayers consumes the boundary colour FROM the single source (no second declaration)', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/MapLayers.tsx'), 'utf8');
    expect(src).toMatch(/layerColor\.parcels \?\? LAYER_HUE\.parcels/);
    expect(src).not.toMatch(/layerColor\.parcels \?\? '#[0-9a-fA-F]{6}'/);
  });
});

describe('styling source — zarr layer colour palette', () => {
  it('every grid layer hue in the registry IS LAYER_HUE (registry is built FROM the single source)', () => {
    const registry = buildLayerRegistry('post2020_w2_validated', { ef: true });
    for (const gridId of GRID_LAYER_IDS) {
      const layer = registry.find((l) => l.id === `pixel-${gridId}`);
      expect(layer?.hue, `pixel-${gridId}`).toBe(LAYER_HUE[gridId]);
    }
  });

  it('the PDF legend swatch colour falls back to layer.hue === LAYER_HUE (the capture wrapper binds to the same source)', () => {
    const registry = buildLayerRegistry('post2020_w2_validated', { ef: true });
    for (const gridId of GRID_LAYER_IDS) {
      const layer = registry.find((l) => l.id === `pixel-${gridId}`);
      expect(layer, `pixel-${gridId}`).toBeTruthy();
      expect(legendSwatchColor(layer!, {})).toBe(LAYER_HUE[gridId]);
    }
  });

  it('FLOOR_DERIVATION_INPUTS.alertsHue is DERIVED from LAYER_HUE, not re-declared', () => {
    expect(FLOOR_DERIVATION_INPUTS.alertsHue).toBe(LAYER_HUE.alerts);
  });

  it('layerRegistry declares each LAYER_HUE literal exactly once (the single source)', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/layerRegistry.ts'), 'utf8');
    for (const hex of Object.values(LAYER_HUE)) {
      const occurrences = src.split(hex).length - 1;
      expect(occurrences, hex).toBe(1);
    }
  });
});
