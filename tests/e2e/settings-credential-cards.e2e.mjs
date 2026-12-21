// SPDX-License-Identifier: Apache-2.0
//
// Settings credentials and layout on a SERVED build, in a real browser (Playwright Chromium):
//   B1 the demo banner renders on no page (Lists, a list, Settings) in any of the five locales;
//   B2 the AWS card: "Access key ID" plain text = the stored id the API reports, "Secret access key" an EMPTY password
//      input, the one-word status and the in-use line match the API;
//   B3 Planet: Username FIRST (plain text, = the stored username), then an empty masked API key; Google: empty masked
//      key; CDSE: Instance ID plain text = the API value;
//   B4 every card names where its credential is used from in one line, matching the API;
//   B5 the Credentials header is the cards + ONE collapsed Details (the table inside); the beside-the-data warning is
//      visible outside it exactly when the API says so; the old explanation paragraph is gone;
//   B6 section order: Credentials, Dataset sources, Dataset profiles, Memory LAST;
//   B7 no secret is rendered.
// Locators are test ids and labels only.
//
//   BASE_URL=http://127.0.0.1:8000 node tests/e2e/settings-credential-cards.e2e.mjs      # READ-ONLY (the deploy smoke)
//
// STAND-IN write mode (a local served build whose STS endpoint is `python -m tests.fakes3` with FAKES3_STRICT_KEYS=1 and
// FAKES3_KEYS="<good id>=ok", and a SCRATCH secret store — never the served :8000 state):
//   E2E_V37A_WRITE=1 E2E_V37A_GOOD_ID=<id the fake STS accepts> E2E_V37A_SECRET=<synthetic secret>
//   W1 a bogus typed pair fails Check credentials by name and Save stays disabled;
//   W2 the good pair checks ok, Save writes it (API: stored, the id), the secret field is empty after save AND after a
//      reload, the id field shows the saved id, and the synthetic secret appears in no page HTML and no /api response.
//
// Exit 0 = every step passed; 1 = a step failed; 2 = setup failed (no verdict). Read-only mode writes NOTHING.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AWS_KEY_ID_PREFIX } from '../../web/src/test/fakeKeys.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const HEADLESS = process.env.E2E_HEADED !== '1';
const WRITE = process.env.E2E_V37A_WRITE === '1';
const GOOD_ID = process.env.E2E_V37A_GOOD_ID || '';
const SECRET = process.env.E2E_V37A_SECRET || '';
if (WRITE && (!GOOD_ID || !SECRET)) {
  console.log('SETUP FAILED: E2E_V37A_WRITE needs E2E_V37A_GOOD_ID and E2E_V37A_SECRET (a stand-in with a fake STS)');
  process.exit(2);
}

const LOCALES = ['en', 'es', 'pt', 'fr', 'id'];
const catalog = (lng) => JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'web', 'src', 'locales', lng, 'common.json'), 'utf8'));
const EN = catalog('en').settings;
const REAL_KEY_SHAPES = [new RegExp(`(?<![A-Z0-9])(?:${AWS_KEY_ID_PREFIX}|ASIA)[0-9A-Z]{16}(?![A-Z0-9])`), /gh[opsu]_[A-Za-z0-9]{36,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];
const inUse = (origin) => EN.credentialInUseLine.replace('{{origin}}', EN.credentialOriginName[origin]);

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

const creds0 = await api('/api/settings/credentials');
const providers0 = await api('/api/settings/providers');
const lists0 = await api('/api/lists');
if (creds0.status !== 200 || providers0.status !== 200 || lists0.status !== 200 || !Array.isArray(lists0.json)) {
  console.log(`SETUP FAILED: credentials ${creds0.status} providers ${providers0.status} lists ${lists0.status} at ${BASE}`);
  process.exit(2);
}
const s3 = creds0.json.credentials.find((c) => c.credential === 'dataset_source_s3');
const prov = Object.fromEntries(providers0.json.providers.map((p) => [p.provider, p]));
console.log(`BASE ${BASE}; mode ${WRITE ? 'STAND-IN (write, fake STS)' : 'READ-ONLY'}; s3 ${s3 ? s3.origin : 'absent'}${s3 && s3.store_present ? '+stored' : ''}; ` +
  Object.values(prov).map((p) => `${p.provider}=${p.credential.source}`).join(' '));

const browser = await chromium.launch({ headless: HEADLESS });
const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
const page = await context.newPage();
const bodies = [];
page.on('response', async (r) => {
  if (!r.url().includes('/api/')) return;
  try { bodies.push({ url: r.url().replace(BASE, ''), text: await r.text() }); } catch { /* bodyless */ }
});

const openSettings = async () => {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: catalog('en').nav.settings }).first().click();
  await page.getByTestId('credential-card-aws').waitFor({ timeout: 30000 });
  await page.getByTestId('settings-section-memory').waitFor({ timeout: 30000 });
  await page.waitForTimeout(300);
};
const pageText = async () => page.evaluate(() => document.body.innerText);

