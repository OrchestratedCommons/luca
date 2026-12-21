// SPDX-License-Identifier: Apache-2.0

// "Add emissions factors": the run-again dialog in its add-an-analysis form. It is always in place (no mode choice),
// the preview is asked with add_analyses=ef and shows the ef pass's cost, and the start carries add_analyses.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { RerunPreview } from '../types/results';

vi.mock('../api/endpoints', () => ({ getDatasetProfiles: vi.fn(() => Promise.resolve(null)), getRerunPreview: vi.fn(), startRerun: vi.fn() }));

import { getRerunPreview, startRerun } from '../api/endpoints';
import RerunDialog from './RerunDialog';

const preview: RerunPreview = {
  list_id: 'L1', name: 'Brazil 10 plots', new_name: 'Brazil 10 plots (2)', location_count: 10,
  datasets: [{ cfg_key: 'emis_co2', name: 'CO2 emissions per loss pixel', original: null,
    current: { kind: 's3', location: 's3://b/emis_co2.zarr', version: null, updatetime: null }, changed: null, billed: true }],
  billed: ['emis_co2'],
  estimate: { bytes: 5_000_000, requests: 120, by_op: {}, cost_usd: 0.02, price_label: 'p', datasets: [] },
  price_label: 'AWS us-east-1 list prices',
};

const Probe = () => {
  const { listId } = useParams();
  return <div data-testid="probe">{`${listId}${useLocation().search}`}</div>;
};

const renderDialog = () => render(
  <MemoryRouter initialEntries={['/']}>
    <Routes>
      <Route path="/" element={<RerunDialog listId="L1" listName="Brazil 10 plots" addAnalyses={['ef']} onClose={() => {}} />} />
      <Route path="/lists/:listId" element={<Probe />} />
    </Routes>
  </MemoryRouter>,
);

describe('RerunDialog add emissions factors', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
    vi.mocked(getRerunPreview).mockResolvedValue(preview);
    vi.mocked(startRerun).mockResolvedValue({ list_id: 'L1', job_id: 'J9', name: 'Brazil 10 plots', billed: ['emis_co2'] });
  });

  it('asks the ef-only preview, has no mode choice and shows the cost to acknowledge', async () => {
    renderDialog();
    expect(await screen.findByTestId('rerun-estimate')).toBeTruthy();
    expect(vi.mocked(getRerunPreview)).toHaveBeenCalledWith('L1', ['ef']);
    expect(screen.queryByTestId('rerun-mode')).toBeNull();
    expect(screen.getByTestId('rerun-add-note')).toBeTruthy();
    expect(screen.getByText('Add emissions factors to Brazil 10 plots?')).toBeTruthy();
    const run = screen.getByTestId('rerun-confirm') as HTMLButtonElement;
    expect(run.disabled).toBe(true);                         // billed: the acknowledgement comes first
    fireEvent.click(screen.getByTestId('rerun-ack'));
    expect(run.disabled).toBe(false);
  });

  it('starts in place with add_analyses and follows the same list', async () => {
    renderDialog();
    fireEvent.click(await screen.findByTestId('rerun-ack'));
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalledWith(
      'L1', { acknowledge_cost: true, mode: 'in_place', add_analyses: ['ef'] }));
    expect((await screen.findByTestId('probe')).textContent).toBe('L1?rerun_job=J9');
  });
});
