// SPDX-License-Identifier: Apache-2.0
//
// Dataset version history, hybrid-sourcing recommendation, adoption and power-user folders on a served build, in a
// real browser (Playwright Chromium).
//
// Each step is reached through the dataset card's wizard.
//
//   node tests/e2e/version-history.e2e.mjs            # BASE_URL (default http://127.0.0.1:8000): FREE, read-only steps
//   E2E_STANDIN=1 E2E_ADOPT_DIR=<folder outside the roots> E2E_USER_DIR=<zarr folder> E2E_KEY_ID=<fake id> \
//     E2E_SECRET=<fake secret> BASE_URL=http://127.0.0.1:8499 node tests/e2e/version-history.e2e.mjs
//
// Default steps press nothing that bills, selects or adopts (each wizard is opened and cancelled; its only request is
// the free STS credential check), and write nothing into any dataset folder:
//   V1 every wizard preselects + badges the recommended sourcing, the same value the API carries
//   V2 path B offers Latest + every retained version not in use; the card's Using line names what is read
// E2E_STANDIN (a stand-in whose S3 + STS point at `python -m tests.fakes3`):
//   S1 path C adopts + links a folder OUTSIDE the approved roots; the folder's tree (every entry's size + mtime,
//      directories included) is unchanged
//   S2 a manifest read against an entry whose hash is NOT the folder's fingerprint -> STALE or MOVED, never CURRENT
//   S3 path C "No / not sure": the folder is read (not linked, not managed) and never written
// Exit 0 = every step passed; 1 = a step failed (named); 2 = setup failed.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const KEY = process.env.E2E_SOURCE_KEY || 'pixel_area';
const STANDIN = process.env.E2E_STANDIN === '1';
const ADOPT_DIR = process.env.E2E_ADOPT_DIR || '';
const USER_DIR = process.env.E2E_USER_DIR || '';
const HEADLESS = process.env.E2E_HEADED !== '1';

const results = [];
const step = async (name, fn) => {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: String(err && err.message ? err.message : err) });
    console.log(`FAIL ${name}: ${err && err.message ? err.message : err}`);
  }
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

const treeState = (root) => {
  const out = {};
  const walk = (p) => {
    const st = fs.statSync(p);
    out[path.relative(root, p) || '.'] = `${st.isFile() ? st.size : 0}:${st.mtimeMs}`;
    if (st.isDirectory()) for (const name of fs.readdirSync(p).sort()) walk(path.join(p, name));
  };
  walk(root);
  return JSON.stringify(out);
};

const api = async (p, init) => {
  const res = await fetch(`${BASE}${p}`, { headers: { 'Content-Type': 'application/json' }, ...init });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const openSettings = async (page) => {
  // the Settings view is in-app navigation, not a reloadable route
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: /settings/i }).click();
  await page.waitForSelector(`[data-testid="source-card-${KEY}"]`, { timeout: 30000 });
};
const id = (page, name) => page.locator(`[data-testid="${name}"]`);
const openWizard = async (page, key) => {
  await id(page, `source-change-${key}`).click();
  await id(page, `wizard-${key}`).waitFor({ timeout: 15000 });
  // step 1 opens with nothing picked; the key check is the page's one shared check (next() waits for Next)
  await id(page, `wizard-choice-${key}`).waitFor({ timeout: 15000 });
  return id(page, `wizard-${key}`);
};
const stepOf = async (dialog) => dialog.getAttribute('data-step');
const next = async (page, key) => {
  const btn = id(page, `wizard-next-${key}`);
  await page.waitForFunction((k) => document.querySelector(`[data-testid="wizard-next-${k}"]`)?.disabled === false, key, { timeout: 30000 });
  await btn.click();
};

let browser;
try {
  browser = await chromium.launch({ headless: HEADLESS });
} catch (err) {
  console.log(`SETUP FAILED: ${err}`);
  process.exit(2);
}
const page = await (await browser.newContext()).newPage();
const writes = [];
page.on('request', (r) => {
  const u = r.url();
  if (u.includes('/api/settings') && r.method() !== 'GET' && !u.includes('/credentials/s3/check') && !u.includes('/profiles/resolve')) writes.push(`${r.method()} ${u.replace(BASE, '')}`);
});

