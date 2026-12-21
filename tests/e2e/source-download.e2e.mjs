// SPDX-License-Identifier: Apache-2.0
//
// Source kind and requester-pays download on a served build, in a real browser (Playwright Chromium).
//
// Runs against an S3 stand-in (tests/fakes3.py served as the bucket `fake-gnw`).
//
//   E2E_DOWNLOAD=1 BASE_URL=http://127.0.0.1:8499 node tests/e2e/source-download.e2e.mjs
//
// The served backend must point `datasets.storage_options.client_kwargs.endpoint_url` at the fake server and have
// `datasets.download_roots` set (the local stand-in config does; the production deploy does not, so WITHOUT
// E2E_DOWNLOAD=1 this suite prints SKIP and exits 0, so a deploy smoke stays green and honest about coverage).
//
// Exit 0 = every step passed (or SKIP); exit 1 = a step failed; exit 2 = setup failed.
// The run MUTATES the served source of E2E_SOURCE_KEY (default sbtn_area) and RESTORES it in `finally`.

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
if (process.env.E2E_DOWNLOAD !== '1') {
  console.log('SKIP source-download: E2E_DOWNLOAD is not set (this suite needs the fake S3 stand-in; see tests/e2e/README.md)');
  console.log('E2E RESULT: PASS');
  process.exit(0);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const CFG_KEY = process.env.E2E_SOURCE_KEY || 'sbtn_area';
const BUCKET_URI = process.env.E2E_FAKE_BUCKET_URI || 's3://fake-gnw/store.zarr';
const DEST_ROOT = process.env.E2E_DOWNLOAD_ROOT || '';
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
const put = (p, body) => api(p, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const sources0 = await api('/api/settings/sources');
if (sources0.status !== 200) { console.log(`SETUP FAILED: GET sources ${sources0.status} at ${BASE}`); process.exit(2); }
const source0 = sources0.json.sources.find((s) => s.cfg_key === CFG_KEY);
if (!source0) { console.log(`SETUP FAILED: no source ${CFG_KEY}`); process.exit(2); }
const roots = await api('/api/settings/fs/list');
if (roots.status !== 200 || roots.json.roots.length === 0) { console.log(`SETUP FAILED: no download roots on the served backend (${roots.status})`); process.exit(2); }
const destRoot = DEST_ROOT || roots.json.roots[0];
console.log(`BASE ${BASE}; ${CFG_KEY} original: ${source0.source_kind} ${source0.location}; roots ${roots.json.roots.join(',')}; bucket ${BUCKET_URI}`);

const browser = await chromium.launch({ headless: HEADLESS });
const page = await browser.newPage({ viewport: { width: 1400, height: 1100 } });

const gotoSettings = async () => {
  await page.getByRole('link', { name: /settings/i }).click();
  await page.waitForSelector('[data-testid="source-cards"] article', { timeout: 30000 });
  await page.waitForTimeout(400);
};
const openAdvanced = async () => {
  const toggle = id('sources-advanced-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await id('sources-advanced-body').waitFor({ timeout: 10000 });
};
const card = () => id(`advanced-row-${CFG_KEY}`);
const id = (name) => page.locator(`[data-testid="${name}"]`);
const stepIs = (want) => page.waitForFunction(({ k, want: w }) => document.querySelector(`[data-testid="wizard-${k}"]`)?.getAttribute('data-step') === w, { k: CFG_KEY, want }, { timeout: 30000 });
const next = async () => {
  await page.waitForFunction((k) => document.querySelector(`[data-testid="wizard-next-${k}"]`)?.disabled === false, CFG_KEY, { timeout: 30000 });
  await id(`wizard-next-${CFG_KEY}`).click();
};

try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await gotoSettings();

  await step('K1 the Advanced source kind offers Local path and S3 bucket only (no https); S3 shows the bucket + prefix field', async () => {
    await openAdvanced();
    const select = id(`source-kind-${CFG_KEY}`);
    const values = await select.locator('option').evaluateAll((os) => os.map((o) => o.value));
    expect(!values.includes('https') || source0.source_kind === 'https', `https offered: ${values}`);
    await select.selectOption('s3');
    await page.waitForTimeout(200);
    expect(await id(`source-bucket-helper-${CFG_KEY}`).count() === 1, 'no bucket helper on the S3 row');
    await id(`source-location-${CFG_KEY}`).fill(BUCKET_URI);
    return `options ${values.join('/')}; bucket field filled`;
  });

  await step('K2 Save source (bucket, no credential) persists the S3 source; the card reads WRI online', async () => {
    const save = card().locator('button', { hasText: /^save source$/i });
    expect(!(await save.isDisabled()), 'Save must be enabled for a bucket without a credential');
    await save.click();
    await card().locator(`[data-testid="source-saved-${CFG_KEY}"]`).waitFor({ timeout: 30000 });
    const after = (await api('/api/settings/sources')).json.sources.find((s) => s.cfg_key === CFG_KEY);
    expect(after.source_kind === 's3' && after.location === BUCKET_URI, `GET after save: ${JSON.stringify(after)}`);
    await page.waitForFunction((k) => /WRI online/.test(document.querySelector(`[data-testid="source-using-${k}"]`)?.textContent || ''), CFG_KEY, { timeout: 10000 });
    return `${after.source_kind} ${after.location}`;
  });

  let sizeBytes = null;
  await step('wizard: the size is not known until Check size $ (the billed listing) is pressed', async () => {
    await id(`source-change-${CFG_KEY}`).click();
    await id(`wizard-path-b-${CFG_KEY}`).check();
    await next();
    for (let i = 0; i < 3; i += 1) {
      const st = await id(`wizard-${CFG_KEY}`).getAttribute('data-step');
      if (st === 'dest') break;
      if (st === 'version') { await id(`wizard-version-latest-${CFG_KEY}`).check(); await next(); continue; }
      throw new Error(`unexpected step ${st} (a working shared credential is required on the stand-in)`);
    }
    await stepIs('dest');
    const before = (await id(`download-preflight-${CFG_KEY}`).textContent()) || '';
    expect(/not known|unknown/i.test(before), `size before the press: ${before}`);
    await id(`size-check-${CFG_KEY}`).click();
    await page.waitForFunction((k) => /Needs about/i.test(document.querySelector(`[data-testid="download-preflight-${k}"]`)?.textContent || ''), CFG_KEY, { timeout: 30000 });
    const viaApi = (await api(`/api/settings/sources/${CFG_KEY}/size?listing=1`)).json;
    sizeBytes = viaApi.bytes;
    expect(viaApi.method === 'listing' && viaApi.billed === true && viaApi.bytes > 0, `API size: ${JSON.stringify(viaApi)}`);
    return `${((await id(`download-preflight-${CFG_KEY}`).textContent()) || '').trim().slice(0, 90)} (API ${viaApi.bytes} bytes)`;
  });

  await step('a destination outside the roots is refused by name; Next needs a rooted destination; Start needs the cost acknowledgement', async () => {
    expect(await id(`wizard-next-${CFG_KEY}`).isDisabled(), 'Next must begin disabled');
    await id(`download-dest-${CFG_KEY}-input`).fill('/etc');
    await page.waitForFunction((k) => /approved|root/i.test(document.querySelector(`[data-testid="wizard-reason-${k}"]`)?.textContent || ''), CFG_KEY, { timeout: 10000 });
    expect(await id(`wizard-next-${CFG_KEY}`).isDisabled(), 'Next must stay disabled with a refused destination');
    // Browse -> the approved root -> Use this folder
    await id(`download-dest-${CFG_KEY}-browse`).click();
    await id(`download-dest-${CFG_KEY}-entry`).first().waitFor({ timeout: 10000 });
    await id(`download-dest-${CFG_KEY}-entry`).first().click();
    await id(`download-dest-${CFG_KEY}-use`).waitFor({ timeout: 10000 });
    await id(`download-dest-${CFG_KEY}-use`).click();
    const dest = await id(`download-dest-${CFG_KEY}-input`).inputValue();
    await next();
    await stepIs('confirmB');
    expect(await id(`download-start-${CFG_KEY}`).isDisabled(), 'Start must wait for the cost acknowledgement');
    await id(`download-ack-${CFG_KEY}`).check();
    await page.waitForFunction((k) => document.querySelector(`[data-testid="download-start-${k}"]`)?.disabled === false, CFG_KEY, { timeout: 10000 });
    return `dest ${dest}`;
  });

  let jobId = null;
  await step('Start queues the job; the card strip shows it; Pause -> "Download incomplete" (paused) with Resume; analyses still read S3', async () => {
    await id(`download-start-${CFG_KEY}`).click();
    await id(`wizard-${CFG_KEY}`).waitFor({ state: 'detached', timeout: 20000 });
    const latest = (await api(`/api/settings/sources/${CFG_KEY}/download`)).json;
    jobId = latest.job_id;
    expect(['queued', 'running', 'done'].includes(latest.state), `state after start: ${latest.state}`);
    if (latest.state !== 'done') {
      const pauseBtn = id(`download-pause-${CFG_KEY}`);
      if (await pauseBtn.count()) await pauseBtn.click();
      else await api(`/api/settings/sources/${CFG_KEY}/download/${jobId}/pause`, { method: 'POST' });
      await page.waitForFunction((k) => ['paused', 'done'].includes(document.querySelector(`[data-testid="download-job-${k}"]`)?.getAttribute('data-state') || '')
        || /copy on this computer/.test(document.querySelector(`[data-testid="source-using-${k}"]`)?.textContent || ''), CFG_KEY, { timeout: 60000 });
    }
    const state = await id(`download-job-${CFG_KEY}`).getAttribute('data-state').catch(() => null);
    if (state === 'paused') {
      expect(await id(`download-incomplete-${CFG_KEY}`).count() === 1, 'no "Download incomplete" row');
      expect(await id(`download-resume-${CFG_KEY}`).count() === 1, 'no Resume button');
      const src = (await api('/api/settings/sources')).json.sources.find((s) => s.cfg_key === CFG_KEY);
      expect(src.source_kind === 's3', `the source switched before completion: ${src.source_kind}`);
      return `paused at ${(await id(`download-incomplete-${CFG_KEY}`).textContent()).trim().slice(0, 100)}`;
    }
    return `the store finished before a pause could land (state ${state}); the interrupted path is covered by pytest`;
  });

  await step('Resume (elective) completes the copy; the card reads a copy on this computer and the source is local', async () => {
    if ((await id(`download-resume-${CFG_KEY}`).count()) > 0) await id(`download-resume-${CFG_KEY}`).click();
    await page.waitForFunction((k) => /copy on this computer/.test(document.querySelector(`[data-testid="source-using-${k}"]`)?.textContent || ''), CFG_KEY, { timeout: 120000 });
    const src = (await api('/api/settings/sources')).json.sources.find((s) => s.cfg_key === CFG_KEY);
    expect(src.source_kind === 'local' && src.local_copy && src.local_copy.files_total > 0, `source after completion: ${JSON.stringify(src)}`);
    await openAdvanced();
    const kind = await id(`source-kind-${CFG_KEY}`).inputValue();
    expect(kind === 'local', `Advanced kind after completion: ${kind}`);
    const job = (await api(`/api/settings/sources/${CFG_KEY}/download`)).json;
    expect(job.bytes_done === job.bytes_total && (sizeBytes == null || job.bytes_total === sizeBytes), `bytes ${job.bytes_done}/${job.bytes_total} vs size ${sizeBytes}`);
    return `local ${src.location}; ${job.files_done} files, ${job.bytes_total} bytes`;
  });
  await step('U1 Check for updates $ (header) reads the copied dataset as Up to date; Update all has nothing to do; nothing downloads by itself', async () => {
    await id('check-updates').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="check-updates-note"]'), null, { timeout: 60000 });
    await page.waitForFunction((k) => document.querySelector(`[data-testid="source-status-word-${k}"]`)?.getAttribute('data-status') === 'up_to_date', CFG_KEY, { timeout: 30000 });
    const plan = (await api('/api/settings/sources/update-plan')).json;
    const item = (plan.datasets || []).find((d) => d.cfg_key === CFG_KEY);
    expect(item && item.reason === 'up_to_date', `plan for ${CFG_KEY}: ${JSON.stringify(item)}`);
    const latest = (await api(`/api/settings/sources/${CFG_KEY}/download`)).json;
    expect(latest.state === 'done', 'a check must not start a download');
    return ((await id('check-updates-note').textContent()) || '').trim().slice(0, 120);
  });
} catch (err) {
  failed = true;
  console.log(`ABORT ${String(err).slice(0, 400)}`);
} finally {
  const body = { source_kind: source0.source_kind, location: source0.location };
  if (source0.requester_pays != null) body.requester_pays = source0.requester_pays;
  const r = await put(`/api/settings/sources/${CFG_KEY}`, body);
  console.log(`RESTORE source -> ${r.status} (${source0.source_kind} ${source0.location}); the copied files stay under ${destRoot}`);
  if (r.status !== 200) { failed = true; console.log('RESTORE FAILED'); }
  await browser.close();
  console.log(failed ? 'E2E RESULT: FAIL' : 'E2E RESULT: PASS');
  process.exit(failed ? 1 : 0);
}
