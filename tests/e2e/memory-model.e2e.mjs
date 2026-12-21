// SPDX-License-Identifier: Apache-2.0
//
// Memory settings model on a served build, in a real browser (Playwright Chromium).
//
//   node tests/e2e/memory-model.e2e.mjs                       # against BASE_URL (default http://127.0.0.1:8000)
//
// Exit 0 = every step passed; exit 1 = a step failed (named); exit 2 = setup failed.
// The run MUTATES the served memory settings (OS reserve and, when the host limit is unknown, the entered host
// ceiling) and RESTORES the originals it read at the start, including on failure (check RESTORE).
//
// Observables: (a) host ceiling detected read-only + Override, or entered; OS reserve editable with its
// default; allocation bounded to ceiling - reserve; app minimum shown as read-only text, provisional while default;
// (b) derived rows as a table with headings + an info chip each; (c) Max cells with a dynamic ceiling, out-of-band
// values refused inline; (d) values persist across navigation and a reload; restart-bound rows say so.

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
const put = (p, body) => api(p, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const fmt = (n) => Number(n).toLocaleString('en-US');

// ── originals (restored in `finally`) ─────────────────────────────────────────────────────────────────────────
const memory0 = await api('/api/settings/memory');
if (memory0.status !== 200) { console.log(`SETUP FAILED: GET memory ${memory0.status} at ${BASE}`); process.exit(2); }
const m0 = memory0.json;
for (const key of ['host_ceiling_source', 'os_reserve_gb', 'app_min_gb', 'allocation_max_gb', 'memory_headroom']) {
  if (!(key in m0)) { console.log(`SETUP FAILED: GET memory lacks ${key} (served backend predates the memory settings?)`); process.exit(2); }
}
console.log(`BASE ${BASE}; memory original: ${m0.memory_budget_gb} GB / ${m0.max_cells_native} cells; host ${m0.host_ceiling_source} ${m0.host_ceiling_gb}; reserve ${m0.os_reserve_gb} (${m0.os_reserve_source}); app min ${m0.app_min_gb} (${m0.app_min_source}); headroom ${m0.memory_headroom}`);

const NEW_RESERVE = Math.round((m0.os_reserve_default_gb + 0.5) * 10) / 10;
const NEW_APP_MIN = 2.5;
const ENTERED_HOST = 12;

const browser = await chromium.launch({ headless: HEADLESS });
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });

const gotoSettings = async () => {
  await page.getByRole('link', { name: /settings/i }).click();
  await page.waitForSelector('[data-testid="memory-allocation"]', { timeout: 30000 });
  await page.waitForTimeout(400);
};
const gotoLists = async () => {
  await page.getByRole('link', { name: /^lists$/i }).click();
  await page.waitForSelector('table', { timeout: 30000 });
  await page.waitForTimeout(300);
};
const id = (name) => page.locator(`[data-testid="${name}"]`);
const value = async (name) => id(name).inputValue();
const blocking = () => page.locator('[data-testid="memory-blocking"]');
const applyDisabled = () => id('memory-apply').isDisabled();

