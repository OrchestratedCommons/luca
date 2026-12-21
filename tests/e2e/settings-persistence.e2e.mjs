// SPDX-License-Identifier: Apache-2.0
//
// Settings persistence on a SERVED build, in a real browser (Playwright Chromium).
//
//   node tests/e2e/settings-persistence.e2e.mjs            # against BASE_URL (default http://127.0.0.1:8000)
//   BASE_URL=http://host:port node tests/e2e/settings-persistence.e2e.mjs
//
// Exit 0 = every step passed; exit 1 = a step failed (the failing step is named); exit 2 = setup failed.
// The run MUTATES the served settings and RESTORES the originals it read at the start (source + memory),
// including on failure. It needs `playwright` (web/node_modules) with Chromium installed.
//
// A jsdom-green fix is not a served-build-green fix. This file is the served-build check for the dataset
// source and memory settings, and the deploy chain's post-flip smoke.

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { awsAccessKeyId } from '../../web/src/test/fakeKeys.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
// The raw per-dataset rows live in the ONE Advanced drawer (collapsed by default), addressed by test id
const CFG_KEY = process.env.E2E_SOURCE_KEY || 'pixel_area';
const BUCKET = `s3://e2e-settings-persistence/${CFG_KEY}.zarr`;
const KEY_ID = awsAccessKeyId('e2e-persistence');
const SECRET = 'e2e-secret-value';
const MEMORY_GB = Number(process.env.E2E_MEMORY_GB || '2.0');
const MAX_CELLS = Number(process.env.E2E_MAX_CELLS || '300000');
const HEADLESS = process.env.E2E_HEADED !== '1';

