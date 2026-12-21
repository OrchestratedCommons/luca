// SPDX-License-Identifier: Apache-2.0
//
// The chip layout, measured in real Chromium.
//
// Style and Configuration sit in the bottom-right corner while the bottom-left corner keeps its own slots. Those
// two containers are anchored to opposite edges of one lane and neither rule mentions the other, so they can
// collide. The property is not "the zones are declared right" (jsdom checks that) but "the boxes do not collide at
// the widths users use", and only a browser with real CSS and real layout can answer it.
//
// At 390, 1024 and 1280 px, every chip box lies inside the map box and no two chip boxes intersect; with the
// warning popup open, the popup lies inside the map box too.
//
// The mount is the real Location dialog, with the grid switch on and a forced resolution reason present (so the
// warning triangle is one of the boxes measured). The viz-grid state arrives through the one client path
// (`useVizgridMap`), mocked at its module boundary, exactly as `MapView.vizgrid.browser.test.tsx` drives it.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { page } from '@vitest/browser/context';
import { createRoot, type Root } from 'react-dom/client';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import MapView from './MapView';
import { MetaValueProvider } from '../lib/meta';
import type { AppMeta, Post2020Row } from '../types/results';
import { getLocationDetail, getLocationPreflight } from '../api/endpoints';
import i18n from '../lib/i18n';
import type { VizgridMapState } from '../hooks/useVizgridMap';

const stateOverride = vi.hoisted(() => ({ value: null as VizgridMapState | null }));

vi.mock('../hooks/useVizgridMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useVizgridMap')>();
  return {
    ...actual,
    useVizgridMap: (input: never) => {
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
    getLocationPreflight: vi.fn(),
    getPolygonsOverlay: vi.fn(async () => ({ features: [] })),
    getExportPermission: vi.fn(async () => ({ export_permission: true })),
    getVizCells: vi.fn(),
    postVizEnsure: vi.fn(),
  };
});
vi.mock('../lib/googleMaps', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/googleMaps')>();
  return {
    ...actual,
    fetchMapsLoaderConfig: vi.fn(async () => ({
      providers: [], satellite: { configured: false, tile_url: null, attribution: null },
    })),
  };
});

const SETTLED = { started: 5, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: true, latch: null };
vi.mock('../hooks/useTileEpoch', () => ({
  useTileEpoch: (key: string | null) =>
    key == null ? null : {
      handlers: { tileloadstart: vi.fn(), tileload: vi.fn(), tileerror: vi.fn(), load: vi.fn() },
      reader: { snapshot: () => SETTLED }, snapshot: () => SETTLED,
    },
}));

const VIZ = { tier_factors: [1, 8, 16, 64], draw_floor_css_px: 2 };
const META_ON: AppMeta = {
  loss_years: [2018], driver_keys: [], driver_labels: {}, none_floor_ha: 0.09, mixed_threshold: 0.05,
  show_eudr_badge: false, units: {}, viz: VIZ,
};

const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-74.11, 4.59], [-74.09, 4.59], [-74.09, 4.61], [-74.11, 4.61], [-74.11, 4.59]]],
};

const LOCATION = {
  location_id: 42, name: 'Parcel 42', load_order: 1, status: 'ok', error: null,
  centroid_lat: 4.6, centroid_lon: -74.1, total_area_ha: 10, sbtn_area_ha: 5, jrc_area_ha: 5,
  sbtn_loss_ha: 1, jrc_loss_ha: 0, sbtn_loss_by_year: {}, jrc_loss_by_year: {},
  driver_perm_agric_ha: 0, driver_hard_commod_ha: 0, driver_shift_cult_ha: 0, driver_logging_ha: 0,
  driver_wildfire_ha: 0, driver_settle_infra_ha: 0, driver_other_nat_ha: 0, dominant_driver: 'None',
  dominant_share: null, is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false,
} as unknown as Post2020Row;

/** The forced state, on the viz-grid path: the drawn cells are merged and the reason is known, so the resolution
 *  chip renders its warning triangle, one of the boxes measured below. */
function forcedState(): VizgridMapState {
  return {
    status: 'ready',
    requestedFactor: 8,
    servedFactor: 8,
    servedZoom: 13,
    servedMode: 'max',
    nativeFactor: 1,
    merged: true,
    forcedReason: 'sub_pixel',
    response: { layers: [] } as never,
    chunks: {},
    veil: null,
    sessionOnly: false,
    error: false,
    refreshing: false,
    responseLocationId: LOCATION.location_id,
    readiness: null,
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mapT = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'map', ...(opts ?? {}) }) as string;
async function waitFor(fn: () => boolean, timeout = 15000, interval = 100): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (fn()) return true; await wait(interval); }
  return fn();
}

const mounted: Array<{ container: HTMLElement; root: Root }> = [];

