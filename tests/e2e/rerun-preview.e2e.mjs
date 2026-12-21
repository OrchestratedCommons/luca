// SPDX-License-Identifier: Apache-2.0
//
// "Run again with current data" and "Newer data available" on a served build, in real Chromium (Playwright).
//
// Read-only by construction: each dialog is opened, checked and cancelled, and no rerun is ever started (a rerun of a
// list whose alerts are read from WRI online would make real billed S3 reads). Any POST to /rerun seen from the page
// fails the run, and "Run again" is never clicked.
//
//   node tests/e2e/rerun-preview.e2e.mjs        # against BASE_URL (default http://127.0.0.1:8000)
//
// The list is chosen by property through the shared selector (fixture-list.mjs): a complete list with stored
// locations, smallest first, overridable by list ID (`E2E_LIST_ID`), never by name. The UI is reached by list_id /
// row identity.
//
// Observables:
//   R1  the Lists table shows "Newer data available" exactly on the lists whose API row says newer_data_available.
//   R2  for EACH choice — update in place, and copy — in its OWN freshly opened dialog: the title and intro
//       equal the en strings filled from the server preview's name and location_count; the dataset grid has one row
//       per preview dataset row, keyed by dataset; the cost section appears once and states the preview's billed
//       count (or the nothing-billed line); the acknowledgement appears iff the preview has billed datasets or its
//       run will read WRI's list, and "Run again" stays disabled until a mode is chosen and, when required, the
//       acknowledgement is checked; the Latest switch is shown pressed and locked under an applied Latest setup
//       whose run will read WRI's list (with that status) and unpressed under any other setup; the copy option
//       names the preview's new_name; Cancel closes the dialog. After both dialogs: zero POST /rerun requests, the
//       /api/lists list_id set unchanged, the chosen list shows no update in progress.
//   R3  the list page offers "Run again with current data"; its measured-reads line appears iff the list has s3_reads.
// Positive control: against a build without the rerun preview, R1-R3 fail (no marker, no menu item, no preview);
// against a build without the cost section, R2 fails naming the missing cost section; against a build without the
// update-in-place / copy choice, R2 fails (no mode fieldset).
// Exit 0 = every step passed; 1 = a step failed (named); 2 = setup failed (no verdict).

import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { selectFixtureList, gotoListById } from './fixture-list.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
const { chromium } = require('playwright');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
// the en copy the served dialog renders — the suite compares the DOM against THESE strings, filled from the preview
const RERUN = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'web', 'src', 'locales', 'en', 'lists.json'), 'utf8')).rerun;
const fill = (template, values) => Object.entries(values).reduce((s, [k, v]) => s.split(`{{${k}}}`).join(String(v)), template);

let failed = false;
function expect(cond, msg) { if (!cond) throw new Error(msg); }
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const note = await fn();
    console.log(`PASS ${name}${note ? ` — ${note}` : ''} (${Date.now() - t0} ms)`);
  } catch (err) {
    failed = true;
    console.log(`FAIL ${name} — ${String(err && err.message ? err.message : err).slice(0, 600)}`);
  }
}
const getJson = async (p) => {
  const r = await fetch(`${BASE}${p}`);
  if (r.status !== 200) throw new Error(`GET ${p} -> ${r.status}`);
  return r.json();
};

// ── setup: every list (R1 reads all of them) and the property-selected fixture for R2/R3 ─────────────────────────
let lists, list;
try {
  lists = await getJson('/api/lists');
  if (!Array.isArray(lists)) lists = lists.lists || [];
  list = await selectFixtureList(BASE, { requireStoredLocations: true, order: 'smallest-first' });
  if (!('newer_data_available' in list)) throw new Error('the served /api/lists carries no newer_data_available (a build before V38-C)');
} catch (err) {
  console.log(`SETUP FAILED: ${err.message} at ${BASE}`);
  process.exit(2);
}
console.log(`BASE ${BASE}; list ${list.list_id} (${list.location_count} locations); ${lists.length} lists`);

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.addInitScript(() => { try { localStorage.setItem('lucanalytics.language', 'en'); } catch { /* ignore */ } });
const page = await context.newPage();
const rerunPosts = [];
page.on('request', (req) => {
  if (req.method() === 'POST' && /\/api\/lists\/[^/]+\/rerun(\?|$)/.test(req.url())) rerunPosts.push(req.url());
});
const fixtureRow = () => page.locator('table.lists-table tbody tr', { has: page.locator(`a.list-link[href="/lists/${list.list_id}"]`) }).first();

