// SPDX-License-Identifier: Apache-2.0
//
// The zoom rail must not move while zooming. Symptom: the zoom in/out control moves up/down while zooming, so
// repeated clicks intended to zoom in can suddenly reverse because the zoom-out control jumped to where zoom-in was.
// Cause: the stack effect (mapChips/useMapChipBlock.ts) re-centred the rail in the free band on every pass, and a zoom
// change re-renders the BL chips (the Live zoom chip's text, and with it the block's wrap), so the band moved and the
// rail with it, between two clicks.
// Rule: the rail sits at the right edge, centred in the free band, but stably: it is re-centred only when its
// containing block is resized; otherwise it moves only the minimum needed when something now overlaps it, or hides
// per the existing rules; and never while the pointer is over it or within --luc-rail-settle-ms after a rail click
// (a deferred pass runs after that).
//
// Real Chromium (vitest.browser.config.ts, css:true); the window itself is sized to the width under test so the media
// queries apply. Every assertion is read from rendered rects: the placement arithmetic lives in the stack effect, and
// a check that repeated it would be a second oracle agreeing with the first by construction.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { page, userEvent } from '@vitest/browser/context';
import '../../node_modules/leaflet/dist/leaflet.css';
import MapView from './MapView';
import OverlayMapView from './OverlayMapView';
import LocationDetailDrawer from './LocationDetailDrawer';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { MAP_TOKEN_HOST_SELECTOR, RAIL_SETTLE_TOKEN } from '../lib/blStack';
import { getLocationDetail, getLocationPreflight, getListPreflight, getPolygonsOverlay } from '../api/endpoints';
import type { VizgridMapState } from '../hooks/useVizgridMap';

// The viz-grid state is staged, not left to the network.
//
// `useVizgridMap` is always on. The MapView (location) surface below mounts with no `MetaValueProvider`, so
// `useMeta()` is null and no request is made, but the shipped surface has a served response, and the BL stack the
// rail is centred in is measured against it. A mount with none is not the shipped surface: the rail's band differs
// and the re-centring check cannot hold. The override is the same module-boundary seam
// `mapChipLayout.browser.test.tsx` uses.
const stateOverride = vi.hoisted(() => ({ value: null as VizgridMapState | null }));

vi.mock('../hooks/useVizgridMap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useVizgridMap')>();
  return {
    ...actual,
    useVizgridMap: (input: never) => stateOverride.value ?? actual.useVizgridMap(input),
  };
});

/** A settled, served viz-grid state (empty paint: this file measures chrome, not cells). */
function vizState(): VizgridMapState {
  return {
    status: 'ready',
    requestedFactor: 8,
    servedFactor: 8,
    servedZoom: 12,
    servedMode: 'max',
    nativeFactor: 1,
    merged: false,
    forcedReason: null,
    response: { state: 'served', served_factor: 8, layers: [] } as never,
    chunks: {},
    veil: null,
    sessionOnly: false,
    error: false,
    refreshing: false,
    responseLocationId: 42,
    readiness: null,
  };
}

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getHealth: vi.fn(async () => ({ parity_state: 'post2020_w2_validated' })),
    getLocationDetail: vi.fn(),
    getLocationPreflight: vi.fn(),
    getListPreflight: vi.fn(),
    getPolygonsOverlay: vi.fn(),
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

const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-74.11, 4.59], [-74.09, 4.59], [-74.09, 4.61], [-74.11, 4.61], [-74.11, 4.59]]],
};
const LOCATION_ROW = { location_id: 42, name: 'Parcel 42', load_order: 1, status: 'ok', error: null, centroid_lat: 4.6, centroid_lon: -74.1, total_area_ha: 10, sbtn_area_ha: 5, jrc_area_ha: 5, sbtn_loss_ha: 1, jrc_loss_ha: 0, sbtn_loss_by_year: {}, jrc_loss_by_year: {}, driver_perm_agric_ha: 0, driver_hard_commod_ha: 0, driver_shift_cult_ha: 0, driver_logging_ha: 0, driver_wildfire_ha: 0, driver_settle_infra_ha: 0, driver_other_nat_ha: 0, dominant_driver: 'None', dominant_share: null, is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false };
const OVERLAY = {
  list_id: 'list-1',
  features: [{
    location_id: 42, load_order: 1, name: 'Parcel 42', status: 'ok', centroid_lat: 4.6, centroid_lon: -74.1,
    total_area_ha: 10, sbtn_loss_ha: 1, jrc_loss_ha: 0, geometry_geojson: GEOMETRY,
  }],
};

