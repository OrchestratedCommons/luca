// SPDX-License-Identifier: Apache-2.0

// Rendered-layout acceptance lane (real Chromium).
//
// The drawer's map is a chip surface: the Analysis-layers checkbox and the floating Map key are
// not part of it. The layout checks hold the drawer map's chip block to real
// getBoundingClientRect() geometry and real document.elementFromPoint() hit-tests on the
// mounted, laid-out tree:
//
// - At every supported width, every chip is non-degenerate and inside the map box, no chip sits
//   on another, the Live zoom chip is present, and the Analysis layers chip is the element hit
//   at its own centre. Negative control: with the token host removed the zone tokens stop
//   resolving, and the same overlap census reports a collision, so the census can fire and the
//   token host is load-bearing.
// - The chips operate from real-coordinate clicks: Analysis layers veils and unveils the map;
//   Layers opens the sheet with the layer rows below the map box, outside the capture root;
//   Escape closes it.
// - The surface="list" MapLayers mount with no keySheet resolves var(--luc-analysis-lane, 0px)
//   to .map-key top 8px.

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../../node_modules/leaflet/dist/leaflet.css';
import LocationDetailDrawer from '../components/LocationDetailDrawer';
import MapLayers from '../components/MapLayers';
import { MapContainer, TileLayer } from '../lib/rleaflet';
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

/** A real polygon (deg) near Bogotá — tight-fittable, non-degenerate. */
const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[
    [-74.11, 4.59], [-74.09, 4.59], [-74.09, 4.61], [-74.11, 4.61], [-74.11, 4.59],
  ]],
};

/** A real grid payload (keeps the drawer's grid effect happy and mounts the pane). */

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
  // Real-coordinate dispatch: hit-test THEN dispatch a bubbling click at the point, so a
  // control that is not actually the topmost element at that point can never be clicked.
  const hit = document.elementFromPoint(x, y);
  if (hit) {
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
  }
  return hit;
}

