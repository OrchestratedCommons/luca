// SPDX-License-Identifier: Apache-2.0
//
// Dataset-source wizard on a served build, in a real browser (Playwright Chromium).
//
// Test-id / label locators only. Read-only: every wizard is opened and cancelled (its only request is the free STS
// credential check); nothing bills, selects, adopts, downloads or saves.
//
//   node tests/e2e/source-wizard.e2e.mjs        # BASE_URL (default http://127.0.0.1:8000)
//
//   W1 one collapsed card per dataset: the friendly name, a Using line, Change (+ See versions) buttons only, no $, no field
//   W2 no field / select / checkbox / path string of the old card before Change or Advanced is opened; Advanced opens
//      ONE drawer with one raw row per dataset (the cfg_key heading)
//   W3 Change on int_dist asks "Where should Disturbance alerts come from?" — 3 options, none preselected,
//      WRI online badged Recommended; tcl_year badges Download a copy
//   W4 the step count is honest: "Step 1 of 2" with a working shared credential, "Step 1 of 3" without (path A)
//   W5 keyboard: the heading takes focus, Esc cancels, focus returns to Change; Cancel at every reachable step writes
//      nothing (no PUT/POST other than the credential check) and the sources API is byte-identical afterwards
//   W6 friendly names: jrc_area reads "JRC global forest cover 2020", sbtn_area "SBTN natural forests"
//   W7 header: Check for updates carries $ (never pressed here); Update all is disabled with its reason or its ONE
//      confirm lists the datasets and waits for the acknowledgement (cancelled)
//   W8 Save this setup holds the as-of date; Esc closes it and saves nothing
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

const browser = await chromium.launch({ headless: HEADLESS });
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
const writes = [];
page.on('request', (r) => {
  const u = r.url();
  if (u.includes('/api/') && r.method() !== 'GET' && !u.includes('/api/settings/credentials/s3/check')) writes.push(`${r.method()} ${u.replace(BASE, '')}`);
});
const id = (name) => page.getByTestId(name);
const gotoSettings = async () => {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: /settings/i }).click();
  await id('settings-section-sources').waitFor({ timeout: 30000 });
  // the cards themselves are W1's subject: wait for them there, so a build without them fails by step
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="source-cards"] article').length === n, keys.length, { timeout: 15000 }).catch(() => undefined);
};
const openWizard = async (key) => {
  await id(`source-change-${key}`).click();
  await id(`wizard-${key}`).waitFor({ timeout: 15000 });
  // step 1 opens with nothing picked (no step count until a path is chosen)
  await id(`wizard-choice-${key}`).waitFor({ timeout: 15000 });
};
const stepOf = (key) => id(`wizard-${key}`).getAttribute('data-step');

