// SPDX-License-Identifier: Apache-2.0
//
// Shared loader and harness for the served-build suites that read the global grid wire.
//
// Both `pdf-report-layout.e2e.mjs` and `presence-paint.e2e.mjs` import this module. It loads the repository's one
// wire decoder, records the grid payloads the page is served, and holds the helpers every payload-backed step
// needs, so the suites cannot drift into separate copies.
//
// Why a loader and not a second decoder: the served page reads the global grid
// (`viz-status -> viz/ensure -> viz/cells`) as a base64 -> zstd -> u16 wire, and the repository has exactly one TS
// decoder for it, `web/src/lib/vizgridWire.ts`, the mirror of `app/core/vizgrid.py` `decode_wire`, held
// word-for-word equal by `tests/fixtures/vizgrid_wire_v1.json`. A suite that unpacked the bits itself would be a
// duplicate oracle: it would never visibly disagree with the product until the wire changed, and then it would
// disagree in the direction that hides the defect. So this loader bundles that source file with the esbuild
// already in `web/node_modules` (the bundler vite/vitest use) and calls `decodeChunk`. No `fzstd` import and no
// bit unpacking lives in `tests/e2e/`.
//
// Also taken from the product, never re-derived here:
//   * `windowLatLngBounds` (renderBands.ts) - a tier cell's geographic bounds;
//   * `LATTICE_PITCH_DEG` (renderBands.ts) - the declared lattice pitch, so a served factor becomes a width in
//     degrees exactly as the product does it;
//   * `cellDeviceFootprintPx` (compositeGrid.ts) - the projection primitive, so a width in degrees becomes device
//     pixels exactly as `lib/subPixelPresence.ts` does it;
//   * `Drawn.POSITIVE` (vizgridWire.ts) - the decoded per-layer value that classifies a cell as positive. The
//     suites read the decoded word, never a suite-local rule over raw numbers.
//
// Shared helpers exported from here:
//   * `createPayloadRecorder` - answers "which payload did the page use, and at which zoom" the same way for
//     every suite;
//   * `requireStepPayload` - selects a step's payload by its watermark, zoom and route, never by the expected
//     answer;
//   * `claimForPayload` / `expectedStepOutcome` - the claim (served factor, merged/native,
//     label kind, the reason derived from the rule) and the envelope-at-native precondition-not-produced outcome;
//   * `readCellDetailChoice` / `chooseCellDetail` - a forced chip reads as the Max choice, and Auto is never
//     chosen by clicking a disabled control;
//   * `foldSurfaceHistory` / `createSurfaceTracker` / `readinessIdentity` - the history fold over one named
//     surface's window, the suite-side marks it reads, and the (fR, zR) readiness identity read from the product.
// A guard test (`web/src/lib/vizgridSuiteHarness.guard.test.ts`) holds each rule with a positive and a negative
// control, and a census holds that no suite keeps a second copy.

import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(here, '..', '..', 'web');
const require = createRequire(path.join(WEB_ROOT, 'package.json'));

/**
 * Thrown by a step that reached no verdict on this served build: a payload-backed step whose precondition was not
 * produced (no grid payload at the zoom, or a global-route request with no `zoom` to tie it to a step), or a PDF
 * step refused by the served drawer's capture-readiness check after the tile wait and four retries.
 * Never a PASS: it prints as INCONCLUSIVE naming the step and the reason, and the suite exits 2 (never 0) when
 * nothing else failed. `run.sh` propagates 2 and the deploy chain records `smoke=inconclusive rc=2` by name and
 * keeps the deploy. A real failure anywhere still wins: exit 1.
 *
 * One class, in the shared loader, because the recorder refuses with the same no-verdict kind: a payload-precondition
 * refusal and a capture-readiness refusal must not be two different things to the suite that consumes them.
 */
export class InconclusiveStep extends Error {}

/** The grid store is the only map path, so the one grid route the served page uses is the global wire
 *  (`viz/cells`). */
export const GRID_PAYLOAD_RE = /\/api\/lists\/[^/]+\/viz\/cells(?:\?|$)/;

let modPromise = null;
let injectedWire = null;

/**
 * Test seam. `bundleWebModules()` imports the bundle by absolute file URL, which the vitest module runner cannot
 * resolve, and esbuild itself refuses to load under jsdom (`TextEncoder` and `Uint8Array` live in two realms
 * there). A guard test that must prove the expected-reason derivation without a served build injects the product's
 * own modules here instead. The suites never call this: they take the real bundle.
 */
export function __setVizgridWireForTests(mod) {
  injectedWire = mod;
}

/** The repository's own TS modules, bundled once per process by the web toolchain's esbuild. */
export function loadVizgridWire() {
  if (injectedWire) return Promise.resolve(injectedWire);
  if (!modPromise) modPromise = bundleWebModules();
  return modPromise;
}

