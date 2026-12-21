// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import AlertsTab from './AlertsTab';

vi.mock('../api/endpoints', () => ({
  getAlerts: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'list-1', rows: [] })),
  postVizTag: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  postVizCancel: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
  postVizRetry: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
}));

vi.mock('./MapView', () => ({
  default: vi.fn(() => <div data-testid="map-view" />),
}));
vi.mock('./LocationDetailDrawer', () => ({
  default: vi.fn(() => <div data-testid="detail-drawer" />),
}));

import { getAlerts, getListVizStatus } from '../api/endpoints';

const mkRow = (overrides: Record<string, any>) => ({
  location_id: 1,
  name: 'Alerts Location',
  load_order: 0,
  status: 'ok',
  error: null,
  wire_state: 'Complete',
  total_area_ha: 100,
  alert_area_ha: 2,
  sbtn_alert_area_ha: 1,
  jrc_alert_area_ha: 1,
  window_start: null,
  ...overrides,
});

const renderAlertsTab = () => render(
  <AlertsTab
    listId="list-1"
    lossYears={[2021, 2022]}
    onLossYearsChange={() => {}}
    alertRange={null}
    onAlertRangeChange={() => {}}
  />,
);

describe('AlertsTab drawer/map state exclusion', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'list-1', rows: [] } as any);
  });

  it('mounts only one surface at a time when switching Details ↔ Map', async () => {
    vi.mocked(getAlerts).mockResolvedValue({
      list_id: 'list-1',
      window: null,
      aggregate: null,
      rows: [
        mkRow({ location_id: 201, name: 'Alerts A' }),
        mkRow({ location_id: 202, name: 'Alerts B', load_order: 1 }),
      ],
    } as any);

    renderAlertsTab();

    const rowA = (await screen.findByText('Alerts A')).closest('tr');
    expect(rowA).toBeTruthy();

    fireEvent.click(within(rowA!).getByRole('button', { name: /^details$/i }));
    expect(screen.getByTestId('detail-drawer')).toBeTruthy();
    expect(screen.queryByTestId('map-view')).toBeNull();

    fireEvent.click(within(rowA!).getByRole('button', { name: /^map$/i }));
    expect(screen.getByTestId('map-view')).toBeTruthy();
    expect(screen.queryByTestId('detail-drawer')).toBeNull();

    fireEvent.click(within(rowA!).getByRole('button', { name: /^details$/i }));
    expect(screen.getByTestId('detail-drawer')).toBeTruthy();
    expect(screen.queryByTestId('map-view')).toBeNull();
  });
});
