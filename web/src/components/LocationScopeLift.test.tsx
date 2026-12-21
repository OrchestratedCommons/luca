// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AlertsTab from './AlertsTab';
import PostTab from './PostTab';
import { getAlerts, getListVizStatus, getPost2020 } from '../api/endpoints';
import LocationDetailDrawer from './LocationDetailDrawer';
import MapView from './MapView';
import { initialScopeOverride, type ScopeOverrideState } from '../lib/scopeOverride';

vi.mock('../api/endpoints', () => ({
  getAlerts: vi.fn(),
  getPost2020: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'list-1', rows: [] })),
  postVizTag: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  postVizCancel: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
  postVizRetry: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
}));
vi.mock('./MapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: vi.fn(() => null) }));

const alertsRow = (locationId: number, name: string) => ({
  location_id: locationId,
  name,
  load_order: locationId,
  status: 'ok',
  error: null,
  wire_state: 'Complete',
  total_area_ha: 100,
  alert_area_ha: 1,
  sbtn_alert_area_ha: 1,
  jrc_alert_area_ha: 0,
  window_start: null,
});

const postRow = (locationId: number, name: string) => ({
  location_id: locationId,
  name,
  load_order: locationId,
  status: 'ok',
  error: null,
  wire_state: 'Complete',
  centroid_lat: 0,
  centroid_lon: 0,
  total_area_ha: 100,
  sbtn_area_ha: 50,
  jrc_area_ha: 50,
  sbtn_loss_ha: 0,
  jrc_loss_ha: 0,
  sbtn_loss_by_year: { 2024: 0 },
  jrc_loss_by_year: { 2024: 0 },
  driver_perm_agric_ha: 0,
  driver_hard_commod_ha: 0,
  driver_shift_cult_ha: 0,
  driver_logging_ha: 0,
  driver_wildfire_ha: 0,
  driver_settle_infra_ha: 0,
  driver_other_nat_ha: 0,
  dominant_driver: 'None detected',
  dominant_share: null,
  is_mixed: false,
  is_none: true,
  sbtn_flag: false,
  jrc_flag: false,
});

const overrideA: ScopeOverrideState = {
  lossYears: null,
  alerts: { start: '2024-02-01', end: '2024-02-29' },
};
const overrideB: ScopeOverrideState = {
  lossYears: null,
  alerts: { start: '2024-03-01', end: '2024-03-31' },
};

const clickRowAction = async (rowName: string, action: RegExp) => {
  const row = (await screen.findByText(rowName)).closest('tr');
  expect(row).toBeTruthy();
  fireEvent.click(within(row as HTMLElement).getByRole('button', { name: action }));
};

const lastDrawerProps = () => vi.mocked(LocationDetailDrawer).mock.calls.at(-1)?.[0] as any;

describe('Location scope lift across tab parents', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'list-1', rows: [] } as any);
  });

  it('AlertsTab keeps per-location scope above drawer/map swap and restores deterministically', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [alertsRow(10, 'A'), alertsRow(11, 'B')],
    } as any);

    render(
      <AlertsTab
        listId="list-1"
        analyses={['alerts']}
        lossYears={[2024]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );

    await clickRowAction('A', /details/i);
    lastDrawerProps().onAlertScopeChange(overrideA);

    await waitFor(() => {
      expect(lastDrawerProps().alertScope).toEqual(overrideA);
    });

    await clickRowAction('A', /map/i);
    expect(vi.mocked(MapView).mock.calls.length).toBeGreaterThan(0);

    await clickRowAction('A', /details/i);
    await waitFor(() => {
      expect(lastDrawerProps().alertScope).toEqual(overrideA);
    });

    await clickRowAction('B', /details/i);
    await waitFor(() => {
      expect(lastDrawerProps().alertScope).toEqual(initialScopeOverride());
    });

    await clickRowAction('A', /details/i);
    await waitFor(() => {
      expect(lastDrawerProps().alertScope).toEqual(overrideA);
    });

    await clickRowAction('B', /details/i);
    lastDrawerProps().onAlertScopeChange(overrideB);
    await waitFor(() => {
      expect(lastDrawerProps().alertScope).toEqual(overrideB);
    });

    await clickRowAction('A', /details/i);
    await waitFor(() => {
      expect(lastDrawerProps().alertScope).toEqual(overrideA);
    });
  });

  it('PostTab holds the same lifted scope contract for per-location restore', async () => {
    vi.mocked(getPost2020).mockResolvedValue({
      list_id: 'list-1',
      aggregate: null,
      rows: [postRow(10, 'Post A'), postRow(11, 'Post B')],
    } as any);

    render(
      <PostTab
        listId="list-1"
        analyses={['alerts']}
        lossYears={[2024]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );

    await clickRowAction('Post A', /details/i);
    lastDrawerProps().onAlertScopeChange(overrideA);
    await waitFor(() => {
      expect(lastDrawerProps().alertScope).toEqual(overrideA);
    });

    await clickRowAction('Post B', /details/i);
    await waitFor(() => {
      expect(lastDrawerProps().alertScope).toEqual(initialScopeOverride());
    });

    await clickRowAction('Post A', /details/i);
    await waitFor(() => {
      expect(lastDrawerProps().alertScope).toEqual(overrideA);
    });
  });

  it('composite key prevents list-1 override from leaking into list-2 same location id', async () => {
    vi.mocked(getAlerts)
      .mockResolvedValueOnce({
        list_id: 'list-1',
        window: null,
        aggregate: null,
        rows: [alertsRow(5, 'L1 Row')],
      } as any)
      .mockResolvedValueOnce({
        list_id: 'list-2',
        window: null,
        aggregate: null,
        rows: [alertsRow(5, 'L2 Row')],
      } as any);

    const { rerender } = render(
      <AlertsTab
        listId="list-1"
        analyses={['alerts']}
        lossYears={[2024]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );

    await clickRowAction('L1 Row', /details/i);
    lastDrawerProps().onAlertScopeChange(overrideA);
    await waitFor(() => {
      expect(lastDrawerProps().alertScope).toEqual(overrideA);
    });

    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'list-2', rows: [] } as any);
    rerender(
      <AlertsTab
        listId="list-2"
        analyses={['alerts']}
        lossYears={[2024]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );

    await clickRowAction('L2 Row', /details/i);
    await waitFor(() => {
      expect(lastDrawerProps().alertScope).toEqual(initialScopeOverride());
    });
  });
});
