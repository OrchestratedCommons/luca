// SPDX-License-Identifier: Apache-2.0
//
// "Test connection" on the three basemap provider cards, on a SERVED build, in a real browser
// (Playwright Chromium).
//
//   node tests/e2e/basemap-test-connection.e2e.mjs            # against BASE_URL (default http://127.0.0.1:8000)
//   BASE_URL=http://host:port node tests/e2e/basemap-test-connection.e2e.mjs
//
// Exit 0 = every step passed; exit 1 = a step failed (the failing step is named); exit 2 = setup failed.
// NOTHING IS WRITTEN by this suite: a probe persists nothing, so there is nothing to restore. It reads
// GET /api/settings/providers before and after each probe and fails if the JSON moved.
//
// For each of planet / google / cdse — type a BOGUS credential into the card, press Test connection,
// observe `Connection failed:` with a reason on [data-testid="provider-probe-result-<provider>"], then observe
// that GET /api/settings/providers is unchanged and Save is still disabled.
//
// "Save is still disabled" alone is vacuous — `providerSaveBlockedByTest` disables Save as soon as a
// value is typed, so it passes whether the probe failed, succeeded or never ran. The step therefore observes
// the FAILED-PROBE consequence specifically: the result element must exist with a non-ok `data-outcome` (a
// never-ran probe fails the wait), and Save must stay blocked by the needs-test reason with the visible
// needs-test line still rendered (a non-ok outcome treated as a pass would enable Save and drop the line).
//
// First, each card EMPTIED — Test connection must test the stored credential (data-scope
// "stored") and name the source it tested, or name what is missing when nothing is stored.
//
// A jsdom-green fix is not a served-build-green fix; this suite checks the served build.

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const HEADLESS = process.env.E2E_HEADED !== '1';
const PROVIDERS = ['planet', 'google', 'cdse'];

// Non-key-shaped synthetic fixtures (never access-key-id or API-key shapes): [credential, username?].
// Deliberately positional, so no `key:`/`secret:` label sits next to a value (the secret
// scanner reads a labelled literal as a credential and this suite must scan clean).
const BOGUS = {
  planet: ['synthetic-planet-key-bogus-e2e', 'synthetic-planet-user-bogus-e2e'],
  google: ['synthetic-google-key-bogus-e2e'],
  cdse: ['synthetic-cdse-instance-bogus-e2e'],
};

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

const providers0 = await api('/api/settings/providers');
if (providers0.status !== 200) {
  console.log(`SETUP FAILED: GET /api/settings/providers -> ${providers0.status} at ${BASE}`);
  process.exit(2);
}
console.log(`BASE ${BASE}; ${providers0.json.providers.length} providers`);

const browser = await chromium.launch({ headless: HEADLESS });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });

const gotoSettings = async () => {
  await page.getByRole('link', { name: /settings/i }).click();
  await page.waitForSelector('[data-testid^="provider-card-"]', { timeout: 30000 });
  await page.waitForTimeout(400);
};

// An EMPTY card tests the STORED credential (the server resolves it through its one chain)
// and names the source it tested; with nothing stored it names what is missing. The expectation is read from the
// providers listing (the same descriptor the probe's origin comes from), so the step holds on any deployment.
const ORIGIN_LABEL = { env: 'Environment', docker_secret: 'Docker secret', credential_manager: 'Credential Manager', store: 'Encrypted store' };
const MISSING_LABEL = { planet: 'API key and Username', google: 'API key', cdse: 'Instance ID' };
const PROBE_OUTCOMES = ['ok', 'unauthorized', 'unreachable', 'timed_out', 'misconfigured', 'not_configured'];

