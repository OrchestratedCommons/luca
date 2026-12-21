// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import MapLayers from './MapLayers';
import { LATTICE_PITCH_DEG, nativeWindowForBounds, vizgridFactorForZoom, windowLatLngBounds } from '../lib/renderBands';
import { coarseCellPaint, glyphSideCssPx, nativeTexels, NOT_CALCULATED_HEX, type CoarseCellInput } from '../lib/compositeGrid';
import { decodeChunk } from '../lib/vizgridWire';
import { GRID_LAYER_IDS, LAYER_HUE, type GridLayerId } from '../lib/layerRegistry';
import { syntheticChunkAt, wireWord } from '../test/vizgridCellsFixture';
import { mountMap, MapProbe, paintCount, waitFor } from '../lib/compositeGrid.browserTestHelpers';
import { getLocationDetail } from '../api/endpoints';
import { stateOverride, VIZ, GEOMETRY, mounted, hexOfPixel, canvasAndBuf } from './MapView.vizgrid.browser.testSupport';

vi.mock('../hooks/useVizgridMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useVizgridMap')>();
  return {
    ...actual,
    useVizgridMap: (input: never) => {
      // Every state under test is a fixed state (set before the mount, never changed during it), so
      // the hook count is stable across a mount's renders. The real hook is only reached when no
      // state is pinned (the MapLayers-only mounts, which never call it).
      if (stateOverride.value) return stateOverride.value;
      return actual.useVizgridMap(input);
    },
  };
});

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(async () => ({
      est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
    })),
    getPolygonsOverlay: vi.fn(async () => ({ features: [] })),
    postVizEnsure: vi.fn(),
    getVizCells: vi.fn(),
  };
});
vi.mock('../lib/googleMaps', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/googleMaps')>();
  return {
    ...actual,
    fetchMapsLoaderConfig: vi.fn(async () => ({
      providers: [],
      satellite: { configured: false, tile_url: null, attribution: null },
    })),
  };
});

vi.mocked(getLocationDetail).mockImplementation(
  async (_id: unknown, loc: number) => ({
    location_id: loc,
    name: 'Parcel 42',
    total_area_ha: 100,
    centroid_lat: null,
    centroid_lon: null,
    post2020_wire_state: 'Complete',
    alerts_wire_state: 'Complete',
    loss_by_year_sbtn: { 2021: 1.25 },
    loss_by_year_jrc: { 2021: 2.5 },
    drivers: {},
    alert_area_ha: null,
    sbtn_alert_area_ha: null,
    jrc_alert_area_ha: null,
    window_start: null,
    window_end: null,
    dominant_driver: null,
    is_tie: false,
    geometry_geojson: GEOMETRY,
  }) as never,
);

afterEach(async () => {
  stateOverride.value = null;
  for (const m of mounted.splice(0)) {
    m.root.unmount();
    m.container.remove();
  }
});

// Coarse tier and native tier pixel checks.

const COARSE_ZOOM = 14;
const COARSE_FACTOR = 8;

function coarseCells(centre: [number, number], n: number) {
  const nw = nativeWindowForBounds(centre[1], centre[0], centre[1], centre[0]);
  const rc = Math.floor(nw.row0 / COARSE_FACTOR);
  const cc = Math.floor(nw.col0 / COARSE_FACTOR);
  const R = Math.floor((rc - 32) / 512);
  const C = Math.floor((cc - 32) / 512);
  const row0 = R * 512;
  const col0 = C * 512;
  const h = Math.min(512, rc + 32 - row0);
  const w = Math.min(512, cc + 32 - col0);
  const words: number[] = Array.from({ length: h * w }, () => wireWord(0, 0));
  const cells: Array<{ r: number; c: number; state: number }> = [];
  const startR = rc - Math.floor(n / 2);
  const startC = cc - Math.floor(n / 2);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const gr = startR + r;
      const gc = startC + c;
      words[(gr - row0) * w + (gc - col0)] = wireWord(5, 50);
      cells.push({ r: gr, c: gc, state: 5 });
    }
  }
  // One isolated positive cell east of the block.
  const isoR = startR;
  const isoC = startC + n + 2;
  words[(isoR - row0) * w + (isoC - col0)] = wireWord(5, 50);
  cells.push({ r: isoR, c: isoC, state: 5 });
  return { chunk: decodeChunk(syntheticChunkAt(COARSE_FACTOR, R, C, h, w, words)), cells };
}

