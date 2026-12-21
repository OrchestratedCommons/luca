// SPDX-License-Identifier: Apache-2.0

// The Lists page shows AT MOST ONE status chip, and it lives in the Last Processed cell (never run-on
// in the Name cell). `update_in_progress` wins over `newer_data_available`; the Name cell carries no status chip.
// Four rows: UPD (update only), NEW (newer data only), BOTH (both flags), NONE (neither).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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

import { getLists } from '../api/endpoints';
import ListsTable from './ListsTable';

const list = (over: Partial<ListMeta> = {}): ListMeta => ({
  list_id: 'L1', name: 'Brazil 10 plots', location_count: 10, commodity: 'soy', analyses: ['post2020', 'alerts'],
  last_run: '2026-07-29T07:50:15', created_at: '2026-06-01T09:00:00', status: 'COMPLETE', computed: 10, total: 10,
  data_used: null, newer_data_available: false, s3_reads: null, update_in_progress: null, ...over,
});

const renderTable = () => render(<MemoryRouter><ListsTable /></MemoryRouter>);

/** The row whose Name-cell link reads `name`. */
const rowOf = (name: string): HTMLTableRowElement =>
  (screen.getByRole('link', { name }) as HTMLElement).closest('tr') as HTMLTableRowElement;

const cellsOf = (name: string): HTMLTableCellElement[] =>
  Array.from(rowOf(name).querySelectorAll('td'));

describe('Lists page status chip', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('shows exactly one chip, in the Last Processed cell: update_in_progress wins over newer_data_available', async () => {
    vi.mocked(getLists).mockResolvedValue([
      list({ list_id: 'UPD', name: 'Upd list', update_in_progress: { job_id: 'J1', done: 2, total: 10 } }),
      list({ list_id: 'NEW', name: 'New list', newer_data_available: true }),
      list({ list_id: 'BOTH', name: 'Both list', newer_data_available: true, update_in_progress: { job_id: 'J2', done: 1, total: 4 } }),
      list({ list_id: 'NONE', name: 'None list' }),
    ]);
    renderTable();

    // UPD and BOTH: the Updating chip, in the 5th cell (Last Processed), never in the Name cell
    for (const [id, name] of [['UPD', 'Upd list'], ['BOTH', 'Both list']] as const) {
      const chip = await screen.findByTestId(`list-updating-${id}`);
      expect(chip.textContent).toBe('Updating');
      const cells = cellsOf(name);
      expect(cells.length, `${id}: seven cells`).toBe(7);
      expect(cells[4].contains(chip), `${id}: Updating chip inside the Last Processed cell`).toBe(true);
      expect(cells[0].contains(chip), `${id}: Updating chip NOT inside the Name cell`).toBe(false);
      // nothing status-related runs on in the Name cell
      expect(cells[0].textContent).toBe(name);
      // the two chips are mutually exclusive
      expect(screen.queryByTestId(`list-newer-data-${id}`)).toBeNull();
    }

    // NEW: only the newer-data chip, also in the Last Processed cell
    const newer = screen.getByTestId('list-newer-data-NEW');
    expect(screen.queryByTestId('list-updating-NEW')).toBeNull();
    const newCells = cellsOf('New list');
    expect(newCells[4].contains(newer)).toBe(true);
    expect(newCells[0].textContent).toBe('New list');

    // NONE: no chip at all
    expect(screen.queryByTestId('list-updating-NONE')).toBeNull();
    expect(screen.queryByTestId('list-newer-data-NONE')).toBeNull();
    expect(cellsOf('None list')[0].textContent).toBe('None list');
  });

  it('an INCOMPLETE row updating in place keeps the completeness marker in the Name cell and the Updating chip in Last Processed', async () => {
    vi.mocked(getLists).mockResolvedValue([
      list({
        list_id: 'INC', name: 'Copy list', status: 'INCOMPLETE', computed: 3, total: 10,
        newer_data_available: true, update_in_progress: { job_id: 'J3', done: 1, total: 10 },
      }),
    ]);
    renderTable();

    const chip = await screen.findByTestId('list-updating-INC');
    expect(chip.textContent).toBe('Updating');
    const cells = cellsOf('Copy list');
    // the completeness marker is unchanged and still lives in the Name cell
    expect(cells[0].contains(screen.getByTestId('list-incomplete-marker-INC'))).toBe(true);
    // the Updating chip is the update/newer-data status, in the Last Processed cell only
    expect(cells[4].contains(chip)).toBe(true);
    expect(cells[0].contains(chip)).toBe(false);
    // update_in_progress wins over newer_data_available: no newer-data chip even though the flag is set
    expect(screen.queryByTestId('list-newer-data-INC')).toBeNull();
  });
});
