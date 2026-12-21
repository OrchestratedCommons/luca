// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
// The view's corners come from Leaflet's own EPSG:3857 projection, the same projection
// the product's `view` arrives from (`map.getBounds` / `map.unproject`, MapLayers.tsx), so this file carries
// no degree or world-scale arithmetic of its own.
import L from 'leaflet';
import { LATTICE_PITCH_DEG, cellWindowWithRim, windowLatLngBounds } from './renderBands';
// @ts-ignore -- no type declarations for a tests/e2e helper, by design (it is suite-side, not product code).
import { InconclusiveStep, SURFACE_CONTAINERS, matchRequestSurface, __setVizgridWireForTests } from '../../../tests/e2e/vizgridWire.mjs';
import { PRODUCT_MODULES, foldOf, routeOnlyFold, drawerHoldsSixteenScene } from './vizgridSuiteHarness.testSupport';

__setVizgridWireForTests(PRODUCT_MODULES);

// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The history fold's own contract, proved without a served build.
//
// The fold (`foldSurfaceHistory`, `tests/e2e/vizgridWire.mjs`) replays the product's Auto-history write rule over the
// `viz/cells` entries of one named surface's window. Its failure modes are silent and dangerous: folding the list
// page's main map into the drawer's history restarts the hysteresis from another map's factor, and a history
// the fold cannot pin down must never be reported as a pass. So each rule below is exercised on synthetic recorder
// entries and surface counts, with a positive control (the drawer's own entries assert its answer) and a negative
// control (a deliberately wrong variant is reported, so the rule is shown able to fail).
//
// The product's own declarations are used, never restated: `RENDER_BAND_DEFAULTS[0].cell_px` is the switch
// and `HYSTERESIS_ZOOM_DEFAULT` is the hold, and the readiness identity comes from `readinessIdentity`.
// ══════════════════════════════════════════════════════════════════════════════════════════════════════════════

