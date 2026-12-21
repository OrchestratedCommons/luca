// SPDX-License-Identifier: Apache-2.0
//
// True-geometry paint of the analysis grid on a SERVED build, in real Chromium (Playwright), on PRODUCED IMAGE
// CONTENT (getImageData of the composite-grid canvas). Presence is carried by the painted pixels alone: every cell
// paints exactly its projected bounds at every zoom and cell detail; no minimum footprint, painted-quad snap,
// structural stroke, alpha lift or luma shift.
//
//   node tests/e2e/presence-paint.e2e.mjs            # against BASE_URL (default http://127.0.0.1:8000)
//   E2E_GOLDEN=1 ...                                 # ALSO compare the observable-3 captures against tests/e2e/golden/
//   E2E_WRITE_GOLDEN=1 ...                           # (re)write the golden hashes from this run
//
// Exit 0 = every step passed; 1 = a step failed (named); 2 = INCONCLUSIVE - setup failed, a payload-backed step's
// precondition was not produced, the canvas anchor the cell-scoped held form needs was not produced, or a PDF step was
// refused by the served drawer's capture-readiness check after the tile wait and four retries (named with the
// refusal; never a pass). A precondition refusal is never a PASS and prints, in the forms the code actually emits:
//   `PRECONDITION-NOT-PRODUCED <step> - served factor <f>, chunks <n>, cells <c>`  (a Max step whose native payload
//   the page was served COARSER by the envelope), or
//   `PRECONDITION-NOT-PRODUCED <step> - no <route> payload recorded after watermark <n> answering <filter>`  (no
//   payload at all was produced for the step), or
//   `PRECONDITION-NOT-PRODUCED <step> - no enabled factor reaches one device pixel at zoom <z>: ...`  (the zoom
//   floor, where the rule has no claim to derive), or
//   `PRECONDITION-NOT-PRODUCED <step> - no canvas anchor: ...`  (the page did not render the location's own AOI
//   boundary, so the projected cell rectangles cannot be placed on the canvas), or
//   `PRECONDITION-NOT-PRODUCED <step> - no on-canvas positive cell`  (every positive cell of the payload lies
//   entirely outside the composite canvas's extent, so the held form would measure nothing: a vacuous measurement,
//   not a product verdict).
// The zoom-in state at zoom <= 8 is NOT a no-verdict on the GLOBAL route: section C ASSERTS it there (the caption
// shows and no grid request is made for that zoom), so a correct build can reach RESULT: PASS / exit 0. On the
// LEGACY `/grid` route that assertion is skipped: that lane serves and paints the sbtn positives at z8, and nothing
// in the served frontend says the legacy dialog also stops requesting at zoom <= 8, so asserting it there would fail
// a correct build. `run.sh` records `smoke=inconclusive rc=2` and keeps the deploy. WRITES NOTHING to the served
// settings.
//
// This suite runs on the shared harness `tests/e2e/vizgridWire.mjs` and keeps no copy of `requireStepPayload` /
// `claimForPayload` / `expectedStepOutcome` / `createPayloadRecorder` / `readCellDetailChoice` /
// `chooseCellDetail`; those are imported. In particular:
//   * the watermark is taken PER STEP, immediately before that step's OWN zoom change, never once before the dialog
//     opens, so the opening view's Auto payload and every transit payload precede it;
//   * the expected reason is the harness derivation (`expectedStepOutcome` -> the rule's own `reason`), never a
//     hard-coded sub-pixel; an envelope outcome at a native step prints PRECONDITION-NOT-PRODUCED and is
//     INCONCLUSIVE, the same path section A uses;
//   * section C seeds the 60% opacity it asserts at, so its pixels at the authored alpha are > 0;
//   * every mode CHANGE goes through the harness's `chooseCellDetail` (which reads the chip's choice with
//     `readCellDetailChoice`, the one reading), so a forced (aria-disabled) chip reads as the Max CHOICE and is never
//     clicked. The suite imports no helper it does not call.
//
// History fold: every step's expected REQUEST factor is the harness's history fold (`foldSurfaceHistory`) over THIS
// surface's OWN window (the surface's mount mark to the step's payload), with the SERVED tier switch and hold window
// and the product's own readiness identity, so the expectation is never a literal and never read before the payload.
// The fold is attributed to ONE surface: the suite records mount marks, mode marks, surface-count readings and zoom
// readings through `createSurfaceTracker`, and a window whose count is not 1, or that carries a mount mark of its
// own, ends INCONCLUSIVE (exit 2), never a FAIL and never a PASS. Every projected cell rectangle is also CLIPPED to
// the canvas extent: a cell with no on-canvas area is dropped, and a step with none left exits 2 on
// `PRECONDITION-NOT-PRODUCED <step> - no on-canvas positive cell` instead of passing on a vacuous census.
//
// THE DENOMINATOR IS THE PAYLOAD THE PAGE WAS SERVED: the page reads the GLOBAL grid
// (`viz-status -> viz/ensure -> viz/cells`, the u16 wire), whose chunks are decoded by the repository's one decoder
// `web/src/lib/vizgridWire.ts` (loaded from source through `tests/e2e/vizgridWire.mjs`, so there is no decode logic
// here). The grid store is the only map path, so there is one route: the selector is handed it explicitly and a step
// is never answered by whichever payload happens to arrive first.
//
// THE ORACLE is Leaflet's own projection: EPSG:3857 `project(latlng, zoom)` ROUNDED per corner (Map.latLngToLayerPoint
// `_round`), so a cell's painted rectangle is [round(X(west)), round(X(east))) x [round(Y(north)), round(Y(south))) and
// the expected painted-pixel count for one visible layer is the size of the UNION of those integer rectangles over the
// layer's positive cells, computed here from the SAME grid payload the page requests. Integer-aligned rectangles
// rasterise with no antialiasing, so every painted pixel carries EXACTLY the authored alpha: no pixel above it (no
// double paint / lattice), no pixel below it (no stroke, no antialiased edge).
//
// THE CANVAS ANCHOR: the composite pane's canvas is a Leaflet canvas renderer, so its pixel (0,0) is the renderer's
// own layer point `b.min` (`Canvas._update`: `setPosition(container, b.min)` then `ctx.translate(-b.min.x,
// -b.min.y)`), and a layer point is `round(project(latlng)) - pixelOrigin` (`Map.latLngToLayerPoint`). The page renders
// the LOCATION'S OWN AOI boundary as an SVG path (`.map-aoi-boundary-outline`) whose `d` coordinates ARE the layer
// points of the geometry this suite already fetched for the golden key (Leaflet's SVG `pointsToPath` writes `_parts`,
// the ring's layer points). That path is therefore a known geographic anchor: with `P0` the projection of the
// geometry's first vertex and `v0` the path's first coordinate, `pixelOrigin = P0 - v0`; the SVG's `viewBox` min IS the
// canvas's `b.min` (both renderers use the same map size and Leaflet's default 0.1 padding, which the canvas/SVG page
// rects being equal confirms), so `canvasPixel(P) = P - P0 + v0 - canvasPage + svgPage - viewBoxMin`. The anchor is
// VERIFIED, never assumed: EVERY coordinate of the path must be a translated projected vertex of that geometry
// (Leaflet's `smoothFactor` only DROPS vertices, never adds one) and exactly ONE path must pass, or the step reaches NO
// VERDICT. The cell-scoped held form counts pixels ONLY inside those rectangles.
//
// Observables, location "161" of the property-selected fixture list (E2E_LOCATION_NAME), layers at 60% opacity, ONE
// layer visible at a time:
//   1. zoom 14 Max: the payload's own paint check. On the legacy `/grid` payload the EXACT union (painted ==
//      projected union, over == 0, partial == 0); on the GLOBAL payload the census counts ONLY pixels INSIDE the
//      positive cells' projected rectangles, asserts EVERY positive cell paints and asserts EVERY pixel of the
//      projected union is painted at >= the authored alpha. The footprint veil (0.3 -> 77) and the mapped-area edge
//      fringe OUTSIDE the rectangles cannot satisfy either arm. (Global Max z14 serves 1x.)
//   2. zoom 13 Max: the MERGED side. The rule serves a coarser factor there, the control reads Auto resolution with
//      the derived reason, and the merged held form runs (every positive cell paints). The 1x exact-union equality
//      CANNOT hold on a merged payload and is NOT asserted here.
//   4. zoom 14 Max, the sparse layer (sbtn, one 8-isolated positive): the same paint check (no growth), and the
//      ISOLATED positive is asserted to paint like every other cell (its own rectangle holds >= 1 authored pixel).
//      (1/2/4 ALSO run at zoom 15 Max, where the global path serves 1x: the '3-control' loop.)
//   3. zoom 15 Max and Auto 13/14/15 (default layer settings): canvas hash + paint count recorded; compared to the
//      stored golden when E2E_GOLDEN=1
//   7. REGRESSION CONTROL - Auto, sbtn only @60%, zooms 8..15: on the legacy `/grid` payload the exact union is
//      asserted (painted == projected union, over == 0, partial == 0); on the GLOBAL payload the held form counts
//      ONLY pixels inside the positive cells' projected rectangles (every positive cell paints, the isolated
//      positive included, and every pixel of the projected union is painted at >= the authored alpha). At zoom <= 8
//      on the GLOBAL route the map draws no cells: the zoom-in state is shown and NO grid request is made for that
//      zoom, an assertion that PASSES, never a no-verdict. On the legacy `/grid` route z8 keeps its payload-backed
//      paint step.
//   8. PDF (Details drawer): the disclosure is PRESENT iff Max AND the served pitch is under one device pixel,
//      DERIVED from the payload the page used (on the global path Max z13 serves a coarse factor: ABSENT). On the
//      GLOBAL route the PRESENT arm is UNREACHABLE (the rule always serves a factor clearing the draw floor), so
//      observable 8 asserts ABSENT on the served build; the PRESENT case is held in the browser lane
//      (`pdfExportDisclosure.browser.test.tsx`) and by the derived-pitch rule itself.
//   5. the PDF at Max zoom 14 is produced from the same capture root (two image XObjects); its disclosure follows
//      the SAME derived rule as 8 (at DPR 1 Max z14 is native, so the derived expectation is ABSENT).