try {
  await step('the demo banner renders on no page (Lists, a list, Settings) in any locale', async () => {
    const seen = [];
    for (const lng of LOCALES) {
      // the app reads its language from localStorage at boot (lib/prefs LANGUAGE_KEY). ONE fresh browser context per
      // locale carries exactly ONE init script, so no ordering between several scripts is relied on (Playwright leaves
      // that order undefined); the main page used by B2-B7 never gets one (it stays on the default, English).
      const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
      try {
        await ctx.addInitScript((l) => { try { localStorage.setItem('lucanalytics.language', l); } catch { /* */ } }, lng);
        const p = await ctx.newPage();
        const text = async () => p.evaluate(() => document.body.innerText);
        await p.goto(BASE + '/', { waitUntil: 'networkidle' });
        const lang = await p.evaluate(() => document.documentElement.lang);
        expect(lang === lng, `document lang ${lang} != ${lng}`);
        const pages = [['lists', await text()]];
        // a list page: the first listed list whose link is on the Lists page
        let listLink = null;
        for (const l of lists0.json) {
          const link = p.getByRole('link', { name: l.name, exact: true }).first();
          if (await link.count()) { listLink = link; break; }
        }
        if (listLink) {
          await listLink.click();
          await p.waitForLoadState('networkidle');
          await p.waitForTimeout(500);
          pages.push(['list', await text()]);
          await p.goto(BASE + '/', { waitUntil: 'networkidle' });
        }
        await p.getByRole('link', { name: catalog(lng).nav.settings }).first().click();
        await p.getByTestId('credentials-panel').waitFor({ timeout: 30000 });
        await p.waitForTimeout(300);
        pages.push(['settings', await text()]);
        for (const [where, t] of pages) {
          expect(!t.includes('(W2)'), `${lng} ${where}: the demo banner's "(W2)" parity claim is rendered`);
        }
        seen.push(`${lng}:${pages.map((x) => x[0]).join('+')}`);
      } finally {
        await ctx.close();
      }
    }
    return seen.join(' ');
  });

  await openSettings();

  await step('the AWS card: plain Access key ID = stored id, EMPTY password secret, status + in-use line = API', async () => {
    expect(s3, 'the API lists no dataset_source_s3 credential');
    const card = page.getByTestId('credential-card-aws');
    const id = card.getByLabel(EN.accessKeyId, { exact: true });
    const secret = card.getByLabel(EN.secretAccessKey, { exact: true });
    expect((await id.getAttribute('type')) === 'text', 'Access key ID is not a plain text input');
    expect((await id.inputValue()) === (s3.stored_identifier || ''), `Access key ID "${await id.inputValue()}" != API stored id`);
    expect((await secret.getAttribute('type')) === 'password', 'Secret access key is not a password input');
    expect((await secret.inputValue()) === '', 'Secret access key carries a value on load');
    const status = (await card.getByTestId('credential-secret-status-aws').textContent()).trim();
    const want = s3.origin !== 'none' ? EN.savedIndicator : EN.notSavedIndicator;
    expect(status === want, `status "${status}" != "${want}" (API origin ${s3.origin})`);
    const line = (await card.getByTestId('credential-in-use-aws').textContent()).trim();
    expect(line === inUse(s3.origin), `in-use line "${line}" != "${inUse(s3.origin)}"`);
    expect(!(await card.textContent()).includes('•'), 'mask dots on the AWS card');
    return `${status}; ${line}`;
  });

  await step('Planet: Username FIRST (plain, = stored) then an empty masked key; Google empty masked; CDSE plain = API', async () => {
    const planet = page.getByTestId('provider-card-planet');
    const user = planet.getByLabel(EN.username, { exact: true });
    const key = planet.getByLabel(EN.apiKey, { exact: true });
    expect((await user.getAttribute('type')) === 'text', 'Planet Username is not plain text');
    expect((await user.inputValue()) === (prov.planet.stored_username || ''), 'Planet Username != the API stored username');
    expect((await key.getAttribute('type')) === 'password' && (await key.inputValue()) === '', 'Planet API key is not an empty password');
    const [uy, ky] = [(await user.boundingBox()).y, (await key.boundingBox()).y];
    expect(uy < ky, `Username (y ${uy}) is not above the API key (y ${ky})`);
    const gkey = page.getByTestId('provider-card-google').getByLabel(EN.apiKey, { exact: true });
    expect((await gkey.getAttribute('type')) === 'password' && (await gkey.inputValue()) === '', 'Google API key is not an empty password');
    const cid = page.getByTestId('provider-card-cdse').getByLabel(EN.instanceId, { exact: true });
    expect((await cid.getAttribute('type')) === 'text', 'CDSE Instance ID is not plain text');
    expect((await cid.inputValue()) === (prov.cdse.credential.value || ''), 'CDSE Instance ID != the API value');
    for (const p of ['planet', 'google']) {
      const s = (await page.getByTestId(`credential-secret-status-${p}`).textContent()).trim();
      const want = prov[p].configured ? EN.savedIndicator : EN.notSavedIndicator;
      expect(s === want, `${p} status "${s}" != "${want}"`);
      expect(!(await page.getByTestId(`provider-card-${p}`).textContent()).includes('•'), `mask dots on the ${p} card`);
    }
    return `planet user ${prov.planet.stored_username ? 'pre-filled' : 'empty (none stored)'}`;
  });

  await step('every card names where its credential is used from in ONE line, matching the API', async () => {
    const seen = [];
    for (const p of ['planet', 'google', 'cdse']) {
      const lines = page.getByTestId(`provider-card-${p}`).getByTestId(`credential-in-use-${p}`);
      expect((await lines.count()) === 1, `${p}: ${await lines.count()} in-use lines`);
      const text = (await lines.textContent()).trim();
      expect(text === inUse(prov[p].credential.source), `${p}: "${text}" != "${inUse(prov[p].credential.source)}"`);
      seen.push(`${p}=${prov[p].credential.source}`);
    }
    return seen.join(', ');
  });

  await step('ONE collapsed Details holds the table; beside-data warning outside it iff the API says so; no intro paragraph', async () => {
    const panel = page.getByTestId('credentials-panel');
    const details = panel.getByTestId('credentials-details');
    expect((await details.count()) === 1, `${await details.count()} Details disclosures`);
    expect((await details.evaluate((el) => el.tagName === 'DETAILS' && !el.open)), 'Details is not a collapsed <details>');
    expect(!(await panel.getByRole('table').isVisible().catch(() => false)), 'the credential table is visible while Details is collapsed');
    const warn = panel.getByTestId('master-key-beside-data');
    const shown = await warn.count();
    expect(shown === (creds0.json.master_key.beside_data ? 1 : 0), `beside-data warning shown=${shown}, API beside_data=${creds0.json.master_key.beside_data}`);
    if (shown) {
      expect(await warn.isVisible(), 'the beside-data warning is not visible');
      expect(!(await warn.evaluate((el) => Boolean(el.closest('details')))), 'the beside-data warning is inside Details');
    }
    const oldIntro = 'Each credential is read from the first place that has it';
    expect(!(await pageText()).includes(oldIntro), 'the old explanation paragraph is still rendered');
    await details.click({ position: { x: 12, y: 10 } });
    await page.waitForTimeout(200);
    expect(await details.getByRole('table').isVisible(), 'the table is not visible after opening Details');
    expect(await details.getByTestId('master-key-status').isVisible(), 'the master-key note is not inside Details');
    await details.click({ position: { x: 12, y: 10 } });
    return `beside_data=${creds0.json.master_key.beside_data}`;
  });

  await step('section order: Credentials, Dataset sources, Dataset profiles, Memory LAST', async () => {
    const ids = ['credentials-panel', 'settings-section-sources', 'dataset-profiles', 'settings-section-memory'];
    const ys = [];
    for (const id of ids) ys.push((await page.getByTestId(id).boundingBox()).y);
    for (let i = 1; i < ys.length; i += 1) expect(ys[i - 1] < ys[i], `${ids[i - 1]} (y ${ys[i - 1]}) is not above ${ids[i]} (y ${ys[i]})`);
    const memBottom = await page.getByTestId('settings-section-memory').evaluate((el) => el.getBoundingClientRect().bottom);
    const sourcesBottom = await page.getByTestId('settings-section-sources').evaluate((el) => el.getBoundingClientRect().bottom);
    expect(memBottom > sourcesBottom, 'Memory does not end the page');
    return ys.map((y) => Math.round(y)).join(' < ');
  });

  await step('no secret is rendered: every password input empty, no key-shaped text beyond the reported ids', async () => {
    const filled = await page.locator('input[type="password"]').evaluateAll((els) => els.filter((e) => e.value).length);
    expect(filled === 0, `${filled} password input(s) carry a value`);
    const ids = creds0.json.credentials.map((c) => c.stored_identifier).filter(Boolean);
    const html = ids.reduce((h, id) => h.split(id).join(''), await page.content());
    for (const re of REAL_KEY_SHAPES) expect(!re.test(html), `page HTML matches a real-key shape ${re}`);
    for (const b of bodies.filter((x) => x.url.startsWith('/api/settings'))) {
      expect(!/"(secret|api_key|password|secret_access_key)"\s*:\s*"[^"]+"/.test(b.text), `${b.url} carries a secret-named field with a value`);
    }
    return `${bodies.length} /api responses read`;
  });

  if (WRITE) {
    const card = page.getByTestId('credential-card-aws');
    const id = card.getByLabel(EN.accessKeyId, { exact: true });
    const secret = card.getByLabel(EN.secretAccessKey, { exact: true });
    const save = card.getByRole('button', { name: EN.save, exact: true });
    const check = card.getByRole('button', { name: EN.checkCredentials, exact: true });

    await step('a bogus typed pair fails Check credentials by name; Save stays disabled', async () => {
      await id.fill('V37ABOGUSKEYID00000');
      await secret.fill('v37a-bogus-secret');
      expect(await save.isDisabled(), 'Save is enabled before any check');
      await check.click();
      const result = card.getByTestId('credential-check-result-aws');
      await result.waitFor({ timeout: 20000 });
      const outcome = await result.getAttribute('data-outcome');
      expect(outcome === 'credentials', `outcome ${outcome} != credentials`);
      expect(await save.isDisabled(), 'Save is enabled after a FAILED check');
      return (await result.textContent()).trim().slice(0, 80);
    });

    await step('the good pair checks ok, Save writes it, the secret field stays empty (and after a reload)', async () => {
      await id.fill(GOOD_ID);
      await secret.fill(SECRET);
      await check.click();
      await page.waitForFunction(() => document.querySelector('[data-testid="credential-check-result-aws"]')?.getAttribute('data-outcome') === 'ok', null, { timeout: 20000 });
      expect(!(await save.isDisabled()), 'Save is disabled after a passed check');
      await save.click();
      // Save empties the secret field once the write returned
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="credential-card-aws"] input[type="password"]');
        return Boolean(el) && el.value === '';
      }, null, { timeout: 20000 });
      const after = await api('/api/settings/credentials');
      const row = after.json.credentials.find((c) => c.credential === 'dataset_source_s3');
      expect(row.store_present && row.stored_identifier === GOOD_ID, `API after save: stored=${row.store_present} id=${row.stored_identifier}`);
      await page.waitForTimeout(500);
      expect((await id.inputValue()) === GOOD_ID, `id field "${await id.inputValue()}" after save`);
      expect((await card.getByTestId('credential-secret-status-aws').textContent()).trim() === EN.savedIndicator, 'status is not Saved after save');
      await openSettings();
      expect((await secret.inputValue()) === '', 'the secret field carries a value after a reload');
      expect((await id.inputValue()) === GOOD_ID, 'the id field does not show the saved id after a reload');
      const html = await page.content();
      expect(!html.includes(SECRET), 'the synthetic secret appears in the page HTML');
      for (const b of bodies) expect(!b.text.includes(SECRET), `the synthetic secret appears in the ${b.url} response`);
      return `stored id ${row.stored_identifier}; origin ${row.origin}`;
    });
  }
} catch (err) {
  failed = true;
  console.log(`FAIL setup/navigation — ${String(err && err.message ? err.message : err).slice(0, 400)}`);
} finally {
  await browser.close();
}

console.log(`E2E RESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
