// SPDX-License-Identifier: Apache-2.0

// "Run again with current data": the dialog copy (en exact), the billed acknowledgement guard, the
// "Newer data available" marker on the Lists table and the measured-reads line on the list page.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { ListMeta, RerunPreview } from '../types/results';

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

import { getLists, getRerunPreview, startRerun, getUploadJobStatus } from '../api/endpoints';
import RerunDialog from './RerunDialog';
import ListsTable from './ListsTable';
import ResultsShell from './ResultsShell';

const renderDialog = (el: React.ReactElement) => render(<MemoryRouter>{el}</MemoryRouter>);

const src = (kind: string, location: string, updatetime: string | null = null) =>
  ({ kind, location, version: null, updatetime });

function preview(over: Partial<RerunPreview> = {}): RerunPreview {
  return {
    list_id: 'L1',
    name: 'Brazil 10 plots',
    new_name: 'Brazil 10 plots',
    location_count: 10,
    datasets: [
      { cfg_key: 'pixel_area', name: 'Pixel area', original: src('local', '/d/pa.zarr'), current: src('local', '/d/pa.zarr'), changed: false, billed: false },
      { cfg_key: 'int_dist', name: 'Disturbance alerts', original: src('local', '/d/v3/intdist.zarr'),
        current: src('s3', 's3://gnw-monitoring-data/zarrs/intdist.date_conf.v20260906.zarr', '2026-09-06T00:00:00Z'), changed: true, billed: true },
    ],
    billed: ['int_dist'],
    estimate: null,
    price_label: 'AWS us-east-1 list prices',
    ...over,
  };
}

const list = (over: Partial<ListMeta> = {}): ListMeta => ({
  list_id: 'L1', name: 'Brazil 10 plots', location_count: 10, commodity: 'soy', analyses: ['post2020', 'alerts'],
  last_run: '2026-07-29T07:50:15', created_at: '2026-07-29T07:50:15', status: 'COMPLETE', computed: 10, total: 10,
  data_used: null, newer_data_available: false, s3_reads: null, ...over,
});

describe('RerunDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('shows the exact en copy, the grid row and newer summary, the billed names and "cost unknown" before a measurement', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview({
      dataset_rows: [
        { dataset: 'pixel_area', group: 'main', marked: false, reason: 'local',
          current_edition: '/d/pa.zarr', list_edition: null, last_edition: '/d/pa.zarr', last_date: '2026-07-08',
          this_edition: '/d/pa.zarr', this_date: '2026-07-08', newer: false, from: 'local' },
        { dataset: 'int_dist', group: 'main', marked: true, reason: null,
          current_edition: 's3://gnw-monitoring-data/zarrs/intdist.date_conf.v20260906.zarr',
          list_edition: 's3://gnw-monitoring-data/zarrs/intdist.date_conf.v20260906.zarr',
          last_edition: '/d/v3/intdist.zarr', last_date: '2026-06-30',
          this_edition: 's3://gnw-monitoring-data/zarrs/intdist.date_conf.v20260906.zarr',
          this_date: '2026-09-06', newer: true, from: 's3' },
      ],
    }));
    renderDialog(<RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} onStarted={() => {}} />);
    expect(await screen.findByText('Brazil 10 plots has 10 locations.')).toBeTruthy();
    expect(screen.getByText('Run Brazil 10 plots again?')).toBeTruthy();
    expect(screen.getByTestId('rerun-dataset-row-int_dist')).toBeTruthy();
    expect(screen.getByTestId('rerun-newer-summary').textContent).toBe(
      '1 dataset is newer than in the last run: Disturbance alerts.');
    expect(screen.getByText('1 dataset is read from WRI online and billed to your AWS account.')).toBeTruthy();
    expect(screen.getByTestId('rerun-estimate').textContent).toBe('Cost unknown until a first run is measured.');
    expect(screen.getByText('I understand this run is billed to my AWS account.')).toBeTruthy();
  });

  it('keeps "Run again" disabled until the billed run is acknowledged, then sends the acknowledgement', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview());
    vi.mocked(startRerun).mockResolvedValue({ list_id: 'L2', job_id: 'J2', name: 'x', billed: ['int_dist'] });
    const onStarted = vi.fn();
    renderDialog(<RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} onStarted={onStarted} />);
    const run = (await screen.findByTestId('rerun-confirm')) as HTMLButtonElement;
    await waitFor(() => expect(screen.getByTestId('rerun-ack')).toBeTruthy());
    expect(run.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('rerun-ack'));
    expect(run.disabled).toBe(true);                     // still needs a mode
    fireEvent.click(screen.getByTestId('rerun-mode-in-place'));
    expect(run.disabled).toBe(false);
    fireEvent.click(run);
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith({ list_id: 'L2', job_id: 'J2', name: 'x', billed: ['int_dist'] }));
    expect(vi.mocked(startRerun).mock.calls[0][1].acknowledge_cost).toBe(true);
    expect(vi.mocked(startRerun).mock.calls[0][1].mode).toBe('in_place');
  });

  it('with every dataset the same and nothing billed: the same-edition line, no acknowledgement, button enabled', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview({
      datasets: [{ cfg_key: 'pixel_area', name: 'Pixel area', original: src('local', '/a'), current: src('local', '/a'), changed: false, billed: false }],
      billed: [],
      will_read_list: false,
      dataset_rows: [
        { dataset: 'pixel_area', group: 'main', marked: false, reason: 'local',
          current_edition: '/a', list_edition: null, last_edition: '/a', last_date: '2026-07-08',
          this_edition: '/a', this_date: '2026-07-08', newer: false, from: 'local' },
      ],
    }));
    renderDialog(<RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} onStarted={() => {}} />);
    expect((await screen.findByTestId('rerun-same-summary')).textContent).toBe(
      'Every dataset is the same edition as in the last run, by the Global Settings.');
    expect(screen.queryByTestId('rerun-ack')).toBeNull();
    const run = screen.getByTestId('rerun-confirm') as HTMLButtonElement;
    expect(run.disabled).toBe(true);                     // no mode is preselected
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    expect(run.disabled).toBe(false);
  });

  it('renders the measured estimate as an "about" line', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview({
      estimate: { bytes: 5 * 1024 * 1024, requests: 120, by_op: { GET: 100, HEAD: 10, LIST: 10 }, cost_usd: 0.00053,
                  price_label: 'AWS us-east-1 list prices', datasets: [] },
    }));
    renderDialog(<RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} onStarted={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('rerun-estimate').textContent).toBe(
      'Analysis: about 5 MB in 120 requests, about $0.0005 at AWS list prices. Viewing maps adds a little.'));
  });

  it.each(['es', 'fr', 'id', 'pt'] as const)('every rerun key is translated for %s (never the English text)', (lng) => {
    const en = i18n.getResourceBundle('en', 'lists').rerun as Record<string, string>;
    const other = i18n.getResourceBundle(lng, 'lists').rerun as Record<string, string>;
    expect(Object.keys(other)).toEqual(Object.keys(en));
    for (const k of Object.keys(en)) {
      expect(other[k], k).not.toBe(en[k]);
    }
  });
});

