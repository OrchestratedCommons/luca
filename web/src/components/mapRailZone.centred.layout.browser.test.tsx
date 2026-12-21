// SPDX-License-Identifier: Apache-2.0
//
// Browser layout checks for the map zoom rail's placement at a 390px viewport: it sits on
// the right edge, centred in the free band between the top chip zones and the persistent
// bottom-left stack; it is hidden while an open sheet overlaps it or the band is too
// short for it; it returns centred when the sheet closes; and it rises above a notice
// rather than sitting under it.

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../node_modules/leaflet/dist/leaflet.css';
import MapView from './MapView';
import '../lib/i18n';
import { getLocationDetail, getLocationPreflight } from '../api/endpoints';
import type { VizgridMapState } from '../hooks/useVizgridMap';
import {
  stateOverride,
  vizState,
  wait,
  waitFor,
  completeDetail,
  intersects,
  center,
  clickAt,
  railSizeOf,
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

// The rail sits on the right edge, centred in the free band between the top chip zones
// and the persistent BL stack, and is hidden only while an open sheet or the live zoom
// panel actually overlaps where it sits.
//
// The placement arithmetic lives in the stack effect. A test that repeated that
// arithmetic would agree with it by construction, so each assertion below is derived
// from rendered rects only.
async function mountAt(
  width: number,
  height = 780,
  state: VizgridMapState | null = vizState(),
): Promise<{ container: HTMLElement; root: HTMLElement; cleanup: () => void }> {
  // Stage the grid state before the mount (the override is read on the first render).
  stateOverride.value = state;
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
  } as never);
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => completeDetail(loc) as never);
  // The grid state is a parameter: a caller that staged its own `substituted` grid before
  // calling mountAt would have it replaced here and then measure a mount that never saw it.
  const container = document.createElement('div');
  container.style.width = `${width}px`;
  container.style.height = `${height}px`;
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  document.body.appendChild(container);
  const reactRoot = createRoot(container);
  reactRoot.render(
    React.createElement(MapView, {
      listId: 'list-1',
      location: { location_id: 42, name: 'Parcel 42', load_order: 1, status: 'ok', error: null, centroid_lat: 4.6, centroid_lon: -74.1, total_area_ha: 10, sbtn_area_ha: 5, jrc_area_ha: 5, sbtn_loss_ha: 1, jrc_loss_ha: 0, sbtn_loss_by_year: {}, jrc_loss_by_year: {}, driver_perm_agric_ha: 0, driver_hard_commod_ha: 0, driver_shift_cult_ha: 0, driver_logging_ha: 0, driver_wildfire_ha: 0, driver_settle_infra_ha: 0, driver_other_nat_ha: 0, dominant_driver: 'None', dominant_share: null, is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false },
      isOpen: true,
      onClose: () => {},
    } as never),
  );
  const ok = await waitFor(() =>
    !!container.querySelector('.map-rail') &&
    !!container.querySelector('.map-chip-zone--tr') &&
    container.querySelectorAll('.map-rail-btn').length === 3,
  );
  if (!ok) {
    reactRoot.unmount();
    container.remove();
    throw new Error('MapView did not settle: missing .map-rail or .map-chip-zone--tr');
  }
  const root = container.querySelector('.map-content') as HTMLElement | null;
  if (!root) {
    reactRoot.unmount();
    container.remove();
    throw new Error('MapView did not render .map-content');
  }
  await wait(150); // let the stack effect's rAF publish its tokens
  return { container, root, cleanup: () => { reactRoot.unmount(); container.remove(); } };
}

/** The band the rail must sit in, read from what is rendered: below every laid-out top chip zone, above the persistent BL block. */
function freeBand(root: HTMLElement): { top: number; bottom: number } {
  const rootRect = root.getBoundingClientRect();
  let top = rootRect.top;
  for (const el of Array.from(root.querySelectorAll('.map-chip-zone--tl, .map-chip-zone--tr'))) {
    const r = (el as HTMLElement).getBoundingClientRect();
    if (r.height > 0) top = Math.max(top, r.bottom);
  }
  let bottom = rootRect.bottom;
  for (const el of Array.from(root.querySelectorAll('.map-chip-zone--bl, .map-chip-zone--br'))) {
    const r = (el as HTMLElement).getBoundingClientRect();
    if (r.height > 0) bottom = Math.min(bottom, r.top);
  }
  return { top, bottom };
}

