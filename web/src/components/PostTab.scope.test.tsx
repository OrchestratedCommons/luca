// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import PostTab from './PostTab';

vi.mock('../api/endpoints', () => ({
  getPost2020: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'list-1', rows: [] })),
  postVizTag: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  postVizCancel: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
  postVizRetry: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
}));

vi.mock('../lib/prefs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/prefs')>()),
  getDriversExpanded: vi.fn(() => false),
}));

vi.mock('./MapView', () => ({
  default: vi.fn(() => <div data-testid="map-view" />),
}));
vi.mock('./LocationDetailDrawer', () => ({
  default: vi.fn(() => <div data-testid="detail-drawer" />),
}));

import { getPost2020, getListVizStatus } from '../api/endpoints';
import type { Post2020Response } from '../types/results';

const mkRow = (overrides: Record<string, any>) => ({
  location_id: 1,
  name: 'Scoped Location',
  load_order: 0,
  status: 'ok',
  error: null,
  wire_state: 'Complete',
  centroid_lat: 0,
  centroid_lon: 0,
  total_area_ha: 100,
  sbtn_area_ha: 50,
  jrc_area_ha: 50,
  sbtn_loss_ha: 1,
  jrc_loss_ha: 1,
  sbtn_loss_by_year: { 2021: 1, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  jrc_loss_by_year: { 2021: 1, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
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
  ...overrides,
});

const makeResponse = (rows: any[]): Post2020Response => ({
  list_id: 'list-1',
  aggregate: null,
  rows,
});

const renderPostTab = () => render(
  <PostTab
    listId="list-1"
    lossYears={[2021, 2022, 2023, 2024, 2025]}
    onLossYearsChange={() => {}}
    alertRange={null}
    onAlertRangeChange={() => {}}
  />,
);

describe('PostTab drawer/map state exclusion', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'list-1', rows: [] } as any);
  });

  it('mounts only one surface at a time when switching Details ↔ Map', async () => {
    vi.mocked(getPost2020).mockResolvedValue(makeResponse([
      mkRow({ location_id: 101, name: 'Location A' }),
      mkRow({ location_id: 102, name: 'Location B', load_order: 1 }),
    ]));

    renderPostTab();

    const rowA = (await screen.findByText('Location A')).closest('tr');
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
