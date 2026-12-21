// SPDX-License-Identifier: Apache-2.0
//
// Desktop layout of the results tabs (AlertsTab + PostTab, mounted whole): each row's DETAILS and MAP buttons must
// lie inside the VISIBLE box of the table's scroll container, not just inside the table box. A table wider than its
// scroll container would push the actions column past the visible edge and force horizontal scroll even with
// Dominant Driver collapsed.
//
// Observable: at 1600 / 1440 / 1280 / 1024 px viewports, with the synthetic list (278 rows, trimmed to the fields the
// tables render; Dominant Driver collapsed), every row's DETAILS and MAP lie inside `.data-table-container`'s
// visible box (clientWidth, scrollLeft 0) and the table fits its container (scrollWidth <= clientWidth). The shell
// caps the results area at 1200 px, so 1600 / 1440 / 1280 resolve to one 1200 px container and 1024 to a 992 px one.
// The real AlertsTab and PostTab are mounted whole (network mocked), so this is a rendered property: real
// Chromium, real CSS.
import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/AppShell.css';
import '../styles/ResultsShell.css';
// The served page carries one global stylesheet: every src/styles/*.css sheet, whichever component imported it. A
// rule written for another surface can reach this table (for example ListsTable.css's `.row-actions { width: 60px }`,
// meant for the lists page's "⋯" cell, would squeeze the results tables' DETAILS/MAP column). Load the whole cascade
// so the measurement matches the served page, not the component's private styles.
import.meta.glob('../styles/**/*.css', { eager: true });
// The served page's face (index.html loads Inter from Google Fonts). The browser test run has no network egress, so
// the same face is vendored (styles/fonts/inter, OFL 1.1) and is a hard precondition of every measurement below
// (see requireInter).
import '../styles/fonts/inter-test.css';
import AlertsTab from './AlertsTab';
import PostTab from './PostTab';
import i18n from '../lib/i18n';
import { getAlerts, getPost2020, getListVizStatus } from '../api/endpoints';
import post2020Fixture from './fixtures/synthetic278.post2020.json';
import alertsFixture from './fixtures/synthetic278.alerts.json';
import vizFixture from './fixtures/synthetic278.vizStatus.json';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getAlerts: vi.fn(),
    getPost2020: vi.fn(),
    getListVizStatus: vi.fn(),
    postVizTag: vi.fn(async () => ({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
    postVizCancel: vi.fn(async () => ({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
    postVizRetry: vi.fn(async () => ({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
    getExportUrl: vi.fn(() => ''),
    downloadCsv: vi.fn(async () => undefined),
    exportErrorMessage: vi.fn(() => 'Export failed.'),
    getMeta: vi.fn(async () => ({
      loss_years: [2021, 2022, 2023, 2024, 2025],
      driver_keys: ['perm_agric', 'hard_commod', 'shift_cult', 'logging', 'wildfire', 'settle_infra', 'other_nat'],
      driver_labels: {
        perm_agric: 'Permanent agriculture', hard_commod: 'Hard commodities', shift_cult: 'Shifting cultivation', logging: 'Logging',
        wildfire: 'Wildfire', settle_infra: 'Settlements & infrastructure', other_nat: 'Other natural disturbances',
      },
      none_floor_ha: 0.01,
      mixed_threshold: 0.5,
    })),
  };
});
vi.mock('../lib/prefs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/prefs')>()),
  getDriversExpanded: vi.fn(() => false), // Dominant Driver collapsed
}));
vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: () => null }));

// each tab is measured against its own fixture's row count (both fixtures hold 278 rows)
const FIXTURE_ROWS = { alerts: alertsFixture.rows.length, post2020: post2020Fixture.rows.length } as const;
const PAGE_SIZE = 50; // DataTable enablePagination pageSize

const LOSS_YEARS = [2021, 2022, 2023, 2024, 2025];
const TABS = {
  alerts: () => React.createElement(AlertsTab, { listId: 'synthetic-278', lossYears: LOSS_YEARS, onLossYearsChange: () => {}, alertRange: null, onAlertRangeChange: () => {} } as never),
  post2020: () => React.createElement(PostTab, { listId: 'synthetic-278', lossYears: LOSS_YEARS, onLossYearsChange: () => {}, alertRange: null, onAlertRangeChange: () => {} } as never),
} as const;
type TabName = keyof typeof TABS;

const WIDTHS = [1600, 1440, 1280, 1024];
const TOL = 1;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 20000, interval = 50): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

const mounted: Array<{ host: HTMLElement; root: Root }> = [];

// The served page sets Inter (tokens.css --luc-font); the runner's fallback sans is ~10 % narrower, so measuring in
// it would not match the served page. The vendored face imported above is required: a run that cannot load it
// fails instead of measuring a narrower layout and reporting green.
let interLoaded = false;
async function requireInter(): Promise<void> {
  if (interLoaded) return;
  await document.fonts.load('600 16px Inter');
  await document.fonts.load('400 16px Inter');
  await document.fonts.ready;
  interLoaded = document.fonts.check('16px Inter') && document.fonts.check('600 16px Inter');
  expect(interLoaded, 'the vendored Inter face is loaded before any measurement').toBe(true);
}

