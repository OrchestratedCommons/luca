// SPDX-License-Identifier: Apache-2.0

// A response that arrives after the user has moved on to another list is dropped: the results page never shows
// list A under the URL of list B, and the Post-2020 tab never shows list A's rows for list B.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ListMeta, Post2020Response } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getLists: vi.fn(),
  getPost2020: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'x', rows: [] })),
  getUploadJobStatus: vi.fn(),
  getRerunPreview: vi.fn(),
  startRerun: vi.fn(),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn(() => ''),
  getAlerts: vi.fn(() => Promise.resolve({ window: null })),
}));
vi.mock('./AlertsTab', () => ({ default: () => <div data-testid="alerts-tab" /> }));
vi.mock('./MapView', () => ({ default: () => null }));
vi.mock('./LocationDetailDrawer', () => ({ default: () => null }));

import { getListVizStatus, getLists, getPost2020 } from '../api/endpoints';
import ResultsShell from './ResultsShell';
import PostTab from './PostTab';

const meta = (list_id: string, name: string): ListMeta => ({
  list_id, name, location_count: 1, commodity: null, analyses: ['alerts'], last_run: null, created_at: null,
  status: 'COMPLETE', computed: 1, total: 1, data_used: null, s3_reads: null, update_in_progress: null,
} as ListMeta);

/** A promise the test resolves by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'x', rows: [] } as any);
});

describe('the results page', () => {
  it('drops the slower answer for the list it has left', async () => {
    const forA = deferred<ListMeta[]>();
    vi.mocked(getLists)
      .mockImplementationOnce(() => forA.promise)
      .mockResolvedValueOnce([meta('A', 'List A'), meta('B', 'List B')]);
    render(
      <MemoryRouter initialEntries={['/lists/A']}>
        <Link to="/lists/B">go to B</Link>
        <Routes><Route path="/lists/:listId" element={<ResultsShell />} /></Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText('go to B'));
    expect(await screen.findByRole('heading', { name: 'List B' })).toBeTruthy();
    await act(async () => { forA.resolve([meta('A', 'List A'), meta('B', 'List B')]); });
    expect(screen.queryByRole('heading', { name: 'List A' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'List B' })).toBeTruthy();
  });
});

describe('the Post-2020 tab', () => {
  const response = (list_id: string, name: string): Post2020Response => ({
    list_id, aggregate: null,
    rows: [{ location_id: 1, name, load_order: 0, status: 'ok', error: null, wire_state: 'Complete', total_area_ha: 1 } as any],
  });

  it('drops the slower answer for the list it no longer shows', async () => {
    const forA = deferred<Post2020Response>();
    vi.mocked(getPost2020).mockImplementation((id: string) =>
      (id === 'A' ? forA.promise : Promise.resolve(response('B', 'Row of B'))));
    const props = { lossYears: [2021], onLossYearsChange: () => {}, alertRange: null, onAlertRangeChange: () => {} };
    const view = render(<PostTab listId="A" {...props} />);
    view.rerender(<PostTab listId="B" {...props} />);
    expect(await screen.findByText('Row of B')).toBeTruthy();
    await act(async () => { forA.resolve(response('A', 'Row of A')); });
    await waitFor(() => expect(screen.getByText('Row of B')).toBeTruthy());
    expect(screen.queryByText('Row of A')).toBeNull();
  });
});
