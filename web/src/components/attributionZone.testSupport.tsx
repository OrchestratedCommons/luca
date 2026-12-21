// SPDX-License-Identifier: Apache-2.0
//
// Shared helpers for the attribution-zone layout browser tests: the staged map state, the
// MapView mount, the long-credits fixture, and rect measurement and hit-test helpers.

import { vi, expect } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import MapView from './MapView';
import { getLocationDetail, getLocationPreflight } from '../api/endpoints';
import type { VizgridMapState } from '../hooks/useVizgridMap';
import { syntheticLayer } from '../test/vizgridCellsFixture';

// Staged map state, read by the `useVizgridMap` mock in each test file.
export const stateOverride: { value: VizgridMapState | null } = { value: null };

/** A settled f8 response carrying every disclosure kind, so the Layers sheet renders the row notes and
 *  the density note the shipped surface renders. */
export function vizState(): VizgridMapState {
  return {
    status: 'ready',
    requestedFactor: 8,
    servedFactor: 8,
    servedZoom: 12,
    servedMode: 'max',
    nativeFactor: 1,
    merged: false,
    forcedReason: null,
    response: {
      state: 'served',
      served_factor: 8,
      layers: [
        syntheticLayer({ id: 'jrc', disclosure: 'not_captured' }),
        syntheticLayer({ id: 'sbtn', disclosure: 'partly_captured', version_date: '2024-01-01' }),
        syntheticLayer({ id: 'tcl', disclosure: 'pinned', density_exact: false }),
        syntheticLayer({ id: 'alerts', disclosure: 'pinned', density_exact: false }),
      ],
    } as never,
    chunks: {},
    veil: null,
    sessionOnly: false,
    error: false,
    refreshing: false,
    responseLocationId: 42,
    readiness: null,
  };
}

/** A real polygon (deg) near Bogotá — non-degenerate, so `compute2xBboxBounds`
 *  resolves a valid extent and the map surface becomes ready. */
export const GEOMETRY = {
  type: 'Polygon',
  coordinates: [[
    [-74.11, 4.59], [-74.09, 4.59], [-74.09, 4.61], [-74.11, 4.61], [-74.11, 4.59],
  ]],
};

/** A deliberately LONG multi-provider credit string: many providers, links, data
 *  sources — wide enough that it must WRAP inside the ~784px attribution bar. */
export const LONG_CREDITS =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors ' +
  '| Tiles &copy; <a href="https://www.esri.com">Esri</a> &copy; <a href="https://www.gf.org">GFW</a> ' +
  '&copy; <a href="https://www.planet.com">Planet</a> ' +
  '| Copernicus Sentinel data processed by ESA ' +
  '| Land cover &copy; <a href="https://esa.int">ESA</a> Climate Change Initiative ' +
  '| Forest loss &copy; <a href="https://earthenginepartners.appspot.com/science-2013-global-forest">Hansen/UMD/Google/USGS/NASA</a> ' +
  '| Boundary data &copy; <a href="https://www.naturalearthdata.com">Natural Earth</a>';

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(fn: () => boolean, timeout = 15000, interval = 100): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