function completeDetail(id: number) {
  return {
    location_id: id, name: `Parcel ${id}`, total_area_ha: 100, centroid_lat: null, centroid_lon: null,
    post2020_wire_state: 'Complete', alerts_wire_state: 'Complete', loss_by_year_sbtn: { 2021: 1.25 }, loss_by_year_jrc: { 2021: 2.5 },
    drivers: {}, alert_area_ha: null, sbtn_alert_area_ha: null, jrc_alert_area_ha: null, window_start: null, window_end: null,
    dominant_driver: null, is_tie: false, geometry_geojson: GEOMETRY,
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 15000, interval = 50): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

/** Real-coordinate click with NO pointer movement: hit-test, then dispatch at the point. The button must be what is hit. */
function clickAt(el: Element): Element | null {
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const hit = document.elementFromPoint(x, y);
  if (hit) hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
  return hit;
}

function describeEl(el: Element | null): string {
  return el ? `${el.tagName.toLowerCase()}.${Array.from(el.classList).join('.')}` : 'nothing';
}
/** A setup press: the button must be what is hit, like every other press. */
function press(scope: HTMLElement, label: string, covered = false): void {
  const btn = scope.querySelector<HTMLElement>(`.map-rail [aria-label="${label}"]`)!;
  if (covered) { btn.click(); return; }
  const hit = clickAt(btn);
  if (!hit || !btn.contains(hit)) throw new Error(`"${label}" is not the element at its own centre (hit ${describeEl(hit)})`);
}
/** The rail's top relative to its containing block: what the stack effect places. A centred dialog that shrinks moves the rail's box
 *  and its band together, so the viewport rect alone cannot tell a re-centre from a frozen rail. */
function relTop(scope: HTMLElement): number {
  const rail = scope.querySelector<HTMLElement>('.map-rail')!;
  return rail.getBoundingClientRect().top - (rail.offsetParent as HTMLElement).getBoundingClientRect().top;
}

interface Mounted {
  /** The map box the rail belongs to (its surface's .map-container). */
  scope: HTMLElement;
  cleanup: () => void;
}

async function mountInto(width: number, height: number, el: React.ReactElement, ready: (c: HTMLElement) => HTMLElement | null): Promise<Mounted> {
  // Stage the grid state BEFORE the mount (the override is read on the first render). The
  // overlay surface ignores it (`vizgridOn` is false there), so only the Location surface is affected.
  stateOverride.value = vizState();
  await page.viewport(width, height);
  const container = document.createElement('div');
  Object.assign(container.style, { width: `${width}px`, height: `${height}px`, position: 'fixed', left: '0', top: '0', overflow: 'auto' });
  document.body.appendChild(container);
  const reactRoot = createRoot(container);
  reactRoot.render(React.createElement(I18nextProvider, { i18n }, el));
  const cleanup = () => { reactRoot.unmount(); container.remove(); };
  let scope: HTMLElement | null = null;
  const ok = await waitFor(() => {
    scope = ready(container);
    if (!scope) return false;
    const btn = scope.querySelector<HTMLButtonElement>(`.map-rail [aria-label="${ZOOM_IN}"]`);
    return !!btn && !btn.disabled && zoomOf(scope) !== null;
  });
  if (!ok || !scope) {
    cleanup();
    throw new Error(`surface did not settle at ${width}px`);
  }
  // Let the stack effect, the chip-mode decision and the first zoom report settle (a fixed short delay samples the transient) — and
  // outlast the mount's settle window (--luc-rail-settle-ms, 1500 by default), inside which the rail still follows the band's centre.
  await wait(1800);
  return { scope, cleanup };
}

type SurfaceName = 'MapView (location)' | 'MapView (list)' | 'OverlayMapView' | 'LocationBoundaryMap (drawer)';
const SURFACES: Array<{ name: SurfaceName; mount: (w: number, h: number) => Promise<Mounted>; coveredRail?: boolean }> = [
  {
    name: 'MapView (location)',
    mount: (w, h) => mountInto(w, h,
      React.createElement(MapView, { listId: 'list-1', location: LOCATION_ROW, isOpen: true, onClose: () => {} } as never),
      (c) => c.querySelector<HTMLElement>('.map-content .map-container')),
  },
  {
    // The list's map as served (AllLocationsMapButton): MapView on the overlay surface.
    name: 'MapView (list)',
    mount: (w, h) => mountInto(w, h,
      React.createElement(MapView, { listId: 'list-1', kind: 'polygons', isOpen: true, onClose: () => {}, surface: 'overlay' } as never),
      (c) => c.querySelector<HTMLElement>('.map-content .map-container')),
  },
  {
    // OverlayMapView is not mounted by the app today (the list's map is MapView on the overlay surface, above). Measured here at 390 and
    // 1600: its rail sits at the static fallback top, UNDER the MapLayers style fieldset, so a real-coordinate press lands on the
    // fieldset. That is a pre-existing defect of this unmounted surface, so its buttons are
    // pressed by element here so the stability check still runs on it.
    name: 'OverlayMapView',
    coveredRail: true,
    mount: (w, h) => mountInto(w, h,
      React.createElement(OverlayMapView, { listId: 'list-1', kind: 'polygons', isOpen: true, onClose: () => {} }),
      (c) => c.querySelector<HTMLElement>('.map-content .map-container')),
  },
  {
    name: 'LocationBoundaryMap (drawer)',
    mount: (w, h) => mountInto(w, h,
      React.createElement(LocationDetailDrawer, { listId: 'list-1', locationId: 42, isOpen: true, onClose: () => {}, analyses: ['alerts'] } as never),
      (c) => c.querySelector<HTMLElement>('.location-boundary-map')),
  },
];

function stageMocks(): void {
  vi.mocked(getLocationPreflight).mockResolvedValue({ est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4 } as never);
  vi.mocked(getListPreflight).mockResolvedValue({ est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 1, n_datasets: 1 } as never);
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => completeDetail(loc) as never);
  vi.mocked(getPolygonsOverlay).mockResolvedValue(OVERLAY as never);
}