async function mountAt(tab: TabName, width: number): Promise<HTMLElement> {
  await requireInter();
  await page.viewport(width, 900);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:860px;overflow:auto;background:#fff;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  // the shipped shell around a results table: AppShell's <main class="main-content"> (1rem padding) and
  // ResultsShell's <div class="results-shell"> (max-width 1200px, centred) > .tab-content; at 1600 px the
  // container is 1200 px wide, not the viewport
  root.render(
    React.createElement('main', { className: 'main-content' },
      React.createElement('div', { className: 'results-shell' },
        React.createElement('div', { className: 'tab-content' }, TABS[tab]()))),
  );
  mounted.push({ host, root });
  // the table paginates at 50 rows; the cases below walk every page
  const ok = await waitFor(() => host.querySelectorAll('tr.data-row').length >= 50);
  if (!ok) throw new Error(`${tab} did not render its first page at ${width}px (${host.querySelectorAll('tr.data-row').length} rows)`);
  await wait(100);
  return host;
}

beforeEach(() => {
  vi.mocked(getAlerts).mockResolvedValue(alertsFixture as never);
  vi.mocked(getPost2020).mockResolvedValue(post2020Fixture as never);
  vi.mocked(getListVizStatus).mockResolvedValue(vizFixture as never);
});

afterEach(() => {
  for (const m of mounted.splice(0)) {
    m.root.unmount();
    m.host.remove();
  }
});

const DETAILS = i18n.t('actions.details', { ns: 'common' });
const MAP = i18n.t('actions.map', { ns: 'common' });

/** Column report for the failure message: header text and laid-out width of every column. */
function columnReport(table: HTMLTableElement): string {
  const ths = Array.from(table.querySelectorAll('thead tr:last-child th'));
  return ths.map((th) => `${(th.textContent ?? '').trim().slice(0, 18) || '(actions)'}=${Math.round(th.getBoundingClientRect().width)}`).join(' ');
}

for (const tab of Object.keys(TABS) as TabName[]) {
  describe(`desktop — ${tab} table with the synthetic list (${FIXTURE_ROWS[tab]} rows): DETAILS/MAP inside the scroll container's visible box`, () => {
    for (const width of WIDTHS) {
      it(`at ${width} px the table fits its container (no horizontal scroll) and every row's DETAILS and MAP lie inside the visible box, on every page`, async () => {
        const host = await mountAt(tab, width);
        const container = host.querySelector('.data-table-container') as HTMLElement;
        const table = host.querySelector('table.data-table') as HTMLTableElement;
        const nextButton = () => Array.from(host.querySelectorAll('button.pagination-btn')).find((b) => b.textContent === i18n.t('actions.next', { ns: 'common' })) as HTMLButtonElement;
        let rowsSeen = 0;
        let pages = 0;
        const maxPages = Math.ceil(FIXTURE_ROWS[tab] / PAGE_SIZE);
        // every page of the list (50 rows each): the widest content can sit on any page; the walk is bounded by the
        // fixture's page count so a Next control that never disables fails here, not at the case timeout
        for (;;) {
          pages += 1;
          expect(pages, `${width}px: the pagination walk stays within ${maxPages} pages`).toBeLessThanOrEqual(maxPages);
          const dataRows = Array.from(host.querySelectorAll('tr.data-row'));
          expect(dataRows.length, `${width}px page ${pages}: rows rendered`).toBeGreaterThan(0);
          rowsSeen += dataRows.length;
          expect(container.scrollLeft).toBe(0);
          const report = `page ${pages}; container clientWidth ${container.clientWidth} scrollWidth ${container.scrollWidth} table ${Math.round(table.getBoundingClientRect().width)}; columns: ${columnReport(table)}`;
          if (pages === 1) console.log(`[P6 desktop] ${tab} ${width}px ${report}`);
          expect(container.scrollWidth, `${width}px: the table fits its scroll container (${report})`).toBeLessThanOrEqual(container.clientWidth + TOL);
          const visible = container.getBoundingClientRect();
          const visibleRight = visible.left + container.clientWidth;
          for (const tr of dataRows) {
            const buttons = Array.from(tr.querySelectorAll('.row-actions button.action-button'));
            expect(buttons.map((b) => b.textContent), `${width}px: DETAILS and MAP present`).toEqual([DETAILS, MAP]);
            for (const b of buttons) {
              const r = b.getBoundingClientRect();
              const cell = (b.closest('td') as HTMLElement).getBoundingClientRect();
              // inside its own cell (an 84 px actions cell with 143 px of buttons would spill out of it)
              expect(r.left >= cell.left - TOL && r.right <= cell.right + TOL, `${width}px: ${b.textContent} inside its cell (btn ${Math.round(r.left)}..${Math.round(r.right)}; cell ${Math.round(cell.left)}..${Math.round(cell.right)}; ${report})`).toBe(true);
              expect(r.left >= visible.left - TOL && r.right <= visibleRight + TOL, `${width}px: ${b.textContent} inside the container's visible box (btn left ${r.left} right ${r.right}; visible ${visible.left}..${visibleRight}; ${report})`).toBe(true);
            }
          }
          // the Visualization controls stay on ONE line: a wrapped button sits at least one child height lower, so
          // the tolerance is half a height — a wrap fails, sub-pixel baseline differences pass
          for (const cell of Array.from(host.querySelectorAll('tr.data-row .viz-cell'))) {
            const kids = Array.from(cell.children).map((k) => k.getBoundingClientRect());
            if (kids.length >= 2) expect(Math.abs(kids[0].top - kids[1].top), `${width}px: viz badge and button on one line`).toBeLessThan(kids[0].height / 2);
          }
          const next = nextButton();
          if (!next || next.disabled) break;
          const firstBefore = dataRows[0].textContent;
          next.click();
          const advanced = await waitFor(() => host.querySelector('tr.data-row')?.textContent !== firstBefore, 5000);
          expect(advanced, `${width}px: page ${pages + 1} rendered`).toBe(true);
        }
        expect(rowsSeen, `${width}px: every row of the ${tab} fixture measured`).toBe(FIXTURE_ROWS[tab]);
      }, 60000);
    }
  });
}
