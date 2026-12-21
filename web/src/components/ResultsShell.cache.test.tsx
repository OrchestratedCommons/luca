// SPDX-License-Identifier: Apache-2.0

// The list page's "Read from WRI online" line appends the amount served from the shared local zarr
// store (never billed). It shows only when it is above zero, so a list that read nothing from the cache keeps the
// exact line it had before.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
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

vi.mock('./PostTab', () => ({ default: () => <div data-testid="post-tab" /> }));
vi.mock('./AlertsTab', () => ({ default: () => <div data-testid="alerts-tab" /> }));

import { getLists } from '../api/endpoints';
import ResultsShell from './ResultsShell';

const MB = 1024 * 1024;
const part = (requests: number, bytes: number, cost_usd: number, cache = { requests: 0, bytes: 0 }) => ({
  requests, bytes, cost_usd, datasets: [], cache,
});

const list = (over: Partial<ListMeta> = {}): ListMeta => ({
  list_id: 'L1', name: 'Brazil 10 plots', location_count: 10, commodity: 'soy', analyses: ['post2020', 'alerts'],
  last_run: '2026-07-29T07:50:15', created_at: '2026-07-29T07:50:15', status: 'COMPLETE', computed: 10, total: 10,
  data_used: null, newer_data_available: false, s3_reads: null, ...over,
});

const renderAt = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/lists/:listId" element={<ResultsShell />} /></Routes>
  </MemoryRouter>,
);

const split = (cache: { requests: number; bytes: number } | null | undefined) => list({
  s3_reads: {
    requests: 1300, bytes: 15 * MB, cost_usd: 0.0019, price_label: 'AWS us-east-1 list prices', datasets: [],
    analysis: part(1234, 12 * MB, 0.0016), map: part(66, 3 * MB, 0.0003), cache,
  },
});

describe('List page cached reads', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('appends the cached amount when it is above zero', async () => {
    vi.mocked(getLists).mockResolvedValue([split({ requests: 7, bytes: 4 * MB })]);
    renderAt('/lists/L1');
    expect((await screen.findByTestId('list-s3-reads')).textContent).toBe(
      'Read from WRI online: analysis 12 MB in 1,234 requests (about $0.0016); map viewing 3 MB (about $0.0003) '
      + 'Cached locally: 4 MB in 7 requests (not billed).');
  });

  it('is unchanged when the cached amount is zero', async () => {
    vi.mocked(getLists).mockResolvedValue([split({ requests: 0, bytes: 0 })]);
    renderAt('/lists/L1');
    expect((await screen.findByTestId('list-s3-reads')).textContent).toBe(
      'Read from WRI online: analysis 12 MB in 1,234 requests (about $0.0016); map viewing 3 MB (about $0.0003)');
  });

  it('is unchanged when the server reports no cache at all', async () => {
    vi.mocked(getLists).mockResolvedValue([split(undefined)]);
    renderAt('/lists/L1');
    expect((await screen.findByTestId('list-s3-reads')).textContent).toBe(
      'Read from WRI online: analysis 12 MB in 1,234 requests (about $0.0016); map viewing 3 MB (about $0.0003)');
  });
});
