// SPDX-License-Identifier: Apache-2.0
//
// The Settings "Credentials" panel on a SERVED build, in a real browser (Playwright Chromium): the panel
// shows, per credential, WHERE the value in use comes from (the same origin the API reports) and never renders a
// secret; the master-key line matches the API and says so when the key sits beside the data.
//
//   BASE_URL=http://127.0.0.1:8000 node tests/e2e/credential-origin.e2e.mjs          # READ-ONLY (the deploy smoke)
//
// STAND-IN mode (a local served build started with SYNTHETIC credentials in env / Docker-secret files / a scratch
// store — never the served :8000 state):
//   E2E_CRED_EXPECT="dataset_source_s3=env,google=docker_secret,planet=store,cdse=none"   origins the page must show
//   E2E_CRED_SYNTHETIC="value1,value2,..."   synthetic secrets that must appear in NO page HTML and NO /api response
//   E2E_CRED_REMOVE=planet                   also exercise "Remove credential" (typed confirmation) on that
//                                            stored entry: the copy is dropped even when it is the one in use
//
// Exit 0 = every step passed; 1 = a step failed; 2 = setup failed (no verdict). Read-only mode writes NOTHING.

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AWS_KEY_ID_PREFIX } from '../../web/src/test/fakeKeys.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const HEADLESS = process.env.E2E_HEADED !== '1';
const EXPECT = Object.fromEntries(
  (process.env.E2E_CRED_EXPECT || '').split(',').filter(Boolean).map((kv) => kv.split('=')),
);
const SYNTHETIC = (process.env.E2E_CRED_SYNTHETIC || '').split(',').filter(Boolean);
const REMOVE = process.env.E2E_CRED_REMOVE || '';
if (REMOVE && !SYNTHETIC.length) {
  console.log('SETUP FAILED: E2E_CRED_REMOVE is a stand-in-only step (set E2E_CRED_SYNTHETIC too); refusing on a served store');
  process.exit(2);
}