const results = [];
let failed = false;
const step = async (name, fn) => {
  try {
    const detail = await fn();
    results.push(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    failed = true;
    results.push(`FAIL ${name} — ${String(err && err.message ? err.message : err).slice(0, 400)}`);
    console.log(`FAIL ${name} — ${String(err && err.message ? err.message : err).slice(0, 400)}`);
  }
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const api = async (p, init) => {
  const r = await fetch(BASE + p, init);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, text, json };
};
const put = (p, body) => api(p, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// ── originals (restored in `finally`) ────────────────────────────────────────────────────────────────────────────
const sources0 = await api('/api/settings/sources');
const memory0 = await api('/api/settings/memory');
if (sources0.status !== 200 || memory0.status !== 200) {
  console.log(`SETUP FAILED: GET sources ${sources0.status}, GET memory ${memory0.status} at ${BASE}`);
  process.exit(2);
}
const source0 = sources0.json.sources.find((s) => s.cfg_key === CFG_KEY);
if (!source0) { console.log(`SETUP FAILED: no source ${CFG_KEY}`); process.exit(2); }
console.log(`BASE ${BASE}; ${CFG_KEY} original: ${source0.source_kind} ${source0.location}; memory original: ${memory0.json.memory_budget_gb} GB / ${memory0.json.max_cells_native} cells`);

const browser = await chromium.launch({ headless: HEADLESS });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const net = [];
page.on('response', (r) => { const u = r.url(); if (u.includes('/api/settings')) net.push(`${r.request().method()} ${u.replace(BASE, '')} -> ${r.status()}`); });

const gotoSettings = async () => {
  await page.getByRole('link', { name: /settings/i }).click();
  await page.waitForSelector('[data-testid="source-cards"] article', { timeout: 30000 });
  await page.waitForSelector('.settings-memory input', { timeout: 30000 });
  await page.waitForTimeout(400);
  const toggle = page.locator('[data-testid="sources-advanced-toggle"]');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await page.locator('[data-testid="sources-advanced-body"]').waitFor({ timeout: 10000 });
};
const gotoLists = async () => {
  await page.getByRole('link', { name: /^lists$/i }).click();
  await page.waitForSelector('table', { timeout: 30000 });
  await page.waitForTimeout(300);
};
const card = () => page.locator(`[data-testid="advanced-row-${CFG_KEY}"]`);
const kindSelect = () => page.locator(`[data-testid="source-kind-${CFG_KEY}"]`);
// The Location field changes element with the kind (Settings.tsx): Local path renders ONLY the DirectoryPicker input
// `source-folder-<key>-input`, S3 renders ONLY `source-location-<key>` - exactly one exists at a time, so the OR matches
// one element (Playwright strict mode would throw on two).
const locationInput = () => card().locator(`[data-testid="source-location-${CFG_KEY}"], [data-testid="source-folder-${CFG_KEY}-input"]`);
// The ONE shared AWS key is edited on the AWS card or in the wizard's credential step, never in a row
const awsCard = () => page.locator('[data-testid="credential-card-aws"]');
// The memory card has five inputs; the two this suite writes are addressed by test id (DOM order: allocation, max cells)
const memoryInputs = () => page.locator('[data-testid="memory-allocation"], [data-testid="memory-max-cells"]');
const memoryValues = async () => memoryInputs().evaluateAll((els) => els.map((e) => e.value));

try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await gotoSettings();

  // ── dataset source ─────────────────────────────────────────────────────────────────────────────────────────
  await step('S1 the card shows the persisted source on load', async () => {
    const kind = await kindSelect().inputValue();
    expect(kind === source0.source_kind, `kind ${kind} != API ${source0.source_kind}`);
    return `${kind} ${await locationInput().inputValue()}`;
  });

  await step('S2 Test connection probes the FORM (S3 + the shared credential) and reports the failure with a reason; nothing is saved', async () => {
    await kindSelect().selectOption('s3');
    await locationInput().fill(BUCKET);
    expect((await card().locator(`[data-testid="source-access-key-${CFG_KEY}"], [data-testid="source-secret-${CFG_KEY}"]`).count()) === 0, 'a key field is in the Advanced row');
    await card().locator('button', { hasText: /^test connection$/i }).click();
    const result = card().locator('[data-testid^="probe-result-"]');
    await result.waitFor({ timeout: 90000 });
    const text = (await result.textContent()) || '';
    const outcome = await result.getAttribute('data-outcome');
    expect(/connection (ok|failed)/i.test(text), `no OK/failed message: ${text}`);
    expect(/connection failed/i.test(text), `a fake bucket must FAIL, got: ${text}`);
    expect(text.length > 'Connection failed:'.length + 5, 'the failure carries no reason');
    const after = (await api('/api/settings/sources')).json.sources.find((s) => s.cfg_key === CFG_KEY);
    expect(after.source_kind === source0.source_kind && after.location === source0.location, `the test saved something: ${JSON.stringify(after)}`);
    return `outcome=${outcome}: ${text.slice(0, 120)}`;
  });

  await step('S3 Save source (bucket only, no credential) persists and the page says so', async () => {
    const save = card().locator('button', { hasText: /^save source$/i });
    expect(!(await save.isDisabled()), 'Save source must be enabled for a form without a credential');
    await save.click();
    await card().locator(`[data-testid="source-saved-${CFG_KEY}"]`).waitFor({ timeout: 30000 });
    const after = (await api('/api/settings/sources')).json.sources.find((s) => s.cfg_key === CFG_KEY);
    expect(after.source_kind === 's3' && after.location === BUCKET, `GET after save: ${JSON.stringify(after)}`);
    return `GET ${after.source_kind} ${after.location} origin=${after.location_origin}`;
  });

  await step('S4 Lists -> Settings: the card reads WRI online and the Advanced row shows S3 with the saved bucket', async () => {
    await gotoLists();
    await gotoSettings();
    const using = ((await page.locator(`[data-testid="source-using-${CFG_KEY}"]`).textContent()) || '').trim();
    expect(/^Using: WRI online, latest/.test(using), `card line 2 after navigation: ${using}`);
    const kind = await kindSelect().inputValue();
    const loc = await locationInput().inputValue();
    expect(kind === 's3', `kind after navigation: ${kind}`);
    expect(loc === BUCKET, `location after navigation: ${loc}`);
    return `${kind} ${loc}`;
  });

  // ── B5 (the AWS card; the wizard's credential step shows the same fields) ───────────────────────
  // READ-ONLY on the served build: the access key ID input is plain text; the secret is a password input, empty, never
  // rendered back; the sources section carries no key field at all. No credential is written by this step.
  await step('no key field in the sources section; on the AWS card the ID is plain text and the Secret is a masked, empty input', async () => {
    const section = page.locator('[data-testid="settings-section-sources"]');
    expect((await section.locator('input[type="password"]').count()) === 0, 'a password field is in the sources section');
    const key = awsCard().locator('input[type="text"]').first();
    const secret = awsCard().locator('input[type="password"]').first();
    expect((await key.getAttribute('type')) === 'text', 'access key ID input is type=text (unmasked)');
    expect((await secret.getAttribute('type')) === 'password', 'secret input is type=password');
    expect((await secret.inputValue()) === '', 'the secret field is empty on load (never rendered back)');
    const html = await page.content();
    expect(!/SUPER-SECRET|e2e-secret-value/.test(html), 'no secret-shaped test value in the DOM');
    return `AWS card key "${await key.inputValue()}", secret masked+empty; 0 key fields in the sources section`;
  });
  // WRITE path (stand-in only): stores a fake pair through the API, reloads, checks the ID is shown and the secret is
  // absent from the DOM. Opt-in by E2E_ALLOW_CREDENTIAL_WRITE=1 because the served secret store cannot be restored.
  if (process.env.E2E_ALLOW_CREDENTIAL_WRITE === '1') {
    await step('(stand-in) after storing a key pair via the API and reloading, the ID is visible unmasked and the secret is nowhere in the DOM', async () => {
      const r = await put(`/api/settings/sources/${CFG_KEY}`, { source_kind: 's3', location: BUCKET, requester_pays: true, username: KEY_ID, secret: SECRET });
      expect(r.status === 200, `PUT with credential -> ${r.status} ${r.text.slice(0, 160)}`);
      expect(!r.text.includes(SECRET), 'the PUT response never echoes the secret');
      await page.goto(BASE + '/', { waitUntil: 'networkidle' });
      await gotoSettings();
      const key = awsCard().locator('input[type="text"]').first();
      await page.waitForFunction((want) => document.querySelector('[data-testid="credential-card-aws"] input[type="text"]')?.value === want, KEY_ID, { timeout: 15000 });
      expect((await awsCard().locator('input[type="password"]').first().inputValue()) === '', 'secret masked and empty after reload');
      const html = await page.content();
      expect(!html.includes(SECRET), 'the secret is nowhere in the DOM after save + reload');
      return `ID "${await key.inputValue()}" visible; secret absent from ${html.length} bytes of DOM`;
    });
  }

  // ── memory ─────────────────────────────────────────────────────────────────────────────────────────────────
  await step('Apply persists memory allocation + max cells (PUT 200, GET reflects)', async () => {
    await memoryInputs().nth(0).fill(String(MEMORY_GB));
    await memoryInputs().nth(1).fill(String(MAX_CELLS));
    await page.locator('.settings-memory button', { hasText: /apply/i }).click();
    await page.waitForTimeout(1500);
    const err = await page.locator('.settings-memory .settings-error').allTextContents();
    expect(err.length === 0, `memory error shown: ${err.join(' | ')}`);
    const got = (await api('/api/settings/memory')).json;
    expect(Number(got.memory_budget_gb) === MEMORY_GB, `GET memory_budget_gb ${got.memory_budget_gb}`);
    expect(Number(got.max_cells_native) === MAX_CELLS, `GET max_cells_native ${got.max_cells_native}`);
    return `GET ${got.memory_budget_gb} GB / ${got.max_cells_native} cells (source ${got.effective_source})`;
  });

  await step('Lists -> Settings: the memory fields show the persisted values', async () => {
    await gotoLists();
    await gotoSettings();
    const v = await memoryValues();
    expect(Number(v[0]) === MEMORY_GB && Number(v[1]) === MAX_CELLS, `fields after navigation: ${JSON.stringify(v)}`);
    return JSON.stringify(v);
  });

  await step('full reload: the memory fields still show the persisted values', async () => {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await gotoSettings();
    const v = await memoryValues();
    expect(Number(v[0]) === MEMORY_GB && Number(v[1]) === MAX_CELLS, `fields after reload: ${JSON.stringify(v)}`);
    return JSON.stringify(v);
  });
} catch (err) {
  failed = true;
  console.log(`ABORT ${String(err).slice(0, 400)}`);
} finally {
  const r1 = await put(`/api/settings/sources/${CFG_KEY}`, { source_kind: source0.source_kind, location: source0.location, ...(source0.requester_pays != null ? { requester_pays: source0.requester_pays } : {}) });
  const r2 = await put('/api/settings/memory', { memory_budget_gb: memory0.json.memory_budget_gb, max_cells_native: memory0.json.max_cells_native });
  console.log(`RESTORE source -> ${r1.status}; memory -> ${r2.status}`);
  if (r1.status !== 200 || r2.status !== 200) { failed = true; console.log('RESTORE FAILED — the served settings may differ from the originals printed above'); }
  await browser.close();
  console.log(`NET ${net.length} settings calls: ${net.join(' ; ')}`);
  console.log(failed ? 'E2E RESULT: FAIL' : 'E2E RESULT: PASS');
  process.exit(failed ? 1 : 0);
}
