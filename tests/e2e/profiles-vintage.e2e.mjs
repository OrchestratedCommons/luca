// SPDX-License-Identifier: Apache-2.0
//
// Dataset config profiles, run vintage and the "Data used" block, on the SERVED build (real Chromium, real PDF bytes).
// Every step is FREE and read-only on the served app unless E2E_ALLOW_WRITES=1 (use a stand-in holding a COPY of the
// served state only): no bucket request, no source change, no list created.
//
//   P1  Settings carries the dataset profile bar; choosing "Latest (manifest)" shows the dry-run plan (nothing loaded).
//   P2  the results page header names the list's vintage; a list analysed before vintages were recorded reads
//       "vintage not recorded".
//   P3  CONTROL on real bytes: that list's location PDF carries the "Data used" block with "Vintage not recorded" and
//       no date stamp in it.
//   P4  (E2E_ALLOW_WRITES=1) a list analysed NOW: its PDF lists every source dataset with a date stamp, and the CSV
//       sidecar carries the same datasets with the same dates (one statement, two surfaces).
//
// Controls are located by test id / label, never by position.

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
const WRITES = process.env.E2E_ALLOW_WRITES === '1';
const EN = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'web', 'src', 'locales', 'en', 'common.json'), 'utf8'));
const NOT_RECORDED = EN.dataUsed.notRecorded;
const HEADING = EN.dataUsed.heading;

let failed = false;
const inconclusive = [];
class InconclusiveStep extends Error {}
function expect(cond, msg) { if (!cond) throw new Error(msg); }
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const note = await fn();
    console.log(`PASS ${name}${note ? ` — ${note}` : ''} (${Date.now() - t0} ms)`);
  } catch (err) {
    if (err instanceof InconclusiveStep) {
      inconclusive.push(name);
      console.log(`INCONCLUSIVE ${name} — ${String(err.message).slice(0, 600)}`);
      return;
    }
    failed = true;
    console.log(`FAIL ${name} — ${String(err && err.message ? err.message : err).slice(0, 600)}`);
  }
}
const api = async (p) => { const r = await fetch(BASE + p); if (r.status !== 200) throw new Error(`GET ${p} -> ${r.status}`); return r.json(); };

/** The text runs of a jsPDF document (uncompressed content streams: `(text) Tj`). */
function pdfTexts(bytes) {
  const text = bytes.toString('latin1');
  const out = [];
  const re = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
  let m;
  while ((m = re.exec(text))) {
    out.push(m[1].replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, e) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }[e] ?? String.fromCharCode(parseInt(e, 8)))));
  }
  return out;
}
/** The lines after the "Data used" heading (the block is drawn last). */
function dataUsedBlock(bytes) {
  const texts = pdfTexts(bytes);
  const at = texts.lastIndexOf(HEADING);
  expect(at >= 0, `the PDF carries no "${HEADING}" block`);
  return texts.slice(at + 1);
}

let list; let location;
try {
  list = await selectFixtureList(BASE, {
    minLocationCount: MIN_LOCATIONS,
    requiredLocationNames: FIXTURE_REQUIRED_LOCATIONS,
  });
  const post = await api(`/api/lists/${list.list_id}/results/post2020`);
  location = (post.rows || []).find((r) => String(r.name) === LOCATION_NAME);
  if (!location) throw new Error(`no location named ${LOCATION_NAME} in list ${list.list_id}`);
} catch (err) {
  console.log(`SETUP FAILED: ${err.message} at ${BASE}`);
  process.exit(2);
}
console.log(`BASE ${BASE}; list ${list.list_id} (${list.location_count} locations); writes ${WRITES ? 'ALLOWED (stand-in)' : 'none'}`);

const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== '1' });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
const page = await context.newPage();