import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { FIXTURE_REQUIRED_LOCATIONS, selectFixtureList, gotoListById } from './fixture-list.mjs';
import {
  cellDetailChip,
  chooseCellDetail,
  claimForPayload,
  createPayloadRecorder,
  createSurfaceTracker,
  expectedResolution,
  expectedStepOutcome,
  foldSurfaceHistory,
  GRID_PAYLOAD_RE,
  InconclusiveStep,
  loadVizgridWire,
  positiveCellBounds,
  preconditionNotProducedMessage,
  readinessIdentity,
  requireStepPayload,
  resolutionCopy,
  servedFactor,
  servedFactorLabel,
  servedPitchDevicePx,
  tierFactorsFromMeta,
} from './vizgridWire.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
// the list is chosen by PROPERTY (COMPLETE, >= 200 locations, carries 161 and 243) — never by name (fixture-list.mjs)
const MIN_LOCATIONS = Number(process.env.E2E_MIN_LOCATIONS || '200');
const LOCATION_NAME = process.env.E2E_LOCATION_NAME || '161';
const HEADLESS = process.env.E2E_HEADED !== '1';
const GOLDEN_FILE = path.join(here, 'golden', 'presence-paint.json');
const COMPARE_GOLDEN = process.env.E2E_GOLDEN === '1';
const WRITE_GOLDEN = process.env.E2E_WRITE_GOLDEN === '1';
const ALPHA = 0.6; // the 60% layer opacity
const ALPHA_255 = Math.round(ALPHA * 255); // 153
const TOL = 2;
// The en copy of the export disclosure (report.subPixelPresenceLegend); pure ASCII so it is a findable literal in
// the uncompressed jsPDF content stream.
const DISCLOSURE_EN = process.env.E2E_DISCLOSURE_TEXT
  || 'Note: at this zoom a source cell is under one screen pixel at Max cell detail, so an isolated present cell may not be visible in these images. Zoom in or use Auto cell detail.';

let failed = false;
const inconclusive = [];
// `InconclusiveStep` is imported from the shared loader (`tests/e2e/vizgridWire.mjs`); it is also the class the payload
// recorder refuses with, so a payload-precondition refusal and a capture-readiness refusal are one kind of no-verdict.
// Never a PASS: it prints as INCONCLUSIVE naming the step and the reason, and the suite exits 2 (never 0) when nothing
// else failed; `run.sh` propagates 2. A real failure anywhere still wins: exit 1.
const step = async (name, fn) => {
  try {
    const detail = await fn();
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    if (err instanceof InconclusiveStep) {
      inconclusive.push(name);
      console.log(`INCONCLUSIVE ${name} — ${err.message}`);
      return;
    }
    failed = true;
    console.log(`FAIL ${name} — ${String(err && err.message ? err.message : err).slice(0, 600)}`);
  }
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

// ── Leaflet EPSG:3857 projection, rounded per corner exactly as Map.latLngToLayerPoint does ──────────────────────
const R = 6378137;
const D = Math.PI / 180;
const MAX_LAT = 85.0511287798;
function project(lat, lon, zoom) {
  const clat = Math.max(Math.min(MAX_LAT, lat), -MAX_LAT);
  const sin = Math.sin(clat * D);
  const x = R * lon * D;
  const y = (R * Math.log((1 + sin) / (1 - sin))) / 2;
  const scale = 256 * 2 ** zoom;
  const a = 0.5 / (Math.PI * R);
  return [Math.round(scale * (a * x + 0.5)), Math.round(scale * (-a * y + 0.5))];
}
/** ONE cell's projected rectangle, integer-rounded per corner exactly as `Map.latLngToLayerPoint` rounds
 *  (`_round`): `[round(X(west)), round(Y(north))) x [round(X(east)), round(Y(south)))`. The single rectangle
 *  derivation: the exact-union arm and the cell-scoped held form both take their rectangles from here. */
function cellRect([w, s, e, n], zoom) {
  const [x0] = project(n, w, zoom);
  const [x1] = project(n, e, zoom);
  const [, y0] = project(n, w, zoom);
  const [, y1] = project(s, w, zoom);
  return [x0, y0, x1, y1];
}
/** The union of the rounded projected rectangles of the given cell bounds — the painted-pixel oracle. */
function unionPx(boundsList, zoom) {
  const px = new Set();
  for (const bounds of boundsList) {
    const [x0, y0, x1, y1] = cellRect(bounds, zoom);
    for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) px.add(`${x},${y}`);
  }
  return px.size;
}

/**
 * PURE - the cell-scoped paint census. Given the composite canvas's PAINTED pixels as `[x, y]`
 * pairs and the positive cells' projected rectangles in CANVAS pixels, return the census the GLOBAL held form
 * asserts on:
 *   `union`     how many pixels the rectangles cover in total (each counted once),
 *   `perCell`   the same count per rectangle, and
 *   `unpainted` the indices of the positive cells whose rectangle holds NO painted pixel.
 * The union is built FROM the rectangles, so a pixel outside them can never satisfy the held form — the footprint
 * veil and the mapped-area edge fringe OUTSIDE the cells are invisible to it; `painted === union` asserts that
 * EVERY pixel of every positive cell's projected rectangle is painted; and the per-cell arm makes a DROPPED cell
 * fail even when a total still clears `positives`. No DOM, no page: the guard test extracts THIS function's own
 * source and exercises it on synthetic buffers.
 */
function cellCensus(pixels, rects) {
  const at = new Set();
  for (const [x, y] of pixels) at.add(`${x},${y}`);
  const union = new Set();
  const perCell = new Array(rects.length).fill(0);
  for (let i = 0; i < rects.length; i++) {
    const [x0, y0, x1, y1] = rects[i];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const key = `${x},${y}`;
        union.add(key);
        if (at.has(key)) perCell[i] += 1;
      }
    }
  }
  let painted = 0;
  for (const key of at) if (union.has(key)) painted += 1;
  const unpainted = [];
  for (let i = 0; i < perCell.length; i++) if (perCell[i] === 0) unpainted.push(i);
  return { painted, union: union.size, perCell, unpainted };
}

/** Expected painted-pixel count for one layer of THE PAYLOAD THE PAGE WAS SERVED (either route). The positive
 *  cells come from the product's own decoder (`positiveCellBounds` -> `decodeChunk` / the `/grid` values) with
 *  bounds from `windowLatLngBounds`; this suite only projects and unions them. */
async function expectedUnion(payload, layerId, zoom) {
  const boundsList = await positiveCellBounds(payload, layerId);
  return { count: unionPx(boundsList, zoom), positives: boundsList.length };
}

/**
 * The composite pane carries the product's own footprint veil (NOT_CALCULATED_HEX at NOT_CALCULATED_ALPHA) and
 * mapped-area edge line (MAPPED_EDGE_HEX at full opacity), so the raw cells-only oracle (count, over-alpha,
 * under-alpha) is NOT applicable: the step is held at the CELL-SCOPED form instead, pixels at the authored alpha
 * INSIDE the positive cells' projected rectangles. The veil cannot satisfy that form vacuously because the setup
 * check below asserts in code that the product's own `NOT_CALCULATED_ALPHA` is OUTSIDE `ALPHA_255 +/- TOL`, and the
 * edge fringe cannot because it lies outside the rectangles.
 */

// ── setup: list, location, meta, grid payloads (the denominator) ────────────────────────────────────────────────
const api = async (p) => {
  const r = await fetch(BASE + p);
  if (r.status !== 200) throw new Error(`GET ${p} -> ${r.status}`);
  return r.json();
};
let list; let location; let meta; let SWITCH_CSS_PX; let HYSTERESIS_ZOOM; let READINESS;
try {
  list = await selectFixtureList(BASE, {
    minLocationCount: MIN_LOCATIONS,
    requiredLocationNames: FIXTURE_REQUIRED_LOCATIONS,
  });
  const post = await api(`/api/lists/${list.list_id}/results/post2020`);
  location = (post.rows || []).find((r) => String(r.name ?? r.location_name) === LOCATION_NAME);
  if (!location) throw new Error(`no location named ${LOCATION_NAME} in list ${list.list_id}`);
  meta = await api('/api/meta');
  // The ladder is the SERVED one or there is no rule to derive expectations from. A hard-coded fallback ladder would
  // let the suite pass by restating the rule it checks, so a `/api/meta` without `viz.tier_factors` is a named setup
  // INCONCLUSIVE (exit 2), never a silent default. The harness helper throws the same named refusal.
  const servedLadder = tierFactorsFromMeta(meta);
  // The SERVED tier switch and hold window, read inside the setup try exactly as `useVizgridMap` reads them
  // (`renderBands.bands[0]?.cell_px` / `renderBands.hysteresisZoom`). They are passed to the harness so every derived
  // expectation comes from the SERVED rule; the harness falls back to the product's own declarations only when the
  // served table is absent, as the product does.
  SWITCH_CSS_PX = meta.render_bands?.[0]?.cell_px;
  HYSTERESIS_ZOOM = meta.hysteresis_zoom;
  // The readiness-read identity (fR, zR) the drawer's readiness loop asks at, read from the product through the harness:
  // the fold classifies a (fR, zR) entry with the product's own declarations.
  READINESS = await readinessIdentity({ tierFactors: servedLadder, readinessFloorCssPx: meta.viz?.draw_floor_css_px });
} catch (err) {
  console.log(`SETUP FAILED: ${err.message} at ${BASE}`);
  process.exit(2);
}
const LOC = location.location_id;

// ── the golden key's identity: the location's stored GEOMETRY, not its list's name or id ──────────────────────────
// A digest of the location's geometry is stable across the lists a rerun/copy produces (same place, same shape) and
// independent of the human-editable list name and of the list_id, so a renamed or re-created list still finds its
// golden. Keys also carry mode, zoom and viewport — the capture's own parameters.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
function geometryDigest(geometry) {
  return createHash('sha256').update(canonicalJson(geometry)).digest('hex').slice(0, 16);
}
let GEO_KEY; let GEOJSON;
try {
  const overlay = await api(`/api/lists/${list.list_id}/overlays/polygons`);
  const feature = (overlay.features || []).find((f) => String(f.location_id) === String(LOC));
  if (!feature || !feature.geometry_geojson) throw new Error(`no stored geometry for location ${LOCATION_NAME} (location_id ${LOC})`);
  // The stored geometry is also the canvas anchor's geographic reference: the served page renders this very geometry as
  // its AOI boundary SVG path, whose `d` coordinates are its layer points.
  GEOJSON = feature.geometry_geojson;
  GEO_KEY = geometryDigest(feature.geometry_geojson);
} catch (err) {
  console.log(`SETUP FAILED: ${err.message} at ${BASE}`);
  process.exit(2);
}
const bands = meta.render_bands || [];
const maxBandIndex = bands.findIndex((b) => !b.disabled); // finestAdmissibleBand: the finest ENABLED band
const maxAgg = bands[maxBandIndex]?.agg;
// The oracle reads the payload the PAGE was served (the shared recorder below); a suite-built request would be a
// second, independently built request path that could disagree with the page's own query.

