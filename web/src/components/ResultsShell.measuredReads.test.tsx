// SPDX-License-Identifier: Apache-2.0

// The list page's "Read from WRI online" line names the analysis and the map viewing, each measured and
// costed (so it must be complete); en exact, and every locale carries the key.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '../lib/i18n';
import type { ListMeta } from '../types/results';
import en from '../locales/en/lists.json';
import es from '../locales/es/lists.json';
import fr from '../locales/fr/lists.json';
import id from '../locales/id/lists.json';
import pt from '../locales/pt/lists.json';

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
const part = (requests: number, bytes: number, cost_usd: number) => ({ requests, bytes, cost_usd, datasets: [] });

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

describe('List page measured reads', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    void i18n.changeLanguage('en');
  });

  it('states the analysis and the map viewing separately, each costed (en exact)', async () => {
    vi.mocked(getLists).mockResolvedValue([list({
      s3_reads: { requests: 1300, bytes: 15 * MB, cost_usd: 0.0019, price_label: 'AWS us-east-1 list prices', datasets: [],
                  analysis: part(1234, 12 * MB, 0.0016), map: part(66, 3 * MB, 0.0003) },
    })]);
    renderAt('/lists/L1');
    expect((await screen.findByTestId('list-s3-reads')).textContent).toBe(
      'Read from WRI online: analysis 12 MB in 1,234 requests (about $0.0016); map viewing 3 MB (about $0.0003)');
  });

  it('a list whose maps were never viewed says so with zero, never by omission', async () => {
    vi.mocked(getLists).mockResolvedValue([list({
      s3_reads: { requests: 5, bytes: 2 * MB, cost_usd: 0.0002, price_label: 'x', datasets: [],
                  analysis: part(5, 2 * MB, 0.0002), map: part(0, 0, 0) },
    })]);
    renderAt('/lists/L1');
    expect((await screen.findByTestId('list-s3-reads')).textContent).toBe(
      'Read from WRI online: analysis 2 MB in 5 requests (about $0.0002); map viewing 0 MB (about $0.0000)');
  });

  it('every locale carries the split line with the same placeholders, and the analysis-only estimate note', () => {
    const placeholders = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join(',');
    const want = placeholders(en.rerun.readFromWriSplit);
    expect(want).toBe('{{acost}},{{amb}},{{an}},{{mcost}},{{mmb}}');
    for (const loc of [es, fr, id, pt]) {
      expect(placeholders(loc.rerun.readFromWriSplit)).toBe(want);
      expect(loc.rerun.estimate).not.toBe(en.rerun.estimate);
      expect(placeholders(loc.rerun.estimate)).toBe(placeholders(en.rerun.estimate));
    }
    expect(en.rerun.estimate.endsWith('Viewing maps adds a little.')).toBe(true);
  });
});