describe('Run again row last_from note, same label and local chip', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('shows the approved note only when the last run read this computer and this run will not', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview({
      will_read_list: false,
      dataset_rows: [
        { dataset: 'int_dist', group: 'main', marked: true, reason: null,
          current_edition: 's3://gnw/int', list_edition: 's3://gnw/int', last_edition: '/local/int',
          last_date: '2026-06-30', this_edition: 's3://gnw/int', this_date: '2026-09-06',
          newer: false, from: 's3', last_from: 'local' },
        { dataset: 'pixel_area', group: 'main', marked: false, reason: 'local',
          current_edition: '/local/pa', list_edition: null, last_edition: '/local/pa',
          last_date: '2026-07-08', this_edition: '/local/pa', this_date: '2026-07-08',
          newer: false, from: 'local', last_from: 'local' },
        { dataset: 'sbtn_area', group: 'main', marked: true, reason: null,
          current_edition: 's3://gnw/sb', list_edition: 's3://gnw/sb', last_edition: 's3://gnw/sb',
          last_date: '2026-07-08', this_edition: 's3://gnw/sb', this_date: '2026-07-08',
          newer: false, from: 's3', last_from: null },
        { dataset: 'jrc_area', group: 'main', marked: true, reason: null,
          current_edition: 's3://gnw/jr', list_edition: 's3://gnw/jr', last_edition: 's3://gnw/jr',
          last_date: '2026-07-08', this_edition: 's3://gnw/jr', this_date: '2026-07-08',
          newer: false, from: 's3' },
      ],
    }));
    renderDialog(<RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} onStarted={() => {}} />);
    await screen.findByTestId('rerun-dataset-grid');
    expect(screen.getByTestId('rerun-dataset-dataset-int_dist').textContent)
      .toContain(i18n.t('rerun.latest.rowLastLocal', { ns: 'lists' }));
    expect(screen.getByTestId('rerun-dataset-dataset-pixel_area').textContent)
      .not.toContain(i18n.t('rerun.latest.rowLastLocal', { ns: 'lists' }));
    expect(screen.getByTestId('rerun-dataset-dataset-sbtn_area').textContent)
      .not.toContain(i18n.t('rerun.latest.rowLastLocal', { ns: 'lists' }));
    expect(screen.getByTestId('rerun-dataset-dataset-jrc_area').textContent)
      .not.toContain(i18n.t('rerun.latest.rowLastLocal', { ns: 'lists' }));

    const sameLabel = i18n.t('rerun.latest.symSameLastRun', { ns: 'lists' });
    const sameKey = screen.getByTestId('rerun-dataset-key-same');
    expect(within(sameKey).getByText(sameLabel).textContent).toBe(sameLabel);
    const sameChip = screen.getByTestId('rerun-dataset-next-int_dist')
      .querySelector('.dataset-status-symbol-same');
    expect(sameChip?.getAttribute('aria-label')).toBe(sameLabel);

    const localChip = screen.getByTestId('rerun-dataset-from-pixel_area')
      .querySelector('.dataset-status-symbol-local');
    expect(localChip).toBeTruthy();
  });
});

