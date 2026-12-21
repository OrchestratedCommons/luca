// SPDX-License-Identifier: Apache-2.0
//
// In the shipped locations tables (the real AlertsTab and the real PostTab, mounted whole with their network
// mocked), both DETAILS and MAP lie inside the actions cell box and inside the table box at 1280 / 1024 / 768 / 390 px,
// and MAP is reachable without horizontal scroll at 390 px. A rendered property, so this runs in real Chromium with
// real CSS rather than jsdom. Removing the narrow RowActions from either tab's Order cell, or the actions meta from
// its trailing column, fails the 390 px cases here.
import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import '../styles/tokens.css';
import '../styles/base.css';
import AlertsTab from './AlertsTab';
import PostTab from './PostTab';
import i18n from '../lib/i18n';
import { getAlerts, getPost2020 } from '../api/endpoints';
import MapView from './MapView';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getAlerts: vi.fn(),
    getPost2020: vi.fn(),
    getListVizStatus: vi.fn(async () => ({ list_id: 'list-1', rows: [] })),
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
  getDriversExpanded: vi.fn(() => false),
}));
vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: () => null }));

// Two sample rows (names and order numbers).
const ROWS = [
  { location_id: 161, name: '243', load_order: 160, total_area_ha: 187.72, sbtn: 1.58, jrc: 1.88 },
  { location_id: 90, name: '18', load_order: 89, total_area_ha: 38.97, sbtn: 1.29, jrc: 1.29 },
];

