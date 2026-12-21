// SPDX-License-Identifier: Apache-2.0

// Sortable table headers are buttons, so the keyboard can sort: a plain-text header is the button, a header with
// its own controls gets a "Sort by <column>" button. One activation sorts once (the header cell's mouse handler
// does not run a second time).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ColumnDef } from '@tanstack/react-table';
import i18n from '../lib/i18n';
import DataTable from './DataTable';

vi.mock('../api/endpoints', () => ({
  getLists: vi.fn(),
  renameList: vi.fn(),
  deleteList: vi.fn(),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn(() => ''),
  getUploadJobStatus: vi.fn(),
}));

import { getLists } from '../api/endpoints';
import ListsTable from './ListsTable';

type Row = { id: number; name: string };
const rows: Row[] = [{ id: 2, name: 'b' }, { id: 1, name: 'a' }];
const columns: ColumnDef<Row>[] = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'id', header: () => <span>Id <button type="button">i</button></span>, meta: { sortLabel: 'Id' } },
];
const th = (button: HTMLElement) => button.closest('th')!;

beforeEach(() => vi.resetAllMocks());

describe('DataTable sort headers', () => {
  it('a plain-text header is a button that sorts once per activation', () => {
    render(<DataTable data={rows} columns={columns} />);
    const button = screen.getByRole('button', { name: 'Name' });
    expect(th(button).getAttribute('aria-sort')).toBe('none');
    fireEvent.click(button);
    expect(th(button).getAttribute('aria-sort')).toBe('ascending');
    fireEvent.click(button);
    expect(th(button).getAttribute('aria-sort')).toBe('descending');
  });

  it('a header with its own controls keeps them and gets a "Sort by" button', () => {
    render(<DataTable data={rows} columns={columns} />);
    const button = screen.getByRole('button', { name: i18n.t('table.sortBy', { ns: 'common', column: 'Id' }) });
    expect(screen.getByRole('button', { name: 'i' })).toBeTruthy();
    fireEvent.click(button);
    // a numeric column sorts descending first (the table library's default for numbers)
    expect(th(button).getAttribute('aria-sort')).toBe('descending');
    fireEvent.click(button);
    expect(th(button).getAttribute('aria-sort')).toBe('ascending');
  });

  it('a click on the header cell itself still sorts (the mouse path)', () => {
    render(<DataTable data={rows} columns={columns} />);
    const cell = th(screen.getByRole('button', { name: 'Name' }));
    fireEvent.click(cell);
    expect(cell.getAttribute('aria-sort')).toBe('ascending');
  });
});

describe('ListsTable sort headers', () => {
  it('each sortable header is a button that sorts once per activation', async () => {
    vi.mocked(getLists).mockResolvedValue([
      { list_id: 'a', name: 'Alpha', location_count: 1, commodity: null, analyses: [], last_run: null, created_at: null, status: 'COMPLETE' },
      { list_id: 'b', name: 'Beta', location_count: 2, commodity: null, analyses: [], last_run: null, created_at: null, status: 'COMPLETE' },
    ] as any);
    render(<MemoryRouter><ListsTable /></MemoryRouter>);
    await screen.findByText('Alpha');
    const button = screen.getByRole('button', { name: i18n.t('table.colName', { ns: 'lists' }) });
    fireEvent.click(button);
    const first = th(button).getAttribute('aria-sort');
    expect(first === 'ascending' || first === 'descending').toBe(true);
    fireEvent.click(button);
    expect(th(button).getAttribute('aria-sort')).toBe(first === 'ascending' ? 'descending' : 'ascending');
    for (const key of ['colLocations', 'colCommodity', 'colLastProcessed']) {
      expect(screen.getByRole('button', { name: i18n.t(`table.${key}`, { ns: 'lists' }) })).toBeTruthy();
    }
  });
});
