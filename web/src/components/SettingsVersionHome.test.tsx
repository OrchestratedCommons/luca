// SPDX-License-Identifier: Apache-2.0
//
// Version home UI regressions (synthetic rows, no real places).
vi.hoisted(() => { process.env.TZ = 'UTC'; });

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import SettingsLocalData from './SettingsLocalData';
import type {
  DatasetVersions,
  VersionRow,
  VersionedLocalDataEntry,
  VersionedLocalDataResponse,
} from '../types/versionHome';

vi.mock('../api/endpoints', () => ({
  getLocalData: vi.fn(),
  deleteLocalData: vi.fn(),
  putLocalDataMaxSize: vi.fn(),
  getMapData: vi.fn(() => Promise.reject(new Error('unmocked getMapData'))),
  getMapDataDamaged: vi.fn(() => Promise.reject(new Error('unmocked getMapDataDamaged'))),
  getLists: vi.fn(() => Promise.reject(new Error('unmocked getLists'))),
}));

import { deleteLocalData, getLocalData } from '../api/endpoints';

const entry = (e: Partial<VersionedLocalDataEntry> & Pick<VersionedLocalDataEntry, 'id' | 'dataset' | 'kind' | 'size_bytes' | 'version_key'>): VersionedLocalDataEntry => ({
  identity: e.id, users: [], version_date: null, date_source: 'unknown', first_cached: null, current: false,
  in_use: false, deletable: true, refusal: null, path: `/data/${e.id}`, ...e,
});
const row = (r: Partial<VersionRow> & Pick<VersionRow, 'key'>): VersionRow => ({
  date: null, date_kind: null, current: false, wri: null, lists: [], copies: [], ...r,
});
const group = (cfg_key: string, versions: VersionRow[], extra: Partial<DatasetVersions> = {}): DatasetVersions => ({
  cfg_key, map_layer: null, configured: true, current_listed: true, lists_unrecorded: [], versions, ...extra,
});
const payload = (entries: VersionedLocalDataEntry[], datasets: DatasetVersions[], extra: Partial<VersionedLocalDataResponse> = {}): VersionedLocalDataResponse => ({
  entries, lists_state: 'ok', datasets, cache_used_bytes: 0, other_bytes: 0, over_limit: false, max_gb: 50, max_gb_source: 'default', ...extra,
});

beforeEach(() => { vi.resetAllMocks(); });

describe('Local data version home regressions', () => {
  it('unknown lists branch renders no id/aria-controls "undefined"', async () => {
    const e = entry({ id: 'shared:tcl_year:a', dataset: 'tcl_year', kind: 'shared', size_bytes: 1, version_key: 'k:a' });
    vi.mocked(getLocalData).mockResolvedValue(payload([e], [
      group('tcl_year', [row({ key: 'k:a', date: '2025-03-01', date_kind: 'manifest_updatetime', copies: [e.id] })]),
    ], { lists_state: 'unknown' }) as never);
    render(<SettingsLocalData />);
    await screen.findByTestId('local-data-table');
    expect(document.querySelector('[id="undefined"]')).toBeNull();
    expect(document.querySelector('[aria-controls="undefined"]')).toBeNull();
    expect(screen.getByTestId('local-lists-tcl_year-0').querySelector('span')?.id).toBeTruthy();
  });

  it('remote-only versions (no entries) still render the groups', async () => {
    vi.mocked(getLocalData).mockResolvedValue(payload([], [
      group('tcl_year', [row({ key: 'k:r', date: '2025-03-01', date_kind: 'manifest_updatetime', copies: [] })]),
    ]) as never);
    render(<SettingsLocalData />);
    expect(await screen.findByTestId('local-data-table')).toBeTruthy();
    expect(screen.getByTestId('local-group-tcl_year')).toBeTruthy();
    expect(screen.queryByTestId('local-empty')).toBeNull();
  });

  it('empty message only when there are no datasets either', async () => {
    vi.mocked(getLocalData).mockResolvedValue(payload([], []) as never);
    render(<SettingsLocalData />);
    expect(await screen.findByTestId('local-empty')).toBeTruthy();
  });

  it('results line keeps the copied date after the reload drops the version', async () => {
    const e = entry({ id: 'shared:tcl_drivers:c', dataset: 'tcl_drivers', kind: 'shared', size_bytes: 10, version_key: 'k:copied' });
    vi.mocked(getLocalData)
      .mockResolvedValueOnce(payload([e], [
        group('tcl_drivers', [row({ key: 'k:copied', date: '2024-08-02T00:00:00Z', date_kind: 'copied', copies: [e.id] })]),
      ]) as never)
      .mockResolvedValue(payload([], []) as never);
    vi.mocked(deleteLocalData).mockResolvedValue({ deleted: [e.id], refused: {} } as never);
    render(<SettingsLocalData />);
    await screen.findByTestId('local-data-table');
    fireEvent.click(screen.getByTestId(`local-check-${e.id}`));
    fireEvent.click(screen.getByTestId('local-delete-selected'));
    fireEvent.click(screen.getByTestId('local-confirm-delete'));
    await waitFor(() => expect(screen.getByTestId(`local-result-${e.id}`)).toBeTruthy());
    expect(screen.getByTestId(`local-result-${e.id}`).textContent).toContain('Copied 2024-08-02');
  });
});
