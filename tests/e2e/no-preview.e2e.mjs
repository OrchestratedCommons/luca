// SPDX-License-Identifier: Apache-2.0
//
// The "preview / not yet validated" language is absent from the map key and the PDF, on a SERVED build, in real
// Chromium (Playwright), in all five locales.
//
//   node tests/e2e/no-preview.e2e.mjs            # against BASE_URL (default http://127.0.0.1:8000); read-only
//
// Observables, location "161" of the property-selected fixture list, one fresh browser context per locale (the app
// reads its language from localStorage at boot):
//   C1  the Details drawer's map key renders its Alerts row with NO `*` mark, NO footnote, and none of the removed
//       phrases anywhere in the page text. (The Alerts row is where the preview marker used to render.)
//   C2  the drawer's Download PDF produces a real PDF whose bytes and decoded text runs carry none of the removed
//       phrases. The text scan is proven live on the same bytes: the location name must be found among the runs.
// A build that still shows the preview language fails C1 in every locale (the mark and the footnote render on the
// Alerts row).
// Exit 0 = every step passed; 1 = a step failed (named); 2 = setup failed (no verdict).

import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FIXTURE_REQUIRED_LOCATIONS, selectFixtureList, gotoListById } from './fixture-list.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
// the list is chosen by PROPERTY (COMPLETE, >= 200 locations, carries 161 and 243), never by name (see fixture-list.mjs)
const MIN_LOCATIONS = Number(process.env.E2E_MIN_LOCATIONS || '200');
const LOCATION_NAME = process.env.E2E_LOCATION_NAME || '161';
const LOCALES = (process.env.E2E_LOCALES || 'en,es,fr,id,pt').split(',');
const WITH_PDF = process.env.E2E_V37C_NO_PDF !== '1';

// ASCII-safe fragments of the removed preview copy (its "not validated" claim) — what a byte scan of a
// WinAnsi-encoded PDF can match.
const FRAGMENTS = ['not yet validated', 'preview —', 'Demo —'];

let failed = false;
function expect(cond, msg) { if (!cond) throw new Error(msg); }
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const note = await fn();
    console.log(`PASS ${name}${note ? ` — ${note}` : ''} (${Date.now() - t0} ms)`);
  } catch (err) {
    failed = true;
    console.log(`FAIL ${name} — ${String(err && err.message ? err.message : err).slice(0, 600)}`);
  }
}
const mapCatalog = (lng) => JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'web', 'src', 'locales', lng, 'map.json'), 'utf8'));
const commonCatalog = (lng) => JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'web', 'src', 'locales', lng, 'common.json'), 'utf8'));
const hits = (text) => FRAGMENTS.filter((p) => text.includes(p));

// ── setup ────────────────────────────────────────────────────────────────────────────────────────────────────────
let list;
try {
  list = await selectFixtureList(BASE, {
    minLocationCount: MIN_LOCATIONS,
    requiredLocationNames: FIXTURE_REQUIRED_LOCATIONS,
  });
} catch (err) {
  console.log(`SETUP FAILED: ${err.message} at ${BASE}`);
  process.exit(2);
}
console.log(`BASE ${BASE}; list ${list.list_id} (${list.location_count} locations); location ${LOCATION_NAME}; locales ${LOCALES.join(',')}`);

// PDF text runs: jsPDF writes uncompressed content streams, `(string) Tj` per run (octal escapes for non-ASCII).
function pdfTextRuns(bytes) {
  const text = bytes.toString('latin1');
  const runs = [];
  const re = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
  let m;
  while ((m = re.exec(text))) {
    runs.push(m[1].replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, e) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }[e] ?? String.fromCharCode(parseInt(e, 8)))));
  }
  return runs;
}

