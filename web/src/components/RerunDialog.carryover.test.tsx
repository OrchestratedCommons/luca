// SPDX-License-Identifier: Apache-2.0

// The New List version dialog offers to carry the visualization tags.
//
//   - With `viz_tags > 0` and mode COPY, the dialog shows "Carry over visualization tags (n Locations)?" with a
//     "Yes" checkbox CHECKED by default and the helper text.
//   - Confirm sends `carry_viz_tags: true`; unchecked sends `false`.
//   - With null or 0, or mode in-place, there is NO checkbox and the body carries no `carry_viz_tags` at all.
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

const preview = (over: Partial<RerunPreview> = {}): RerunPreview => ({
  list_id: 'L1',
  name: 'Brazil 10 plots',
  new_name: 'Brazil 10 plots (2)',
  location_count: 10,
  datasets: [],
  billed: [],
  estimate: null,
  price_label: 'AWS us-east-1 list prices',
  viz_tags: 3,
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

const body = () => vi.mocked(startRerun).mock.calls[0][1];

describe('RerunDialog carry-over', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
    vi.mocked(startRerun).mockResolvedValue({ list_id: 'L2', job_id: 'J1', name: 'Brazil 10 plots (2)', billed: [] });
  });

  it('default Yes sends true', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview());
    renderDialog();
    await screen.findByTestId('rerun-mode-copy');
    // the checkbox is offered only for a COPY
    expect(screen.queryByTestId('rerun-carry-yes')).toBeNull();
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    const yes = (await screen.findByTestId('rerun-carry-yes')) as HTMLInputElement;
    expect(yes.checked).toBe(true);
    expect(screen.getByText('Carry over visualization tags (3 locations)?')).toBeTruthy();
    expect(screen.getByText('Yes')).toBeTruthy();
    expect(screen.getByText('Only data that changed is recalculated.')).toBeTruthy();

    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalled());
    expect(body()).toMatchObject({ mode: 'copy', carry_viz_tags: true });
  });

  it('unchecked sends false', async () => {
    vi.mocked(getRerunPreview).mockResolvedValue(preview());
    renderDialog();
    await screen.findByTestId('rerun-mode-copy');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    const yes = (await screen.findByTestId('rerun-carry-yes')) as HTMLInputElement;
    fireEvent.click(yes);
    expect(yes.checked).toBe(false);
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalled());
    expect(body()).toMatchObject({ mode: 'copy', carry_viz_tags: false });
  });

  it('pluralises the count (1 location, not 1 Locations)', async () => {
    // i18next plural forms via `count`; the singular key exists in all five catalogs.
    vi.mocked(getRerunPreview).mockResolvedValue(preview({ viz_tags: 1 }));
    renderDialog();
    await screen.findByTestId('rerun-mode-copy');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    expect(await screen.findByText('Carry over visualization tags (1 location)?')).toBeTruthy();
  });

  it('hidden when off, zero or in place', async () => {
    // null: the switch is off server-side
    vi.mocked(getRerunPreview).mockResolvedValue(preview({ viz_tags: null }));
    const a = renderDialog();
    await screen.findByTestId('rerun-mode-copy');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    expect(screen.queryByTestId('rerun-carry-yes')).toBeNull();
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalled());
    expect('carry_viz_tags' in body()).toBe(false);
    a.unmount();
    vi.mocked(startRerun).mockClear();

    // 0: nothing to carry
    vi.mocked(getRerunPreview).mockResolvedValue(preview({ viz_tags: 0 }));
    const b = renderDialog();
    await screen.findByTestId('rerun-mode-copy');
    fireEvent.click(screen.getByTestId('rerun-mode-copy'));
    expect(screen.queryByTestId('rerun-carry-yes')).toBeNull();
    b.unmount();

    // in-place: there is no checkbox for the same list
    vi.mocked(getRerunPreview).mockResolvedValue(preview({ viz_tags: 3 }));
    renderDialog();
    await screen.findByTestId('rerun-mode-in-place');
    fireEvent.click(screen.getByTestId('rerun-mode-in-place'));
    expect(screen.queryByTestId('rerun-carry-yes')).toBeNull();
    fireEvent.click(screen.getByTestId('rerun-confirm'));
    await waitFor(() => expect(vi.mocked(startRerun)).toHaveBeenCalled());
    expect('carry_viz_tags' in body()).toBe(false);
  });
});