/** The live zoom: the Live zoom chip where the surface has one, else the zoom in the URLs of Leaflet's CURRENT tile level (GridLayer
 *  gives the current level the highest z-index). A press that changed nothing would make every stability assertion vacuous. */
function zoomOf(scope: HTMLElement): number | null {
  const chip = scope.querySelector('.map-live-zoom-chip');
  const fromChip = Number.parseInt((chip?.textContent ?? '').match(/-?\d+/)?.[0] ?? '', 10);
  if (Number.isFinite(fromChip)) return fromChip;
  let best: { z: number; el: Element } | null = null;
  for (const lvl of Array.from(scope.querySelectorAll<HTMLElement>('.leaflet-tile-container'))) {
    const z = Number.parseInt(lvl.style.zIndex, 10);
    if (Number.isFinite(z) && lvl.querySelector('img') && (!best || z > best.z)) best = { z, el: lvl };
  }
  const src = best?.el.querySelector('img')?.getAttribute('src') ?? '';
  const m = src.match(/\/(\d{1,2})\/\d+\/\d+(?:\.\w+)?(?:[?@].*)?$/);
  return m ? Number.parseInt(m[1], 10) : null;
}

// The rail's three buttons, found by their accessible names (MapRail.tsx; locales/en/map.json rail.*).
const LABELS = ['rail.zoomIn', 'rail.zoomOut', 'rail.zoomToFit'].map((k) => i18n.t(k, { ns: 'map' }));
const [ZOOM_IN, ZOOM_OUT] = LABELS;
type Snap = Record<string, DOMRect>;
function snap(scope: HTMLElement): Snap {
  const rail = scope.querySelector<HTMLElement>('.map-rail')!;
  const out: Snap = { rail: rail.getBoundingClientRect() };
  for (const l of LABELS) {
    const b = rail.querySelector<HTMLElement>(`[aria-label="${l}"]`);
    if (!b) throw new Error(`rail button "${l}" not found`);
    out[l] = b.getBoundingClientRect();
  }
  return out;
}
/** The largest edge difference between two snapshots, over the rail and every button. */
function drift(a: Snap, b: Snap): { px: number; what: string } {
  let px = 0;
  let what = '';
  for (const k of Object.keys(a)) {
    for (const edge of ['left', 'top', 'width', 'height'] as const) {
      const d = Math.abs(a[k][edge] - b[k][edge]);
      if (d > px) { px = d; what = `${k}.${edge} ${a[k][edge].toFixed(1)} -> ${b[k][edge].toFixed(1)}`; }
    }
  }
  return { px, what };
}

