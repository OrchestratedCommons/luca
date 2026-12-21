// SPDX-License-Identifier: Apache-2.0

// The choice dialog: "Update this list" or "Create a new copy" (the server's dateless name), no default,
// the run button disabled until one is chosen, the cost acknowledgement applying to both, and the chosen mode
// reaching the server with the right navigation target.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { RerunPreview } from '../types/results';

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

import { getRerunPreview, startRerun } from '../api/endpoints';
import RerunDialog from './RerunDialog';

const src = (kind: string, location: string) => ({ kind, location, version: null, updatetime: null });

const preview = (over: Partial<RerunPreview> = {}): RerunPreview => ({
  list_id: 'L1',
  name: 'Brazil 10 plots',
  new_name: 'Brazil 10 plots (2)',
  location_count: 10,
  datasets: [
    { cfg_key: 'int_dist', name: 'Disturbance alerts', original: src('local', '/d/intdist.zarr'),
      current: src('s3', 's3://gnw-monitoring-data/zarrs/intdist.date_conf.v20260906.zarr'),
      changed: true, billed: true },
  ],
  billed: ['int_dist'],
  estimate: null,
  price_label: 'AWS us-east-1 list prices',
  ...over,
});

const LocationProbe = () => {
  const { listId } = useParams();
  const location = useLocation();
  return <div data-testid="location-probe">{`${listId}${location.search}`}</div>;
};

const renderDialog = () => render(
  <MemoryRouter initialEntries={['/']}>
    <Routes>
      <Route path="/" element={<RerunDialog listId="L1" listName="Brazil 10 plots" onClose={() => {}} />} />
      <Route path="/lists/:listId" element={<LocationProbe />} />
    </Routes>
  </MemoryRouter>,
);

describe('RerunDialog choice', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
    vi.mocked(startRerun).mockResolvedValue({ list_id: 'L2', job_id: 'J1', name: 'Brazil 10 plots (2)', billed: [] });
  });

  it('shows exactly two options, the dateless copy name, and nothing preselected', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview());
    renderDialog();
    const update = (await screen.findByTestId('rerun-mode-in-place')) as HTMLInputElement;
    const copy = screen.getByTestId('rerun-mode-copy') as HTMLInputElement;
    expect(update.type).toBe('radio');
    expect(copy.type).toBe('radio');
    expect(update.checked).toBe(false);
    expect(copy.checked).toBe(false);
    expect(screen.getByText('Update this list')).toBeTruthy();
    expect(screen.getByText('Create a new copy')).toBeTruthy();
    expect(screen.getByText(/Brazil 10 plots \(2\)/)).toBeTruthy();  // the server's dateless new_name
    expect((screen.getByTestId('rerun-confirm') as HTMLButtonElement).disabled).toBe(true);
  });

  it('applies the cost acknowledgement to both options and sends the chosen mode', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview());
    renderDialog();
    const run = (await screen.findByTestId('rerun-confirm')) as HTMLButtonElement;
    await screen.findByTestId('rerun-ack');
    fireEvent.click(screen.getByTestId('rerun-ack'));
    expect(run.disabled).toBe(true);                                  // the acknowledgement alone is not enough
    fireEvent.click(screen.getByTestId('rerun-mode-in-place'));
    expect(run.disabled).toBe(false);
    fireEvent.click(run);
    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalled());
    expect(vi.mocked(startRerun).mock.calls[0][1]).toMatchObject({ acknowledge_cost: true, mode: 'in_place' });
    // Update navigates to the SAME list id, with the job
    await waitFor(() => expect(screen.getByTestId('location-probe').textContent).toBe('L1?rerun_job=J1'));
  });

  it('copy sends mode copy and navigates to the new list id', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview({ billed: [], datasets: [] }));
    renderDialog();
    const run = (await screen.findByTestId('rerun-confirm')) as HTMLButtonElement;
    await screen.findByTestId('rerun-mode-copy');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    expect(run.disabled).toBe(false);
    fireEvent.click(run);
    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalled());
    expect(vi.mocked(startRerun).mock.calls[0][1]).toMatchObject({ mode: 'copy' });
    await waitFor(() => expect(screen.getByTestId('location-probe').textContent).toBe('L2?rerun_job=J1'));
  });

  it('control: the run button does nothing until a mode is chosen', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview({ billed: [], datasets: [] }));
    renderDialog();
    const run = (await screen.findByTestId('rerun-confirm')) as HTMLButtonElement;
    await screen.findByTestId('rerun-mode-in-place');
    expect(run.disabled).toBe(true);
    fireEvent.click(run);
    expect(vi.mocked(startRerun)).not.toHaveBeenCalled();
  });
});
