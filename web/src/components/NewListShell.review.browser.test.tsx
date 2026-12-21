// SPDX-License-Identifier: Apache-2.0
//
// The import review table at the real render path in a browser.
//   P1  5,000 rows: every interaction keeps tbody <= 50 rows and re-renders inside the 150 ms budget.
//   P2  1280x720 and 375x667: Commit's bounding rect is inside the viewport before any scroll and
//       after scrolling to the bottom (the sticky decision bar).
// Original to LUC Analytics.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { page } from '@vitest/browser/context';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/DataTable.css';
import '../styles/NewListShell.css';
import { ReviewView } from './NewListShell.views';
import i18n from '../lib/i18n';
import type { RecordReportItem, UploadJobStatus } from '../types/results';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn: () => boolean, timeout = 15000, interval = 20): Promise<boolean> {
  const start = performance.now();
  while (performance.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

const record = (i: number, status: 'ok' | 'error' = 'ok'): RecordReportItem => ({
  load_order: i,
  name: `Plot ${i}`,
  phase: status === 'error' ? 'parse' : 'analysis',
  status,
  error_code: status === 'error' ? 'GEOMETRY_INVALID' : null,
  explanation: status === 'error' ? 'record geometry could not be parsed' : null,
});

const RECORDS = Array.from({ length: 5000 }, (_, i) => record(i, i < 8 ? 'error' : 'ok'));

const JOB: UploadJobStatus = {
  job_id: 'job-browser',
  state: 'awaiting_commit',
  records_total: RECORDS.length,
  records_processed: RECORDS.length,
  locations_ok: 4992,
  locations_error: 8,
  report_ready: true,
  records: RECORDS,
  list_id: 'list-browser',
  run_id: null,
  list_status: 'COMPLETE',
  computed: null,
  total: null,
  code: null,
  message: null,
  detail: null,
};

const mounted: Array<{ host: HTMLElement; root: Root }> = [];

async function mountAt(width: number, height: number): Promise<HTMLElement> {
  await page.viewport(width, height);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;overflow:auto;background:#fff;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(React.createElement(ReviewView, { jobStatus: JOB, onCommit: () => {}, onDiscard: () => {} }));
  mounted.push({ host, root });
  const ok = await waitFor(() => host.querySelectorAll('tbody tr').length > 0);
  if (!ok) throw new Error(`review table did not render at ${width}x${height}`);
  await wait(50);
  return host;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  for (const m of mounted.splice(0)) {
    m.root.unmount();
    m.host.remove();
  }
});

const rowCount = (host: HTMLElement) => host.querySelectorAll('tbody tr').length;

function clickChip(host: HTMLElement, text: string): void {
  const chip = Array.from(host.querySelectorAll('.new-list-review-chips button'))
    .find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined;
  if (!chip) throw new Error(`chip ${text} not found`);
  chip.click();
}

function sortByName(host: HTMLElement): void {
  const header = Array.from(host.querySelectorAll('th button'))
    .find((b) => b.textContent?.includes(i18n.t('upload.table.name', { ns: 'lists' }))) as HTMLButtonElement | undefined;
  if (!header) throw new Error('Name sort button not found');
  header.click();
}

function typeSearch(host: HTMLElement, value: string): void {
  const input = host.querySelector('.new-list-review-search') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function measure(action: () => void, settled: () => boolean): Promise<number> {
  const start = performance.now();
  action();
  const ok = await waitFor(settled);
  if (!ok) throw new Error('interaction did not settle');
  return performance.now() - start;
}

function nameSortState(host: HTMLElement): string | null {
  const th = Array.from(host.querySelectorAll('th'))
    .find((cell) => cell.textContent?.includes(i18n.t('upload.table.name', { ns: 'lists' })));
  return th?.getAttribute('aria-sort') ?? null;
}

describe('P1 5,000 rows', () => {
  it('keeps the DOM bounded and the chip/sort interactions inside 150 ms', async () => {
    const host = await mountAt(1280, 720);
    expect(rowCount(host)).toBeLessThanOrEqual(50);

    const samples: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      samples.push(await measure(() => clickChip(host, 'All'), () => rowCount(host) === 25));
      const before = nameSortState(host);
      samples.push(await measure(() => sortByName(host), () => nameSortState(host) !== before));
      samples.push(await measure(() => clickChip(host, 'Errors'), () => rowCount(host) === 8));
    }
    expect(rowCount(host)).toBeLessThanOrEqual(50);
    samples.sort((a, b) => a - b);
    const median = samples[Math.floor(samples.length / 2)];
    expect(median, `median chip/sort interaction ${median.toFixed(1)} ms`).toBeLessThan(150);

    // The search is debounced by 150 ms by design (D9), so it is asserted to SETTLE and stay bounded,
    // not to beat the debounce it deliberately waits for.
    typeSearch(host, 'Plot 3');
    expect(await waitFor(() => rowCount(host) === 1)).toBe(true);
    expect(rowCount(host)).toBeLessThanOrEqual(50);
  });
});

describe('P2 Commit is reachable without scrolling', () => {
  it.each([[1280, 720], [375, 667]])('at %ix%i before and after scrolling to the bottom', async (width, height) => {
    const host = await mountAt(width, height);
    const commit = Array.from(host.querySelectorAll('button'))
      .find((b) => b.textContent?.includes(i18n.t('upload.commitList', { ns: 'lists' }))) as HTMLButtonElement;
    const viewport = host.getBoundingClientRect();

    const before = commit.getBoundingClientRect();
    expect(before.top).toBeGreaterThanOrEqual(viewport.top - 1);
    expect(before.bottom).toBeLessThanOrEqual(viewport.bottom + 1);

    host.scrollTop = host.scrollHeight;
    await wait(100);

    const after = commit.getBoundingClientRect();
    expect(after.top).toBeGreaterThanOrEqual(viewport.top - 1);
    expect(after.bottom).toBeLessThanOrEqual(viewport.bottom + 1);
  });
});