// ── browser ───────────────────────────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ headless: HEADLESS });
const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
const page = await context.newPage();
page.on('pageerror', (e) => console.log(`  [pageerror] ${String(e).slice(0, 200)}`));
// THE ORACLE READS THE PAGE'S OWN GRID PAYLOAD: the UI's request carries the selected loss years (tcl_years=…) and, at
// Max, the (zoom, band, agg) tuple — an independently built request would differ in exactly the layer this suite
// measures (tcl is year-filtered). Every grid payload the page receives — the GLOBAL wire (`viz/cells`) and the
// legacy `/grid` JSON — is kept by the SHARED recorder (tests/e2e/vizgridWire.mjs), newest last, each with the
// request's own `zoom` parameter so "the payload the page used at this zoom" needs no guess.
const payloads = createPayloadRecorder(page);
// The page's own grid REQUESTS (not responses): section C's zoom-in state at zoom <= 8 asserts that NO grid request is
// made FOR THAT ZOOM (the map draws no cells there). A response-only recorder cannot witness the absence of a request,
// so the suite counts them itself, with a per-step watermark like the payloads'.
const gridRequests = [];
page.on('request', (r) => { if (GRID_PAYLOAD_RE.test(r.url())) gridRequests.push(r.url()); });
const DPR = await page.evaluate(() => window.devicePixelRatio);

// ── The suite computes each step's resolution from the rule at its own DPR ─────────────────────────────────
//
// The ladder is the SERVED one (`meta.viz.tier_factors`), the ratio is the one the suite pinned (`deviceScaleFactor:
// 1`), and the rule itself is asked of the PRODUCT (`expectedResolution` -> the product's own
// `finestDrawableFactorForZoom` / `nativeFactorOf` / `resolutionClaim`). A step's zoom is therefore NATIVE or MERGED
// by computation; `RESOLUTION_STEPS` below names the side the step ASSERTS, and the computation must CONFIRM it: a
// mismatch is a FAIL (the step names its expectation, it does not silently adopt the rule's answer).
const TIER_FACTORS = tierFactorsFromMeta(meta); // the SERVED ladder, never a fallback
// The served ladder's own native factor, from the product's `nativeFactorOf` - the same function the map's own rule
// reads, never a literal.
const WIRE = await loadVizgridWire();
const NATIVE_FACTOR = WIRE.nativeFactorOf(TIER_FACTORS);
// The GLOBAL held form counts pixels at the AUTHORED alpha. The composite pane's own footprint veil is the one other
// full-pane alpha; if it fell inside ALPHA_255 +/- TOL the veil alone could satisfy the held form vacuously. The
// product's own veil alpha is therefore asserted OUTSIDE that window, in code.
const VEIL_ALPHA_255 = Math.round(WIRE.NOT_CALCULATED_ALPHA * 255);
if (Math.abs(VEIL_ALPHA_255 - ALPHA_255) <= TOL) {
  console.log(`SETUP FAILED: the footprint veil alpha ${VEIL_ALPHA_255} is inside the authored alpha ${ALPHA_255} +/- ${TOL}; the global held form would be vacuous`);
  process.exit(2);
}
// The route the page asks on: the one route there is.
const ROUTE = 'global';
// The served tier switch and hold window come from the setup try above; the readiness identity (fR, zR) is the
// product's own, read through the harness. The surface tracker records mount marks, mode marks, surface-count readings
// and zoom readings against the recorder's one clock, so the fold's window and its "was this response superseded?"
// test share that clock.
const surfaces = createSurfaceTracker(page, payloads);
// The surface this suite is currently driving. `openMapDialog` sets 'map-dialog', `openDetailsDrawer` sets 'drawer'; the
// per-surface count/zoom readings are scoped to it, so a second surface's pane can never be read as this one's. The
// folded window names it explicitly at each call site.
let currentSurface = 'map-dialog';
console.log(`BASE ${BASE}; list ${list.list_id} (${list.location_count} locations); location ${LOCATION_NAME} = location_id ${LOC}; Max = band ${maxBandIndex} agg ${maxAgg}; native factor ${NATIVE_FACTOR}; route ${ROUTE}; golden identity geo-${GEO_KEY}`);
const RES_COPY = resolutionCopy();
const RESOLUTION_STEPS = [
  { zoom: 14, expect: 'native' },
  { zoom: 15, expect: 'native' },
  { zoom: 13, expect: 'merged' },
];

/**
 * The folded request factor for a step. The history-dependent expectation is never a literal and never read before
 * the payload: it is the harness's history fold over THIS surface's OWN window (`windowStart` from the surface's open
 * mark, ended at the step's `payload`), with the SERVED tier switch and hold window and the product's own readiness
 * identity. The fold reports HISTORY-UNATTRIBUTABLE / HISTORY-UNCONVERGED / HISTORY-REMOUNT as `InconclusiveStep`,
 * which `step()` maps to exit 2, never a FAIL and never a PASS.
 *
 * It is called AFTER `requireStepPayload` in every step: the product computes its request from the history it
 * already held, so the fold must not be handed the answer it is predicting.
 */
async function foldedAnswer({ windowStart, payload, zoom, mode, stepName, surface }) {
  return foldSurfaceHistory({
    entries: payloads.entries,
    requests: payloads.requests,
    stepName,
    // The step surface's own container id, so the fold attributes each request to the surface that issued it rather than
    // to a page-wide pane count.
    surface,
    windowStart,
    windowEnd: { seq: payload.seq, req: 0, tick: payload.tick },
    surfaceCounts: surfaces.surfaceCounts,
    mountMarks: surfaces.mountMarks,
    modeMarks: surfaces.modeMarks,
    zoomReadings: surfaces.zoomReadings,
    zoom,
    mode,
    devicePixelRatio: DPR,
    tierFactors: TIER_FACTORS,
    switchCssPx: SWITCH_CSS_PX,
    hysteresisZoom: HYSTERESIS_ZOOM,
    readiness: READINESS,
  });
}

const foldedNote = (f) => `folded answer ${f.answer} (histories ${JSON.stringify(f.histories)})`;

/** The chip's accessible name, e.g. "Cell detail · Max resolution, 1x". The chip locator is the harness's, so this
 *  suite and the sibling cannot disagree on which control is being read. The name is read only once it has SETTLED:
 *  while a fetch is in flight the chip WITHHOLDS the achieved factor (`MapView.tsx` `vizgridChipRatio = refreshing ?
 *  null : servedFactor`), so a read taken on the response event catches the bare "Auto resolution" form and misses
 *  the served factor the step exists to assert. The ON-SCREEN chip is the reading; no Leaflet internals. */
async function readResolutionLabel() {
  const chip = cellDetailChip(page);
  let label = (await chip.getAttribute('aria-label')) || '';
  // Bounded 30 s: the served API's refresh for the coarsest layer at the merged zoom can take ~15 s (the page shows its
  // own "Updating map grid…" status the whole time), so the screen genuinely withholds the factor that long; a shorter
  // bound reads the bare form and fails a correct build.
  for (let i = 0; i < 120 && !/\d+x/.test(label); i++) {
    await page.waitForTimeout(250);
    label = (await chip.getAttribute('aria-label')) || '';
  }
  return label;
}
/** The forced reason statement on the map, or null when the view is native (nothing is forced). Only a VISIBLE node
 *  counts: a node that is hidden but still in the DOM (a stale previous surface) must never answer for this step, or
 *  `reason === null` on the native side would fail and a merged step would read stale text. The statement is the
 *  warning triangle's popup: it stays in the DOM (so the chip's `aria-describedby` resolves) but is `hidden` until
 *  the triangle is hovered, focused or tapped, so the on-screen read OPENS the triangle (focus, the keyboard path a
 *  user has) and reads the revealed statement. */
async function readForcedReason() {
  const warnings = page.locator('[data-cell-detail-warning]');
  for (let i = (await warnings.count()) - 1; i >= 0; i--) {
    const warning = warnings.nth(i);
    if (!(await warning.isVisible())) continue;
    const id = await warning.getAttribute('aria-controls');
    if (!id) continue;
    await warning.focus();
    // The popup id is React's `useId()` (e.g. ":r5:"), which is not a valid bare CSS id — address it by attribute.
    const note = page.locator(`[id="${id}"]`);
    // A popup that focus did not reveal is a NAMED failure, never a silent pass on hidden text.
    await note.waitFor({ state: 'visible', timeout: 2000 }).catch(() => {});
    if (!(await note.isVisible())) {
      throw new Error(`forced-reason popup ${id} did not become visible after focusing its warning triangle`);
    }
    const text = ((await note.textContent()) || '').trim();
    // Close the popup so it cannot stay open into the next step, where it can overlap or intercept the rail-button
    // clicks. Blur fires the triangle's own `onBlur` (the product's close path, so no Escape that could also close a
    // sheet), then focus returns to the map.
    await warning.blur().catch(() => {});
    await page.locator('.leaflet-container').last().focus().catch(() => {});
    if (text.length > 0) return text;
  }
  return null;
}
/** The served pitch in device px as a printable string. `servedPitchDevicePx` returns null when the payload names
 *  no served tier; a null must print as `n/a`, never throw a TypeError. One helper, used by sections A and D. */
const pitchText = (pitch) => (pitch == null ? 'n/a' : pitch.toFixed(2));
/** The zoom-in state, as the PAGE renders it: the served build's own caption that no cells are drawn at this zoom. The
 *  lane renders `.map-vizgrid-zoom-floor` for its own draw floor. Read the state the page shows, never a suite-local
 *  rule. */
async function readZoomInState() {
  for (const locator of [
    page.locator('.map-vizgrid-zoom-floor'),
    page.locator('.map-grid-status').filter({ hasText: /zoom in/i }),
  ]) {
    if ((await locator.count()) === 0) continue;
    const el = locator.last();
    const text = ((await el.textContent()) || '').trim();
    if ((await el.isVisible()) && text.length > 0) return text;
  }
  return null;
}

