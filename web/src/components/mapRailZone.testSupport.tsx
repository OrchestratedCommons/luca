// SPDX-License-Identifier: Apache-2.0
//
// Shared helpers for the map rail layout browser tests: the staged map state, the MapView
// mount, and rect measurement, hit-test and rail-size helpers.

import { vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import MapView from './MapView';
import '../lib/i18n';
import { getLocationDetail, getLocationPreflight } from '../api/endpoints';
import type { VizgridMapState } from '../hooks/useVizgridMap';

// Staged map state, read by the `useVizgridMap` mock in each test file.
export const stateOverride: { value: VizgridMapState | null } = { value: null };

/** A settled, served viz-grid state. `substituted` makes the server say it coarsened the
 *  answer, which is the one input the BL downsampled lane's notice reads
 *  (`MapLayers.showCoarseDisclosure`). */
export function vizState(substituted = false): VizgridMapState {
  return {
    status: 'ready',
    requestedFactor: 8,
    servedFactor: 8,
    servedZoom: 12,
    servedMode: 'max',
    nativeFactor: 1,
    merged: substituted,
    forcedReason: substituted ? 'envelope' : null,
    response: {
      state: substituted ? 'substituted' : 'served',
      served_factor: 8,
      layers: [],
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

/** Real-coordinate click: hit-test, then dispatch a bubbling click at the point, so a
 *  control that is not actually the topmost element at that point can never be clicked. */
export function clickAt(el: Element): Element | null {
  const { x, y } = center(el);
  const hit = document.elementFromPoint(x, y);
  if (hit) {
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
  }
  return hit;
}

/** Mount the real MapView (location surface) in a sized fixed container and wait for
 *  the rail and the TL chips to lay out. */
export async function mountMapView(): Promise<{ container: HTMLElement; root: HTMLElement; cleanup: () => void }> {
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
  } as never);
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => completeDetail(loc) as never);
  const container = document.createElement('div');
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
      location: { location_id: 42, name: 'Parcel 42', load_order: 1, status: 'ok', error: null, centroid_lat: 4.6, centroid_lon: -74.1, total_area_ha: 10, sbtn_area_ha: 5, jrc_area_ha: 5, sbtn_loss_ha: 1, jrc_loss_ha: 0, sbtn_loss_by_year: {}, jrc_loss_by_year: {}, driver_perm_agric_ha: 0, driver_hard_commod_ha: 0, driver_shift_cult_ha: 0, driver_logging_ha: 0, driver_wildfire_ha: 0, driver_settle_infra_ha: 0, driver_other_nat_ha: 0, dominant_driver: 'None', dominant_share: null, is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false },
      isOpen: true,
      onClose: () => {},
    } as never),
  );

  // The rail and the TL chips mount unconditionally; wait for both plus a laid-out map.
  const ok = await waitFor(() =>
    !!container.querySelector('.map-rail') &&
    !!container.querySelector('.map-chip-zone--tl') &&
    container.querySelectorAll('.map-rail-btn').length === 3 &&
    container.querySelectorAll('.map-chip-zone--tl [role="tab"]').length >= 1,
  );
  if (!ok) {
    reactRoot.unmount();
    container.remove();
    throw new Error('MapView did not settle: missing .map-rail or .map-chip-zone--tl chips');
  }
  const root = container.querySelector('.map-content') as HTMLElement | null;
  if (!root) {
    reactRoot.unmount();
    container.remove();
    throw new Error('MapView did not render .map-content (the token-supplying ancestor)');
  }
  return { container, root, cleanup: () => { reactRoot.unmount(); container.remove(); } };
}

/** The rail's height as laid out, or, when it is already hidden, the height its three
 *  buttons would occupy. A hidden element measures zero, so reading it while hidden
 *  would compare against 0 and pass on anything. */
export function railSizeOf(root: HTMLElement): number {
  const rail = root.querySelector('.map-rail') as HTMLElement | null;
  if (!rail) return 0;
  const h = rail.getBoundingClientRect().height;
  if (h > 0) return h;
  const btns = Array.from(root.querySelectorAll('.map-rail-btn'));
  const per = btns.length ? (btns[0] as HTMLElement).getBoundingClientRect().height : 0;
  return per > 0 ? per * btns.length : 84;
}

export function rectsOf(scope: HTMLElement, sel: string): DOMRect[] {
  return Array.from(scope.querySelectorAll(sel)).map((el) => (el as HTMLElement).getBoundingClientRect());
}
