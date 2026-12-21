// SPDX-License-Identifier: Apache-2.0
//
// The pixel-geometry acceptance lane, in real Chromium at DPR 1
// (s is the x-extent; the seeded latitude is fixed and the probes carry a
// ±1 px tolerance). Reuses the shared browser harness (compositeGrid.browserTestHelpers).
//
// The observables are canvas pixels on `.leaflet-luc-composite-grid-pane canvas`, read
// through the shared `bufferOf`/`paintCount` trap; a point's buffer coordinate is the
// map's container point minus the canvas element's offset within the container.

import { describe, expect, it } from 'vitest';
import '../../node_modules/leaflet/dist/leaflet.css';
import { footprintB, vizgridCellCssPx, windowLatLngBounds } from './renderBands';
import { dashOn, nativeTexels } from './compositeGrid';
import { GRID_LAYER_IDS, LAYER_HUE, type GridLayerId } from './layerRegistry';
import { type DecodedChunk } from './vizgridWire';
import { paintCount, waitFor } from './compositeGrid.browserTestHelpers';
import './i18n';
import { blockAround, canvasInfo, cellGeo, cellOf, edgeMaxAlpha, hexOf, hexRgb, maxAlpha, minSlateDistNear, minSlateDistPerp, mkChunk, mountViz, pixelAt, sharedEdgeMaxAlpha, w, waitForSlate, type CanvasInfo, type Px } from './vizgrid.browser.testSupport';

