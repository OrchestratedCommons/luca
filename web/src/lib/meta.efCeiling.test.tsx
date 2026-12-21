// SPDX-License-Identifier: Apache-2.0
// A pool past the palette ceiling makes the EF map unavailable through the existing null path.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MetaProvider } from './meta';
import { getEfLookback, setEfLookback } from './lossConfig';
import { EF_PALETTE_LAST } from './efPalette';
import EfTab from '../components/EfTab';
import fixture from '../components/fixtures/synthetic5.ef.json';

vi.mock('../api/endpoints', () => ({
  getMeta: vi.fn(),
  getEf: vi.fn(),
  patchEfYield: vi.fn(),
  getListVizStatus: vi.fn(),
  postVizTag: vi.fn(), postVizCancel: vi.fn(), postVizRetry: vi.fn(),
  getExportUrl: vi.fn(() => '/x'), downloadCsv: vi.fn(), exportErrorMessage: vi.fn(() => 'x'),
}));
vi.mock('../components/MapView', () => ({ default: () => null }));
vi.mock('../components/LocationDetailDrawer', () => ({ default: () => null }));
import { getEf, getListVizStatus, getMeta } from '../api/endpoints';

const meta = (last: number) => ({
  loss_years: [2021], driver_keys: [], driver_labels: {}, none_floor_ha: 0.09, mixed_threshold: 0.05,
  show_eudr_badge: false, units: {},
  ef_lookback: { years: Array.from({ length: 20 }, (_, i) => last - 19 + i), window_years: 20 },
});
const mount = async (last: number) => {
  vi.mocked(getMeta).mockResolvedValue(meta(last) as never);
  vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'l', rows: [] } as never);
  vi.mocked(getEf).mockResolvedValue(fixture.response2025 as never);
  render(<MetaProvider><EfTab listId="l" listName="S" lossYears={[2021]} onLossYearsChange={() => {}}
    alertRange={null} onAlertRangeChange={() => {}} /></MetaProvider>);
  await screen.findByText('Synthetic Plot 001');
};
afterEach(() => { setEfLookback(null); vi.restoreAllMocks(); });

describe('MetaProvider EF palette ceiling', () => {
  it('past the ceiling: no Map action, getEfLookback null, console.error names the year', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount(EF_PALETTE_LAST + 1);
    await waitFor(() => expect(getEfLookback()).toBeNull());
    expect(screen.queryAllByRole('button', { name: 'MAP' })).toHaveLength(0);
    expect(err.mock.calls.some((c) => String(c[0]).includes(String(EF_PALETTE_LAST + 1)))).toBe(true);
  });
  it('at the ceiling: the Map stays', async () => {
    await mount(EF_PALETTE_LAST);
    await waitFor(() => expect(getEfLookback()).not.toBeNull());
    expect(screen.queryAllByRole('button', { name: 'MAP' }).length).toBeGreaterThan(0);
  });
});