async function openDrawer(listId, locationName) {
  await gotoListById(page, BASE, listId);
  await page.waitForSelector('tbody tr.data-row', { timeout: 60000 });
  for (let i = 0; i < 20; i++) {
    const row = page.locator('tbody tr.data-row').filter({ has: page.locator('td', { hasText: new RegExp(`^${locationName}$`) }) });
    if (await row.count()) {
      await row.locator('button', { hasText: /^details$/i }).click();
      await page.waitForSelector('[data-testid="pdf-report-button"]', { timeout: 60000 });
      return;
    }
    const next = page.locator('.pagination-controls button', { hasText: /^next$/i }).first();
    if (!(await next.count()) || await next.isDisabled()) break;
    await next.click();
    await page.waitForTimeout(250);
  }
  throw new Error(`row ${locationName} not found in ${listName}`);
}
async function exportPdf() {
  const errorLoc = page.locator('[data-testid="pdf-report-error"]');
  const downloadSeen = page.waitForEvent('download', { timeout: 90000 }).then((d) => ({ download: d })).catch(() => ({ timeout: true }));
  await page.locator('[data-testid="pdf-report-button"]').click();
  const errorSeen = errorLoc.waitFor({ state: 'visible', timeout: 85000 })
    .then(async () => ({ error: (await errorLoc.textContent()) || 'refused', kind: await errorLoc.getAttribute('data-refusal') }))
    .catch(() => ({ timeout: true }));
  const outcome = await Promise.race([downloadSeen, errorSeen]);
  if (outcome.download) {
    const bytes = fs.readFileSync(await outcome.download.path());
    if (process.env.E2E_PDF_DUMP_DIR) {
      fs.mkdirSync(process.env.E2E_PDF_DUMP_DIR, { recursive: true });
      fs.writeFileSync(path.join(process.env.E2E_PDF_DUMP_DIR, `${Date.now()}-${outcome.download.suggestedFilename()}`), bytes);
    }
    return bytes;
  }
  if (outcome.kind === 'readiness') throw new InconclusiveStep(`capture-readiness refused the export: ${outcome.error}`);
  throw new Error(outcome.error ? `export refused (${outcome.kind}): ${outcome.error}` : 'neither a download nor a refusal');
}

// what analyses read, per card (the registry may backfill rows on a read, so only the source itself is compared)
const readSources = async () => JSON.stringify((await api('/api/settings/sources')).sources.map((s) => [s.cfg_key, s.source_kind, s.location]));

await step('the header carries Saved setups; Save this setup holds the as-of date; Go back shows a dry-run plan, nothing is loaded', async () => {
  const before = await readSources();
  // reached through the Settings link, as settings-persistence does (a cold load of /settings renders the Lists page)
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: /settings/i }).click();
  const bar = page.getByTestId('dataset-profiles');
  await bar.waitFor({ timeout: 30000 });
  // the as-of date lives inside "Save this setup" only
  expect((await page.getByTestId('profile-asof-input').count()) === 0, 'an as-of field outside the Save dialog');
  await page.getByTestId('profile-save-open').click();
  await page.getByTestId('profile-save-dialog').waitFor({ timeout: 10000 });
  expect((await page.getByTestId('profile-save-dialog').getByTestId('profile-asof-input').count()) === 1, 'no as-of field in the Save dialog');
  await page.getByTestId('profile-save-cancel').click();
  await page.getByTestId('profile-save-dialog').waitFor({ state: 'detached', timeout: 10000 });
  // Go back to Latest (manifest) loads in ONE action when nothing is billed: on a served build it is pressed only
  // when the server's own dry run says the plan needs an acknowledgement (so it opens the plan, never loads)
  const dry = await fetch(BASE + '/api/settings/profiles/resolve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '__latest__' }) }).then((r) => r.json());
  const needsDialog = (dry.billed || []).length > 0 || Object.keys(dry.refused || {}).length > 0;
  let detail = `dry run: ${Object.keys(dry.datasets || {}).length} datasets, billed ${(dry.billed || []).length}, refused ${Object.keys(dry.refused || {}).length}`;
  if (needsDialog) {
    await page.getByTestId('profile-select').selectOption('__latest__');
    await page.getByTestId('profile-goback').click();
    await page.getByTestId('profile-plan').waitFor({ timeout: 30000 });
    const state = await page.getByTestId('profile-active').getAttribute('data-state');
    const planned = await page.locator('[data-testid^="profile-plan-"], [data-testid^="profile-refused-"]').count();
    expect(planned >= 1, 'the plan names no dataset');
    await page.getByTestId('profile-goback-cancel').click();
    detail += `; active state ${state}; ${planned} dataset lines in the plan`;
  } else {
    detail += '; free plan: Go back would load in one action, not pressed on a served build';
  }
  expect((await readSources()) === before, 'showing a profile changed a source (it must only show the plan)');
  return detail;
});