/** Mount the real LocationDetailDrawer in a fixed container of the given width; wait for the chip block, the Live zoom chip and Leaflet. */
async function mountDrawer(width: number): Promise<{ container: HTMLElement; reactRoot: Root; cleanup: () => void }> {
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => completeDetail(loc) as never);
  const container = document.createElement('div');
  container.style.width = `${width}px`;
  container.style.height = '1200px';
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  container.style.overflow = 'auto';
  document.body.appendChild(container);

  const reactRoot = createRoot(container);
  reactRoot.render(
    React.createElement(I18nextProvider, { i18n },
      React.createElement(LocationDetailDrawer, {
        listId: 'list-1',
        locationId: 42,
        isOpen: true,
        onClose: () => {},
        analyses: ['alerts'],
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
    throw new Error(`drawer did not settle at width ${width}: no chip block / Live zoom chip / leaflet`);
  }
  await wait(300); // let the measured stack publish after the Live zoom chip mounted
  return {
    container,
    reactRoot,
    cleanup: () => { reactRoot.unmount(); container.remove(); },
  };
}

function intersects(a: DOMRect, b: DOMRect): boolean {
  return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
}

/** Every visible chip in the drawer map (the absolutely positioned Live zoom panel is not a chip). */
function chipRects(c: HTMLElement): Array<{ name: string; rect: DOMRect }> {
  return Array.from(c.querySelectorAll<HTMLElement>('.location-boundary-map .map-chip-zone > *'))
    .filter((el) => !el.classList.contains('map-live-zoom-panel'))
    .map((el) => ({ name: el.getAttribute('aria-label') || (el.textContent || '').trim() || el.className, rect: el.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width > 0 && rect.height > 0);
}

function chipOverlaps(c: HTMLElement): string[] {
  const chips = chipRects(c);
  const pairs: string[] = [];
  for (let i = 0; i < chips.length; i++) {
    for (let j = i + 1; j < chips.length; j++) {
      if (intersects(chips[i].rect, chips[j].rect)) pairs.push(`${chips[i].name} x ${chips[j].name}`);
    }
  }
  return pairs;
}

describe('the drawer map\'s chips are laid out inside the map, at every supported width', () => {
  it.each([360, 480, 800, 1280])(
    'width %ipx: chips non-degenerate, inside the map box, none on another, Live zoom present, Analysis layers hit at its centre',
    async (width) => {
      const h = await mountDrawer(width);
      try {
        const mapBox = h.container.querySelector('.location-boundary-map')!.getBoundingClientRect();
        const chips = chipRects(h.container);
        // Positive control: Configuration, Style, Layers, Analysis layers and Live zoom — otherwise the census is vacuous.
        expect(chips.length, `width ${width}: chips ${JSON.stringify(chips.map((x) => x.name))}`).toBeGreaterThanOrEqual(5);
        for (const { name, rect } of chips) {
          expect(rect.left >= mapBox.left - 0.5 && rect.right <= mapBox.right + 0.5 && rect.top >= mapBox.top - 0.5 && rect.bottom <= mapBox.bottom + 0.5,
            `width ${width}: chip ${name} must sit inside the map box`).toBe(true);
        }
        expect(chipOverlaps(h.container), `width ${width}: no chip may sit on another`).toEqual([]);
        // Basemap and Date periods are not offered on the drawer (it never had those controls).
        expect(h.container.querySelector('.location-boundary-map [id$="-chiptab-basemap"], .location-boundary-map [id$="-chiptab-time"]')).toBeNull();

        const chip = h.container.querySelector('.location-boundary-map .zarr-master-chip')!;
        const { x, y } = center(chip);
        const hit = document.elementFromPoint(x, y);
        expect(hit === chip || chip.contains(hit), `width ${width}: the Analysis layers chip must be hit at its centre (got ${hit?.className})`).toBe(true);
      } finally {
        h.cleanup();
      }
    },
    40000,
  );

  it('NEGATIVE CONTROL: without the token host the zone tokens stop resolving and the SAME census reports a collision', async () => {
    const h = await mountDrawer(800);
    try {
      expect(chipOverlaps(h.container), 'precondition: clean with the token host').toEqual([]);
      h.container.querySelector('.location-boundary-map')!.classList.remove('map-token-host');
      await wait(200);
      expect(chipOverlaps(h.container).length, 'with no token host, the TL/TR/BL zones fall to the same static position').toBeGreaterThan(0);
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('the drawer map\'s chips operate from real-coordinate clicks', () => {
  it('Analysis layers veils and unveils the map; Layers opens its sheet with the layer rows below the map box; Escape closes it', async () => {
    const h = await mountDrawer(800);
    try {
      const mapContainer = h.container.querySelector('.location-boundary-map .map-container') as HTMLElement;
      const mapBox = h.container.querySelector('.location-boundary-map')!.getBoundingClientRect();

      const chip = h.container.querySelector('.location-boundary-map .zarr-master-chip') as HTMLElement;
      expect(chip.contains(clickAt(chip)), 'the chip itself must be hit').toBe(true);
      await waitFor(() => mapContainer.classList.contains('luc-zarr-veiled'));
      expect(mapContainer.classList.contains('luc-zarr-veiled'), 'flip OFF must veil the map').toBe(true);
      clickAt(chip);
      await waitFor(() => !mapContainer.classList.contains('luc-zarr-veiled'));
      expect(mapContainer.classList.contains('luc-zarr-veiled'), 'flip ON must unveil the map').toBe(false);
      expect(h.container.querySelector('.sheet-host'), 'the one-tap chip opens no sheet').toBeNull();

      const layers = h.container.querySelector('.location-boundary-map [role="tab"][id$="-chiptab-layers"]') as HTMLElement;
      expect(layers, 'the drawer map offers a Layers chip').not.toBeNull();
      expect(layers.contains(clickAt(layers)), 'the Layers chip itself must be hit').toBe(true);
      expect(await waitFor(() => !!h.container.querySelector('.sheet-host input.map-key-toggle')), 'the Layers sheet must host the layer rows').toBe(true);
      // The sheet opens below the 320px map box, outside the capture root, so the whole map stays
      // visible beside its rows.
      const sheetEl = h.container.querySelector('.sheet-host')!;
      expect(sheetEl.closest('.map-container'), 'the sheet must render outside the capture root').toBeNull();
      const sheet = sheetEl.getBoundingClientRect();
      expect(sheet.top >= mapBox.bottom - 0.5, `the sheet must open below the map box (sheet top ${sheet.top}, map bottom ${mapBox.bottom})`).toBe(true);
      expect(chipOverlaps(h.container), 'opening the sheet moves no chip onto another').toEqual([]);

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(await waitFor(() => !h.container.querySelector('.sheet-host')), 'Escape closes the sheet').toBe(true);
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('the list overlay pays nothing for a lane it never asked for', () => {
  it('on a surface="list" mount the .map-key computed top is exactly 8px (var fallback resolves)', async () => {
    const container = document.createElement('div');
    container.style.width = '800px';
    container.style.height = '600px';
    container.style.position = 'fixed';
    container.style.left = '0';
    container.style.top = '0';
    document.body.appendChild(container);
    const reactRoot = createRoot(container);
    // Mount the real surface="list" MapLayers under a real leaflet MapContainer (the list overlay's
    // own mounting context). No toggle is mounted on this surface, so the lane var is never
    // declared and .map-key must resolve its 0px fallback.
    reactRoot.render(
      React.createElement(I18nextProvider, { i18n },
        React.createElement('div', { style: { height: '100%', width: '100%', position: 'relative' } },
          React.createElement(MapContainer, {
            center: [4.6, -74.1],
            zoom: 12,
            style: { height: '100%', width: '100%' },
          },
            React.createElement(TileLayer, { url: 'https://example.test/tiles/{z}/{x}/{y}.png', attribution: '© test' }),
            React.createElement(MapLayers, { surface: 'list', parityState: 'post2020_w2_validated' } as never),
          ),
        ),
      ),
    );

    const ok = await waitFor(() => !!container.querySelector('.map-key'));
    if (!ok) {
      reactRoot.unmount();
      container.remove();
      throw new Error('list overlay MapLayers did not render a .map-key');
    }
    try {
      const mapKey = container.querySelector('.map-key') as HTMLElement;
      const top = parseFloat(getComputedStyle(mapKey).top);
      expect(top, 'list overlay must resolve the 0px lane fallback → top 8px').toBe(8);
      // And the toggle is NOT present on this surface.
      expect(container.querySelector('.zarr-master-toggle')).toBeNull();
    } finally {
      reactRoot.unmount();
      container.remove();
    }
  }, 40000);
});
