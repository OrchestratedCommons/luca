// SPDX-License-Identifier: Apache-2.0
//
// The palette separations are measured and pinned as floors; the mapped-area line colour
// separates from both grounds and the boundary.
//
// The values come from the DECLARED single source (`layerRegistry.ts`), never from
// literals restated here: a literal copy would be a duplicate oracle that passes while
// the palette actually painted has drifted.

import { describe, expect, it } from 'vitest';
import { lumaDelta, MAPPED_EDGE_HEX } from './compositeGrid';
import { ALERTS_DENSITY_HUE, ALERTS_HIGH_HUE, LAYER_HUE, POLYGON_BOUNDARY_COLOR } from './layerRegistry';
import { DEFAULT_THEME_PACK, deltaE2000, pickSeparationFailures } from './palette';

const CVD = ['deutan', 'protan', 'tritan'] as const;

const HIGH = ALERTS_HIGH_HUE; // Alerts high (the native high tint)
const HIGHEST = LAYER_HUE.alerts; // Alerts highest (the layer anchor)
const DENSITY = ALERTS_DENSITY_HUE; // Alerts density (coarse, beyond 1x)
const TCL = LAYER_HUE.tcl; // Tree cover loss
const GRAY = '#d4d4d3'; // the legend neutral mark

describe('palette separation floors', () => {
  it('palette separation floors', () => {
    // Measured NORMAL values, rounded DOWN to the integer:
    // 13.8 -> 13, 10.0 -> 10, 15.1 -> 15, 13.2 -> 13, 32.4 -> 32, 42.1 -> 42, 37.1 -> 37.
    const floors: Array<[string, string, number]> = [
      [HIGH, HIGHEST, 13],
      [HIGH, TCL, 10],
      [HIGHEST, TCL, 15],
      [DENSITY, TCL, 13],
      [HIGH, GRAY, 32],
      [HIGHEST, GRAY, 42],
      [TCL, GRAY, 37],
    ];

    for (const [a, b, floor] of floors) {
      expect(deltaE2000(a, b), `${a} vs ${b} normal`).toBeGreaterThanOrEqual(floor);
      for (const cvd of CVD) {
        expect(deltaE2000(a, b, cvd), `${a} vs ${b} ${cvd}`).toBeGreaterThanOrEqual(9);
      }
    }

    // The luma metric is the Rec.709 Y' of `lumaDelta`; measured 124.2.
    expect(lumaDelta(HIGH, '#ffffff')).toBeGreaterThanOrEqual(40);

    // The default quick-pick pack still clears the new hues under its own rule.
    expect(pickSeparationFailures(DEFAULT_THEME_PACK)).toEqual([]);

    // Positive control: the floors CAN fire. Density vs Highest measures 1.9, so a palette
    // that put the coarse colour on the highest anchor would fail the >= 13 floor.
    expect(deltaE2000(DENSITY, HIGHEST)).toBeLessThan(13);
  });
});

describe('line separation', () => {
  it('line separation', () => {
    for (const other of ['#ece9e2', '#22301f', POLYGON_BOUNDARY_COLOR]) {
      expect(deltaE2000(MAPPED_EDGE_HEX, other), `${MAPPED_EDGE_HEX} vs ${other}`).toBeGreaterThanOrEqual(20);
      for (const cvd of CVD) {
        expect(deltaE2000(MAPPED_EDGE_HEX, other, cvd)).toBeGreaterThanOrEqual(9);
      }
    }
  });
});
