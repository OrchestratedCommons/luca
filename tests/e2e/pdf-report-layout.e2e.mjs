// SPDX-License-Identifier: Apache-2.0
//
// PDF export readiness, PDF page layout and the pinned Order column on a SERVED build, in real Chromium (Playwright),
// on REAL PDF BYTES and RENDERED geometry.
//
//   node tests/e2e/pdf-report-layout.e2e.mjs            # against BASE_URL (default http://127.0.0.1:8000)
//
// Exit 0 = every step passed; 1 = a step failed (named); 2 = INCONCLUSIVE - setup failed, or a step's PRECONDITION could
// not be produced on this host, so the observable was neither shown nor contradicted (run.sh propagates 2). Two
// distinct classes reach no verdict: (a) A1.fast - the fast-zoom race was not caught in four drawer openings; (b) the
// payload precondition - no grid payload recorded after the step's own watermark (this includes the recorder's refusal
// of a global-route request that carries no `zoom` to tie it to a step), in which case the step prints
// `PRECONDITION-NOT-PRODUCED <step> - no grid payload recorded after watermark <n> answering <filter>` and is never a
// PASS. A capture-readiness refusal of a positive export step is a FAILURE here (exit 1), never inconclusive.
//
// This suite runs on the shared harness (`tests/e2e/vizgridWire.mjs`): the step's payload is selected by WHAT THE STEP
// DID (watermark + zoom + route), never by the answer the rule expects; the served/native/merged claim and its REASON
// are derived by the harness from the SERVED ladder at this suite's device pixel ratio (`expectedStepOutcome`); and
// the cell-detail choice is read and changed only through `readCellDetailChoice` / `chooseCellDetail`. In particular:
//   - the expected forced reason comes from the harness derivation, not a hard-coded `sub_pixel`, and an envelope
//     outcome at a NATIVE step prints the named `PRECONDITION-NOT-PRODUCED <step> - served factor <f>, chunks <n>,
//     cells <c>` line and is INCONCLUSIVE, never a PASS;
//   - a forced chip must not be read as Auto from `aria-pressed` alone (the harness never clicks an aria-disabled
//     control).
// The PDF map image is the Details pane as it stood at export (same zoom, same extent, same drawn cells, Max or Auto
// as shown), which is what A1.2 compares.
//
// Observables, location "161" of the property-selected fixture list:
//   A1.fast  FAST zoom from 16: three Minus presses 120 ms apart, basemap tiles still pending at >= 1 of them (that is
//            what makes Leaflet abort tiles), landing 12..14; then, after the new view's tiles load, Download PDF
//            SUCCEEDS on the first click at the landed zoom - no corrective zoom in between. Deterministic on any
//            host: for the step every basemap tile response is HELD E2E_TILE_HOLD_MS (default 1500 ms) with the
//            browser cache disabled, so tiles are provably pending at the presses; exit 2 remains only when even held
//            tiles are not pending at a press. CONTROL: E2E_CONTROL_STUB_TILE_ABORT=1 rewrites the served bundle's
//            tile-epoch wiring so its tileabort/tileunload handlers are no-ops, runs A1.fast alone, and the step
//            must FAIL (the export stays refused because the tile epoch never retires aborted tiles).
//   A1.1     Max zoom 13: export succeeds; the PDF's sub-pixel disclosure MATCHES THE SERVED PITCH (present iff the
//            payload the page used was served at a pitch under one device pixel; on the global path Max z13 is
//            served a coarse factor, so the derived expectation is ABSENT); >= 3 image XObjects (pie + 2 maps).
//            The ABSENT note and the PRESENT "Auto resolution, Nx" line plus the rule's own forced reason are
//            consistent: the note answers "may an isolated present cell be invisible in these images?" and the line
//            answers "what resolution were these images printed at?". At Max z13 the view is forced to Auto (native
//            is 0.58 device px), so the export prints the coarse factor, the note's premise (Max resolution printed
//            under one pixel) does not hold, and the reason statement belongs to the forced state itself. N is the
//            SERVED factor, which on this cold step is the one Auto answers at z13 (8); the assertions read
//            `outcome.served`, never a literal. The reason copy is looked up by the reason the rule names.
//   A1.2     Max zoom 14: the PDF's RIGHT map panel matches the on-screen panel. METHOD: both rasters (the PDF image
//            XObject decoded from its FlateDecode + PNG-predictor stream; a Playwright screenshot of the drawer's
//            .map-container with the same overlays hidden that the capture strips) are box-downsampled to a 32 x 32 grid
//            of mean RGB; the metric is the mean absolute channel difference normalised to [0, 1]. TOLERANCE: the match
//            must be <= 0.02 AND <= one third of the CONTROL, where the control is the same PDF panel against a
//            screenshot of the panel at zoom 12 (different tiles, same place). The relative half of the tolerance is
//            what makes the check discriminating on low-contrast imagery, where every whole-panel mean is small.
//   A1.3     NEGATIVE CONTROL, tiles HELD (basemap tile requests never answered): the export is refused, the refusal is
//            the readiness kind, names "basemap tiles loading (n of m loaded)", and sits BELOW the drawer buttons.
//   A1.4     NEGATIVE CONTROL, tiles FAILING (requests aborted): unchanged behaviour - refused, naming the failed tiles.
//   A2       the report has FOUR fixed pages: page 1 the details/loss/alerts sections (no image, no text past the
//            right margin by jsPDF's own Helvetica metrics), page 2 the two map panels (both on one page, the first
//            draw an image), page 3 the drivers block (the pie at the left margin, the explanation box right of it,
//            and every driver label the screen shows), page 4 "Data used" and "How to cite the data".
//   A3       page 2: each caption's glyph tops sit >= 6 pt below its image (baseline placed 6 pt + ascent below).
//   A5       the footer band on EVERY page: the list and the location with its order, the report date and
//            "Page X of N", and no body text run inside the band.
//   A4       the Order column header + first data cell stay at the container's left edge after a horizontal scroll, opaque,
//            on top (hit-test), on BOTH tabs at 390 and 1600 px.

import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { FIXTURE_REQUIRED_LOCATIONS, selectFixtureList, gotoListById } from './fixture-list.mjs';
import { cellDetailChip, chooseCellDetail, createPayloadRecorder, createSurfaceTracker, expectedResolution, expectedStepOutcome, foldSurfaceHistory, InconclusiveStep, preconditionNotProducedMessage, readinessIdentity, readCellDetailChoice, requireStepPayload, resolutionCopy, servedFactorLabel, servedPitchDevicePx } from './vizgridWire.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const { jsPDF } = require('jspdf');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
// the list is chosen by PROPERTY (COMPLETE, >= 200 locations, carries 161 and 243), never by name (see fixture-list.mjs)
const MIN_LOCATIONS = Number(process.env.E2E_MIN_LOCATIONS || '200');
const LOCATION_NAME = process.env.E2E_LOCATION_NAME || '161';
const HEADLESS = process.env.E2E_HEADED !== '1';
const DISCLOSURE_EN = process.env.E2E_DISCLOSURE_TEXT
  || 'Note: at this zoom a source cell is under one screen pixel at Max cell detail, so an isolated present cell may not be visible in these images. Zoom in or use Auto cell detail.';
const PAGE_W = 841.89; const PAGE_H = 595.28; const MARGIN = 40; const PIE_PX = 200;
// the footer band the report reserves on every page, and the English copy the served build states (env-overridable)
const FOOTER_BAND = 18;
const DATA_USED_EN = process.env.E2E_DATA_USED_TEXT || 'Data used';
const CITE_EN = process.env.E2E_CITE_TEXT || 'How to cite the data';
const REPORT_DATE_PREFIX = process.env.E2E_REPORT_DATE_PREFIX || 'Report date';
const DIFF_TOL = 0.02; const DIFF_CONTROL_RATIO = 3; const GRID = 32;
const TILE_ROUTE = '**/api/basemap/**/tiles/**';
const TILE_HOLD_MS = Number(process.env.E2E_TILE_HOLD_MS || 1500);
const STUB_CONTROL = process.env.E2E_CONTROL_STUB_TILE_ABORT === '1';