/** Samples the rail on every animation frame until stopped: a move that happens and un-happens between two reads is still a move. */
function frameSampler(scope: HTMLElement, base: Snap): { stop: () => { px: number; what: string; frames: number } } {
  let worst = { px: 0, what: '' };
  let frames = 0;
  let raf = 0;
  const tick = () => {
    const rail = scope.querySelector<HTMLElement>('.map-rail');
    if (rail && !rail.hidden) {
      frames += 1;
      const d = drift(base, snap(scope));
      if (d.px > worst.px) worst = d;
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return { stop: () => { cancelAnimationFrame(raf); return { ...worst, frames }; } };
}

function tokenHostOf(scope: HTMLElement): HTMLElement | null {
  return scope.closest<HTMLElement>(MAP_TOKEN_HOST_SELECTOR) ?? scope.querySelector<HTMLElement>(MAP_TOKEN_HOST_SELECTOR);
}

// Every mount starts from the same chip texts: a basemap or layer preference an earlier mount stored (lib/prefs.ts) changes the BL chips'
// widths, and with them whether the block re-wraps at z10 — the very change these checks need to see on the base build.
beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
});

describe('the rail and each of its buttons stay put through 5x Zoom in then 5x Zoom out', () => {
  for (const width of [390, 1600]) {
    for (const surface of SURFACES) {
      it(`${surface.name} at ${width}px: rects identical (<= 0.5px) before, between, during and after every press`, async () => {
        stageMocks();
        const h = await surface.mount(width, 844);
        try {
          // The settle window is set to ZERO here, so the freeze after a click cannot be what keeps the rail still: this checks that a
          // zoom change itself never moves it. (The freeze has its own check below.) No pointer moves either — dispatched clicks only.
          tokenHostOf(h.scope)?.style.setProperty(RAIL_SETTLE_TOKEN, '0');
          // SETUP, before the baseline: five Zoom out first, so the five Zoom in that follow stay inside the zoom range the surface
          // started in (the drawer caps at 18, the list map lower) and every press below is a real zoom change.
          for (let i = 0; i < 5; i++) {
            const z = zoomOf(h.scope)!;
            press(h.scope, ZOOM_OUT, surface.coveredRail);
            expect(await waitFor(() => zoomOf(h.scope) === z - 1, 5000), `setup Zoom out ${i + 1} (${z} -> ${z - 1})`).toBe(true);
            await wait(250);
          }
          await wait(600);
          const rail = h.scope.querySelector<HTMLElement>('.map-rail')!;
          expect(rail.hidden, 'the rail starts visible').toBe(false);
          const base = snap(h.scope);
          for (const k of Object.keys(base)) {
            expect(base[k].width > 0 && base[k].height > 0, `${k} must have a real box, or "unchanged" is vacuous`).toBe(true);
          }
          const sampler = frameSampler(h.scope, base);
          const presses = [...Array<string>(5).fill(ZOOM_IN), ...Array<string>(5).fill(ZOOM_OUT)];
          const zooms: number[] = [zoomOf(h.scope)!];
          for (const [i, label] of presses.entries()) {
            const btn = h.scope.querySelector<HTMLElement>(`.map-rail [aria-label="${label}"]`)!;
            const before = zoomOf(h.scope)!;
            if (surface.coveredRail) {
              btn.click();
            } else {
              const hit = clickAt(btn);
              expect(!!hit && btn.contains(hit), `press ${i + 1} (${label}) must hit the button at its own centre (hit ${describeEl(hit)})`).toBe(true);
            }
            const want = label === ZOOM_IN ? before + 1 : before - 1;
            expect(await waitFor(() => zoomOf(h.scope) === want, 5000), `press ${i + 1} (${label}) changes the zoom ${before} -> ${want} (got ${zoomOf(h.scope)})`).toBe(true);
            zooms.push(want);
            await wait(400); // the zoom animation, the chips' re-render and the stack effect's passes
            const d = drift(base, snap(h.scope));
            expect(d.px, `after press ${i + 1} (${label}, zoom ${want}) the rail moved: ${d.what}`).toBeLessThanOrEqual(0.5);
          }
          const during = sampler.stop();
          expect(during.frames, 'the sampler must have read frames').toBeGreaterThan(10);
          expect(during.px, `the rail moved DURING the presses (${during.frames} frames): ${during.what}; zooms ${zooms.join(',')}`).toBeLessThanOrEqual(0.5);
        } finally {
          h.cleanup();
        }
      }, 90000);
    }
  }
});

