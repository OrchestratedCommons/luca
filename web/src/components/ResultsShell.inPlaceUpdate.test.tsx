// SPDX-License-Identifier: Apache-2.0

// An in-place update on the results page: the previous run is shown and labelled as such, with the job's
// honest progress; the label and progress clear when the update finishes; a failure keeps the previous results. And
// the Lists row of that list carries an updating marker.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { ListMeta, RerunPreview, UploadJobState, UploadJobStatus } from '../types/results';
import en from '../locales/en/lists.json';
import es from '../locales/es/lists.json';
import fr from '../locales/fr/lists.json';
import id from '../locales/id/lists.json';
import pt from '../locales/pt/lists.json';

vi.mock('../api/endpoints', () => ({
  getDatasetProfiles: vi.fn(() => Promise.resolve(null)),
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

import { getLists, getRerunPreview, getUploadJobStatus, startRerun } from '../api/endpoints';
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

const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/lists/:listId" element={<ResultsShell />} /></Routes>
  </MemoryRouter>,
);

const updatingList = () => list({ update_in_progress: { job_id: 'J1', done: 2, total: 4 } });

const rerunPreview = (): RerunPreview => ({
  list_id: 'L1', name: 'Brazil 10 plots', new_name: 'Brazil 10 plots (2)', location_count: 10,
  datasets: [], billed: [], estimate: null, price_label: 'AWS us-east-1 list prices',
});

describe('Results page during an in-place update', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('shows the previous run labelled with its date and the honest k of N, opened WITHOUT ?rerun_job=', async () => {
    vi.mocked(getLists).mockResolvedValue([updatingList()]);
    vi.mocked(getUploadJobStatus).mockResolvedValue(jobStatus({ records_processed: 2, records_total: 4 }));
    renderAt('/lists/L1');

    const label = await screen.findByTestId('list-previous-run');
    const date = new Date('2026-07-29T07:50:15').toLocaleDateString('en');
    expect(label.textContent).toBe(`Showing the previous run, processed ${date}.`);
    expect((await screen.findByTestId('list-update-progress')).textContent).toBe(
      'Updating this list: 2 of 4 locations analyzed.');
    // the poll was driven by the list's own update, not by a query param
    await waitFor(() => expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledWith('J1'));
    // the in-place progress is NOT the incomplete-placeholder note
    expect(screen.queryByTestId('list-incomplete-note')).toBeNull();
  });

  it('clears the label and progress when the update finishes (the list is re-read)', async () => {
    vi.mocked(getLists)
      .mockResolvedValueOnce([updatingList()])
      .mockResolvedValue([list({ update_in_progress: null })]);
    vi.mocked(getUploadJobStatus).mockResolvedValue(jobStatus({ state: 'done', records_processed: 4, records_total: 4 }));
    renderAt('/lists/L1');

    await screen.findByTestId('list-previous-run');
    await waitFor(() => expect(vi.mocked(getLists).mock.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.queryByTestId('list-previous-run')).toBeNull());
    expect(screen.queryByTestId('list-update-progress')).toBeNull();
  });

  it('shows the failure and keeps the previous-run label after the re-read clears update_in_progress', async () => {
    // The backend clears update_in_progress the moment the job is terminal, so the re-read row carries null.
    // The pinned failed job must still render the in-place failure line and keep the previous-run label; the
    // copy-path line must not be what shows.
    vi.mocked(getLists)
      .mockResolvedValueOnce([updatingList()])
      .mockResolvedValue([list({ update_in_progress: null })]);
    vi.mocked(getUploadJobStatus).mockResolvedValue(jobStatus({ state: 'error', message: 'engine down' }));
    renderAt('/lists/L1');

    await waitFor(() => expect(vi.mocked(getLists).mock.calls.length).toBeGreaterThanOrEqual(2));
    const failed = await screen.findByTestId('list-update-failed');
    expect(failed.textContent).toBe('This update did not finish: engine down. The previous results are kept.');
    expect(await screen.findByTestId('list-previous-run')).toBeTruthy();
    expect(screen.queryByTestId('list-rerun-status')).toBeNull();
  });

  it('starts an in-place update from the page and shows the label and progress WITHOUT a reload', async () => {
    // the list is re-read after the run starts: first the pre-run row, then the row carrying update_in_progress
    vi.mocked(getLists)
      .mockResolvedValueOnce([list({ update_in_progress: null })])
      .mockResolvedValue([updatingList()]);
    vi.mocked(getRerunPreview).mockResolvedValue(rerunPreview());
    vi.mocked(startRerun).mockResolvedValue({ list_id: 'L1', job_id: 'J1', name: 'Brazil 10 plots', billed: [] });
    vi.mocked(getUploadJobStatus).mockResolvedValue(jobStatus({ records_processed: 2, records_total: 4 }));
    renderAt('/lists/L1');

    fireEvent.click(await screen.findByTestId('list-rerun-action'));
    fireEvent.click(await screen.findByTestId('rerun-mode-in-place'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));

    // the SAME list id is navigated to with ?rerun_job=J: the param change (not a listId change) must start the
    // poll and re-read the list, so the previous-run label and the honest k of N appear with no manual reload
    expect((await screen.findByTestId('list-previous-run')).textContent).toContain('Showing the previous run');
    await waitFor(() => expect(screen.getByTestId('list-update-progress').textContent)
      .toBe('Updating this list: 2 of 4 locations analyzed.'));
    await waitFor(() => expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledWith('J1'));
    expect(vi.mocked(startRerun).mock.calls[0][1]).toMatchObject({ mode: 'in_place' });
    expect(vi.mocked(getLists).mock.calls.length).toBeGreaterThanOrEqual(2);   // re-read by the page, not a reload
  });

  it('treats a discarded/interrupted terminal state as terminal and re-reads the list', async () => {
    vi.mocked(getLists)
      .mockResolvedValueOnce([updatingList()])
      .mockResolvedValue([list({ update_in_progress: null })]);
    // not an in-flight state: the poll must stop and the list be re-read, clearing the previous-run label
    vi.mocked(getUploadJobStatus).mockResolvedValue(
      jobStatus({ state: 'discarded' as unknown as UploadJobState, records_processed: 2, records_total: 4 }));
    renderAt('/lists/L1');

    await screen.findByTestId('list-previous-run');
    await waitFor(() => expect(vi.mocked(getLists).mock.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.queryByTestId('list-previous-run')).toBeNull());
    expect(screen.queryByTestId('list-update-progress')).toBeNull();
    const polls = vi.mocked(getUploadJobStatus).mock.calls.length;
    await new Promise((r) => setTimeout(r, 120));                              // no further 2s poll cycle
    expect(vi.mocked(getUploadJobStatus).mock.calls.length).toBe(polls);
  });

  it('re-reads the list when the job ends error with a discarded/interrupted code', async () => {
    // The re-read row mirrors the backend: update_in_progress is gone once the job is terminal
    vi.mocked(getLists)
      .mockResolvedValueOnce([updatingList()])
      .mockResolvedValue([list({ update_in_progress: null })]);
    // the API surfaces the jobstore's discarded/interrupted as state 'error' plus the named code
    vi.mocked(getUploadJobStatus).mockResolvedValue(
      jobStatus({ state: 'error', code: 'INTERRUPTED', message: 'interrupted at restart' }));
    renderAt('/lists/L1');

    // wait for the poll-driven re-read to settle before asserting the failure is on screen
    await waitFor(() => expect(vi.mocked(getLists).mock.calls.length).toBeGreaterThanOrEqual(2));
    const failed = await screen.findByTestId('list-update-failed');
    expect(failed.textContent).toContain('interrupted at restart');
  });

  it('shows the copy-path failure line for a COPY failure, never the in-place message', async () => {
    // a copy's placeholder is INCOMPLETE while the run is in flight, so this is never the in-place case; the
    // copy-path rerun.failed line must still render
    vi.mocked(getLists).mockResolvedValue([list({
      list_id: 'L2', name: 'Brazil 10 plots (2)', status: 'INCOMPLETE', computed: 0, total: 4,
      update_in_progress: { job_id: 'J2', done: 0, total: 4 },
    })]);
    vi.mocked(getUploadJobStatus).mockResolvedValue(
      jobStatus({ job_id: 'J2', list_id: 'L2', state: 'error', list_status: 'INCOMPLETE', message: 'engine down' }));
    renderAt('/lists/L2?rerun_job=J2');

    const status = await screen.findByTestId('list-rerun-status');
    expect(status.textContent).toBe('This run did not finish: engine down');
    expect(screen.queryByTestId('list-update-failed')).toBeNull();
    expect(screen.queryByTestId('list-previous-run')).toBeNull();
  });
});

describe('in-place update strings in every locale', () => {
  const KEYS = [
    'rerun.intro', 'rerun.modeLegend', 'rerun.modeUpdate', 'rerun.modeUpdateHint',
    'rerun.modeCopy', 'rerun.modeCopyHint', 'rerun.previousRun', 'rerun.updateProgress',
    'rerun.updateFailed', 'table.updating', 'table.updatingTitle',
  ] as const;
  const placeholders = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join(',');

  it('every new string exists in all five locales with en placeholders', () => {
    const bundles: Record<string, any> = { en, es, fr, id, pt };
    for (const key of KEYS) {
      const [ns, leaf] = key.split('.');
      const enText = (en as any)[ns][leaf] as string;
      for (const lng of ['es', 'fr', 'id', 'pt']) {
        const text = (bundles[lng] as any)[ns][leaf] as string | undefined;
        expect(text, `${lng} is missing ${key}`).toBeTruthy();
        expect(placeholders(text as string), `${lng} placeholders for ${key}`).toBe(placeholders(enText));
      }
    }
  });

  it('translates the new strings rather than mirroring English', () => {
    for (const key of KEYS) {
      const [ns, leaf] = key.split('.');
      const enText = (en as any)[ns][leaf] as string;
      for (const lng of ['es', 'fr', 'id', 'pt']) {
        const text = (lng === 'es' ? es : lng === 'fr' ? fr : lng === 'id' ? id : pt) as any;
        expect(text[ns][leaf], `${lng} ${key}`).not.toBe(enText);
      }
    }
  });
});
