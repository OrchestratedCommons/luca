// SPDX-License-Identifier: Apache-2.0

import { expect, vi } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../node_modules/leaflet/dist/leaflet.css';
import '../styles/tokens.css';
import '../styles/MapView.css';
import '../styles/MapLayers.css';
import MapView from './MapView';
import { getLocationDetail, getLocationPreflight } from '../api/endpoints';
import type { VizgridMapState } from '../hooks/useVizgridMap';

export const stateOverride = { value: null as VizgridMapState | null };

/**
 * A settled viz-grid state. `substituted` makes the server say it coarsened the answer, which
 * mounts the BL downsampled lane's notice (`MapLayers.showCoarseDisclosure`).
 */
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

export function center(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** True when `el` (or a descendant) is the topmost element at its own centre. */
export function isTopmostAt(el: Element): boolean {
  const { x, y } = center(el);
  const hit = document.elementFromPoint(x, y);
  return hit !== null && (hit === el || el.contains(hit));
}

/** Real-coordinate click: hit-test THEN dispatch a bubbling click at the point. */
export function clickAt(el: Element): Element | null {
  const { x, y } = center(el);
  const hit = document.elementFromPoint(x, y);
  if (hit) {
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
  }
  return hit;
}

/**
 * Name what the hit test hit. A bare `expected false to be true` cannot tell an occluder from an
 * off-viewport centre (`elementFromPoint` returns null there), and the failure screenshot is
 * taken after unmount, so it is blank; the message names the element or the geometry.
 */
export function describeHit(hit: Element | null, el: Element): string {
  const { x, y } = center(el);
  const where = `centre (${Math.round(x)}, ${Math.round(y)}) in a ${window.innerWidth}x${window.innerHeight} viewport`;
  if (hit === null) return `nothing: elementFromPoint returned null at ${where} (off-viewport?)`;
  const cls = typeof hit.className === 'string' && hit.className.trim() ? `.${hit.className.trim().split(/\s+/).join('.')}` : '';
  return `<${hit.tagName.toLowerCase()}${cls}> at ${where}`;
}

export function assertNonDegenerate(r: DOMRect, what: string): void {
  expect(r.width, `${what} must have width (non-degenerate)`).toBeGreaterThan(0);
  expect(r.height, `${what} must have height (non-degenerate)`).toBeGreaterThan(0);
}

/**
 * Run a function and return the failure message ('' if it passes): proves an assertion goes red
 * and captures the exact failure text.
 */
export function captureFailure(fn: () => void): string {
  try { fn(); return ''; } catch (e) { return e instanceof Error ? e.message : String(e); }
}

export const LOCATION = {
  location_id: 42, name: 'Parcel 42', load_order: 1, status: 'ok', error: null,
  centroid_lat: 4.6, centroid_lon: -74.1, total_area_ha: 10, sbtn_area_ha: 5, jrc_area_ha: 5,
  sbtn_loss_ha: 1, jrc_loss_ha: 0, sbtn_loss_by_year: {}, jrc_loss_by_year: {},
  driver_perm_agric_ha: 0, driver_hard_commod_ha: 0, driver_logging_ha: 0, driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0, driver_other_nat_ha: 0, dominant_driver: 'None', dominant_share: null,
  is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false,
};

/**
 * Mount the real MapView (location surface) in a sized fixed container and wait for the BL chip
 * zone and the standalone toggle chip to lay out.
 */
export async function mountMapView(
  width: number,
  state: VizgridMapState | null = null,
): Promise<{ container: HTMLElement; cleanup: () => void }> {
  // Stage the grid state before the mount (the override is read on the first render). A null state
  // leaves the real hook in place, which is what every test that does not measure the notice wants.
  stateOverride.value = state;
  vi.mocked(getLocationPreflight).mockResolvedValue({
    est_bytes: 1, budget_bytes: 10, state: 'within', cell_count: 2, n_datasets: 4,
  } as never);
  vi.mocked(getLocationDetail).mockImplementation(async (_id: unknown, loc: number) => completeDetail(loc) as never);
  const container = document.createElement('div');
  container.style.width = `${width}px`;
  container.style.height = '1200px';
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  document.body.appendChild(container);

  const reactRoot = createRoot(container);
  reactRoot.render(
    React.createElement(MapView, {
      listId: 'list-1',
      location: LOCATION,
      isOpen: true,
      onClose: () => {},
    } as never),
  );

  const ok = await waitFor(() =>
    !!container.querySelector('.map-chip-zone--bl') &&
    !!container.querySelector('.map-chip-zone--bl .zarr-master-chip'),
  );
  if (!ok) {
    reactRoot.unmount();
    container.remove();
    throw new Error(`MapView did not settle at width ${width}: no BL zone or standalone toggle chip`);
  }
  // The chip block and the BL toast lane settle a frame apart: the stack effect republishes the lane
  // tokens on the next animation frame, so for one frame after the block moves a toast (e.g. "Loading
  // map grid…") can sit over the chip. Wait, bounded, until the chip is topmost at its centre. A lasting
  // occlusion is not hidden: the wait gives up and the test's own hit assertion reports the occluder.
  const chip = container.querySelector('.map-chip-zone--bl .zarr-master-chip')!;
  await waitFor(() => isTopmostAt(chip), 5000, 16);
  return { container, cleanup: () => { reactRoot.unmount(); container.remove(); } };
}

/** The standalone toggle chip inside the BL zone. */
export function toggleChip(container: HTMLElement): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>('.map-chip-zone--bl .zarr-master-chip');
  if (!el) throw new Error('standalone toggle chip (.zarr-master-chip) not present in the BL zone');
  return el;
}

