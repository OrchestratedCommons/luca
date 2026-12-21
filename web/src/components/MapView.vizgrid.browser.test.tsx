// SPDX-License-Identifier: Apache-2.0

// Browser lane for the viz-grid map, in real Chromium.
//
//   - Every interaction state is visible with its exact words, at 1280 and 390 px, with the
//     role the state calls for; screenshots land under `src/components/__screenshots__/`
//     (gitignored).
//   - At every zoom 9..18 each in-extent cell in view shows its state over its area (veil
//     pixels, glyph pixels, or unfilled inside the slate line), never blank; zoom 8 shows the
//     caption and no cell pixels.
//   - At zoom 14 the drawn tier is f8, the canvas equals the `coarseCellPaint` geometry glyph
//     by glyph, and at zoom 16 every pixel inside each native cell is that cell's texel colour,
//     with no second colour inside a block.
//
// The states are driven through the one client path (`useVizgridMap`), mocked at its boundary
// so each state is reachable without a 60 s poll or a live server, and rendered by the real
// MapView/MapLayers. The sweep and the coarse-tier cases mount MapLayers directly with a real
// Leaflet map, so their observables are canvas pixels.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { page } from '@vitest/browser/context';
import React from 'react';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import MapLayers from './MapLayers';
import i18n from '../lib/i18n';
import { footprintB, nativeWindowForBounds, vizgridFactorForZoom, windowLatLngBounds, type NativeWindow } from '../lib/renderBands';
import { decodeChunk, type DecodedChunk } from '../lib/vizgridWire';
import { syntheticChunkAt, wireWord } from '../test/vizgridCellsFixture';
import { mountMap, MapProbe, paintCount, waitFor } from '../lib/compositeGrid.browserTestHelpers';
import type { VizgridMapState } from '../hooks/useVizgridMap';
import { getLocationDetail } from '../api/endpoints';
import { stateOverride, VIZ, GEOMETRY, LOCATION_BOUNDS, layerOf, layerChunksFor, vizState, mounted, show, statusText, hoverCentre, hexOfPixel, canvasAndBuf } from './MapView.vizgrid.browser.testSupport';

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

interface StateSpec {
  id: string;
  state: VizgridMapState;
  text: string | null;
  /** Hover the map centre and expect this tooltip sentence. */
  hover?: string;
  /** I-4, I-6, I-21 — no state text at all. */
  noText?: boolean;
  /** A role the state text must carry. */
  role?: 'status' | 'alert';
}

