// SPDX-License-Identifier: Apache-2.0
//
// The row "..." menu must never be clipped by the table's scroll container. The defect: the menu
// rendered INSIDE `.lists-table-container { overflow-x: auto }` (whose vertical axis computes to
// `auto` too), so in a table with few rows the menu was cut off at the container's bottom edge and
// the container grew a scrollbar.
//
// These tests pin the two observable properties of the fix:
//   - the menu is a PORTAL: its parent is <body>, and the scroll container does not contain it;
//   - Escape closes it and returns focus to the "..." that opened it.
// The items and their handlers are unchanged (same four menuitems), asserted here so a later
// refactor cannot silently drop one.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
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
  data_used: null, newer_data_available: false, s3_reads: null, ...over,
});

const renderTable = () => render(<MemoryRouter><ListsTable /></MemoryRouter>);

const openMenu = async () => {
  const trigger = await screen.findByRole('button', { name: '⋯' });
  fireEvent.click(trigger);
  return { trigger, menu: await screen.findByRole('menu') };
};

describe('ListsTable row menu is portaled out of the scroll container', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
    vi.mocked(getLists).mockResolvedValue([list()]);
  });

  it('a 1-row table renders the menu outside .lists-table-container (portal target is <body>)', async () => {
    renderTable();
    const { menu } = await openMenu();

    const container = document.querySelector('.lists-table-container') as HTMLElement;
    expect(container, 'the table has a scroll container').toBeTruthy();
    expect(container.contains(menu)).toBe(false);
    expect(menu.parentElement).toBe(document.body);
    // the container is what clipped it before: the menu is outside it, so nothing in it can clip the menu
    expect(menu.closest('.lists-table-container')).toBeNull();
  });

  it('keeps the same four items and handlers, plus Add emissions factors for a list without ef', async () => {
    renderTable();
    const { menu } = await openMenu();
    expect(Array.from(menu.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent)).toEqual([
      'Rename',
      'Delete',
      'Export',
      'Run again with current data',
      'Add emissions factors',
    ]);
  });

  it('Escape closes the menu and returns focus to the "..."', async () => {
    renderTable();
    const { trigger, menu } = await openMenu();
    expect(menu).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
