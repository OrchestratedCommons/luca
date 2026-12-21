// SPDX-License-Identifier: Apache-2.0

// The drawer map's below-box slot, measured on the real LocationDetailDrawer with real layout and hit-tests.
// The Live zoom panel opens in the SAME below-box slot the sheets use. Over the 320px map, its readout plus
// the Overview notice would cover the zoom rail, so the panel must sit outside the map box.
// One Escape closes the open sheet and leaves the drawer mounted. This is a pin of current behaviour: the
// drawer has no Escape handler, and this is what would notice one being added.
// The mount helper mirrors AnalysisLayersToggle.layout.browser.test.tsx; the two harnesses could be merged.

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../../node_modules/leaflet/dist/leaflet.css';
import LocationDetailDrawer from '../components/LocationDetailDrawer';
import { getLocationDetail } from '../api/endpoints';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getExportPermission: vi.fn(async () => ({ export_permission: true })),
    getLocationExportUrl: vi.fn(() => ''),
    downloadCsv: vi.fn(() => Promise.resolve()),
    updateLocation: vi.fn(async (_id: unknown, _loc: unknown, body: Record<string, unknown>) => body),
    exportErrorMessage: vi.fn(() => 'export error'),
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

const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[
    [-74.11, 4.59], [-74.09, 4.59], [-74.09, 4.61], [-74.11, 4.61], [-74.11, 4.59],
  ]],
};


const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn: () => boolean, timeout = 15000, interval = 100): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

function completeDetail(id: number) {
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

function center(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function clickAt(el: Element): Element | null {
  const { x, y } = center(el);
  const hit = document.elementFromPoint(x, y);
  if (hit) hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
  return hit;
}

async function mountDrawer(width: number): Promise<{ container: HTMLElement; reactRoot: Root; cleanup: () => void }> {
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => completeDetail(loc) as never);
  const container = document.createElement('div');
  Object.assign(container.style, { width: `${width}px`, height: '1200px', position: 'fixed', left: '0', top: '0', overflow: 'auto' });
  document.body.appendChild(container);
  const reactRoot = createRoot(container);
  reactRoot.render(
    React.createElement(I18nextProvider, { i18n },
      React.createElement(LocationDetailDrawer, {
        listId: 'list-1', locationId: 42, isOpen: true, onClose: () => {}, analyses: ['alerts'],
      } as never),
    ),
  );
  const ok = await waitFor(() =>
    !!container.querySelector('.location-boundary-map .map-chip-zone--bl .zarr-master-chip') &&
    !!container.querySelector('.location-boundary-map .map-live-zoom-chip') &&
    !!container.querySelector('.leaflet-map-pane'),
  );
  if (!ok) {
    reactRoot.unmount();
    container.remove();
    throw new Error(`drawer did not settle at width ${width}`);
  }
  await wait(300);
  return { container, reactRoot, cleanup: () => { reactRoot.unmount(); container.remove(); } };
}

describe("the drawer's Live zoom panel opens below the map box, in the sheet slot", () => {
  for (const width of [390, 1440]) {
    it(`at ${width}px the panel is below the 320px box, outside it, and every rail button is still the element hit at its centre`, async () => {
      const h = await mountDrawer(width);
      try {
        const chip = h.container.querySelector('.location-boundary-map .map-live-zoom-chip') as HTMLElement;
        expect(chip.contains(clickAt(chip)), 'the Live zoom chip itself must be hit').toBe(true);
        expect(await waitFor(() => !!h.container.querySelector('.map-live-zoom-panel')), 'the chip opens its panel').toBe(true);
        const panel = h.container.querySelector('.map-live-zoom-panel') as HTMLElement;
        const box = h.container.querySelector('.location-boundary-map')!.getBoundingClientRect();
        expect(panel.closest('.location-boundary-map'), 'the panel is not inside the map box').toBeNull();
        expect(panel.closest('.location-map-sheet-slot'), 'the panel is in the slot the sheets use').toBeTruthy();
        const top = panel.getBoundingClientRect().top;
        expect(top >= box.bottom - 0.5, `panel top ${top} must be at or below the box bottom ${box.bottom}`).toBe(true);
        expect(chip.getAttribute('aria-expanded')).toBe('true');
        const rail = Array.from(h.container.querySelectorAll<HTMLElement>('.location-boundary-map .map-rail button'));
        expect(rail.length, 'the rail must exist or this proves nothing').toBeGreaterThan(0);
        for (const b of rail) {
          const { x, y } = center(b);
          const hit = document.elementFromPoint(x, y);
          expect(!!hit && b.contains(hit), `rail button ${b.getAttribute('aria-label')} must be hit at its centre`).toBe(true);
        }
        expect(chip.contains(clickAt(chip))).toBe(true);
        expect(await waitFor(() => !h.container.querySelector('.map-live-zoom-panel')), 'a second tap closes the panel').toBe(true);
      } finally {
        h.cleanup();
      }
    }, 40000);
  }
});

describe('one Escape closes the open sheet and leaves the drawer mounted', () => {
  it('Escape dispatched on document closes the Layers sheet; the drawer map and its chips stay', async () => {
    const h = await mountDrawer(800);
    try {
      const layers = Array.from(h.container.querySelectorAll<HTMLElement>('.location-boundary-map [role="tab"]'))
        .find((el) => (el.textContent ?? '').trim() === i18n.t('chips.layers', { ns: 'map' }));
      expect(layers, 'the Layers chip').toBeTruthy();
      expect(layers!.contains(clickAt(layers!))).toBe(true);
      expect(await waitFor(() => !!h.container.querySelector('.sheet-host')), 'the sheet opens').toBe(true);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(await waitFor(() => !h.container.querySelector('.sheet-host')), 'Escape closes the sheet').toBe(true);
      await wait(200);
      expect(h.container.querySelector('.location-boundary-map .map-chip-zone--bl .zarr-master-chip'),
        'the same Escape left the drawer and its map mounted').toBeTruthy();
    } finally {
      h.cleanup();
    }
  }, 40000);
});