describe('the fold never takes in a different map’s response', () => {
  it('the second surface, the zoom-less entry and the foreign dpr are HISTORY-UNATTRIBUTABLE; the single-surface control asserts 16', async () => {
    // ── POSITIVE CONTROL: ONE surface, ONLY the drawer's own entries. z12 draws 16 (native is 0.29 device px there,
    // so the write is the SERVED 16), and at z13 the hysteresis window [12.5, 13.5] overlaps 16's band [11.78, 12.78].
    const clean = drawerHoldsSixteenScene();
    const cleanPayload = clean.respond({ zoom: 13, factor: 16, served: 16 });
    clean.endAt(cleanPayload);
    const ok = await foldOf(clean, 13);
    expect(ok.answer, 'the drawer’s own z12 entry holds 16 at z13').toBe(16);

    // ── THE TWO-SURFACE WINDOW IS STILL ATTRIBUTABLE. The Map dialog is mounted too, and its z14
    // Max-native entry (tagged to 'map-dialog' by its own per-request discriminator) would write Auto's 8 — a
    // response the drawer's own history never saw. The fold EXCLUDES it because it belongs to the OTHER surface, so
    // the drawer's own 16 stands; the old page-wide count would have refused or folded it.
    const two = drawerHoldsSixteenScene();
    two.count(1, 'map-dialog'); // the other surface's OWN pane count, never read as the drawer's
    two.readZoom(14);
    two.respond({ zoom: 14, factor: 1, served: 8, surface: 'map-dialog' }); // the other map's Max-native z14
    const twoPayload = two.respond({ zoom: 13, factor: 16, served: 16 });
    two.endAt(twoPayload);
    const attributed = await foldOf(two, 13);
    expect(attributed.answer, 'the other surface’s entry is excluded and the drawer’s own answer stands').toBe(16);
    // The drawer's z12 entry (seq 1) is folded; the map-dialog's z14 (seq 2) is excluded, and the drawer's z13 (seq
    // 3) is the window's END boundary, not an input.
    expect(attributed.entries.map((e: { seq: number }) => e.seq), 'only the drawer’s own in-window entry is folded').toEqual([1]);

    // NEGATIVE CONTROL: the route-only fold (inline, under another name) DOES fold the other map's entry and
    // answers 8 where the drawer holds 16, the exact false expectation the surface filter exists to avoid.
    const routeAnswer = await routeOnlyFold(two, 13);
    expect(routeAnswer, 'the route-only fold takes the other map’s z14 entry').toBe(8);
    expect(routeAnswer, 'and it is WRONG against the drawer’s own answer').not.toBe(ok.answer);

    // ── AN ENTRY WITH NO PER-REQUEST DISCRIMINATOR cannot be tied to the step surface. With a
    // second surface present and this entry unattributable, the fold reports HISTORY-UNATTRIBUTABLE — never a silent
    // inclusion and never a silent skip.
    const unattributable = drawerHoldsSixteenScene();
    unattributable.count(1, 'map-dialog'); // a second surface IS present in the window
    unattributable.readZoom(14);
    unattributable.respond({ zoom: 14, factor: 1, served: 8, surface: null }); // no discriminator on this entry
    const unattributablePayload = unattributable.respond({ zoom: 13, factor: 16, served: 16 });
    unattributable.endAt(unattributablePayload);
    const unattributableErr = await foldOf(unattributable, 13).then(() => null, (err: unknown) => err);
    expect(unattributableErr, 'an unattributable entry is never silently folded or skipped').toBeInstanceOf(InconclusiveStep);
    expect(String((unattributableErr as Error).message)).toContain('HISTORY-UNATTRIBUTABLE');
    expect(String((unattributableErr as Error).message)).toContain('no per-request surface discriminator');

    // ── AN ENTRY WITHOUT ZOOM is unattributable (the request cannot be tied to a settled zoom).
    const noZoom = drawerHoldsSixteenScene();
    noZoom.respond({ zoom: null, factor: 16, served: 16 });
    const noZoomPayload = noZoom.respond({ zoom: 13, factor: 16, served: 16 });
    noZoom.endAt(noZoomPayload);
    const noZoomErr = await foldOf(noZoom, 13).then(() => null, (err: unknown) => err);
    expect(noZoomErr).toBeInstanceOf(InconclusiveStep);
    expect(String((noZoomErr as Error).message)).toContain('HISTORY-UNATTRIBUTABLE');
    expect(String((noZoomErr as Error).message)).toContain('carries no zoom');

    // ── AN ENTRY WITH A FOREIGN DPR is unattributable (it is another display's read).
    const foreign = drawerHoldsSixteenScene();
    foreign.respond({ zoom: 12, factor: 16, served: 16, entryDpr: 3 });
    const foreignPayload = foreign.respond({ zoom: 13, factor: 16, served: 16 });
    foreign.endAt(foreignPayload);
    const foreignErr = await foldOf(foreign, 13).then(() => null, (err: unknown) => err);
    expect(foreignErr).toBeInstanceOf(InconclusiveStep);
    expect(String((foreignErr as Error).message)).toContain('HISTORY-UNATTRIBUTABLE');
    expect(String((foreignErr as Error).message)).toContain('dpr 3');

    // ── A FRACTIONAL ZOOM is unattributable too: the settled zoom is integral (Leaflet's default snap of 1).
    const fractional = drawerHoldsSixteenScene();
    fractional.respond({ zoom: 12.6, factor: 16, served: 16 });
    const fractionalPayload = fractional.respond({ zoom: 13, factor: 16, served: 16 });
    fractional.endAt(fractionalPayload);
    const fractionalErr = await foldOf(fractional, 13).then(() => null, (err: unknown) => err);
    expect(fractionalErr).toBeInstanceOf(InconclusiveStep);
    expect(String((fractionalErr as Error).message)).toContain('non-integer zoom 12.6');

    // ── AND A WINDOW WITH NO SURFACE-COUNT READING AT ITS START is unattributable (could-not-look, never a pass).
    const blind = drawerHoldsSixteenScene();
    blind.surfaceCounts.length = 0;
    const blindPayload = blind.respond({ zoom: 13, factor: 16, served: 16 });
    blind.endAt(blindPayload);
    const blindErr = await foldOf(blind, 13).then(() => null, (err: unknown) => err);
    expect(blindErr).toBeInstanceOf(InconclusiveStep);
    expect(String((blindErr as Error).message)).toContain('no surface-count reading for the drawer surface');
  }, 30000);

  it('the per-request discriminator attributes a request to exactly one surface container; zero or two matches are null', () => {
    // The two real surfaces' container sizes (drawer 500x320, dialog 800x536). The request bbox is reconstructed
    // from the PRODUCT's own construction — the view snapped to the `factor` lattice and grown by one rim cell each
    // side (`useVizgridMap.ts:846-849`, `cellWindowWithRim` + `windowLatLngBounds`) — so the test reads the matcher's
    // rule rather than a hand-picked bbox. The view itself is the visible viewport at the map's zoom, projected by
    // LEAFLET: `L.CRS.EPSG3857` unprojects the four pixel corners of a viewport centred on the map's centre.
    const crs = L.CRS.EPSG3857;
    const requestBboxFor = (width: number, height: number, zoom: number, factor: number): number[] => {
      const centre = crs.latLngToPoint(L.latLng(0, 0), zoom);
      const nw = crs.pointToLatLng(centre.subtract(L.point(width / 2, height / 2)), zoom);
      const se = crs.pointToLatLng(centre.add(L.point(width / 2, height / 2)), zoom);
      const view: [number, number, number, number] = [nw.lng, se.lat, se.lng, nw.lat];
      const [[south, west], [north, east]] = windowLatLngBounds(cellWindowWithRim(view, factor), factor);
      return [west, south, east, north];
    };
    const surfaces = [
      { id: 'drawer', width: 500, height: 320 },
      { id: 'map-dialog', width: 800, height: 536 },
    ];
    const match = (width: number, height: number, zoom: number, factor: number) => matchRequestSurface({
      bbox: requestBboxFor(width, height, zoom, factor), zoom, factor, surfaces, latticePitchDeg: LATTICE_PITCH_DEG,
    });
    expect(match(500, 320, 13, 8)).toBe('drawer');
    expect(match(800, 536, 13, 8)).toBe('map-dialog');
    expect(match(500, 320, 16, 1)).toBe('drawer'); // a native Max request at a coarser factor
    expect(match(800, 536, 14, 1)).toBe('map-dialog');
    // ZERO match: a bbox that belongs to no mounted container (a stale request, or a page whose surfaces changed).
    expect(match(640, 400, 13, 8)).toBeNull();
    // TWO matches: two surfaces of the same size are INDISTINGUISHABLE, so the request is unattributable.
    expect(matchRequestSurface({ bbox: requestBboxFor(500, 320, 13, 8), zoom: 13, factor: 8, surfaces: [surfaces[0], { id: 'twin', width: 500, height: 320 }], latticePitchDeg: LATTICE_PITCH_DEG })).toBeNull();
    // An absent bbox, zoom, factor or lattice pitch can never be attributed.
    expect(matchRequestSurface({ bbox: null, zoom: 13, factor: 8, surfaces, latticePitchDeg: LATTICE_PITCH_DEG })).toBeNull();
    expect(matchRequestSurface({ bbox: requestBboxFor(500, 320, 13, 8), zoom: Number.NaN, factor: 8, surfaces, latticePitchDeg: LATTICE_PITCH_DEG })).toBeNull();
    expect(matchRequestSurface({ bbox: requestBboxFor(500, 320, 13, 8), zoom: 13, factor: null, surfaces, latticePitchDeg: LATTICE_PITCH_DEG })).toBeNull();
    expect(matchRequestSurface({ bbox: requestBboxFor(500, 320, 13, 8), zoom: 13, factor: 8, surfaces, latticePitchDeg: null })).toBeNull();
    // POSITIVE CONTROL: the SURFACE_CONTAINERS map names the drawer and the dialog by PRODUCT selectors.
    expect(Object.keys(SURFACE_CONTAINERS).sort()).toEqual(['drawer', 'map-dialog', 'overlay']);
    expect(SURFACE_CONTAINERS.drawer).toContain('drawer-boundary-map');
    expect(SURFACE_CONTAINERS['map-dialog']).toContain('data-surface="location"');
  });
});