/** Open the first chip's sheet that actually covers where the rail sits, found by measurement, not by chip name.
 *
 *  The sheet host opens in its chip's quadrant, so the Layers sheet no longer spans the map and does not necessarily
 *  reach the right-edge rail. The rule under test is overlap, not "a particular sheet is open", so this tries
 *  reachable chips in order and returns the first whose sheet overlaps the rail, leaving the sheet closed again. */
async function openSheetOverlappingRail(root: HTMLElement, railRect: DOMRect): Promise<HTMLElement | null> {
  const tabs = Array.from(root.querySelectorAll<HTMLElement>('[role="tab"]'));
  for (const tab of tabs) {
    const { x, y } = center(tab);
    const hit = document.elementFromPoint(x, y);
    if (!hit || !tab.contains(hit)) continue; // occluded — try the next reachable tab
    clickAt(tab);
    const opened = await waitFor(() => {
      const sh = root.querySelector<HTMLElement>('.sheet-host');
      return !!sh && sh.getBoundingClientRect().height > 0;
    }, 4000);
    if (!opened) continue;
    const sheet = root.querySelector<HTMLElement>('.sheet-host')!.getBoundingClientRect();
    const overlaps = intersects(sheet, railRect);
    clickAt(tab);
    await waitFor(() => !root.querySelector('.sheet-host'), 4000);
    if (overlaps) return tab;
  }
  return null;
}

