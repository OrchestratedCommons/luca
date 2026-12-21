// SPDX-License-Identifier: Apache-2.0

// Rendered layout properties, so this runs in the real Chromium lane with real CSS (the jsdom suite applies no
// CSS). It asserts that the Lists "Updating" chip and the results `list-update-progress` line both resolve to
// the one burnt-orange status colour rgb(168, 67, 0), and that the run-again button shares the title row on
// desktop (right-aligned, inside the .list-header box, no overlap with the h1) and stacks below the title at 390 px,
// with no horizontal overflow at 1280 / 768 / 390.
//
// The no-overflow claim is measured on the element that actually scrolls. The component is
// mounted in a position:fixed host with overflow:auto, so content overflow scrolls inside the host and never widens
// documentElement: a document-level assertion can never fail here. These tests therefore assert on the host (and on
// .results-shell / .list-header), and a negative control forces the title row wider than the host to show the same
// predicate reporting overflow (a check with no failing control is no check).

import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/ResultsShell.css';
import '../styles/ListsTable.css';
import '../styles/fonts/inter-test.css';
import ResultsShell from './ResultsShell';
import ListsTable from './ListsTable';
import i18n from '../lib/i18n';
import type { ListMeta, UploadJobStatus } from '../types/results';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getLists: vi.fn(),
    getUploadJobStatus: vi.fn(),
    getAlerts: vi.fn(async () => ({ window: null })),
    getExportUrl: vi.fn(() => ''),
    downloadCsv: vi.fn(async () => undefined),
    exportErrorMessage: vi.fn(() => 'Export failed.'),
    renameList: vi.fn(),
    deleteList: vi.fn(),
    getRerunPreview: vi.fn(),
    startRerun: vi.fn(),
  };
});
vi.mock('./PostTab', () => ({ default: () => null }));
vi.mock('./AlertsTab', () => ({ default: () => null }));

import { getLists, getUploadJobStatus } from '../api/endpoints';

const STATUS_UPDATING = 'rgb(168, 67, 0)';

const list = (over: Partial<ListMeta> = {}): ListMeta => ({
  list_id: 'L1', name: 'Brazil 10 plots (2026-09-25)', location_count: 10, commodity: 'soy',
  analyses: ['post2020', 'alerts'], last_run: '2026-07-29T07:50:15', created_at: '2026-06-01T09:00:00',
  status: 'COMPLETE', computed: 10, total: 10, data_used: null, newer_data_available: false, s3_reads: null,
  update_in_progress: null, ...over,
});

const jobStatus = (over: Partial<UploadJobStatus> = {}): UploadJobStatus => ({
  job_id: 'J1', state: 'analysing', records_total: 4, records_processed: 2, locations_ok: null, locations_error: null,
  report_ready: false, records: null, list_id: 'L1', run_id: null, list_status: 'COMPLETE',
  computed: null, total: null, code: null, message: null, detail: null, ...over,
});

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

async function mount(element: React.ReactElement, width: number, height: number): Promise<HTMLElement> {
  await page.viewport(width, height);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;overflow:auto;background:#fff;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(element);
  mounted.push({ host, root });
  return host;
}

/**
 * The one no-overflow predicate, used by both the assertions and the negative control: an element overflows
 * horizontally when its scrollWidth exceeds its clientWidth.
 */
const overflowsX = (el: HTMLElement): boolean => el.scrollWidth > el.clientWidth;
const noOverflowX = (el: HTMLElement): boolean => !overflowsX(el);

/**
 * The three boxes, all measured inside the fixed test host (the element that scrolls here; documentElement
 * never does). `shell`/`header` are the results shell and list header surfaces.
 */
function overflowBoxes(host: HTMLElement) {
  const box = (el: HTMLElement) => ({ sw: el.scrollWidth, cw: el.clientWidth, ok: noOverflowX(el) });
  return {
    host: box(host),
    shell: box(host.querySelector('.results-shell') as HTMLElement),
    header: box(host.querySelector('.list-header') as HTMLElement),
  };
}

const listsPage = () => React.createElement(MemoryRouter, null, React.createElement(ListsTable));
const resultsPage = () => React.createElement(
  MemoryRouter,
  { initialEntries: ['/lists/L1'] },
  React.createElement(Routes, null,
    React.createElement(Route, { path: '/lists/:listId', element: React.createElement(ResultsShell) })),
);

beforeEach(() => {
  vi.resetAllMocks();
  void i18n.changeLanguage('en');
});

afterEach(() => {
  for (const m of mounted.splice(0)) {
    m.root.unmount();
    m.host.remove();
  }
});

describe('one burnt-orange status colour on both surfaces', () => {
  it('the Lists "Updating" chip text colour is the status colour', async () => {
    vi.mocked(getLists).mockResolvedValue([list({ update_in_progress: { job_id: 'J1', done: 2, total: 4 } })]);
    const host = await mount(listsPage(), 1280, 800);
    expect(await waitFor(() => !!host.querySelector('[data-testid="list-updating-L1"]'))).toBe(true);
    const chip = host.querySelector('[data-testid="list-updating-L1"]') as HTMLElement;
    expect(getComputedStyle(chip).color).toBe(STATUS_UPDATING);
  });

  it('the results list-update-progress line text colour is the status colour', async () => {
    vi.mocked(getLists).mockResolvedValue([list({ update_in_progress: { job_id: 'J1', done: 2, total: 4 } })]);
    vi.mocked(getUploadJobStatus).mockResolvedValue(jobStatus({ state: 'analysing' }));
    const host = await mount(resultsPage(), 1280, 800);
    expect(await waitFor(() => !!host.querySelector('[data-testid="list-update-progress"]'))).toBe(true);
    const line = host.querySelector('[data-testid="list-update-progress"]') as HTMLElement;
    expect(getComputedStyle(line).color).toBe(STATUS_UPDATING);
  });
});

