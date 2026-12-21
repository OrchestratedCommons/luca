// SPDX-License-Identifier: Apache-2.0
//
// The emissions factors badge and row-menu item on the lists page, and the muted style of a refused menu item.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { ListMeta } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getLists: vi.fn(),
  renameList: vi.fn(),
  deleteList: vi.fn(),
  getExportUrl: vi.fn((id: string, analysis: string) => `/api/lists/${id}/export?analysis=${analysis}`),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn(() => 'Export failed.'),
  getUploadJobStatus: vi.fn(),
  getRerunPreview: vi.fn(),
  startRerun: vi.fn(),
  getAlerts: vi.fn(() => Promise.resolve({ window: null })),
}));

import { downloadCsv, getExportUrl, getLists } from '../api/endpoints';
import ListsTable from './ListsTable';

const list = (over: Partial<ListMeta> = {}): ListMeta => ({
  list_id: 'L1', name: 'Sample', location_count: 5, commodity: null, analyses: ['post2020', 'alerts', 'ef'],
  last_run: '2026-07-29T07:50:15', created_at: '2026-06-01T09:00:00', status: 'COMPLETE', computed: 5, total: 5,
  data_used: null, newer_data_available: false, s3_reads: null, ...over,
});

const openMenu = async () => {
  fireEvent.click(await screen.findByRole('button', { name: '⋯' }));
  return screen.findByRole('menu');
};

describe('ListsTable emissions factors', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
    vi.mocked(getExportUrl).mockImplementation(((id: string, analysis: string) => `/api/lists/${id}/export?analysis=${analysis}`) as never);
    vi.mocked(downloadCsv).mockResolvedValue(undefined);
  });

  it('badges a list that has the analysis and offers the CSV download for the latest year', async () => {
    vi.mocked(getLists).mockResolvedValue([list()]);
    render(<MemoryRouter><ListsTable /></MemoryRouter>);
    expect(await screen.findByText('EMISSIONS')).toBeTruthy();
    const menu = await openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Download emissions factors (CSV)' }));
    expect(menu).toBeTruthy();
    expect(getExportUrl).toHaveBeenCalledWith('L1', 'ef');
    expect(downloadCsv).toHaveBeenCalledWith('/api/lists/L1/export?analysis=ef', 'Sample - ef.csv');
  });

  it('has neither the badge nor the item for a list without the analysis', async () => {
    vi.mocked(getLists).mockResolvedValue([list({ analyses: ['post2020', 'alerts'] })]);
    render(<MemoryRouter><ListsTable /></MemoryRouter>);
    await openMenu();
    expect(screen.queryByText('EMISSIONS')).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Download emissions factors (CSV)' })).toBeNull();
  });

  it('disables the item with the existing reason while the list is unfinished', async () => {
    vi.mocked(getLists).mockResolvedValue([list({ status: 'INCOMPLETE', computed: 2, total: 5 })]);
    render(<MemoryRouter><ListsTable /></MemoryRouter>);
    await openMenu();
    const item = (await screen.findByRole('menuitem', { name: 'Download emissions factors (CSV)' })) as HTMLButtonElement;
    expect(item.disabled).toBe(true);
    expect(item.getAttribute('title')).toBe(i18n.t('completeness.exportListIncomplete', { ns: 'common' }));
    fireEvent.click(item);
    expect(downloadCsv).not.toHaveBeenCalled();
  });

  it('styles a disabled menu item as muted, for every export item', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/ListsTable.css'), 'utf-8');
    expect(css).toMatch(/\.row-menu button:disabled\s*\{[^}]*opacity:\s*0\.5;[^}]*cursor:\s*not-allowed;/);
    expect(css).toMatch(/\.row-menu button:disabled:hover\s*\{[^}]*background:\s*none;/);
  });
});