afterEach(() => {
  stateOverride.value = null;
  for (const m of mounted.splice(0)) { m.root.unmount(); m.container.remove(); }
});

async function mountDialog(width: number): Promise<HTMLElement> {
  stateOverride.value = forcedState();
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
  } as never);
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => ({
    location_id: loc, name: 'Parcel 42', total_area_ha: 100, centroid_lat: null, centroid_lon: null,
    post2020_wire_state: 'Complete', alerts_wire_state: 'Complete', loss_by_year_sbtn: { 2021: 1.25 },
    loss_by_year_jrc: { 2021: 2.5 }, drivers: {}, alert_area_ha: null, sbtn_alert_area_ha: null,
    jrc_alert_area_ha: null, window_start: null, window_end: null, dominant_driver: null,
    is_tie: false, geometry_geojson: GEOMETRY,
  }) as never);
  const container = document.createElement('div');
  Object.assign(container.style, {
    width: `${width}px`, height: '900px', position: 'fixed', left: '0', top: '0', background: '#fff',
  });
  document.body.appendChild(container);
  const root = createRoot(container);
  root.render(
    <MetaValueProvider value={META_ON}>
      <MapView listId="list-1" location={LOCATION} isOpen onClose={() => {}} lossYears={[2021]} />
    </MetaValueProvider>,
  );
  mounted.push({ container, root });

  const settled = await waitFor(() => !!container.querySelector('.leaflet-map-pane')
    && !!container.querySelector('.map-chip-zone--tl [role="tab"]')
    && !!container.querySelector('.map-chip-zone--br [role="tab"]')
    && !!container.querySelector('.map-chip-zone--bl .cell-detail-chip')
    && !!container.querySelector('[data-cell-detail-warning]'));
  if (!settled) {
    throw new Error(
      `the dialog did not settle at ${width}px: need a live map, TL and BR chips, the resolution chip and its `
      + 'warning triangle',
    );
  }
  // One more frame for the chip-mode decision and the lane tokens, both of which move the boxes.
  await wait(250);
  return container;
}

interface Box { left: number; right: number; top: number; bottom: number; label: string }

function intersects(a: Box, b: Box): boolean {
  return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
}

function boxOf(el: Element, label: string): Box {
  const r = el.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, label };
}

/** Every chip box: the tabs, the two one-tap chips (aria-pressed) and the disclosure chip (aria-expanded), plus the
 *  warning triangle — which is a control of its own and therefore a box that must not collide with anything. */
function chipBoxes(container: HTMLElement): Box[] {
  const els = Array.from(container.querySelectorAll<HTMLElement>(
    '.map-chip-zone [role="tab"], .map-chip-zone > [aria-pressed], .map-chip-zone > [aria-expanded], .map-chip-zone [data-cell-detail-warning]',
  ));
  return els.map((el, i) => boxOf(el, el.getAttribute('aria-label') ?? `chip ${i}`));
}

const inside = (b: Box, box: Box): boolean =>
  b.left >= box.left - 1 && b.right <= box.right + 1 && b.top >= box.top - 1 && b.bottom <= box.bottom + 1;

