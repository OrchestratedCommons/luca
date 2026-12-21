// SPDX-License-Identifier: Apache-2.0

import { expect, vi } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../../node_modules/leaflet/dist/leaflet.css';
import LocationDetailDrawer from './LocationDetailDrawer';
import { captureReportPanels } from '../lib/pdfCapture';
import { getLocationDetail } from '../api/endpoints';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { type CaptureContractReport, type ClauseReport } from '../lib/captureContract';
import { setLayerColor, setShowDensity } from '../lib/prefs';
import type { PdfCaptureResult } from '../lib/pdfCapture';
import type { VizgridMapState } from '../hooks/useVizgridMap';
import { decodeChunk, type VizWireChunk } from '../lib/vizgridWire';
import { cellWindowForBounds } from '../lib/renderBands';
import { syntheticChunkAt, syntheticLayer, wireWord } from '../test/vizgridCellsFixture';

// The viz-grid state is staged, not left to the network. `useVizgridMap` is always on, so
// `mountDrawer` would otherwise reach the real cells/ensure routes and the composite colour would
// never paint. The staged state below paints the composite through the real paint path (the
// decoded chunk goes to `MapLayers.vizgridPaint`), so the capture subject is the shipped one. The
// override is the same module-boundary seam `mapChipLayout.browser.test.tsx` uses.
export const stateOverride = { value: null as VizgridMapState | null };

/**
 * The hue the captured zarr colour is anchored to: pure red, so the exact-colour comparison is
 * exact.
 */
export const ZARR_HUE = '#ff0000';
export const F_ZARR = 8;

/** A coarse cell window covering the fixture polygon at `F_ZARR`, every cell a positive jrc word. */
export function zarrChunk(): VizWireChunk {
  const win = cellWindowForBounds(
    [GEOMETRY.coordinates[0][0][0], GEOMETRY.coordinates[0][0][1], GEOMETRY.coordinates[0][2][0], GEOMETRY.coordinates[0][2][1]],
    F_ZARR,
  );
  const R = Math.floor(win.row0 / 512);
  const C = Math.floor(win.col0 / 512);
  const h = win.row1 - R * 512;
  const w = win.col1 - C * 512;
  const words = Array.from({ length: h * w }, () => wireWord(5, 100));
  return syntheticChunkAt(F_ZARR, R, C, h, w, words);
}

/**
 * The staged state: a served f8 response whose positive jrc cells fill the visible window, plus an
 * answered whole-B readiness read so the drawer's export gate is DOWNSAMPLED (a ready state).
 */
export function vizState(): VizgridMapState {
  const chunk = zarrChunk();
  return {
    status: 'ready',
    requestedFactor: F_ZARR,
    servedFactor: F_ZARR,
    servedZoom: 13,
    servedMode: 'max',
    nativeFactor: 1,
    merged: false,
    forcedReason: null,
    response: { state: 'served', served_factor: F_ZARR, layers: [syntheticLayer({ id: 'jrc', chunks: [chunk] })] } as never,
    chunks: { jrc: [decodeChunk(chunk)] },
    veil: null,
    sessionOnly: false,
    error: false,
    refreshing: false,
    responseLocationId: 42,
    readiness: {
      locationId: 42,
      factor: F_ZARR,
      window: { row0: chunk.row0, col0: chunk.col0, row1: chunk.row0 + chunk.h, col1: chunk.col0 + chunk.w },
      outcome: 'answered',
      layers: [syntheticLayer({ id: 'jrc', chunks: [] })],
      chunks: { jrc: [decodeChunk(chunk)] },
    },
  };
}

/** A real polygon (deg) near Bogotá — tight-fittable, non-degenerate. */
export const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[
    [-74.11, 4.59], [-74.09, 4.59], [-74.09, 4.61], [-74.11, 4.61], [-74.11, 4.59],
  ]],
};

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn: () => boolean, timeout = 15000, interval = 100): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

/**
 * Count of pixels with exact rgb: the colour-equality probe (predicates cannot distinguish
 * rgb(255,0,0) from rgb(254,0,0); exact equality can).
 */
export function exactRgbCount(canvas: HTMLCanvasElement | null, [r, g, b]: [number, number, number]): number {
  if (!canvas) return 0;
  const ctx = canvas.getContext('2d');
  if (!ctx) return 0;
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  } catch {
    return 0;
  }
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] === r && data[i + 1] === g && data[i + 2] === b) n++;
  }
  return n;
}

/**
 * Dominant exact rgb among all pixels in the map's canvases satisfying `pred`: the live in-app
 * colour reader. Returns the mode (the flat interior colour the user sees), never an antialiased
 * edge pixel. Returns null when the population is absent.
 */
export function dominantMatchingRgbInMap(
  container: HTMLElement,
  pred: (r: number, g: number, b: number) => boolean,
): [number, number, number] | null {
  const counts = new Map<string, [number, [number, number, number]]>();
  for (const el of Array.from(container.querySelectorAll('canvas'))) {
    const c = el as HTMLCanvasElement;
    const ctx = c.getContext('2d');
    if (!ctx) continue;
    let data: Uint8ClampedArray;
    try {
      data = ctx.getImageData(0, 0, c.width, c.height).data;
    } catch {
      continue;
    }
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (!pred(r, g, b)) continue;
      const key = `${r},${g},${b}`;
      const prev = counts.get(key);
      if (prev) prev[0] += 1;
      else counts.set(key, [1, [r, g, b]]);
    }
  }
  let best: [number, [number, number, number]] | null = null;
  for (const entry of counts.values()) {
    if (!best || entry[0] > best[0]) best = entry;
  }
  return best ? best[1] : null;
}