try {
  await gotoSettings();

  await step('one collapsed card per dataset: name, Using line, Change (+ See versions) buttons only, no $, no field', async () => {
    const out = [];
    for (const key of keys) {
      const card = id(`source-card-${key}`);
      const buttons = await card.getByRole('button').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
      const okButtons = buttons.filter((b) => b === `source-change-${key}`).length === 1
        && buttons.filter((b) => b === `source-see-versions-${key}`).length <= 1
        && buttons.length === buttons.filter((b) => b === `source-change-${key}` || b === `source-see-versions-${key}`).length;
      expect(okButtons, `${key}: buttons ${JSON.stringify(buttons)}`);
      const text = (await card.textContent()) || '';
      expect(!text.includes('$'), `${key}: a $ on the card`);
      expect((await card.locator('input, select, textarea').count()) === 0, `${key}: a field on the card`);
      const using = ((await id(`source-using-${key}`).textContent()) || '').trim();
      expect(using.length > 5, `${key}: empty Using line`);
      out.push(`${key}: ${using.slice(0, 40)}`);
    }
    return out.join(' | ');
  });

  await step('no old-card field or path before Change / Advanced; Advanced opens ONE drawer with one raw row per dataset', async () => {
    const section = id('settings-section-sources');
    expect((await id('sources-advanced-body').count()) === 0, 'the Advanced drawer is open on load');
    const text = (await section.textContent()) || '';
    for (const s of sources) if (s.location) expect(!text.includes(s.location), `${s.cfg_key}: path ${s.location} visible before Advanced`);
    for (const key of keys) {
      for (const prefix of ['source-kind', 'source-location', 'source-folder', 'version-select', 'adopt-path', 'check-credentials', 'source-access-key', 'test-connection']) {
        expect((await id(`${prefix}-${key}`).count()) === 0, `${prefix}-${key} rendered before Change/Advanced`);
      }
    }
    expect((await id('sources-advanced-toggle').count()) === 1, 'not exactly one Advanced toggle');
    await id('sources-advanced-toggle').click();
    await id('sources-advanced-body').waitFor({ timeout: 10000 });
    for (const key of keys) {
      const row = id(`advanced-row-${key}`);
      expect((await row.count()) === 1, `${key}: no Advanced row`);
      expect(((await row.getByRole('heading').first().textContent()) || '').trim() === key, `${key}: row heading is not the raw key`);
      expect((await id(`source-kind-${key}`).count()) === 1, `${key}: no raw kind select in Advanced`);
    }
    await id('sources-advanced-toggle').click();
    expect((await id('sources-advanced-body').count()) === 0, 'Advanced did not collapse');
    return `${keys.length} rows`;
  });

  await step('int_dist: "Where should Disturbance alerts come from?", 3 options, none preselected, WRI online badged Recommended; tcl_year badges Download', async () => {
    await openWizard('int_dist');
    const heading = ((await id('wizard-heading-int_dist').textContent()) || '').trim();
    expect(heading === 'Where should Disturbance alerts come from?', `heading "${heading}"`);
    const radios = await id('wizard-choice-int_dist').getByRole('radio').count();
    expect(radios === 3, `${radios} options`);
    for (const p of ['a', 'b', 'c']) expect(!(await id(`wizard-path-${p}-int_dist`).isChecked()), `option ${p} preselected`);
    expect((await id('wizard-path-a-int_dist-recommended').count()) === 1, 'no Recommended badge on WRI online');
    await id('wizard-cancel-int_dist').click();
    await id('wizard-int_dist').waitFor({ state: 'detached', timeout: 10000 });
    await openWizard('tcl_year');
    expect(!(await id('wizard-path-b-tcl_year').isChecked()), 'Download a copy preselected for tcl_year');
    expect((await id('wizard-path-b-tcl_year-recommended').count()) === 1, 'no Recommended badge on Download a copy');
    await id('wizard-cancel-tcl_year').click();
    await id('wizard-tcl_year').waitFor({ state: 'detached', timeout: 10000 });
    return heading;
  });

  await step('the step count is honest: path A is 2 steps with a working shared credential, 3 without', async () => {
    const check = await api('/api/settings/credentials/s3/check', { method: 'POST' });
    const valid = Boolean(check.json?.valid);
    await openWizard('int_dist');
    await id('wizard-path-a-int_dist').check();
    // the page's one shared key check may still be running (Next reads "Checking your AWS key…" meanwhile)
    await page.waitForFunction(() => /\d/.test(document.querySelector('[data-testid="wizard-step-count-int_dist"]')?.textContent || ''), null, { timeout: 60000 });
    const count = ((await id('wizard-step-count-int_dist').textContent()) || '').trim();
    expect(count === `Step 1 of ${valid ? 2 : 3}`, `credential valid=${valid} but "${count}"`);
    await id('wizard-next-int_dist').click();
    const st = await stepOf('int_dist');
    expect(st === (valid ? 'confirmA' : 'cred'), `after Next: ${st}`);
    if (st === 'confirmA') {
      const confirm = id('wizard-confirm-a-int_dist');
      expect(!((await confirm.textContent()) || '').includes('$'), 'the path-A confirm carries a $ (V38-A: plain label)');
      expect(await confirm.isDisabled(), 'the billed confirm is enabled before the acknowledgement');
    } else {
      expect(await id('wizard-next-int_dist').isDisabled(), 'Next enabled before Check this key passed');
      expect(!(((await id('check-credentials-int_dist').textContent()) || '').includes('$')), 'Check this key carries a $');
    }
    await id('wizard-cancel-int_dist').click();
    await id('wizard-int_dist').waitFor({ state: 'detached', timeout: 10000 });
    return `credential valid=${valid}: ${count}, then ${st}`;
  });

  await step('keyboard: heading focused, Esc cancels, focus returns to Change; Cancel/X/Esc at every reachable step writes nothing', async () => {
    const before = (await api('/api/settings/sources')).text;
    const n0 = writes.length;
    await id('source-change-pixel_area').focus();
    await page.keyboard.press('Enter');
    await id('wizard-pixel_area').waitFor({ timeout: 15000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'wizard-heading-pixel_area', null, { timeout: 10000 });
    await page.keyboard.press('Escape');
    await id('wizard-pixel_area').waitFor({ state: 'detached', timeout: 10000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'source-change-pixel_area', null, { timeout: 10000 });
    const closers = ['wizard-cancel', 'wizard-close', 'Escape'];
    let n = 0;
    for (const key of keys) {
      for (const pathKey of ['a', 'b', 'c']) {
        await openWizard(key);
        await id(`wizard-path-${pathKey}-${key}`).check();
        await id(`wizard-next-${key}`).waitFor({ timeout: 5000 });
        // one Next when it is enabled (the free steps only; nothing is typed, nothing confirmed)
        if (!(await id(`wizard-next-${key}`).isDisabled())) await id(`wizard-next-${key}`).click();
        const how = closers[n % closers.length];
        n += 1;
        if (how === 'Escape') await page.keyboard.press('Escape');
        else await id(`${how}-${key}`).click();
        await id(`wizard-${key}`).waitFor({ state: 'detached', timeout: 10000 });
      }
    }
    const after = (await api('/api/settings/sources')).text;
    const w = writes.slice(n0);
    expect(w.length === 0, `writes during cancelled wizards: ${w.join(' ; ')}`);
    expect(after === before, 'GET /api/settings/sources changed');
    return `${n} wizards cancelled, 0 writes, sources byte-identical`;
  });

  await step('friendly names match the WRI manifest', async () => {
    const jrc = ((await id('source-card-name-jrc_area').textContent()) || '').trim();
    const sbtn = ((await id('source-card-name-sbtn_area').textContent()) || '').trim();
    expect(jrc === 'JRC global forest cover 2020', `jrc_area "${jrc}"`);
    expect(sbtn === 'SBTN natural forests', `sbtn_area "${sbtn}"`);
    return `${jrc} | ${sbtn}`;
  });
  await step('header: Check for updates carries $ (not pressed: billed); Update all to latest is disabled with its reason, or its ONE confirm lists every dataset and waits for the acknowledgement', async () => {
    const check = ((await id('check-updates').textContent()) || '');
    expect(check.includes('$'), `Check for updates carries no $: "${check}"`);
    const n0 = writes.length;
    const update = id('update-all');
    let detail;
    if (await update.isDisabled()) {
      const reason = ((await id('update-all-reason').textContent()) || '').trim();
      expect(reason.length > 5, 'disabled without a stated reason');
      detail = `disabled: ${reason}`;
    } else {
      await update.click();
      await id('update-all-dialog').waitFor({ timeout: 10000 });
      const items = await id('update-all-list').getByRole('listitem').count();
      expect(items >= 1, 'the confirm names no dataset');
      const confirm = id('update-all-confirm');
      expect(await confirm.isDisabled(), 'the billed confirm is enabled before the acknowledgement');
      await id('update-all-cancel').click();
      await id('update-all-dialog').waitFor({ state: 'detached', timeout: 10000 });
      detail = `enabled: ${items} dataset line(s), cancelled`;
    }
    expect(writes.length === n0, `writes: ${writes.slice(n0).join(' ; ')}`);
    return detail;
  });

  await step('Save this setup holds the as-of date; nothing outside it; Esc closes and saves nothing', async () => {
    const n0 = writes.length;
    expect((await id('profile-asof-input').count()) === 0, 'an as-of field outside the Save dialog');
    await id('profile-save-open').click();
    await id('profile-save-dialog').waitFor({ timeout: 10000 });
    expect((await id('profile-save-dialog').getByTestId('profile-asof-input').count()) === 1, 'no as-of field in the Save dialog');
    await page.keyboard.press('Escape');
    await id('profile-save-dialog').waitFor({ state: 'detached', timeout: 10000 });
    expect(writes.length === n0, `writes: ${writes.slice(n0).join(' ; ')}`);
    return 'as-of inside Save only';
  });
} catch (err) {
  failed = true;
  console.log(`FAIL setup/navigation — ${String(err && err.message ? err.message : err).slice(0, 400)}`);
} finally {
  await browser.close();
}
console.log(`E2E RESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
