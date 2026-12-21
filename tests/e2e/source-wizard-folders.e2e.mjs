// SPDX-License-Identifier: Apache-2.0
//
// Dataset-source wizard behaviours on a served build, in a real browser (Playwright Chromium).
//
// Test-id / label locators only. Read-only: every wizard is opened and cancelled; nothing bills, selects, adopts,
// downloads or saves.
//
//   node tests/e2e/source-wizard-folders.e2e.mjs        # BASE_URL (default http://127.0.0.1:8000)
//
//   X1 Step 1 opens with NO option selected (the Recommended badge stays) and only Cancel; Next appears once an
//      option is picked, and path C never waits for the AWS key check
//   X2 the AWS key check runs at most ONCE per page load: opening and cancelling wizards issues no further check
//   X3 path C's folder field starts at the dataset's current folder; Browse opens at its parent when the server lists
//      it (read scope), else at the roots
//   X4 no "computation" and none of the old contradictory "$" legend sentences anywhere on the page (Advanced open);
//      the Advanced Costs-and-privacy block carries the approved legend; the path-A confirm (when a working key lets
//      it be reached) reads "Use WRI online" with no $
// Exit 0 = every step passed; 1 = a step failed (named); 2 = setup failed.

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const HEADLESS = process.env.E2E_HEADED !== '1';