describe('the coarse tier at zoom 14 paints the coarse-cell glyph geometry', () => {
  it('the coarse tier at zoom 14 paints the coarse-cell glyph geometry', async () => {
    const centre: [number, number] = [4.6, -74.1];

    // The drawn tier at zoom 14 is f8.
    expect(vizgridFactorForZoom({ zoom: COARSE_ZOOM, factors: VIZ.tier_factors, current: null, hysteresisZoom: 0.5, switchCssPx: 4 })).toBe(COARSE_FACTOR);

    // (1) zoom 14, f8: the canvas equals b2b's `coarseCellPaint` glyph geometry.
    {
      const { chunk, cells } = coarseCells(centre, 12);
      localStorage.clear();
      const handle = await mountMap(centre, COARSE_ZOOM, (onMap) =>
        React.createElement(React.Fragment, null,
          React.createElement(MapProbe, { onMap }),
          React.createElement(MapLayers, {
            surface: 'location',
            parityState: 'post2020_w2_validated',
            vizgrid: { factor: COARSE_FACTOR, chunks: { tcl: [chunk] }, showDensity: true, layers: [] },
            initialLayerVisibility: { 'pixel-sbtn': false, 'pixel-jrc': false, 'pixel-tcl': true, 'pixel-alerts': false },
          }),
        ),
      );
      try {
        await waitFor(() => paintCount(handle.container) > 0, 10000);
        const info = canvasAndBuf(handle.container);
        expect(info).toBeTruthy();
        const { canvas, buf } = info!;
        const s = (COARSE_FACTOR * LATTICE_PITCH_DEG * 256 * 2 ** COARSE_ZOOM) / 360;
        const cRect = canvas.getBoundingClientRect();
        const mRect = handle.container.getBoundingClientRect();
        const offX = cRect.left - mRect.left;
        const offY = cRect.top - mRect.top;
        const style = {
          hues: { ...Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, LAYER_HUE[id]])) } as Record<GridLayerId, string>,
          opacity: Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, 1])) as Record<GridLayerId, number>,
          factor: COARSE_FACTOR,
          s,
          showDensity: true,
        };
        const seen = new Set<string>();
        for (const cell of cells) {
          const input: CoarseCellInput[] = [{ layer: 'tcl', state: cell.state, drawn: 3, highest: false }];
          const ops = coarseCellPaint(input, style);
          expect(ops).toHaveLength(1);
          const side = ops[0].kind === 'glyph' ? ops[0].sideCssPx : 0;
          const expected = glyphSideCssPx(5, s, true);
          expect(side).toBeCloseTo(expected, 6);
          // A painted pixel within ±1 px of the glyph's centre.
          const [[south, west], [north, east]] = windowLatLngBounds(
            { row0: cell.r, col0: cell.c, row1: cell.r + 1, col1: cell.c + 1 }, COARSE_FACTOR,
          );
          const p = handle.map.latLngToContainerPoint([(north + south) / 2, (west + east) / 2]);
          const x = Math.round(p.x - offX);
          const y = Math.round(p.y - offY);
          let found = false;
          for (let dy = -1; dy <= 1 && !found; dy++) {
            for (let dx = -1; dx <= 1 && !found; dx++) {
              if (x + dx < 0 || y + dy < 0 || x + dx >= canvas.width || y + dy >= canvas.height) continue;
              const px = hexOfPixel(buf, canvas, x + dx, y + dy);
              if (px.a > 0) {
                found = true;
                seen.add(`#${[px.r, px.g, px.b].map((v) => v.toString(16).padStart(2, '0')).join('')}`);
              }
            }
          }
          expect(found, `f8 cell (${cell.r},${cell.c}) paints its glyph`).toBe(true);
        }
        // The block interior is one colour: no second colour (no hash pattern).
        expect(seen.size, `f8 block colours: ${[...seen].join(',')}`).toBe(1);
      } finally {
        await handle.cleanup();
      }
    }

    // (2) zoom 16, native: every pixel inside each native cell is that cell's texel colour.
    {
      const nw = nativeWindowForBounds(centre[1] - 0.001, centre[0] - 0.001, centre[1] + 0.001, centre[0] + 0.001);
      const R = Math.floor(nw.row0 / 512);
      const C = Math.floor(nw.col0 / 512);
      const row0 = R * 512;
      const col0 = C * 512;
      const h = 4;
      const w = 4;
      const words: number[] = [];
      for (let i = 0; i < h * w; i++) words.push(i % w < w / 2 ? wireWord(5, 0, true) : wireWord(5, 0, false));
      const chunk = decodeChunk(syntheticChunkAt(1, R, C, h, w, words));
      localStorage.clear();
      const handle = await mountMap(centre, 16, (onMap) =>
        React.createElement(React.Fragment, null,
          React.createElement(MapProbe, { onMap }),
          React.createElement(MapLayers, {
            surface: 'location',
            parityState: 'post2020_w2_validated',
            vizgrid: { factor: 1, chunks: { alerts: [chunk] }, showDensity: false, layers: [] },
            initialLayerVisibility: { 'pixel-sbtn': false, 'pixel-jrc': false, 'pixel-tcl': false, 'pixel-alerts': true },
          }),
        ),
      );
      try {
        await waitFor(() => paintCount(handle.container) > 0, 10000);
        const info = canvasAndBuf(handle.container);
        expect(info).toBeTruthy();
        const { canvas, buf } = info!;
        const hues = Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, LAYER_HUE[id]])) as Record<GridLayerId, string>;
        const opacity = Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, 1])) as Record<GridLayerId, number>;
        const visible = Object.fromEntries(GRID_LAYER_IDS.map((id) => [id, id === 'alerts'])) as Record<GridLayerId, boolean>;
        const texels = nativeTexels({ alerts: chunk }, { h, w }, { hues, opacity, visible });
        const cRect = canvas.getBoundingClientRect();
        const mRect = handle.container.getBoundingClientRect();
        const offX = cRect.left - mRect.left;
        const offY = cRect.top - mRect.top;
        for (let r = 0; r < h; r++) {
          for (let c = 0; c < w; c++) {
            const [[south, west], [north, east]] = windowLatLngBounds(
              { row0: row0 + r, col0: col0 + c, row1: row0 + r + 1, col1: col0 + c + 1 }, 1,
            );
            const p = handle.map.latLngToContainerPoint([(north + south) / 2, (west + east) / 2]);
            const x = Math.round(p.x - offX);
            const y = Math.round(p.y - offY);
            if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) continue;
            const px = hexOfPixel(buf, canvas, x, y);
            const ti = (r * w + c) * 4;
            expect(px.r, `native cell (${r},${c}) r`).toBe(texels[ti]);
            expect(px.g, `native cell (${r},${c}) g`).toBe(texels[ti + 1]);
            expect(px.b, `native cell (${r},${c}) b`).toBe(texels[ti + 2]);
            expect(px.a, `native cell (${r},${c}) a`).toBe(texels[ti + 3]);
          }
        }
        // No second colour inside the block: the two texel colours are the only painted ones.
        const colours = new Set<string>();
        for (let i = 0; i < buf.length; i += 4) {
          if (buf[i + 3] === 0) continue;
          colours.add(`#${[buf[i], buf[i + 1], buf[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`);
        }
        for (const col of colours) {
          expect(['#c92a6d', '#dc6699', NOT_CALCULATED_HEX.toLowerCase()]).toContain(col);
        }
      } finally {
        await handle.cleanup();
      }
    }
  }, 120000);
});
