// SPDX-License-Identifier: Apache-2.0

// A rename changes only the name in the table. The row keeps the newer-data chip, the Last processed and
// Created cells it already had, even when the rename response is the older shape (no derived fields).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { ListMeta } from '../types/results';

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

import { getLists, renameList } from '../api/endpoints';
import ListsTable from './ListsTable';

const list = (over: Partial<ListMeta> = {}): ListMeta => ({
  list_id: 'L1', name: 'Brazil 10 plots', location_count: 10, commodity: 'soy', analyses: ['post2020', 'alerts'],
  last_run: '2026-07-29T07:50:15', created_at: '2026-06-01T09:00:00', status: 'COMPLETE', computed: 10, total: 10,
  data_used: null, newer_data_available: true, s3_reads: null, ...over,
});

/**
 * An older PATCH response shape: it carries no derived field, so a client that replaced the row with it
 * would blank the chip and the data-currency cells.
 */
const legacyRenameResponse = (name: string): ListMeta => ({
  list_id: 'L1', name, location_count: 10, commodity: 'soy', analyses: ['post2020', 'alerts'],
  last_run: '2026-07-29T07:50:15', created_at: '2026-06-01T09:00:00', status: 'COMPLETE', computed: 10, total: 10,
  data_used: null, newer_data_available: false, s3_reads: null,
});

const renderTable = () => render(<MemoryRouter><ListsTable /></MemoryRouter>);

describe('ListsTable rename keeps the row', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('keeps the chip, Last processed and Created when the rename response carries no derived fields', async () => {
    vi.mocked(getLists).mockResolvedValue([list()]);
    vi.mocked(renameList).mockResolvedValue(legacyRenameResponse('Renamed plots'));
    renderTable();

    await screen.findByTestId('list-newer-data-L1');
    const cellsBefore = screen.getAllByRole('cell').map((c) => c.textContent);
    const lastProcessedBefore = cellsBefore[4];
    const createdBefore = cellsBefore[5];

    fireEvent.click(screen.getByRole('button', { name: '⋯' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = document.querySelector('.list-name-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Renamed plots' } });
    fireEvent.blur(input);

    await waitFor(() => expect(vi.mocked(renameList)).toHaveBeenCalledWith('L1', 'Renamed plots'));
    await waitFor(() => expect(screen.getByRole('link', { name: 'Renamed plots' })).toBeTruthy());

    // The chip survived the rename (it used to vanish until a reload).
    expect(screen.getByTestId('list-newer-data-L1')).toBeTruthy();
    const cellsAfter = screen.getAllByRole('cell').map((c) => c.textContent);
    expect(cellsAfter[4]).toBe(lastProcessedBefore);
    expect(cellsAfter[5]).toBe(createdBefore);
  });

  it('shows the updating marker on a list with an update in flight', async () => {
    vi.mocked(getLists).mockResolvedValue([
      list({ list_id: 'UPD', update_in_progress: { job_id: 'J1', done: 2, total: 10 } }),
      list({ list_id: 'IDLE', name: 'Idle', update_in_progress: null }),
    ]);
    renderTable();
    const marker = await screen.findByTestId('list-updating-UPD');
    expect(marker.textContent).toBe('Updating');
    expect(screen.queryByTestId('list-updating-IDLE')).toBeNull();
  });
});
