// SPDX-License-Identifier: Apache-2.0
//
// The Cell-detail chip's factor guard.
//
// The defect this forbids is not a missing number, it is a confident wrong one. The location
// dialog retains the previous grid response while a refresh is in flight, so immediately after a
// MAX toggle `servedBand` still resolves to the previous band. Reading it then would make the chip
// render "Max, 8x source" (the coarse factor from the superseded AUTO response) under the MAX
// label, as a statement about what the server just served.
//
// The chip refuses to report the requested band as though it were the result, and likewise refuses
// to report a stale result as though it were the current one. One label must never carry two
// epochs: the mode word comes from the store and is immediate, so the factor must come from a
// completed response or not at all.

import { describe, it, expect } from 'vitest';
import { nativeRatio, servedRatioForChip, type RenderBand } from './renderBands';

const band = (agg: number): RenderBand => ({ zoom_min: 12, zoom_max: 15, agg, cell_px: 4 });

describe('servedRatioForChip', () => {
  it('★ REFRESHING: no factor is stated, even though a band is available to state one from', () => {
    const b = band(8);
    expect(servedRatioForChip(true, b)).toBeNull();

    // Positive control, which is what makes the null above mean anything. The same band, not
    // refreshing, yields a real factor, so the null is caused by `refreshing` and not by a
    // fixture that was never a band.
    expect(servedRatioForChip(false, b)).toBe(8);
  });

  it('SETTLED: the factor is the served band’s own ratio, derived and never restated', () => {
    for (const agg of [1, 8, 16, 125]) {
      const b = band(agg);
      // Equality with nativeRatio is the point: two derivations of one number is the duplicate-oracle shape, and
      // the chip face would then be able to disagree with the Live-zoom panel that reads the same band.
      expect(servedRatioForChip(false, b)).toBe(nativeRatio(b));
    }
  });

  it('NO SERVED BAND: null, whether or not a refresh is in flight', () => {
    // The drawer reaches ratio==null this way instead (it nulls its payload on every effect re-run), so both
    // surfaces converge on the same branch, and the chip stops taking its honesty policy from each host's fetch
    // machinery by accident.
    expect(servedRatioForChip(false, null)).toBeNull();
    expect(servedRatioForChip(true, null)).toBeNull();
  });

  it('NEGATIVE CONTROL: a native band still reports 1x rather than "no factor"', () => {
    // 1x is a fact about the served data (cells are at source resolution), not an absence. Collapsing it to null
    // would withhold a claim the server actually supports.
    expect(servedRatioForChip(false, band(1))).toBe(1);
  });
});