const alertsRow = (r: (typeof ROWS)[number]) => ({
  location_id: r.location_id, name: r.name, load_order: r.load_order, status: 'ok', error: null, wire_state: 'Complete',
  total_area_ha: r.total_area_ha, alert_area_ha: r.sbtn, sbtn_alert_area_ha: r.sbtn, jrc_alert_area_ha: r.jrc, window_start: null,
});
const postRow = (r: (typeof ROWS)[number]) => ({
  location_id: r.location_id, name: r.name, load_order: r.load_order, status: 'ok', error: null, wire_state: 'Complete',
  centroid_lat: 0, centroid_lon: 0, total_area_ha: r.total_area_ha, sbtn_area_ha: r.total_area_ha / 2, jrc_area_ha: r.total_area_ha / 2,
  sbtn_loss_ha: r.sbtn, jrc_loss_ha: r.jrc,
  sbtn_loss_by_year: { 2021: r.sbtn, 2022: 0, 2023: 0, 2024: 0, 2025: 0 }, jrc_loss_by_year: { 2021: r.jrc, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  driver_perm_agric_ha: r.sbtn, driver_hard_commod_ha: 0, driver_shift_cult_ha: 0, driver_logging_ha: 0, driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0, driver_other_nat_ha: 0, dominant_driver: 'Permanent agriculture', dominant_share: 0.8, is_mixed: false,
  is_none: false, sbtn_flag: true, jrc_flag: true,
});

const LOSS_YEARS = [2021, 2022, 2023, 2024, 2025];
const TABS = {
  alerts: () => React.createElement(AlertsTab, { listId: 'list-1', lossYears: LOSS_YEARS, onLossYearsChange: () => {}, alertRange: null, onAlertRangeChange: () => {} } as never),
  post2020: () => React.createElement(PostTab, { listId: 'list-1', lossYears: LOSS_YEARS, onLossYearsChange: () => {}, alertRange: null, onAlertRangeChange: () => {} } as never),
} as const;
type TabName = keyof typeof TABS;

const WIDTHS = [1280, 1024, 768, 390];
const TOL = 1;

function inside(inner: DOMRect, outer: DOMRect): boolean {
  return inner.left >= outer.left - TOL && inner.top >= outer.top - TOL && inner.right <= outer.right + TOL && inner.bottom <= outer.bottom + TOL;
}
/** Laid out with real area: display:none measures 0. */
function isLaidOut(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 15000, interval = 50): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

const mounted: Array<{ host: HTMLElement; root: Root }> = [];

async function mountAt(tab: TabName, width: number): Promise<HTMLElement> {
  // the WINDOW is the viewport width under test: `@media (max-width: 480px)` and RowActions' matchMedia read it
  await page.viewport(width, 800);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:760px;overflow:auto;background:#fff;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(TABS[tab]());
  mounted.push({ host, root });
  const ok = await waitFor(() => host.querySelectorAll('tr.data-row').length >= ROWS.length);
  if (!ok) throw new Error(`${tab} did not render its ${ROWS.length} rows at ${width}px`);
  await wait(50);
  return host;
}

beforeEach(() => {
  vi.mocked(getAlerts).mockResolvedValue({ list_id: 'list-1', window: null, aggregate: null, rows: ROWS.map(alertsRow) } as never);
  vi.mocked(getPost2020).mockResolvedValue({ list_id: 'list-1', aggregate: null, rows: ROWS.map(postRow) } as never);
  vi.mocked(MapView).mockClear();
});

afterEach(() => {
  for (const m of mounted.splice(0)) {
    m.root.unmount();
    m.host.remove();
  }
});

const DETAILS = i18n.t('actions.details', { ns: 'common' });
const MAP = i18n.t('actions.map', { ns: 'common' });

for (const tab of Object.keys(TABS) as TabName[]) {
  describe(`${tab} table: the actions cell holds both DETAILS and MAP at every width`, () => {
    for (const width of WIDTHS) {
      it(`at ${width} px each row shows exactly two action buttons, both inside their cell and the table`, async () => {
        const host = await mountAt(tab, width);
        const table = host.querySelector('table.data-table') as HTMLElement;
        const tableRect = table.getBoundingClientRect();
        const dataRows = Array.from(host.querySelectorAll('tr.data-row')).filter((tr) => ROWS.some((r) => tr.textContent?.includes(r.name)));
        expect(dataRows.length).toBe(ROWS.length);
        for (const tr of dataRows) {
          // exactly ONE placement is in the DOM per row: two laid-out buttons, labelled DETAILS then MAP
          expect(tr.querySelectorAll('.row-actions').length, `${width}px: one RowActions placement in the DOM`).toBe(1);
          const buttons = Array.from(tr.querySelectorAll('.row-actions button.action-button')).filter(isLaidOut);
          expect(buttons.map((b) => b.textContent), `${width}px: exactly two visible action buttons`).toEqual([DETAILS, MAP]);
          for (const b of buttons) {
            const cellRect = (b.closest('td') as HTMLElement).getBoundingClientRect();
            const r = b.getBoundingClientRect();
            expect(inside(r, cellRect), `${width}px: ${b.textContent} inside its cell (btn ${JSON.stringify(r)} cell ${JSON.stringify(cellRect)})`).toBe(true);
            expect(inside(r, tableRect), `${width}px: ${b.textContent} inside the table (btn ${JSON.stringify(r)} table ${JSON.stringify(tableRect)})`).toBe(true);
          }
        }
      }, 30000);
    }

    it('at 1280 px the pair sits in the trailing actions column (the desktop layout is unchanged)', async () => {
      const host = await mountAt(tab, 1280);
      const placements = Array.from(host.querySelectorAll('tr.data-row .row-actions')).filter(isLaidOut);
      expect(placements.length).toBeGreaterThanOrEqual(ROWS.length);
      expect(new Set(placements.map((el) => el.getAttribute('data-placement')))).toEqual(new Set(['wide']));
      for (const el of placements) {
        const td = el.closest('td') as HTMLElement;
        expect(td.classList.contains('data-cell--actions')).toBe(true);
        expect(td).toBe(Array.from(td.parentElement!.querySelectorAll('td')).at(-1));
      }
    }, 30000);

    it('at 390 px MAP is reachable without horizontal scroll (its right edge lies within the 390 px viewport, scrollLeft 0), stacked in the Order cell, and opens the map for its row', async () => {
      const host = await mountAt(tab, 390);
      const container = host.querySelector('.data-table-container') as HTMLElement;
      expect(container.scrollLeft).toBe(0);
      const dataRows = Array.from(host.querySelectorAll('tr.data-row')).filter((tr) => ROWS.some((r) => tr.textContent?.includes(r.name)));
      expect(dataRows.length).toBe(ROWS.length);
      for (const tr of dataRows) {
        const pair = tr.querySelector('.row-actions') as HTMLElement;
        expect(pair.getAttribute('data-placement')).toBe('narrow');
        expect(pair.closest('td'), 'the narrow pair is in the Order cell').toBe(tr.querySelectorAll('td')[0]);
        // the Order cell is numeric (right-aligned): the stacked pair shares that edge, so the cell's two contents agree
        expect(getComputedStyle(pair).alignItems).toBe('flex-end');
        const cellRect = (pair.closest('td') as HTMLElement).getBoundingClientRect();
        const cellPadRight = parseFloat(getComputedStyle(pair.closest('td') as HTMLElement).paddingRight) || 0;
        expect(Math.abs(pair.getBoundingClientRect().right - (cellRect.right - cellPadRight)), 'the pair hugs the cell content box right edge').toBeLessThanOrEqual(TOL);
        const map = Array.from(pair.querySelectorAll('button.action-button')).find((b) => b.textContent === MAP) as HTMLElement;
        expect(map && isLaidOut(map)).toBe(true);
        const r = map.getBoundingClientRect();
        expect(r.right, `MAP right edge ${r.right} within 390 (table scrollWidth ${container.scrollWidth}, clientWidth ${container.clientWidth})`).toBeLessThanOrEqual(390 + TOL);
        // the trailing actions column's cells are hidden at this width (no empty column, no second pair)
        const trailing = Array.from(tr.querySelectorAll('td')).at(-1) as HTMLElement;
        expect(trailing.classList.contains('data-cell--actions')).toBe(true);
        expect(isLaidOut(trailing)).toBe(false);
      }
      // the narrow MAP is wired: clicking it opens the per-location map for THAT row
      const first = dataRows[0];
      const firstName = ROWS.find((r) => first.textContent?.includes(r.name))!.name;
      (Array.from(first.querySelectorAll('.row-actions button.action-button')).find((b) => b.textContent === MAP) as HTMLElement).click();
      const opened = await waitFor(() => vi.mocked(MapView).mock.calls.some((c: any) => c[0]?.isOpen === true && c[0]?.location?.name === firstName));
      expect(opened, `MapView opened for "${firstName}"`).toBe(true);
    }, 30000);
  });
}