/**
 * The block's chip tabs (role=tab), for the styling positive control and for opening a sheet by
 * its own tab.
 *
 * The bottom-left zone holds no sheet chips (its members are the analysis-layers toggle, the
 * resolution chip and the zoom chip, which are slots, not tabs), so a BL-scoped tab lookup would
 * match nothing and every positive control built on it would fail as `undefined`. What these
 * tests need is a real neighbouring chip of the same chip vocabulary (the background, colour and
 * border the shared `.map-chip-zone` rules give every tab), and that vocabulary is
 * zone-independent. The chip's own placement is checked in `mapChipPlacement.test.tsx`.
 */
export function chipTabs(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.map-chip-zone [role="tab"]'));
}

export function zoomChip(container: HTMLElement): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>('.map-chip-zone--bl .map-live-zoom-chip');
  if (!el) throw new Error('live-zoom chip (.map-live-zoom-chip) not present in the BL zone');
  return el;
}

export function intersectsRect(a: DOMRect, b: DOMRect): boolean {
  return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
}

/** Minimum edge-to-edge gap between two rects (0 if they overlap). */
export function edgeGap(a: DOMRect, b: DOMRect): number {
  const horiz = Math.max(a.left, b.left) - Math.min(a.right, b.right);
  const vert = Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom);
  return Math.max(horiz, vert, 0);
}

// The declared-lane-slot probe. A custom property is only a token until something uses it:
// `getComputedStyle(mc).getPropertyValue('--luc-zone-bl-...')` returns the substituted string
// (e.g. 'calc(24px + 200px + round(up, 96px + 48px, 48px))'), never a length. A real property
// forces resolution: appending a 1x1 absolutely-positioned throwaway div whose
// `bottom: var(--luc-zone-bl-<LANE>)` makes `getComputedStyle(probe).bottom` resolve to a px
// value (round(up, ...) and all). This reads a declared lane slot even when no element for that
// lane ever renders, so a never-mounted lane can fail the check.
//
// Sentinel: the regex path must never silently accept a deleted or misspelled token.
// `bottom: var(--nope)` is invalid at computed-value time, bottom becomes `auto`, and the used
// value comes from the container (e.g. 599px), so a deleted declaration returns a plausible
// measurement indistinguishable from a real one. A lane offset is never negative, so a `-99999px`
// sentinel fallback makes the wrong reading unrepresentable rather than merely findable.
export const LANE_SENTINEL = -99999;

// The disclosure lanes declared above the chip lane (--luc-zone-bl-chip, the panel's own row, is
// excluded: its invariance is asserted separately). The downsampled lane is the lowest declared
// slot and carries the collapse witness below.
//
// Every declared slot is asserted to be at least one stack gap clear of the panel at both widths,
// and the lowest slot must start exactly one gap above the panel (the collapse witness).
export const DECLARED_BL_LANES: Array<{ token: string; what: string; wrapBlemish?: boolean }> = [
  { token: '--luc-zone-bl-downsampled', what: 'downsampled' },
  { token: '--luc-zone-bl-toast', what: 'toast' },
  { token: '--luc-zone-bl-google-error', what: 'google-error' },
  { token: '--luc-zone-bl-tile-error', what: 'tile-error' },
];

/**
 * Resolve a declared BL lane slot to a viewport bottom offset (px) by forcing the token through a
 * real property on a probe div of the given height inside `.map-content`. A `-99999px` sentinel
 * fallback makes a deleted/misspelled token unrepresentable: the caller throws rather than
 * comparing a plausible-but-wrong measurement. The probe is appended then removed, so it never
 * disturbs the real layout or the census.
 */
export function declaredBottomAtHeight(mapContent: HTMLElement, token: string, probeHeightPx: number): number {
  const probe = document.createElement('div');
  probe.style.position = 'absolute';
  probe.style.width = '1px';
  probe.style.height = `${probeHeightPx}px`;
  // The sentinel fallback: a missing/misspelled token yields exactly -99999px, which a lane offset
  // can never legitimately be.
  probe.style.bottom = `var(${token}, ${LANE_SENTINEL}px)`;
  probe.style.left = '0';
  mapContent.appendChild(probe);
  try {
    const px = getComputedStyle(probe).bottom;
    const m = /^(-?[\d.]+)px$/.exec(px);
    if (!m) throw new Error(`lane token ${token} did not resolve to a px length: '${px}'`);
    return parseFloat(m[1]);
  } finally {
    probe.remove();
  }
}