const PIXEL_LAYERS = ['pixel-sbtn', 'pixel-jrc', 'pixel-tcl', 'pixel-alerts'];
/** Seed the layer prefs BEFORE the app boots (MapLayers reads them at init) and open the list page. The
 *  `lucanalytics.showDensity` seed follows the same discipline as the 60% opacity seed: the held form is an assertion
 *  about the positive CELL's projected rectangle, and on the coarse tiers the product paints exactly that rectangle
 *  only with "Show density" OFF (`coarseCellPaint` -> `{kind:'cell'}`, which fills the cell's TRUE Mercator bounds,
 *  the same bounds a native cell paints). With the default ON the product paints a density GLYPH whose side encodes
 *  the band (`{kind:'glyph'}`, `glyphSideCssPx`), which is a different shape from the cell's rectangle. The suite
 *  seeds the view state it asserts about; it never edits an expectation to match a served build. */
async function openList(prefs) {
  // A list load unmounts every grid surface, so it is a mount mark. It is taken BEFORE the navigation, so it can never
  // fall inside a window that starts at the surface this load is about to open.
  surfaces.mount('list');
  await page.addInitScript((p) => {
    try {
      localStorage.clear();
      localStorage.setItem('lucanalytics.showDensity', 'false');
      if (p.visible) localStorage.setItem('lucanalytics.layerVisible', JSON.stringify(p.visible));
      if (p.opacity) localStorage.setItem('lucanalytics.layerOpacity', JSON.stringify(p.opacity));
      localStorage.removeItem('lucanalytics.showPixelBoundaries');
    } catch { /* ignore */ }
  }, prefs);
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.locator(`a.list-link[href="/lists/${list.list_id}"]`).first().click();
  await page.waitForURL(/\/lists\//, { timeout: 30000 });
  await page.waitForSelector('tbody tr.data-row', { timeout: 60000 });
}
const onlyLayer = (id) => Object.fromEntries(PIXEL_LAYERS.map((l) => [l, l === id]));
const opacity = (a) => Object.fromEntries(PIXEL_LAYERS.map((l) => [l, a]));

/** The table row of the location (walk Next until it shows). */
async function rowFor(name) {
  for (let i = 0; i < 20; i++) {
    const row = page.locator('tbody tr.data-row').filter({ has: page.locator('td', { hasText: new RegExp(`^${name}$`) }) }).first();
    if (await row.count()) return row;
    const next = page.locator('.pagination-controls').first().locator('button', { hasText: /^next$/i });
    if (await next.isDisabled()) break;
    await next.click();
    await page.waitForTimeout(250);
  }
  throw new Error(`row ${name} not found in the table`);
}
/**
 * Open the row Map dialog (section A opens only the Map dialog, never the drawer). The mount mark is the step's
 * window start and is taken BEFORE the click, so the surface's own opening request is inside its own window; the
 * surface count and the chosen mode are then recorded at that same point, once the pane and the chip exist.
 */
async function openMapDialog() {
  const at = surfaces.openSurface('map-dialog');
  currentSurface = 'map-dialog';
  const row = await rowFor(LOCATION_NAME);
  await row.locator('button', { hasText: /^map$/i }).first().click();
  await page.waitForSelector('.leaflet-luc-composite-grid-pane canvas', { timeout: 60000 });
  await page.waitForTimeout(600);
  await surfaces.confirmSurfaceCount(at, 'map-dialog');
  await surfaces.confirmMode(at);
  return at;
}
/**
 * Open the details drawer (section D opens only the drawer, after `closeOverlays` and a fresh `openList`). Same
 * discipline as `openMapDialog`: the mount mark is the window start and precedes the drawer's own opening request.
 */
async function openDetailsDrawer() {
  const at = surfaces.openSurface('drawer');
  currentSurface = 'drawer';
  const row = await rowFor(LOCATION_NAME);
  await row.locator('button', { hasText: /^details$/i }).first().click();
  await page.waitForSelector('[data-testid="pdf-report-button"]', { timeout: 60000 });
  await page.waitForSelector('.leaflet-luc-composite-grid-pane canvas', { timeout: 60000 });
  await page.waitForTimeout(600);
  await surfaces.confirmSurfaceCount(at, 'drawer');
  await surfaces.confirmMode(at);
  return at;
}
const zoomChip = () => page.locator('.map-live-zoom-chip').last();
async function readZoom() {
  const label = (await zoomChip().getAttribute('aria-label')) || '';
  const m = label.match(/(\d+)/);
  expect(m, `live zoom chip unreadable: "${label}"`);
  return Number(m[1]);
}
/** The chip's SETTLED reading: wait for it to CHANGE from `before` (poll 150 ms, bounded 3 s), then for two equal
 *  readings ~400 ms apart (bounded 2 s). The chip is published on Leaflet's `zoomend`, so a fixed pause can read the
 *  PREVIOUS level and the next press then overshoots ("could not reach zoom 15 (at 16)"). The on-screen chip is the
 *  reading; no Leaflet internals. */
async function settledZoom(before) {
  for (let i = 0; i < 20; i++) {
    if ((await readZoom()) !== before) break;
    await page.waitForTimeout(150);
  }
  let z = await readZoom();
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(400);
    const next = await readZoom();
    if (next === z) return z;
    z = next;
  }
  return z;
}

// ── THE MODE, THROUGH THE SHARED HARNESS ────────────────────────────────────────────────────────────────────
//
// The chip is a two-state control whose FORCED state (Max chosen, screen forces Auto) renders `aria-disabled="true"`
// and `aria-pressed="false"` while the user's CHOICE is still Max. Reading `aria-pressed` alone would report 'auto'
// while the choice was Max and then click a control the product makes a no-op. `readCellDetailChoice` and
// `chooseCellDetail` (tests/e2e/vizgridWire.mjs) are the ONE reading and the ONE chooser; this suite neither reads
// `aria-pressed` nor clicks a disabled chip.

/** Zoom in ONE step and RETURN the resulting zoom: `chooseCellDetail` requires the number so the caller knows
 *  it must take a new watermark and payload for it. The dialog's map has the rail buttons; the drawer's takes the
 *  keyboard. */
const zoomInFor = (keyboard) => async () => {
  if (keyboard) {
    const map = page.locator('.leaflet-container').last();
    await map.focus();
    await page.keyboard.press('Equal');
  } else {
    await page.getByRole('button', { name: /^zoom in$/i }).last().click();
  }
  await page.waitForTimeout(450);
  return readZoom();
};
async function setMode(mode, { keyboard = false } = {}) {
  // The mode marks: BEFORE the click and AFTER it settled. An entry issued between the two is folded under BOTH
  // modes rather than guessed at.
  surfaces.modeBefore(mode);
  const result = await chooseCellDetail(page, mode, zoomInFor(keyboard));
  // A mode change ALWAYS settles, not only when `chooseCellDetail` had to zoom in to escape the forced chip.
  // Otherwise a following no-op `setZoom` leaves only its own single waitForResponse, and the step can read the canvas
  // or the PDF before the mode-change request has painted.
  await settle();
  surfaces.modeAfter(mode);
  return result;
}
/** Wait for the grid request (if any) and for the composite canvas to stop changing. */
async function settle() {
  await page.waitForResponse((r) => GRID_PAYLOAD_RE.test(r.url()), { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(700);
  let last = null;
  for (let i = 0; i < 20; i++) {
    const h = (await canvasStats()).hash;
    if (h === last) return;
    last = h;
    await page.waitForTimeout(250);
  }
}
/** Rail buttons (MapView dialog) or keyboard (drawer map) to reach an integer zoom. */
async function setZoom(target, { keyboard = false } = {}) {
  // The surface count at every zoom change inside the window, scoped to the surface this suite is driving, and the
  // surface's own zoom reading.
  await surfaces.observe(currentSurface);
  const press = async (z) => {
    if (keyboard) {
      const map = page.locator('.leaflet-container').last();
      await map.focus();
      await page.keyboard.press(z < target ? 'Equal' : 'Minus');
    } else {
      await page.getByRole('button', { name: z < target ? /^zoom in$/i : /^zoom out$/i }).last().click();
    }
  };
  for (let i = 0; i < 24; i++) {
    const z = await readZoom();
    if (z === target) break;
    await press(z);
    await settledZoom(z);
  }
  await settle();
  let z = await readZoom();
  // "could not reach zoom 15 (at 16)": the chip lags the animation, so a press can still be decided from a stale
  // level. Corrective presses run from the SETTLED value before the (unchanged) assertion, bounded like the main loop
  // (up to 24 presses), and the guard is the loop condition itself.
  let corrected = false;
  for (let i = 0; i < 24 && z !== target; i++) {
    await press(z);
    z = await settledZoom(z);
    corrected = true;
  }
  // A corrective press changes the zoom AFTER the canvas/grid wait above, so the caller's `canvasStats()` (the
  // golden hash, the paint census) would measure a canvas that may still be painting and could fail a correct build.
  // Wait on the canvas again whenever at least one corrective press ran.
  if (corrected) await settle();
  expect(z === target, `could not reach zoom ${target} (at ${z})`);
  surfaces.zoom(z);
}
/** Stats of the composite-grid canvas: paint count, alpha extremes, alpha-class counts, SHA-256 of the raw buffer. */
async function canvasStats() {
  return page.evaluate(async ({ authored, tol }) => {
    const canvases = Array.from(document.querySelectorAll('.leaflet-luc-composite-grid-pane canvas'));
    const canvas = canvases[canvases.length - 1];
    if (!canvas) return { missing: true };
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let paint = 0; let maxA = 0; let over = 0; let partial = 0;
    for (let i = 3; i < data.length; i += 4) {
      const a = data[i];
      if (a > 0) paint++;
      if (a > maxA) maxA = a;
      if (a > authored + tol) over++;
      if (a > 0 && a < authored - tol) partial++;
    }
    const digest = await crypto.subtle.digest('SHA-256', data.buffer);
    const hash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    return { width: canvas.width, height: canvas.height, paint, maxA, over, partial, hash };
  }, { authored: ALPHA_255, tol: TOL });
}

// ── THE CANVAS ANCHOR — where a projected cell rectangle lands on the served canvas ─────────────────────────────
//
// The composite pane's canvas is a Leaflet canvas renderer, so its pixel (0,0) is the renderer's OWN layer point
// `b.min` (`Canvas._update`: `setPosition(container, b.min)` then `ctx.translate(-b.min.x, -b.min.y)`), and a layer
// point is `round(project(latlng)) - pixelOrigin` (`Map.latLngToLayerPoint`). A cell's projected rectangle
// therefore lands on the canvas at `P - pixelOrigin - b.min`.
//
// The page renders the LOCATION'S OWN AOI boundary as an SVG path (`.map-aoi-boundary-outline`) whose `d`
// coordinates ARE the layer points of the geometry this suite already fetched for the golden key (Leaflet's SVG
// `pointsToPath` writes `_parts`, the ring's layer points). That path is therefore a KNOWN GEOGRAPHIC ANCHOR: with
// `P0` the projection of the geometry's first vertex and `v0` the path's first coordinate,
// `pixelOrigin = P0 - v0`; the SVG renderer positions its element at its own bounds min, which IS the canvas's
// `b.min` (both renderers use the same map size and Leaflet's default 0.1 padding), and the SVG's `viewBox` min is
// that same `b.min`, so
//     canvasPixel(P) = P - P0 + v0 - canvasPage + svgPage - viewBoxMin.
// The anchor is VERIFIED, never assumed: every coordinate of the path must be a translated projected vertex of
// that geometry (Leaflet's `smoothFactor` only DROPS vertices, never adds one), and exactly ONE path must pass. A
// page that does not carry that boundary reaches NO VERDICT (INCONCLUSIVE, named), never a vacuous pass.
/** The rings (each a list of `[lon, lat]`) of a stored Polygon / MultiPolygon geometry. */
function geometryRings(geometry) {
  const rings = [];
  if (geometry && geometry.type === 'Polygon') rings.push(...geometry.coordinates);
  else if (geometry && geometry.type === 'MultiPolygon') for (const poly of geometry.coordinates) rings.push(...poly);
  return rings;
}
/** The `[x, y]` coordinates of an SVG path `d` (Leaflet writes only `M` / `L` / `z`, with integer layer points). */
function pathCoords(d) {
  return [...String(d).matchAll(/[ML]\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])]);
}
/** The page's own canvas anchor `{x, y}` (`canvasPixel(P) = P + x, P + y`), or a NAMED no-verdict. */
async function canvasAnchor(stepName, zoom) {
  const snapshot = await page.evaluate(() => {
    const canvases = Array.from(document.querySelectorAll('.leaflet-luc-composite-grid-pane canvas'));
    const canvas = canvases[canvases.length - 1];
    if (!canvas) return null;
    const cr = canvas.getBoundingClientRect();
    return Array.from(document.querySelectorAll('.map-aoi-boundary-outline')).flatMap((el) => {
      const svg = el.closest('svg');
      if (!svg) return [];
      const sr = svg.getBoundingClientRect();
      return [{ d: el.getAttribute('d') || '', viewBox: svg.getAttribute('viewBox') || '', svgPage: [sr.left, sr.top], canvasPage: [cr.left, cr.top] }];
    });
  });
  const rings = geometryRings(GEOJSON);
  const first = rings[0] && rings[0][0];
  if (!first) {
    throw new InconclusiveStep(`PRECONDITION-NOT-PRODUCED ${stepName} - no canvas anchor: the stored geometry of location ${LOCATION_NAME} carries no ring to project`);
  }
  const vertices = new Set();
  for (const ring of rings) {
    for (const [lon, lat] of ring) {
      const [x, y] = project(lat, lon, zoom);
      vertices.add(`${x},${y}`);
    }
  }
  const [p0x, p0y] = project(first[1], first[0], zoom);
  const candidates = [];
  for (const path of snapshot || []) {
    const coords = pathCoords(path.d);
    const vb = String(path.viewBox).trim().split(/\s+/).map(Number);
    if (coords.length === 0 || vb.length !== 4 || !vb.every(Number.isFinite)) continue;
    const layer = [coords[0][0] - p0x, coords[0][1] - p0y];
    if (coords.some(([x, y]) => !vertices.has(`${x - layer[0]},${y - layer[1]}`))) continue;
    candidates.push({
      x: layer[0] - path.canvasPage[0] + path.svgPage[0] - vb[0],
      y: layer[1] - path.canvasPage[1] + path.svgPage[1] - vb[1],
      coords: coords.length,
    });
  }
  if (candidates.length !== 1) {
    throw new InconclusiveStep(
      `PRECONDITION-NOT-PRODUCED ${stepName} - no canvas anchor: the page carries ${candidates.length} AOI boundary path(s) matching the stored geometry of location ${LOCATION_NAME} (${(snapshot || []).length} boundary path(s) seen, ${vertices.size} projected vertices; every path coordinate must be a projected vertex of that geometry)`,
    );
  }
  return candidates[0];
}