async function bundleWebModules() {
  const esbuildMod = await import(pathToFileURL(require.resolve('esbuild')).href);
  const build = esbuildMod.build ?? esbuildMod.default?.build;
  if (typeof build !== 'function') throw new Error('esbuild did not expose build()');
  // `vizgridCellCssPx` is exported by `renderBands.ts` (the one cell-width declaration `useVizgridMap` and
  // `MapLayers` read), and the fold's `nativeDrawableAt` calls it, so the entry below must re-export it. The guard
  // (`vizgridSuiteFoldAgreement.guard.test.tsx`, "the REAL bundle entry exports every name the fold destructures")
  // loads this entry without `__setVizgridWireForTests` and fails if a destructured name is missing.
  const src = (p) => JSON.stringify(path.join(WEB_ROOT, 'src', 'lib', p));
  // The readiness loop's declarations live in `web/src/hooks/useVizgridMap.ts`, not `src/lib`, so the path helper is
  // explicit: the entry cannot silently point at a file that does not exist.
  const srcHooks = (p) => JSON.stringify(path.join(WEB_ROOT, 'src', 'hooks', p));
  const entry = [
    `export { decodeChunk, Drawn, VizCellState, VIZGRID_CHUNK } from ${src('vizgridWire.ts')};`,
    `export { LATTICE_PITCH_DEG, windowLatLngBounds, vizgridFactorForZoom, nativeFactorOf, vizgridCellCssPx, VIZGRID_DRAW_FLOOR_CSS_PX } from ${src('renderBands.ts')};`,
    // The presence-paint held form counts pixels at the authored alpha, so it must show that the product's own
    // footprint-veil alpha is outside that window. The alpha is a product constant, never a suite-local literal;
    // the loader reads it and `compositeGrid.ts` is unchanged.
    `export { cellDeviceFootprintPx, NOT_CALCULATED_ALPHA } from ${src('compositeGrid.ts')};`,
    `export { resolutionClaim, SUB_PIXEL_PITCH_DEVICE_PX } from ${src('subPixelPresence.ts')};`,
    // The readiness-read discriminator (fR, zR) is read from the product, never restated in the harness: the fold
    // classifies a (fR, zR) entry with the product's own declarations. The draw floor lives in `renderBands.ts`;
    // `readinessFactor` / `readinessZoom` live with the readiness loop in `web/src/hooks/useVizgridMap.ts`.
    `export { readinessFactor, readinessZoom } from ${srcHooks('useVizgridMap.ts')};`,
  ].join('\n');
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 't1b-vizgridwire-'));
  const outfile = path.join(outDir, 'vizgridWire.bundle.mjs');
  // The bundler's package search path. esbuild resolves a bare import out of the importing file's `node_modules`
  // walk; its JS API does not read the `NODE_PATH` environment variable (only the CLI does), so a package that the
  // running tree's install does not carry cannot be found here no matter what the environment says.
  // `tests/e2e/run.sh` exports `NODE_PATH` when the tree's `web/node_modules` is missing a dependency the bundle
  // needs (a stale install; the deploy chain links the clone's install instead of running `npm ci`), and the loader
  // hands that path list to esbuild. An empty list adds nothing, so resolution is unchanged whenever the tree's own
  // install is complete.
  const nodePaths = (process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean);
  try {
    await build({
      stdin: { contents: entry, resolveDir: WEB_ROOT, sourcefile: 't1bVizgridWireLoader.ts', loader: 'ts' },
      bundle: true,
      format: 'esm',
      platform: 'node',
      outfile,
      logLevel: 'silent',
      ...(nodePaths.length > 0 ? { nodePaths } : {}),
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    // The bundle is read into memory by the import above, so the temp dir does not outlive the run.
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

/**
 * The positive cells of one layer in a payload the page was served, as `[west, south, east, north]` bounds, read
 * from the product's own decoder and the product's own cell-bounds derivation.
 *
 * Every chunk's words are decoded with `decodeChunk`; a cell is positive when its decoded word is
 * `Drawn.POSITIVE` (states 3/4/5).
 */
export async function positiveCellBounds(payload, layerId) {
  const { decodeChunk, Drawn, windowLatLngBounds } = await loadVizgridWire();
  const layer = (payload.json.layers || []).find((l) => l.id === layerId);
  if (!layer) return [];
  const out = [];
  for (const raw of layer.chunks || []) {
    const ch = decodeChunk(raw);
    for (let r = 0; r < ch.h; r++) {
      for (let c = 0; c < ch.w; c++) {
        const i = r * ch.w + c;
        if (ch.known[i] !== 1 || ch.drawn[i] !== Drawn.POSITIVE) continue;
        const [[south, west], [north, east]] = windowLatLngBounds(
          { row0: ch.row0 + r, col0: ch.col0 + c, row1: ch.row0 + r + 1, col1: ch.col0 + c + 1 },
          ch.factor,
        );
        out.push([west, south, east, north]);
      }
    }
  }
  return out;
}

/** The served cell's width in degrees: the served factor x the declared lattice pitch. `null` when
 *  the payload names no served tier (a `below_draw_floor` answer). */
export async function servedCellWidthDeg(payload) {
  const { LATTICE_PITCH_DEG } = await loadVizgridWire();
  const f = payload.json.served_factor;
  return Number.isFinite(f) && f > 0 ? f * LATTICE_PITCH_DEG : null;
}

/** The served cell's on-screen pitch in device pixels at `zoom` / `dpr`, through the product's
 *  `cellDeviceFootprintPx`. `null` when the payload names no served tier. */
export async function servedPitchDevicePx(payload, zoom, devicePixelRatio) {
  const { cellDeviceFootprintPx } = await loadVizgridWire();
  const cellWidthDeg = await servedCellWidthDeg(payload);
  if (cellWidthDeg == null) return null;
  return cellDeviceFootprintPx({ cellWidthDeg, zoom, devicePixelRatio });
}

/** The served tier as a printed label: the wire's `served_factor`. */
export function servedFactorLabel(payload) {
  return `factor ${payload.json.served_factor}`;
}

/** The served tier as a number (the wire's `served_factor`). */
export function servedFactor(payload) {
  const f = payload.json.served_factor;
  return Number.isFinite(Number(f)) ? Number(f) : null;
}

/** The payload's own size, for the precondition-not-produced line: chunks and cells as served. */
export async function payloadCounts(payload) {
  const layers = payload.json.layers || [];
  const { decodeChunk } = await loadVizgridWire();
  let chunks = 0;
  let cells = 0;
  for (const layer of layers) {
    for (const raw of layer.chunks || []) {
      const ch = decodeChunk(raw);
      chunks += 1;
      cells += ch.h * ch.w;
    }
  }
  return { chunks, cells };
}

/**
 * What the rule says this view draws, computed from the suite's own DPR and the served ladder through the product's
 * own functions (`vizgridFactorForZoom`, `nativeFactorOf`, `vizgridCellCssPx` via `cellDeviceFootprintPx`,
 * `resolutionClaim`).
 *
 * One auto size: native is drawn exactly where its own cell clears one device pixel at this step's DPR (the native
 * question, the same one the product asks). Everywhere else the view draws what chosen Auto draws at this settled
 * zoom with the caller's history (`history`: `null` is the cold open) and the served band switch and hold window.
 * The fold (`foldSurfaceHistory`) supplies `history` for a history-dependent step, so one declaration answers both
 * the cold and the folded case. `resolution` is `'native'` when native is drawn, `'merged'` when Auto's answer is
 * coarser, and `'zoom_floor'` when Auto's answer is null (no enabled factor is drawable).
 *
 * The switch is an optional input, read from the served `render_bands[0].cell_px` by the suite; when the table is
 * absent `vizgridFactorForZoom` falls back to its own default, exactly as the product does. There is deliberately no
 * numeric literal for an expected factor here: a literal is exactly the second oracle this harness must not keep.
 */
export async function expectedResolution({ zoom, devicePixelRatio, tierFactors, switchCssPx, hysteresisZoom, history = null }) {
  const {
    vizgridFactorForZoom,
    nativeFactorOf,
    resolutionClaim,
    SUB_PIXEL_PITCH_DEVICE_PX,
    LATTICE_PITCH_DEG,
    cellDeviceFootprintPx,
  } = await loadVizgridWire();
  const native = nativeFactorOf(tierFactors);
  const nativeCellCssPx =
    native == null ? null : cellDeviceFootprintPx({ cellWidthDeg: native * LATTICE_PITCH_DEG, zoom, devicePixelRatio: 1 });
  // The native question, at one device pixel: the same comparison `useVizgridMap` makes.
  const nativeDrawable = nativeCellCssPx != null && nativeCellCssPx * devicePixelRatio >= SUB_PIXEL_PITCH_DEVICE_PX;
  // Everywhere else: Auto's own tier rule with the caller's history (`history`, from the fold; `null` is the cold
  // open). `switchCssPx` / `hysteresisZoom` undefined use the product's own defaults.
  const autoFactor = vizgridFactorForZoom({ zoom, factors: tierFactors, current: history, hysteresisZoom, switchCssPx });
  const factor = nativeDrawable ? native : autoFactor;
  // At the zoom floor Auto's answer is null too, so there is no claim to derive. The branch carries explicit `null`s
  // (never absent keys) so a caller cannot read an `undefined` measurement as a real one; `expectedStepOutcome`
  // returns the named `zoom_floor` outcome and `claimForPayload` refuses.
  if (factor == null) return { resolution: 'zoom_floor', factor: null, reason: null, native, nativeCellCssPx: null, claim: null };
  const claim = resolutionClaim({
    // The rule this helper answers is the user's choice at Max ("what does Max draw here"), so a merged answer is
    // the forced state and carries its reason. The suites assert the chosen-Auto case separately (no reason).
    mode: 'max',
    servedRatio: factor,
    nativeRatio: native,
    nativeCellCssPx,
    // `resolutionClaim` takes the DPR as `devicePixelRatio`; without it the helper returns `reason: null` for every
    // merged step, and the derived expectation would no longer come from the rule.
    devicePixelRatio,
  });
  // `nativeCellCssPx` and `claim` are returned so the served-payload claim below (`claimForPayload`) applies the
  // same rule to the served ratio without recomputing the native cell's size: one measurement, one claim.
  return {
    resolution: factor === native ? 'native' : 'merged',
    factor,
    reason: claim.reason,
    native,
    nativeCellCssPx,
    claim,
  };
}

/**
 * The served ladder, from the served build: `meta.viz.tier_factors`, or a named setup failure. A hard-coded fallback
 * would let a deployment whose ladder differs from the shipped one derive expectations from a ladder the page was
 * never served. The suite's setup catches this and exits 2, never 0.
 */
export function tierFactorsFromMeta(meta) {
  const factors = meta && meta.viz && meta.viz.tier_factors;
  if (!Array.isArray(factors) || factors.length === 0) {
    throw new Error(
      'SETUP FAILED: the served /api/meta carries no `viz.tier_factors` (the served ladder) - suite expectations are derived from the SERVED ladder and there is no hard-coded fallback (verdict-2 F6)',
    );
  }
  return factors;
}

/**
 * The step's own payload, selected by what the step did - its watermark, its zoom and its route - never by the
 * answer the rule expects. A filter that names the expected factor turns a product regression into a timeout and a
 * silent INCONCLUSIVE (exit 2, deploy kept) instead of the named failure the same defect deserves: the requested
 * and served factors are asserted by the caller after selection.
 *
 * The wire's request always carries `zoom` (`web/src/api/endpoints.ts`). A genuinely absent payload is the only
 * INCONCLUSIVE, and the refusal names the filter and the watermark - never "it drew no cells there", which
 * misstates a filter mismatch.
 *
 * There is one route (the `viz/cells` wire), so there is nothing to infer and no second filter to wait on; the
 * worst case before INCONCLUSIVE is the documented `timeout`.
 */
export async function requireStepPayload(payloads, stepName, after, { zoom = null, timeout = 8000 } = {}) {
  const filter = { kind: 'global', zoom };
  const payload = await payloads.waitFor(filter, { after, timeout });
  if (payload) return payload;
  throw new InconclusiveStep(
    `PRECONDITION-NOT-PRODUCED ${stepName} - no global payload recorded after watermark ${after} answering ${JSON.stringify(filter)}`,
  );
}

/**
 * The route's own claim: the global wire's served factor against the global ladder's rule (applied to the served
 * ratio, so an envelope-coarsened answer carries the envelope reason). The label kind follows the product's own
 * rule (`CellDetailChip.tsx`: `merged` outranks the mode), so a merged view reads Auto whatever the user asked for.
 */
export async function claimForPayload({ payload, zoom, mode, rule, devicePixelRatio }) {
  // A `zoom_floor` rule carries no `nativeCellCssPx` and no claim; building one would hand `resolutionClaim` an
  // undefined measurement. The caller takes the named `zoom_floor` outcome instead.
  if (rule && rule.resolution === 'zoom_floor') {
    throw new Error(
      'claimForPayload: the rule resolved to zoom_floor (no enabled factor reaches a device pixel at this zoom), so there is no claim to build - take the named zoom_floor outcome (F5)',
    );
  }
  const served = servedFactor(payload);
  const { resolutionClaim } = await loadVizgridWire();
  const claim = resolutionClaim({
    mode,
    servedRatio: served,
    nativeRatio: rule.native,
    nativeCellCssPx: rule.nativeCellCssPx,
    devicePixelRatio,
  });
  return {
    served,
    native: rule.native,
    merged: claim.merged,
    reason: claim.reason,
    label: mode === 'max' && !claim.merged ? 'max' : 'auto',
  };
}

/**
 * The step's expectation, in one place: for a selected payload, the step's zoom, the requested mode, the suite's DPR
 * and the served ladders, the claim (served factor, merged/native, label kind Max/Auto, expected reason from the
 * rule) - and, when the step is a Max step at a native zoom whose served factor is coarser, the
 * precondition-not-produced outcome carrying the served factor and the payload's own chunk and cell counts, so the
 * caller never passes it.
 *
 * Why `reason === 'envelope'` is the discriminator: `resolutionClaim` states `envelope` only when native was
 * drawable at the served zoom (`nativeCellCssPx x dpr >= SUB_PIXEL_PITCH_DEVICE_PX`) and the cells drawn are still
 * coarser than native - so the merge came from the request's size (a budget substitution), not from the zoom. That
 * is exactly the "envelope outcome at a native step", which ends INCONCLUSIVE. A `sub_pixel` merge is the
 * forced-Auto state the step asserts normally.
 */
export async function expectedStepOutcome({ payload, zoom, mode, devicePixelRatio, tierFactors, switchCssPx, hysteresisZoom, nativeAgg = null }) {
  const rule = await expectedResolution({ zoom, devicePixelRatio, tierFactors, switchCssPx, hysteresisZoom });
  // At the zoom floor there is no enabled factor to draw, so there is no claim - return the named `zoom_floor`
  // outcome rather than deriving one from an undefined `nativeCellCssPx`.
  if (rule.resolution === 'zoom_floor') {
    return {
      state: 'zoom_floor',
      served: servedFactor(payload),
      native: rule.native,
      merged: null,
      label: null,
      reason: 'zoom_floor',
      requestFactor: null,
      resolution: 'zoom_floor',
      counts: null,
    };
  }
  const claim = await claimForPayload({ payload, zoom, mode, rule, nativeAgg, devicePixelRatio });
  const envelopeAtNative = mode === 'max' && claim.merged && claim.reason === 'envelope';
  return {
    state: envelopeAtNative ? 'precondition-not-produced' : 'verdict',
    served: claim.served,
    native: claim.native,
    merged: claim.merged,
    label: claim.label,
    reason: claim.reason,
    // The global route's requested factor (the rule's answer at this zoom); `null` for any other payload kind.
    requestFactor: payload.kind === 'global' ? rule.factor : null,
    resolution: rule.resolution,
    counts: envelopeAtNative ? await payloadCounts(payload) : null,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The history fold.
//
// Why a fold: a forced step's request factor is a function of the map's own Auto history, so a suite that asserts
// it must replay that history from the payloads the page was actually served. Folding every `viz/cells` response on
// the route would feed one history from two surfaces' maps (both centred on the same Location, so the bbox cannot
// tell them apart), and a history the fold cannot attribute would silently produce a factor-mismatch FAIL. The
// fold below attributes entries to one named surface window, carries every history the product could hold where
// the evidence is ambiguous, and routes what it cannot pin down to a named INCONCLUSIVE (exit 2) instead of
// guessing.
//
// The three named routes are thrown as `InconclusiveStep`, the no-verdict class both suites already catch:
//   `HISTORY-UNATTRIBUTABLE <step> - <which entry or surface count>`
//   `HISTORY-UNCONVERGED <step> - admissible histories <set> answer <factors>`
//   `HISTORY-REMOUNT <step> - a mount mark <n> falls inside the window`
// ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════

const HISTORY_UNATTRIBUTABLE = 'HISTORY-UNATTRIBUTABLE';
const HISTORY_UNCONVERGED = 'HISTORY-UNCONVERGED';
const HISTORY_REMOUNT = 'HISTORY-REMOUNT';

/**
 * The per-surface container map: the DOM node each grid-drawing surface's Leaflet map lives in. These are product
 * selectors, cited so the attribution cannot drift from the DOM it describes:
 *   * `drawer`     - `[data-testid="drawer-boundary-map"]` (`web/src/components/LocationDetailDrawer.tsx`);
 *   * `map-dialog` - `.map-overlay[data-surface="location"]` (`web/src/components/MapView.tsx`);
 *   * `overlay`    - `.map-overlay[data-surface="overlay"]` (`web/src/components/MapView.tsx`), the list page's main
 *                    map, which renders no grid pane and issues no `viz/cells` request (see the tracker doc).
 */
export const SURFACE_CONTAINERS = {
  'map-dialog': '.map-overlay[data-surface="location"] .leaflet-container',
  drawer: '[data-testid="drawer-boundary-map"] .leaflet-container',
  overlay: '.map-overlay[data-surface="overlay"] .leaflet-container',
};

/** Web-Mercator Y in world units (the full Mercator range spans 1.0), matching Leaflet's `SphericalMercator`. */
const mercatorY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);

/**
 * Attribute one request to the surface that issued it. The request's `bbox` is a product-side identity of the
 * issuing map's view: it is the visible view's cells plus one rim at the requested factor (`useVizgridMap.ts`,
 * `cellWindowWithRim` + `windowLatLngBounds`), so its projected extent in world units is the issuing container's CSS
 * width/height divided by Leaflet's world size (`256 * 2^zoom`) plus two cells (one rim each side) and up to two
 * more cells of floor/ceil lattice snapping. Each candidate surface is matched against its own container size at
 * this request's factor/zoom; exactly one match attributes the request, while zero or more than one match is
 * `null` - HISTORY-UNATTRIBUTABLE, never a guess. A readiness read's `bbox` is a footprint block, not a viewport,
 * so it does not match here; the fold attributes it by the product's own readiness identity instead.
 */
export function matchRequestSurface({ bbox, zoom, factor, surfaces = [], latticePitchDeg = null, cellSlack = 2.5 }) {
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) return null;
  if (!Number.isFinite(zoom) || !Number.isFinite(factor) || factor < 1) return null;
  if (!Number.isFinite(latticePitchDeg) || latticePitchDeg <= 0) return null;
  const [west, south, east, north] = bbox;
  const world = 256 * Math.pow(2, zoom);
  const projW = Math.abs(east - west) / 360;
  const projH = Math.abs(mercatorY(north) - mercatorY(south));
  // One `factor` cell's extent: CSS px in x, Mercator world units in y at this bbox's latitude (the lattice pitch is
  // a latitude span, so the y extent is the Mercator image of that span, not a constant).
  const cellCssPxW = (factor * latticePitchDeg * world) / 360;
  const cellCssPxH = (mercatorY(north) - mercatorY(north - factor * latticePitchDeg)) * world;
  const close = (proj, containerCssPx, cellCssPx) => {
    if (!(cellCssPx > 0)) return false;
    const expected = (containerCssPx + 2 * cellCssPx) / world; // the view plus one rim each side
    return Math.abs(proj - expected) <= (cellSlack * cellCssPx) / world;
  };
  const hits = surfaces.filter((s) => close(projW, s.width, cellCssPxW) && close(projH, s.height, cellCssPxH));
  return hits.length === 1 ? hits[0].id : null;
}

/**
 * The surface marker: the suite records, against the recorder's one clock, every open or close of a grid-drawing
 * surface and every list load (mount marks), every chosen-mode change before and after it settles (mode marks), the
 * surface count at each observation, and the surface's own zoom readings. The fold reads these arrays; the suites
 * never interpret them.
 *
 * Per surface, not page-wide: a surface is identified by the product container its map lives in
 * (`SURFACE_CONTAINERS` above), and every count/attribution below is scoped to that container. The list page's main
 * map is `MapView` on `surface="overlay"`, where the grid store is off (`vizgridOn = vizgridSwitchOn && surface !==
 * 'overlay'`) and the overlay branch passes neither `renderData` nor `vizgrid` to `MapLayers`, so `hasPixelPayload`
 * is false and the pane is never rendered. The overlay contributes zero panes and zero `viz/cells` requests.
 */
export function createSurfaceTracker(page, recorder) {
  const mountMarks = [];
  const modeMarks = [];
  const surfaceCounts = [];
  const zoomReadings = [];
  // Per surface: the count of grid panes within one named surface's own container, never a page-wide count. A
  // second surface's pane can never be read as this surface's, and the overlay list map contributes zero.
  const paneCount = (surface) => {
    const sel = SURFACE_CONTAINERS[surface];
    if (sel === undefined) {
      throw new Error(`createSurfaceTracker: unknown surface ${JSON.stringify(surface)} (known: ${Object.keys(SURFACE_CONTAINERS).join(', ')})`);
    }
    return page.locator(`${sel} .leaflet-luc-composite-grid-pane`).count();
  };
  return {
    mountMarks,
    modeMarks,
    surfaceCounts,
    zoomReadings,
    /**
     * A grid surface is being opened: the mount mark is the window's start, and it is taken before the click so the
     * surface's own opening request is inside its own window (the product computes that request from the cold
     * history the fresh mount holds, so excluding it would lose the factor it wrote). The pane does not exist before
     * the open, so the surface count for this start is recorded by `confirmSurfaceCount(at)` once it is mounted, and
     * the chosen mode by `confirmMode(at)` - both at this same point.
     */
    openSurface(kind = 'open') {
      const at = recorder.markPoint();
      mountMarks.push({ at, kind });
      return at;
    },
    /** The surface count observed for a window's start (`at`), recorded once the pane is mounted. */
    async confirmSurfaceCount(at, surface) {
      surfaceCounts.push({ at, surface, count: await paneCount(surface) });
      return at;
    },
    /**
     * The chosen mode the surface opened in, recorded at the window's start. The mark precedes the surface's own
     * opening request, so the fold never has to guess that request's mode: without it an opening entry would be
     * folded under both modes, which is a needless ambiguity at a zoom where the two answers differ.
     */
    async confirmMode(at) {
      const chip = cellDetailChip(page);
      // The chip renders with the surface's own chip zone, a moment after the pane; a short bounded wait keeps this
      // from racing the first paint. A page that never renders it is a real defect, and `readCellDetailChoice` then
      // refuses by name rather than recording a guessed mode.
      await chip.waitFor({ timeout: 10000 }).catch(() => {});
      modeMarks.push({ at, kind: 'after', mode: await readCellDetailChoice(page) });
      return at;
    },
    /** A surface closed, or the list reloaded: a mount mark only (a page load unmounts every surface). */
    mount(kind = 'close') {
      mountMarks.push({ at: recorder.markPoint(), kind });
      return this;
    },
    /** The surface count at the current point (a change inside the window, or the step). */
    async observe(surface) {
      const at = recorder.markPoint();
      surfaceCounts.push({ at, surface, count: await paneCount(surface) });
      return at;
    },
    /** The chosen-mode change, before the click. */
    modeBefore(mode) {
      modeMarks.push({ at: recorder.markPoint(), kind: 'before', mode });
      return this;
    },
    /** The chosen-mode change, after it settled. */
    modeAfter(mode) {
      modeMarks.push({ at: recorder.markPoint(), kind: 'after', mode });
      return this;
    },
    /** The surface's own zoom reading. */
    zoom(z) {
      zoomReadings.push({ at: recorder.markPoint(), zoom: z });
      return this;
    },
  };
}

/**
 * The readiness-read identity: the (fR, zR) pair the drawer's readiness loop asks at. Both values are read from the
 * product (`readinessFactor` / `readinessZoom` / the product's own draw floor, through the loader), never restated
 * in the harness, so the discriminator cannot drift from the loop it describes.
 */
export async function readinessIdentity({ tierFactors, readinessFloorCssPx = null }) {
  const { readinessFactor, readinessZoom, VIZGRID_DRAW_FLOOR_CSS_PX } = await loadVizgridWire();
  const fR = readinessFactor(tierFactors);
  const zR = readinessZoom(fR, readinessFloorCssPx ?? VIZGRID_DRAW_FLOOR_CSS_PX);
  return { fR, zR };
}

/**
 * The history fold. Replay the product's own Auto-history write rule over the `viz/cells` entries the page was
 * served inside one surface's window, and answer what the rule says the step draws at `zoom`.
 *
 * Attribution: the window runs from the surface's open mark to the step's payload. The surface count must be
 * exactly 1 at the window's start, at every change inside it and at the step; an entry must carry a present,
 * integer `zoom` and the suite's own `dpr`. That `zoom` is the zoom the product's request carries:
 * `useVizgridMap.ts` sends `Math.round(zoom)`, and Leaflet's default snap of 1 keeps the settled zoom integral, so
 * the carried zoom is integral by construction. A second surface, a zoom-less or fractional-zoom entry, or a foreign
 * dpr is `HISTORY-UNATTRIBUTABLE`, never a silent inclusion. The per-request `bbox` is the discriminator that
 * attributes an entry to a surface (`matchRequestSurface`); it is never used as a proxy for the zoom.
 *
 * Which zoom the rule is computed at: the product computes its rule from the settled zoom it holds (`autoFactor`,
 * `nativeDrawable` and the history write in `useVizgridMap.ts`) and sends `Math.round(settled)`. On a served run the
 * settled zoom is integral (no fractional zoom snap is configured), so the two are the same number and `entry.zoom`
 * is exactly the rule's zoom. Where a caller mirrors a run whose settled zoom was fractional - the fold-agreement
 * guard drives the hook directly, which a real map cannot - it sets `entry.computedZoom` to the settled zoom the
 * product computed from, and the fold applies the write rule at that zoom while attributing the entry by the
 * carried `entry.zoom`. The `zoom` argument below is the same settled zoom for the step's answer.
 *
 * Write rule (mirrors the product exactly): a refused (non-2xx) response, a readiness read, or a response with no
 * served factor writes nothing; a Max request at a zoom/DPR where native is drawable writes Auto's answer at that
 * zoom (or leaves the history unchanged when that answer is null); anything else writes the served factor. The
 * history persists across a Max<->Auto change (the product's effect re-runs on the mode and resets only on `!on`),
 * so the fold never resets at a mode mark.
 *
 * Uncertainty: an entry the product may have discarded (its response arrived after a later request was issued), an
 * entry that may be a readiness read, and an entry whose chosen mode is uncertain (issued between a mode mark's
 * click and its settled reading) are all folded both ways. The fold therefore carries the set of histories the
 * product could hold, and the step's expectation is `expectedResolution` at each of them; when they differ the step
 * ends `HISTORY-UNCONVERGED` rather than asserting a guess.
 *
 * Attribution is per request: the recorder tags every entry with the surface that issued it (`e.surface`, resolved
 * by `matchRequestSurface`), so a two-surface window is still attributable - the step surface's own entries are
 * folded and another surface's are excluded - while an entry with no discriminator (`e.surface == null`) is
 * `HISTORY-UNATTRIBUTABLE`. The surface-count check below is scoped to the step surface's own container.
 *
 * `readiness` is `{ fR, zR }` read from the product (`readinessFactor` / `readinessZoom` through the loader), never
 * restated here.
 */
export async function foldSurfaceHistory({
  entries = [],
  requests = [],
  stepName = 'the step',
  surface = 'the surface',
  windowStart,
  windowEnd,
  surfaceCounts = [],
  mountMarks = [],
  modeMarks = [],
  zoomReadings = [],
  zoom,
  mode = 'max',
  devicePixelRatio,
  tierFactors,
  switchCssPx,
  hysteresisZoom,
  readiness = null,
}) {
  const { vizgridFactorForZoom, nativeFactorOf, vizgridCellCssPx, SUB_PIXEL_PITCH_DEVICE_PX } = await loadVizgridWire();
  if (!windowStart || !windowEnd || !Number.isFinite(windowStart.tick) || !Number.isFinite(windowEnd.tick)) {
    throw new InconclusiveStep(
      `${HISTORY_UNATTRIBUTABLE} ${stepName} - the ${surface} window is not defined (windowStart ${JSON.stringify(windowStart)}, windowEnd ${JSON.stringify(windowEnd)})`,
    );
  }
  const inWindow = (at) => at != null && at.tick > windowStart.tick && at.tick <= windowEnd.tick;
  // The fold's window is half-open at its end: the step's own payload is the boundary, not an input. The product
  // computes the request factor before its own response arrives, so folding that response would predict the request
  // from an answer it could not have read (and would hide a second map's earlier entry behind it).
  const beforeEnd = (at) => at != null && at.tick > windowStart.tick && at.tick < windowEnd.tick;

  // Remount: the product's history restarts on a fresh mount, and the window never reaches back past its own
  // mount, so any other mount mark strictly inside the window makes the history unattributable.
  for (const m of mountMarks) {
    if (inWindow(m.at)) {
      throw new InconclusiveStep(
        `${HISTORY_REMOUNT} ${stepName} - a mount mark (${m.kind || 'mount'}) falls inside the ${surface} window (tick ${m.at.tick})`,
      );
    }
  }

  // The step surface's own count: its container must hold exactly one grid pane at the window's start and at every
  // reading inside the window. Scoped to the step surface, so a second surface's pane is never read as this one's
  // and the overlay list map's zero panes are irrelevant.
  const counts = surfaceCounts.filter(
    (c) => c.surface === surface && c.at != null && c.at.tick >= windowStart.tick && c.at.tick <= windowEnd.tick,
  );
  if (!counts.some((c) => c.at.tick === windowStart.tick)) {
    throw new InconclusiveStep(
      `${HISTORY_UNATTRIBUTABLE} ${stepName} - no surface-count reading for the ${surface} surface at the window's start (tick ${windowStart.tick})`,
    );
  }
  for (const c of counts) {
    if (c.count !== 1) {
      throw new InconclusiveStep(
        `${HISTORY_UNATTRIBUTABLE} ${stepName} - surface count ${c.count} for the ${surface} surface at tick ${c.at.tick} (exactly one grid pane must be mounted in this surface's container)`,
      );
    }
  }

  // The entries: only `viz/cells` entries in the window, each with a present integer zoom and the suite's DPR, and
  // each attributed to the step surface by its own per-request discriminator (`e.surface`, resolved by the recorder
  // via `matchRequestSurface`). An entry with no discriminator is unattributable; an entry owned by another surface
  // is excluded, so a two-surface window is still attributable.
  const resolveSurface = async (v) => (v != null && typeof v.then === 'function' ? await v : (v ?? null));
  // The (fR, zR) identity is read from the product, never restated. An entry at that identity writes nothing unless
  // the surface's own zoom readings in the window include zR, in which case it may also be a drawn request. A
  // readiness read is the drawer's alone (`LocationDetailDrawer.tsx`; MapView passes `readiness: false`), and its
  // `bbox` is a footprint block, not a viewport, so the bbox discriminator cannot attribute it - the identity is its
  // per-surface discriminator.
  const zRSeen = zoomReadings.some((r) => r.at != null && beforeEnd(r.at) && r.zoom === readiness?.zR);
  const isReadinessRead = (e) => readiness != null && e.factor === readiness.fR && e.zoom === readiness.zR;
  const attributed = [];
  for (const e of entries) {
    if (!beforeEnd({ tick: e.tick })) continue;
    if (e.kind !== 'global') continue;
    if (e.zoom == null) {
      throw new InconclusiveStep(`${HISTORY_UNATTRIBUTABLE} ${stepName} - entry #${e.seq} (tick ${e.tick}) carries no zoom`);
    }
    if (!Number.isInteger(e.zoom)) {
      throw new InconclusiveStep(
        `${HISTORY_UNATTRIBUTABLE} ${stepName} - entry #${e.seq} (tick ${e.tick}) carries a non-integer zoom ${e.zoom} (the settled zoom is integral)`,
      );
    }
    if (e.dpr !== devicePixelRatio) {
      throw new InconclusiveStep(
        `${HISTORY_UNATTRIBUTABLE} ${stepName} - entry #${e.seq} (tick ${e.tick}) carries dpr ${e.dpr}, the suite's DPR is ${devicePixelRatio}`,
      );
    }
    const owner = await resolveSurface(e.surface);
    if (owner == null) {
      // A readiness read carries the product's own (fR, zR) identity, so it is attributed to the drawer (the one
      // surface that makes it); every other unattributable entry is refused, never guessed.
      if (isReadinessRead(e)) {
        if (surface === 'drawer') attributed.push(e);
        continue;
      }
      throw new InconclusiveStep(
        `${HISTORY_UNATTRIBUTABLE} ${stepName} - entry #${e.seq} (tick ${e.tick}) has no per-request surface discriminator (bbox ${JSON.stringify(e.bbox ?? null)}, zoom ${e.zoom}); the request cannot be tied to the ${surface} surface`,
      );
    }
    if (owner !== surface) continue; // another surface's request: excluded, never folded into this history
    attributed.push(e);
  }

  const native = nativeFactorOf(tierFactors);
  const nativeDrawableAt = (z) =>
    native != null && vizgridCellCssPx(native, z) * devicePixelRatio >= SUB_PIXEL_PITCH_DEVICE_PX;
  /** The zoom the product's rule was computed at for this entry: the settled zoom when the caller can see it
   *  (`computedZoom`), else the carried `zoom` - equal on every served run, because the settled zoom is integral
   *  there and `Math.round` is the identity. */
  const ruleZoom = (e) => (Number.isFinite(e.computedZoom) ? e.computedZoom : e.zoom);

  /** The chosen mode at the entry's issue point, from the mode marks. A `before` mark whose settled reading had not
   *  happened when the request was issued leaves the mode uncertain (both modes). */
  const modeFor = (e) => {
    const issue = e.issueTick ?? -1;
    const prior = modeMarks.filter((m) => m.at != null && m.at.tick < issue);
    if (prior.length === 0) return ['max', 'auto'];
    const last = prior[prior.length - 1];
    if (last.kind === 'after') return [last.mode];
    const settled = modeMarks.find((m) => m.kind === 'after' && m.at.tick > last.at.tick);
    if (settled && settled.at.tick < issue) return [settled.mode];
    return ['max', 'auto'];
  };

  // Resolve every request's surface once into a local Map: the recorder's shared request records are read here,
  // never mutated.
  const ownerOf = new Map();
  for (const r of requests) ownerOf.set(r, await resolveSurface(r.surface));
  const isReadinessRequest = (r) => readiness != null && r.factor === readiness.fR && r.zoom === readiness.zR;
  /** The product may have discarded this response: a later drawn request of this surface was issued before this
   *  response arrived. */
  const possiblyDiscarded = (e) =>
    e.issueTick != null && requests.some(
      (r) => ownerOf.get(r) === surface && !isReadinessRequest(r) && r.tick > e.issueTick && r.tick < e.tick,
    );

  /** The write rule, applied to one incoming history. The rule is computed at the entry's rule zoom: the settled
   *  zoom the product computed from, which equals the carried `e.zoom` on a served run. */
  const write = (h, e, mode, json) => {
    if (e.status != null && (e.status < 200 || e.status >= 300)) return h; // a refused response commits nothing
    const served = Number(json && json.served_factor);
    if (!Number.isFinite(served)) return h; // a response with no served factor writes nothing
    if (mode === 'max' && nativeDrawableAt(ruleZoom(e))) {
      const auto = vizgridFactorForZoom({ zoom: ruleZoom(e), factors: tierFactors, current: h, hysteresisZoom, switchCssPx });
      return auto == null ? h : auto;
    }
    return served;
  };

  let states = new Set([null]);
  for (const e of attributed) {
    const json = await e.json;
    if (isReadinessRead(e) && !zRSeen) continue; // a certain readiness read writes nothing
    const readinessAmbiguous = isReadinessRead(e) && zRSeen;
    const modes = modeFor(e);
    const discardable = possiblyDiscarded(e);
    const next = new Set();
    for (const h of states) {
      for (const m of modes) next.add(write(h, e, m, json));
      if (discardable || readinessAmbiguous) next.add(h);
    }
    states = next;
  }

  const histories = [...states].sort((a, b) => (a == null ? -1 : b == null ? 1 : a - b));
  // The step's own expectation, at each admissible history. For a forced (Max) step it is the harness's
  // `expectedResolution` answer (native where native is drawable, Auto's history-held answer everywhere else) - the
  // same factor the product's `requestedFactor` is. A chosen Auto step never asks native, so its expectation is
  // Auto's own tier rule at that history, exactly the product's `requestedFactor` for that mode.
  const answers = [];
  for (const h of states) {
    const rule = await expectedResolution({ zoom, devicePixelRatio, tierFactors, switchCssPx, hysteresisZoom, history: h });
    answers.push(mode === 'auto' ? vizgridFactorForZoom({ zoom, factors: tierFactors, current: h, hysteresisZoom, switchCssPx }) : rule.factor);
  }
  const unique = [...new Set(answers)];
  if (unique.length !== 1) {
    throw new InconclusiveStep(
      `${HISTORY_UNCONVERGED} ${stepName} - admissible histories ${JSON.stringify(histories)} answer ${JSON.stringify(unique)} (the ${surface} window's history cannot be pinned down)`,
    );
  }
  return { answer: unique[0], histories, mode, entries: attributed, surface };
}

/**
 * The precondition-not-produced line, in one place: the step name, the served factor and the payload's own chunk and
 * cell counts, so a log grep matches. Both suites print this, so they cannot drift into two spellings of the same
 * no-verdict.
 */
export function preconditionNotProducedMessage(stepName, outcome) {
  const counts = outcome.counts || { chunks: 0, cells: 0 };
  return `PRECONDITION-NOT-PRODUCED ${stepName} - served factor ${outcome.served}, chunks ${counts.chunks}, cells ${counts.cells}`;
}

// ── Cell-detail choice ───────────────────────────────────────────────────────────────────────────────────────
//
// The chip is a two-state control, but in the forced state (`CellDetailChip.tsx`: `mode === 'max' &&
// forcedReason != null`) it renders `aria-disabled="true"`, `data-forced-reason="sub_pixel"|"envelope"` and
// `aria-pressed="false"` while the user's choice is still Max. A suite that read `aria-pressed` alone would read
// 'auto' while the choice was Max, and then click a control the product makes a no-op - a silent wrong-mode step.
// The pair below is the one reading and the one chooser for the suite that consumes this loader.

export const CELL_DETAIL_CHIP_SELECTOR = 'button[aria-pressed][aria-label^="Cell detail"]';

/**
 * Test seam: the guard test injects an `aria-pressed`-only reading here and runs it through the same
 * `readCellDetailChoice`, so the forced-chip rule is shown to change the answer rather than asserted against a local
 * copy of itself. The suites never call this.
 */
let injectedChoiceReader = null;
export function __setCellDetailChoiceReaderForTests(reader) {
  injectedChoiceReader = reader;
}

/** The chip locator, one selector (the suites' `.last()` matches the visible surface's chip). */
export function cellDetailChip(page) {
  return page.locator(CELL_DETAIL_CHIP_SELECTOR).last();
}

/** True when the chip is the forced Max chip the screen cannot show (`aria-disabled`, the discriminator the click
 *  path gates on). Its `data-forced-reason` says why (sub_pixel / envelope); the choice it reports is still Max. */
export async function isCellDetailForced(page) {
  const chip = cellDetailChip(page);
  if ((await chip.count()) === 0) return false;
  return (await chip.getAttribute('aria-disabled')) === 'true';
}

/**
 * The choice the chip reports: 'max' when the chip is the Max choice - pressed, or forced (aria-disabled +
 * data-forced-reason), because a forced chip is the Max choice the screen cannot show - and 'auto' when Auto was
 * chosen. This is not `aria-pressed`: the forced chip is un-pressed by design and still Max.
 */
export async function readCellDetailChoice(page) {
  if (injectedChoiceReader) return injectedChoiceReader(page);
  const chip = cellDetailChip(page);
  if ((await chip.count()) === 0) {
    throw new Error(`no cell-detail chip on the page (${CELL_DETAIL_CHIP_SELECTOR})`);
  }
  const pressed = (await chip.getAttribute('aria-pressed')) === 'true';
  const forced = (await chip.getAttribute('aria-disabled')) === 'true';
  return pressed || forced ? 'max' : 'auto';
}

/**
 * Choose the cell-detail mode, with the forced state handled: a no-op when the choice already matches; otherwise
 * click the chip - except that choosing Auto from the forced view must first reach a zoom where Max is drawable
 * (`zoomIn()`), because the product refuses the click while `aria-disabled` (so the click would be a silent lie).
 * Never a click on a disabled chip: the guard before `click()` throws if one is still forced.
 *
 * The choice is re-read after the click and the call refuses by name when it did not change, so a click the product
 * ignored can never be reported as success. `zoomIn()` must return the resulting zoom (a number) when it is used,
 * and the result carries that zoom so the caller knows it must take a new watermark and payload for it:
 * `{ mode, zoomed, zoom }` (`zoom` is `null` when no zoom-in happened).
 */
export async function chooseCellDetail(page, mode, zoomIn) {
  if (mode !== 'auto' && mode !== 'max') {
    throw new Error(`chooseCellDetail: mode must be 'auto' or 'max' (got ${JSON.stringify(mode)})`);
  }
  if ((await readCellDetailChoice(page)) === mode) return { mode, zoomed: false, zoom: null };
  let zoomed = false;
  let resultingZoom = null;
  if (mode === 'auto' && (await isCellDetailForced(page))) {
    if (typeof zoomIn !== 'function') {
      throw new Error(
        "chooseCellDetail('auto'): the chip is the FORCED Max chip (aria-disabled) and no zoomIn() was supplied to reach a zoom where Max is drawable",
      );
    }
    for (let i = 0; i < 24 && (await isCellDetailForced(page)); i++) {
      const z = await zoomIn();
      if (!Number.isFinite(z)) {
        throw new Error(
          "chooseCellDetail('auto'): zoomIn() must RETURN the resulting zoom (a number) so the caller can take a new watermark and payload for it (F8)",
        );
      }
      resultingZoom = z;
      zoomed = true;
    }
    if (await isCellDetailForced(page)) {
      throw new Error("chooseCellDetail('auto'): the chip is STILL the forced Max chip after 24 zoom-in steps");
    }
  }
  const chip = cellDetailChip(page);
  if ((await chip.getAttribute('aria-disabled')) === 'true') {
    throw new Error('chooseCellDetail: refusing to click the aria-disabled (forced Max) cell-detail chip');
  }
  await chip.click();
  const after = await readCellDetailChoice(page);
  if (after !== mode) {
    throw new Error(
      `chooseCellDetail: the choice still reads '${after}' after the click - the product ignored it, so the step did not reach '${mode}' (F8)`,
    );
  }
  return { mode, zoomed, zoom: resultingZoom };
}

/**
 * The EN copy the page renders for the two resolutions and the two forced reasons, read from the shipped catalog: a
 * literal here could drift from the page, and a drifted expectation is a suite that passes for the wrong reason.
 */
export function resolutionCopy() {
  const catalog = JSON.parse(
    fs.readFileSync(path.join(WEB_ROOT, 'src', 'locales', 'en', 'map.json'), 'utf-8'),
  );
  const chips = catalog.chips || {};
  const withRatio = (template, ratio) => String(template || '').replace('{{ratio}}', String(ratio));
  return {
    chipName: chips.cellDetail,
    max: (factor) => withRatio(chips.cellDetailMax, factor),
    auto: (factor) => withRatio(chips.cellDetailAutoRatio, factor),
    subPixelReason: chips.cellDetailForcedSubPixel,
    envelopeReason: chips.cellDetailForcedEnvelope,
    resolutionMax: (factor) => withRatio((catalog.report || {}).resolutionMax, factor),
    resolutionAuto: (factor) => withRatio((catalog.report || {}).resolutionAuto, factor),
  };
}

/**
 * The query parameters that tie a recorded request to the step that asked for it.
 *
 * `zoom` is on the `viz/cells` request (`web/src/api/endpoints.ts`). `factor` is the global wire's requested tier:
 * Max asks the rule's factor and Auto asks its own, so it is a mode parameter. `band` / `agg` were the retired
 * per-location `/grid` route's parameters and are read only when present.
 */
function requestParams(url) {
  // `dpr` is the ratio the product sends on every cells request; the fold attributes an entry only when its `dpr`
  // equals the suite's own DPR.
  const out = { zoom: null, factor: null, band: null, agg: null, dpr: null, bbox: null };
  try {
    const sp = new URL(url).searchParams;
    for (const key of ['zoom', 'factor', 'band', 'agg', 'dpr']) {
      const raw = sp.get(key);
      const n = raw == null || raw === '' ? null : Number(raw);
      out[key] = Number.isFinite(n) ? n : null;
    }
    // The request's `bbox` is the per-request surface discriminator: it is the issuing map's view snapped to the
    // requested factor's lattice and grown by one rim cell (`useVizgridMap.ts`). Absent or malformed, it stays null
    // and the fold reports the entry unattributable.
    const rawBbox = sp.get('bbox');
    if (rawBbox) {
      const parts = rawBbox.split(',').map(Number);
      if (parts.length === 4 && parts.every(Number.isFinite)) out.bbox = parts;
    }
  } catch { /* a non-absolute url cannot carry the query */ }
  return out;
}

/**
 * The per-request surface discriminator. Read every mounted surface container's own pixel size and match the
 * request's `bbox`/`zoom` to it (`matchRequestSurface`). Resolved at request time, so the entry carries the surface
 * that issued it. A closed page, a bbox that matches no container, or one that matches more than one resolves to
 * `null` - the fold then reports the entry HISTORY-UNATTRIBUTABLE, never a guess.
 */
async function surfaceOfRequest(page, params) {
  if (!params.bbox || !Number.isFinite(params.zoom) || !Number.isFinite(params.factor)) return null;
  const { LATTICE_PITCH_DEG } = await loadVizgridWire();
  const surfaces = await page
    .evaluate((containers) => {
      const out = [];
      for (const [id, sel] of Object.entries(containers)) {
        const el = document.querySelector(sel);
        if (el) out.push({ id, width: el.clientWidth, height: el.clientHeight });
      }
      return out;
    }, SURFACE_CONTAINERS)
    .catch(() => null);
  if (!surfaces) return null;
  return matchRequestSurface({ bbox: params.bbox, zoom: params.zoom, factor: params.factor, surfaces, latticePitchDeg: LATTICE_PITCH_DEG });
}

/**
 * Records every grid payload the page is served, newest last. Each entry keeps its own `seq` watermark and the
 * request's own query parameters, so "the payload the page used for this step" is answerable without guessing from
 * arrival order, and the body is a promise so a caller can await it.
 *
 * Why a watermark and the mode parameters: the recorder lives for the page's whole life - across `openList`
 * reloads, layers, modes, and both the dialog's and the drawer's maps - and the Max and Auto requests at one zoom
 * can carry identical parameters (at DPR 1 both ask 8 at z13, so `factor` cannot tell them apart). Matching by zoom
 * alone would let the Auto z13 step read the earlier Max z13 payload and derive its expectation from the wrong
 * mode. So a step takes `mark()` before its mode/zoom change and passes `{ after: mark }` with its own mode
 * parameters; an entry recorded at or before the watermark is a previous step's by construction.
 */
export function createPayloadRecorder(page) {
  let seq = 0; // responses recorded (the watermark `mark()` returns, unchanged)
  let reqSeq = 0; // grid REQUESTS issued (the issue order the fold's discard test needs)
  // One ordering clock over both events: the fold's window, its mount/mode marks and its "was this response
  // superseded?" test all compare ticks, and a tick that advanced only on responses could not order a request
  // against a mark taken between two responses.
  let tick = 0;
  const entries = [];
  const requests = [];
  // Playwright reports the same `Request` object to `page.on('request')` and `response.request()`, so this WeakMap
  // pairs a response with the exact request it answers (an identical URL reissued does not skew the older
  // response's issueTick). The URL fallback below keeps the recorder usable if the object is ever not shared.
  const requestByObject = new WeakMap();
  page.on('request', (r) => {
    const url = r.url();
    if (!GRID_PAYLOAD_RE.test(url)) return;
    reqSeq += 1;
    tick += 1;
    const params = requestParams(url);
    const record = {
      seq: reqSeq, tick, url, dpr: params.dpr, factor: params.factor, zoom: params.zoom, bbox: params.bbox,
      // The surface that issued this request, from its own bbox/zoom, resolved at request time.
      surface: surfaceOfRequest(page, params),
      matched: false,
    };
    requests.push(record);
    try { requestByObject.set(r, record); } catch { /* a request object that cannot be a WeakMap key */ }
  });
  page.on('response', (r) => {
    const url = r.url();
    if (!GRID_PAYLOAD_RE.test(url)) return;
    // The request this response answers: the EXACT one Playwright reports; the newest still-unmatched same-URL
    // request is only a fallback. A response to a superseded request is still recorded (the fold needs to see it).
    let issued = null;
    try { issued = requestByObject.get(r.request()) ?? null; } catch { issued = null; }
    if (issued) issued.matched = true;
    else {
      for (let i = requests.length - 1; i >= 0; i--) {
        if (requests[i].url === url && !requests[i].matched) { requests[i].matched = true; issued = requests[i]; break; }
      }
    }
    tick += 1;
    entries.push({
      seq: ++seq,
      tick,
      // The request issue sequence, the response's HTTP status, the request's `dpr`, its `bbox`/`zoom` and the
      // surface that issued it.
      issued: issued ? issued.seq : null,
      issueTick: issued ? issued.tick : null,
      surface: issued ? issued.surface : Promise.resolve(null),
      status: typeof r.status === 'function' ? r.status() : null,
      kind: 'global',
      url,
      ...requestParams(url),
      json: r.json().catch(() => null),
    });
  });

  /** `factor` is a global-route mode parameter; `band`/`agg` are the legacy route's. Each is read only where it
   *  exists, so one filter object answers both routes (the caller passes all three). */
  const matches = (e, filter) => {
    if (filter.zoom != null && e.zoom !== filter.zoom) return false;
    if (filter.kind != null && e.kind !== filter.kind) return false;
    if (e.kind === 'global') {
      if (filter.factor != null && e.factor !== filter.factor) return false;
    } else {
      if (filter.band != null && e.band !== filter.band) return false;
      if (filter.agg != null && e.agg !== filter.agg) return false;
    }
    return true;
  };

  return {
    entries,
    requests,
    /**
     * The fold's window mark: `{ seq, req, tick }` at the moment of the call. `seq` is the same watermark `mark()`
     * returns; `tick` orders this point against every request, response, mount mark, mode mark and surface count the
     * suite records, so the fold's window and its "was this response superseded?" test share one clock.
     */
    markPoint() {
      return { seq, req: reqSeq, tick };
    },
    /**
     * The per-step watermark: call this immediately before the step's own mode/zoom change, and pass it to
     * `requireStepPayload` as `after`. Every entry recorded at or before it belongs to a previous step, so a payload
     * the opening view or a transit zoom produced can never answer this step. One watermark per layer/loop (taken
     * before the dialog opens) is not enough: the opening-view Auto payload and every transit payload land after it
     * and can be selected for a Max step at the same zoom.
     */
    mark() {
      return seq;
    },
    /** Drop every recorded payload (the negative control must not see an earlier step's). */
    clear() {
      entries.length = 0;
    },
    /**
     * The newest payload recorded after `after` that answers `filter`; awaits its body.
     *
     * A global-route request that carries no `zoom` cannot be tied to a step, and silently never matching it would
     * turn every payload-backed step into a quiet INCONCLUSIVE that exercised nothing. The wire always sets it
     * (`web/src/api/endpoints.ts`), so this is a named refusal.
     */
    async newest(filter = {}, { after = 0 } = {}) {
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (e.seq <= after) continue;
        if (e.zoom == null) {
          throw new InconclusiveStep(
            `a viz/cells request without \`zoom\` cannot be tied to the step that asked for it (${e.url})`,
          );
        }
        if (!matches(e, filter)) continue;
        const j = await e.json;
        if (!j) continue;
        if (Array.isArray(j.layers)) return { ...e, json: j };
      }
      return null;
    },
    /** Wait until a payload recorded after `after` answers `filter`, then return it (or null on timeout). */
    async waitFor(filter = {}, { after = 0, timeout = 8000 } = {}) {
      const deadline = Date.now() + timeout;
      for (;;) {
        const p = await this.newest(filter, { after });
        if (p) return p;
        if (Date.now() > deadline) return null;
        await page.waitForResponse((r) => {
          if (!GRID_PAYLOAD_RE.test(r.url())) return false;
          if (filter.zoom == null) return true;
          try {
            return Number(new URL(r.url()).searchParams.get('zoom')) === filter.zoom;
          } catch {
            return false;
          }
        }, { timeout: 1500 }).catch(() => {});
      }
    },
  };
}
