// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { contrastRatio, deltaE76 } from './color';
import { buildLayerRegistry } from './layerRegistry';

describe('color a11y thresholds', () => {
  it('passes contrast checks for legend and preview badge text', () => {
    expect(contrastRatio('#1f2937', '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#5a1532', '#ffe5ef')).toBeGreaterThanOrEqual(4.5);
  });

  it('flags close-color pairs and verifies non-color differentiators', () => {
    const closePairs: Array<[string, string]> = [
      ['#c0299b', '#a3134f'],
      ['#c6ec6a', '#ffd400'],
      ['#177e4e', '#c6ec6a'],
    ];

    const registry = buildLayerRegistry('post2020_w2_validated');
    const parcels = registry.find((l) => l.id === 'parcels');
    const selection = registry.find((l) => l.id === 'selection');
    const alerts = registry.find((l) => l.id === 'alerts');

    for (const [a, b] of closePairs) {
      if (deltaE76(a, b) < 15) {
        expect(parcels?.geometryKind).toBe('stroke');
        expect((selection?.strokeWidth ?? 0)).toBeGreaterThan((parcels?.strokeWidth ?? 0));
        expect(selection?.glow).toBe(true);
        // MapLayer carries labelKey, not an English label.
        expect(alerts?.labelKey).toContain('Alert');
        expect((alerts?.fillOpacity ?? 0) - 0.5).toBeGreaterThanOrEqual(0.25);
      }
    }
  });
});
