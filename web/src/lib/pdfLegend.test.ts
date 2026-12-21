// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';
import { buildLegendSnapshot } from './pdfLegend';


// The legend snapshot carries the resolution claim read at the capture instant.
describe('the legend snapshot carries the resolution read at the capture instant', () => {
  it('readResolutionAtCapture is read ONCE by the builder, and a fixture without it omits the line', () => {
    const read = vi.fn(() => ({ kind: 'auto' as const, ratio: 8, merged: true, reason: 'sub_pixel' as const }));
    const snap = buildLegendSnapshot(
      { layers: [], visible: {}, opacity: {}, color: {}, readSubPixelPresenceDisclosed: () => false, readResolutionAtCapture: read },
      {},
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(snap!.resolution).toEqual({ kind: 'auto', ratio: 8, merged: true, reason: 'sub_pixel' });

    // A state that predates the line (no thunk) omits it rather than inventing one.
    const without = buildLegendSnapshot(
      { layers: [], visible: {}, opacity: {}, color: {}, readSubPixelPresenceDisclosed: () => false },
      {},
    );
    expect(without!.resolution).toBeNull();
  });
});
