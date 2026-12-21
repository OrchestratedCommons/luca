// SPDX-License-Identifier: Apache-2.0
//
// In the shipped locations tables (the real AlertsTab and the real PostTab, mounted whole with their network mocked)
// the Order column (number + DETAILS + MAP) is pinned to the left edge of the scroll container at 390 px and 1600 px:
// after a horizontal scroll every Order cell (header, aggregate, data) keeps its left edge at the container's left
// edge, is painted with an opaque background, sits on top of the cells that slid under it (the element hit-tested at
// its centre is the pinned cell), and the header cell stays pinned to the top after a vertical scroll. A rendered
// property, so it needs this lane (real Chromium, real CSS).
import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import '../styles/tokens.css';
import '../styles/base.css';
import AlertsTab from './AlertsTab';
import PostTab from './PostTab';
import { getAlerts, getPost2020 } from '../api/endpoints';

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

// Thirty rows so the container also scrolls VERTICALLY (max-height: calc(100vh - 220px)) for the header-pinned check.
const ROWS = Array.from({ length: 30 }, (_, i) => ({
  location_id: 100 + i, name: `plot-${String(i + 1).padStart(3, '0')}`, load_order: i, total_area_ha: 50 + i, sbtn: 1 + i / 10, jrc: 1.2 + i / 10,
}));
const AGG = { location_id: -1, name: 'All', load_order: null, total_area_ha: 3000, sbtn: 60, jrc: 66 };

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

const WIDTHS = [390, 1600];
const TOL = 1;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeout = 15000, interval = 50): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}
/** An opaque computed background: rgb(...) or rgba(..., 1) — never transparent / alpha < 1. */
function isOpaque(bg: string): boolean {
  if (!bg || bg === 'transparent') return false;
  const m = bg.match(/^rgba?\(([^)]+)\)$/);
  if (!m) return bg !== 'rgba(0, 0, 0, 0)';
  const parts = m[1].split(/[\s,/]+/).filter(Boolean);
  return parts.length < 4 || parseFloat(parts[3]) >= 0.999;
}

const mounted: Array<{ host: HTMLElement; root: Root }> = [];

async function mountAt(tab: TabName, width: number): Promise<HTMLElement> {
  await page.viewport(width, 800);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:780px;overflow:hidden;background:#fff;`;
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
  vi.mocked(getAlerts).mockResolvedValue({ list_id: 'list-1', window: null, aggregate: alertsRow(AGG as never), rows: ROWS.map(alertsRow) } as never);
  vi.mocked(getPost2020).mockResolvedValue({ list_id: 'list-1', aggregate: postRow(AGG as never), rows: ROWS.map(postRow) } as never);
});

afterEach(() => {
  for (const m of mounted.splice(0)) {
    m.root.unmount();
    m.host.remove();
  }
});

/** The Order column's cells: every header cell of that column (both header rows on Alerts), the aggregate cell, and the
 *  first cell of every data row. */
function orderCells(host: HTMLElement) {
  const headers = Array.from(host.querySelectorAll('thead th.header-cell--pinned')) as HTMLElement[];
  const aggregate = Array.from(host.querySelectorAll('tr.aggregate-row td.aggregate-cell--pinned')) as HTMLElement[];
  const data = Array.from(host.querySelectorAll('tr.data-row td.data-cell--pinned')) as HTMLElement[];
  return { headers, aggregate, data };
}