describe('the freeze: never while the pointer is over the rail, nor within the settle time after a rail click', () => {
  /** A cause the rule DOES re-centre for: shrink the token host (the box the stack effect observes). The dialog is centred,
   *  so the same 120px goes on as a bottom margin: the box keeps its top and the rail stays under a stationary pointer (Chrome re-hit-tests
   *  a still pointer after layout, so a rail that slid out from under it would rightly end the hover freeze). */
  const shrink = (scope: HTMLElement) => {
    const host = tokenHostOf(scope)!;
    host.style.height = `${Math.round(host.getBoundingClientRect().height - 120)}px`;
    host.style.marginBottom = '120px';
  };
  const movedFrom = (scope: HTMLElement, from: number): boolean => Math.abs(relTop(scope) - from) > 20;

  it('MapView (location) at 390px: with the pointer on the rail a resize does NOT move it; leaving the rail runs the deferred re-centre', async () => {
    stageMocks();
    const h = await SURFACES[0].mount(390, 844);
    try {
      const zoomIn = h.scope.querySelector<HTMLElement>(`.map-rail [aria-label="${ZOOM_IN}"]`)!;
      const snapBefore = relTop(h.scope);
      await userEvent.hover(zoomIn);
      const railVp = h.scope.querySelector<HTMLElement>('.map-rail')!.getBoundingClientRect().top;
      shrink(h.scope);
      await wait(500);
      expect(h.scope.getBoundingClientRect().height, 'the shrink reached the containing block').toBeLessThan(500);
      expect(Math.abs(h.scope.querySelector<HTMLElement>('.map-rail')!.getBoundingClientRect().top - railVp), 'the rail stayed under the pointer').toBeLessThanOrEqual(0.5);
      const held = relTop(h.scope);
      expect(Math.abs(held - snapBefore), 'the rail stays put while the pointer is over it').toBeLessThanOrEqual(0.5);
      await userEvent.unhover(zoomIn);
      expect(await waitFor(() => movedFrom(h.scope, snapBefore), 4000), 'leaving the rail runs the deferred re-centre').toBe(true);
    } finally {
      h.cleanup();
    }
  }, 60000);

  it('MapView (location) at 390px: within the settle time after a rail click a resize does NOT move it; after it, the deferred re-centre runs', async () => {
    stageMocks();
    const h = await SURFACES[0].mount(390, 844);
    try {
      const host = tokenHostOf(h.scope)!;
      host.style.setProperty(RAIL_SETTLE_TOKEN, '1500');
      const zoomIn = h.scope.querySelector<HTMLElement>(`.map-rail [aria-label="${ZOOM_IN}"]`)!;
      const snapBefore = relTop(h.scope);
      const t0 = performance.now();
      clickAt(zoomIn);
      shrink(h.scope);
      await wait(700);
      const held = relTop(h.scope);
      expect(performance.now() - t0, 'this read must fall inside the settle window').toBeLessThan(1400);
      expect(Math.abs(held - snapBefore), 'the rail stays put inside the settle window').toBeLessThanOrEqual(0.5);
      expect(await waitFor(() => movedFrom(h.scope, snapBefore), 4000), 'after the settle window the deferred re-centre runs').toBe(true);
      expect(performance.now() - t0, 'and not before the window ended').toBeGreaterThanOrEqual(1500);
    } finally {
      h.cleanup();
    }
  }, 60000);

  // A check, not the negative control: on the base build this is red only when the chip mode flips text <-> glyph during the clicks,
  // which depends on the host's chip-mode history (measured: red run alone, green after the 1600 mounts left it in glyph mode). The
  // dispatched 5x/5x checks above are the deterministic red; this one proves the freeze holds under a REAL pointer at default settings.
  it('MapView (location) at 390px: real pointer, 5 rapid Zoom in then 5 rapid Zoom out at default settings - the rail never moves', async () => {
    stageMocks();
    const h = await SURFACES[0].mount(390, 844);
    try {
      // Setup as above (five Zoom out, settled): the clicks below then cross zoom 9 -> 10, where the Live zoom chip gains a digit and, at
      // 390, the BL block re-wraps — the change that moved the rail on the base build.
      for (let i = 0; i < 5; i++) {
        const z = zoomOf(h.scope)!;
        press(h.scope, ZOOM_OUT);
        expect(await waitFor(() => zoomOf(h.scope) === z - 1, 5000), `setup Zoom out ${i + 1}`).toBe(true);
        await wait(250);
      }
      await wait(600);
      const base = snap(h.scope);
      const sampler = frameSampler(h.scope, base);
      // Positive control: the clicks zoomed. Not an exact count — Leaflet drops a zoom requested while one is still animating, which is
      // what a rapid real double-click does too.
      const start = zoomOf(h.scope)!;
      const trace = [start];
      for (const label of [...Array<string>(5).fill(ZOOM_IN), ...Array<string>(5).fill(ZOOM_OUT)]) {
        await userEvent.click(h.scope.querySelector<HTMLElement>(`.map-rail [aria-label="${label}"]`)!);
        await wait(300);
        trace.push(zoomOf(h.scope)!);
      }
      await wait(300);
      const peak = Math.max(...trace);
      expect(start <= 9 && peak >= 10, `the clicks must cross zoom 9 -> 10, the change that moved the rail on base (zooms ${trace.join(',')})`).toBe(true);
      expect(zoomOf(h.scope)!, `the Zoom out clicks lowered it from ${peak} (zooms ${trace.join(',')})`).toBeLessThan(peak);
      await userEvent.unhover(h.scope.querySelector<HTMLElement>(`.map-rail [aria-label="${ZOOM_OUT}"]`)!);
      await wait(2000); // past the settle window: the deferred pass has run
      const during = sampler.stop();
      expect(during.px, `the rail moved while clicking or after (${during.frames} frames): ${during.what}`).toBeLessThanOrEqual(0.5);
      expect(drift(base, snap(h.scope)).px, 'and it is where it started').toBeLessThanOrEqual(0.5);
    } finally {
      h.cleanup();
    }
  }, 60000);
});