let failed = false;
const results = [];
const inconclusive = [];
// `InconclusiveStep` comes from the shared loader (`tests/e2e/vizgridWire.mjs`); it is also the class the payload
// recorder refuses with, so there is one no-verdict kind for both suites. Never a pass, never a failure.
function expect(cond, msg) { if (!cond) throw new Error(msg); }
async function step(name, fn) {
  if (STUB_CONTROL && !name.startsWith('V36.A1.fast')) { console.log(`SKIP ${name} (stubbed-handler control run: A1.fast only)`); return; }
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name}${note ? ` — ${note}` : ''} (${Date.now() - t0} ms)`);
  } catch (err) {
    if (err instanceof InconclusiveStep) {
      inconclusive.push(name);
      results.push({ name, ok: null });
      console.log(`INCONCLUSIVE ${name} — ${String(err.message).slice(0, 600)}`);
      return;
    }
    failed = true;
    results.push({ name, ok: false });
    console.log(`FAIL ${name} — ${String(err && err.message ? err.message : err).slice(0, 600)}`);
  }
}

// ── setup ────────────────────────────────────────────────────────────────────────────────────────────────────────
const api = async (p) => { const r = await fetch(BASE + p); if (r.status !== 200) throw new Error(`GET ${p} -> ${r.status}`); return r.json(); };
let list; let location; let meta; let SWITCH_CSS_PX; let HYSTERESIS_ZOOM; let READINESS;
try {
  list = await selectFixtureList(BASE, {
    minLocationCount: MIN_LOCATIONS,
    requiredLocationNames: FIXTURE_REQUIRED_LOCATIONS,
  });
  meta = await api('/api/meta');
  // The ladder is the SERVED one or there is no rule to derive expectations from. A hard-coded fallback ladder would
  // let the suite pass by restating the rule it checks, so a `/api/meta` without `viz.tier_factors` is a named setup
  // INCONCLUSIVE (exit 2), never a silent default.
  if (!(meta.viz && Array.isArray(meta.viz.tier_factors) && meta.viz.tier_factors.length > 0)) {
    throw new Error('the served /api/meta carries no viz.tier_factors (the served ladder) - expectations cannot be derived from a hard-coded fallback');
  }
  // The band rule and the readiness identity are read inside this try, so a served `/api/meta` that omits them is a
  // named setup INCONCLUSIVE (exit 2), never an uncaught exception (exit 1). They are the SERVED tier switch
  // (`render_bands[0].cell_px`) and hold window (`hysteresis_zoom`), exactly as `useVizgridMap` reads them; absent,
  // the harness falls back to the product's own declarations.
  SWITCH_CSS_PX = meta.render_bands?.[0]?.cell_px;
  HYSTERESIS_ZOOM = meta.hysteresis_zoom;
  READINESS = await readinessIdentity({ tierFactors: meta.viz.tier_factors, readinessFloorCssPx: meta.viz.draw_floor_css_px });
  const post = await api(`/api/lists/${list.list_id}/results/post2020`);
  location = (post.rows || []).find((r) => String(r.name ?? r.location_name) === LOCATION_NAME);
  if (!location) throw new Error(`no location named ${LOCATION_NAME} in list ${list.list_id}`);
} catch (err) {
  console.log(`SETUP FAILED: ${err.message} at ${BASE}`);
  process.exit(2);
}
console.log(`BASE ${BASE}; list ${list.list_id} (${list.location_count} locations); location ${LOCATION_NAME} = location_id ${location.location_id}`);

// ── PDF parsing (jsPDF output: uncompressed content streams, FlateDecode + PNG-predictor images) ──────────────────
function pdfObjects(bytes) {
  const text = bytes.toString('latin1'); // 1:1 byte mapping, so string offsets are byte offsets
  const objs = new Map();
  const re = /(\d+) 0 obj\b/g;
  let m;
  while ((m = re.exec(text))) {
    const start = m.index + m[0].length;
    const dictEnd = text.indexOf('stream', start);
    const endobj = text.indexOf('endobj', start);
    const hasStream = dictEnd >= 0 && dictEnd < endobj;
    const dict = text.slice(start, hasStream ? dictEnd : endobj);
    let data = null;
    if (hasStream) {
      let off = dictEnd + 6;
      if (text[off] === '\r') off++;
      if (text[off] === '\n') off++;
      const len = Number((dict.match(/\/Length\s+(\d+)/) || [])[1]);
      data = bytes.subarray(off, off + len);
    }
    objs.set(Number(m[1]), { dict, data });
  }
  return objs;
}
function pdfPages(objs) {
  const pages = [];
  for (const [num, o] of objs) {
    if (/\/Type\s*\/Page\b/.test(o.dict) && !/\/Type\s*\/Pages\b/.test(o.dict)) {
      const c = Number((o.dict.match(/\/Contents\s+(\d+)\s+0\s+R/) || [])[1]);
      const res = Number((o.dict.match(/\/Resources\s+(\d+)\s+0\s+R/) || [])[1]);
      pages.push({ num, contents: objs.get(c)?.data?.toString('latin1') || '', resources: objs.get(res)?.dict || o.dict });
    }
  }
  pages.sort((a, b) => a.num - b.num);
  return pages;
}
function xobjectMap(resDict, objs) {
  const map = new Map();
  const re = /\/(I\d+)\s+(\d+)\s+0\s+R/g;
  let m;
  while ((m = re.exec(resDict))) map.set(m[1], objs.get(Number(m[2])));
  return map;
}
function unescapePdf(s) {
  return s.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, e) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }[e] ?? String.fromCharCode(parseInt(e, 8))));
}
/** Text runs and image placements of one page's content stream, in PDF user space (origin bottom-left, pt). */
function parseContent(content) {
  const texts = []; const images = []; const rects = [];
  const ops = content.replace(/\r/g, '\n').split('\n');
  let inText = false; let fontSize = 0; let x = 0; let y = 0; let leading = 0; let cm = null;
  for (const raw of ops) {
    const line = raw.trim();
    if (!line) continue;
    if (line === 'BT') { inText = true; x = 0; y = 0; continue; } // BT resets the text matrix to identity
    if (line === 'ET') { inText = false; continue; }
    let m;
    if ((m = line.match(/^\/F\d+\s+([\d.]+)\s+Tf$/))) { fontSize = Number(m[1]); continue; }
    if ((m = line.match(/^([\d.]+)\s+TL$/))) { leading = Number(m[1]); continue; }
    if ((m = line.match(/^(-?[\d.]+)\s+(-?[\d.]+)\s+Td$/))) { x += Number(m[1]); y += Number(m[2]); continue; }
    if ((m = line.match(/^(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+Tm$/))) { x = Number(m[5]); y = Number(m[6]); continue; }
    if (line === 'T*') { y -= leading; continue; }
    if ((m = line.match(/^(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+cm$/))) { cm = m.slice(1, 7).map(Number); continue; }
    if ((m = line.match(/^\/(I\d+)\s+Do$/))) { if (cm) images.push({ name: m[1], w: cm[0], h: cm[3], x: cm[4], y: cm[5] }); continue; }
    if ((m = line.match(/^(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+re$/))) {
      // jsPDF emits `x (pageH - y) w -h re` (negative height, y = the TOP edge); normalise to a bottom-up box
      const rx = Number(m[1]); const ry = Number(m[2]); const rw = Number(m[3]); const rh = Number(m[4]);
      rects.push({ x: Math.min(rx, rx + rw), y: Math.min(ry, ry + rh), w: Math.abs(rw), h: Math.abs(rh), painted: null });
      continue;
    }
    if (/^(S|s|f|F|f\*|B|B\*|b|b\*)$/.test(line) && rects.length && rects[rects.length - 1].painted == null) { rects[rects.length - 1].painted = line; continue; }
    if (inText) {
      // one or more (string) Tj on the line, possibly preceded by T* handled above
      const strRe = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
      let s;
      while ((s = strRe.exec(line))) { texts.push({ text: unescapePdf(s[1]), x, y, fontSize }); }
      if (/\bT\*/.test(line) && !strRe.test(line)) y -= leading;
    }
  }
  return { texts, images, rects };
}
/** Decode an RGB image XObject (FlateDecode with PNG predictor >= 10, or no filter) to {w, h, rgb: Uint8Array}. */
function decodeImage(xobj) {
  const w = Number((xobj.dict.match(/\/Width\s+(\d+)/) || [])[1]);
  const h = Number((xobj.dict.match(/\/Height\s+(\d+)/) || [])[1]);
  const colors = Number((xobj.dict.match(/\/Colors\s+(\d+)/) || [, /DeviceRGB/.test(xobj.dict) ? 3 : 1])[1]);
  const bpc = Number((xobj.dict.match(/\/BitsPerComponent\s+(\d+)/) || [, 8])[1]);
  const predictor = Number((xobj.dict.match(/\/Predictor\s+(\d+)/) || [, 1])[1]);
  let data = xobj.data;
  if (/\/FlateDecode/.test(xobj.dict)) data = zlib.inflateSync(data);
  const bpp = Math.max(1, Math.round(colors * bpc / 8));
  const rowLen = Math.ceil(w * colors * bpc / 8);
  let out;
  if (predictor >= 10) {
    out = Buffer.alloc(rowLen * h);
    let prev = Buffer.alloc(rowLen);
    for (let r = 0; r < h; r++) {
      const ft = data[r * (rowLen + 1)];
      const row = Buffer.from(data.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1)));
      for (let i = 0; i < rowLen; i++) {
        const a = i >= bpp ? row[i - bpp] : 0; const b = prev[i]; const c = i >= bpp ? prev[i - bpp] : 0;
        let p = 0;
        if (ft === 1) p = a; else if (ft === 2) p = b; else if (ft === 3) p = (a + b) >> 1;
        else if (ft === 4) { const pa = Math.abs(b - c); const pb = Math.abs(a - c); const pc = Math.abs(a + b - 2 * c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        row[i] = (row[i] + p) & 0xff;
      }
      row.copy(out, r * rowLen); prev = row;
    }
  } else {
    out = data.subarray(0, rowLen * h);
  }
  // to RGB
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    if (colors === 3) { rgb[i * 3] = out[i * 3]; rgb[i * 3 + 1] = out[i * 3 + 1]; rgb[i * 3 + 2] = out[i * 3 + 2]; }
    else if (colors === 4) { rgb[i * 3] = out[i * 4]; rgb[i * 3 + 1] = out[i * 4 + 1]; rgb[i * 3 + 2] = out[i * 4 + 2]; }
    else { rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = out[i]; }
  }
  return { w, h, rgb };
}
function pngToRgb(buf) {
  const png = PNG.sync.read(buf);
  const rgb = new Uint8Array(png.width * png.height * 3);
  for (let i = 0; i < png.width * png.height; i++) { rgb[i * 3] = png.data[i * 4]; rgb[i * 3 + 1] = png.data[i * 4 + 1]; rgb[i * 3 + 2] = png.data[i * 4 + 2]; }
  return { w: png.width, h: png.height, rgb };
}
/** Box-downsample to a GRID x GRID mean-RGB grid (values 0..255). */
function downsample(img, n = GRID) {
  const out = new Float64Array(n * n * 3);
  for (let gy = 0; gy < n; gy++) for (let gx = 0; gx < n; gx++) {
    const x0 = Math.floor(gx * img.w / n); const x1 = Math.max(x0 + 1, Math.floor((gx + 1) * img.w / n));
    const y0 = Math.floor(gy * img.h / n); const y1 = Math.max(y0 + 1, Math.floor((gy + 1) * img.h / n));
    let r = 0; let g = 0; let b = 0; let k = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * img.w + x) * 3; r += img.rgb[i]; g += img.rgb[i + 1]; b += img.rgb[i + 2]; k++; }
    const o = (gy * n + gx) * 3; out[o] = r / k; out[o + 1] = g / k; out[o + 2] = b / k;
  }
  return out;
}
function meanAbsDiff(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length / 255; }
/** jsPDF's own Helvetica advance for a string at a font size (the metric the served compose layer wrapped with). */
const metricDoc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
const textWidth = (s, size) => metricDoc.getStringUnitWidth(s) * size;

// ── browser ───────────────────────────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ headless: HEADLESS });
const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
const page = await context.newPage();
page.on('pageerror', (e) => console.log(`  [pageerror] ${String(e).slice(0, 200)}`));

// The disclosure expectation is derived from the payload the page was served, never a literal: the shared recorder
// (tests/e2e/vizgridWire.mjs) keeps every grid payload of both routes with the request's own `zoom`, so the served
// tier at the export zoom is read, not assumed.
const payloads = createPayloadRecorder(page);
// Surface tracker: mount marks, mode marks, surface-count readings and zoom readings against the recorder's one
// clock, so A1.1's fold window is attributed to the DRAWER's own surface.
const surfaces = createSurfaceTracker(page, payloads);
const DPR = await page.evaluate(() => window.devicePixelRatio);
// The ladder the page draws from and the EN copy the page renders are both read from the served build / the shipped
// catalog rather than restated here.
const TIER_FACTORS = meta.viz.tier_factors; // validated at setup: the SERVED ladder, never a fallback
// The tier switch the served band table declares (`render_bands[0].cell_px`) and the hold window (`hysteresis_zoom`)
// are read inside the setup try above and passed to the harness so the derived expectation comes from the SERVED
// rule; when the table is absent the harness falls back to the product's own defaults, as `useVizgridMap` does
// (`renderBands.bands[0]?.cell_px`).
// The legacy `/grid` route's own scale is the finest ENABLED band of the served `/api/meta` `render_bands`, as
// `finestAdmissibleBand` and `enabledAggs(bands)[0]` read it. An `agg` is never compared with a `tier_factor`.
const bands = meta.render_bands || [];
const maxBandIndex = bands.findIndex((b) => !b.disabled);
const maxAgg = bands[maxBandIndex]?.agg;
const RES_COPY = resolutionCopy();
// The route the drawer's map asks: the grid store is the only map path, so there is one route, the vizgrid GLOBAL wire.
const VIZGRID_ROUTE = 'global';
// The forced reason is looked up by the reason the rule names: `sub_pixel` is the forced-Auto view whose native cell is
// under one device pixel; `envelope` is a native request that the request's SIZE coarsened. This mapping is the one
// place a reason copy is selected, keyed by the harness's own `outcome.reason` at the call sites below; a hard-coded
// reason would fail a build that correctly reports the other one.
const REASON_COPY = { sub_pixel: RES_COPY.subPixelReason, envelope: RES_COPY.envelopeReason };
/**
 * Assert the legend's forced-reason line from the harness's own derivation. A MERGED view must state the reason the
 * rule named; a NATIVE view must state NO reason. A merged view whose reason the rule does not name (or a native view
 * with a reason) is a named FAILURE, never a silent pass.
 */
function assertForcedReason(text, outcome, derived) {
  if (outcome.merged) {
    const expectedReason = REASON_COPY[outcome.reason];
    expect(expectedReason, `the rule named a forced reason for the merged view (got ${JSON.stringify(outcome.reason)}) (${derived})`);
    expect(text.includes(expectedReason), `the forced line must carry the rule's reason "${expectedReason}" (reason ${outcome.reason}) (${derived})`);
  } else {
    const stated = Object.values(REASON_COPY).filter((copy) => text.includes(copy));
    expect(stated.length === 0, `a native export states no forced reason (found ${JSON.stringify(stated)}) (${derived})`);
  }
}
/**
 * The harness's step outcome, with the two no-verdict states routed to the named INCONCLUSIVE: an envelope outcome at
 * a NATIVE step (the served factor is coarser than the rule's request, so this step's precondition was not produced)
 * and the zoom floor (no enabled factor reaches a device pixel, so no cells are asked for at all).
 */