try {
  const listed = await api('/api/settings/sources');
  if (listed.status !== 200) {
    console.log(`SETUP FAILED: GET /api/settings/sources -> ${listed.status}`);
    process.exit(2);
  }
  const sources = listed.body.sources;
  let opened = true;
  await step('V0 the Settings page renders a collapsed card for every dataset', async () => {
    try {
      await openSettings(page);
      for (const s of sources) assert((await id(page, `source-card-${s.cfg_key}`).count()) === 1, `${s.cfg_key}: no card`);
    } catch (err) {
      opened = false;
      throw err;
    }
  });
  if (!opened) {
    console.log(JSON.stringify({ base: BASE, passed: 0, failed: 1, results }, null, 1));
    await browser.close();
    process.exit(1);
  }

  await step('V1 every wizard recommends the sourcing the API carries (monthly/quarterly -> WRI online, else a copy); nothing is written', async () => {
    for (const s of sources) {
      const want = ['monthly', 'quarterly'].includes(s.cadence) ? 'read_s3' : 'download_local';
      assert(s.recommended_sourcing === want, `${s.cfg_key}: ${s.cadence} should recommend ${want}`);
      const dialog = await openWizard(page, s.cfg_key);
      const badgeA = await id(page, `wizard-path-a-${s.cfg_key}-recommended`).count();
      const badgeB = await id(page, `wizard-path-b-${s.cfg_key}-recommended`).count();
      assert(want === 'read_s3' ? badgeA === 1 && badgeB === 0 : badgeB === 1 && badgeA === 0, `${s.cfg_key}: badges A=${badgeA} B=${badgeB} for ${want}`);
      const checked = await id(page, `wizard-path-${want === 'read_s3' ? 'a' : 'b'}-${s.cfg_key}`).isChecked();
      assert(!checked, `${s.cfg_key}: the recommended path is preselected (V38-A: nothing is picked on open)`);
      await id(page, `wizard-cancel-${s.cfg_key}`).click();
      await dialog.waitFor({ state: 'detached', timeout: 10000 });
    }
    const intdist = sources.find((s) => s.cfg_key === 'int_dist');
    assert(intdist && intdist.cadence === 'monthly', 'int_dist is not monthly');
    assert(writes.length === 0, `writes: ${writes.join(' ; ')}`);
  });

  await step('V2 path B offers Latest + every retained version not in use; the card names what is read now', async () => {
    for (const s of sources) {
      const retained = (s.versions || []).filter((v) => ['downloaded', 'adopted', 'user_designated'].includes(v.origin) && v.state !== 'scan_failed' && v.local_path
        && !(s.source_kind === 'local' && v.local_path === s.location));
      const dialog = await openWizard(page, s.cfg_key);
      await id(page, `wizard-path-b-${s.cfg_key}`).check();
      await next(page, s.cfg_key);
      const st = await stepOf(dialog);
      if (retained.length) {
        assert(st === 'version', `${s.cfg_key}: ${retained.length} retained version(s) but step ${st}`);
        assert((await id(page, `wizard-version-latest-${s.cfg_key}`).count()) === 1, `${s.cfg_key}: no Latest option`);
        for (const v of retained) assert((await id(page, `wizard-version-${v.version_id}`).count()) === 1, `${s.cfg_key}: version ${v.version_id} not offered`);
      } else {
        assert(st === 'dest' || st === 'cred', `${s.cfg_key}: no retained version but step ${st}`);
      }
      await id(page, `wizard-cancel-${s.cfg_key}`).click();
      await dialog.waitFor({ state: 'detached', timeout: 10000 });
      const using = ((await id(page, `source-using-${s.cfg_key}`).textContent()) || '').trim();
      assert(/^Using: |^Not set up yet/.test(using), `${s.cfg_key}: Using line "${using}"`);
      if (s.source_kind === 's3') assert(/WRI online/.test(using), `${s.cfg_key}: S3 source reads "${using}"`);
      else if (s.selected_version && s.selected_version.origin !== 'downloaded') assert(/your own folder/.test(using), `${s.cfg_key}: folder reads "${using}"`);
    }
    assert(writes.length === 0, `writes: ${writes.join(' ; ')}`);
  });

  if (STANDIN) {
    assert(ADOPT_DIR && USER_DIR, 'E2E_ADOPT_DIR and E2E_USER_DIR are required with E2E_STANDIN');
    const treeRoot = path.dirname(path.dirname(ADOPT_DIR));
    const before = treeState(treeRoot);
    const pathC = async (folder, link) => {
      const dialog = await openWizard(page, KEY);
      await id(page, `wizard-path-c-${KEY}`).check();
      await next(page, KEY);
      await id(page, `adopt-path-${KEY}-input`).fill(folder);
      await next(page, KEY);
      await id(page, link ? `adopt-link-${KEY}` : `adopt-nolink-${KEY}`).check();
      await next(page, KEY);
      assert((await stepOf(dialog)) === 'confirmC', `step ${await stepOf(dialog)}`);
      await id(page, `adopt-confirm-${KEY}`).click();
      await dialog.waitFor({ state: 'detached', timeout: 20000 });
    };

    await step('S1 path C adopts + links a folder outside the roots: the card reads your own folder; the folder is never written', async () => {
      await pathC(ADOPT_DIR, true);
      let row;
      for (let i = 0; i < 60; i += 1) {
        row = ((await api(`/api/settings/sources/${KEY}/versions`)).body.versions || []).find((v) => v.origin === 'adopted' && v.local_path === ADOPT_DIR);
        if (row && row.state === 'ready') break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      assert(row && row.state === 'ready' && row.entry_name, `adopted row not ready/linked: ${JSON.stringify(row)}`);
      await openSettings(page);
      const using = (await id(page, `source-using-${KEY}`).textContent()) || '';
      assert(/your own folder/.test(using), `card: ${using}`);
      assert(treeState(treeRoot) === before, 'the adopted tree changed');
    });

    await step('S2 a manifest read vs an entry whose hash is not the fingerprint -> STALE or MOVED ("Newer version available"), never CURRENT', async () => {
      const read = await api('/api/settings/upstream/manifest', { method: 'POST', body: JSON.stringify({ acknowledge_requester_pays: true, username: process.env.E2E_KEY_ID, secret: process.env.E2E_SECRET }) });
      assert(read.status === 200 && read.body.ok, `manifest read failed: ${JSON.stringify(read.body)}`);
      await openSettings(page);
      const state = await id(page, `source-currency-${KEY}`).getAttribute('data-state');
      assert(state === 'stale' || state === 'moved', `currency ${state}`);
      const word = await id(page, `source-status-word-${KEY}`).getAttribute('data-status');
      assert(word === 'newer', `status word ${word}`);
      assert(treeState(treeRoot) === before, 'the adopted tree changed');
    });

    await step('S3 path C "No / not sure": the folder is read (not linked, not managed) and never written', async () => {
      const userBefore = treeState(USER_DIR);
      await pathC(USER_DIR, false);
      await openSettings(page);
      const using = (await id(page, `source-using-${KEY}`).textContent()) || '';
      assert(/your own folder/.test(using), `card: ${using}`);
      assert((await id(page, `source-status-word-${KEY}`).getAttribute('data-status')) === 'not_checked', 'an unlinked folder must read Not checked');
      const sel = (await api('/api/settings/sources')).body.sources.find((s) => s.cfg_key === KEY);
      assert(sel.location === USER_DIR && sel.selected_version && !sel.selected_version.entry_name, `selected: ${JSON.stringify(sel.selected_version)}`);
      assert(treeState(USER_DIR) === userBefore, 'the power-user folder changed');
    });
  }
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(JSON.stringify({ base: BASE, standin: STANDIN, passed: results.length - failed.length, failed: failed.length, results }, null, 1));
process.exit(failed.length ? 1 : 0);
