// SPDX-License-Identifier: Apache-2.0
//
// Every location of a list is REACHABLE through the results table's pagination, on a SERVED build, in a real browser
// (Playwright Chromium).
//
//   node tests/e2e/results-pagination.e2e.mjs                      # against BASE_URL (default http://127.0.0.1:8000)
//   E2E_LOCATION_NAME=243 node tests/e2e/results-pagination.e2e.mjs
//
// Exit 0 = every step passed; exit 1 = a step failed (named); exit 2 = setup failed. WRITES NOTHING.
//
// Why this suite exists: a scripted probe once reported "50 rows, Next disabled" for a list of several hundred
// locations. The table was fine - the probe had paged to the LAST page, where Next is legitimately disabled, and
// misread its own click timeout. This suite measures the thing itself: the page count the table claims equals
// ceil(rows / page size), walking Next reaches every distinct location the API returns, a named location is on some
// page, and Previous walks back to page 1.

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE_REQUIRED_LOCATIONS, selectFixtureList, gotoListById } from './fixture-list.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
// the list is chosen by PROPERTY (COMPLETE, >= 200 locations, carries 161 and 243), never by name (see fixture-list.mjs)
const MIN_LOCATIONS = Number(process.env.E2E_MIN_LOCATIONS || '200');
const LOCATION_NAME = process.env.E2E_LOCATION_NAME || '243';
const PAGE_SIZE = Number(process.env.E2E_PAGE_SIZE || '50');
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

// ── setup: the list and its rows from the API (the denominator) ──────────────────────────────────────────
let list;
try {
  list = await selectFixtureList(BASE, {
    minLocationCount: MIN_LOCATIONS,
    requiredLocationNames: FIXTURE_REQUIRED_LOCATIONS,
  });
} catch (err) {
  console.log(`SETUP FAILED: ${err.message} at ${BASE}`);
  process.exit(2);
}
const rowsRes = await fetch(`${BASE}/api/lists/${list.list_id}/results/post2020`);
if (rowsRes.status !== 200) { console.log(`SETUP FAILED: GET results/post2020 ${rowsRes.status}`); process.exit(2); }
const post = await rowsRes.json();
const apiRows = post.rows || [];
const apiIds = new Set(apiRows.map((r) => String(r.location_id)));
const apiNames = new Set(apiRows.map((r) => String(r.location_name ?? r.name ?? '')));
const expectedPages = Math.max(1, Math.ceil(apiRows.length / PAGE_SIZE));
console.log(`BASE ${BASE}; list ${list.list_id} (${list.location_count} locations); API rows ${apiRows.length} (total ${post.total}, pending ${post.pending}); page size ${PAGE_SIZE} -> ${expectedPages} page(s)`);

const browser = await chromium.launch({ headless: HEADLESS });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });

const controls = () => page.locator('.pagination-controls').first();
const nextBtn = () => controls().locator('button', { hasText: /^next$/i });
const prevBtn = () => controls().locator('button', { hasText: /^previous$/i });
const pageInfo = async () => (await controls().locator('.pagination-info').textContent()) || '';
const pageNumbers = async () => {
  const m = (await pageInfo()).match(/(\d+)\D+(\d+)/);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : { x: NaN, y: NaN };
};
/** The data rows of the current page as [firstCell, secondCell] (the Number and Location Name columns). */
const dataRows = () => page.locator('tbody tr.data-row').evaluateAll((trs) => trs.map((tr) => {
  const tds = Array.from(tr.querySelectorAll('td')).map((td) => (td.textContent || '').trim());
  return tds.slice(0, 2);
}));

try {
  await gotoListById(page, BASE, list.list_id);
  await page.waitForSelector('tbody tr.data-row', { timeout: 60000 });
  await page.waitForTimeout(500);

  await step('the table claims the page count the API rows imply and starts on page 1 with Next enabled', async () => {
    const { x, y } = await pageNumbers();
    expect(x === 1, `page x=${x}, expected 1 (${await pageInfo()})`);
    expect(y === expectedPages, `page count ${y} != ceil(${apiRows.length}/${PAGE_SIZE})=${expectedPages}`);
    expect(await prevBtn().isDisabled(), 'Previous must be disabled on page 1');
    if (expectedPages > 1) expect(!(await nextBtn().isDisabled()), 'Next must be enabled on page 1 of a multi-page list');
    const rows = await dataRows();
    expect(rows.length === Math.min(PAGE_SIZE, apiRows.length), `page 1 renders ${rows.length} data rows, expected ${Math.min(PAGE_SIZE, apiRows.length)}`);
    return `${await pageInfo()}; ${rows.length} data rows on page 1`;
  });

  let seenIds = new Set();
  let seenNames = new Set();
  let pagesWalked = 0;
  let foundLocation = null;
  await step('walking Next reaches every location the API returns, in exactly the claimed number of pages', async () => {
    for (;;) {
      pagesWalked += 1;
      expect(pagesWalked <= expectedPages, `walked past the claimed page count (${expectedPages})`);
      const rows = await dataRows();
      expect(rows.length > 0, `page ${pagesWalked} rendered no data rows`);
      for (const [num, name] of rows) {
        seenIds.add(num);
        seenNames.add(name);
        if (name === LOCATION_NAME) foundLocation = { page: pagesWalked, number: num };
      }
      if (await nextBtn().isDisabled()) break;
      await nextBtn().click();
      await page.waitForTimeout(300);
    }
    const missingIds = [...apiIds].filter((id) => !seenIds.has(id));
    expect(pagesWalked === expectedPages, `walked ${pagesWalked} pages, table claimed ${expectedPages}`);
    expect(seenIds.size === apiRows.length, `saw ${seenIds.size} distinct Number cells, API has ${apiRows.length} rows`);
    expect(missingIds.length === 0, `location ids never shown on any page: ${missingIds.slice(0, 10).join(',')}${missingIds.length > 10 ? '…' : ''}`);
    return `${pagesWalked} pages, ${seenIds.size} distinct locations, all ${apiRows.length} API ids seen`;
  });

  await step(`the location named ${LOCATION_NAME} is on some page, with its Number`, async () => {
    expect(apiNames.has(LOCATION_NAME), `the API has no row named ${LOCATION_NAME} (this check is configured per list; set E2E_LOCATION_NAME)`);
    expect(foundLocation !== null, `no row named ${LOCATION_NAME} on any of the ${pagesWalked} pages`);
    return `page ${foundLocation.page}, Number ${foundLocation.number}`;
  });

  await step('Previous walks back to page 1 and Next disables only on the last page', async () => {
    let { x } = await pageNumbers();
    expect(x === expectedPages, `after the walk the table is on page ${x}, expected the last page ${expectedPages}`);
    expect(await nextBtn().isDisabled(), 'Next must be disabled on the last page');
    while (x > 1) {
      await prevBtn().click();
      await page.waitForTimeout(200);
      ({ x } = await pageNumbers());
    }
    expect(await prevBtn().isDisabled(), 'Previous must be disabled back on page 1');
    if (expectedPages > 1) expect(!(await nextBtn().isDisabled()), 'Next must be enabled again on page 1');
    return await pageInfo();
  });
} catch (err) {
  failed = true;
  console.log(`ABORT ${String(err).slice(0, 400)}`);
} finally {
  await browser.close();
  console.log(failed ? 'E2E RESULT: FAIL' : 'E2E RESULT: PASS');
  process.exit(failed ? 1 : 0);
}
