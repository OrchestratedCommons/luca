// SPDX-License-Identifier: Apache-2.0
//
// The Hard clear confirmation is TOPMOST over the Location Map modal: the modal title, close X
// and header divider must not paint over it. Real MapView in headless Chromium; `elementFromPoint` at the centre of
// the dialog heading, Cancel and confirm each returns that element (or a descendant), at 390 and 1280 px.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/MapView.css';
import '../styles/Settings.css';
import MapView from './MapView';
import '../lib/i18n';
import { getLocationDetail, getLocationPreflight, getVizClearOverlap } from '../api/endpoints';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
    getVizClearOverlap: vi.fn(),
    getPolygonsOverlay: vi.fn(async () => ({ features: [] })),
    getExportPermission: vi.fn(async () => ({ export_permission: true })),
  };
});
vi.mock('../lib/googleMaps', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/googleMaps')>();
  return {
    ...actual,
    fetchMapsLoaderConfig: vi.fn(async () => ({ providers: [], satellite: { configured: false, tile_url: null, attribution: null } })),
  };
});
const SETTLED = { started: 5, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null };
vi.mock('../hooks/useTileEpoch', () => ({
  useTileEpoch: (key: string | null) =>
    key == null ? null : { handlers: { tileloadstart: vi.fn(), tileload: vi.fn(), tileerror: vi.fn(), load: vi.fn() }, reader: { snapshot: () => SETTLED }, snapshot: () => SETTLED },
}));

const GEOMETRY = { type: 'Polygon', coordinates: [[[67.39, 48.09], [67.41, 48.09], [67.41, 48.11], [67.39, 48.11], [67.39, 48.09]]] };
const ROW = { location_id: 161, name: '243', load_order: 42 };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 15000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(100);
  }
  return fn();
}

const locationRow = () => ({
  ...ROW, status: 'ok', error: null, centroid_lat: 48.1, centroid_lon: 67.4, total_area_ha: 10, sbtn_area_ha: 5, jrc_area_ha: 5,
  sbtn_loss_ha: 1, jrc_loss_ha: 0, sbtn_loss_by_year: {}, jrc_loss_by_year: {}, driver_perm_agric_ha: 0, driver_hard_commod_ha: 0,
  driver_shift_cult_ha: 0, driver_logging_ha: 0, driver_wildfire_ha: 0, driver_settle_infra_ha: 0, driver_other_nat_ha: 0,
  dominant_driver: 'None', dominant_share: null, is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false,
});

function topmostAtCentre(el: Element | null, what: string): void {
  expect(el, `${what} exists`).not.toBeNull();
  const r = el!.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  expect(hit && el!.contains(hit), `${what} is topmost at its centre (hit: ${hit?.outerHTML.slice(0, 140)})`).toBe(true);
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(getLocationPreflight).mockResolvedValue({ est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4 } as never);
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => ({
    location_id: loc, name: ROW.name, total_area_ha: 100, centroid_lat: null, centroid_lon: null,
    post2020_wire_state: 'Complete', alerts_wire_state: 'Complete', loss_by_year_sbtn: { 2021: 1.25 }, loss_by_year_jrc: { 2021: 2.5 },
    drivers: {}, alert_area_ha: null, sbtn_alert_area_ha: null, jrc_alert_area_ha: null, window_start: null, window_end: null,
    dominant_driver: null, is_tie: false, geometry_geojson: GEOMETRY,
  }) as never);
  vi.mocked(getVizClearOverlap).mockResolvedValue({ lists: [{ list_id: 'list-y', name: 'Q3 sites' }] } as never);
});

describe('Hard clear dialog is topmost over the Location Map modal', () => {
  for (const width of [390, 1280]) {
    it(`at ${width} px`, async () => {
      await page.viewport(width, 844);
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      root.render(React.createElement(MapView, { listId: 'list-1', location: locationRow(), isOpen: true, onClose: () => {} } as never));
      try {
        expect(await waitFor(() => !!container.querySelector('#map-view-title'))).toBe(true);
        await wait(500);
        const clearChip = await (async () => {
          await waitFor(() => Array.from(document.querySelectorAll('[role="tab"]')).some((t) => /clear/i.test(t.textContent ?? '')));
          return Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find((t) => /clear/i.test(t.textContent ?? ''));
        })();
        expect(clearChip, 'the Clear chip').toBeTruthy();
        clearChip!.click();
        expect(await waitFor(() => !!document.querySelector('[data-testid="mapview-vizgrid-clear-hard"]'))).toBe(true);
        document.querySelector<HTMLElement>('[data-testid="mapview-vizgrid-clear-hard"]')!.click();
        expect(await waitFor(() => !!document.querySelector('[data-testid="mapview-vizgrid-hard-dialog"]'))).toBe(true);
        await wait(200);
        topmostAtCentre(document.querySelector('[data-testid="mapview-vizgrid-hard-dialog-heading"]'), 'heading');
        topmostAtCentre(document.querySelector('[data-testid="mapview-vizgrid-hard-dialog-cancel"]'), 'Cancel');
        topmostAtCentre(document.querySelector('[data-testid="mapview-vizgrid-hard-dialog-confirm"]'), 'Hard clear confirm');
      } finally {
        root.unmount();
        container.remove();
      }
    }, 60000);
  }
});