describe('the rail is on the right edge, centred in the free band', () => {
  it('at 390: the rail sits at the RIGHT edge and no rail button intersects a TR chip', async () => {
    const h = await mountAt(390);
    try {
      const rail = h.root.querySelector('.map-rail') as HTMLElement;
      const railRect = rail.getBoundingClientRect();
      const rootRect = h.root.getBoundingClientRect();
      // Positive control: non-degenerate rects, or every disjointness below is vacuous.
      expect(railRect.width, 'the rail must have width').toBeGreaterThan(0);
      const trChips = rectsOf(h.root, '.map-chip-zone--tr [role="tab"]');
      expect(trChips.length, 'the TR zone must hold at least one chip at 390').toBeGreaterThan(0);
      for (const c of trChips) expect(c.width, 'TR chip must have width').toBeGreaterThan(0);
      // RIGHT edge: the rail's right edge is within a token's gap of the content's right edge, and is nearer it than the left edge.
      expect(rootRect.right - railRect.right, 'the rail hugs the right edge').toBeLessThanOrEqual(16);
      expect(railRect.left - rootRect.left, 'the rail is not still on the left').toBeGreaterThan(rootRect.width / 2);
      for (const btn of rectsOf(h.root, '.map-rail-btn')) {
        for (const chip of trChips) {
          expect(intersects(btn, chip),
            `rail button (${btn.left},${btn.top}) must not intersect TR chip (${chip.left},${chip.top})`).toBe(false);
        }
      }
    } finally {
      h.cleanup();
    }
  }, 40000);

  it('at 390: the rail is centred in the free band (equal clearance above and below, within 2px)', async () => {
    const h = await mountAt(390);
    try {
      const rail = (h.root.querySelector('.map-rail') as HTMLElement).getBoundingClientRect();
      const band = freeBand(h.root);
      expect(band.bottom - band.top, 'the measured free band must be taller than the rail').toBeGreaterThan(rail.height);
      const above = rail.top - band.top;
      const below = band.bottom - rail.bottom;
      expect(above, 'the rail starts below the top chip zones').toBeGreaterThanOrEqual(0);
      expect(below, 'the rail ends above the BL stack').toBeGreaterThanOrEqual(0);
      expect(Math.abs(above - below), `centred in the band (above ${above}, below ${below})`).toBeLessThanOrEqual(2);
    } finally {
      h.cleanup();
    }
  }, 40000);

  it('at 390: an open sheet that overlaps the rail HIDES it, and the rail returns when the sheet closes', async () => {
    const h = await mountAt(390);
    try {
      const rail = h.root.querySelector('.map-rail') as HTMLElement;
      expect(rail.hidden, 'the rail starts visible').toBe(false);
      const railBefore = rail.getBoundingClientRect();
      // The tab used is the first chip whose sheet actually covers the rail (see the helper).
      const tab = await openSheetOverlappingRail(h.root, railBefore);
      expect(tab, 'some chip\'s sheet must overlap the rail at 390, or this witness proves nothing').toBeTruthy();
      clickAt(tab!);
      const sheetOpened = await waitFor(() => {
        const sh = h.root.querySelector('.sheet-host') as HTMLElement | null;
        return !!sh && sh.getBoundingClientRect().height > 0;
      });
      expect(sheetOpened, 'the sheet must open').toBe(true);
      const sheet = (h.root.querySelector('.sheet-host') as HTMLElement).getBoundingClientRect();
      // The rule is overlap, not sheet-is-open, so this only means anything if the sheet actually covers where the rail sat.
      expect(sheet.height, 'the open sheet has height').toBeGreaterThan(0);
      expect(intersects(sheet, railBefore), 'the sheet must cover where the rail sits, or hiding would prove nothing').toBe(true);
      const hid = await waitFor(() => rail.hidden || rail.getBoundingClientRect().height === 0);
      expect(hid, 'a sheet lying over the rail hides it').toBe(true);
      clickAt(tab!);
      const back = await waitFor(() => !rail.hidden && rail.getBoundingClientRect().height > 0);
      expect(back, 'closing the sheet brings the rail back').toBe(true);
    } finally {
      h.cleanup();
    }
  }, 60000);

  // A rail with no valid position must be hidden, not parked on top of the controls it must
  // never cover. Without this rule a free band shorter than the rail would leave it running
  // into the persistent BL chip block, since the overlap test reads panels only, never chips.
  it('on a short viewport: a free band shorter than the rail HIDES it rather than laying it over the BL chips', async () => {
    const h = await mountAt(390);
    try {
      const rail = h.root.querySelector('.map-rail') as HTMLElement;
      const railH = railSizeOf(h.root);
      expect(railH, 'the rail must have a measurable height to make this case real').toBeGreaterThan(0);
      // The mount height does not reach the band: across mount heights of 520/420/320/260/220/180/150,
      // .map-content stays 600px and the band 423px. The band is shrunk here, on the host the
      // stack effect observes, which is the only lever that moves it.
      h.root.style.height = '140px';
      const short = await waitFor(() => {
        const b = freeBand(h.root);
        return b.bottom - b.top < railH;
      }, 4000);
      const band = freeBand(h.root);
      expect(short, `the shrunk host must give a band shorter than the rail (band ${Math.round(band.bottom - band.top)}, rail ${Math.round(railH)})`).toBe(true);
      const hidden = await waitFor(() => rail.hidden || rail.getBoundingClientRect().height === 0);
      expect(hidden, 'a rail that cannot fit its band is hidden').toBe(true);
      // And the property that matters to the user: nothing of the rail lies over a BL chip.
      const railRect = rail.getBoundingClientRect();
      for (const zone of Array.from(h.root.querySelectorAll('.map-chip-zone--bl, .map-chip-zone--br'))) {
        const z = (zone as HTMLElement).getBoundingClientRect();
        if (z.height === 0) continue;
        expect(intersects(railRect, z), 'the rail must not cover a BL/BR chip zone').toBe(false);
      }
    } finally {
      h.cleanup();
    }
  }, 40000);

  // --luc-rail-top must not be published from a fallback origin while the rail is hidden
  // (offsetParent is null then, and the origin falls back to parentElement). Hide the rail
  // with a sheet, close the sheet, and require the rail to come back in the band, not at
  // whatever offset a fallback origin produced.
  it('at 390: after a sheet hides the rail and closes again, the rail returns CENTRED in the band, not at a stale offset', async () => {
    const h = await mountAt(390);
    try {
      const rail = h.root.querySelector('.map-rail') as HTMLElement;
      // The tab used is the first chip whose sheet actually covers the rail (see the helper).
      const tab = await openSheetOverlappingRail(h.root, rail.getBoundingClientRect());
      expect(tab, 'some chip\'s sheet must overlap the rail at 390, or this witness proves nothing').toBeTruthy();
      clickAt(tab!);
      expect(await waitFor(() => rail.hidden || rail.getBoundingClientRect().height === 0), 'the sheet hides the rail').toBe(true);
      clickAt(tab!);
      expect(await waitFor(() => !rail.hidden && rail.getBoundingClientRect().height > 0), 'the rail returns').toBe(true);
      // The return is not instantaneous, and a fixed delay would sample the transient: the pass
      // that un-hides runs while the closing sheet is still in layout, so --luc-bl-stack-top reads
      // 102px for that pass and the rail lands 19px high; by 400ms the token is 65px and the rail
      // is back at its centred position. So poll until it settles.
      const settled = await waitFor(() => {
        const rr = rail.getBoundingClientRect();
        const b = freeBand(h.root);
        return Math.abs((rr.top - b.top) - (b.bottom - rr.bottom)) <= 2;
      }, 3000);
      const r = rail.getBoundingClientRect();
      const band = freeBand(h.root);
      const above = r.top - band.top;
      const below = band.bottom - r.bottom;
      expect(settled, `the rail settles centred after the sheet closes (above ${above}, below ${below})`).toBe(true);
      expect(above, 'the returned rail starts below the top chip zones').toBeGreaterThanOrEqual(-1);
      expect(below, 'the returned rail ends above the BL stack').toBeGreaterThanOrEqual(-1);
      expect(Math.abs(above - below), `re-centred on return (above ${above}, below ${below})`).toBeLessThanOrEqual(2);
    } finally {
      h.cleanup();
    }
  }, 60000);

  it('at 390: an open sheet reaches ABOVE the rail — the ceiling is the top chip zones, not the rail', async () => {
    const h = await mountAt(390);
    try {
      // Measured before the sheet opens: an open sheet hides the rail, and a hidden element
      // measures as a zero rect, which would turn the assertion below into
      // "sheetMax > host.bottom", which nothing can satisfy.
      const railBefore = (h.root.querySelector('.map-rail') as HTMLElement).getBoundingClientRect();
      const tab = Array.from(h.root.querySelectorAll<HTMLElement>('[role="tab"]'))
        .find((el) => (el.getAttribute('aria-label') ?? '').startsWith('Analysis layers')
          || (el.getAttribute('aria-label') ?? '').startsWith('Layers'));
      expect(tab, 'the Layers chip must exist at 390').toBeTruthy();
      clickAt(tab!);
      const opened = await waitFor(() => {
        const sh = h.root.querySelector('.sheet-host') as HTMLElement | null;
        return !!sh && sh.getBoundingClientRect().height > 0;
      });
      expect(opened, 'the sheet must open').toBe(true);
      const sheet = (h.root.querySelector('.sheet-host') as HTMLElement).getBoundingClientRect();
      const band = freeBand(h.root);
      const host = h.root.getBoundingClientRect();
      // The ceiling is not observable from a short sheet's top edge: this sheet never reaches
      // its cap, so sheet.top does not change when the rail moves. The ceiling lives in the
      // published max height, so that is what this reads.
      const maxRaw = getComputedStyle(h.root).getPropertyValue('--luc-bl-sheet-max');
      const sheetMax = parseFloat(maxRaw);
      expect(Number.isFinite(sheetMax), `the host publishes --luc-bl-sheet-max (got "${maxRaw}")`).toBe(true);
      // With the rail as ceiling a sheet could never grow past the rail's bottom edge; with
      // the top chip zones as ceiling it can. Compare the published max against the height a
      // rail ceiling would have allowed.
      expect(sheetMax, 'the sheet may grow past the rail — the rail is no longer the ceiling')
        .toBeGreaterThan(host.bottom - railBefore.bottom);
      expect(sheet.top, 'the sheet still ends below the top chip zones').toBeGreaterThanOrEqual(band.top - 1);
    } finally {
      h.cleanup();
    }
  }, 60000);

  // The notice is itself a BL stack lane, so staging it shrinks the free band and moves the
  // rail; and a hidden rail has a zero rect. The assertions below check those preconditions.
  it('at 390: a notice where the rail sits MOVES THE RAIL ABOVE IT — the rail does not end up underneath, and does not vanish', async () => {
    // The substituted state is staged (`vizState(true)`), so `.map-composite-downsampled`
    // mounts and the notice's resize is what this test measures.
    const h = await mountAt(390, 780, vizState(true));
    try {
      const rail = h.root.querySelector('.map-rail') as HTMLElement;
      // No sheet is opened here, deliberately. In this mount an open Layers sheet is 342 wide
      // and covers the rail (sheet right 370.7 vs rail left 353.3), so a hide would say nothing
      // about the notice. On the served list surface the sheet is 300 wide (right 328) and
      // leaves the rail clear; that geometry is not reachable from this location-surface mount.
      const railBefore = rail.getBoundingClientRect();
      expect(railBefore.width, 'the rail starts visible, with a real box').toBeGreaterThan(0);
      const notice = h.root.querySelector('.map-composite-downsampled') as HTMLElement | null;
      expect(notice, 'the coarse-tier notice must mount (state: substituted)').not.toBeNull();
      // The notice must be brought to the rail on both axes. Widening alone left it at y 662-683
      // against a rail at y 419-511; the notice's bottom is anchored by the stack token, so
      // growing its height extends it upward into the band. Its width is 247px here against 343px
      // on the served build, where it reaches the rail, so widening reproduces the served geometry.
      // The resize is itself part of the test: the notice is a watched member, so its resize must
      // trigger the re-measure. If the rail yielded to something the effect does not observe, it
      // could hide once and never come back.
      const n0 = notice!.getBoundingClientRect();
      // Move the notice, do not grow it. Growing its height raises the BL stack and drops the free
      // band below the rail's height, and the rail would then hide because it cannot fit, not
      // because of the notice. A transform moves the notice's rect without changing layout, so the
      // band is untouched and only the overlap rule can move the rail. The width change is what
      // re-triggers the observer (a transform resizes nothing).
      notice!.style.transform = `translateY(${Math.round(railBefore.top + railBefore.height / 2 - (n0.top + n0.height / 2))}px)`;
      notice!.style.width = `${Math.ceil(railBefore.right - n0.left) + 8}px`;
      const overlapped = await waitFor(() => intersects(notice!.getBoundingClientRect(), railBefore), 4000);
      const n = notice!.getBoundingClientRect();
      expect(overlapped, `the notice must cover where the rail sits, or hiding would prove nothing (notice ${Math.round(n.left)}-${Math.round(n.right)} x ${Math.round(n.top)}-${Math.round(n.bottom)}, rail ${Math.round(railBefore.left)}-${Math.round(railBefore.right)} x ${Math.round(railBefore.top)}-${Math.round(railBefore.bottom)})`).toBe(true);
      // The rail's reaction must come from the overlap rule, not from fit. If the band were
      // shorter than the rail it would hide for that reason and say nothing about the notice, so
      // assert the band still fits.
      const bandNow = freeBand(h.root);
      expect(bandNow.bottom - bandNow.top,
        `the free band must still fit the rail (band ${Math.round(bandNow.bottom - bandNow.top)}, rail ${Math.round(railBefore.height)}), so only the overlap rule can hide it`)
        .toBeGreaterThanOrEqual(railBefore.height);
      // Nothing else can explain the rail's movement.
      const sheet = h.root.querySelector('.sheet-host') as HTMLElement | null;
      expect(sheet === null || sheet.getBoundingClientRect().height === 0, 'no sheet is open in this witness').toBe(true);
      const panel = h.root.querySelector('.map-live-zoom-panel') as HTMLElement | null;
      expect(panel === null || panel.getBoundingClientRect().height === 0, 'no live-zoom panel is open in this witness').toBe(true);
      // The expected behaviour is that the rail moves up, not that it hides: at 390 the notice is
      // present in most states, so hiding would take the zoom controls away far more often than
      // intended. The band bottom follows the topmost visible lane member, so the rail rises above
      // the notice and no control sits under a disclosure.
      const rose = await waitFor(() => {
        const r = rail.getBoundingClientRect();
        return !rail.hidden && r.height > 0 && r.bottom <= notice!.getBoundingClientRect().top + 1;
      }, 4000);
      const rr = rail.getBoundingClientRect();
      const nn = notice!.getBoundingClientRect();
      expect(rose, `the rail rises ABOVE the notice instead of sitting under it or vanishing (rail ${Math.round(rr.top)}-${Math.round(rr.bottom)}, notice top ${Math.round(nn.top)}, hidden=${rail.hidden})`).toBe(true);
    } finally {
      h.cleanup();
    }
  }, 60000);
});
