// SPDX-License-Identifier: Apache-2.0

// The Lists row menu offers "Add emissions factors" only for a list without ef and "Import yields" only for a list
// with it; each opens its own dialog.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { ListMeta } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getDatasetProfiles: vi.fn(() => Promise.resolve(null)),
  getLists: vi.fn(), renameList: vi.fn(), deleteList: vi.fn(), getExportUrl: vi.fn(() => '/x'),
  downloadCsv: vi.fn(() => Promise.resolve()), exportErrorMessage: vi.fn(() => 'Export failed.'),
  getUploadJobStatus: vi.fn(), getRerunPreview: vi.fn(() => new Promise(() => {})), startRerun: vi.fn(),
  getAlerts: vi.fn(() => Promise.resolve({ window: null })),
  inspectUpload: vi.fn(), previewYieldImport: vi.fn(), commitYieldImport: vi.fn(),
}));

import { getLists, getRerunPreview } from '../api/endpoints';
import ListsTable from './ListsTable';

const list = (over: Partial<ListMeta> = {}): ListMeta => ({
  list_id: 'L1', name: 'Brazil', location_count: 10, commodity: 'soy', analyses: ['post2020', 'alerts'],
  last_run: '2026-07-29T07:50:15', created_at: '2026-06-01T09:00:00', status: 'COMPLETE', computed: 10, total: 10,
  data_used: null, newer_data_available: false, s3_reads: null, ...over,
});

const openMenu = async () => {
  fireEvent.click(await screen.findByRole('button', { name: '⋯' }));
  return screen.findByRole('menu');
};
const items = (menu: HTMLElement) => Array.from(menu.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent);

describe('ListsTable ef menu items', () => {
  beforeEach(() => { vi.clearAllMocks(); void i18n.changeLanguage('en'); });

  it('a list without ef offers Add emissions factors, which opens the add dialog', async () => {
    vi.mocked(getLists).mockResolvedValue([list()]);
    render(<MemoryRouter><ListsTable /></MemoryRouter>);
    const menu = await openMenu();
    expect(items(menu)).toContain('Add emissions factors');
    expect(items(menu)).not.toContain('Import yields');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add emissions factors' }));
    expect(await screen.findByTestId('rerun-dialog')).toBeTruthy();
    expect(vi.mocked(getRerunPreview)).toHaveBeenCalledWith('L1', ['ef']);
  });

  it('an ef list offers Import yields (not Add), which opens the import dialog', async () => {
    vi.mocked(getLists).mockResolvedValue([list({ analyses: ['post2020', 'alerts', 'ef'] })]);
    render(<MemoryRouter><ListsTable /></MemoryRouter>);
    const menu = await openMenu();
    expect(items(menu)).toContain('Import yields');
    expect(items(menu)).not.toContain('Add emissions factors');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Import yields' }));
    expect(await screen.findByTestId('import-yields-dialog')).toBeTruthy();
  });

  it('Add emissions factors is disabled while the list is incomplete', async () => {
    vi.mocked(getLists).mockResolvedValue([list({ status: 'INCOMPLETE', computed: 3 })]);
    render(<MemoryRouter><ListsTable /></MemoryRouter>);
    await openMenu();
    expect((screen.getByRole('menuitem', { name: 'Add emissions factors' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