try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await gotoSettings();

  for (const provider of PROVIDERS) {
    await step(`${provider}: an EMPTY card's Test connection tests the stored credential and names its source (or what is missing), and nothing is saved`, async () => {
      const before = await api('/api/settings/providers');
      const listed = before.json.providers.find((p) => p.provider === provider);
      expect(listed, `${provider} is not in the providers listing`);
      const card = page.getByTestId(`provider-card-${provider}`);
      await card.waitFor({ timeout: 30000 });
      // empty the card: the cdse Instance ID is pre-filled with the stored identifier, so it is cleared too
      await (provider === 'cdse' ? card.getByLabel(/instance id/i) : card.getByLabel(/api key/i)).fill('');
      if (provider === 'planet') await card.getByLabel(/username/i).fill('');

      await card.getByRole('button', { name: /^test connection$/i }).click();
      const result = card.getByTestId(`provider-probe-result-${provider}`);
      await result.waitFor({ timeout: 90000 });
      const text = (await result.textContent()) || '';
      const outcome = await result.getAttribute('data-outcome');
      expect((await result.getAttribute('data-scope')) === 'stored', `the empty card must test the STORED credential (data-scope ${await result.getAttribute('data-scope')})`);
      expect(PROBE_OUTCOMES.includes(outcome), `outcome outside the closed set: ${outcome}`);
      expect(!/could not be run/i.test(text), `the empty card still refuses to run: ${text}`);
      const source = listed.credential?.source || 'none';
      if (listed.configured && listed.username_configured && source !== 'none') {
        expect(outcome !== 'not_configured', `a configured credential (${source}) answered not_configured`);
        const origin = card.getByTestId(`provider-probe-origin-${provider}`);
        const originText = (await origin.textContent()) || '';
        expect(originText.includes(ORIGIN_LABEL[source]), `the result must name the tested source ${ORIGIN_LABEL[source]}: "${originText}"`);
      } else {
        expect(outcome === 'not_configured', `nothing stored must answer not_configured, got ${outcome}`);
        expect(text.includes('Nothing to test') && text.includes(MISSING_LABEL[provider]), `the result must name what is missing (${MISSING_LABEL[provider]}): "${text}"`);
      }
      const after = await api('/api/settings/providers');
      expect(after.text === before.text, 'the Test connection wrote to the providers listing');
      return `source ${source} -> outcome=${outcome}: ${text.slice(0, 140)}`;
    });
  }

  // a fresh page for the typed-credential steps below (no result element carried over from the empty-card steps)
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await gotoSettings();

  for (const provider of PROVIDERS) {
    await step(`${provider}: a bogus credential fails the Test connection with a reason, and nothing is saved`, async () => {
      const before = (await api('/api/settings/providers')).text;
      const card = page.getByTestId(`provider-card-${provider}`);
      await card.waitFor({ timeout: 30000 });

      const keyInput = provider === 'cdse'
        ? card.getByLabel(/instance id/i)
        : card.getByLabel(/api key/i);
      await keyInput.fill(BOGUS[provider][0]);
      if (provider === 'planet') {
        await card.getByLabel(/username/i).fill(BOGUS[provider][1]);
      }

      const save = card.getByRole('button', { name: /^save$/i });
      const needsTestLine = card.locator('.settings-save-needs-test');
      expect(await save.isDisabled(), 'Save must be disabled while the typed value is untested');
      expect((await needsTestLine.count()) > 0, 'the needs-test line must be shown before the probe');

      await card.getByRole('button', { name: /^test connection$/i }).click();

      const result = card.getByTestId(`provider-probe-result-${provider}`);
      await result.waitFor({ timeout: 90000 });
      const text = (await result.textContent()) || '';
      const outcome = await result.getAttribute('data-outcome');
      expect(!!outcome && outcome !== 'ok', `a bogus credential must not report ok, got: ${outcome}`);
      expect(/connection failed/i.test(text), `a bogus credential must FAIL, got: ${text}`);
      expect(text.length > 'Connection failed:'.length + 5, 'the failure carries no reason');
      expect(!text.includes(BOGUS[provider][0]), 'the typed credential leaked into the rendered result');

      const after = (await api('/api/settings/providers')).text;
      expect(after === before, 'the Test connection wrote to the providers listing');

      // The failed-probe consequence: the value is still UNTESTED, so Save stays
      // blocked by the needs-test reason and the visible line is still rendered. This
      // discriminates: if the probe never ran, `result.waitFor` above already failed; if a
      // non-ok outcome were treated as a pass, Save would be enabled and the line gone.
      expect(await save.isDisabled(), 'Save must stay disabled after a FAILED test');
      const title = (await save.getAttribute('title')) || '';
      expect(/failed connection/i.test(title), `Save must stay blocked by the needs-test reason, got title: ${title}`);
      expect((await needsTestLine.count()) > 0, 'the needs-test line must remain after a FAILED test');

      return `outcome=${outcome}: ${text.slice(0, 120)}`;
    });
  }
} catch (err) {
  failed = true;
  console.log(`ABORT ${String(err).slice(0, 400)}`);
} finally {
  await browser.close();
  console.log(failed ? 'E2E RESULT: FAIL' : 'E2E RESULT: PASS');
  process.exit(failed ? 1 : 0);
}
