// SPDX-License-Identifier: Apache-2.0

// The results page's processing-time line (a finished list's run duration, in the browser's local time)
// and the live counter a rerun's poll drives (0 of N -> k of N without a reload). en exact, and every locale
// carries the new key with the en placeholders.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { ListMeta, UploadJobStatus } from '../types/results';
import en from '../locales/en/lists.json';
import es from '../locales/es/lists.json';
import fr from '../locales/fr/lists.json';
import id from '../locales/id/lists.json';
import pt from '../locales/pt/lists.json';

vi.mock('../api/endpoints', () => ({
  getLists: vi.fn(),
  renameList: vi.fn(),
  deleteList: vi.fn(),
  getExportUrl: vi.fn(() => '/api/lists/any/export?analysis=post2020'),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn(() => 'Export failed.'),
  getUploadJobStatus: vi.fn(),
  getRerunPreview: vi.fn(),
  startRerun: vi.fn(),
  getAlerts: vi.fn(() => Promise.resolve({ window: null })),
}));

vi.mock('./PostTab', () => ({ default: () => <div data-testid="post-tab" /> }));
vi.mock('./AlertsTab', () => ({ default: () => <div data-testid="alerts-tab" /> }));

import { getLists, getUploadJobStatus } from '../api/endpoints';
import ResultsShell from './ResultsShell';

// The assertion states the exact wall-clock string for the browser's local timezone. `vi.hoisted` runs ahead of
// this file's imports, so TZ is pinned before any module (or test) constructs a Date: the assertion cannot depend
// on the machine's ambient timezone.
vi.hoisted(() => { process.env.TZ = 'America/Los_Angeles'; });

const list = (over: Partial<ListMeta> = {}): ListMeta => ({
  list_id: 'L1', name: 'Brazil 10 plots', location_count: 10, commodity: 'soy', analyses: ['post2020', 'alerts'],
  last_run: '2026-07-29T07:50:15', created_at: '2026-07-29T07:50:15', status: 'COMPLETE', computed: 10, total: 10,
  run_started_at: null, run_finished_at: null, data_used: null, newer_data_available: false, s3_reads: null, ...over,
});

const jobStatus = (over: Partial<UploadJobStatus> = {}): UploadJobStatus => ({
  job_id: 'J1', state: 'analysing', records_total: 5, records_processed: 3, locations_ok: null, locations_error: null,
  report_ready: false, records: null, list_id: 'L1', run_id: null, list_status: 'INCOMPLETE',
  computed: null, total: null, code: null, message: null, detail: null, ...over,
});

const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/lists/:listId" element={<ResultsShell />} /></Routes>
  </MemoryRouter>,
);

describe('List page processing time', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('states the run duration and the local clock span for a finished list (processing time, en exact)', async () => {
    vi.mocked(getLists).mockResolvedValue([list({
      run_started_at: '2026-10-07T21:21:45Z', run_finished_at: '2026-10-07T21:41:32Z',
    })]);
    renderAt('/lists/L1');
    expect((await screen.findByTestId('list-processing-time')).textContent)
      .toBe('Processing time 19 min 47 s (14:21-14:41)');
  });

  it('shows nothing when the finish instant was never recorded (processing time)', async () => {
    vi.mocked(getLists).mockResolvedValue([list({
      run_started_at: '2026-10-07T21:21:45Z', run_finished_at: null,
    })]);
    renderAt('/lists/L1');
    await screen.findByTestId('list-rerun-action');
    expect(screen.queryByTestId('list-processing-time')).toBeNull();
  });

  it('shows nothing while the list is INCOMPLETE (processing time)', async () => {
    vi.mocked(getLists).mockResolvedValue([list({
      status: 'INCOMPLETE', computed: 1, total: 10,
      run_started_at: '2026-10-07T21:21:45Z', run_finished_at: '2026-10-07T21:41:32Z',
    })]);
    renderAt('/lists/L1');
    await screen.findByTestId('list-incomplete-note');
    expect(screen.queryByTestId('list-processing-time')).toBeNull();
  });

  it('shows nothing when the finish instant precedes the start (processing time)', async () => {
    vi.mocked(getLists).mockResolvedValue([list({
      run_started_at: '2026-10-07T21:41:32Z', run_finished_at: '2026-10-07T21:21:45Z',
    })]);
    renderAt('/lists/L1');
    await screen.findByTestId('list-rerun-action');
    expect(screen.queryByTestId('list-processing-time')).toBeNull();
  });

  it('formats 45 s under a minute and 3,725 s as hours and minutes (processing time)', async () => {
    vi.mocked(getLists).mockResolvedValue([list({
      run_started_at: '2026-10-07T21:21:45Z', run_finished_at: '2026-10-07T21:22:30Z',
    })]);
    const first = renderAt('/lists/L1');
    expect((await screen.findByTestId('list-processing-time')).textContent).toContain('Processing time 45 s');
    first.unmount();

    vi.mocked(getLists).mockResolvedValue([list({
      run_started_at: '2026-10-07T21:21:45Z', run_finished_at: '2026-10-07T22:23:50Z',
    })]);
    renderAt('/lists/L1');
    expect((await screen.findByTestId('list-processing-time')).textContent).toContain('Processing time 1 h 2 min');
  });

  it('every locale carries the processing time key with the en placeholders (processing time)', () => {
    const placeholders = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join(',');
    const want = placeholders(en.rerun.processingTime);
    expect(want).toBe('{{elapsed}},{{end}},{{start}}');
    for (const loc of [es, fr, id, pt]) {
      expect(loc.rerun.processingTime).not.toBe(en.rerun.processingTime);
      expect(placeholders(loc.rerun.processingTime)).toBe(want);
    }
  });
});

describe('List page live counter during a rerun', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('the counter advances from the poll during a rerun, without a reload (counter)', async () => {
    vi.mocked(getLists).mockResolvedValue([list({ status: 'INCOMPLETE', computed: 0, total: 5 })]);
    vi.mocked(getUploadJobStatus).mockResolvedValue(jobStatus({ records_processed: 3, records_total: 5 }));
    renderAt('/lists/L1?rerun_job=J1');
    await waitFor(() =>
      expect(screen.getByTestId('list-incomplete-note').textContent).toContain('3 of 5'));
    // The list row itself still says 0 of 5 — the page shows the LATEST count it has received, not a reload.
    expect(vi.mocked(getLists)).toHaveBeenCalledTimes(1);
  });
});
