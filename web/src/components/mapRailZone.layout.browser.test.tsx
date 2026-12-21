// SPDX-License-Identifier: Apache-2.0
//
// Browser layout checks for the map zoom rail: its buttons do not intersect the top-left
// Configuration chips (real geometry, tokens resolved from .map-content), and a
// real-coordinate click on the zoom-in button raises the live zoom by one.

import { describe, it, expect, vi } from 'vitest';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../lib/i18n';
import {
  stateOverride,
  waitFor,
  intersects,
  clickAt,
  mountMapView,
  rectsOf,
} from './mapRailZone.testSupport';

vi.mock('../hooks/useVizgridMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useVizgridMap')>();
  return {
    ...actual,
    useVizgridMap: (input: never) => stateOverride.value ?? actual.useVizgridMap(input),
  };
});

// Network seam: the tile/config/data path is not under test, but the map surface must
// settle READY so the rail's buttons enable and the Leaflet map is created. Same shapes
// as the jsdom MapView tests.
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
    fetchMapsLoaderConfig: vi.fn(async () => ({
      providers: [],
      satellite: { configured: false, tile_url: null, attribution: null },
    })),
  };
});

// Settle the tile epoch deterministically so readiness does not wait on real tile traffic.
const SETTLED_SNAPSHOT = { started: 5, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null };
vi.mock('../hooks/useTileEpoch', () => ({
  useTileEpoch: (key: string | null) =>
    key == null
      ? null
      : {
          handlers: { tileloadstart: vi.fn(), tileload: vi.fn(), tileerror: vi.fn(), load: vi.fn() },
          reader: { snapshot: () => SETTLED_SNAPSHOT },
          snapshot: () => SETTLED_SNAPSHOT,
        },
}));

describe('the rail does not intersect the TL Configuration chips', () => {
  it('no .map-rail-btn rect intersects any .map-chip-zone--tl chip rect (real geometry, tokens from .map-content)', async () => {
    const h = await mountMapView();
    try {
      const railBtns = rectsOf(h.root, '.map-rail-btn');
      const tlChips = rectsOf(h.root, '.map-chip-zone--tl [role="tab"]');

      // Positive control (not optional): non-degenerate rects — otherwise disjointness
      // is vacuously true and the assertion proves nothing.
      expect(railBtns.length, 'the rail must have three zoom buttons').toBe(3);
      for (const r of railBtns) {
        expect(r.width, 'rail button must have width').toBeGreaterThan(0);
        expect(r.height, 'rail button must have height').toBeGreaterThan(0);
      }
      expect(tlChips.length, 'the TL zone must hold the Configuration chip').toBeGreaterThan(0);
      for (const c of tlChips) {
        expect(c.width, 'chip must have width').toBeGreaterThan(0);
        expect(c.height, 'chip must have height').toBeGreaterThan(0);
      }

      // No intersection on either axis.
      for (const btn of railBtns) {
        for (const chip of tlChips) {
          expect(intersects(btn, chip),
            `rail button (${btn.left},${btn.top}) must not intersect TL chip (${chip.left},${chip.top})`).toBe(false);
        }
      }
    } finally {
      h.cleanup();
    }
  }, 40000);
});

describe('the moved rail is still operable (real-coordinate click raises zoom)', () => {
  it('clicking the zoom-in rail button (found by aria-label) raises the live zoom by 1', async () => {
    const h = await mountMapView();
    try {
      // The buttons are found by aria-label, never by geometry.
      const zoomIn = h.root.querySelector('[aria-label="Zoom in"]') as HTMLElement | null;
      expect(zoomIn, 'the zoom-in rail button must exist, found by aria-label').not.toBeNull();

      // Wait until the Leaflet map is live so the button is enabled (disabled={!map}).
      const enabled = await waitFor(() => (zoomIn as HTMLButtonElement).disabled === false);
      expect(enabled, 'the zoom-in button must be enabled once the map is ready').toBe(true);

      // Read the live zoom from the in-app live-zoom chip (separate chrome, gesture-
      // tracked): the live Leaflet z lives in the BL disclosure chip `.map-live-zoom-chip`.
      const ind = h.root.querySelector('.map-live-zoom-chip') as HTMLElement | null;
      expect(ind, 'the live-zoom chip must be present').not.toBeNull();
      const zoomBefore = Number.parseInt((ind!.textContent ?? '').match(/-?\d+/)?.[0] ?? '', 10);
      expect(Number.isFinite(zoomBefore), `indicator must carry a numeric zoom (got ${ind!.textContent})`).toBe(true);

      // Real-coordinate click; this also shows the button is the topmost element at its
      // centre (not occluded by a chip).
      const hit = clickAt(zoomIn!);
      expect(zoomIn!.contains(hit), 'the zoom-in button must be the element hit at its own centre').toBe(true);

      const rose = await waitFor(() => {
        const t = (h.root.querySelector('.map-live-zoom-chip') as HTMLElement | null)?.textContent ?? '';
        return Number.parseInt(t.match(/-?\d+/)?.[0] ?? '', 10) === zoomBefore + 1;
      });
      expect(rose, `clicking zoom-in must raise the live zoom from ${zoomBefore} to ${zoomBefore + 1}`).toBe(true);
    } finally {
      h.cleanup();
    }
  }, 40000);
});
