// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { buildLegendSnapshot } from './pdfLegend';
import { buildLayerRegistry } from './layerRegistry';

// Operator 2026-10-19: the PDF legend reads top-down like the map key (TCL, Alerts, SBTN, JRC).
describe('PDF legend row order', () => {
  it('lists visible grid layers in map key order, whatever order the live state holds them in', () => {
    const layers = buildLayerRegistry('production'); // registry order: jrc, sbtn, alerts, tcl, ...
    const visible = Object.fromEntries(layers.map((l) => [l.id, true]));
    const state = {
      layers,
      visible,
      color: {},
      opacity: {},
      readSubPixelPresenceDisclosed: () => false,
    } as unknown as Parameters<typeof buildLegendSnapshot>[0];
    const snap = buildLegendSnapshot(state, {});
    expect(snap?.rows.map((r) => r.labelKey)).toEqual([
      'layer.pixelTcl',
      'layer.pixelAlerts',
      'layer.pixelSbtn',
      'layer.pixelJrc',
    ]);
  });
});