try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await gotoSettings();

  await step('the host ceiling row matches the payload: detected -> read-only + Override; unknown -> empty editable field', async () => {
    const host = id('memory-host-limit');
    if (m0.host_ceiling_source === 'detected' || m0.host_ceiling_source === 'override') {
      expect(await id('memory-host-override').count() === 1, 'no Override button on a detected host');
      if (m0.host_ceiling_source === 'detected') {
        expect(await host.getAttribute('readonly') !== null, 'a detected limit must render read-only');
        expect(Number(await host.inputValue()) === Number(m0.host_ceiling_gb), `field ${await host.inputValue()} != ${m0.host_ceiling_gb}`);
      }
      return `${m0.host_ceiling_source}: ${await host.inputValue()} GB, ${await id('memory-host-detected').textContent()}`;
    }
    expect(await host.getAttribute('readonly') === null, 'an unknown limit must be editable');
    expect((await host.inputValue()) === (m0.host_limit_override_gb == null ? '' : String(m0.host_limit_override_gb)), 'unexpected host field value');
    expect(await id('memory-host-not-detected').count() === 1, 'the not-detected note is missing');
    return `unknown: field '${await host.inputValue()}'`;
  });

  await step('OS reserve is editable and seeded from the payload; the app minimum is READ-ONLY text before the allocation field, provisional while default', async () => {
    expect(Number(await value('memory-os-reserve')) === Number(m0.os_reserve_gb), `reserve field ${await value('memory-os-reserve')}`);
    // no input for the minimum; read-only text names the payload's value; it precedes the allocation field
    expect(await id('memory-app-min').count() === 0, 'the app minimum must not be an input any more');
    const roText = await id('memory-app-min-value').textContent();
    expect(roText.includes(String(m0.app_min_gb)), `read-only minimum text lacks ${m0.app_min_gb}: ${roText}`);
    const before = await page.evaluate(() => {
      const ro = document.querySelector('[data-testid="memory-app-min-readonly"]');
      const alloc = document.querySelector('[data-testid="memory-field-allocation"]');
      return ro && alloc ? Boolean(ro.compareDocumentPosition(alloc) & Node.DOCUMENT_POSITION_FOLLOWING) : null;
    });
    expect(before === true, `the read-only minimum must precede the allocation field (got ${before})`);
    const prov = await id('memory-app-min-provisional').count();
    expect((prov === 1) === Boolean(m0.app_min_provisional), `provisional badge ${prov} vs payload ${m0.app_min_provisional}`);
    const allowed = await id('memory-allocation-allowed').textContent();
    if (m0.allocation_max_gb != null) expect(allowed.includes(fmt(m0.allocation_max_gb)), `allowed text lacks ${m0.allocation_max_gb}: ${allowed}`);
    // layout: for both editable fields the chip precedes the parenthetical, and both precede the input
    for (const f of ['os-reserve', 'allocation']) {
      const ok = await page.evaluate((name) => {
        const field = document.querySelector(`[data-testid="memory-field-${name}"]`);
        if (!field) return 'no field';
        const chip = field.querySelector('.settings-chip'); const paren = field.querySelector('small.settings-memory-parenthetical'); const input = field.querySelector('input');
        if (!chip || !paren || !input) return `missing ${!chip ? 'chip ' : ''}${!paren ? 'paren ' : ''}${!input ? 'input' : ''}`;
        const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        return before(chip, paren) && before(paren, input) ? 'ok' : 'order wrong';
      }, f);
      expect(ok === 'ok', `${f}: chip -> parenthetical -> input order (${ok})`);
    }
    expect((await page.locator('.settings-memory').textContent()).includes('Host memory limit unknown') === false, 'the "Host memory limit unknown." line must be gone');
    return `reserve ${m0.os_reserve_gb}, app min ${m0.app_min_gb} (${m0.app_min_source}) provisional=${m0.app_min_provisional}; ${allowed}`;
  });

  await step('the derived rows are a table with four headings, the payload numbers, and the RESTART-BOUND badge', async () => {
    const table = id('memory-shares-table');
    const heads = await table.locator('thead th').allTextContents();
    expect(heads.length === 4, `expected 4 column headings, got ${heads.length}`);
    const text = await table.textContent();
    expect(text.includes(fmt(m0.affordable)), `table lacks affordable ${fmt(m0.affordable)}`);
    expect(text.includes(fmt(m0.render_bound)), `table lacks render_bound ${fmt(m0.render_bound)}`);
    expect(await table.locator('input').count() === 0, 'the shares table must contain no input');
    expect(await id('memory-restart-bound').count() === 1, 'no restart-bound badge');
    return `${heads.map((h) => h.replace(/\?$/, '').trim()).join(' | ')}; ${fmt(m0.affordable)} / ${fmt(m0.render_bound)}`;
  });

  await step('the Cells info chip opens a note carrying the formula with the live bytes and cells', async () => {
    await id('memory-chip-cells').click();
    const panel = id('memory-chip-panel-cells');
    await panel.waitFor({ timeout: 5000 });
    const text = await panel.textContent();
    expect(text.includes(fmt(m0.analysis_budget_bytes)) && text.includes(fmt(m0.affordable)), `panel lacks the analysis numbers: ${text}`);
    expect(text.includes('194.2'), 'panel lacks the render bytes-per-cell');
    expect(await id('memory-chip-cells').getAttribute('aria-expanded') === 'true', 'aria-expanded not true');
    await id('memory-chip-cells').click();
    return text.slice(0, 120);
  });

  await step('Max cells shows the band floor..headroom; a value above the headroom is refused inline with Apply disabled; back in band it clears', async () => {
    const allowed = await id('memory-max-cells-allowed').textContent();
    expect(allowed.includes(fmt(m0.max_cells_native_min)) && allowed.includes(fmt(m0.memory_headroom)), `band text: ${allowed}`);
    await id('memory-max-cells').fill(String(m0.memory_headroom + 1));
    await page.waitForTimeout(200);
    expect(await blocking().count() >= 1, 'no inline refusal above the headroom');
    expect((await blocking().first().textContent()).includes(fmt(m0.memory_headroom)), 'the refusal does not name the headroom');
    expect(await applyDisabled(), 'Apply must be disabled while a refusal stands');
    await id('memory-max-cells').fill(String(m0.max_cells_native_min - 1));
    await page.waitForTimeout(200);
    expect((await blocking().first().textContent()).includes('grid_max_cells'), 'the sub-floor refusal does not name analysis.grid_max_cells');
    await id('memory-max-cells').fill(String(m0.max_cells_native));
    await page.waitForTimeout(200);
    expect(await blocking().count() === 0, 'refusal did not clear');
    return allowed;
  });

  await step('an allocation above ceiling minus reserve is refused inline (entering a host ceiling first when none is known)', async () => {
    if (m0.allocation_max_gb == null) {
      await id('memory-host-limit').fill(String(ENTERED_HOST));
      await page.waitForTimeout(200);
    }
    const allowed = await id('memory-allocation-allowed').textContent();
    const max = m0.allocation_max_gb != null ? Number(m0.allocation_max_gb) : ENTERED_HOST - Number(await value('memory-os-reserve'));
    await id('memory-allocation').fill(String(max + 1));
    await page.waitForTimeout(200);
    expect(await blocking().count() >= 1, `no refusal for ${max + 1} GB (allowed: ${allowed})`);
    expect(await applyDisabled(), 'Apply must be disabled');
    await id('memory-allocation').fill(String(m0.memory_budget_gb));
    if (m0.allocation_max_gb == null) await id('memory-host-limit').fill(m0.host_limit_override_gb == null ? '' : String(m0.host_limit_override_gb));
    await page.waitForTimeout(200);
    expect(await blocking().count() === 0, 'refusal did not clear');
    return `max ${max} GB; ${allowed}`;
  });

  await step('Apply persists the edited OS reserve (PUT 200, GET reflects, source overlay); the app minimum is untouched by the PUT and refused if sent', async () => {
    await id('memory-os-reserve').fill(String(NEW_RESERVE));
    await page.waitForTimeout(200);
    expect(await blocking().count() === 0, `unexpected refusal: ${(await blocking().allTextContents()).join(' | ')}`);
    await id('memory-apply').click();
    await id('memory-applied').waitFor({ timeout: 15000 });
    const got = (await api('/api/settings/memory')).json;
    expect(Number(got.os_reserve_gb) === NEW_RESERVE && got.os_reserve_source === 'overlay', `GET reserve ${got.os_reserve_gb} ${got.os_reserve_source}`);
    expect(Number(got.app_min_gb) === Number(m0.app_min_gb) && got.app_min_source === m0.app_min_source, `app min must be unchanged: ${got.app_min_gb} (${got.app_min_source})`);
    // the retired key is refused by the API, by name
    const r = await put('/api/settings/memory', { app_min_gb: NEW_APP_MIN });
    expect(r.status === 422 && r.text.includes('app_min_gb'), `PUT app_min_gb must be 422 naming the key: ${r.status} ${r.text.slice(0, 160)}`);
    return `reserve ${got.os_reserve_gb} (${got.os_reserve_source}); app min ${got.app_min_gb} (${got.app_min_source}); PUT app_min_gb -> ${r.status}`;
  });

  await step('Lists -> Settings and a full reload: the edited reserve is still shown; the read-only minimum still reads the payload', async () => {
    await gotoLists();
    await gotoSettings();
    expect(Number(await value('memory-os-reserve')) === NEW_RESERVE, `after navigation reserve ${await value('memory-os-reserve')}`);
    expect((await id('memory-app-min-value').textContent()).includes(String(m0.app_min_gb)), 'after navigation the read-only minimum');
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await gotoSettings();
    expect(Number(await value('memory-os-reserve')) === NEW_RESERVE, `after reload reserve ${await value('memory-os-reserve')}`);
    expect((await id('memory-app-min-value').textContent()).includes(String(m0.app_min_gb)), 'after reload the read-only minimum');
    return `${await value('memory-os-reserve')} / ${await id('memory-app-min-value').textContent()}`;
  });

  await step('the server enforces the bound too: a direct PUT above ceiling minus reserve is 422 naming the key', async () => {
    const got = (await api('/api/settings/memory')).json;
    if (got.allocation_max_gb == null) return 'host ceiling unknown on this deployment — the bound has no upper value to test directly (client check C2 covered the entered-ceiling path)';
    const r = await put('/api/settings/memory', { memory_budget_gb: Number(got.allocation_max_gb) + 1 });
    expect(r.status === 422, `expected 422, got ${r.status}: ${r.text.slice(0, 200)}`);
    expect(r.text.includes('memory_budget_gb'), `422 does not name the key: ${r.text.slice(0, 200)}`);
    const r2 = await put('/api/settings/memory', { max_cells_native: got.memory_headroom + 1 });
    expect(r2.status === 422 && r2.text.includes('headroom'), `max cells above headroom: ${r2.status} ${r2.text.slice(0, 200)}`);
    return `${r.status}: ${r.json?.detail ?? r.text.slice(0, 120)}`;
  });
} catch (err) {
  failed = true;
  console.log(`ABORT ${String(err).slice(0, 400)}`);
} finally {
  // app_min_gb is read-only config: never part of a restore (the API refuses it)
  const restore = { memory_budget_gb: m0.memory_budget_gb, max_cells_native: m0.max_cells_native };
  if (m0.os_reserve_source === 'overlay') restore.os_reserve_gb = m0.os_reserve_gb;
  if (m0.host_limit_override_gb != null) restore.host_limit_gb = m0.host_limit_override_gb;
  const r1 = await put('/api/settings/memory', restore);
  // keys this run added that the original did not carry are REMOVED by the API's clear ops (clear_os_reserve
  // beside clear_host_limit), so a default stays a default — never written back as an overlay key
  const fix = {};
  if (m0.os_reserve_source !== 'overlay') fix.clear_os_reserve = true;
  if (m0.host_limit_override_gb == null) fix.clear_host_limit = true;
  const r2 = Object.keys(fix).length ? await put('/api/settings/memory', fix) : { status: 200 };
  const after = (await api('/api/settings/memory')).json;
  console.log(`RESTORE memory -> ${r1.status}/${r2.status}; now ${after.memory_budget_gb} GB / ${after.max_cells_native} cells, reserve ${after.os_reserve_gb} (${after.os_reserve_source}), app min ${after.app_min_gb}, host ${after.host_ceiling_source}`);
  if (r1.status !== 200 || r2.status !== 200) { failed = true; console.log('RESTORE FAILED — the served memory settings may differ from the originals printed above'); }
  // the restore is judged on the SOURCES too: a default reserve / host ceiling must read as it did before the run
  if (after.os_reserve_source !== m0.os_reserve_source || Number(after.os_reserve_gb) !== Number(m0.os_reserve_gb)
      || after.host_ceiling_source !== m0.host_ceiling_source) {
    failed = true;
    console.log(`RESTORE FAILED — reserve ${after.os_reserve_gb} (${after.os_reserve_source}) vs original ${m0.os_reserve_gb} (${m0.os_reserve_source}); host ${after.host_ceiling_source} vs ${m0.host_ceiling_source}`);
  }
  // ...and on the served CARD after a reload: the reserve field states the source it now reads (data-source)
  try {
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await gotoSettings();
    const cardSource = await id('memory-field-os-reserve').getAttribute('data-source');
    console.log(`RESTORE card: the OS reserve field reads source ${cardSource} (original ${m0.os_reserve_source})`);
    if (cardSource !== m0.os_reserve_source) { failed = true; console.log('RESTORE FAILED — the card does not read the original reserve source'); }
  } catch (err) {
    failed = true;
    console.log(`RESTORE FAILED — could not read the card after the restore: ${String(err).slice(0, 200)}`);
  }
  await browser.close();
  console.log(failed ? 'E2E RESULT: FAIL' : 'E2E RESULT: PASS');
  process.exit(failed ? 1 : 0);
}