// English labels the page renders for each SOURCE id (web/src/locales/en/common.json settings.source.*; the
// "in use" line falls back to settings.credentialOriginName.none for a credential no source holds)
const SOURCE_LABEL = {
  none: 'Not set', env: 'Environment', docker_secret: 'Docker secret',
  credential_manager: 'Credential Manager', store: 'Encrypted store (this app)',
};
const EN_IN_USE_LINE = 'In use from: {{origin}}';
const EN_SET_IN_USE = 'Set - in use';
const inUseLine = (source) => EN_IN_USE_LINE.replace('{{origin}}', SOURCE_LABEL[source] || source);
// the real-key shapes of scripts/image_hygiene.py (a subset is enough for a DOM check)
const REAL_KEY_SHAPES = [new RegExp(`(?<![A-Z0-9])(?:${AWS_KEY_ID_PREFIX}|ASIA)[0-9A-Z]{16}(?![A-Z0-9])`), /gh[opsu]_[A-Za-z0-9]{36,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];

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

const listing0 = await api('/api/settings/credentials');
if (listing0.status !== 200 || !listing0.json || !Array.isArray(listing0.json.credentials)) {
  console.log(`SETUP FAILED: GET /api/settings/credentials -> ${listing0.status} at ${BASE}`);
  process.exit(2);
}
console.log(`BASE ${BASE}; mode ${SYNTHETIC.length ? 'STAND-IN (synthetic)' : 'READ-ONLY'}; master key ${listing0.json.master_key.origin}; ` +
  listing0.json.credentials.map((c) => `${c.credential}=${c.origin}${c.store_present ? '+stored' : ''}`).join(' '));

const browser = await chromium.launch({ headless: HEADLESS });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const bodies = [];
page.on('response', async (r) => {
  if (!r.url().includes('/api/')) return;
  try { bodies.push({ url: r.url().replace(BASE, ''), text: await r.text() }); } catch { /* bodyless */ }
});
page.on('dialog', (d) => { d.accept(); });

try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: /settings/i }).click();
  // The table and the master-key note live in ONE collapsed "Details" disclosure under the cards — open it
  const details = page.getByTestId('credentials-details');
  await details.waitFor({ timeout: 30000 });
  if (!(await details.evaluate((el) => el.open))) await details.click({ position: { x: 12, y: 10 } });
  await page.waitForSelector('[data-testid="credentials-details"] table', { timeout: 10000 });
  await page.waitForTimeout(300);

  await step('every credential group names the source in use, as the API reports it', async () => {
    const seen = [];
    for (const c of listing0.json.credentials) {
      const cell = page.getByTestId(`credential-origin-${c.credential}`);
      const text = (await cell.textContent())?.trim();
      const expected = c.resolution === 'blocked' ? 'In use: no source (blocked)' : inUseLine(c.effective_source);
      expect(text === expected, `${c.credential}: page "${text}" != API ${c.effective_source} ("${expected}")`);
      seen.push(`${c.credential}=${text}`);
    }
    return seen.join(', ');
  });

  await step('every credential lists one row per registered source, and exactly one says it is in use', async () => {
    const SOURCES = ['env', 'docker_secret', 'credential_manager', 'store'];
    const seen = [];
    for (const c of listing0.json.credentials) {
      const marked = [];
      for (const source of SOURCES) {
        const row = page.getByTestId(`credential-source-${c.credential}-${source}`);
        expect((await row.count()) === 1, `${c.credential}: no row for source ${source}`);
        if ((await row.getAttribute('data-in-use')) === 'true') marked.push(source);
      }
      const expected = c.resolution === 'blocked' || c.effective_source === 'none' ? [] : [c.effective_source];
      expect(JSON.stringify(marked) === JSON.stringify(expected),
        `${c.credential}: rows marked in use ${JSON.stringify(marked)} != API ${JSON.stringify(expected)}`);
      if (marked.length) {
        const state = (await page.getByTestId(`credential-source-state-${c.credential}-${marked[0]}`).textContent())?.trim();
        expect(state === EN_SET_IN_USE, `${c.credential}: in-use row says "${state}"`);
      }
      seen.push(`${c.credential}:${marked.join('|') || '-'}`);
    }
    return seen.join(', ');
  });

  if (Object.keys(EXPECT).length) {
    await step('the stand-in origins are the ones configured (env / Docker secret / store / none)', async () => {
      for (const [name, origin] of Object.entries(EXPECT)) {
        const row = page.getByTestId(`credential-row-${name}`);
        const got = await row.getAttribute('data-origin');
        expect(got === origin, `${name}: data-origin ${got} != expected ${origin}`);
      }
      return Object.entries(EXPECT).map(([k, v]) => `${k}=${v}`).join(', ');
    });
  }

  await step('the master-key line matches the API and names a key file beside the data', async () => {
    const mk = listing0.json.master_key;
    const line = page.getByTestId('master-key-status');
    expect((await line.getAttribute('data-origin')) === mk.origin, `data-origin != ${mk.origin}`);
    const beside = await page.getByTestId('master-key-beside-data').count();
    expect(beside === (mk.beside_data ? 1 : 0), `beside-data note shown=${beside} but API beside_data=${mk.beside_data}`);
    return `${mk.origin}${mk.beside_data ? ' (beside the data: warned)' : ''}`;
  });

  await step('no secret is rendered: no key-shaped text, no pre-filled secret input, no secret field on the wire', async () => {
    const html = await page.content();
    // An ACCESS KEY ID the API itself reports as the stored identifier is shown by design (the AWS card
    // pre-fills it, the Details table names it) — it is an identifier, not a secret; everything else must not match
    const shown = listing0.json.credentials.map((c) => c.stored_identifier).filter(Boolean);
    const scanned = shown.reduce((h, id) => h.split(id).join(''), html);
    for (const re of REAL_KEY_SHAPES) expect(!re.test(scanned), `page HTML matches a real-key shape ${re}`);
    const filled = await page.locator('input[type="password"]').evaluateAll((els) => els.filter((e) => e.value).length);
    expect(filled === 0, `${filled} password input(s) carry a value on load`);
    for (const b of bodies.filter((x) => x.url.startsWith('/api/settings'))) {
      expect(!/"(secret|api_key|password|secret_access_key)"\s*:\s*"[^"]+"/.test(b.text), `${b.url} carries a secret-named field with a value`);
    }
    for (const s of SYNTHETIC) {
      expect(!html.includes(s), 'a synthetic secret appears in the page HTML');
      for (const b of bodies) expect(!b.text.includes(s), `a synthetic secret appears in the ${b.url} response`);
    }
    return `${bodies.length} /api responses read${SYNTHETIC.length ? `, ${SYNTHETIC.length} synthetic secrets absent` : ''}`;
  });

  if (REMOVE) {
    await step(`"Remove credential" (typed confirmation) drops the stored ${REMOVE} entry, even while it is in use`, async () => {
      await page.getByTestId(`credential-remove-${REMOVE}`).click();
      const input = page.getByTestId(`credential-remove-input-${REMOVE}`);
      await input.waitFor({ timeout: 10000 });
      const confirmButton = page.getByTestId(`credential-remove-confirm-button-${REMOVE}`);
      expect(await confirmButton.isDisabled(), 'the confirm button is enabled before the exact name is typed');
      await input.fill(`${REMOVE}-wrong`);
      expect(await confirmButton.isDisabled(), 'the confirm button is enabled for a WRONG name');
      await input.fill(REMOVE);
      await confirmButton.click();
      await page.getByTestId(`credential-notice-${REMOVE}`).waitFor({ timeout: 15000 });
      const after = await api('/api/settings/credentials');
      const row = after.json.credentials.find((c) => c.credential === REMOVE);
      expect(row && row.store_present === false, `API still reports a stored ${REMOVE}`);
      const storeRow = (await page.getByTestId(`credential-source-${REMOVE}-store`).getAttribute('data-state'));
      expect(storeRow === 'not_set', `store row state "${storeRow}" after removal`);
      return `effective source now ${row.effective_source} (${row.resolution})`;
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