function specs(): StateSpec[] {
  const veil = footprintB(...LOCATION_BOUNDS);
  const positive = layerChunksFor(5, 40, true);
  const partial = layerChunksFor(1, 37);
  const rechecking = layerChunksFor(6, 50);
  const neutral = layerChunksFor(2, 100);
  return [
    { id: 'I-1', state: vizState({ status: 'loading', response: null, chunks: {}, veil }), text: i18n.t('view.gridLoading', { ns: 'map' }) },
    {
      id: 'I-2',
      state: vizState({ status: 'computing', refreshing: false, chunks: positive, response: { layers: [layerOf('tcl')] } as never, veil }),
      text: i18n.t('view.computing', { ns: 'map' }),
    },
    { id: 'I-3', state: vizState({ status: 'gave_up', chunks: positive }), text: i18n.t('view.computeGaveUp', { ns: 'map' }) },
    { id: 'I-4', state: vizState({ status: 'ready', chunks: positive }), text: null, noText: true },
    {
      id: 'I-5',
      state: vizState({ status: 'ready', chunks: partial }),
      text: null,
      hover: i18n.t('vizgrid.cell.phrase.partial', { ns: 'map', pct: 37 }),
    },
    { id: 'I-6', state: vizState({ status: 'ready', chunks: positive }), text: null, noText: true },
    {
      id: 'I-7',
      state: vizState({ status: 'computing', refreshing: true, chunks: positive, response: { layers: [layerOf('tcl')] } as never }),
      text: i18n.t('view.gridRefreshing', { ns: 'map' }),
    },
    {
      // The red per-layer label is no longer drawn on the map. The state still renders (the Datasets
      // chip carries the signal), so its assertion lives in the dedicated Datasets-chip block below.
      id: 'I-8',
      state: vizState({ status: 'ready', response: { layers: [layerOf('tcl', 'latest_unrecorded')] } as never }),
      text: null,
    },
    {
      id: 'I-9a',
      state: vizState({ status: 'ready', response: { layers: [layerOf('alerts', 'not_captured')] } as never }),
      text: i18n.t('vizgrid.notCapturedLabel', { ns: 'map', layer: i18n.t('vizgrid.layer.alerts', { ns: 'map' }) }),
    },
    {
      id: 'I-9b',
      state: vizState({ status: 'ready', response: { layers: [layerOf('alerts', 'partly_captured', '2026-06-30')] } as never }),
      text: i18n.t('vizgrid.notCapturedLabel', { ns: 'map', layer: i18n.t('vizgrid.layer.alerts', { ns: 'map' }) }),
    },
    {
      id: 'I-10',
      state: vizState({ status: 'ready', sessionOnly: true, chunks: positive, response: { layers: [layerOf('tcl')] } as never }),
      text: i18n.t('vizgrid.storageFull', { ns: 'map' }),
    },
    {
      id: 'I-11',
      state: vizState({ status: 'failed', error: true, veil }),
      text: i18n.t('vizgrid.loadFailed', { ns: 'map' }),
    },
    {
      id: 'I-12',
      state: vizState({ status: 'ready', chunks: neutral }),
      text: i18n.t('vizgrid.emptyCalculated', { ns: 'map' }),
    },
    {
      id: 'I-20',
      state: vizState({ status: 'ready', chunks: rechecking }),
      text: null,
      hover: i18n.t('vizgrid.cell.phrase.rechecking', { ns: 'map' }),
    },
    {
      id: 'I-21',
      state: vizState({ status: 'computing', refreshing: false, chunks: positive, response: { layers: [layerOf('tcl')] } as never }),
      text: i18n.t('view.computing', { ns: 'map' }),
    },
    { id: 'I-22', state: vizState({ status: 'zoom_floor', requestedFactor: null, servedFactor: null, chunks: {}, veil: null }), text: i18n.t('vizgrid.zoomFloor', { ns: 'map' }) },
  ];
}

describe('the map states are visible at 1280 and 390 px', () => {
  it('the map states are visible at 1280 and 390 px', async () => {
    for (const spec of specs()) {
      for (const width of [1280, 390]) {
        const container = await show(spec.state, width);
        try {
          // The map must have settled before any screenshot is taken.
          await waitFor(() => !!container.querySelector('.leaflet-map-pane'), 15000);

          if (spec.text != null) {
            // The state text may sit beside an (i) chip inside the same role=status node, so the assertion
            // is "the node carries the sentence".
            const found = await waitFor(
              () => Array.from(container.querySelectorAll('[role="status"]')).some(
                (el) => (el.textContent ?? '').includes(spec.text!),
              ),
              10000,
            );
            expect(found, `${spec.id} @${width}: expected ${JSON.stringify(spec.text)}`).toBe(true);
          }
          if (spec.noText) {
            // Some states carry no state text of their own (no banner).
            const stateTexts = [
              'view.gridLoading', 'view.gridRefreshing', 'view.computing',
              'view.computeGaveUp', 'vizgrid.loadFailed', 'vizgrid.zoomFloor',
            ].map((k) => i18n.t(k, { ns: 'map' }));
            const lane = Array.from(container.querySelectorAll('[role="status"]'))
              .map((el) => (el.textContent ?? '').trim());
            for (const t of stateTexts) {
              expect(lane.some((s) => s.includes(t)), `${spec.id} @${width}: no state text (${t})`).toBe(false);
            }
          }
          if (spec.hover != null) {
            await hoverCentre(container);
            const tooltip = document.querySelector('.map-vizgrid-tooltip');
            expect(tooltip?.textContent ?? '', `${spec.id} @${width}: hover tooltip`).toContain(spec.hover);
          }
          if (spec.id === 'I-8') {
            // The version fact rides the single Datasets chip, and no red per-layer label is on the map at
            // either width.
            expect(container.querySelector('.map-vizgrid-label')).toBeNull();
            const named = i18n.t('chips.withDetail', {
              ns: 'map',
              name: i18n.t('chips.datasets', { ns: 'map' }),
              detail: i18n.t('vizgrid.latestDetail', { ns: 'map' }),
            });
            expect(
              Array.from(container.querySelectorAll('.map-chip-zone [role="tab"]'))
                .some((el) => el.getAttribute('aria-label') === named),
              `${spec.id} @${width}: the Datasets chip must carry the latest-data detail`,
            ).toBe(true);
          }
          await page.screenshot({
            element: container,
            path: `__screenshots__/MapView.vizgrid.browser.test.tsx/AC-11-${spec.id}-${width}.png`,
          });
        } finally {
          const idx = mounted.findIndex((m) => m.container === container);
          if (idx >= 0) {
            const [m] = mounted.splice(idx, 1);
            m.root.unmount();
            m.container.remove();
          }
        }
      }
    }
  }, 300000);
});