export function completeDetail(id: number) {
  return {
    location_id: id,
    name: 'Parcel 42',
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

export function intersects(a: DOMRect, b: DOMRect): boolean {
  return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
}

export function center(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** Real-coordinate click: hit-test THEN dispatch a bubbling click at the point, so a
 *  control that is not the topmost element at that point can never be clicked. */
export function clickAt(el: Element): Element | null {
  const { x, y } = center(el);
  const hit = document.elementFromPoint(x, y);
  if (hit) {
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
  }
  return hit;
}

export function rectOf(scope: HTMLElement, sel: string): DOMRect {
  const el = scope.querySelector<HTMLElement>(sel);
  if (!el) throw new Error(`expected "${sel}" to be present in the surface`);
  return el.getBoundingClientRect();
}

export function assertNonDegenerate(r: DOMRect, what: string): void {
  expect(r.width, `${what} must have width (non-degenerate)`).toBeGreaterThan(0);
  expect(r.height, `${what} must have height (non-degenerate)`).toBeGreaterThan(0);
}

/** The measured --luc-attribution-height published onto .map-content. */
export function attributionHeightPx(scope: HTMLElement): number {
  const raw = scope.style.getPropertyValue('--luc-attribution-height').trim();
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : 0;
}

/** Mount the real MapView (location surface) in a sized fixed container and wait for
 *  the Leaflet attribution bar + the BL chip zone to lay out. */
export async function mountMapView(): Promise<{ container: HTMLElement; root: HTMLElement; cleanup: () => void }> {
  // Stage the grid state before the mount (the override is read on the first render).
  stateOverride.value = vizState();
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
  } as never);
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => completeDetail(loc) as never);
  const container = document.createElement('div');
  // This wrapper's width is not the constraint: `.map-content` is `width: 800px;
  // max-width: 90vw`, so the modal's width is set by the viewport. When width is what is
  // under test, drive page.viewport().
  container.style.width = '1200px';
  container.style.height = '1200px';
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  document.body.appendChild(container);

  const reactRoot = createRoot(container);
  reactRoot.render(
    React.createElement(MapView, {
      listId: 'list-1',
      location: { location_id: 42, name: 'Parcel 42', load_order: 1, status: 'ok', error: null, centroid_lat: 4.6, centroid_lon: -74.1, total_area_ha: 10, sbtn_area_ha: 5, jrc_area_ha: 5, sbtn_loss_ha: 1, jrc_loss_ha: 0, sbtn_loss_by_year: {}, jrc_loss_by_year: {}, driver_perm_agric_ha: 0, driver_hard_commod_ha: 0, driver_logging_ha: 0, driver_wildfire_ha: 0, driver_settle_infra_ha: 0, driver_other_nat_ha: 0, dominant_driver: 'None', dominant_share: null, is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false },
      isOpen: true,
      onClose: () => {},
    } as never),
  );

  const ok = await waitFor(() =>
    !!container.querySelector('.leaflet-control-attribution') &&
    !!container.querySelector('.map-chip-zone--bl') &&
    // BL holds no sheet tabs; its controls are the analysis-layers toggle, the resolution
    // chip and the zoom chip.
    container.querySelectorAll('.map-chip-zone--bl > button').length >= 1,
  );
  if (!ok) {
    reactRoot.unmount();
    container.remove();
    throw new Error('MapView did not settle: missing .leaflet-control-attribution or .map-chip-zone--bl');
  }
  const root = container.querySelector('.map-content') as HTMLElement | null;
  if (!root) {
    reactRoot.unmount();
    container.remove();
    throw new Error('MapView did not render .map-content (the heightPx-supplying ancestor)');
  }
  return { container, root, cleanup: () => { reactRoot.unmount(); container.remove(); } };
}

/** The bottom-left "ours" rects present on the surface (BL chips, chip tabs, and any
 *  downsampled banner / zoom indicator that are mounted). */
export function oursRects(root: HTMLElement): Array<{ what: string; rect: DOMRect }> {
  const out: Array<{ what: string; rect: DOMRect }> = [];
  // A selector that matches nothing is not a check. `push` asserts its selector matched
  // at least one node (mode 'required', the default), or is given an explicit mode:
  // 'optional' (legitimately absent in some states, e.g. sheet-host when closed or the
  // banner when the fixture is not in that state) or 'expectAbsent' (must not match,
  // e.g. the retired `.map-zoom-indicator`). Deleting or renaming a required selector
  // therefore cannot silently shrink the census while the layout assertions stay green.
  const push = (sel: string, what: string, mode: 'required' | 'optional' | 'expectAbsent' = 'required') => {
    const els = root.querySelectorAll<HTMLElement>(sel);
    const matched = els.length;
    if (mode === 'expectAbsent') {
      expect(matched, `${what}: expected selector ${sel} to match NOTHING (explicit expectAbsent)`).toBe(0);
      return;
    }
    if (mode === 'required') {
      expect(matched, `${what}: selector ${sel} matched nothing — the census would silently shrink`)
        .toBeGreaterThan(0);
    }
    els.forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) out.push({ what, rect: r });
    });
  };
  push('.map-chip-zone--bl', 'BL chip zone');
  // The BL row's members are controls, not tabs, so the row is measured by its buttons;
  // a `[role="tab"]` selector would match nothing and the census would shrink to the zone
  // box alone.
  push('.map-chip-zone--bl > button', 'BL chip');
  // The BR corner holds the Style and Configuration chips, which belong to the bottom
  // lane that must stay clear of the attribution bar; a census that skipped them could
  // report the bar as clear while that corner sat on it. The selector is required, so a
  // change that empties BR again must update this file.
  push('.map-chip-zone--br', 'BR chip zone');
  push('.map-chip-zone--br [role="tab"]', 'BR chip tab');
  // sheet-host is legitimately absent while every sheet is closed; its presence when
  // open is asserted separately by the sheet-open test.
  push('.sheet-host', 'sheet host', 'optional');
  // The banner renders only in the states that mount it; the tests for those states
  // assert its presence.
  push('.map-composite-downsampled', 'downsampled banner', 'optional');
  // The live zoom value is the disclosure chip in the BL row; the `.map-zoom-indicator`
  // class is gone from the surface, so it must be absent (an explicit expectAbsent, never
  // a silent drop).
  push('.map-zoom-indicator', 'zoom indicator (retired class)', 'expectAbsent');
  return out;
}