async function stepOutcomeFor({ payload, zoom, mode, stepName }) {
  // The SERVED hold window rides every derivation here too, so this suite and presence-paint answer from the same band
  // rule when the served hysteresis differs from the product default.
  const outcome = await expectedStepOutcome({ payload, zoom, mode, devicePixelRatio: DPR, tierFactors: TIER_FACTORS, switchCssPx: SWITCH_CSS_PX, hysteresisZoom: HYSTERESIS_ZOOM, nativeAgg: maxAgg });
  if (outcome.state === 'precondition-not-produced') throw new InconclusiveStep(preconditionNotProducedMessage(stepName, outcome));
  if (outcome.state === 'zoom_floor') {
    throw new InconclusiveStep(`PRECONDITION-NOT-PRODUCED ${stepName} - the rule resolves to the zoom-in state at zoom ${zoom} (no enabled factor reaches a device pixel)`);
  }
  return outcome;
}
/**
 * Assert the screen's own claim before the export is asked to print it ("the label reads Max resolution" / "Auto
 * resolution"). The chip's label and the PDF legend's resolution line are composed from one stamp (`CellDetailChip`
 * and `MapLayers.readResolutionAtCapture` read the same claim), and that stamp is withheld while the drawer is
 * refreshing (`servedFactor: vizgrid.refreshing ? null : ...`), so a capture that races the refresh prints no line and
 * the legend assertion would fail for a reason that is not the product's. This joins the two surfaces (the copy is
 * the same shipped catalog the PDF line uses) instead of restating a rule, and the wait is bounded so a claim that
 * never arrives FAILS by name.
 */