describe('the revised chip layout at 390, 1024 and 1280 px', () => {
  for (const width of [390, 1024, 1280]) {
    it(`at ${width}px every chip box is inside the map box and no two chip boxes intersect`, async () => {
      const container = await mountDialog(width);
      const mapBox = boxOf(container.querySelector('.map-container')!, 'map box');
      const chips = chipBoxes(container);

      // POSITIVE CONTROL (mandatory): non-degenerate boxes, or every disjointness below is vacuously true.
      expect(chips.length, `${width}px: the sweep must have found the chips`).toBeGreaterThanOrEqual(6);
      for (const c of chips) {
        expect(c.right - c.left, `${width}px: ${c.label} must have width`).toBeGreaterThan(0);
        expect(c.bottom - c.top, `${width}px: ${c.label} must have height`).toBeGreaterThan(0);
      }

      // Presence, named: the layout claims below are about these two corners, so the test
      // states which controls are in them — BR holds Style and Configuration, and BL holds the analysis-layers
      // toggle, the resolution chip and the zoom chip. Without this, a mount that rendered none of them would still
      // satisfy every disjointness assertion.
      const brNames = Array.from(container.querySelectorAll<HTMLElement>('.map-chip-zone--br [role="tab"]'))
        .map((el) => el.getAttribute('aria-label') ?? '');
      expect(brNames.length, `${width}px: BR holds the two chips the revision moved there`).toBe(2);
      expect(brNames[0], `${width}px: BR's first chip is Style`).toContain(mapT('chips.style'));
      expect(brNames[1], `${width}px: BR's second chip is Configuration`).toContain(mapT('chips.config'));
      const bl = container.querySelector('.map-chip-zone--bl')!;
      expect(bl.querySelector('.zarr-master-chip'), `${width}px: BL holds the analysis-layers toggle`).not.toBeNull();
      expect(bl.querySelector('.cell-detail-chip'), `${width}px: BL holds the resolution chip`).not.toBeNull();
      expect(bl.querySelector('.map-live-zoom-chip'), `${width}px: BL holds the zoom chip`).not.toBeNull();
      expect(bl.querySelector('[role="tab"]'), `${width}px: BL holds NO sheet chips`).toBeNull();

      // (a) Inside the map box: a chip that overflows the frame is off-screen to the user.
      for (const c of chips) {
        expect(inside(c, mapBox), `${width}px: ${c.label} (${Math.round(c.left)}..${Math.round(c.right)} x ${Math.round(c.top)}..${Math.round(c.bottom)}) must lie inside the map box (${Math.round(mapBox.left)}..${Math.round(mapBox.right)} x ${Math.round(mapBox.top)}..${Math.round(mapBox.bottom)})`).toBe(true);
      }

      // (b) No two chip boxes intersect. BL and BR are anchored to opposite edges of the SAME bottom lane, so at 390 the two containers can reach
      // into each other while each looks perfectly placed on its own.
      const collisions: string[] = [];
      for (let i = 0; i < chips.length; i += 1) {
        for (let j = i + 1; j < chips.length; j += 1) {
          if (intersects(chips[i], chips[j])) collisions.push(`${chips[i].label} ∩ ${chips[j].label}`);
        }
      }
      expect(collisions, `${width}px: chip boxes must not intersect`).toEqual([]);

      // The chip mode the surface chose, asserted to exist rather than logged: text and glyph are two different
      // geometries, and the boxes above are only the ones the surface actually laid out if the mechanism ran. A
      // surface that never published a mode is one whose geometry this test cannot describe.
      const modeHost = container.querySelector('[data-chip-mode]');
      expect(modeHost, `${width}px: the chip block must publish the mode it decided (text or glyph)`).not.toBeNull();
      expect(['text', 'glyph'], `${width}px: chip mode`)
        .toContain(modeHost!.getAttribute('data-chip-mode'));

      // The same claim stated on the two corners the revision populated here, so a failure names the corner rather
      // than only the colliding pair. (The ZONE boxes are not compared: a wrapping flex container is as wide as the
      // space it was given, so two zones can overlap as boxes while their chips never touch — the chips are the
      // subject.)
      const cornerBoxes = (zone: string) => Array.from(container.querySelectorAll<HTMLElement>(
        `.map-chip-zone--${zone} [role="tab"], .map-chip-zone--${zone} > [aria-pressed], .map-chip-zone--${zone} > [aria-expanded], .map-chip-zone--${zone} [data-cell-detail-warning]`,
      )).map((el, i) => boxOf(el, `${zone} chip ${i}`));
      const blChips = cornerBoxes('bl');
      const brChips = cornerBoxes('br');
      expect(blChips.length, `${width}px: the bottom-left zone must hold chips or the cross-lane claim is vacuous`)
        .toBeGreaterThan(0);
      expect(brChips.length, `${width}px: the bottom-right zone must hold chips`).toBeGreaterThan(0);
      for (const a of blChips) {
        for (const b of brChips) {
          expect(
            intersects(a, b),
            `${width}px: BL and BR share one bottom lane, so ${a.label} (${Math.round(a.left)}..${Math.round(a.right)}) `
            + `must not intersect ${b.label} (${Math.round(b.left)}..${Math.round(b.right)})`,
          ).toBe(false);
        }
      }

      // (c) The open popup is inside the map box too. Opening it by focus is the path a
      // keyboard user takes and the one that needs no pointer synthesis.
      const warning = container.querySelector<HTMLButtonElement>('[data-cell-detail-warning]')!;
      warning.focus();
      const popupShown = await waitFor(() => {
        const note = container.querySelector<HTMLElement>('.cell-detail-forced-reason');
        return note != null && !note.hidden && note.getBoundingClientRect().width > 0;
      }, 4000);
      expect(popupShown, `${width}px: focusing the warning triangle must open the reason popup`).toBe(true);
      const popup = boxOf(container.querySelector('.cell-detail-forced-reason')!, 'reason popup');
      expect(
        inside(popup, mapBox),
        `${width}px: the open popup (${Math.round(popup.left)}..${Math.round(popup.right)} x ${Math.round(popup.top)}..${Math.round(popup.bottom)}) must lie inside the map box`,
      ).toBe(true);

      await page.screenshot({
        element: container,
        path: `__screenshots__/mapChipLayout.browser.test.tsx/AC-3-chips-${width}.png`,
      });
    }, 60000);
  }
});