let failed = false;
const step = async (name, fn) => {
  try {
    const detail = await fn();
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    failed = true;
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

const sources0 = await api('/api/settings/sources');
if (sources0.status !== 200 || !Array.isArray(sources0.json?.sources)) {
  console.log(`SETUP FAILED: GET /api/settings/sources -> ${sources0.status} at ${BASE}`);
  process.exit(2);
}
const sources = sources0.json.sources;
const keys = sources.map((s) => s.cfg_key);
console.log(`BASE ${BASE}; datasets ${keys.join(', ')}`);

const OLD_SENTENCES = [
  'Using your own AWS account means your account is billed for the data transferred out of these buckets.',
  'Datasets you keep as local copies are not affected.',
  "$ — pressing this control reads WRI's requester-pays bucket now",
  '$ per analysis — pressing it makes no request now',
];

const browser = await chromium.launch({ headless: HEADLESS });
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
const writes = [];
let checks = 0;
page.on('request', (r) => {
  const u = r.url();
  if (u.includes('/api/settings/credentials/s3/check')) checks += 1;
  else if (u.includes('/api/') && r.method() !== 'GET') writes.push(`${r.method()} ${u.replace(BASE, '')}`);
});
const id = (name) => page.getByTestId(name);
const gotoSettings = async () => {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: /settings/i }).click();
  await id('settings-section-sources').waitFor({ timeout: 30000 });
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="source-cards"] article').length === n, keys.length, { timeout: 15000 }).catch(() => undefined);
};
const openWizard = async (key) => {
  await id(`source-change-${key}`).click();
  await id(`wizard-${key}`).waitFor({ timeout: 15000 });
};
const closeWizard = async (key) => {
  await id(`wizard-cancel-${key}`).click();
  await id(`wizard-${key}`).waitFor({ state: 'detached', timeout: 10000 });
};
const currentFolder = (s) => (s.source_kind === 'local' ? s.location || '' : s.selected_version?.local_path || '');
const parentOf = (p) => { const t = p.replace(/[\\/]+$/, ''); const i = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\')); return i > 0 ? t.slice(0, i) : ''; };

try {
  await gotoSettings();

  await step('X1 Step 1: no option selected, Recommended kept, only Cancel; Next after a pick; path C never waits', async () => {
    await gotoSettings();
    const out = [];
    for (const s of sources) {
      const key = s.cfg_key;
      await openWizard(key);
      for (const p of ['a', 'b', 'c']) expect(!(await id(`wizard-path-${p}-${key}`).isChecked()), `${key}: option ${p} preselected`);
      if (s.recommended_sourcing === 'read_s3') expect((await id(`wizard-path-a-${key}-recommended`).count()) === 1, `${key}: no Recommended badge on A`);
      if (s.recommended_sourcing === 'download_local') expect((await id(`wizard-path-b-${key}-recommended`).count()) === 1, `${key}: no Recommended badge on B`);
      const buttons = await id(`wizard-${key}`).getByRole('button').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
      expect(JSON.stringify(buttons) === JSON.stringify([`wizard-close-${key}`, `wizard-cancel-${key}`]), `${key}: buttons before a pick ${JSON.stringify(buttons)}`);
      await id(`wizard-path-c-${key}`).check();
      await id(`wizard-next-${key}`).waitFor({ timeout: 3000 });
      expect(!(await id(`wizard-next-${key}`).isDisabled()), `${key}: Next disabled on path C`);
      await closeWizard(key);
      out.push(key);
    }
    return `${out.length} wizards`;
  });

  await step('X2 the AWS key check runs at most once per page load (no re-check on a wizard open)', async () => {
    const before = checks; // the counter spans the whole browser session; count from THIS page load
    await gotoSettings();
    await page.waitForTimeout(500);
    const atLoad = checks - before;
    for (const key of keys.slice(0, 3)) {
      await openWizard(key);
      await id(`wizard-path-a-${key}`).check();
      await closeWizard(key);
    }
    await page.waitForTimeout(500);
    expect(atLoad <= 1, `${atLoad} checks at page load`);
    expect(checks - before === atLoad, `${checks - before - atLoad} checks issued by opening wizards`);
    return `${atLoad} check at load, 0 on 3 wizard opens`;
  });

  await step('X3 path C: the folder field starts at the current folder; Browse opens at its parent (or the roots when not listable)', async () => {
    await gotoSettings(); // a clean view: an earlier step's failure must not leave a dialog open
    const s = sources.find((x) => currentFolder(x)) || null;
    if (!s) return 'no dataset reads a local folder (nothing to prefill)';
    const key = s.cfg_key;
    const folder = currentFolder(s);
    await openWizard(key);
    await id(`wizard-path-c-${key}`).check();
    await id(`wizard-next-${key}`).click();
    const value = await id(`adopt-path-${key}-input`).inputValue();
    expect(value === folder, `${key}: field "${value}", in use "${folder}"`);
    const parent = parentOf(folder);
    const listable = (await api(`/api/settings/fs/list?dir=${encodeURIComponent(parent)}&scope=read`)).status === 200;
    await id(`adopt-path-${key}-browse`).click();
    await id(`adopt-path-${key}-current`).waitFor({ timeout: 10000 });
    const current = ((await id(`adopt-path-${key}-current`).textContent()) || '').trim();
    if (listable) expect(current === parent, `${key}: Browse opened at "${current}", parent "${parent}"`);
    else expect((await id(`adopt-path-${key}-panel`).getByRole('alert').count()) === 0, `${key}: Browse shows an error instead of the roots`);
    await closeWizard(key);
    return `${key}: ${value} -> Browse at ${listable ? parent : 'the roots (parent not listable)'}`;
  });

  await step('X4 no "computation" / old $ legend anywhere; the Advanced legend is the approved one; confirm A has no $', async () => {
    await gotoSettings(); // a clean view: an earlier step's failure must not leave a dialog open
    const n0 = writes.length;
    await id('sources-advanced-toggle').click();
    await id('sources-advanced-body').waitFor({ timeout: 10000 });
    // the disclosure shows while any row carries a billed control: switch one row's kind to S3 IN THE FORM only (no
    // save, no request; the page is re-opened afterwards, discarding it)
    if ((await id('source-cost-disclosure').count()) === 0) await id(`source-kind-${keys[0]}`).selectOption('s3');
    await id('source-cost-disclosure').waitFor({ timeout: 10000 });
    const text = (await page.locator('body').textContent()) || '';
    expect(!/computation/i.test(text), 'the page says "computation"');
    for (const s of OLD_SENTENCES) expect(!text.includes(s), `old sentence on the page: ${s.slice(0, 50)}`);
    const legend = ((await id('cost-legend-dollar').textContent()) || '').trim();
    expect(legend === "$ on a button: pressing it reads WRI's bucket now and bills your AWS account (usually under 1¢).", `legend "${legend}"`);
    let detail = 'Advanced legend approved, no old sentence';
    await gotoSettings();
    const key = keys.includes('int_dist') ? 'int_dist' : keys[0];
    await openWizard(key);
    await id(`wizard-path-a-${key}`).check();
    await page.waitForFunction((k) => {
      const b = document.querySelector(`[data-testid="wizard-next-${k}"]`);
      return b && !b.hasAttribute('disabled');
    }, key, { timeout: 60000 });
    await id(`wizard-next-${key}`).click();
    if ((await id(`wizard-${key}`).getAttribute('data-step')) === 'confirmA') {
      const label = ((await id(`wizard-confirm-a-${key}`).textContent()) || '').trim();
      expect(label === 'Use WRI online', `confirm A reads "${label}"`);
      const wtext = (await id(`wizard-${key}`).textContent()) || '';
      expect(!/computation/i.test(wtext), 'confirm A says "computation"');
      detail += '; confirm A "Use WRI online"';
    } else {
      detail += '; no working key (credential step), confirm A not reached';
    }
    await closeWizard(key);
    expect(writes.length === n0, `writes: ${writes.slice(n0).join(' ; ')}`);
    return detail;
  });
} catch (err) {
  failed = true;
  console.log(`FAIL setup/navigation — ${String(err && err.message ? err.message : err).slice(0, 400)}`);
} finally {
  await browser.close();
}
console.log(`E2E RESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