/**
 * CLIP ONE RECTANGLE TO THE CANVAS EXTENT, from zero INCLUSIVE to `width` / `height` EXCLUSIVE, or `null` when no
 * on-canvas area remains. The canvas's pixel (0,0) is its own top-left, so a cell left of / above it, or past its
 * right / bottom edge, has NO painted pixel there: counting such a cell (or a negative coordinate) against the canvas
 * census would FAIL a correct build. A cell that keeps no on-canvas area is DROPPED (it cannot be painted).
 */
function clipCellRect(rect, width, height) {
  const [x0, y0, x1, y1] = rect;
  const cx0 = Math.max(0, x0);
  const cy0 = Math.max(0, y0);
  const cx1 = Math.min(width, x1);
  const cy1 = Math.min(height, y1);
  if (cx1 <= cx0 || cy1 <= cy0) return null;
  return [cx0, cy0, cx1, cy1];
}

/** Every rectangle's ON-CANVAS part, in order, with the fully off-canvas ones dropped. */
function onCanvasRects(rects, width, height) {
  const out = [];
  for (const r of rects) {
    const clipped = clipCellRect(r, width, height);
    if (clipped) out.push(clipped);
  }
  return out;
}

/** The positive cells' projected rectangles in CANVAS pixels: the SAME `cellRect` projection the exact-union arm
 *  uses, translated by the page's own canvas anchor and CLIPPED to the canvas extent.
 *  `offCanvas` counts the cells that kept no on-canvas area, so the caller can name a vacuous measurement. */
async function cellRects(payload, layerId, zoom, anchor, extent) {
  const boundsList = await positiveCellBounds(payload, layerId);
  const projected = boundsList.map((bounds) => {
    const [x0, y0, x1, y1] = cellRect(bounds, zoom);
    return [x0 + anchor.x, y0 + anchor.y, x1 + anchor.x, y1 + anchor.y];
  });
  const rects = onCanvasRects(projected, extent.width, extent.height);
  return { rects, positives: projected.length, offCanvas: projected.length - rects.length };
}

/** The composite canvas's pixels in the two alpha classes the held form needs, as `[x, y]` pairs: `painted`
 *  (alpha >= `ALPHA_255 - TOL` — a painted cell, with or without the mapped-area edge over it) and `authored`
 *  (alpha within `ALPHA_255 +/- TOL` — the cell paint with nothing over it, reported as evidence). */
async function cellPaintPixels() {
  return page.evaluate(({ authored, tol }) => {
    const canvases = Array.from(document.querySelectorAll('.leaflet-luc-composite-grid-pane canvas'));
    const canvas = canvases[canvases.length - 1];
    if (!canvas) return { missing: true, painted: [], authored: [] };
    const { width, height } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    const painted = [];
    const authoredPx = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const a = data[(y * width + x) * 4 + 3];
        if (a < authored - tol) continue;
        painted.push([x, y]);
        if (a <= authored + tol) authoredPx.push([x, y]);
      }
    }
    return { width, height, painted, authored: authoredPx };
  }, { authored: ALPHA_255, tol: TOL });
}

/**
 * THE GLOBAL HELD FORM, in ONE place. The census counts ONLY pixels INSIDE the positive cells'
 * projected canvas rectangles, so the footprint veil (NOT_CALCULATED_ALPHA, asserted outside the authored window at
 * setup) and the mapped-area edge fringe OUTSIDE those rectangles can never satisfy it. Two arms:
 *   * EVERY positive cell's rectangle must hold at least one PAINTED pixel (the isolated positive included), and
 *   * EVERY pixel of the projected union must be painted: `painted === union`, the exact form the exact-union
 *     arm asserts, restricted to the cells.
 * "PAINTED" is `alpha >= ALPHA_255 - TOL`, NOT the authored window alone: the product draws the mapped-area edge
 * (MAPPED_EDGE_HEX, weight 1.5, opacity 1 — `MapLayers.tsx:993-999`) ON TOP of the cells, so a cell the edge
 * crosses carries a HIGHER alpha, never the authored one. Measured on the served build (at zoom 14 on the tcl layer,
 * 6 of the 331 in-rectangle pixels are at 230: the edge over the cell). Compositing an overlay over a cell can only
 * RAISE its alpha, so a pixel inside a rectangle is either 0 (nothing painted) or >= the authored alpha: the
 * threshold still separates a painted cell from an unpainted one, which is exactly what a dropped or shrunk cell
 * leaves behind, while the veil (0.3 -> 77) and the outside-rectangle fringe cannot reach it. Returns the census
 * for the step's own summary line.
 *
 * PRECONDITION, SEEDED IN `openList`: "Show density" OFF. Only then does the coarse positive cell paint its TRUE
 * Mercator bounds (`coarseCellPaint` -> `{kind:'cell'}`); with the default ON it paints a density glyph instead, and
 * the union arm below would be measuring a shape the assertion is not about. The seed follows the same discipline
 * as the 60% opacity seed.
 */
async function globalHeldForm(stepName, payload, layerId, zoom) {
  const anchor = await canvasAnchor(stepName, zoom);
  const pixels = await cellPaintPixels();
  expect(!pixels.missing, 'no composite-grid canvas (could-not-look)');
  const { rects, positives, offCanvas } = await cellRects(payload, layerId, zoom, anchor, { width: pixels.width, height: pixels.height });
  expect(positives > 0, 'no positives in the payload — the held form would be vacuous');
  // A step with NO on-canvas positive cell never passes: it is a VACUOUS measurement (the cells are real, but this
  // canvas cannot show any of them), so it exits 2 on the named line, never a FAIL and never a PASS.
  if (rects.length === 0) {
    throw new InconclusiveStep(`PRECONDITION-NOT-PRODUCED ${stepName} - no on-canvas positive cell (${positives} positive cell(s), all ${offCanvas} entirely outside the ${pixels.width}x${pixels.height} canvas)`);
  }
  const census = cellCensus(pixels.painted, rects);
  const authored = cellCensus(pixels.authored, rects);
  expect(
    census.unpainted.length === 0,
    `${census.unpainted.length} of ${rects.length} positive cells hold NO painted pixel (alpha >= ${ALPHA_255 - TOL}) in their projected rectangle (first unpainted rectangle ${JSON.stringify(rects[census.unpainted[0]])}) — a dropped or mis-sized cell`,
  );
  expect(
    census.painted === census.union,
    `${census.union - census.painted} of the ${census.union} pixels of the ${positives} positive cells' projected rectangles are NOT painted (alpha >= ${ALPHA_255 - TOL}) — a dropped, shrunk or mis-sized cell (${authored.painted} of them carry the authored alpha ${ALPHA_255} +/- ${TOL}; the rest are painted with the mapped-area edge over them)`,
  );
  expect(
    authored.painted > 0,
    `no pixel of the ${positives} positive cells' projected rectangles carries the authored alpha ${ALPHA_255} +/- ${TOL} (D-F3: the 60% layer opacity must be in force; ${census.painted} pixels are painted at some alpha)`,
  );
  return { rects, positives, census, authored: authored.painted };
}

