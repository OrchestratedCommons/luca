// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import '../../node_modules/leaflet/dist/leaflet.css';
import { vizgridCellCssPx } from './renderBands';
import { buffersEqual, bufferOf, paintCount, waitFor } from './compositeGrid.browserTestHelpers';
import './i18n';
import { blockAround, canvasInfo, cellGeo, cellOf, hexOf, mkChunk, mountViz, pixelAt, w } from './vizgrid.browser.testSupport';

// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════
// Density is applied only to merged cells.
//
// At served factor 1 a positive cell is PLAIN PRESENCE: its whole cell area, one colour, whatever "Show density"
// says. The merged (coarse) path is unchanged and is the NEGATIVE CONTROL: the same full-area assertion must FAIL
// there with density ON, or the positive assertion would be measuring nothing.
//
// The colours are the shipped palette: Alerts highest #c92a6d, Alerts high
// #dc6699, the coarse density mark #cf2f74.
// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════
describe('density is applied only to merged cells', () => {
  it('at factor 1 one positive cell fills its whole cell area in one colour, byte-identical with density on and off', async () => {
    const zoom = 16;
    const center: [number, number] = [4.6, -74.1];
    const base = cellOf(center[0], center[1], 1);
    // NON-ZERO COVERAGE (50): if the factor-1 branch consulted coverage when density is ON, the two mounts would
    // differ — this is what gives the byte-identity assertion its discriminating power.
    const chunk = mkChunk(1, base.row, base.col, 1, 1, [w(3, 50)]);
    const off = await mountViz(center, zoom, { factor: 1, chunks: { tcl: [chunk] }, showDensity: false });
    const on = await mountViz(center, zoom, { factor: 1, chunks: { tcl: [chunk] }, showDensity: true });
    try {
      await waitFor(() => paintCount(off.container) > 0);
      await waitFor(() => paintCount(on.container) > 0);
      expect(
        buffersEqual(bufferOf(off.container), bufferOf(on.container)),
        'density ON and OFF are byte-identical at factor 1',
      ).toBe(true);

      const info = canvasInfo(off)!;
      const cell = cellGeo(1, base.row, base.col);
      const s = vizgridCellCssPx(1, zoom);
      const b = blockAround(info, off, cell.lat, cell.lng, 30);
      expect(b.count, 'the cell is painted').toBeGreaterThan(0);
      // The FULL cell width — not a share-scaled square — and ONE colour across it.
      expect(Math.abs(b.width - s), 'the painted width is the whole cell').toBeLessThanOrEqual(2);
      expect(b.colors.size, 'one colour across the cell').toBe(1);
    } finally {
      await off.cleanup();
      await on.cleanup();
    }
  }, 90000);

  it('Alerts high and highest stay distinct at factor 1', async () => {
    const zoom = 16;
    const center: [number, number] = [4.6, -74.1];
    const base = cellOf(center[0], center[1], 1);
    // Two adjacent cells: state 5 (high, the palette's own high hue) and state 5 + bit 3 (highest, the Alerts
    // anchor). At factor 1 the distinction is the LAYER's own hue/tint, exactly as `nativeTexels` composes it.
    const chunk = mkChunk(1, base.row, base.col, 1, 2, [w(5, 0, false), w(5, 0, true)]);
    const h = await mountViz(center, zoom, { factor: 1, chunks: { alerts: [chunk] }, showDensity: false });
    try {
      await waitFor(() => paintCount(h.container) > 0);
      const info = canvasInfo(h)!;
      const high = cellGeo(1, base.row, base.col);
      const highest = cellGeo(1, base.row, base.col + 1);
      const pHigh = pixelAt(info, h, high.lat, high.lng);
      const pHighest = pixelAt(info, h, highest.lat, highest.lng);
      expect(pHigh, 'high cell painted').not.toBeNull();
      expect(pHighest, 'highest cell painted').not.toBeNull();
      expect(hexOf(pHigh!)).not.toBe(hexOf(pHighest!));
      // Alerts highest = LAYER_HUE.alerts (#c92a6d); high = ALERTS_HIGH_HUE (#dc6699). Sorted, they are
      // ['#c92a6d', '#dc6699'] — so this asserts WHICH is which, not merely that they differ.
      expect([hexOf(pHigh!), hexOf(pHighest!)].sort()).toEqual(['#c92a6d', '#dc6699']);
    } finally {
      await h.cleanup();
    }
  }, 90000);

  it('NEGATIVE CONTROL: at a coarse factor with density ON the same full-area assertion FAILS', async () => {
    const factor = 64;
    const zoom = 13;
    const center: [number, number] = [4.6, -74.1];
    const base = cellOf(center[0], center[1], factor);
    const chunk = mkChunk(factor, base.row, base.col, 1, 1, [w(3, 50)]);
    const h = await mountViz(center, zoom, { factor, chunks: { tcl: [chunk] }, showDensity: true });
    try {
      await waitFor(() => paintCount(h.container) > 0);
      const info = canvasInfo(h)!;
      const cell = cellGeo(factor, base.row, base.col);
      const s = vizgridCellCssPx(factor, zoom);
      const b = blockAround(info, h, cell.lat, cell.lng, 30);
      expect(b.count, 'the merged cell IS painted (so the control is not vacuous)').toBeGreaterThan(0);
      // The SAME assertion as the factor-1 case, inverted: a 50 % share is a square well inside the cell, so the
      // painted width is NOT the whole cell. If a tree applied the factor-1 paint to merged cells, this would pass
      // the positive assertion above and fail here.
      expect(Math.abs(b.width - s)).toBeGreaterThan(2);
      expect(b.width).toBeLessThan(s * 0.75);
    } finally {
      await h.cleanup();
    }
  }, 90000);
});
