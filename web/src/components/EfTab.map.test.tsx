// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import EfTab from './EfTab';
import { MetaValueProvider } from '../lib/meta';
import { useEfLookbackRange } from './MapView.efLookback';
import { efWindow } from '../lib/efLookback';
import fixture from './fixtures/synthetic5.ef.json';
import type { AppMeta } from '../types/results';

vi.mock('../api/endpoints', () => ({
  getEf: vi.fn(),
  patchEfYield: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'list-1', rows: [] })),
  postVizTag: vi.fn(),
  postVizCancel: vi.fn(),
  postVizRetry: vi.fn(),
  getExportUrl: vi.fn(() => '/export-url'),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn(() => 'Export failed.'),
}));
vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: () => null }));

import { getEf, getListVizStatus } from '../api/endpoints';
import MapView from './MapView';

const POOL = Array.from({ length: 25 }, (_, i) => 2001 + i);
const META: AppMeta = {
  loss_years: [2021], driver_keys: [], driver_labels: {}, none_floor_ha: 0.09, mixed_threshold: 0.05,
  show_eudr_badge: false, units: {},
  ef_lookback: { years: POOL, window_years: 20 },
};

const renderTab = (meta: AppMeta) => render(
  <MetaValueProvider value={meta}>
    <EfTab
      listId="list-1" listName="Sample" lossYears={[2021]} onLossYearsChange={() => {}}
      alertRange={null} onAlertRangeChange={() => {}}
    />
  </MetaValueProvider>,
);
const mapButtons = () => screen.queryAllByRole('button', { name: 'MAP' });
const lastMapProps = () => vi.mocked(MapView).mock.calls.at(-1)![0] as any;

describe('EfTab map', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'list-1', rows: [] } as never);
    vi.mocked(MapView).mockImplementation((() => null) as never);
    vi.mocked(getEf).mockImplementation((async (_l: string, y?: number) =>
      (y === 2024 ? fixture.response2024 : fixture.response2025)) as never);
  });

  it('offers no Map when meta.ef_lookback is null or absent', async () => {
    const { unmount } = renderTab({ ...META, ef_lookback: null });
    await screen.findByText('Synthetic Plot 001');
    expect(mapButtons()).toHaveLength(0);
    unmount();
    const { ef_lookback: _omit, ...older } = META;
    renderTab(older as AppMeta);
    await screen.findByText('Synthetic Plot 001');
    expect(mapButtons()).toHaveLength(0);
  });

  it('offers Map when ef_lookback is non-null and opens with eftcl on, tcl and alerts hidden, range = the shown year window', async () => {
    renderTab(META);
    await screen.findByText('Synthetic Plot 001');
    expect(mapButtons().length).toBeGreaterThan(0);
    fireEvent.click(mapButtons()[0]);
    await waitFor(() => expect(vi.mocked(MapView)).toHaveBeenCalled());
    const props = lastMapProps();
    expect(props.isOpen).toBe(true);
    // The EF group's profile (lib/mapGroups.ts) now owns the opening visibility; the tab passes only the group.
    expect(props.mapGroup).toBe('ef');
    expect(props.initialLayerVisibility).toBeUndefined();
    const [from, to] = efWindow(2025, 20);
    expect(props.efLookback.years).toEqual(POOL.filter((y) => y >= from && y <= to));
    expect(props.efLookback.years[0]).toBe(2006);
    expect(props.efLookback.years.at(-1)).toBe(2025);
    expect(props.efLookback.pool).toEqual(POOL);
  });

  it("the map's default range start equals the helper text's from-year (window_years 20)", async () => {
    renderTab(META);
    await screen.findByText('Synthetic Plot 001');
    fireEvent.click(mapButtons()[0]);
    await waitFor(() => expect(vi.mocked(MapView)).toHaveBeenCalled());
    const start = lastMapProps().efLookback.years[0];
    expect(screen.getByText(new RegExp(`using emissions from ${start} to 2025`))).toBeTruthy();
  });

  it('a year-select change hands the map the new year window', async () => {
    renderTab(META);
    await screen.findByText('Synthetic Plot 001');
    fireEvent.click(mapButtons()[0]);
    await waitFor(() => expect(vi.mocked(MapView)).toHaveBeenCalled());
    fireEvent.change(document.getElementById('ef-year-select')!, { target: { value: '2024' } });
    await waitFor(() => expect(lastMapProps().efLookback.years.at(-1)).toBe(2024));
    expect(lastMapProps().efLookback.years[0]).toBe(2005);
  });
});

describe('useEfLookbackRange re-seed rule', () => {
  const win = (y: number) => POOL.filter((p) => p >= y - 19 && p <= y);
  const mount = (years: number[]) => renderHook(
    ({ y }) => useEfLookbackRange({ years: y, pool: POOL }, true, 7),
    { initialProps: { y: years } },
  );

  it('starts on the default and re-seeds when the default changes while the user has not edited', () => {
    const h = mount(win(2025));
    expect(h.result.current.years).toEqual(win(2025));
    h.rerender({ y: win(2024) });
    expect(h.result.current.years).toEqual(win(2024));
  });

  it('keeps a range the user edited in the map when the default changes', () => {
    const h = mount(win(2025));
    act(() => h.result.current.onChange([2010, 2011]));
    h.rerender({ y: win(2024) });
    expect(h.result.current.years).toEqual([2010, 2011]);
  });
});