describe('vizgrid browser rasterisation', () => {
  it('cells paint as centred squares sized by zoom band', async () => {
    // (1) z9 f64, a single state-3 cell: a 2x2 px block centred on the cell.
    {
      const center: [number, number] = [4.6, -74.1];
      const { row, col } = cellOf(center[0], center[1], 64);
      const chunk = mkChunk(64, row, col, 1, 1, [w(3, 50)]);
      const h = await mountViz(center, 9, { factor: 64, chunks: { tcl: [chunk] }, showDensity: true });
      try {
        await waitFor(() => paintCount(h.container) > 0);
        const info = canvasInfo(h)!;
        const cell = cellGeo(64, row, col);
        const b = blockAround(info, h, cell.lat, cell.lng, 4);
        expect(b.count).toBeGreaterThan(0);
        expect(b.width).toBeLessThanOrEqual(3);
        expect(b.height).toBeLessThanOrEqual(3);
        expect(Math.abs(b.centerX - b.cx)).toBeLessThanOrEqual(1.5);
        expect(Math.abs(b.centerY - b.cy)).toBeLessThanOrEqual(1.5);
      } finally {
        await h.cleanup();
      }
    }

    // (2) z11 f64, the three bands paint squares of side round(g) ± 1.
    {
      const center: [number, number] = [4.6, -74.1];
      const base = cellOf(center[0], center[1], 64);
      const rows = [base.row, base.row, base.row];
      const cols = [base.col, base.col + 4, base.col + 8];
      const states = [3, 4, 5];
      const layers = ['sbtn', 'jrc', 'tcl'] as const;
      const chunks: Record<string, DecodedChunk[]> = {};
      for (let i = 0; i < 3; i++) {
        const c = mkChunk(64, rows[i], cols[i], 1, 1, [w(states[i], 50)]);
        chunks[layers[i]] = [c];
      }
      const h = await mountViz(center, 11, { factor: 64, chunks, showDensity: true });
      try {
        await waitFor(() => paintCount(h.container) > 0);
        const info = canvasInfo(h)!;
        const expectedSides = [4.66, 6.99, 9.32];
        for (let i = 0; i < 3; i++) {
          const cell = cellGeo(64, rows[i], cols[i]);
          const b = blockAround(info, h, cell.lat, cell.lng, 6);
          expect(b.count, `band ${states[i]}`).toBeGreaterThan(0);
          expect(Math.abs(b.width - Math.round(expectedSides[i])), `band ${states[i]} width`).toBeLessThanOrEqual(1);
          expect(Math.abs(b.height - Math.round(expectedSides[i])), `band ${states[i]} height`).toBeLessThanOrEqual(1);
        }
      } finally {
        await h.cleanup();
      }
    }

    // (3) equal bands: the Alerts colour covers the TCL glyph.
    {
      const center: [number, number] = [4.6, -74.1];
      const { row, col } = cellOf(center[0], center[1], 64);
      const h = await mountViz(center, 11, {
        factor: 64,
        chunks: {
          tcl: [mkChunk(64, row, col, 1, 1, [w(5, 50)])],
          alerts: [mkChunk(64, row, col, 1, 1, [w(5, 50, true)])],
        },
        showDensity: true,
      });
      try {
        await waitFor(() => paintCount(h.container) > 0);
        const info = canvasInfo(h)!;
        const cell = cellGeo(64, row, col);
        const p = pixelAt(info, h, cell.lat, cell.lng)!;
        expect(hexOf(p)).toBe('#cf2f74');
      } finally {
        await h.cleanup();
      }
    }

    // (4) native z16: every painted pixel is a `nativeTexels` texel colour — the
    // function tested here is the one that renders, and there are no
    // smoothing colours. The left half is state 5 + bit 3 (highest); the right half is
    // state 5 without bit 3 (high, the white-mix tint).
    {
      const center: [number, number] = [4.6, -74.1];
      const base = cellOf(center[0], center[1], 1);
      const h = 4;
      const wid = 4;
      const words: number[] = [];
      for (let i = 0; i < h * wid; i++) words.push(i % wid < wid / 2 ? w(5, 0, true) : w(5, 0, false));
      const chunk = mkChunk(1, base.row - 1, base.col - 1, h, wid, words);
      const mh = await mountViz(center, 16, { factor: 1, chunks: { alerts: [chunk] }, showDensity: false });
      try {
        await waitFor(() => paintCount(mh.container) > 0);
        const info = canvasInfo(mh)!;
        const colors = new Set<string>();
        for (let i = 0; i < info.buf.length; i += 4) {
          if (info.buf[i + 3] > 0) colors.add(hexRgb(info.buf[i], info.buf[i + 1], info.buf[i + 2]));
        }
        // The expectation is `nativeTexels`' OWN output for this scene, not a literal:
        // MapLayers paints the native window through that function, so the
        // rendering function and the tested function are the same one.
        const hues = Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, LAYER_HUE[id]])) as Record<GridLayerId, string>;
        const opacity = Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, 1])) as Record<GridLayerId, number>;
        const visible = Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, id === 'alerts'])) as Record<GridLayerId, boolean>;
        const texels = nativeTexels({ alerts: chunk }, { h, w: wid }, { hues, opacity, visible });
        const expected = new Set<string>();
        for (let i = 0; i < texels.length; i += 4) {
          if (texels[i + 3] > 0) expected.add(hexRgb(texels[i], texels[i + 1], texels[i + 2]));
        }
        expect([...colors].sort()).toEqual([...expected].sort());
        expect([...colors].sort()).toEqual(['#c92a6d', '#dc6699']);
      } finally {
        await mh.cleanup();
      }
    }

    // (5) boundaries: the coarse gray cell's OWN edge pixels carry the full-strength
    // boundary stroke, while its interior carries only the 30 % veil. The probe
    // is LOCAL to the gray cell: a canvas-wide maximum is satisfied by the positive
    // cell's full-opacity fill in the same mount and would pass with the gray stroke
    // removed. The identical scene with the toggle OFF is the negative control.
    {
      const center: [number, number] = [4.6, -74.1];
      const { row, col } = cellOf(center[0], center[1], 64);
      const gray = mkChunk(64, row, col, 1, 1, [w(1, 50)]);
      const positive = mkChunk(64, row, col + 4, 1, 1, [w(3, 50)]);
      const scene = { factor: 64, chunks: { tcl: [gray, positive] }, showDensity: true };

      const on = await mountViz(center, 13, scene, { boundaries: true });
      try {
        await waitFor(() => paintCount(on.container) > 0);
        const info = canvasInfo(on)!;
        const gcell = cellGeo(64, row, col);
        const edge = edgeMaxAlpha(info, on, gcell);
        const interior = pixelAt(info, on, gcell.lat, gcell.lng);
        expect(interior, 'gray cell interior').not.toBeNull();
        // The 30 % veil reads ~77; the 1 px stroke over it reads ~166 (it is
        // antialiased across two pixels). 120 separates the stroke from the veil.
        expect(edge, 'gray cell own edge stroke').toBeGreaterThan(120);
        expect(interior!.a, 'interior is the 30% veil, not the stroke').toBeLessThan(120);
        expect(edge, 'edge carries the stroke above the veil').toBeGreaterThan(interior!.a + 40);
        // positive cell: a corner pixel is painted in the glyph colour (the cell outline)
        const pcell = cellGeo(64, row, col + 4);
        const corner = pixelAt(info, on, pcell.north, pcell.west);
        expect(corner).not.toBeNull();
        expect(corner!.a).toBeGreaterThan(0);
      } finally {
        await on.cleanup();
      }

      // NEGATIVE CONTROL: same scene, boundary stroke OFF. The gray cell's own edge
      // then reads only the veil, so the >120 assertion above is sensitive to the
      // stroke and not to any other painted pixel.
      const off = await mountViz(center, 13, scene, { boundaries: false });
      try {
        await waitFor(() => paintCount(off.container) > 0);
        const info = canvasInfo(off)!;
        const gcell = cellGeo(64, row, col);
        expect(edgeMaxAlpha(info, off, gcell), 'no stroke without the toggle').toBeLessThan(120);
      } finally {
        await off.cleanup();
      }
    }

    // native z15 with boundaries on: no full-strength stroke (s = 2.33 < 4)
    {
      const center: [number, number] = [4.6, -74.1];
      const { row, col } = cellOf(center[0], center[1], 1);
      const chunk = mkChunk(1, row, col, 1, 1, [w(1, 0)]);
      const h = await mountViz(center, 15, { factor: 1, chunks: { tcl: [chunk] }, showDensity: false }, { boundaries: true });
      try {
        await waitFor(() => paintCount(h.container) > 0);
        const info = canvasInfo(h)!;
        expect(maxAlpha(info)).toBeLessThan(200);
      } finally {
        await h.cleanup();
      }
    }

    // native z16 with boundaries on: the stroke is present (s = 4.66 >= 4)
    {
      const center: [number, number] = [4.6, -74.1];
      const { row, col } = cellOf(center[0], center[1], 1);
      const chunk = mkChunk(1, row, col, 1, 1, [w(1, 0)]);
      const h = await mountViz(center, 16, { factor: 1, chunks: { tcl: [chunk] }, showDensity: false }, { boundaries: true });
      try {
        await waitFor(() => paintCount(h.container) > 0);
        const info = canvasInfo(h)!;
        expect(maxAlpha(info)).toBeGreaterThan(200);
      } finally {
        await h.cleanup();
      }
    }
  }, 60000);

  it('the veil tints only its footprint and leaves the outside transparent', async () => {
    const center: [number, number] = [4.6, -74.1];
    const bounds: [number, number, number, number] = [-74.13, 4.57, -74.07, 4.63];
    const veil = footprintB(...bounds);
    const h = await mountViz(center, 12, { factor: 64, chunks: {}, showDensity: false, veil });
    try {
      await waitFor(() => paintCount(h.container) > 0);
      const info = canvasInfo(h)!;
      const [[south, west], [north, east]] = windowLatLngBounds(veil, 1);
      const inside = pixelAt(info, h, (north + south) / 2, (west + east) / 2);
      expect(inside).not.toBeNull();
      const target = [0x9c, 0xa3, 0xaf];
      const got = [inside!.r, inside!.g, inside!.b];
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(got[i] - target[i]), `veil channel ${i}`).toBeLessThanOrEqual(1);
      }
      expect(Math.abs(inside!.a - Math.round(0.3 * 255))).toBeLessThanOrEqual(1);

      // outside B (more than 1 px beyond each edge) is not painted
      const nw = h.map.project([north, west], h.map.getZoom());
      const se = h.map.project([south, east], h.map.getZoom());
      const outsidePts = [
        h.map.unproject([nw.x - 4, nw.y - 4], h.map.getZoom()),
        h.map.unproject([se.x + 4, nw.y - 4], h.map.getZoom()),
        h.map.unproject([nw.x - 4, se.y + 4], h.map.getZoom()),
        h.map.unproject([se.x + 4, se.y + 4], h.map.getZoom()),
      ];
      for (const p of outsidePts) {
        const px = pixelAt(info, h, p.lat, p.lng);
        if (px) expect(px.a, `outside ${p.lat},${p.lng}`).toBe(0);
      }
    } finally {
      await h.cleanup();
    }
  }, 60000);

  it('neutral, gray, absent on two grounds', async () => {
    const center: [number, number] = [4.6, -74.1];
    const grounds = [
      { hex: '#ece9e2', rgb: [0xec, 0xe9, 0xe2] },
      { hex: '#22301f', rgb: [0x22, 0x30, 0x1f] },
    ];
    const over = (p: Px, ground: number[]): string => {
      const a = p.a / 255;
      return `#${[p.r, p.g, p.b]
        .map((v, i) => Math.round(v * a + ground[i] * (1 - a)))
        .map((v) => v.toString(16).padStart(2, '0'))
        .join('')}`;
    };

    // 4x4: neutral 2x2 (top-left), gray 2x2 (top-right), absent 2x2 (bottom-left),
    // neutral 2x2 (bottom-right). The native tier carries coverage 0 (state 1/2
    // are emittable at native only with coverage 0); the coarse tier carries the graded
    // coverage.
    const wordsFor = (factor: number): number[] => {
      const neu = factor === 1 ? w(2, 0) : w(2, 100);
      const gray = factor === 1 ? w(1, 0) : w(1, 50);
      const absent = w(0, 0);
      return [
        neu, neu, gray, gray,
        neu, neu, gray, gray,
        absent, absent, neu, neu,
        absent, absent, neu, neu,
      ];
    };
    const chunkAt = (factor: number, row: number, col: number) => mkChunk(factor, row, col, 4, 4, wordsFor(factor));

    for (const [factor, zoom] of [
      [1, 16],
      [64, 10],
      [64, 9],
    ] as Array<[number, number]>) {
      const { row, col } = cellOf(center[0], center[1], factor);
      const chunk = chunkAt(factor, row, col);
      const h = await mountViz(center, zoom, { factor, chunks: { tcl: [chunk] }, showDensity: false });
      try {
        await waitFor(() => paintCount(h.container) > 0);
        const info = canvasInfo(h)!;
        const neuA = cellGeo(factor, row, col);
        const grayA = cellGeo(factor, row, col + 2);
        const absA = cellGeo(factor, row + 2, col);

        // neutral interior: no fill (alpha 0)
        const neuPx = pixelAt(info, h, neuA.lat, neuA.lng);
        expect(neuPx, `neutral ${factor}@${zoom}`).not.toBeNull();
        expect(neuPx!.a, `neutral fill ${factor}@${zoom}`).toBe(0);

        // gray interior: the veil, on both grounds
        const grayPx = pixelAt(info, h, grayA.lat, grayA.lng);
        expect(grayPx, `gray ${factor}@${zoom}`).not.toBeNull();
        for (const g of grounds) {
          const expected = g.hex === '#ece9e2' ? [0xd4, 0xd4, 0xd3] : [0x47, 0x52, 0x4a];
          const actual = over(grayPx!, g.rgb);
          const rgb = [1, 3, 5].map((i) => Number.parseInt(actual.slice(i, i + 2), 16));
          for (let i = 0; i < 3; i++) {
            expect(Math.abs(rgb[i] - expected[i]), `gray on ${g.hex} ch${i} ${factor}@${zoom}`).toBeLessThanOrEqual(2);
          }
        }

        // absent interior: alpha 0
        const absPx = pixelAt(info, h, absA.lat, absA.lng);
        expect(absPx, `absent ${factor}@${zoom}`).not.toBeNull();
        expect(absPx!.a, `absent ${factor}@${zoom}`).toBe(0);

        // the slate line surrounds the neutral block (any of its four sides;
        // the dash phase is anchored to the world, so a side may be in a gap). The line
        // layer is added after the cells, so wait for its own paint.
        await waitForSlate(h);
        const info2 = canvasInfo(h)!;
        const sides: Array<{ lat: number; lng: number }> = [];
        const neuB = cellGeo(factor, row + 1, col);
        const neuTR = cellGeo(factor, row, col + 1);
        for (let t = 0; t <= 10; t++) {
          const lat = neuA.lat + ((neuB.lat - neuA.lat) * t) / 10;
          const lng = neuA.west + ((neuTR.east - neuA.west) * t) / 10;
          sides.push({ lat, lng: neuA.west }, { lat, lng: cellGeo(factor, row, col + 2).west });
          sides.push({ lat: neuA.north, lng }, { lat: neuB.south, lng });
        }
        const best = Math.min(...sides.map((s) => minSlateDistNear(info2, h, s.lat, s.lng, 2)));
        expect(best, `line ${factor}@${zoom}`).toBeLessThanOrEqual(5);
      } finally {
        await h.cleanup();
      }
    }
  }, 90000);

  it('coarse alerts one colour', async () => {
    const center: [number, number] = [4.6, -74.1];
    const base = cellOf(center[0], center[1], 8);
    const h = await mountViz(center, 13, {
      factor: 8,
      chunks: {
        alerts: [mkChunk(8, base.row, base.col, 1, 1, [w(5, 50, true)]), mkChunk(8, base.row, base.col + 3, 1, 1, [w(5, 50, false)])],
      },
      showDensity: true,
    });
    try {
      await waitFor(() => paintCount(h.container) > 0);
      const info = canvasInfo(h)!;
      const colors = new Set<string>();
      for (let i = 0; i < info.buf.length; i += 4) {
        if (info.buf[i + 3] > 0) colors.add(`#${[info.buf[i], info.buf[i + 1], info.buf[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`);
      }
      expect(colors.has('#cf2f74')).toBe(true);
      expect(colors.has('#dc6699')).toBe(false);
    } finally {
      await h.cleanup();
    }
  }, 60000);

  it('mapped edge line', async () => {
    const center: [number, number] = [4.6, -74.1];
    const factor = 8;
    const base = cellOf(center[0], center[1], factor);
    // A 3x3 determined block inside a 5x5 window; the rest is absent (undetermined).
    const size = 5;
    const words: number[] = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        words.push(r >= 1 && r <= 3 && c >= 1 && c <= 3 ? w(3, 50) : w(0, 0));
      }
    }
    const chunk = mkChunk(factor, base.row - 2, base.col - 2, size, size, words);
    const h = await mountViz(center, 13, { factor, chunks: { tcl: [chunk] }, showDensity: false });
    try {
      await waitFor(() => paintCount(h.container) > 0);
      await waitForSlate(h);
      const info = canvasInfo(h)!;

      // the block's west edge is a vertical run at cell (1,1)'s west boundary; scan a
      // perpendicular window because the 1.5 CSS px stroke is antialiased
      const blockNW = cellGeo(factor, base.row - 1, base.col - 1);
      const blockSW = cellGeo(factor, base.row + 1, base.col - 1);
      let bestEdge = Infinity;
      for (let t = 0; t <= 20; t++) {
        const lat = blockNW.lat + ((blockSW.lat - blockNW.lat) * t) / 20;
        bestEdge = Math.min(bestEdge, minSlateDistNear(info, h, lat, blockNW.west, 2));
      }
      expect(bestEdge).toBeLessThanOrEqual(5);

      // dash on/off follows dashOn of the world coordinate, and a one-cell pan keeps it.
      // The horizontal run is the block's top edge, at `blockNW.north`, spanning the
      // block's three columns; sample only inside it.
      const runLat = blockNW.north;
      const runY = h.map.project([runLat, blockNW.west], h.map.getZoom()).y;
      const x0 = h.map.project([runLat, blockNW.west], h.map.getZoom()).x;
      const x1 = h.map.project([runLat, cellGeo(factor, base.row - 1, base.col + 2).west], h.map.getZoom()).x;
      const sampleOn = (inf: CanvasInfo, u: number): boolean => {
        const lng = h.map.unproject([u, runY], h.map.getZoom()).lng;
        return minSlateDistPerp(inf, h, runLat, lng, 'h', 2) <= 5;
      };
      for (let k = 0; k < 8; k++) {
        const u = x0 + 2 + ((x1 - x0 - 4) * k) / 7;
        if (dashOn(u) && dashOn(u + 1) && dashOn(u - 1)) expect(sampleOn(info, u), `on world ${u}`).toBe(true);
        if (!dashOn(u) && !dashOn(u + 1) && !dashOn(u - 1)) expect(sampleOn(info, u), `off world ${u}`).toBe(false);
      }
      h.map.panBy([9, 0], { animate: false });
      await waitFor(() => h.map.getCenter().lng !== center[1], 5000, 50);
      const info2 = canvasInfo(h)!;
      for (let k = 0; k < 8; k++) {
        const u = x0 + 2 + ((x1 - x0 - 4) * k) / 7;
        // ±1 px transition tolerance: only compare points away from a dash boundary
        if (dashOn(u) && dashOn(u + 1) && dashOn(u - 1)) expect(sampleOn(info2, u), `pan-on world ${u}`).toBe(true);
        if (!dashOn(u) && !dashOn(u + 1) && !dashOn(u - 1)) expect(sampleOn(info2, u), `pan-off world ${u}`).toBe(false);
      }    } finally {
      await h.cleanup();
    }
  }, 60000);

  // With "Show density" OFF a coarse positive cell
  // is painted over its TRUE Web-Mercator cell bounds, so two adjacent positive cells
  // share their edge. A 2x2 block of positive cells gives BOTH adjacencies at once; the
  // probe is the shared edge line itself, at latitude 0 (Mercator cells are square here)
  // and at latitude -20 (Mercator cells are taller than wide, where the old centred
  // square glyph left a vertical gap).
  it('density OFF fills the true cell area', async () => {
    const factor = 64;
    const lng = -74.1;
    for (const lat of [0, -20]) {
      const center: [number, number] = [lat, lng];
      const { row, col } = cellOf(lat, lng, factor);
      const chunk = mkChunk(factor, row, col, 2, 2, [w(3, 50), w(3, 50), w(3, 50), w(3, 50)]);
      const h = await mountViz(center, 13, { factor, chunks: { tcl: [chunk] }, showDensity: false });
      try {
        await waitFor(() => paintCount(h.container) > 0);
        const info = canvasInfo(h)!;
        const tl = cellGeo(factor, row, col);

        // Two HORIZONTALLY adjacent cells (row, col) and (row, col + 1): their shared
        // edge is the vertical line at tl.east, varying latitude.
        const verticalShared = sharedEdgeMaxAlpha(info, h, [tl.north, tl.east], [tl.south, tl.east]);
        expect(verticalShared, `lat ${lat}: horizontal neighbours share their edge`).toBeGreaterThan(0);

        // Two VERTICALLY adjacent cells (row, col) and (row + 1, col): their shared
        // edge is the horizontal line at tl.south, varying longitude.
        const horizontalShared = sharedEdgeMaxAlpha(info, h, [tl.south, tl.west], [tl.south, tl.east]);
        expect(horizontalShared, `lat ${lat}: vertical neighbours share their edge`).toBeGreaterThan(0);
      } finally {
        await h.cleanup();
      }
    }
  }, 90000);

  // Density ON is unchanged: the square side
  // still encodes the share (0.5 / 0.75 / 1.0 of the cell) and stays centred. The
  // mutation control is stated IN the test: a tree that applied the true cell bounds
  // with density ON would span the cell's own y-extent, so the 0.5 / 0.75 side
  // assertions (and the explicit "not the true cell height" assertion) fail.
  it('density ON keeps 0.5/0.75/1.0 centred squares', async () => {
    const factor = 64;
    const zoom = 13;
    const center: [number, number] = [4.6, -74.1];
    const base = cellOf(center[0], center[1], factor);
    const s = vizgridCellCssPx(factor, zoom);
    const states = [3, 4, 5] as const;
    const shares = [0.5, 0.75, 1.0] as const;
    const cols = [base.col, base.col + 4, base.col + 8];
    const layers = ['sbtn', 'jrc', 'tcl'] as const;
    const chunks: Record<string, DecodedChunk[]> = {};
    for (let i = 0; i < 3; i++) {
      chunks[layers[i]] = [mkChunk(factor, base.row, cols[i], 1, 1, [w(states[i], 50)])];
    }
    const h = await mountViz(center, zoom, { factor, chunks, showDensity: true });
    try {
      await waitFor(() => paintCount(h.container) > 0);
      const info = canvasInfo(h)!;
      for (let i = 0; i < 3; i++) {
        const cell = cellGeo(factor, base.row, cols[i]);
        const b = blockAround(info, h, cell.lat, cell.lng, 25);
        const expected = Math.round(shares[i] * s);
        expect(b.count, `share ${shares[i]} paints`).toBeGreaterThan(0);
        expect(Math.abs(b.width - expected), `share ${shares[i]} width`).toBeLessThanOrEqual(1);
        expect(Math.abs(b.height - expected), `share ${shares[i]} height`).toBeLessThanOrEqual(1);
        expect(Math.abs(b.centerX - b.cx), `share ${shares[i]} centred x`).toBeLessThanOrEqual(1.5);
        expect(Math.abs(b.centerY - b.cy), `share ${shares[i]} centred y`).toBeLessThanOrEqual(1.5);

        // The true cell y-extent (Mercator) is strictly taller than the cell's
        // x-extent s, so a density-ON tree that filled the true bounds could not keep
        // the smaller shares centred at 0.5/0.75 of s. This assertion names the
        // mutation control explicitly for the two sub-1.0 shares.
        const cellHeightPx =
          h.map.project([cell.south, cell.west], zoom).y - h.map.project([cell.north, cell.west], zoom).y;
        if (shares[i] < 1.0) {
          expect(b.height, `share ${shares[i]} is not the true cell height`).toBeLessThan(cellHeightPx - 1);
        }
      }
    } finally {
      await h.cleanup();
    }
  }, 90000);
});