/**
 * Read a declared lane slot at two probe heights and require stability. A collapsed read
 * (`bottom: auto`) moves with probe geometry (a real token does not): a declared-but-invalid token
 * (e.g. `calc()` with unsupported `ceil()`, or a non-length) tracks the probe height and yields
 * different values, while a real `<length>` token is indifferent to it. The sentinel catches a
 * missing name; stability catches a token that exists but holds an invalid value. Observed in
 * headless Chromium: good token 224/224 stable; invalid ceil() 599/597 moves; a lane whose
 * legitimate offset is 599px is 599/599 stable and correctly not flagged.
 */
export function declaredLaneBottom(mapContent: HTMLElement, token: string): number {
  const a = declaredBottomAtHeight(mapContent, token, 1);
  const b = declaredBottomAtHeight(mapContent, token, 3);
  if (a === LANE_SENTINEL) {
    throw new Error(`lane token ${token} is NOT DECLARED (or is misspelled) — sentinel ${LANE_SENTINEL}px returned`);
  }
  if (a !== b) {
    throw new Error(`lane token ${token} is DECLARED but INVALID — collapsed to auto (${a}px at height 1 vs ${b}px at height 3)`);
  }
  return a;
}

/** The live-zoom panel's declared lane-slot top edge (viewport y), from a probe div. */
export function declaredLaneTop(mapContent: HTMLElement, token: string): number {
  const bottom = declaredLaneBottom(mapContent, token);
  // A bottom-anchored slot of ZERO height sits at (map bottom - bottom offset).
  return mapContent.getBoundingClientRect().bottom - bottom;
}

/**
 * The stack gap, read from the CSS the measured stack reads, then held to its expected value, so
 * a changed token cannot silently re-define the rule.
 */
export function stackGapPx(mapContent: HTMLElement): number {
  const gap = parseFloat(getComputedStyle(mapContent).getPropertyValue('--luc-bl-stack-gap'));
  expect(Number.isFinite(gap), '--luc-bl-stack-gap must resolve on .map-content').toBe(true);
  expect(gap, 'the stack gap is 8px').toBe(8);
  return gap;
}

// The declared-lane-slot check as one reusable predicate shared by the wrapped and desktop
// describes, so the rule is asserted at both widths. Every declared slot must be at least one
// stack gap clear of the panel, and the lowest slot must start exactly one gap above it
// (denominator 4).
export function assertDeclaredLaneGaps(
  mapContent: HTMLElement,
  panelRect: DOMRect,
  mode: 'wrapped' | 'unwrapped',
): number {
  // Positive control: at least one declared lane must resolve to a real, positive offset before any
  // comparison. A lane set where every token is missing or misspelled would otherwise pass
  // vacuously (each sentinel throws).
  const controlLane = declaredLaneBottom(mapContent, '--luc-zone-bl-downsampled');
  expect(controlLane, 'positive control: a declared lane must resolve to a positive offset').toBeGreaterThan(0);
  const gapPx = stackGapPx(mapContent);

  const gaps: Array<{ what: string; gap: number; wrapBlemish?: boolean }> = [];
  for (const lane of DECLARED_BL_LANES) {
    const laneTop = declaredLaneTop(mapContent, lane.token);
    // The panel is position:absolute, bottom:100% of the chip zone (opens upward): the panel's top
    // edge is at panelRect.top, and the declared lane slots sit higher on screen (smaller y). The
    // clear edge-to-edge gap is therefore (panelRect.top - laneTop). A positive gap = slot above the
    // panel; a negative one = overlap (a real defect).
    const gap = panelRect.top - laneTop;
    gaps.push({ what: lane.what, gap, wrapBlemish: lane.wrapBlemish });
    expect(gap,
      `declared-slot (${mode}): the panel must be >= ${gapPx}px clear of the DECLARED ${lane.what} lane slot (gap ${gap.toFixed(1)}px)`)
      .toBeGreaterThanOrEqual(gapPx - 0.5);
  }

  // The collapse witness: a slot 48px away satisfies ">= 8"; the requirement is that the stack
  // starts one gap above the panel. The lowest declared slot must sit within a rounding pixel of
  // exactly one gap.
  const lowest = gaps[0];
  expect(lowest.gap,
    `collapse (${mode}): the lowest declared slot (${lowest.what}) must start ONE gap above the panel, not a pitch (gap ${lowest.gap.toFixed(1)}px, stack gap ${gapPx}px)`)
    .toBeLessThanOrEqual(gapPx + 1.5);

  const asserted = gaps;
  const expected = DECLARED_BL_LANES.length;
  expect(asserted.length, `denominator: expected ${expected} declared lanes asserted (${mode}); got ${asserted.length}`).toBe(expected);

  const smallest = Math.min(...asserted.map((g) => g.gap));
  console.log(`[lane gaps] ${mode} declared-slot DENOMINATOR: ${asserted.length} declared lanes asserted, smallest gap ${smallest.toFixed(1)}px; gaps:`, gaps);
  return smallest;
}

