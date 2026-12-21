// SPDX-License-Identifier: Apache-2.0

// "Run again with current data" is hidden exactly while an in-place update is running (the
// page renders `list-update-progress`, i.e. updateProgress && !error). It is visible when the update finished, when
// it failed, when there is no update, and for a copy rerun whose `list-rerun-status` line is shown.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { ListMeta, UploadJobStatus } from '../types/results';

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

const list = (over: Partial<ListMeta> = {}): ListMeta => ({
  list_id: 'L1', name: 'Brazil 10 plots', location_count: 10, commodity: 'soy', analyses: ['post2020', 'alerts'],
  last_run: '2026-07-29T07:50:15', created_at: '2026-06-01T09:00:00', status: 'COMPLETE', computed: 10, total: 10,
  data_used: null, newer_data_available: true, s3_reads: null, update_in_progress: null, ...over,
});

const jobStatus = (over: Partial<UploadJobStatus> = {}): UploadJobStatus => ({
  job_id: 'J1', state: 'analysing', records_total: 4, records_processed: 2, locations_ok: null, locations_error: null,
  report_ready: false, records: null, list_id: 'L1', run_id: null, list_status: 'COMPLETE',
  computed: null, total: null, code: null, message: null, detail: null, ...over,
});

const updatingList = () => list({ update_in_progress: { job_id: 'J1', done: 2, total: 4 } });

const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/lists/:listId" element={<ResultsShell />} /></Routes>
  </MemoryRouter>,
);

describe('Results header run-again button visibility', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('RUNNING: the progress line is present and the button is absent', async () => {
    vi.mocked(getLists).mockResolvedValue([updatingList()]);
    vi.mocked(getUploadJobStatus).mockResolvedValue(jobStatus({ state: 'analysing', records_processed: 2, records_total: 4 }));
    renderAt('/lists/L1');

    expect(await screen.findByTestId('list-update-progress')).toBeTruthy();
    expect(screen.queryByTestId('list-rerun-action')).toBeNull();
  });

  it('FINISHED: the button returns once the poll is done and the list is re-read without update_in_progress', async () => {
    vi.mocked(getLists)
      .mockResolvedValueOnce([updatingList()])
      .mockResolvedValue([list({ update_in_progress: null })]);
    vi.mocked(getUploadJobStatus).mockResolvedValue(jobStatus({ state: 'done', records_processed: 4, records_total: 4 }));
    renderAt('/lists/L1');

    await screen.findByTestId('list-update-progress');
    await waitFor(() => expect(vi.mocked(getLists).mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(await screen.findByTestId('list-rerun-action')).toBeTruthy();
    expect(screen.queryByTestId('list-update-progress')).toBeNull();
  });

  it('FAILED: the failure line is present and the button is present', async () => {
    // The terminal poll re-reads the list, and the page shows Loading while it does. The re-read is
    // held open here and released inside act(), so the assertions read the settled page after the
    // re-read, never the instant between the failure render and the reload.
    let releaseReread!: (lists: ListMeta[]) => void;
    vi.mocked(getLists)
      .mockResolvedValueOnce([updatingList()])
      .mockImplementationOnce(() => new Promise<ListMeta[]>((resolve) => { releaseReread = resolve; }));
    vi.mocked(getUploadJobStatus).mockResolvedValue(jobStatus({ state: 'error', message: 'engine down' }));
    renderAt('/lists/L1');

    await waitFor(() => expect(vi.mocked(getLists)).toHaveBeenCalledTimes(2));
    await act(async () => { releaseReread([list({ update_in_progress: null })]); });

    expect(screen.getByTestId('list-update-failed')).toBeTruthy();
    expect(screen.getByTestId('list-rerun-action')).toBeTruthy();
  });

  it('NO UPDATE: the button is present', async () => {
    vi.mocked(getLists).mockResolvedValue([list({ update_in_progress: null })]);
    renderAt('/lists/L1');

    expect(await screen.findByTestId('list-rerun-action')).toBeTruthy();
    expect(screen.queryByTestId('list-update-progress')).toBeNull();
  });

  it('COPY rerun in flight: the copy status line is shown and the button stays present', async () => {
    vi.mocked(getLists).mockResolvedValue([list({
      list_id: 'L2', name: 'Brazil 10 plots (2)', status: 'INCOMPLETE', computed: 0, total: 4,
      update_in_progress: { job_id: 'J2', done: 0, total: 4 },
    })]);
    vi.mocked(getUploadJobStatus).mockResolvedValue(
      jobStatus({ job_id: 'J2', list_id: 'L2', state: 'analysing', list_status: 'INCOMPLETE', records_processed: 1, records_total: 4 }));
    renderAt('/lists/L2?rerun_job=J2');

    expect(await screen.findByTestId('list-rerun-status')).toBeTruthy();
    expect(screen.getByTestId('list-rerun-action')).toBeTruthy();
    expect(screen.queryByTestId('list-update-progress')).toBeNull();
  });
});
