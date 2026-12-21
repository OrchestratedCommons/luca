// SPDX-License-Identifier: Apache-2.0

import { createRoot, type Root } from 'react-dom/client';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import MapView from './MapView';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta, AlertsRow, Post2020Row } from '../types/results';
import { nativeWindowForBounds } from '../lib/renderBands';
import { decodeChunk, type DecodedChunk, type VizCellsLayer } from '../lib/vizgridWire';
import { GRID_LAYER_IDS, type GridLayerId } from '../lib/layerRegistry';
import { syntheticChunk, syntheticLayer, wireWord } from '../test/vizgridCellsFixture';
import { waitFor } from '../lib/compositeGrid.browserTestHelpers';
import type { VizgridMapState } from '../hooks/useVizgridMap';

export const stateOverride = { value: null as VizgridMapState | null };

export const VIZ = { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 };
export const META_ON: AppMeta = {
  loss_years: [2018],
  driver_keys: [],
  driver_labels: {},
  none_floor_ha: 0.09,
  mixed_threshold: 0.05,
  show_eudr_badge: false,
  units: {},
  viz: VIZ,
};

export const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[
    [-74.11, 4.59], [-74.09, 4.59], [-74.09, 4.61], [-74.11, 4.61], [-74.11, 4.59],
  ]],
};
export const LOCATION_BOUNDS: [number, number, number, number] = [-74.11, 4.59, -74.09, 4.61];
export const LOCATION = {
  location_id: 42, name: 'Parcel 42', load_order: 1, status: 'ok', error: null,
  centroid_lat: 4.6, centroid_lon: -74.1, total_area_ha: 10, sbtn_area_ha: 5, jrc_area_ha: 5,
  sbtn_loss_ha: 1, jrc_loss_ha: 0, sbtn_loss_by_year: {}, jrc_loss_by_year: {},
  driver_perm_agric_ha: 0, driver_hard_commod_ha: 0, driver_logging_ha: 0, driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0, driver_other_nat_ha: 0, dominant_driver: 'None', dominant_share: null,
  is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false,
} as unknown as Post2020Row & AlertsRow;

/**
 * A decoded fR chunk covering the map centre (every cell the same state), so the hover at the
 * map centre reads a covered cell. It is deliberately small (60 x 60 fR cells): the browser lane
 * must stay fast enough to take 32 screenshots.
 */
export function bigChunk(factor: number, state: number, coverage = 100, highest = false): DecodedChunk {
  const nw = nativeWindowForBounds(
    LOCATION_BOUNDS[0], LOCATION_BOUNDS[1], LOCATION_BOUNDS[2], LOCATION_BOUNDS[3],
  );
  const rc = Math.floor(nw.row0 / factor);
  const cc = Math.floor(nw.col0 / factor);
  const row0 = rc - 10;
  const col0 = cc - 10;
  const R = Math.floor(row0 / 512);
  const C = Math.floor(col0 / 512);
  const h = Math.min(60, (R + 1) * 512 - row0);
  const w = Math.min(60, (C + 1) * 512 - col0);
  const words = Array.from({ length: h * w }, () => wireWord(state, coverage, highest));
  return decodeChunk(syntheticChunk({ factor, R, C, row0, col0, h, w, words }));
}

export function layerOf(id: GridLayerId, disclosure: VizCellsLayer['disclosure'] = 'pinned', versionDate: string | null = null): VizCellsLayer {
  return syntheticLayer({ id, disclosure, version_date: versionDate, chunks: [] });
}

export function layerChunksFor(state: number, coverage: number, highest = false): Partial<Record<GridLayerId, DecodedChunk[]>> {
  // One chunk shared by every layer: the composite is then the same state on every visible layer,
  // so the drawn state is the state asked for.
  const ch = bigChunk(8, state, coverage, highest);
  const out: Partial<Record<GridLayerId, DecodedChunk[]>> = {};
  for (const id of GRID_LAYER_IDS) out[id] = [ch];
  return out;
}

export function vizState(overrides: Partial<VizgridMapState> = {}): VizgridMapState {
  return {
    status: 'ready',
    requestedFactor: 8,
    servedFactor: 8,
    // The zoom the drawn response was served for, stamped beside the factor.
    servedZoom: 12,
    servedMode: 'max',
    nativeFactor: 1,
    merged: false,
    forcedReason: null,
    response: null,
    chunks: {},
    veil: null,
    sessionOnly: false,
    error: false,
    refreshing: false,
    responseLocationId: 42,
    readiness: null,
    ...overrides,
  };
}

export function mountMapView(width: number): { container: HTMLElement; root: Root } {
  const container = document.createElement('div');
  container.style.width = `${width}px`;
  container.style.height = '640px';
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  document.body.appendChild(container);
  const root = createRoot(container);
  root.render(
    <MetaValueProvider value={META_ON}>
      <MapView listId="list-1" location={LOCATION} isOpen onClose={() => {}} lossYears={[2021]} />
    </MetaValueProvider>,
  );
  return { container, root };
}

export const mounted: Array<{ container: HTMLElement; root: Root }> = [];

/** Mount MapView with a fixed state, wait for the map to settle, return the container. */
export async function show(state: VizgridMapState, width: number): Promise<HTMLElement> {
  stateOverride.value = state;
  const m = mountMapView(width);
  mounted.push(m);
  const ok = await waitFor(() => !!m.container.querySelector('.leaflet-map-pane'), 15000);
  if (!ok) throw new Error('MapView did not settle (no .leaflet-map-pane)');
  return m.container;
}

export function statusText(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[role="status"]')).map(
    (el) => (el.textContent ?? '').trim(),
  );
}

export async function hoverCentre(container: HTMLElement): Promise<void> {
  const mapEl = container.querySelector('.leaflet-container') as HTMLElement | null;
  if (!mapEl) throw new Error('no .leaflet-container');
  const r = mapEl.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  mapEl.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
  const shown = await waitFor(() => !!document.querySelector('.map-vizgrid-tooltip'), 5000);
  if (!shown) throw new Error('hover tooltip did not appear (.map-vizgrid-tooltip)');
}

export function hexOfPixel(buf: Uint8ClampedArray, canvas: HTMLCanvasElement, x: number, y: number): { r: number; g: number; b: number; a: number } {
  const i = (y * canvas.width + x) * 4;
  return { r: buf[i], g: buf[i + 1], b: buf[i + 2], a: buf[i + 3] };
}

export function canvasAndBuf(container: HTMLElement): { canvas: HTMLCanvasElement; buf: Uint8ClampedArray } | null {
  const canvas = container.querySelector('.leaflet-luc-composite-grid-pane canvas') as HTMLCanvasElement | null;
  if (!canvas) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, buf: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
}