for (const tab of Object.keys(TABS) as TabName[]) {
  describe(`${tab} table: the Order column is pinned left`, () => {
    for (const width of WIDTHS) {
      it(`at ${width} px the Order header/aggregate/data cells stay at the container's left edge after a horizontal scroll, opaque and on top`, async () => {
        const host = await mountAt(tab, width);
        const container = host.querySelector('.data-table-container') as HTMLElement;
        const { headers, aggregate, data } = orderCells(host);
        expect(headers.length, 'the Order column has pinned header cell(s)').toBeGreaterThanOrEqual(1);
        expect(aggregate.length, 'the aggregate row has a pinned Order cell').toBe(1);
        expect(data.length).toBe(ROWS.length);
        // every pinned cell IS the first cell of its row
        for (const td of [...aggregate, ...data]) expect(td).toBe(td.parentElement!.querySelector('td'));
        for (const th of headers) expect(th).toBe(th.parentElement!.querySelector('th'));

        const overflows = container.scrollWidth > container.clientWidth + TOL;
        if (width === 390) expect(overflows, `the table overflows at 390 (scrollWidth ${container.scrollWidth}, clientWidth ${container.clientWidth})`).toBe(true);
        container.scrollLeft = 200;
        await wait(100);
        const scrolled = container.scrollLeft;
        if (overflows) expect(scrolled, 'the container did scroll horizontally').toBeGreaterThan(0);
        const left = container.getBoundingClientRect().left;

        for (const cell of [...headers, ...aggregate, ...data]) {
          const r = cell.getBoundingClientRect();
          expect(Math.abs(r.left - left), `${cell.className} left edge pinned (cell.left ${r.left}, container.left ${left}, scrollLeft ${scrolled})`).toBeLessThanOrEqual(TOL);
          expect(getComputedStyle(cell).position).toBe('sticky');
          expect(isOpaque(getComputedStyle(cell).backgroundColor), `${cell.className} opaque background (${getComputedStyle(cell).backgroundColor})`).toBe(true);
        }
        // no overlap artefact: the element under the centre of a visible pinned data cell is that cell (or its content)
        const probe = data.find((td) => { const r = td.getBoundingClientRect(); return r.top >= container.getBoundingClientRect().top && r.bottom <= container.getBoundingClientRect().bottom; })!;
        const pr = probe.getBoundingClientRect();
        const hit = document.elementFromPoint(pr.left + pr.width / 2, pr.top + 4);
        expect(hit && probe.contains(hit), `hit-test at the pinned cell lands on it (got ${hit?.tagName}.${(hit as HTMLElement)?.className})`).toBe(true);
        // the number and, at 390 px, the stacked DETAILS + MAP live inside the pinned cell
        const firstData = data[0];
        expect(firstData.textContent).toContain('1');
        if (width === 390) {
          const buttons = Array.from(firstData.querySelectorAll('button.action-button')).filter((b) => b.getBoundingClientRect().width > 0);
          expect(buttons.length, 'DETAILS + MAP stacked inside the pinned Order cell at 390').toBe(2);
        }
      }, 30000);

      it(`at ${width} px the Order header cell is pinned to the top after a vertical scroll (the header-pin still holds on a pinned column)`, async () => {
        const host = await mountAt(tab, width);
        const container = host.querySelector('.data-table-container') as HTMLElement;
        expect(container.scrollHeight, 'thirty rows overflow the container vertically').toBeGreaterThan(container.clientHeight + TOL);
        container.scrollTop = 300;
        container.scrollLeft = 200;
        await wait(100);
        const { headers } = orderCells(host);
        const top = container.getBoundingClientRect().top;
        const first = headers[0].getBoundingClientRect();
        expect(Math.abs(first.top - top), `Order header top pinned (header.top ${first.top}, container.top ${top})`).toBeLessThanOrEqual(TOL);
        expect(Math.abs(first.left - container.getBoundingClientRect().left)).toBeLessThanOrEqual(TOL);
        // it paints over the data cells that scrolled under it: the hit-test at its centre is the header (corner cell)
        const hit = document.elementFromPoint(first.left + first.width / 2, first.top + first.height / 2);
        expect(hit && headers[0].contains(hit), `corner hit-test lands on the pinned header (got ${hit?.tagName}.${(hit as HTMLElement)?.className})`).toBe(true);
      }, 30000);
    }
  });
}