async function closeOverlays() {
  // Closing the surface is a mount mark too (the product's history restarts on the next mount).
  surfaces.mount('close');
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(300);
}

const golden = fs.existsSync(GOLDEN_FILE) ? JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf-8')) : {};
const captured = {};

try {
  // ── A. Max at the resolution the rule gives, one layer at 60%: observables 1, 2, 4 ───────────────────────────
  for (const layer of ['tcl', 'sbtn']) {
    await openList({ visible: onlyLayer(`pixel-${layer}`), opacity: opacity(ALPHA) });
    // Section A opens ONLY the row Map dialog (never the drawer), and the mount mark it returns IS every step's window
    // start for this section: the fold resets at the open, so no earlier surface's history carries in.
    const mapWindowStart = await openMapDialog();
    await setMode('max');
    for (const { zoom: z, expect: expected } of RESOLUTION_STEPS) {
      // The zoom-15 run IS the existing '3-control' Max loop, relabelled: observables 1/2/4 also run at z15 on the
      // global path (1x), and it is the same step body, not a second copy of it.
      // The zoom-13 run is the MERGED-side case: Max there serves 8 (the least coarse factor clearing one device pixel),
      // so the control reads Auto resolution, the sub-pixel reason shows, and observable 2's 1x equality CANNOT hold: it
      // moves to the merged-side check below.
      const obs = z === 14 ? (layer === 'sbtn' ? '4' : '1') : z === 13 ? '2' : '1/2/4 (the 3-control Max loop, relabelled)';
      const name = `P7B.${obs} Max zoom ${z}, ${layer} @60%: the rule's resolution, its label and its reason, then the payload's own paint check (ONLY pixels inside the positive cells' projected rectangles count — every positive cell paints and every pixel of the projected union is painted at >= the authored alpha)`;
      await step(name, async () => {
        // THE RULE'S ANSWER AT THIS ZOOM, computed here from the served ladder and this suite's DPR. It needs no
        // payload. The payload is SELECTED by the step's watermark + zoom + route, never by the factor the rule expects;
        // the request's factor is ASSERTED below, so a product that asks the wrong factor reaches a named FAILURE (exit 1)
        // instead of a timeout and a silent INCONCLUSIVE.
        const rule = await expectedResolution({ zoom: z, devicePixelRatio: DPR, tierFactors: TIER_FACTORS, switchCssPx: SWITCH_CSS_PX, hysteresisZoom: HYSTERESIS_ZOOM });
        // The mark is taken PER STEP, immediately before THIS step's own zoom change, so the opening view's payload and
        // every transit payload precede it and can never answer this step.
        const after = payloads.mark();
        await setZoom(z);
        const payload = await requireStepPayload(payloads, name, after, { zoom: z });
        // The step's own count reading is the LAST IN-WINDOW one, taken by `setZoom` BEFORE the zoom change (the same
        // point `setZoom` records the surface's zoom at). A reading taken HERE, after `requireStepPayload`, has a tick at or
        // after the payload's and so falls OUTSIDE the fold's half-open window, a check that can never fire. The
        // window-start count is `openMapDialog`'s `confirmSurfaceCount`.
        // The history-dependent step's expectation is the fold's, computed AFTER its own payload over THIS surface's window.
        // On the served config the walk reaches z14 at Max native (which writes Auto's 8) and z13 holds it, so the folded
        // answer is 8, but it is never asserted by hand: it comes from the product's own rule at the folded history.
        const folded = await foldedAnswer({ windowStart: mapWindowStart, payload, zoom: z, mode: 'max', stepName: name, surface: 'map-dialog' });
        expect(payload.json.state === 'served' || payload.json.state === 'substituted', `viz/cells state ${payload.json.state}`);
        expect(Number(payload.factor) === Number(folded.answer), `the request at zoom ${z} must ask the folded factor ${folded.answer} (it asked ${payload.factor}; admissible histories ${JSON.stringify(folded.histories)})`);
        expect(rule.resolution === expected, `the rule at zoom ${z} / DPR ${DPR} answers ${rule.resolution}, this step asserts ${expected}`);
        // THE HARNESS DERIVATION: the served factor, the merged/native answer, the label kind and the reason ALL come from
        // the rule, applied by the harness's own product functions. A hard-coded `sub_pixel` here would fail a correct
        // envelope answer.
        const outcome = await expectedStepOutcome({ payload, zoom: z, mode: 'max', devicePixelRatio: DPR, tierFactors: TIER_FACTORS, switchCssPx: SWITCH_CSS_PX, hysteresisZoom: HYSTERESIS_ZOOM, nativeAgg: maxAgg });
        const label = await readResolutionLabel();
        const reason = await readForcedReason();

        if (outcome.state === 'precondition-not-produced') {
          // AN ENVELOPE OUTCOME AT A NATIVE STEP: never a PASS. Assert the ENVELOPE expectation (Auto resolution at the
          // coarser served factor, with the envelope reason), then reach NO VERDICT (INCONCLUSIVE, exit 2) on the named line,
          // the SAME path section A uses for every step.
          expect(label.includes(RES_COPY.auto(outcome.served)), `the envelope answer must read Auto resolution, ${outcome.served}x (got "${label}")`);
          expect(reason === RES_COPY.envelopeReason, `the envelope reason statement is on the map (got ${JSON.stringify(reason)})`);
          throw new InconclusiveStep(preconditionNotProducedMessage(name, outcome));
        }
        if (outcome.state === 'zoom_floor') {
          throw new InconclusiveStep(`PRECONDITION-NOT-PRODUCED ${name} - no enabled factor reaches one device pixel at zoom ${z}: the ruled zoom-in state (I-22) shows and no cells are requested`);
        }

        if (outcome.label === 'auto') {
          // ── THE MERGED SIDE: the least coarse representable factor, "Auto resolution", and the DERIVED reason.
          if (payload.kind === 'global') {
          // `rule.factor` is the ladder's answer for this view.
          expect(outcome.served === rule.factor, `the served factor at zoom ${z} must be the rule's least coarse one (rule ${rule.factor}, served ${outcome.served})`);
          }
          expect(label.includes(RES_COPY.auto(outcome.served)), `the control must read Auto resolution, ${outcome.served}x (got "${label}")`);
          expect(label.includes(RES_COPY.max(outcome.served)) === false, `the control must NOT claim Max resolution while merged (got "${label}")`);
          const expectedReason = outcome.reason === 'envelope' ? RES_COPY.envelopeReason : RES_COPY.subPixelReason;
          expect(reason === expectedReason, `the forced reason statement is on the map (got ${JSON.stringify(reason)}, expected ${JSON.stringify(expectedReason)})`);
          // Observable 2's 1x equality cannot hold on a merged payload: the merged-side check is that every positive cell
          // still paints, which is the property the disclosure exists for.
          const expMerged = await expectedUnion(payload, layer, z);
          const sMerged = await canvasStats();
          expect(!sMerged.missing, 'no composite-grid canvas');
          // The GLOBAL merged held form is CELL-SCOPED: pixels at the authored alpha INSIDE the positive cells' projected
          // canvas rectangles, every positive cell painting, never the raw at-authored count over the whole canvas, which the
          // veil and the mapped-area edge fringe could satisfy vacuously.
          const heldMerged = await globalHeldForm(name, payload, layer, z);
          return `merged ${servedFactorLabel(payload)} -> "${RES_COPY.auto(outcome.served)}" + the ${outcome.reason} reason; ${foldedNote(folded)}, requested factor ${payload.factor}, served factor ${outcome.served}; ${heldMerged.positives} cells -> union ${heldMerged.census.union} px, ALL painted (${heldMerged.authored} at the authored alpha, the rest with the mapped-area edge over them), every positive cell painting`;
        }

        // ── THE NATIVE SIDE: the 1x payload, "Max resolution", and no reason statement.
        expect(outcome.served === outcome.native, `Max resolution must be served native (served ${outcome.served}, native ${outcome.native}, ${servedFactorLabel(payload)})`);
        expect(label.includes(RES_COPY.max(outcome.served)), `the control must read Max resolution, ${outcome.served}x (got "${label}")`);
        expect(reason === null, `a native view states no reason (got ${JSON.stringify(reason)})`);
        const pitch = await servedPitchDevicePx(payload, z, DPR);
        const exp = await expectedUnion(payload, layer, z);
        const s = await canvasStats();
        expect(!s.missing, 'no composite-grid canvas');
        expect(s.paint > 0, 'nothing painted (could-not-look)');
        // The GLOBAL native held form counts ONLY pixels INSIDE the positive cells' projected canvas rectangles and
        // asserts EVERY positive cell paints and EVERY pixel of the projected union is painted, scoped so the veil and the
        // mapped-area edge fringe (outside the rectangles) can never satisfy it and a dropped/shrunk cell can never hide.
        const held = await globalHeldForm(name, payload, layer, z);
        return `${servedFactorLabel(payload)} (${pitchText(pitch)} px/cell), ${foldedNote(folded)}, requested factor ${payload.factor}; ${held.positives} cells -> union ${held.census.union} px (the projected union of ${exp.positives} cells), ALL painted (${held.authored} at the authored alpha, the rest with the mapped-area edge over them), every positive cell painting, ${s.over} above, ${s.paint} painted, alpha ${s.maxA}, ${s.width}x${s.height}`;
      });
    }
    await closeOverlays();
  }

  // ── B. goldens (observable 3): default layer settings, Max z15 + Auto 13/14/15 ────────────────────────────────
  await openList({});
  await openMapDialog();
  for (const [mode, z] of [['max', 15], ['auto', 13], ['auto', 14], ['auto', 15]]) {
    const key = `${GEO_KEY}|${mode}|z${z}|1400x1000`;
    await step(`P7B.3 golden ${mode} zoom ${z}`, async () => {
      await setMode(mode);
      await setZoom(z);
      const s = await canvasStats();
      expect(!s.missing && s.paint > 0, 'nothing painted');
      captured[key] = { hash: s.hash, paint: s.paint, width: s.width, height: s.height };
      if (COMPARE_GOLDEN) {
        expect(golden[key], `no golden for ${key} (run with E2E_WRITE_GOLDEN=1 on the reference build)`);
        expect(golden[key].hash === s.hash && golden[key].paint === s.paint,
          `canvas differs from golden: paint ${s.paint} vs ${golden[key].paint}, hash ${s.hash.slice(0, 12)} vs ${golden[key].hash.slice(0, 12)}`);
        return `byte-identical to golden (${s.paint} px)`;
      }
      return `${s.paint} px, hash ${s.hash.slice(0, 12)} (recorded${WRITE_GOLDEN ? ', written' : ''})`;
    });
  }
  await closeOverlays();

  // ── C. observable 7 — Auto, sbtn only @60%, zooms 8..15: every positive cell paints ──────────────────────────
  // The 60% opacity this section ASSERTS AT is SEEDED here. Asserting pixels at the authored alpha without seeding it
  // (default 1.0) would paint 0 px at the authored alpha on every step and make the check vacuous. The opacity is the
  // 60% layer window, the same value section A uses.
  await openList({ visible: onlyLayer('pixel-sbtn'), opacity: opacity(ALPHA) });
  await openMapDialog();
  await setMode('auto');
  for (const z of [8, 9, 10, 11, 12, 13, 14, 15]) {
    const name = `P7B.7 Auto zoom ${z}, sbtn only: the payload's own paint check (ONLY pixels inside the positive cells' projected rectangles count — every positive cell paints and every pixel of the projected union is painted at >= the authored alpha)`;
    await step(name, async () => {
      // A mark PER STEP, immediately before this step's own zoom change (never one before the dialog opens).
      const after = payloads.mark();
      const afterReq = gridRequests.length;
      await setZoom(z);
      if (z <= 8) {
        // At zoom <= 8 the GLOBAL map draws no cells: the ZOOM-IN state. This is an ASSERTION THAT CAN PASS, never a
        // no-verdict: the served build's own caption is shown AND no grid request was made FOR THIS ZOOM. A cells payload at
        // z8 or no zoom-in state is a FAIL.
        const caption = await readZoomInState();
        expect(caption != null, `the ruled zoom-in state (I-22) must be shown at zoom ${z} (ruled decision 13: the map draws no cells here)`);
        const made = gridRequests.slice(afterReq).filter((u) => {
          try { return Number(new URL(u).searchParams.get('zoom')) === z; } catch { return false; }
        });
        expect(made.length === 0, `no grid request may be made FOR zoom ${z} (the zoom-in state draws no cells), but the page asked ${made.join(', ')}`);
        const stray = await payloads.newest({ kind: ROUTE, zoom: z }, { after });
        expect(stray == null, `a ${ROUTE} payload was recorded at zoom ${z} (${stray && stray.url}) — the zoom-in state draws no cells`);
        return `zoom-in state shown ("${caption.slice(0, 80)}"), no grid request for zoom ${z} after the watermark`;
      }
      const payload = await requireStepPayload(payloads, name, after, { zoom: z });
      const exp = await expectedUnion(payload, 'sbtn', z);
      expect(exp.positives > 0, 'no sbtn positives in the Auto payload — the control is vacuous');
      const s = await canvasStats();
      expect(!s.missing, 'no composite-grid canvas');
      // The composite pane carries the product's own footprint veil and mapped-area edge, so the raw exact union is not
      // applicable: the held form counts ONLY pixels at the authored alpha INSIDE the positive cells' projected canvas
      // rectangles and asserts every positive cell paints, exactly as section A. The held form is CELL-SCOPED, never the
      // raw at-authored count over the whole canvas (the footprint veil and the mapped-area edge fringe could satisfy that
      // vacuously).
      const held = await globalHeldForm(name, payload, 'sbtn', z);
      return `${servedFactorLabel(payload)} (global held form: ONLY pixels INSIDE the positive cells' projected rectangles count; every positive cell paints and every pixel of the projected union is painted), ${held.positives} cells -> union ${held.census.union} px, ALL painted (${held.authored} at the authored alpha, the rest with the mapped-area edge over them)`;
    });
  }
  await closeOverlays();

  // ── C2. NEGATIVE CONTROL — the payload check can FAIL ───────────────────────────────────────────────────────
  // A FRESH PAGE and the recorder CLEARED before the block, because the recorder keeps earlier steps' payloads — a
  // control that still saw one would pass for the wrong reason and is a FAIL.
  await step('P7B.control-negative: every grid response blocked on a fresh page, so the payload check REFUSES (no payload is never a pass)', async () => {
    const blocked = [];
    const block = (route) => { blocked.push(route.request().url()); return route.abort(); };
    await page.route(GRID_PAYLOAD_RE, block);
    try {
      payloads.clear();
      await openList({});
      const row = await rowFor(LOCATION_NAME);
      await row.locator('button', { hasText: /^map$/i }).first().click();
      await page.waitForSelector('.leaflet-container', { timeout: 60000 });
      for (let i = 0; i < 30 && blocked.length === 0; i++) await page.waitForTimeout(500);
      expect(blocked.length > 0, 'the page asked for a grid payload on this fresh page (every response blocked)');
      expect((await payloads.newest()) === null, "the control must not still see an earlier step's payload");
      let refusal = null;
      try { await requireStepPayload(payloads, 'the negative control', 0, { zoom: 13 }); } catch (err) { refusal = String(err && err.message ? err.message : err); }
      const routeName = 'global';
      expect(refusal != null && refusal.includes(`no ${routeName} payload recorded after watermark`), `the payload check must REFUSE naming the missing payload and the watermark (got: ${refusal ?? 'no refusal'})`);
      return `${blocked.length} grid response(s) blocked, no payload recorded, the check refused`;
    } finally {
      await page.unroute(GRID_PAYLOAD_RE, block);
      await closeOverlays();
    }
  });

  // ── D. PDF from the Details drawer: observables 8 and 5 ───────────────────────────────────────────────────────
  // Section D opens ONLY the drawer, after `closeOverlays` and a fresh `openList`, and the mount mark it returns IS
  // every step's window start for this section.
  await openList({});
  // The watermark is taken IMMEDIATELY BEFORE each step's own mode/zoom change, so only that step's request can be
  // recorded after it, never the earlier MAX z13 payload the previous iteration used, and never a payload the drawer's
  // opening produced. A zoom revisit at the same mode re-runs the request (the zoom is a REQUEST input,
  // `useVizgridMap.ts:851-870`), so a fresh mark is safe; if a client cache ever served such a revisit with no request,
  // the step reaches NO VERDICT (exit 2) BY DESIGN rather than reading another step's payload.
  const drawerWindowStart = await openDetailsDrawer();
  // THE DRAWER'S OPENING ZOOM: the fold's answer depends on it, so every section-D step line PRINTS it.
  const drawerOpeningZoom = await readZoom();
  console.log(`  (drawer opened at zoom ${drawerOpeningZoom})`);
  /** Click Download PDF and race the download against the button's own refusal text. The drawer's capture-readiness
   *  check refuses with report.exportNotReady when the basemap tile epoch has not SETTLED within its budget
   *  (~10 s); after a zoom change on the served build that can persist (tiles that never report loaded on this host),
   *  which is a property of the served basemap path, not of the paint under test. So: wait for the tiles, retry the
   *  click four times, and if the page still refuses with THAT text return `{ refused }` — the caller marks the step
   *  INCONCLUSIVE (suite exit 2, never 0). Any other refusal text throws (a real failure, exit 1). */
  // The refusal node carries `data-refusal="readiness"` for a capture-readiness refusal (PdfReportButton); the e2e
  // reads THAT discriminator, never the sentence — the sentence names what is pending and varies.
  const exportPdf = async () => {
    let lastError = null;
    for (let attempt = 1; attempt <= 4; attempt++) {
      // let the basemap tiles of the new view settle first — the readiness check waits for them
      await page.waitForFunction(() => {
        const tiles = document.querySelectorAll('.leaflet-tile');
        const pending = Array.from(tiles).filter((t) => !t.classList.contains('leaflet-tile-loaded'));
        return tiles.length > 0 && pending.length === 0;
      }, null, { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const errorLoc = page.locator('[data-testid="pdf-report-error"]');
      // BOTH racers are caught, so the loser's later timeout (or the page closing) can never surface as an unhandled
      // rejection. The download listener is armed BEFORE the click so a fast export cannot slip past it.
      const downloadSeen = page.waitForEvent('download', { timeout: 70000 })
        .then((d) => ({ download: d }))
        .catch(() => ({ timeout: 'download' }));
      await page.locator('[data-testid="pdf-report-button"]').click();
      // The previous attempt's refusal node stays in the DOM until the click clears it (PdfReportButton sets error null
      // at click time). Wait for that clearance before racing on a NEW refusal, so stale text cannot win the race and fake
      // a refusal of this attempt.
      await errorLoc.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
      const errorSeen = errorLoc.waitFor({ state: 'visible', timeout: 60000 })
        .then(async () => ({ error: (await errorLoc.textContent()) || 'refused', kind: await errorLoc.getAttribute('data-refusal') }))
        .catch(() => ({ timeout: 'error' }));
      const outcome = await Promise.race([downloadSeen, errorSeen]);
      if ('download' in outcome) {
        const p = await outcome.download.path();
        const bytes = fs.readFileSync(p);
        const text = bytes.toString('latin1');
        return { bytes, text, images: (text.match(/\/Subtype\s*\/Image/g) || []).length };
      }
      if ('timeout' in outcome) {
        throw new Error(`neither a download nor a refusal within 60 s after the click (${outcome.timeout} wait timed out)`);
      }
      lastError = outcome.error;
      if (outcome.kind !== 'readiness') {
        const detail = await page.locator('[data-testid="pdf-report-error-detail"]').textContent().catch(() => null);
        throw new Error(`export refused by the page: ${lastError}${detail ? ` (${detail})` : ''}`);
      }
      console.log(`  (attempt ${attempt}: the served readiness gate refused — "${lastError}"; retrying)`);
      // the error line stays until the next click; give the tile epoch time to settle
      await page.waitForTimeout(8000);
    }
    return { refused: lastError };
  };
  for (const [mode, z, obs] of [['max', 13, '8'], ['auto', 13, '8'], ['max', 15, '8'], ['max', 14, '5']]) {
    // THE EXPECTATION IS DERIVED, never a literal: PRESENT iff the mode is Max AND the served pitch of the payload the
    // page used at THIS zoom is under one device pixel. On the global path Max serves a coarse factor (the finest
    // clearing the 2 CSS px draw floor), so Max z13 expects ABSENT. Each step prints the served factor, the pitch and
    // the derived expectation.
    const name = `P7B.${obs} PDF ${mode} zoom ${z}: disclosure as derived from the served pitch (PRESENT iff Max and < 1 device px)`;
    await step(name, async () => {
      // THE RULE'S ANSWER FIRST: it needs no payload. The payload is SELECTED by this step's watermark + zoom + route,
      // never by the factor the rule expects, and the request's own answer is ASSERTED below, so a product that asks or
      // serves something else reaches a named FAILURE (exit 1). A user-chosen Auto's request factor is the ladder's own
      // `vizgridFactorForZoom` answer, which this suite does not restate, so only the Max steps assert the requested
      // factor.
      const rule = await expectedResolution({ zoom: z, devicePixelRatio: DPR, tierFactors: TIER_FACTORS, switchCssPx: SWITCH_CSS_PX, hysteresisZoom: HYSTERESIS_ZOOM });
      // The mark is taken immediately before THIS step's own mode/zoom change.
      const after = payloads.mark();
      await setMode(mode, { keyboard: true });
      await setZoom(z, { keyboard: true });
      const payload = await requireStepPayload(payloads, name, after, { zoom: z });
      // As in section A, the step's count reading is the last IN-WINDOW one (`setZoom`), taken before the payload; a
      // post-payload reading lies outside the half-open window and can never fire.
      // THE FOLDED EXPECTATION, computed AFTER the payload over the drawer's OWN window (the mount mark to this payload). It
      // is the harness's `expectedResolution` answer at the history the fold carries, so the requested factor is never a
      // literal: on the served config the walk reaches z14 at Max native (which writes Auto's 8) and both z13 steps hold it.
      const folded = await foldedAnswer({ windowStart: drawerWindowStart, payload, zoom: z, mode, stepName: name, surface: 'drawer' });
      expect(
        Number(payload.factor) === Number(folded.answer),
        `the request at zoom ${z} (mode ${mode}) must ask the folded factor ${folded.answer} (it asked ${payload.factor}; admissible histories ${JSON.stringify(folded.histories)})`,
      );
      const pitch = await servedPitchDevicePx(payload, z, DPR);
      const expected = mode === 'max' && pitch != null && pitch < 1;
      // On the GLOBAL route `finestDrawableFactorForZoom` always serves a factor that clears the draw floor, so Max is
      // never served under one device pixel there and the PRESENT arm of observable 8 is UNREACHABLE on the served build:
      // observable 8 asserts ABSENT. The PRESENT case is held in the browser lane (`pdfExportDisclosure.browser.test.tsx`)
      // and by the derived-pitch rule itself; this step says which arm it took.
      const derived = `${servedFactorLabel(payload)}, pitch ${pitchText(pitch)} px at DPR ${DPR} -> expected ${expected ? 'PRESENT' : 'ABSENT'}${expected ? '' : '; the PRESENT arm is UNREACHABLE on this route (Max always serves a factor clearing the draw floor) — held in the browser lane'}`;
      // THE STEP'S OUTCOME, FROM THE HARNESS DERIVATION: the reason is the rule's own, and an envelope outcome at a native
      // step is the SAME PRECONDITION-NOT-PRODUCED no-verdict section A reaches.
      const outcome = await expectedStepOutcome({ payload, zoom: z, mode, devicePixelRatio: DPR, tierFactors: TIER_FACTORS, switchCssPx: SWITCH_CSS_PX, hysteresisZoom: HYSTERESIS_ZOOM, nativeAgg: maxAgg });
      if (outcome.state === 'zoom_floor') {
        // A zoom_floor outcome carries NO claim to derive (`claimForPayload` REFUSES it), so it takes the SAME
        // PRECONDITION-NOT-PRODUCED no-verdict section A reaches, never a plain Error (exit 1).
        throw new InconclusiveStep(`PRECONDITION-NOT-PRODUCED ${name} - no enabled factor reaches one device pixel at zoom ${z}: the ruled zoom-in state (I-22) shows and no cells are requested`);
      }
      const pdf = await exportPdf();
      if (pdf.refused) {
        // NO VERDICT. The served drawer's capture-readiness check refused every attempt after the zoom change (a basemap
        // tile-epoch condition on this host), so this observable was neither shown nor contradicted on the served build in
        // this run: observable 8 is still held on real PDF bytes in the browser lane (pdfExportDisclosure.browser.test.tsx);
        // observable 5 (the served PDF matches the on-screen panel at Max zoom 14) has no other witness. The suite exits 2.
        throw new InconclusiveStep(`observable ${obs} reached no verdict on this served build — the capture-readiness gate refused 4 times: "${pdf.refused}"${obs === '5' ? ' (no other witness for observable 5)' : ' (observable 8 held in the browser lane)'}`);
      }
      expect(pdf.bytes.length > 1000 && pdf.text.startsWith('%PDF'), `not a PDF (${pdf.bytes.length} bytes)`);
      expect(pdf.images >= 2, `expected >= 2 image XObjects (two map panels), found ${pdf.images}`);
      if (outcome.state === 'precondition-not-produced') {
        // AN ENVELOPE OUTCOME AT A NATIVE STEP: assert the ENVELOPE expectation on the PDF (the envelope reason), then
        // reach NO VERDICT on the named line, never a PASS.
        // This branch runs BEFORE the disclosure and legend expectations, the SAME order section A uses. An envelope answer
        // can differ from the native expectation on those lines, and reaching them first would end the step in FAIL (exit 1)
        // instead of the INCONCLUSIVE that the PRECONDITION-NOT-PRODUCED contract requires.
        expect(pdf.text.includes(RES_COPY.envelopeReason), `the envelope export carries the envelope reason ("${RES_COPY.envelopeReason}")`);
        throw new InconclusiveStep(preconditionNotProducedMessage(name, outcome));
      }
      const has = pdf.text.includes(DISCLOSURE_EN);
      expect(has === expected, `disclosure ${has ? 'present' : 'absent'} in the PDF, expected ${expected ? 'present' : 'absent'} (${derived})`);
      // THE RESOLUTION LINE, from the ROUTE'S OWN claim: the global ladder's rule for a `viz/cells` payload, the served
      // build's own legacy scale for a `/grid` payload, never an `agg` compared with a `tier_factor`. The reason is stated
      // ONLY in the forced state (a user-chosen Auto states none).
      const claim = await claimForPayload({ payload, zoom: z, mode, rule, nativeAgg: maxAgg, devicePixelRatio: DPR });
      const servedPdf = servedFactor(payload);
      const nativeHere = mode === 'max' && claim.served != null && claim.served === claim.native;
      const line = nativeHere ? RES_COPY.resolutionMax(servedPdf) : RES_COPY.resolutionAuto(servedPdf);
      expect(pdf.text.includes(line), `the legend must state "${line}" (${servedFactorLabel(payload)}, mode ${mode}, route ${payload.kind}, merged ${claim.merged})`);
      // THE DERIVED REASON: never a hard-coded sub-pixel — the rule's own reason selects the copy.
      const expectedReason = claim.reason === 'envelope' ? RES_COPY.envelopeReason : RES_COPY.subPixelReason;
      if (nativeHere) {
        expect(pdf.text.includes(RES_COPY.subPixelReason) === false, `a native export states no forced reason ("${RES_COPY.subPixelReason}" is in the PDF)`);
        expect(pdf.text.includes(RES_COPY.envelopeReason) === false, `a native export states no forced reason ("${RES_COPY.envelopeReason}" is in the PDF)`);
      } else if (mode === 'max') {
        expect(pdf.text.includes(expectedReason), `the forced export carries the ${claim.reason} reason ("${expectedReason}")`);
      } else {
        expect(pdf.text.includes(RES_COPY.subPixelReason) === false, `a user-chosen Auto export carries no reason ("${RES_COPY.subPixelReason}" is in the PDF)`);
        expect(pdf.text.includes(RES_COPY.envelopeReason) === false, `a user-chosen Auto export carries no reason ("${RES_COPY.envelopeReason}" is in the PDF)`);
      }
      return `${derived}; legend "${line}"${nativeHere ? '' : mode === 'max' ? ` + the ${claim.reason} reason` : ' with no reason'}; ${foldedNote(folded)}, requested factor ${payload.factor}, served factor ${servedPdf}, drawer opening zoom ${drawerOpeningZoom}; ${pdf.bytes.length} bytes, ${pdf.images} images`;
    });
  }
} catch (err) {
  failed = true;
  console.log(`FAIL (uncaught) — ${String(err && err.stack ? err.stack : err).slice(0, 800)}`);
} finally {
  if (WRITE_GOLDEN && Object.keys(captured).length) {
    fs.mkdirSync(path.dirname(GOLDEN_FILE), { recursive: true });
    fs.writeFileSync(GOLDEN_FILE, JSON.stringify({ ...golden, ...captured }, null, 2) + '\n');
    console.log(`GOLDEN written: ${GOLDEN_FILE} (${Object.keys(captured).length} captures)`);
  }
  await browser.close();
}
if (failed) {
  console.log('RESULT: FAIL');
  process.exit(1);
}
if (inconclusive.length) {
  // exit 2 = INCONCLUSIVE, never 0: run.sh propagates it so the caller records the inconclusive result by name.
  // THREE classes reach no verdict here, and the message names EACH: a payload precondition that was not produced
  // (including the envelope outcome at a native step and the zoom floor, where the rule has no claim to derive), a
  // CANVAS ANCHOR that was not produced (the page carries no AOI boundary path matching the stored geometry, so the
  // cell-scoped held form cannot be placed on the canvas), and a capture-readiness refusal of the export. The zoom-in
  // state at zoom <= 8 is NOT one of them: section C ASSERTS it (and it can PASS).
  console.log(`RESULT: INCONCLUSIVE — ${inconclusive.length} step(s) reached no verdict (a payload precondition was not produced, the canvas anchor was not produced, or the capture-readiness gate refused the export): ${inconclusive.join('; ')}`);
  process.exit(2);
}
console.log('RESULT: PASS');
process.exit(0);