await step('the results header names the vintage; a list analysed before the vintage was recorded reads "vintage not recorded"', async () => {
  await gotoListById(page, BASE, list.list_id);
  const line = page.getByTestId('list-vintage');
  await line.waitFor({ timeout: 30000 });
  const recorded = await line.getAttribute('data-recorded');
  const text = (await line.textContent()) || '';
  const api_du = list.data_used;
  expect(api_du && typeof api_du.recorded === 'boolean', '/api/lists carries no data_used statement');
  expect(String(api_du.recorded) === recorded, `header recorded=${recorded} but the API says ${api_du.recorded}`);
  const title = (await line.getAttribute('title')) || '';
  if (!api_du.recorded) {
    expect(text === EN.dataUsed.notRecordedShort, `expected "${EN.dataUsed.notRecordedShort}", got "${text}"`);
    expect(title === NOT_RECORDED, `the header title carries the full statement, got "${title}"`);
  }
  const box = await line.boundingBox();
  expect(box && box.height <= 24, `the vintage line is ONE line (height ${box && box.height})`);
  return `recorded=${recorded}: ${text} (height ${box.height.toFixed(0)} px)`;
});

await step('CONTROL (real PDF bytes): the list PDF from before vintage recording carries "Data used" + "Vintage not recorded" and no date stamp', async () => {
  if (list.data_used?.recorded) throw new InconclusiveStep(`list ${list.list_id} now carries a recorded vintage; the control needs a pre-N4 list`);
  await openDrawer(list.list_id, LOCATION_NAME);
  const block = dataUsedBlock(await exportPdf());
  expect(block[0] === NOT_RECORDED, `first Data-used line is "${block[0]}", expected "${NOT_RECORDED}"`);
  const dated = block.filter((l) => /\d{4}-\d{2}-\d{2}/.test(l));
  expect(dated.length === 0, `a date stamp appears in a not-recorded block: ${dated.join(' / ')}`);
  return block.join(' / ');
});

if (WRITES) {
  await step('a list analysed now: its PDF lists every source dataset with a date stamp; the CSV sidecar says the same', async () => {
    const overlay = await api(`/api/lists/${list.list_id}/overlays/polygons`);
    const feat = overlay.features.find((f) => f.location_id === location.location_id);
    expect(feat && feat.geometry_geojson, 'no geometry for the source location');
    const name = `N4 vintage e2e ${Date.now()}`;
    const fc = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'n4-1' }, geometry: feat.geometry_geojson }] };
    const form = new FormData();
    form.append('file', new Blob([JSON.stringify(fc)], { type: 'application/geo+json' }), 'n4.geojson');
    form.append('list_name', name);
    const r = await fetch(`${BASE}/api/lists`, { method: 'POST', body: form });
    const body = await r.text();
    expect(r.status === 201, `upload -> ${r.status} ${body.slice(0, 300)}`);
    const created = JSON.parse(body);
    const du = (await api('/api/lists')).find((l) => l.list_id === created.list_id).data_used;
    expect(du.recorded === true && du.datasets.length === 6, `the new list's vintage: ${JSON.stringify(du).slice(0, 300)}`);

    const row = ((await api(`/api/lists/${created.list_id}/results/post2020`)).rows || [])[0];
    expect(row, 'the new list has no location row');
    await openDrawer(created.list_id, String(row.name));
    const block = dataUsedBlock(await exportPdf());
    const lines = block.slice(1, 1 + du.datasets.length);
    for (const d of du.datasets) {
      const line = lines.find((l) => l.startsWith(`${d.dataset}: `));
      expect(line, `the PDF block has no line for ${d.dataset}: ${block.join(' / ')}`);
      if (d.date) expect(line.includes(d.date.slice(0, 10)), `${d.dataset}: PDF line "${line}" lacks the date ${d.date.slice(0, 10)}`);
      else expect(line.includes(EN.dataUsed.dateNotRecorded), `${d.dataset}: PDF line "${line}" should say ${EN.dataUsed.dateNotRecorded}`);
    }
    const side = await fetch(`${BASE}/api/lists/${created.list_id}/export/data-used?analysis=post2020`);
    expect(side.status === 200, `sidecar -> ${side.status}`);
    const rows = (await side.text()).split('\r\n').slice(1).map((l) => l.split(','));
    for (const d of du.datasets) {
      const row = rows.find((x) => x[0] === d.dataset);
      expect(row, `the sidecar has no row for ${d.dataset}`);
      expect(row[2] === (d.date || 'date not recorded'), `${d.dataset}: sidecar date ${row[2]} != ${d.date}`);
    }
    return `${du.datasets.length} datasets; ${lines.join(' / ')}`;
  });
}

await browser.close();
if (failed) process.exit(1);
if (inconclusive.length) process.exit(2);
process.exit(0);