async function assertScreenClaim(served, outcome, derived) {
  const copy = outcome.label === 'max' ? RES_COPY.max(served) : RES_COPY.auto(served);
  const chip = cellDetailChip(page);
  let label = '';
  for (let i = 0; i < 40; i++) {
    label = (await chip.getAttribute('aria-label')) || '';
    if (label.includes(copy)) return;
    await page.waitForTimeout(500);
  }
  throw new Error(`the cell-detail chip never stated "${copy}" at served ${served} (label "${label}") (${derived})`);
}

// CONTROL: the served bundle's tile-epoch wiring (web/src/lib/tileEpoch.ts: `tileabort: (e) =>
// tracker.handlers.tileabort(e)`, likewise tileunload) is rewritten to no-op handlers before the page runs it.
const EPOCH_WIRING = /tileabort:(\w+)=>(\w+)\.handlers\.tileabort\(\1\),tileunload:(\w+)=>\2\.handlers\.tileunload\(\3\)/g;
let stubbedWirings = 0;
if (STUB_CONTROL) {
  await context.route('**/assets/index-*.js', async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const matches = source.match(EPOCH_WIRING) || [];
    stubbedWirings += matches.length;
    await route.fulfill({ response, body: source.replace(EPOCH_WIRING, 'tileabort:()=>{},tileunload:()=>{}') });
  });
}

async function openList() {
  // A list load unmounts every grid surface, so it is a mount mark, taken BEFORE the navigation.
  surfaces.mount('list');
  await gotoListById(page, BASE, list.list_id);
  await page.waitForSelector('tbody tr.data-row', { timeout: 60000 });
}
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
/** Open the Details drawer; returns as soon as the PDF button exists (tiles may still be loading — by design for
 *  A1.fast). Returns the DRAWER's mount mark, which is A1.1's fold window start. */
async function openDetailsDrawer({ settle = true } = {}) {
  const at = surfaces.openSurface('drawer');
  const row = await rowFor(LOCATION_NAME);
  await row.locator('button', { hasText: /^details$/i }).first().click();
  await page.waitForSelector('[data-testid="pdf-report-button"]', { timeout: 60000 });
  if (settle) {
    await page.waitForSelector('.leaflet-luc-composite-grid-pane canvas', { timeout: 60000 });
    await waitTilesLoaded();
    await page.waitForTimeout(600);
    // The surface count and the chosen mode are recorded at the window's start, once the pane and the chip exist.
    // The count is scoped to the DRAWER's own container, never a page-wide pane count.
    await surfaces.confirmSurfaceCount(at, 'drawer');
    await surfaces.confirmMode(at);
  }
  return at;
}
async function closeDrawer() {
  // Closing the surface is a mount mark (the product's history restarts on the next mount).
  surfaces.mount('close');
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(300);
  if (await page.locator('[data-testid="pdf-report-button"]').count()) {
    await page.locator('.drawer-header .close-button').click().catch(() => {});
    await page.waitForTimeout(300);
  }
}
// The drawer's map is addressed by its test id, never by position (the main map carries a zoom chip too).
const drawerMap = () => page.getByTestId('drawer-boundary-map');
const zoomChip = () => drawerMap().locator('.map-live-zoom-chip');
async function readZoom() {
  const label = (await zoomChip().getAttribute('aria-label')) || '';
  const m = label.match(/(\d+)/);
  expect(m, `live zoom chip unreadable: "${label}"`);
  return Number(m[1]);
}
/** The chip's SETTLED reading: wait for it to CHANGE from `before` (poll 150 ms, bounded 3 s), then for two equal
 *  readings ~400 ms apart (bounded 2 s). The chip is published on Leaflet's `zoomend`, so a fixed pause can read the
 *  PREVIOUS level and the next press then overshoots. The ON-SCREEN chip is the reading; no Leaflet internals. */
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
// The cell-detail choice is read and changed only through the shared harness (`readCellDetailChoice` /
// `chooseCellDetail`, imported above). A forced chip (`aria-disabled` + `data-forced-reason`) reports the MAX CHOICE
// even though the product un-presses it, so the harness never clicks an aria-disabled control; a local `aria-pressed`
// reading and a local copy of either helper are forbidden by `web/src/lib/vizgridSuitePdfReport.guard.test.ts`.
async function waitTilesLoaded(timeout = 20000) {
  await page.waitForFunction(() => {
    const tiles = document.querySelectorAll('.location-boundary-map .leaflet-tile');
    const pending = Array.from(tiles).filter((t) => !t.classList.contains('leaflet-tile-loaded'));
    return tiles.length > 0 && pending.length === 0;
  }, null, { timeout }).catch(() => {});
}
async function setZoom(target) {
  // Record the surface count at every zoom change inside a window, scoped to the drawer, and the surface's own zoom
  // reading.
  await surfaces.observe('drawer');
  for (let i = 0; i < 24; i++) {
    const z = await readZoom();
    if (z === target) break;
    const map = drawerMap().locator('.leaflet-container');
    await map.focus();
    await page.keyboard.press(z < target ? 'Equal' : 'Minus');
    await settledZoom(z);
  }
  await waitTilesLoaded();
  await page.waitForTimeout(700);
  const z = await readZoom();
  expect(z === target, `could not reach zoom ${target} (at ${z})`);
  surfaces.zoom(z);
}
/** Click Download PDF ONCE and race the download against the refusal node. */
async function exportOnce() {
  const errorLoc = page.locator('[data-testid="pdf-report-error"]');
  const downloadSeen = page.waitForEvent('download', { timeout: 70000 }).then((d) => ({ download: d })).catch(() => ({ timeout: 'download' }));
  await page.locator('[data-testid="pdf-report-button"]').click();
  await errorLoc.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  const errorSeen = errorLoc.waitFor({ state: 'visible', timeout: 60000 })
    .then(async () => ({ error: (await errorLoc.textContent()) || 'refused', kind: await errorLoc.getAttribute('data-refusal'), box: await errorLoc.boundingBox() }))
    .catch(() => ({ timeout: 'error' }));
  const outcome = await Promise.race([downloadSeen, errorSeen]);
  if ('download' in outcome) {
    const bytes = fs.readFileSync(await outcome.download.path());
    if (process.env.E2E_PDF_DUMP_DIR) {
      fs.mkdirSync(process.env.E2E_PDF_DUMP_DIR, { recursive: true });
      fs.writeFileSync(path.join(process.env.E2E_PDF_DUMP_DIR, `${Date.now()}-${outcome.download.suggestedFilename()}`), bytes);
    }
    return { bytes, text: bytes.toString('latin1') };
  }
  if ('timeout' in outcome) throw new Error(`neither a download nor a refusal within 60 s after the click (${outcome.timeout} wait timed out)`);
  return { refused: outcome.error, kind: outcome.kind, box: outcome.box };
}
/** Screenshot of the drawer's on-screen map with the SAME overlays hidden that the PDF capture strips.
 *  The drawer holds exactly ONE map node (`.location-boundary-map .map-container`); the PDF's two panels are two
 *  captures of that same node (left with the analysis layers veiled, right with them shown), so the on-screen map with
 *  its layers ON is the RIGHT panel's source. The count is asserted (never `.first()` over an unchecked set), and A1.2
 *  additionally checks that the screenshot matches the RIGHT panel better than the LEFT one. */
