// SPDX-License-Identifier: Apache-2.0
//
// The per-location map dialog's header shows the row's Location Name (and its order number when the list has one) for
// every location opened from the table. "Shows" is a rendered property: the h2 stays in the DOM as the dialog's
// accessible name whatever CSS does to its pixels, so only this lane (real Chromium, css:true) can tell a visible
// title from a clipped one.
//
// The real MapView is mounted on the location surface (same mount as mapRailZone.layout.browser.test.tsx), with a
// saved map-key configuration in the registry.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import '../../node_modules/leaflet/dist/leaflet.css';
import MapView from './MapView';
import i18n from '../lib/i18n';
import { getLocationDetail, getLocationPreflight } from '../api/endpoints';
import { addSavedMapKeyTemplateForTest, installMemoryConfigurationFolder } from '../test/mapConfigurationServer';
import { MAP_KEY_TEMPLATE_KIND } from '../lib/mapKeyTemplate';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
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
const SETTLED_SNAPSHOT = { started: 5, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null };
vi.mock('../hooks/useTileEpoch', () => ({
  useTileEpoch: (key: string | null) =>
    key == null ? null : { handlers: { tileloadstart: vi.fn(), tileload: vi.fn(), tileerror: vi.fn(), load: vi.fn() }, reader: { snapshot: () => SETTLED_SNAPSHOT }, snapshot: () => SETTLED_SNAPSHOT },
}));

const GEOMETRY = { type: 'Polygon', coordinates: [[[-74.11, 4.59], [-74.09, 4.59], [-74.09, 4.61], [-74.11, 4.61], [-74.11, 4.59]]] };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 15000, interval = 100): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

function completeDetail(id: number, name: string) {
  return {
    location_id: id, name, total_area_ha: 100, centroid_lat: null, centroid_lon: null,
    post2020_wire_state: 'Complete', alerts_wire_state: 'Complete', loss_by_year_sbtn: { 2021: 1.25 }, loss_by_year_jrc: { 2021: 2.5 },
    drivers: {}, alert_area_ha: null, sbtn_alert_area_ha: null, jrc_alert_area_ha: null, window_start: null, window_end: null,
    dominant_driver: null, is_tie: false, geometry_geojson: GEOMETRY,
  };
}

// load_order + 1 differs from location_id in both rows, so a header that rendered the id would fail the order check
const ROWS = [
  { location_id: 161, name: '243', load_order: 42 },
  { location_id: 90, name: '18', load_order: 6 },
];

function locationRow(row: { location_id: number; name: string; load_order: number }) {
  return {
    ...row, status: 'ok', error: null, centroid_lat: 4.6, centroid_lon: -74.1, total_area_ha: 10, sbtn_area_ha: 5, jrc_area_ha: 5,
    sbtn_loss_ha: 1, jrc_loss_ha: 0, sbtn_loss_by_year: {}, jrc_loss_by_year: {}, driver_perm_agric_ha: 0, driver_hard_commod_ha: 0,
    driver_shift_cult_ha: 0, driver_logging_ha: 0, driver_wildfire_ha: 0, driver_settle_infra_ha: 0, driver_other_nat_ha: 0,
    dominant_driver: 'None', dominant_share: null, is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false,
  };
}

/** Visible to a sighted user: laid out with real area. A clip-hidden node measures ~1px; display:none measures 0. */
function isVisible(el: Element | null): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1;
}

async function mountAt(width: number, row: { location_id: number; name: string; load_order: number }) {
  vi.mocked(getLocationPreflight).mockResolvedValue({ est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4 } as never);
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => completeDetail(loc, row.name) as never);
  // the WINDOW is the width under test: media queries and the chip-mode observer read the viewport, not a host div
  await page.viewport(width, 800);
  const container = document.createElement('div');
  container.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:800px;`;
  document.body.appendChild(container);
  const reactRoot = createRoot(container);
  reactRoot.render(React.createElement(MapView, { listId: 'list-1', location: locationRow(row), isOpen: true, onClose: () => {} } as never));
  const ok = await waitFor(() => !!container.querySelector('#map-view-title') && container.querySelectorAll('.map-chip-zone--tl [role="tab"]').length >= 1);
  if (!ok) {
    reactRoot.unmount();
    container.remove();
    throw new Error('MapView did not settle (no title or no TL chips)');
  }
  // let the chip-mode observer publish its attribute (the strip-era CSS keyed on it)
  await wait(300);
  return { container, cleanup: () => { reactRoot.unmount(); container.remove(); } };
}

beforeEach(() => {
  localStorage.clear();
  installMemoryConfigurationFolder();
  // a saved configuration exists (mapkey_0005.mpky)
  addSavedMapKeyTemplateForTest({
    name: 'mapkey_0005.mpky',
    payload: { kind: MAP_KEY_TEMPLATE_KIND, version: 1, visible: {}, opacity: {}, color: {}, showPixelBoundaries: false } as never,
  });
});

describe('the location dialog header shows the Location Name and its order number, visibly, at every width', () => {
  for (const width of [1280, 390]) {
    for (const row of ROWS) {
      it(`at ${width} px the header names "${row.name}" with order ${row.load_order + 1}`, async () => {
        const h = await mountAt(width, row);
        try {
          const h2 = h.container.querySelector('#map-view-title');
          expect(h2, 'the header h2 exists').not.toBeNull();
          expect(h2!.textContent, 'the name is in the header').toContain(row.name);
          expect(h2!.textContent, 'the order number is in the header').toContain(String(row.load_order + 1));
          expect(h2!.textContent).toContain(i18n.t('table.order', { ns: 'common' }));
          expect(isVisible(h2), `the header title is laid out with real area at ${width} (rect ${JSON.stringify(h2!.getBoundingClientRect())})`).toBe(true);
          // negative control: the header is the ONE visible place that shows the name. Every visible element whose OWN text
          // (its text nodes, not its descendants') carries the name as a whole TOKEN (split on whitespace and
          // punctuation, so a year or a coordinate that merely contains the digits is not a match) is enumerated;
          // the h2 must be among them (so the control can fail) and nothing outside the header may be.
          const ownText = (el: Element) => Array.from(el.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('');
          const carriesName = (el: Element) => ownText(el).split(/[\s\p{P}]+/u).includes(row.name);
          const carriers = Array.from(h.container.querySelectorAll('*')).filter((el) => carriesName(el) && isVisible(el));
          expect(carriers, 'the header h2 is a visible carrier of the name').toContain(h2);
          const others = carriers.filter((el) => el !== h2 && !h2!.contains(el));
          expect(others.map((el) => `${el.tagName.toLowerCase()}.${el.className}`), 'no second visible carrier of the name outside the header').toEqual([]);
        } finally {
          h.cleanup();
        }
      }, 40000);
    }
  }
});
