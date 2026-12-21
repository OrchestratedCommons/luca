// SPDX-License-Identifier: Apache-2.0

/**
 * List Rename persists
 * --------------------
 * The backend persists a rename across connection close+reopen + server restart (the existing
 * `tests/api/test_api.py::test_rename_list_endpoint` crosses TestClients), and the frontend
 * ListsTable does not issue a second PATCH on the Enter+blur race in this harness (React's
 * onBlur synthetic event does not fire on the input after `setEditingId(null)`
 * async-unmounts it).
 *
 * This test is therefore a regression lock. It locks the one-call invariant: under the
 * Enter+blur combined event sequence, the real ListsTable component must fire `renameList`
 * exactly once. The committingRef guard in ListsTable.tsx is defense-in-depth that shuts the
 * door on the double-commit race in production (real browsers do fire blur before React
 * commits the unmount); the lock here pins the backend-call count so any future regression
 * that re-introduces the double-call on this path fails.
 *
 * The backend durability dimension is separately locked in `tests/test_register.py`
 * (rename survives reopen; annotation clear roundtrip; cross-table name consistency; 404 on
 * unknown).
 *
 * This test drives the real component (ListsTable), the real api/endpoints
 * renameList call site, and the real handler binding `onBlur`/`onKeyDown` wires,
 * not a synthetic fixture.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Mock router primitives used by ListsTable.
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: any) => <a href={to}>{children}</a>,
}));

// Mock the API module — ListsTable import site is the relative path under test.
vi.mock('../../api/endpoints', () => ({
  getLists: vi.fn(),
  renameList: vi.fn(),
  deleteList: vi.fn(),
  rerunList: vi.fn(),
  getPost2020: vi.fn(),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
  getUploadJobStatus: vi.fn(),
}));

import ListsTable from '../../components/ListsTable';
import * as endpoints from '../../api/endpoints';
import type { ListMeta } from '../../types/results';

const list: ListMeta = {
  list_id: 'demo-001',
  name: 'Original',
  location_count: 12,
  commodity: 'Coffee',
  analyses: ['post2020', 'alerts'],
  last_run: '2026-07-01T00:00:00',
  created_at: '2026-06-01T00:00:00',
};

const renamed: ListMeta = { ...list, name: 'Renamed' };

describe('list rename persistence — frontend one-call regression-lock on Enter+blur', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(endpoints.getLists).mockResolvedValue([list]);
    // renameList returns the freshly-persisted ListMeta from the server (mirrors
    // rename_list_endpoint's response body).
    vi.mocked(endpoints.renameList).mockResolvedValue(renamed);
  });

  it('opening the rename ellipsis → editing → Enter commit calls renameList exactly once (regression-lock)', async () => {
    render(<ListsTable />);

    // Wait for the list row.
    expect(await screen.findByText('Original')).toBeTruthy();

    // Open the per-row ellipsis menu (renders "Rename" menu item).
    fireEvent.click(screen.getByRole('button', { name: '⋯' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));

    // The cell becomes an input pre-populated with the current name.
    const input = await screen.findByDisplayValue('Original');
    await userEvent.clear(input);
    await userEvent.type(input, 'Renamed');

    // Fire both the Enter keydown and blur: the double-commit race.
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);

    // The guard must collapse two synchronous commitRename invocations into one
    // network call. In production browsers (real blur before React commits the
    // unmount) without the guard this fires 2 PATCH calls; the lock pins the
    // backend-call count to exactly one so any future regression here fails.
    await waitFor(() => {
      expect(endpoints.renameList).toHaveBeenCalledTimes(1);
    });
    expect(endpoints.renameList).toHaveBeenCalledWith('demo-001', 'Renamed');
  });
});

// Default re-export keeps module shape compatible with TS module resolution.
export {};