try {
  await step('the "Newer data available" marker follows the API on every list', async () => {
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('table.lists-table');
    let on = 0;
    for (const l of lists) {
      const n = await page.locator(`[data-testid="list-newer-data-${l.list_id}"]`).count();
      expect(n === (l.newer_data_available ? 1 : 0), `${l.name}: marker ${n} but API newer_data_available=${l.newer_data_available}`);
      if (n) {
        const text = (await page.locator(`[data-testid="list-newer-data-${l.list_id}"]`).textContent()).trim();
        expect(text === 'Newer data available', `${l.name}: marker text ${JSON.stringify(text)}`);
        on += 1;
      }
    }
    return `${on}/${lists.length} marked`;
  });

  await step('each choice in a freshly opened dialog equals the server preview, gates a billed run, and Cancel starts nothing', async () => {
    const preview = await getJson(`/api/lists/${list.list_id}/rerun/preview`);
    const billed = preview.datasets.filter((d) => d.billed);
    const datasetRows = preview.dataset_rows || [];
    const willReadList = preview.will_read_list === true;
    const needsAck = billed.length > 0 || willReadList;
    const lockedLatest = preview.setup && preview.setup.kind === 'latest' && willReadList;
    const titleEn = fill(RERUN.title, { name: preview.name });
    const introEn = fill(RERUN.intro, { name: preview.name, count: preview.location_count });
    const copyHintEn = fill(RERUN.modeCopyHint, { newName: preview.new_name, name: preview.name });
    const billedCountEn = billed.length
      ? fill(billed.length === 1 ? RERUN.billedCount_one : RERUN.billedCount_other, { count: billed.length })
      : RERUN.noBilling;
    const openDialog = async () => {
      await fixtureRow().locator('button.ellipsis-btn').click();
      await page.getByRole('menuitem', { name: 'Run again with current data' }).click();
      const dialog = page.getByTestId('rerun-dialog');
      await dialog.getByTestId('rerun-intro').waitFor();
      return dialog;
    };
    const notes = [];
    for (const choice of ['in_place', 'copy']) {
      const dialog = await openDialog();   // a FRESHLY opened dialog for each choice
      // the mode fieldset exists (an older build has none): checked FIRST, so that control fails naming the missing
      // mode choice rather than the intro copy the older dialog still carries
      expect(await dialog.getByTestId('rerun-mode').count() === 1, `[${choice}] no mode fieldset (a pre-V42 build)`);
      await dialog.getByTestId('rerun-mode').waitFor();   // the preview is loaded and not stale
      const title = (await dialog.locator('h2').textContent()).trim();
      expect(title === titleEn, `[${choice}] title ${JSON.stringify(title)} != ${JSON.stringify(titleEn)}`);
      const intro = (await dialog.getByTestId('rerun-intro').textContent()).trim();
      expect(intro === introEn, `[${choice}] intro ${JSON.stringify(intro)} != ${JSON.stringify(introEn)}`);
      // the dataset grid has one row per preview dataset row, keyed by dataset
      expect(await dialog.getByTestId('rerun-dataset-grid').count() === 1, `[${choice}] no dataset grid`);
      for (const row of datasetRows) {
        expect(await dialog.getByTestId(`rerun-dataset-row-${row.dataset}`).count() === 1,
          `[${choice}] no grid row for dataset ${row.dataset}`);
      }
      expect(await dialog.locator('[data-testid^="rerun-dataset-row-"]').count() === datasetRows.length,
        `[${choice}] grid row count != ${datasetRows.length} preview dataset rows`);
      // the copy option names the preview's new_name
      const copyRadio = dialog.getByTestId('rerun-mode-copy');
      const copyDescribedBy = await copyRadio.getAttribute('aria-describedby');
      expect(copyDescribedBy, `[${choice}] the copy radio has no aria-describedby`);
      const copyHint = (await dialog.locator(`[id="${copyDescribedBy}"]`).textContent()).trim();
      expect(copyHint === copyHintEn, `[${choice}] copy hint ${JSON.stringify(copyHint)} != ${JSON.stringify(copyHintEn)}`);
      // the cost section appears once; it states the billed count, or nothing is billed
      const costSection = dialog.getByTestId('rerun-section-cost');
      expect(await costSection.count() === 1, `[${choice}] no cost section (rerun-section-cost)`);
      if (billed.length) {
        const billedCount = await costSection.getByTestId('rerun-billed-count').count();
        expect(billedCount === 1, `[${choice}] billed count line ${billedCount} for ${billed.length} billed datasets`);
        const text = (await costSection.getByTestId('rerun-billed-count').textContent()).trim();
        expect(text === billedCountEn, `[${choice}] billed count ${JSON.stringify(text)} != ${JSON.stringify(billedCountEn)}`);
      } else {
        const noBilling = await costSection.getByTestId('rerun-no-billing').count();
        expect(noBilling === 1, `[${choice}] nothing-billed line ${noBilling} with no billed datasets`);
        const text = (await costSection.getByTestId('rerun-no-billing').textContent()).trim();
        expect(text === billedCountEn, `[${choice}] nothing-billed ${JSON.stringify(text)} != ${JSON.stringify(billedCountEn)}`);
      }
      // the acknowledgement appears iff the preview has billed datasets or the run will read WRI's list
      const ackBox = await dialog.getByTestId('rerun-ack').count();
      expect(ackBox === (needsAck ? 1 : 0),
        `[${choice}] acknowledgement ${ackBox} for ${billed.length} billed datasets and will_read_list=${willReadList}`);
      // the Latest switch state, asserted without clicking it
      const sw = dialog.getByTestId('rerun-latest-switch');
      expect(await sw.count() === 1, `[${choice}] no Latest switch`);
      const pressed = await sw.getAttribute('aria-pressed');
      if (lockedLatest) {
        expect(pressed === 'true', `[${choice}] Latest switch aria-pressed=${JSON.stringify(pressed)} under applied Latest with list read`);
        const disabled = await sw.getAttribute('aria-disabled');
        expect(disabled === 'true', `[${choice}] Latest switch aria-disabled=${JSON.stringify(disabled)} under applied Latest`);
        const statement = (await dialog.getByTestId('run-setup-statement').textContent()).trim();
        expect(statement === RERUN.latest.statusOnByGlobal,
          `[${choice}] setup statement ${JSON.stringify(statement)} != ${JSON.stringify(RERUN.latest.statusOnByGlobal)}`);
      } else {
        expect(pressed === 'false', `[${choice}] Latest switch aria-pressed=${JSON.stringify(pressed)} under setup ${JSON.stringify(preview.setup)}`);
      }
      const confirm = dialog.getByTestId('rerun-confirm');
      expect(await confirm.isDisabled(), `[${choice}] "Run again" enabled before a mode was chosen`);
      await dialog.getByTestId(`rerun-mode-${choice === 'in_place' ? 'in-place' : 'copy'}`).check();
      if (needsAck) {
        expect(await confirm.isDisabled(), `[${choice}] "Run again" enabled after the mode but before the acknowledgement`);
        await dialog.getByTestId('rerun-ack').check();
      }
      expect(await confirm.isEnabled(), `[${choice}] "Run again" still disabled after the mode${needsAck ? ' and the acknowledgement' : ''}`);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await page.getByTestId('rerun-dialog').waitFor({ state: 'detached' });
      notes.push(`${choice}: grid ${datasetRows.length} rows, billed count ${billed.length}, ack ${needsAck ? 'required' : 'not required'}, switch ${lockedLatest ? 'pressed and locked (applied Latest, list read)' : 'unpressed'}`);
    }
    // after BOTH dialogs: nothing started, nothing changed, nothing in flight
    expect(rerunPosts.length === 0, `a rerun request was sent: ${rerunPosts.join(', ')}`);
    const after = await getJson('/api/lists');
    const beforeIds = lists.map((l) => l.list_id).sort().join(',');
    const afterIds = after.map((l) => l.list_id).sort().join(',');
    expect(afterIds === beforeIds, `the /api/lists list_id set changed: ${lists.length} -> ${after.length} lists`);
    const chosen = after.find((l) => l.list_id === list.list_id);
    expect(chosen && !chosen.update_in_progress, `the chosen list shows an update in progress: ${JSON.stringify(chosen && chosen.update_in_progress)}`);
    expect(await page.locator(`[data-testid="list-updating-${list.list_id}"]`).count() === 0, 'the chosen list row shows an update-in-progress marker');
    return `${notes.join('; ')}; 0 rerun POSTs; list set unchanged; no update in progress`;
  });

  await step('the list page offers the action and states measured reads only when there are some', async () => {
    // a hard load always lands on "/" (App's redirect): reach the list page by row identity, as a user does
    await gotoListById(page, BASE, list.list_id);
    const action = page.getByTestId('list-rerun-action');
    await action.waitFor();
    expect((await action.textContent()).trim() === 'Run again with current data', 'action label');
    const line = await page.getByTestId('list-s3-reads').count();
    const expected = list.s3_reads && list.status === 'COMPLETE' ? 1 : 0;
    expect(line === expected, `measured-reads line ${line}, expected ${expected}`);
    if (line) {  // the line names the analysis AND the map viewing, each costed
      const text = (await page.getByTestId('list-s3-reads').textContent()).trim();
      expect(/^Read from WRI online: analysis [\d.,]+ MB in [\d,]+ requests \(about \$[\d.]+\); map viewing [\d.,]+ MB \(about \$[\d.]+\)$/.test(text),
        `measured-reads line ${JSON.stringify(text)}`);
    }
    expect(rerunPosts.length === 0, 'a rerun request was sent');
    return list.s3_reads ? `${list.s3_reads.requests} requests measured` : 'no S3 reads recorded';
  });
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