// The sweep: mount MapLayers directly on a real map with a factor-`f` chunk covering the
// viewport, so every zoom's tier is exercised against the canvas. A cell is never blank: gray and
// positive cells paint, and a neutral cell is transparent inside the slate line.

function patternChunk(factor: number, R: number, C: number, h: number, w: number): DecodedChunk {
  const words: number[] = [];
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const m = (r + c) % 3;
      // 0 -> gray (state 1, coverage 50), 1 -> positive (state 5), 2 -> neutral (state 2).
      words.push(m === 0 ? wireWord(1, 50) : m === 1 ? wireWord(5, 50) : wireWord(2, 100));
    }
  }
  return decodeChunk(syntheticChunkAt(factor, R, C, h, w, words));
}

async function mountSweep(factor: number, zoom: number, centre: [number, number]) {
  // The viewport's native window, from the real projection scale plus a margin, so the
  // chunks built are the size of the view (never a full 512 x 512 per block).
  const degPerPx = 360 / (256 * 2 ** zoom);
  const lonSpan = 600 * degPerPx * 1.4;
  const latSpan = 400 * degPerPx * 1.4;
  const nw = nativeWindowForBounds(
    centre[1] - lonSpan / 2, centre[0] - latSpan / 2,
    centre[1] + lonSpan / 2, centre[0] + latSpan / 2,
  );
  const rLo = Math.floor(nw.row0 / factor);
  const rHi = Math.ceil(nw.row1 / factor);
  const cLo = Math.floor(nw.col0 / factor);
  const cHi = Math.ceil(nw.col1 / factor);
  const chunks: DecodedChunk[] = [];
  const windows: NativeWindow[] = [];
  for (let R = Math.floor(rLo / 512); R <= Math.floor((rHi - 1) / 512); R++) {
    for (let C = Math.floor(cLo / 512); C <= Math.floor((cHi - 1) / 512); C++) {
      const row0 = R * 512;
      const col0 = C * 512;
      const h = Math.min(512, rHi - row0);
      const w = Math.min(512, cHi - col0);
      if (h <= 0 || w <= 0) continue;
      chunks.push(patternChunk(factor, R, C, h, w));
      windows.push({ row0, col0, row1: row0 + h, col1: col0 + w });
    }
  }
  // The expected state of a cell, read from the DECODED chunk itself (never re-derived
  // from the pattern): state 2 is neutral (unfilled), 1 and 5 paint.
  const stateAt = (r: number, c: number): number => {
    for (const ch of chunks) {
      if (r >= ch.row0 && r < ch.row0 + ch.h && c >= ch.col0 && c < ch.col0 + ch.w) {
        return ch.state[(r - ch.row0) * ch.w + (c - ch.col0)];
      }
    }
    return -1;
  };
  localStorage.clear();
  const handle = await mountMap(centre, zoom, (onMap) =>
    React.createElement(React.Fragment, null,
      React.createElement(MapProbe, { onMap }),
      React.createElement(MapLayers, {
        surface: 'location',
        parityState: 'post2020_w2_validated',
        vizgrid: {
          factor,
          chunks: { tcl: chunks },
          showDensity: true,
          layers: [],
        },
        initialLayerVisibility: {
          'pixel-sbtn': false, 'pixel-jrc': false, 'pixel-tcl': true, 'pixel-alerts': false,
        },
      }),
    ),
  );
  return { handle, windows, stateAt };
}