async function screenshotPanel() {
  const STRIP = '.map-key, .map-rail, .map-chip-zone, .sheet-host';
  const maps = page.locator('.location-boundary-map .map-container');
  const n = await maps.count();
  expect(n === 1, `the drawer holds exactly one map node (found ${n})`);
  await page.evaluate((sel) => {
    document.querySelectorAll(`.location-boundary-map ${sel.split(', ').join(', .location-boundary-map ')}`).forEach((el) => { el.dataset.e2ePrev = el.style.display; el.style.display = 'none'; });
  }, STRIP);
  await page.waitForTimeout(150);
  const buf = await maps.last().screenshot({ type: 'png' });
  await page.evaluate(() => { document.querySelectorAll('[data-e2e-prev]').forEach((el) => { el.style.display = el.dataset.e2ePrev; delete el.dataset.e2ePrev; }); });
  return pngToRgb(buf);
}
function analysePdf(bytes) {
  const objs = pdfObjects(bytes);
  const pages = pdfPages(objs).map((p) => ({ ...p, ...parseContent(p.contents), xobjects: xobjectMap(p.resources, objs) }));
  return { objs, pages, imageCount: (bytes.toString('latin1').match(/\/Subtype\s*\/Image/g) || []).length };
}

let pdfZ13 = null; let pdfZ14 = null;
try {
  // ── A1.fast — a fast zoom must not leave the export refused ────────────────────────────────────────────────────
  await openList();
  if (STUB_CONTROL) {
    console.log(`CONTROL: tile-epoch wirings stubbed in the served bundle: ${stubbedWirings}`);
    if (stubbedWirings !== 1) {
      console.log(`SETUP FAILED: the control must stub exactly ONE tile-epoch wiring in the served bundle (found ${stubbedWirings}) — the bundle shape changed`);
      await browser.close();
      process.exit(2);
    }
  }
  // A1.1 takes its payload watermark after reopening the drawer, so no payload A1.fast produced can answer A1.1. A1.1
  // also opens the drawer COLD, so its map mounts with no Auto history and never has to fall back on a previous
  // step's payload.
  await step('V36.A1.fast: FAST zoom from 16 with basemap tiles HELD (three presses while the opening tiles are pending — asserted: open at 16, tiles pending at >= 1 press, landing 12..14), then Download PDF succeeds on the FIRST click at the landed zoom, no corrective zoom', async () => {
    // The race is measured, not assumed, and it is produced, not waited for: every basemap tile response is held
    // TILE_HOLD_MS with the browser cache disabled, so the opening tiles are still pending when the presses land on any
    // host (a press with tiles in flight is what makes Leaflet ABORT tiles). The step asserts the opening zoom (16),
    // >= 1 press with tiles pending and a landing in 12..14; only if even held tiles are never pending at a press is it
    // INCONCLUSIVE (exit 2).
    const pendingTiles = () => page.evaluate(() => {
      const tiles = Array.from(document.querySelectorAll('[data-testid="drawer-boundary-map"] .leaflet-tile'));
      return { total: tiles.length, pending: tiles.filter((t) => !t.classList.contains('leaflet-tile-loaded')).length };
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    let held = 0;
    const hold = (route) => { held++; setTimeout(() => { route.continue().catch(() => {}); }, TILE_HOLD_MS); };
    await page.route(TILE_ROUTE, hold);
    try {
      let caught = null;
      for (let attempt = 1; attempt <= 4 && !caught; attempt++) {
        if (attempt > 1) await closeDrawer();
        await openDetailsDrawer({ settle: false });
        const map = drawerMap().locator('.leaflet-container');
        await map.waitFor({ timeout: 30000 });
        await zoomChip().waitFor({ timeout: 30000 });
        const z0 = await readZoom();
        expect(z0 === 16, `the drawer opens at zoom 16 (read ${z0})`);
        // the opening view's tiles must EXIST before the first press (a press before any tile is requested aborts
        // nothing) — wait up to 3 s for the first tile element, then press at once
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="drawer-boundary-map"] .leaflet-tile').length > 0, null, { timeout: 3000 }).catch(() => {});
        // press Minus, 120 ms apart, exactly three times (the chip lags a press, so the count is fixed, not read back);
        // record the pending tile count observed at each press — the step needs >= 1 press with tiles pending
        const observed = [];
        for (let i = 0; i < 3; i++) {
          const p = await pendingTiles();
          observed.push(p);
          await map.focus();
          await page.keyboard.press('Minus');
          await page.waitForTimeout(120);
        }
        await page.waitForTimeout(600);
        const z1 = await readZoom();
        const racePresses = observed.filter((o) => o.pending > 0).length;
        console.log(`  (attempt ${attempt}: tiles held ${TILE_HOLD_MS} ms, ${held} held so far; pending at each press ${JSON.stringify(observed.map((o) => `${o.pending}/${o.total}`))}, landed at ${z1})`);
        // the race is exercised when tiles were pending at a press and the zoom moved down (a lagging chip may read 12..14)
        if (z1 >= 12 && z1 <= 14 && z1 < z0 && racePresses > 0) caught = { observed, racePresses, z1 };
      }
      if (!caught) {
        // NO VERDICT: even with every tile response held, no press found a tile pending (or the presses did not land
        // in 12..14 below 16) — the stuck-epoch race was not exercised. Exit 2, never 0 and never 1.
        throw new InconclusiveStep(`PRECONDITION not produced: in 4 drawer openings, with basemap tiles held ${TILE_HOLD_MS} ms (${held} held), no Minus press found a tile pending with the three presses landing in 12..14 — the fast-zoom race was not exercised (the unit witness captureReady.tileAbort.test.ts holds the mechanism)`);
      }
      // continue exactly as a user would: wait for the new view's tiles, then click ONCE with no corrective zoom in
      // between; the export must succeed at the landed zoom
      await page.waitForSelector('.leaflet-luc-composite-grid-pane canvas', { timeout: 60000 });
      await waitTilesLoaded();
      await page.waitForTimeout(800);
      const z = await readZoom();
      expect(z === caught.z1, `no zoom change between the fast presses and the click (landed ${caught.z1}, now ${z})`);
      const out = await exportOnce();
      if (out.refused) throw new Error(`refused at zoom ${z} after the fast zoom: kind=${out.kind} "${out.refused}" (the stuck-epoch defect is NOT closed on this build)`);
      expect(out.text.startsWith('%PDF'), 'a PDF was downloaded');
      return `16 -> ${caught.z1} in ${caught.observed.length} fast presses, tiles held ${TILE_HOLD_MS} ms and pending at ${caught.racePresses} of them; first-click export at ${z}: ${out.bytes.length} bytes`;
    } finally {
      await page.unroute(TILE_ROUTE, hold);
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: false }).catch(() => {});
      await cdp.detach().catch(() => {});
    }
  });

  // ── A1.1 + A2 + A3 on the Max z13 export ────────────────────────────────────────────────────────────────────────
  await step('Max zoom 13 export succeeds and the sub-pixel disclosure matches the served pitch, >= 3 image XObjects', async () => {
    const STEP = 'Max zoom 13 export succeeds and the sub-pixel disclosure matches the served pitch, >= 3 image XObjects';
    // A cold open: the drawer is closed and reopened, so its map mounts with no Auto history at zoom 16 (the drawer's
    // opening zoom); the step's watermark is taken after the reopen, so no payload A1.fast produced can answer it. On
    // the served band rule (switch 4 CSS px, hysteresis 0.5) a descent from 16 to 13 gives 8 by any path, equal to the
    // cold Auto answer the harness derives, so this step's request assertion holds without assuming a history.
    await closeDrawer();
    // The drawer's own mount mark is this step's fold window start (the window is scoped to the drawer's container,
    // not to a page-wide pane count).
    const drawerWindowStart = await openDetailsDrawer();
    const stepMark = payloads.mark();
    // The reopened drawer is in Max: the closed->open transition resets the shared mode (`resetCellDetailModeOnOpen`),
    // and the choice is read through the shared harness (never `aria-pressed`), so `chooseCellDetail` below is a no-op
    // on a compliant build and a real change on one that inherited Auto.
    expect((await readCellDetailChoice(page)) === 'max', 'the reopened drawer is in Max');
    await chooseCellDetail(page, 'max');
    await setZoom(13);
    const payload = await requireStepPayload(payloads, STEP, stepMark, { route: VIZGRID_ROUTE, zoom: 13 });
    // The rule's answer when cold (the harness's `current: null`): its factor is the mode parameter the global wire's
    // request carries. Max z13 is the forced state, so nothing claims Max; that is why the ABSENT disclosure and the
    // PRESENT "Auto resolution, Nx" plus the rule's own forced reason below are consistent.
    const rule13 = await expectedResolution({ zoom: 13, devicePixelRatio: DPR, tierFactors: TIER_FACTORS, switchCssPx: SWITCH_CSS_PX, hysteresisZoom: HYSTERESIS_ZOOM });
    // The expectation comes from the harness's own derivation: served factor, merged/native, label kind and the
    // reason. An envelope outcome at this native zoom is a named no-verdict, never a PASS.
    const outcome = await stepOutcomeFor({ payload, zoom: 13, mode: 'max', stepName: STEP });
    const pitch = await servedPitchDevicePx(payload, 13, DPR);
    const noteExpected = pitch != null && pitch < 1; // Max here: the note's premise is Max resolution AND < 1 device px
    // The fold is declared here, over the reopened drawer's own window, from the mount mark to this step's payload (the
    // window's end is the payload, so the fold never reads the answer it predicts). On the served config the cold
    // answer is 8; under a synthetic hysteresis that holds 1 through the descent the fold answers the product rule's
    // own outcome at that history, which is the zoom floor (null), not 1, because the held 1x cell at z13 is under the
    // product's 2 CSS px draw floor (`vizgridCellCssPx(1, 13) < 2`). That difference from the cold 8 is what the fold
    // exists to observe.
    const folded = payload.kind === 'global'
      ? await foldSurfaceHistory({
          entries: payloads.entries,
          requests: payloads.requests,
          stepName: STEP,
          surface: 'drawer',
          windowStart: drawerWindowStart,
          windowEnd: { seq: payload.seq, req: 0, tick: payload.tick },
          surfaceCounts: surfaces.surfaceCounts,
          mountMarks: surfaces.mountMarks,
          modeMarks: surfaces.modeMarks,
          zoomReadings: surfaces.zoomReadings,
          zoom: 13,
          mode: 'max',
          devicePixelRatio: DPR,
          tierFactors: TIER_FACTORS,
          switchCssPx: SWITCH_CSS_PX,
          hysteresisZoom: HYSTERESIS_ZOOM,
          readiness: READINESS,
        })
      : null;
    // The cold rule's answer (`rule13`) is reported in the printed line as a witness, never asserted equal to the
    // fold's. The fold derives a history-dependent answer; a served hysteresis that holds a factor on the descent makes
    // the fold answer differently from the cold rule, and asserting equality would fail that correct build.
    const foldedNote = `folded answer ${folded.answer} (histories ${JSON.stringify(folded.histories)})`;
    const derived = `${servedFactorLabel(payload)}, pitch ${pitch == null ? 'n/a' : pitch.toFixed(2)} px at DPR ${DPR} -> note ${noteExpected ? 'PRESENT' : 'ABSENT'}; rule: ${outcome.resolution}, served ${outcome.served}, native ${outcome.native}, label ${outcome.label}, reason ${outcome.reason}; ${foldedNote}; cold-rule witness (not asserted): ${rule13.factor}`;
    await assertScreenClaim(outcome.served, outcome, derived);
    const out = await exportOnce();
    if (out.refused) throw new Error(`refused: kind=${out.kind} "${out.refused}"`);
    pdfZ13 = analysePdf(out.bytes);
    pdfZ13.text = out.text;
    const has = out.text.includes(DISCLOSURE_EN);
    expect(has === noteExpected, `disclosure ${has ? 'present' : 'absent'} in the PDF, expected ${noteExpected ? 'present' : 'absent'} (${derived})`);
    // The resolution line comes from the ladder's own rule. The requested factor is asserted after selection, never
    // used as the selection key; it is asserted against the fold's answer over the reopened drawer's own window (the
    // harness derivation) and only against it. The cold rule's answer is the printed witness in `derived`.
    expect(payload.factor === folded.answer, `the request at zoom 13 must ask the folded factor ${folded.answer} over the reopened drawer's window (it asked ${payload.factor}; admissible histories ${JSON.stringify(folded.histories)}; cold-rule witness ${rule13.factor})`);
    // Max z13 is MERGED (native is 0.58 device px), so the legend states Auto resolution, Nx (the SERVED factor) and
    // the rule's reason.
    expect(outcome.merged === true, `Max at zoom 13 / DPR ${DPR} is the FORCED merged state (got merged ${outcome.merged}) (${derived})`);
    expect(outcome.label === 'auto', `a merged view reads Auto resolution (got ${outcome.label}) (${derived})`);
    expect(out.text.includes(RES_COPY.resolutionAuto(outcome.served)), `the legend must state "${RES_COPY.resolutionAuto(outcome.served)}" (${derived})`);
    assertForcedReason(out.text, outcome, derived);
    expect(pdfZ13.imageCount >= 3, `>= 3 image XObjects (pie + 2 panels), found ${pdfZ13.imageCount}`);
    return `${derived}; ${out.bytes.length} bytes, ${pdfZ13.imageCount} images, ${pdfZ13.pages.length} pages`;
  });

  await step('page structure — page 1 details/loss/alerts, page 2 the two map panels, page 3 the whole drivers block, page 4 "Data used" + citation', async () => {
    expect(pdfZ13, 'needs the z13 PDF');
    const pages = pdfZ13.pages;
    expect(pages.length === 4, `the report has exactly 4 pages (found ${pages.length})`);
    const [p1, p2, p3, p4] = pages;
    // page 1: the data sections only — no image at all, and no text run past the right margin
    expect(p1.images.length === 0, `page 1 carries no image (the maps and the pie have their own pages; found ${p1.images.length})`);
    let maxRight = 0; let worst = '';
    for (const t of p1.texts) { const right = t.x + textWidth(t.text, t.fontSize); if (right > maxRight) { maxRight = right; worst = t.text; } }
    expect(maxRight <= PAGE_W - MARGIN + 0.5, `page-1 text runs past the right margin: right edge ${maxRight.toFixed(1)} > ${PAGE_W - MARGIN} for "${worst.slice(0, 60)}"`);
    // page 2: the two map panels, the first draw being a panel image
    expect(p2.images.length === 2, `page 2 carries the two map panels (found ${p2.images.length})`);
    const firstDraw = p2.contents.search(/\/I\d+\s+Do|\)\s*Tj|\bre\b/);
    const firstImg = p2.contents.search(/\/I\d+\s+Do/);
    expect(firstImg === firstDraw, 'the first draw on page 2 is a map panel image');
    // page 3: the pie at the left margin, the explanation box right of it, and every driver label the screen shows
    expect(p3.images.length === 1, `page 3 carries exactly the pie image (found ${p3.images.length})`);
    const pie = p3.images[0];
    expect(Math.abs(pie.x - MARGIN) < 0.6 && Math.abs(pie.w - PIE_PX) < 0.6, `pie at the left margin, ${PIE_PX} pt wide (x ${pie.x}, w ${pie.w})`);
    const box = p3.rects.find((r) => r.painted === 'S' && r.x > MARGIN + PIE_PX && r.w > 100);
    expect(box, `a stroked rect right of the pie on page 3 (rects: ${JSON.stringify(p3.rects.slice(0, 6))})`);
    expect(Math.abs(box.x + box.w - (PAGE_W - MARGIN)) < 1, `the box reaches the right margin (right edge ${box.x + box.w})`);
    const inBox = p3.texts.filter((t) => t.x > box.x && t.x < box.x + box.w && t.y > box.y && t.y < box.y + box.h);
    expect(inBox.length >= 2, `>= 2 wrapped lines inside the box (found ${inBox.length})`);
    const labels = await page.evaluate(() => Array.from(document.querySelectorAll('.drivers-pie-legend-label'))
      .map((el) => (el.childNodes[0]?.textContent ?? '').trim()).filter(Boolean));
    expect(labels.length > 0, 'the on-screen drivers legend has labels to check');
    const p3text = p3.texts.map((t) => t.text).join('\n');
    for (const label of labels) expect(p3text.includes(label), `page 3 carries the driver label "${label}"`);
    // page 4: what the run read, and how to cite it
    const p4text = p4.texts.map((t) => t.text).join('\n');
    expect(p4text.includes(DATA_USED_EN), `page 4 carries the "${DATA_USED_EN}" heading (text: ${p4text.slice(0, 160)})`);
    expect(p4text.includes(CITE_EN), `page 4 carries the "${CITE_EN}" heading (text: ${p4text.slice(0, 160)})`);
    return `4 pages; page 3 pie x ${pie.x.toFixed(1)} w ${pie.w.toFixed(1)}, box x ${box.x.toFixed(1)} w ${box.w.toFixed(1)}, ${inBox.length} wrapped lines, ${labels.length} driver labels`;
  });

  await step('footer — every page names the list and the location with its order and says "Page X of N", and no body text enters the footer band', async () => {
    expect(pdfZ13, 'needs the z13 PDF');
    const pages = pdfZ13.pages;
    const total = pages.length;
    const listName = String(list.name ?? '');
    // a location with no table order prints the names alone (an id in the order's parentheses would read as an order)
    const order = location.load_order != null ? Number(location.load_order) + 1 : null;
    const notes = [];
    pages.forEach((p, index) => {
      const texts = p.texts.map((t) => t.text);
      const pageLine = texts.find((t) => new RegExp(`^Page ${index + 1} of ${total}$`).test(t));
      expect(pageLine, `page ${index + 1} carries "Page ${index + 1} of ${total}" (found: ${texts.filter((t) => /^Page /.test(t)).join(' | ')})`);
      const place = order == null
        ? texts.find((t) => (listName ? t.includes(listName) : t.length > 0) && !t.endsWith(')'))
        : texts.find((t) => t.endsWith(`(${order})`) && (listName ? t.includes(listName) : t.length > 0));
      expect(place, `page ${index + 1} names the list${listName ? ` "${listName}"` : ''} and the location${order == null ? ' with NO order' : ` with its order (${order})`} — texts: ${texts.join(' | ').slice(0, 240)}`);
      const dateLine = texts.find((t) => new RegExp(`^${REPORT_DATE_PREFIX} \\d{4}-\\d{2}-\\d{2}$`).test(t));
      expect(dateLine, `page ${index + 1} carries the report date ("${REPORT_DATE_PREFIX} YYYY-MM-DD")`);
      // B4: the footer band is reserved, so no body run lies inside it (bottom-up PDF y: the band is under the margin)
      for (const t of p.texts) {
        if (t.text === pageLine || t.text === place || t.text === dateLine) continue;
        expect(t.y >= MARGIN + FOOTER_BAND - 1, `page ${index + 1}: "${t.text.slice(0, 40)}" at y ${t.y.toFixed(1)} lies inside the footer band (band starts at ${MARGIN + FOOTER_BAND})`);
      }
      notes.push(`p${index + 1} ${pageLine} · ${place}`);
    });
    return notes.join('; ');
  });

  await step('page 2 — each map caption sits >= 6 pt below its image (glyph tops), never touching', async () => {
    expect(pdfZ13, 'needs the z13 PDF');
    const p2 = pdfZ13.pages[1];
    const captions = p2.texts.filter((t) => /^Boundary/.test(t.text));
    expect(captions.length === 2, `two panel captions on page 2 (found ${captions.length}: ${captions.map((c) => c.text).join(' | ')})`);
    const notes = [];
    for (const cap of captions) {
      // the image whose left edge matches the caption's x (jsPDF draws the caption at the panel's x)
      const img = p2.images.find((i) => Math.abs(i.x - cap.x) < 1);
      expect(img, `an image at x ${cap.x} for caption "${cap.text}"`);
      // PDF y is bottom-up: the image bottom is img.y; the caption BASELINE is cap.y; Helvetica ascent ~0.718 em (cap height)
      const gapToGlyphTop = img.y - (cap.y + 0.718 * cap.fontSize);
      expect(gapToGlyphTop >= 6 - 0.5, `"${cap.text}": glyph tops ${gapToGlyphTop.toFixed(2)} pt below the image (need >= 6)`);
      notes.push(`${cap.text.slice(0, 18)}… gap ${gapToGlyphTop.toFixed(1)} pt`);
    }
    return notes.join('; ');
  });

  // ── A1.2 — the served PDF panel matches the on-screen panel (pixel diff, stated method + tolerance) ─────────────
  await step(`Max zoom 14 — PDF right panel vs on-screen panel, ${GRID}x${GRID} mean-RGB grid, mean abs diff <= ${DIFF_TOL} and <= 1/${DIFF_CONTROL_RATIO} of the zoom-12 control`, async () => {
    const STEP = `Max zoom 14 — PDF right panel vs on-screen panel`;
    // The rule's answer first (it needs no payload). The payload is selected by this step's own watermark + zoom, never
    // by the expected factor; A1.1 left the drawer at z13, so `setZoom(14)` is always a change and the request read
    // here is this step's own.
    const rule14 = await expectedResolution({ zoom: 14, devicePixelRatio: DPR, tierFactors: TIER_FACTORS, switchCssPx: SWITCH_CSS_PX, hysteresisZoom: HYSTERESIS_ZOOM });
    const after = payloads.mark();
    await chooseCellDetail(page, 'max');
    await setZoom(14);
    const payload = await requireStepPayload(payloads, STEP, after, { route: VIZGRID_ROUTE, zoom: 14 });
    // The expectation comes from the harness's own derivation: an envelope outcome at this native zoom is a named
    // no-verdict, never a PASS.
    const outcome = await stepOutcomeFor({ payload, zoom: 14, mode: 'max', stepName: STEP });
    const pitch = await servedPitchDevicePx(payload, 14, DPR);
    const noteExpected = pitch != null && pitch < 1; // Max here
    const derived = `${servedFactorLabel(payload)}, pitch ${pitch == null ? 'n/a' : pitch.toFixed(2)} px at DPR ${DPR} -> note ${noteExpected ? 'PRESENT' : 'ABSENT'}; rule: ${outcome.resolution}, served ${outcome.served}, native ${outcome.native}, label ${outcome.label}, reason ${outcome.reason}`;
    await assertScreenClaim(outcome.served, outcome, derived);
    const screen14 = await screenshotPanel();
    const out = await exportOnce();
    if (out.refused) throw new Error(`refused: kind=${out.kind} "${out.refused}"`);
    pdfZ14 = analysePdf(out.bytes);
    const has = out.text.includes(DISCLOSURE_EN);
    expect(has === noteExpected, `disclosure ${has ? 'present' : 'absent'} in the PDF, expected ${noteExpected ? 'present' : 'absent'} (${derived})`);
    // The resolution line comes from the ladder's own rule. Max z14 is native at DPR 1 (1.17 device px), so the legend
    // states Max resolution, 1x and no reason.
    expect(payload.factor === rule14.factor, `the request at zoom 14 must ask the rule's factor ${rule14.factor} (it asked ${payload.factor})`);
    expect(outcome.merged === false, `Max at zoom 14 / DPR ${DPR} is NATIVE (got merged ${outcome.merged}) (${derived})`);
    expect(outcome.label === 'max', `a native view reads Max resolution (got ${outcome.label}) (${derived})`);
    expect(out.text.includes(RES_COPY.resolutionMax(outcome.served)), `the legend must state "${RES_COPY.resolutionMax(outcome.served)}" (${derived})`);
    assertForcedReason(out.text, outcome, derived);
    const p2 = pdfZ14.pages[1];
    expect(p2 && p2.images.length === 2, 'two panel images on page 2');
    const rightX = p2.images.reduce((a, b) => (b.x > a.x ? b : a));
    const leftX = p2.images.reduce((a, b) => (b.x < a.x ? b : a));
    const right = decodeImage(p2.xobjects.get(rightX.name));
    const left = decodeImage(p2.xobjects.get(leftX.name));
    const g14 = downsample(screen14);
    const dMatch = meanAbsDiff(downsample(right), g14);
    // The on-screen map (analysis layers ON) is the RIGHT panel's source: it must match the right panel better than the
    // left (layers veiled) one, or the comparison is against the wrong panel.
    const dLeft = meanAbsDiff(downsample(left), g14);
    await setZoom(12);
    const screen12 = await screenshotPanel();
    const dControl = meanAbsDiff(downsample(right), downsample(screen12));
    expect(dMatch <= DIFF_TOL, `PDF right panel vs on-screen z14: mean abs diff ${dMatch.toFixed(4)} > ${DIFF_TOL} (panel ${right.w}x${right.h}, screen ${screen14.w}x${screen14.h})`);
    expect(dMatch < dLeft, `the on-screen map must match the RIGHT panel (${dMatch.toFixed(4)}) better than the LEFT one (${dLeft.toFixed(4)})`);
    expect(dMatch * DIFF_CONTROL_RATIO <= dControl, `the match ${dMatch.toFixed(4)} must be <= 1/${DIFF_CONTROL_RATIO} of the zoom-12 control ${dControl.toFixed(4)} (the metric must discriminate)`);
    return `${derived}; right ${dMatch.toFixed(4)} < left ${dLeft.toFixed(4)}, control ${dControl.toFixed(4)}; panel ${right.w}x${right.h}, screen ${screen14.w}x${screen14.h}`;
  });

  // ── A1.3 — NEGATIVE CONTROL: tiles HELD ───────────────────────────────────────────────────────────────────────
  await step('basemap tile requests HELD -> export refused (readiness kind) naming "basemap tiles loading (n of m loaded)", placed below the drawer buttons', async () => {
    const held = [];
    await page.route('**/api/basemap/**/tiles/**', (route) => { held.push(route); });
    try {
      await chooseCellDetail(page, 'max');
      // a zoom change requests new tiles, which now never answer
      const map = drawerMap().locator('.leaflet-container');
      await map.focus();
      await page.keyboard.press('Equal');
      await page.waitForTimeout(1500);
      expect(held.length > 0, `tile requests were held (${held.length})`);
      const out = await exportOnce();
      expect(out.refused, 'the export must be REFUSED while tiles are pending');
      expect(out.kind === 'readiness', `refusal kind readiness (got ${out.kind})`);
      const m = out.refused.match(/basemap tiles loading \((\d+) of (\d+) loaded\)/);
      expect(m, `the refusal names the pending tiles n of m: "${out.refused}"`);
      expect(Number(m[1]) < Number(m[2]), `loaded ${m[1]} < total ${m[2]}`);
      // placement: below the drawer buttons, inside the header-message strip
      const btn = await page.locator('[data-testid="pdf-report-button"]').boundingBox();
      const strip = page.locator('[data-testid="drawer-header-message"]');
      expect(await strip.locator('[data-testid="pdf-report-error"]').count() === 1, 'the refusal renders inside .drawer-header-message');
      expect(out.box && btn && out.box.y >= btn.y + btn.height - 0.5, `refusal top ${out.box?.y} below the PDF button bottom ${btn ? btn.y + btn.height : '?'}`);
      return `"${out.refused.slice(0, 110)}" at y ${out.box.y.toFixed(0)} (button bottom ${(btn.y + btn.height).toFixed(0)}), ${held.length} held`;
    } finally {
      for (const r of held) await r.abort().catch(() => {});
      await page.unroute('**/api/basemap/**/tiles/**');
    }
  });

  // ── A1.4 — NEGATIVE CONTROL: tiles FAILING ───────────────────────────────────────────────────────────────────
  await step('basemap tile requests FAILING -> export refused (unchanged), naming the failed tiles', async () => {
    await closeDrawer();
    await page.route('**/api/basemap/**/tiles/**', (route) => route.abort('failed'));
    try {
      await openDetailsDrawer({ settle: false });
      await page.waitForSelector('.leaflet-luc-composite-grid-pane canvas', { timeout: 60000 });
      await page.waitForTimeout(2500);
      const out = await exportOnce();
      expect(out.refused, 'the export must be REFUSED when tiles fail');
      expect(out.kind === 'readiness', `refusal kind readiness (got ${out.kind})`);
      expect(/basemap tiles that failed to load \(\d+ of \d+\)/.test(out.refused), `the refusal names the failed tiles: "${out.refused}"`);
      return `"${out.refused.slice(0, 110)}"`;
    } finally {
      await page.unroute('**/api/basemap/**/tiles/**');
      await closeDrawer();
    }
  });

  // ── A4 — the pinned Order column on the served tables ────────────────────────────────────────────────────────
  for (const width of [390, 1600]) {
    for (const tab of ['post2020', 'alerts']) {
      await step(`${tab} at ${width} px — Order header + first cell pinned at the container's left edge after scrolling, opaque, on top`, async () => {
        await page.setViewportSize({ width, height: 900 });
        await openList();
        if (tab === 'alerts') { await page.locator('.tabs-container .tab').nth(1).click(); await page.waitForSelector('tbody tr.data-row', { timeout: 60000 }); }
        await page.waitForTimeout(400);
        const r = await page.evaluate(() => {
          const c = document.querySelector('.data-table-container');
          const overflows = c.scrollWidth > c.clientWidth + 1;
          const th = c.querySelector('thead th.header-cell--pinned');
          const td = c.querySelector('tr.data-row td.data-cell--pinned');
          // The hit-test needs the first data row ON SCREEN; at 390 px the list header above the table wraps to more
          // lines (e.g. the measured-reads line) and can push that row below the 900 px viewport, where
          // elementFromPoint answers null. Bring the row into view vertically first, then scroll the table container
          // horizontally by 200.
          const tdTopBefore = td.getBoundingClientRect().top;
          td.scrollIntoView({ block: 'center', inline: 'nearest' });
          c.scrollLeft = 200;
          const cr = c.getBoundingClientRect();
          const opaque = (bg) => { const m = bg.match(/^rgba?\(([^)]+)\)$/); if (!m) return bg !== 'transparent'; const p = m[1].split(/[\s,/]+/).filter(Boolean); return p.length < 4 || parseFloat(p[3]) >= 0.999; };
          const tr = th.getBoundingClientRect(); const dr = td.getBoundingClientRect();
          const hit = document.elementFromPoint(dr.left + dr.width / 2, dr.top + 4);
          return {
            overflows, scrollLeft: c.scrollLeft, cLeft: cr.left, thLeft: tr.left, tdLeft: dr.left,
            thSticky: getComputedStyle(th).position, tdSticky: getComputedStyle(td).position,
            thBg: getComputedStyle(th).backgroundColor, tdBg: getComputedStyle(td).backgroundColor,
            thOpaque: opaque(getComputedStyle(th).backgroundColor), tdOpaque: opaque(getComputedStyle(td).backgroundColor),
            hitInside: !!(hit && td.contains(hit)), firstTh: th === th.parentElement.querySelector('th'), firstTd: td === td.parentElement.querySelector('td'),
            tdText: td.textContent.trim().slice(0, 30),
            tdTopBefore, tdTop: dr.top, viewportH: window.innerHeight, hitClass: hit ? `${hit.tagName}.${hit.className}` : null,
          };
        });
        if (width === 390) expect(r.overflows && r.scrollLeft > 0, `the table overflows and scrolled at 390 (${JSON.stringify(r)})`);
        expect(r.firstTh && r.firstTd, 'the pinned cells are the first cells of their rows');
        expect(Math.abs(r.thLeft - r.cLeft) <= 1 && Math.abs(r.tdLeft - r.cLeft) <= 1, `Order header/cell left edges pinned to the container (${JSON.stringify(r)})`);
        expect(r.thSticky === 'sticky' && r.tdSticky === 'sticky', 'position sticky');
        expect(r.thOpaque && r.tdOpaque, `opaque backgrounds (th ${r.thBg}, td ${r.tdBg})`);
        expect(r.hitInside, `the hit-test at the pinned data cell lands on it (no overlap artefact) (${JSON.stringify(r)})`);
        return `scrollLeft ${r.scrollLeft}, th.left ${r.thLeft.toFixed(0)} td.left ${r.tdLeft.toFixed(0)} == container ${r.cLeft.toFixed(0)}; cell "${r.tdText}"; row top ${r.tdTopBefore.toFixed(0)} -> ${r.tdTop.toFixed(0)} of ${r.viewportH}`;
      });
    }
  }
} catch (err) {
  failed = true;
  console.log(`FAIL (uncaught) — ${String(err && err.stack ? err.stack : err).slice(0, 800)}`);
} finally {
  await browser.close();
}
const passed = results.filter((r) => r.ok === true).length;
if (failed) { console.log(`RESULT: FAIL (${passed}/${results.length} steps passed${inconclusive.length ? `, ${inconclusive.length} inconclusive` : ''})`); process.exit(1); }
if (inconclusive.length) {
  // exit 2 = INCONCLUSIVE, never 0: run.sh propagates it and the deploy chain records smoke=inconclusive by name.
  console.log(`RESULT: INCONCLUSIVE — ${inconclusive.length} step(s) reached no verdict (precondition not produced on this host): ${inconclusive.join('; ')} (${passed}/${results.length} passed)`);
  process.exit(2);
}
console.log(`RESULT: PASS (${passed}/${results.length} steps)`);