describe('a resize still re-centres the rail in the free band', () => {
  it('MapView (location) at 390px: after the host shrinks, the rail is centred in the NEW band (within 2px)', async () => {
    stageMocks();
    const h = await SURFACES[0].mount(390, 844);
    try {
      const host = tokenHostOf(h.scope)!;
      const before = relTop(h.scope);
      host.style.height = `${Math.round(host.getBoundingClientRect().height - 120)}px`;
      const band = () => {
        const root = host.getBoundingClientRect();
        let top = root.top;
        for (const el of Array.from(host.querySelectorAll<HTMLElement>('.map-chip-zone--tl, .map-chip-zone--tr'))) {
          const r = el.getBoundingClientRect();
          if (r.height > 0) top = Math.max(top, r.bottom);
        }
        let bottom = root.bottom;
        for (const el of Array.from(host.querySelectorAll<HTMLElement>('.map-chip-zone--bl, .map-chip-zone--br'))) {
          const r = el.getBoundingClientRect();
          if (r.height > 0) bottom = Math.min(bottom, r.top);
        }
        return { top, bottom };
      };
      const centred = await waitFor(() => {
        const r = h.scope.querySelector<HTMLElement>('.map-rail')!.getBoundingClientRect();
        const b = band();
        return r.height > 0 && Math.abs((r.top - b.top) - (b.bottom - r.bottom)) <= 2;
      }, 4000);
      const r = h.scope.querySelector<HTMLElement>('.map-rail')!.getBoundingClientRect();
      const b = band();
      expect(Math.abs(relTop(h.scope) - before), 'the shrink must actually move the centre, or this proves nothing').toBeGreaterThan(20);
      expect(centred, `re-centred after the resize (above ${Math.round(r.top - b.top)}, below ${Math.round(b.bottom - r.bottom)})`).toBe(true);
    } finally {
      h.cleanup();
    }
  }, 60000);
});