export function firstMatchingRgbInCanvasOnly(
  canvas: HTMLCanvasElement | null,
  pred: (r: number, g: number, b: number) => boolean,
): [number, number, number] | null {
  if (!canvas) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  } catch {
    return null;
  }
  for (let i = 0; i < data.length; i += 4) {
    if (pred(data[i], data[i + 1], data[i + 2])) return [data[i], data[i + 1], data[i + 2]];
  }
  return null;
}

export function pixelsEqual(a: HTMLCanvasElement, b: HTMLCanvasElement): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  const da = a.getContext('2d')!.getImageData(0, 0, a.width, a.height).data;
  const db = b.getContext('2d')!.getImageData(0, 0, b.width, b.height).data;
  for (let i = 0; i < da.length; i++) {
    if (da[i] !== db[i]) return false;
  }
  return true;
}

/**
 * Structural skeleton: tag + className per element, recursively (leaflet's per-instance inline
 * transforms are excluded).
 */
export function tagSkeleton(el: Element): string {
  const cls = typeof el.className === 'string' && el.className ? `.${el.className.split(' ').filter(Boolean).join('.')}` : '';
  const children = Array.from(el.children).map(tagSkeleton).join(',');
  return `${el.tagName}${cls}[${children}]`;
}

export function failingClause(report: CaptureContractReport, clause: ClauseReport['clause'], limb: ClauseReport['limb']): ClauseReport | undefined {
  return report.clauses.find((c) => c.clause === clause && c.limb === limb && c.ok === false);
}

/**
 * Baseline-then-await for the spy: each click-test must read its own call, never a stale call
 * from an earlier test in this file (vitest does not auto-clear module mocks between tests).
 * Records the current call count before the click, waits for it to advance, then returns that
 * call's arg0 and resolved result.
 */
export async function clickAndCapture(
  container: HTMLElement,
): Promise<{ arg0: HTMLElement | null; result: PdfCaptureResult | null }> {
  const spy = vi.mocked(captureReportPanels);
  const before = spy.mock.calls.length;
  const btn = container.querySelector('[data-testid="pdf-report-button"]') as HTMLButtonElement | null;
  expect(btn, 'the real drawer must render the real PDF button').not.toBeNull();
  btn!.click();
  await waitFor(() => spy.mock.calls.length > before);
  const callIdx = spy.mock.calls.length - 1;
  const arg0 = spy.mock.calls[callIdx][0] as HTMLElement | null;
  const entry = spy.mock.results[callIdx];
  const value: PdfCaptureResult | null =
    entry && entry.type === 'return' ? await (entry.value as Promise<PdfCaptureResult | null>) : null;
  return { arg0, result: value };
}

// Drawer mount helpers.

export function completeDetail(id: number) {
  return {
    location_id: id,
    name: `Parcel ${id}`,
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
  };
}

export function renderDrawer(reactRoot: Root, listId: string, locationId: number) {
  reactRoot.render(
    React.createElement(I18nextProvider, { i18n },
      React.createElement(LocationDetailDrawer, {
        listId,
        locationId,
        isOpen: true,
        onClose: () => {},
        analyses: ['post2020', 'alerts'],
        lossYears: [2021, 2022],
      } as never),
    ),
  );
}

export function mountDrawerRoot() {
  const container = document.createElement('div');
  container.style.width = '700px';
  container.style.height = '1200px';
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  container.style.overflow = 'auto';
  document.body.appendChild(container);
  const reactRoot = createRoot(container);
  return {
    container,
    reactRoot,
    cleanup: () => {
      reactRoot.unmount();
      container.remove();
    },
  };
}

/**
 * Mount the real drawer with geometry + fixture and wait until the composite pane paints its
 * colour in the live DOM (positive control: the grid landed and rendered).
 */
export async function mountDrawer(): Promise<{
  container: HTMLElement;
  root: HTMLElement;
  scope: HTMLElement;
  cleanup: () => void;
}> {
  // Stage the viz-grid state and the one layer colour the composite paints with, before the mount.
  // `setShowDensity(false)` makes a positive cell a full cell fill (not a glyph square), so the red
  // area the wait looks for is the shipped fill rather than a 2px mark.
  stateOverride.value = vizState();
  setLayerColor('pixel-jrc', ZARR_HUE);
  setShowDensity(false);
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => completeDetail(loc) as never);
  const h = mountDrawerRoot();
  renderDrawer(h.reactRoot, 'list-1', 42);
  const painted = await waitFor(() => {
    const pane = h.container.querySelector('.leaflet-luc-composite-grid-pane');
    const c = pane ? pane.querySelector('canvas') : null;
    return !!(c && firstMatchingRgbInCanvasOnly(c as HTMLCanvasElement, (r, g, b) => r > 200 && g < 100 && b < 100));
  });
  if (!painted) {
    h.cleanup();
    throw new Error('mountDrawer: the composite colour never painted in the live DOM');
  }
  const root = h.container.querySelector('.map-container') as HTMLElement | null;
  const scope = h.container.querySelector('.location-boundary-map') as HTMLElement | null;
  if (!root || !scope) {
    h.cleanup();
    throw new Error('mountDrawer: capture root or scope missing');
  }
  return { container: h.container, root, scope, cleanup: h.cleanup };
}