describe('Lists table marker + menu', () => {
  beforeEach(() => vi.resetAllMocks());

  it('shows "Newer data available" only on lists whose run used older sources', async () => {
    vi.mocked(getLists).mockResolvedValue([
      list({ list_id: 'OLD', name: 'Old', newer_data_available: true }),
      list({ list_id: 'NEW', name: 'New', newer_data_available: false }),
    ]);
    render(<MemoryRouter><ListsTable /></MemoryRouter>);
    expect(await screen.findByTestId('list-newer-data-OLD')).toBeTruthy();
    expect(screen.getByTestId('list-newer-data-OLD').textContent).toBe('Newer data available');
    expect(screen.queryByTestId('list-newer-data-NEW')).toBeNull();
  });

  it('the row menu offers "Run again with current data" and opens the dialog for that list', async () => {
    vi.mocked(getLists).mockResolvedValue([list()]);
    vi.mocked(getRerunPreview).mockResolvedValue(preview());
    render(<MemoryRouter><ListsTable /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '⋯' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Run again with current data' }));
    expect(await screen.findByTestId('rerun-dialog')).toBeTruthy();
    expect(vi.mocked(getRerunPreview).mock.calls[0][0]).toBe('L1');
  });
});

describe('List page', () => {
  beforeEach(() => vi.resetAllMocks());

  const renderAt = (path: string) => render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/lists/:listId" element={<ResultsShell />} /></Routes>
    </MemoryRouter>,
  );

  it('states what the run read from WRI online, costed, once the list is finished', async () => {
    vi.mocked(getLists).mockResolvedValue([list({
      s3_reads: { requests: 1234, bytes: 3 * 1024 * 1024, cost_usd: 0.0123, price_label: 'AWS us-east-1 list prices', datasets: [] },
    })]);
    renderAt('/lists/L1');
    expect((await screen.findByTestId('list-s3-reads')).textContent).toBe(
      'Read from WRI online: 3 MB in 1,234 requests, about $0.01 at AWS list prices.');
    expect(screen.getByTestId('list-rerun-action').textContent).toBe('Run again with current data');
  });

  it('control: no line when nothing was read from S3, and none while the list is unfinished', async () => {
    vi.mocked(getLists).mockResolvedValue([
      list({ list_id: 'A' }),
      list({ list_id: 'B', status: 'INCOMPLETE', computed: 0, total: 10,
             s3_reads: { requests: 5, bytes: 10, cost_usd: 0, price_label: 'x', datasets: [] } }),
    ]);
    const a = renderAt('/lists/A');
    await screen.findByTestId('list-rerun-action');
    expect(screen.queryByTestId('list-s3-reads')).toBeNull();
    a.unmount();
    renderAt('/lists/B');
    await screen.findByTestId('list-rerun-action');
    expect(screen.queryByTestId('list-s3-reads')).toBeNull();
  });

  it('follows the new list\'s run (?rerun_job=) and re-reads the list when it is done', async () => {
    vi.mocked(getLists)
      .mockResolvedValueOnce([list({ list_id: 'L2', status: 'INCOMPLETE', computed: 0, total: 10 })])
      .mockResolvedValue([list({ list_id: 'L2' })]);
    vi.mocked(getUploadJobStatus).mockResolvedValue({ state: 'done', records_total: 10, records_processed: 10 } as never);
    renderAt('/lists/L2?rerun_job=J2');
    await waitFor(() => expect(vi.mocked(getUploadJobStatus)).toHaveBeenCalledWith('J2'));
    await waitFor(() => expect(vi.mocked(getLists).mock.calls.length).toBeGreaterThanOrEqual(2));
  });
});