const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== '1' });
try {
  for (const lng of LOCALES) {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
    await ctx.addInitScript((l) => { try { localStorage.setItem('lucanalytics.language', l); } catch { /* */ } }, lng);
    const page = await ctx.newPage();
    const alertsLabel = mapCatalog(lng).layer.pixelAlerts;
    let drawerOpen = false;

    await step(`[${lng}] drawer map key: Alerts row present, no * mark, no footnote, no removed phrase`, async () => {
      await gotoListById(page, BASE, list.list_id);
      await page.waitForSelector('tbody tr.data-row', { timeout: 60000 });
      let row = null;
      for (let i = 0; i < 20 && !row; i++) {
        const cand = page.locator('tbody tr.data-row').filter({ has: page.locator('td', { hasText: new RegExp(`^${LOCATION_NAME}$`) }) }).first();
        if (await cand.count()) { row = cand; break; }
        const next = page.locator('.pagination-controls').first().locator('button').last();
        if (await next.isDisabled()) break;
        await next.click();
        await page.waitForTimeout(250);
      }
      expect(row, `row ${LOCATION_NAME} not found`);
      // the row's Details button and the drawer map's Layers chip, by their localized catalog labels
      // one retry: a click that lands while the table re-renders (pagination, row hydration) opens no drawer
      const details = row.locator('button', { hasText: new RegExp(`^${commonCatalog(lng).actions.details}$`, 'i') }).first();
      for (let attempt = 1; ; attempt++) {
        await details.click();
        const opened = await page.waitForSelector('[data-testid="pdf-report-button"]', { timeout: 30000 }).then(() => true, () => false);
        if (opened) break;
        expect(attempt < 2, 'the Details drawer did not open after two clicks (30 s each)');
      }
      drawerOpen = true;
      const drawerMap = page.getByTestId('drawer-boundary-map');
      await drawerMap.locator('button', { hasText: new RegExp(`^${mapCatalog(lng).chips.layers}$`) }).first().click();
      // the Layers chip opens the map key's 'layers' section as a sheet (map key section mode)
      const key = page.locator('.map-key-sheet--layers:visible').filter({ has: page.locator('.map-key-row') }).first();
      await key.waitFor({ state: 'visible', timeout: 30000 });
      const alertsRows = key.locator('.map-key-row').filter({ hasText: alertsLabel });
      await alertsRows.first().waitFor({ state: 'attached', timeout: 30000 }).catch(() => {});
      expect(await alertsRows.count() === 1, `expected one Alerts row labelled "${alertsLabel}" in the drawer map key, found ${await alertsRows.count()}`);
      const labelText = (await alertsRows.first().locator('.map-key-label').textContent()) || '';
      const marks = await page.locator('.map-key-preview-mark').count();
      const footnotes = await page.locator('.map-key-footnote').count();
      const bodyText = await page.evaluate(() => document.body.innerText);
      const found = hits(bodyText);
      expect(marks === 0, `${marks} preview mark(s) rendered (Alerts label "${labelText.trim()}")`);
      expect(footnotes === 0, `${footnotes} preview footnote(s) rendered`);
      expect(!labelText.includes('*'), `Alerts label carries a "*": "${labelText.trim()}"`);
      expect(found.length === 0, `removed phrase(s) in the page text: ${JSON.stringify(found)}`);
      return `Alerts row "${labelText.trim()}"`;
    });

    if (WITH_PDF) {
      await step(`[${lng}] drawer PDF (real bytes): no removed phrase in bytes or text runs`, async () => {
        expect(drawerOpen, 'the drawer did not open (C1 setup failed)');
        await page.waitForFunction(() => {
          const tiles = document.querySelectorAll('.location-boundary-map .leaflet-tile');
          return tiles.length > 0 && Array.from(tiles).every((t) => t.classList.contains('leaflet-tile-loaded'));
        }, null, { timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(800);
        const downloadSeen = page.waitForEvent('download', { timeout: 90000 });
        await page.locator('[data-testid="pdf-report-button"]').click();
        const download = await downloadSeen;
        const bytes = fs.readFileSync(await download.path());
        if (process.env.E2E_PDF_DUMP_DIR) {
          fs.mkdirSync(process.env.E2E_PDF_DUMP_DIR, { recursive: true });
          fs.writeFileSync(path.join(process.env.E2E_PDF_DUMP_DIR, `v37c-${lng}-${download.suggestedFilename()}`), bytes);
        }
        const latin1 = bytes.toString('latin1');
        expect(latin1.startsWith('%PDF'), 'the download is not a PDF');
        const runs = pdfTextRuns(bytes);
        const joined = runs.join('\n');
        // the scan is live on these bytes: the location's name is one of the decoded runs
        expect(runs.some((r) => r.includes(LOCATION_NAME)), `text scan found no run carrying "${LOCATION_NAME}" (${runs.length} runs) — the scan is not reading this PDF`);
        const inBytes = FRAGMENTS.filter((f) => latin1.includes(f));
        const inRuns = hits(joined);
        expect(inBytes.length === 0, `removed fragment(s) in the PDF bytes: ${JSON.stringify(inBytes)}`);
        expect(inRuns.length === 0, `removed phrase(s) in the PDF text: ${JSON.stringify(inRuns)}`);
        return `${bytes.length} bytes, ${runs.length} text runs`;
      });
    }
    await ctx.close();
  }
} finally {
  await browser.close();
}
console.log(failed ? 'RESULT: FAIL' : 'RESULT: PASS');
process.exit(failed ? 1 : 0);
