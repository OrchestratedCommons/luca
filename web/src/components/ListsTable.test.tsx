// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';
import i18n from '../lib/i18n';
import { ApiError } from '../api/client';

vi.mock('../api/endpoints', () => ({
  getLists: vi.fn(),
  renameList: vi.fn(),
  deleteList: vi.fn(),
  getExportUrl: vi.fn(() => '/api/lists/any/export?analysis=post2020'),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
  getUploadJobStatus: vi.fn(),
}));

import { downloadCsv, exportErrorMessage, getLists } from '../api/endpoints';
import ListsTable from './ListsTable';

describe('ListsTable i18n', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('renders table-namespace chrome via i18n (after getLists resolves)', async () => {
    vi.mocked(getLists).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <ListsTable />
      </MemoryRouter>,
    );

    expect(await screen.findByText(i18n.t('table.title', { ns: 'lists' }))).toBeTruthy();
    expect(screen.getByPlaceholderText(i18n.t('table.searchPlaceholder', { ns: 'lists' }))).toBeTruthy();
  });

  it('table-namespace catalog values are byte-identical to source', () => {
    expect(i18n.t('table.title', { ns: 'lists' })).toBe('Location Lists');
    expect(i18n.t('table.searchPlaceholder', { ns: 'lists' })).toBe('Search lists by name or commodity…');
    expect(i18n.t('table.colAnalyses', { ns: 'lists' })).toBe('Analyses');
    expect(i18n.t('table.colActions', { ns: 'lists' })).toBe('Actions');
    expect(i18n.t('table.menuRename', { ns: 'lists' })).toBe('Rename');
    expect(i18n.t('table.menuDelete', { ns: 'lists' })).toBe('Delete');
    expect(i18n.t('table.menuExport', { ns: 'lists' })).toBe('Export');
    expect(i18n.t('table.newList', { ns: 'lists' })).toBe('+ New list');
  });

  it.each(['es', 'pt', 'fr', 'id'] as const)('table.newList differs from EN for %s', (lng) => {
    expect(i18n.t('table.newList', { ns: 'lists', lng })).not.toBe(
      i18n.t('table.newList', { ns: 'lists', lng: 'en' }),
    );
  });

  it('renders localized "+ New list" CTA in DOM via es i18n provider instance', async () => {
    vi.mocked(getLists).mockResolvedValue([]);
    const esI18n = i18n.cloneInstance({ lng: 'es' });

    render(
      <I18nextProvider i18n={esI18n}>
        <MemoryRouter>
          <ListsTable />
        </MemoryRouter>
      </I18nextProvider>,
    );

    expect(
      await screen.findByRole('button', {
        name: i18n.t('table.newList', { ns: 'lists', lng: 'es' }),
      }),
    ).toBeTruthy();
  });

  it('renders translated table headers in es locale', async () => {
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-1',
        name: 'Alpha',
        location_count: 2,
        commodity: 'coffee',
        analyses: ['post2020'],
        last_run: null,
        created_at: null,
      },
    ] as any);

    const esI18n = i18n.cloneInstance({ lng: 'es' });

    render(
      <I18nextProvider i18n={esI18n}>
        <MemoryRouter>
          <ListsTable />
        </MemoryRouter>
      </I18nextProvider>,
    );

    expect(await screen.findByText(i18n.t('table.colName', { ns: 'lists', lng: 'es' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('table.colLocations', { ns: 'lists', lng: 'es' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('table.colCommodity', { ns: 'lists', lng: 'es' }))).toBeTruthy();
    expect(screen.getByText(i18n.t('table.colLastProcessed', { ns: 'lists', lng: 'es' }))).toBeTruthy();
    expect(
      screen.getByText((text) => text.includes(i18n.t('table.colCreated', { ns: 'lists', lng: 'es' }))),
    ).toBeTruthy();
  });

  it('renders incompleteness marker only for incomplete rows', async () => {
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-incomplete',
        name: 'Incomplete List',
        location_count: 3,
        commodity: null,
        analyses: ['post2020'],
        last_run: null,
        created_at: null,
        status: 'INCOMPLETE',
        computed: 3,
        total: 5,
      },
      {
        list_id: 'list-complete',
        name: 'Complete List',
        location_count: 5,
        commodity: null,
        analyses: ['post2020'],
        last_run: null,
        created_at: null,
        status: 'COMPLETE',
        computed: 5,
        total: 5,
      },
    ] as any);

    render(
      <MemoryRouter>
        <ListsTable />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('list-incomplete-marker-list-incomplete')).toBeTruthy();
    expect(screen.queryByTestId('list-incomplete-marker-list-complete')).toBeNull();
  });

  it('uses unknown-count aria text for contradictory INCOMPLETE=full counts', async () => {
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-contradiction',
        name: 'Contradiction List',
        location_count: 5,
        commodity: null,
        analyses: ['post2020'],
        last_run: null,
        created_at: null,
        status: 'INCOMPLETE',
        computed: 5,
        total: 5,
      },
    ] as any);

    render(
      <MemoryRouter>
        <ListsTable />
      </MemoryRouter>,
    );

    const marker = await screen.findByTestId('list-incomplete-marker-list-contradiction');
    expect(marker.getAttribute('aria-label')).not.toMatch(/\d/);
  });

  it('surfaces mapped export error message in notice', async () => {
    vi.mocked(getLists).mockResolvedValue([
      {
        list_id: 'list-export',
        name: 'Export List',
        location_count: 0,
        commodity: null,
        analyses: ['post2020'],
        last_run: null,
        created_at: null,
        // A finished list (the Export item is disabled while a list is incomplete); the server can still refuse.
        status: 'COMPLETE',
      },
    ] as any);
    vi.mocked(downloadCsv).mockRejectedValue(new ApiError(409, 'Export failed (409)', 'EXPORT_NOTHING_COMPUTED'));
    vi.mocked(exportErrorMessage).mockReturnValue('Translated export message');

    render(
      <MemoryRouter>
        <ListsTable />
      </MemoryRouter>,
    );

    await screen.findByText('Export List');
    fireEvent.click(screen.getByRole('button', { name: '⋯' }));
    fireEvent.click(screen.getByRole('menuitem', { name: i18n.t('table.menuExport', { ns: 'lists' }) }));

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Translated export message');
    });
  });
});
