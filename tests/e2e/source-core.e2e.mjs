// SPDX-License-Identifier: Apache-2.0
//
// The dataset source core on a SERVED build, in a real browser (Playwright Chromium).
//
//   node tests/e2e/source-core.e2e.mjs                     # BASE_URL (default http://127.0.0.1:8000): FREE steps only
//   E2E_STANDIN=1 E2E_FAKE_ROOT=<bucket dir> BASE_URL=http://127.0.0.1:8499 node tests/e2e/source-core.e2e.mjs
//   E2E_REAL_AWS=1        adds Check credentials against real AWS STS (free; the served credential chain + a bogus key)
//   E2E_REAL_MANIFEST=1   adds ONE real billed GET of the WRI manifest (Use manifest path; nothing is saved)
//
// Default steps make NO request to any bucket and save nothing (the deploy smoke runs them):
//   F1 every card carries exactly one of the six L4 states (hidden sentence) and the honest status word for it
//   F2 Local -> S3 -> Local carries nothing: the S3 field never holds the local path; switching sends no request
//   F3 an empty S3 location names the field; no probe is sent; "The connection test could not be run." appears nowhere
//   F4 the requester-pays disclosure and both cost markers appear once per page
// E2E_STANDIN (a stand-in whose datasets + STS point at `python -m tests.fakes3`, bucket gnw-monitoring-data, keys
// configured by FAKES3_KEYS): Check credentials good / bad key, Use manifest path, and the currency states CURRENT,
// MOVED, CHECK FAILED and — over a local copy downloaded from the fake — STALE, then MOVED before STALE.
// Exit 0 = every step passed; 1 = a step failed (named); 2 = setup failed.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { awsAccessKeyId } from '../../web/src/test/fakeKeys.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
// The raw per-dataset rows live in the ONE Advanced drawer; each is addressed by its own test id
const CFG_KEY = process.env.E2E_SOURCE_KEY || 'pixel_area';
const STANDIN = process.env.E2E_STANDIN === '1';
const FAKE_ROOT = process.env.E2E_FAKE_ROOT || '';
const REAL_AWS = process.env.E2E_REAL_AWS === '1';
const REAL_MANIFEST = process.env.E2E_REAL_MANIFEST === '1';
const GOOD_ID = process.env.E2E_GOOD_KEY_ID || awsAccessKeyId('n2-good');
const BAD_ID = process.env.E2E_BAD_KEY_ID || awsAccessKeyId('n2-bad');
const STATES = ['current', 'stale', 'moved', 'not_checked', 'unknown_origin', 'check_failed', 'no_manifest_match', 'scan_pending'];
const MUTE = 'The connection test could not be run.';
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
const post = (p, body) => api(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const put = (p, body) => api(p, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const sourceOf = async (key) => (await api('/api/settings/sources')).json.sources.find((s) => s.cfg_key === key);

const sources0 = await api('/api/settings/sources');
if (sources0.status !== 200 || !Array.isArray(sources0.json?.sources)) {
  console.log(`SETUP FAILED: GET /api/settings/sources -> ${sources0.status} at ${BASE}`);
  process.exit(2);
}
const original = sources0.json.sources.find((s) => s.cfg_key === CFG_KEY);
if (!original) { console.log(`SETUP FAILED: no source ${CFG_KEY}`); process.exit(2); }
console.log(`BASE ${BASE}; mode ${STANDIN ? 'STAND-IN (fake S3 + fake STS)' : 'SERVED'}${REAL_AWS ? ' +REAL_AWS' : ''}${REAL_MANIFEST ? ' +REAL_MANIFEST' : ''}; ` +
  sources0.json.sources.map((s) => `${s.cfg_key}=${s.source_kind}/${s.upstream?.state ?? 'none'}`).join(' '));

const browser = await chromium.launch({ headless: HEADLESS });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const net = [];
let lastProbe = null; // the last probe body's non-secret fields, for a failure message
page.on('request', (r) => {
  const u = r.url();
  if (!u.includes('/api/settings')) return;
  net.push(`${r.method()} ${u.replace(BASE, '')}`);
  if (u.includes('/probe')) {
    try { const b = JSON.parse(r.postData() || '{}'); lastProbe = { kind: b.source_kind, location: b.location, username: b.username, secretTyped: Boolean(b.secret) }; } catch { /* none */ }
  }
});
const id = (name) => page.locator(`[data-testid="${name}"]`);
const card = () => id(`advanced-row-${CFG_KEY}`);
const kindSelect = () => id(`source-kind-${CFG_KEY}`);
const gotoSettings = async () => {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: /settings/i }).click();
  await page.waitForSelector('[data-testid="source-cards"] article', { timeout: 30000 });
  await page.waitForTimeout(500);
  const toggle = id('sources-advanced-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await id('sources-advanced-body').waitFor({ timeout: 10000 });
};
const currency = async (key = CFG_KEY) => {
  const line = id(`source-currency-${key}`);
  return { state: await line.getAttribute('data-state'), text: ((await line.textContent()) || '').trim() };
};
// one press = the manifest read, then the cards' re-read (GET /api/settings/sources): wait until BOTH have FINISHED,
// in that order, never a fixed delay. The per-card "Check upstream $" is the header's "Check for updates $".
const finished = [];
page.on('requestfinished', (r) => { const u = r.url(); if (u.includes('/api/settings')) finished.push(`${r.method()} ${u.replace(BASE, '')}`); });
const pressCheckUpstream = async () => {
  const n0 = finished.length;
  const want = 'POST /api/settings/upstream/manifest';
  await id('check-updates').click();
  const deadline = Date.now() + 60000;
  for (;;) {
    const after = finished.slice(n0);
    const i = after.findIndex((x) => x.startsWith(want));
    if (i >= 0 && after.slice(i + 1).includes('GET /api/settings/sources')) break;
    if (Date.now() > deadline) throw new Error(`Check upstream did not complete: ${after.join(' ; ') || 'no request finished'}`);
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(300);
};

const restore = [];
try {
  await gotoSettings();

  await step('every card shows a status line in exactly one of the six status states — the state the API carries', async () => {
    const out = [];
    const carried = sources0.json.sources.filter((s) => s.upstream);
    expect(carried.length === sources0.json.sources.length, `${sources0.json.sources.length - carried.length} card(s) carry no upstream state in the API`);
    for (const s of carried) {
      const { state, text } = await currency(s.cfg_key);
      expect(STATES.includes(state), `${s.cfg_key}: state ${state} is not an L4 state`);
      expect(state === s.upstream.state, `${s.cfg_key}: page ${state} != API ${s.upstream.state}`);
      expect(text.length > 10, `${s.cfg_key}: empty currency line`);
      if (state === 'check_failed') expect(!/CURRENT|up to date as of/i.test(text.replace(/NOT KNOWN to be up to date/i, '')), `${s.cfg_key}: CHECK FAILED reads as current: ${text}`);
      // The status word is honest and never upgraded (only CURRENT reads "Up to date")
      const word = await id(`source-status-word-${s.cfg_key}`).getAttribute('data-status');
      const want = state === 'current' ? 'up_to_date' : state === 'stale' || state === 'moved' ? 'newer' : 'not_checked';
      expect(word === want, `${s.cfg_key}: status word ${word} for state ${state} (want ${want})`);
      const using = ((await id(`source-using-${s.cfg_key}`).textContent()) || '').trim();
      expect(using.length > 5, `${s.cfg_key}: empty Using line`);
      out.push(`${s.cfg_key}=${state}/${word}`);
    }
    return out.join(', ');
  });

  await step('Local -> S3 -> Local carries nothing; the S3 field is the manifest location or empty; switching sends nothing', async () => {
    const select = kindSelect();
    const kind0 = await select.inputValue();
    const n0 = net.filter((x) => !x.startsWith('GET')).length;
    if (kind0 !== 'local') await select.selectOption('local');
    const localValue = await id(`source-folder-${CFG_KEY}-input`).inputValue();
    await select.selectOption('s3');
    const s3Value = await id(`source-location-${CFG_KEY}`).inputValue();
    const api0 = await sourceOf(CFG_KEY);
    const expected = original.source_kind === 's3' ? original.location : (api0.manifest_location || '');
    expect(!localValue || s3Value !== localValue, `the S3 field carries the local path ${localValue}`);
    expect(s3Value === expected, `S3 field "${s3Value}" != expected "${expected}"`);
    await select.selectOption('local');
    const back = await id(`source-folder-${CFG_KEY}-input`).inputValue();
    expect(back === localValue, `local path changed: "${back}" != "${localValue}"`);
    await select.selectOption(kind0);
    const writes = net.filter((x) => !x.startsWith('GET')).length - n0;
    expect(writes === 0, `${writes} non-GET settings request(s) during kind switches`);
    return `local "${localValue}" -> s3 "${s3Value}" -> local "${back}"`;
  });

  await step('an empty S3 location names the field; no probe is sent; the mute line appears in no source card', async () => {
    const select = kindSelect();
    const kind0 = await select.inputValue();
    await select.selectOption('s3');
    await id(`source-location-${CFG_KEY}`).fill('');
    const n0 = net.filter((x) => x.includes('/probe')).length;
    await card().getByRole('button', { name: /^test connection$/i }).click();
    const err = ((await id(`probe-error-${CFG_KEY}`).textContent()) || '').trim();
    expect(/S3 location/i.test(err) && /manifest/i.test(err), `the message does not name the field: ${err}`);
    expect(net.filter((x) => x.includes('/probe')).length === n0, 'a probe was sent for an empty location');
    const all = await page.locator('.settings-sources').textContent();
    expect(!all.includes(MUTE), 'the mute line is rendered');
    await gotoSettings(); // the Settings view is in-app navigation, not a reloadable route
    if (kind0 !== (await kindSelect().inputValue())) await kindSelect().selectOption(kind0);
    return err;
  });

  await step('the requester-pays disclosure and both cost markers appear once per page (when a billed control is shown)', async () => {
    await kindSelect().selectOption('s3');
    expect((await id('source-cost-disclosure').count()) === 1, 'disclosure count != 1');
    expect((await id('cost-legend-dollar').count()) === 1 && (await id('cost-legend-per-analysis').count()) === 1, 'a cost marker legend is missing or repeated');
    // The cost bullet
    const n = await page.getByText(/about \$0\.09 per GB to a computer outside AWS, less inside AWS/).count();
    expect(n === 1, `the data-transfer cost line appears ${n} times`);
    await gotoSettings(); // the Settings view is in-app navigation, not a reloadable route
    return 'once';
  });

  if (REAL_AWS) {
    // The per-card key fields are gone; the ONE shared key is checked on the AWS card and, when it works,
    // the wizard skips its credential step (a free STS check on open)
    await step('the served chain credential is valid: the wizard skips the credential step (Step 1 of 2 on path A, free STS)', async () => {
      const listing = await api('/api/settings/credentials');
      const origin = listing.json.credentials.find((c) => c.credential === 'dataset_source_s3')?.origin;
      await id(`source-change-${CFG_KEY}`).click();
      await id(`wizard-path-a-${CFG_KEY}`).check();
      await page.waitForFunction((k) => /1\D+2/.test(document.querySelector(`[data-testid="wizard-step-count-${k}"]`)?.textContent || ''), CFG_KEY, { timeout: 60000 });
      const count = ((await id(`wizard-step-count-${CFG_KEY}`).textContent()) || '').trim();
      await id(`wizard-cancel-${CFG_KEY}`).click();
      await gotoSettings(); // the Settings view is in-app navigation, not a reloadable route
      return `chain origin ${origin}; ${count}`;
    });
    await step('Check credentials with a bogus typed key names the CREDENTIAL cause (AWS card, real AWS STS, free)', async () => {
      const aws = page.getByTestId('credential-card-aws');
      await aws.locator('input[type="text"]').first().fill(awsAccessKeyId('n2-bogus'));
      await aws.locator('input[type="password"]').first().fill('n2-bogus-secret-not-a-key');
      await aws.getByRole('button', { name: /check credentials/i }).click();
      const res = page.getByTestId('credential-check-result-aws');
      await res.waitFor({ timeout: 60000 });
      const outcome = await res.getAttribute('data-outcome');
      expect(outcome === 'credentials', `outcome ${outcome}`);
      const text = ((await res.textContent()) || '').trim();
      await gotoSettings(); // the Settings view is in-app navigation, not a reloadable route
      return text.slice(0, 120);
    });
  }

  if (REAL_MANIFEST) {
    await step('Use manifest path ($, ONE real GET of the WRI manifest) fills the S3 location from the manifest entry; nothing is saved', async () => {
      await kindSelect().selectOption('s3');
      await card().getByRole('checkbox', { name: /requester pays/i }).check();
      const before = net.length;
      await id(`use-manifest-path-${CFG_KEY}`).click();
      await id(`manifest-note-${CFG_KEY}`).waitFor({ timeout: 60000 });
      const note = ((await id(`manifest-note-${CFG_KEY}`).textContent()) || '').trim();
      const value = await id(`source-location-${CFG_KEY}`).inputValue();
      const manifestPosts = net.slice(before).filter((x) => x.startsWith('POST /api/settings/upstream/manifest')).length;
      expect(manifestPosts === 1, `${manifestPosts} manifest reads for one press`);
      expect(value.startsWith('s3://gnw-monitoring-data/zarrs/'), `field "${value}" is not a WRI manifest path (${note})`);
      const after = await sourceOf(CFG_KEY);
      expect(after.source_kind === original.source_kind && after.location === original.location, 'the press saved something');
      expect(after.manifest_location === value, `API manifest_location ${after.manifest_location} != field ${value}`);
      await gotoSettings(); // the Settings view is in-app navigation, not a reloadable route
      if (original.source_kind !== 's3') {
        await kindSelect().selectOption('s3');
        const prefill = await id(`source-location-${CFG_KEY}`).inputValue();
        expect(prefill === value, `after reload the S3 prefill is "${prefill}", not the manifest location`);
      }
      return `${value} (${note.slice(0, 80)})`;
    });
  }

  if (STANDIN) {
    expect(FAKE_ROOT && fs.existsSync(path.join(FAKE_ROOT, 'post2020-manifest.json')), 'E2E_FAKE_ROOT has no post2020-manifest.json');
    const manifestPath = path.join(FAKE_ROOT, 'post2020-manifest.json');
    const manifest0 = fs.readFileSync(manifestPath, 'utf-8');
    restore.push(() => fs.writeFileSync(manifestPath, manifest0));
    const entry0 = JSON.parse(manifest0).zarrs.find((z) => z.name === 'pixel_area_zarr');
    const editEntry = (patch) => {
      const m = JSON.parse(manifest0);
      for (const z of m.zarrs) if (z.name === 'pixel_area_zarr') Object.assign(z, patch);
      fs.writeFileSync(manifestPath, JSON.stringify(m));
    };
    restore.push(async () => put(`/api/settings/sources/${CFG_KEY}`, { source_kind: original.source_kind, location: original.location, requester_pays: original.requester_pays ?? undefined }));
    // the stand-in's own scratch store holds the shared (fake) credential the chain-based checks below resolve
    const seeded = await put(`/api/settings/sources/${CFG_KEY}`, { source_kind: 's3', location: entry0.location, requester_pays: true, username: GOOD_ID, secret: 'standin-secret' });
    expect(seeded.status === 200, `seeding the stand-in credential: ${seeded.status}`);
    await put(`/api/settings/sources/${CFG_KEY}`, { source_kind: original.source_kind, location: original.location });
    await gotoSettings();

    await step('S1 Check credentials (AWS card): a good key names the principal + account last 4; a bad key names the credential cause', async () => {
      const aws = page.getByTestId('credential-card-aws');
      const keyField = aws.locator('input[type="text"]').first();
      await keyField.fill(GOOD_ID);
      await aws.locator('input[type="password"]').first().fill('standin-secret');
      await aws.getByRole('button', { name: /check credentials/i }).click();
      await page.waitForFunction(() => document.querySelector('[data-testid="credential-check-result-aws"]')?.getAttribute('data-outcome'), null, { timeout: 30000 });
      const ok = ((await page.getByTestId('credential-check-result-aws').textContent()) || '').trim();
      expect(/4821/.test(ok) && /user\//.test(ok), `good key: ${ok}`);
      await keyField.fill(BAD_ID);
      await aws.getByRole('button', { name: /check credentials/i }).click();
      await page.waitForFunction(() => document.querySelector('[data-testid="credential-check-result-aws"]')?.getAttribute('data-outcome') === 'credentials', null, { timeout: 30000 });
      const bad = ((await page.getByTestId('credential-check-result-aws').textContent()) || '').trim();
      await gotoSettings();
      return `${ok} | ${bad.slice(0, 90)}`;
    });

    await step('S2 Use manifest path fills the location; Test connection with the shared key reads OK with the URI + region; save at the manifest path -> CURRENT', async () => {
      await kindSelect().selectOption('s3');
      await card().getByRole('checkbox', { name: /requester pays/i }).check();
      await id(`use-manifest-path-${CFG_KEY}`).click();
      await page.waitForFunction(({ k, want }) => document.querySelector(`[data-testid="source-location-${k}"]`)?.value === want, { k: CFG_KEY, want: entry0.location }, { timeout: 30000 });
      await card().getByRole('button', { name: /^test connection$/i }).click();
      await page.waitForFunction((k) => document.querySelector(`[data-testid="probe-result-${k}"]`)?.getAttribute('data-outcome'), CFG_KEY, { timeout: 60000 });
      const outcome = await id(`probe-result-${CFG_KEY}`).getAttribute('data-outcome');
      const detail = ((await id(`probe-detail-${CFG_KEY}`).textContent()) || '').trim();
      expect(outcome === 'ok', `shared key outcome ${outcome}; probe body ${JSON.stringify(lastProbe)}`);
      expect(detail.includes(entry0.location) && detail.includes('us-east-1'), `detail: ${detail}`);
      // saved WITH the good pair: the stand-in's own (scratch) store then holds the shared credential the checks use
      const saved = await put(`/api/settings/sources/${CFG_KEY}`, { source_kind: 's3', location: entry0.location, requester_pays: true, username: GOOD_ID, secret: 'standin-secret' });
      expect(saved.status === 200, `save ${saved.status}`);
      await gotoSettings();
      await pressCheckUpstream();
      const cur = await currency();
      expect(cur.state === 'current', `after save at the manifest path: ${cur.state} ${cur.text}`);
      return `${outcome}; ${cur.text.slice(0, 90)}`;
    });

    await step('S3 an S3 card on an OLD path reads MOVED; an unreadable manifest reads CHECK FAILED with its cause, never CURRENT', async () => {
      await put(`/api/settings/sources/${CFG_KEY}`, { source_kind: 's3', location: entry0.location.replace('.v1.zarr', '.v0.zarr'), requester_pays: true });
      await gotoSettings();
      await pressCheckUpstream();
      const moved = await currency();
      expect(moved.state === 'moved' && moved.text.includes(entry0.location), `old path: ${moved.state} ${moved.text}`);
      fs.writeFileSync(manifestPath, '<html>not a manifest</html>');
      await pressCheckUpstream();
      const broken = await currency();
      expect(broken.state === 'check_failed' && !/CURRENT/.test(broken.text) && /manifest/i.test(broken.text), `broken manifest: ${broken.state} ${broken.text}`);
      fs.writeFileSync(manifestPath, manifest0);
      return `${moved.state} -> ${broken.state}: ${broken.text.slice(0, 100)}`;
    });

    const roots = (await api('/api/settings/fs/list')).json?.roots || [];
    if (roots.length) {
      await step('S4 a local copy downloaded from the fake: CURRENT; same path + new hash = STALE; new path AND new hash = MOVED (not STALE)', async () => {
        await put(`/api/settings/sources/${CFG_KEY}`, { source_kind: 's3', location: entry0.location, requester_pays: true });
        await gotoSettings();
        await pressCheckUpstream(); // the snapshot the copy records its entry from
        const dest = path.join(roots[0], `n2-e2e-${Date.now()}`);
        const job = await post(`/api/settings/sources/${CFG_KEY}/download`, { destination: dest, acknowledge_cost: true });
        expect(job.status === 200, `download ${job.status} ${job.text}`);
        const deadline = Date.now() + 120000;
        let latest = null;
        while (Date.now() < deadline) {
          latest = (await api(`/api/settings/sources/${CFG_KEY}/download`)).json;
          if (latest && ['done', 'failed', 'cancelled'].includes(latest.state)) break;
          await new Promise((r) => setTimeout(r, 1000));
        }
        expect(latest?.state === 'done', `download ended ${latest?.state}`);
        await gotoSettings();
        await pressCheckUpstream();
        const c1 = await currency();
        expect(c1.state === 'current', `fresh copy: ${c1.state} ${c1.text}`);
        editEntry({ hash: 'e2e-new-hash', updatetime: '2026-09-30T00:00:00Z' });
        await pressCheckUpstream();
        const c2 = await currency();
        expect(c2.state === 'stale' && /UPDATED UPSTREAM/.test(c2.text), `new hash: ${c2.state} ${c2.text}`);
        editEntry({ hash: 'e2e-new-hash', updatetime: '2026-09-30T00:00:00Z', location: entry0.location.replace('.v1.zarr', '.v2.zarr') });
        await pressCheckUpstream();
        const c3 = await currency();
        expect(c3.state === 'moved', `new path AND new hash: ${c3.state} (MOVED must win over STALE) ${c3.text}`);
        fs.writeFileSync(manifestPath, manifest0);
        return `current -> stale -> moved (${c3.text.slice(0, 80)})`;
      });
    } else {
      console.log('SKIP S4 — the stand-in has no download root (datasets.download_roots)');
    }
  }
} catch (err) {
  failed = true;
  console.log(`FAIL setup/navigation — ${String(err && err.message ? err.message : err).slice(0, 400)}`);
} finally {
  for (const fn of restore.reverse()) {
    try { await fn(); } catch (e) { console.log(`RESTORE error ${String(e).slice(0, 120)}`); }
  }
  if (restore.length) {
    const after = await sourceOf(CFG_KEY);
    console.log(`RESTORE ${CFG_KEY} -> ${after.source_kind} ${after.location}`);
  }
  await browser.close();
}
console.log(`E2E RESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