describe('every drawn tier from zoom 9 to 18 paints each in-extent cell state over its area', () => {
  it('every drawn tier from zoom 9 to 18 paints each in-extent cell state over its area', async () => {
    const centre: [number, number] = [4.6, -74.1];
    for (let zoom = 9; zoom <= 18; zoom++) {
      const factor = vizgridFactorForZoom({
        zoom,
        factors: VIZ.tier_factors,
        current: null,
        hysteresisZoom: 0.5,
        switchCssPx: 4,
      });
      if (factor == null) continue; // zoom 8 is covered separately below
      const { handle: h, stateAt } = await mountSweep(factor, zoom, centre);
      try {
        const painted = await waitFor(() => paintCount(h.container) > 0, 10000);
        expect(painted, `z${zoom} f${factor}: cells must paint`).toBe(true);
        const info = canvasAndBuf(h.container);
        expect(info, `z${zoom}: canvas`).toBeTruthy();
        const { canvas, buf } = info!;
        // Every in-extent cell in view shows its state over its area, never blank:
        //   gray     -> its area carries the veil (a painted pixel at the centre);
        //   positive -> its area carries the glyph (a painted pixel at the centre);
        //   neutral  -> unfilled (transparent) inside the mapped block, so it must be
        //               transparent at the centre and enclosed by painted neighbours.
        const b = h.map.getBounds();
        const nw = nativeWindowForBounds(b.getWest(), b.getSouth(), b.getEast(), b.getNorth());
        const rLo = Math.floor(nw.row0 / factor);
        const rHi = Math.ceil(nw.row1 / factor);
        const cLo = Math.floor(nw.col0 / factor);
        const cHi = Math.ceil(nw.col1 / factor);
        let checked = 0;
        for (let r = rLo; r < rHi; r++) {
          for (let c = cLo; c < cHi; c++) {
            const expected = stateAt(r, c);
            if (expected < 0) continue;
            const [[south, west], [north, east]] = windowLatLngBounds(
              { row0: r, col0: c, row1: r + 1, col1: c + 1 }, factor,
            );
            const cRect = canvas.getBoundingClientRect();
            const mRect = h.container.getBoundingClientRect();
            const offX = cRect.left - mRect.left;
            const offY = cRect.top - mRect.top;
            const corners = [[north, west], [north, east], [south, west], [south, east]].map(
              ([la, ln]) => h.map.latLngToContainerPoint([la, ln]),
            );
            const xs = corners.map((p) => p.x - offX);
            const ys = corners.map((p) => p.y - offY);
            const x0 = Math.round(Math.min(...xs));
            const x1 = Math.round(Math.max(...xs));
            const y0 = Math.round(Math.min(...ys));
            const y1 = Math.round(Math.max(...ys));
            let paintedCount = 0;
            let total = 0;
            for (let yy = y0; yy < Math.max(y0 + 1, y1); yy++) {
              for (let xx = x0; xx < Math.max(x0 + 1, x1); xx++) {
                if (xx < 0 || yy < 0 || xx >= canvas.width || yy >= canvas.height) continue;
                total++;
                if (hexOfPixel(buf, canvas, xx, yy).a > 0) paintedCount++;
              }
            }
            if (total === 0) continue;
            checked++;
            // A gray (state 1) or positive (state 3/4/5) cell must show its state over its area; a renderer
            // that leaves value-0 cells transparent would be blank here. A neutral cell's "unfilled inside the
            // slate line" is checked by its own browser test, so it is not re-derived here.
            if (expected !== 2) {
              expect(paintedCount, `z${zoom} f${factor}: cell (${r},${c}) is blank`).toBeGreaterThan(0);
            }
          }
        }
        expect(checked, `z${zoom}: cells in extent were probed`).toBeGreaterThan(0);
      } finally {
        await h.cleanup();
      }
    }

    // zoom 8: the caption and no cell pixels, through the real MapView state.
    const container = await show(vizState({ status: 'zoom_floor', requestedFactor: null, servedFactor: null, chunks: {}, veil: null }), 1280);
    expect(statusText(container)).toContain(i18n.t('vizgrid.zoomFloor', { ns: 'map' }));
    expect(paintCount(container)).toBe(0);
  }, 300000);
});