describe('run-again button in the title row on desktop, stacked at 390 px', () => {
  beforeEach(() => {
    vi.mocked(getLists).mockResolvedValue([list({ update_in_progress: null })]);
  });

  it('at 1280 px the button is right-aligned inside the header and shares the h1 row without overlap', async () => {
    const host = await mount(resultsPage(), 1280, 800);
    expect(await waitFor(() => !!host.querySelector('[data-testid="list-rerun-action"]'))).toBe(true);
    const header = host.querySelector('.list-header') as HTMLElement;
    const h1 = host.querySelector('.list-header h1') as HTMLElement;
    const button = host.querySelector('[data-testid="list-rerun-action"]') as HTMLElement;
    const hr = header.getBoundingClientRect();
    const h1r = h1.getBoundingClientRect();
    const br = button.getBoundingClientRect();
    expect(hr.right - br.right, 'button right edge near the header right edge').toBeLessThanOrEqual(24);
    expect(br.top, 'button top inside the h1 row').toBeGreaterThanOrEqual(h1r.top - 8);
    expect(br.top, 'button top inside the h1 row').toBeLessThanOrEqual(h1r.bottom);
    const overlaps = !(br.right <= h1r.left || br.left >= h1r.right || br.bottom <= h1r.top || br.top >= h1r.bottom);
    expect(overlaps, 'button does not overlap the h1 box').toBe(false);
    const o = overflowBoxes(host);
    expect(o.host.ok, `host no horizontal overflow (${o.host.sw}/${o.host.cw})`).toBe(true);
    expect(o.shell.ok, `results-shell no horizontal overflow (${o.shell.sw}/${o.shell.cw})`).toBe(true);
    expect(o.header.ok, `list-header no horizontal overflow (${o.header.sw}/${o.header.cw})`).toBe(true);
  });

  it('at 390 px the button stacks below the title and there is no horizontal overflow', async () => {
    const host = await mount(resultsPage(), 390, 844);
    expect(await waitFor(() => !!host.querySelector('[data-testid="list-rerun-action"]'))).toBe(true);
    const h1 = host.querySelector('.list-header h1') as HTMLElement;
    const button = host.querySelector('[data-testid="list-rerun-action"]') as HTMLElement;
    const h1r = h1.getBoundingClientRect();
    const br = button.getBoundingClientRect();
    expect(br.top, 'button top at or below the h1 bottom').toBeGreaterThanOrEqual(h1r.bottom);
    const o = overflowBoxes(host);
    expect(o.host.ok, `host no horizontal overflow (${o.host.sw}/${o.host.cw})`).toBe(true);
    expect(o.shell.ok, `results-shell no horizontal overflow (${o.shell.sw}/${o.shell.cw})`).toBe(true);
    expect(o.header.ok, `list-header no horizontal overflow (${o.header.sw}/${o.header.cw})`).toBe(true);
  });

  it('at 768 px there is no horizontal overflow', async () => {
    const host = await mount(resultsPage(), 768, 900);
    expect(await waitFor(() => !!host.querySelector('[data-testid="list-rerun-action"]'))).toBe(true);
    const o = overflowBoxes(host);
    expect(o.host.ok, `host no horizontal overflow (${o.host.sw}/${o.host.cw})`).toBe(true);
    expect(o.shell.ok, `results-shell no horizontal overflow (${o.shell.sw}/${o.shell.cw})`).toBe(true);
    expect(o.header.ok, `list-header no horizontal overflow (${o.header.sw}/${o.header.cw})`).toBe(true);
  });

  it('NEGATIVE CONTROL: forcing the title row wider than the host makes the SAME predicate report overflow', async () => {
    const host = await mount(resultsPage(), 1280, 800);
    expect(await waitFor(() => !!host.querySelector('[data-testid="list-rerun-action"]'))).toBe(true);
    // clean first: the predicate says "no overflow" on the real layout
    expect(noOverflowX(host), 'host starts without overflow').toBe(true);
    const titleRow = host.querySelector('.list-title-row') as HTMLElement;
    const wide = document.createElement('div');
    wide.setAttribute('data-testid', 'forced-overflow');
    wide.style.cssText = 'flex:0 0 3000px;width:3000px;height:8px;';
    titleRow.appendChild(wide);
    // the same predicate now reports overflow for the host and for .list-header: the check can fail
    expect(overflowsX(host), `host overflows after forcing (${host.scrollWidth}/${host.clientWidth})`).toBe(true);
    const header = host.querySelector('.list-header') as HTMLElement;
    expect(overflowsX(header), `list-header overflows after forcing (${header.scrollWidth}/${header.clientWidth})`).toBe(true);
  });
});
