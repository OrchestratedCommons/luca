// SPDX-License-Identifier: Apache-2.0

/**
 * Alerts aggregate row shows no stray unlabeled cells
 * ---------------------------------------------------
 * The fix is a shared aggregate-row invariant in DataTable.tsx, not a per-tab point-fix.
 * Invariant: the aggregate row renders exactly one <td> per visible leaf column (same
 * set/order/cell-renderer as data rows). The failure mode: DataTable iterating
 * `table.getLeafHeaders()`, which appends group parent headers in addition to leaves,
 * giving 7 <td>s for the 6-leaf Alerts column set and one stray unlabeled cell.
 *
 * These tests drive the real AlertsTab and real PostTab components against the
 * real DataTable aggregate-renderer.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

// ── mocks: keep DOM-render weight focused on the aggregate row ────────────
vi.mock('../../api/endpoints', () => ({
  getPost2020: vi.fn(),
  getAlerts: vi.fn(),
  getExportUrl: vi.fn(() => ''),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn((err: unknown) => (err instanceof Error ? err.message : 'Export failed.')),
}));
vi.mock('../../components/MapView', () => ({ default: () => null }));
vi.mock('../../components/LocationDetailDrawer', () => ({ default: () => null }));

import { getPost2020, getAlerts } from '../../api/endpoints';
import PostTab from '../../components/PostTab';
import AlertsTab from '../../components/AlertsTab';
import type { Post2020Row, AlertsRow, Post2020Response, AlertsResponse } from '../../types/results';
import DataTable from '../../components/DataTable';

const mkPostRow = (o: Partial<Post2020Row>): Post2020Row => ({
  location_id: 1, name: 'X', load_order: 1, status: 'ok', error: null,
  centroid_lat: 0, centroid_lon: 0,
  total_area_ha: 100, sbtn_area_ha: 50, jrc_area_ha: 50,
  sbtn_loss_ha: 0, jrc_loss_ha: 0,
  sbtn_loss_by_year: { 2021: 0, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  jrc_loss_by_year: { 2021: 0, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
  driver_perm_agric_ha: 0, driver_hard_commod_ha: 0, driver_shift_cult_ha: 0,
  driver_logging_ha: 0, driver_wildfire_ha: 0, driver_settle_infra_ha: 0,
  driver_other_nat_ha: 0,
  dominant_driver: 'None', dominant_share: null,
  is_mixed: false, is_none: true, sbtn_flag: false, jrc_flag: false,
  ...o,
}) as Post2020Row;

const mkAlertsRow = (o: Partial<AlertsRow>): AlertsRow => ({
  location_id: 1, name: 'X', load_order: 1, status: 'ok', error: null,
  total_area_ha: 100, alert_area_ha: 0, sbtn_alert_area_ha: 0, jrc_alert_area_ha: 0,
  window_start: '2026-01-01', window_start_mode: null, window_end: null, window_end_mode: null,
  ...o,
}) as AlertsRow;

const pp = (rows: Post2020Row[], aggregate: Post2020Row | null = null): Post2020Response => ({
  list_id: 'test', rows, aggregate,
});
const ap = (rows: AlertsRow[], aggregate: AlertsRow | null = null): AlertsResponse => ({
  list_id: 'test', rows, aggregate, window: null,
});

describe('shared aggregate-row invariant — alerts ROW (RED pre-fix at 7 vs 6)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAlerts).mockResolvedValue(
      ap([mkAlertsRow({ location_id: 1, name: 'Alpha' }),
          mkAlertsRow({ location_id: 2, name: 'Beta' })],
         mkAlertsRow({ location_id: -1, name: 'All locations' })));
  });

  it('alerts aggregate <td> count === data-row <td> count (no stray cell)', async () => {
    render(
      <AlertsTab
        listId="test"
        lossYears={[2021, 2022]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );

    await screen.findByText('Alpha');
    const aggRow = screen.getByText('All locations').closest('tr')!;
    const dataRow = screen.getByText('Alpha').closest('tr')!;
    const aggCells = aggRow.querySelectorAll('td').length;
    const dataCells = dataRow.querySelectorAll('td').length;
    // A stray group-parent cell would make the aggregate render an extra cell; parity must hold.
    expect(aggCells).toBe(dataCells);
    // Concrete count with the current column set (includes viz-status):
    // order + name + total + 3 alert leaves + viz-status + actions = 8.
    expect(aggCells).toBe(8);
  });

  it('alerts aggregate row has NO action buttons', async () => {
    render(
      <AlertsTab
        listId="test"
        lossYears={[2021, 2022]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );
    await screen.findByText('All locations');
    const aggRow = screen.getByText('All locations').closest('tr')!;
    expect(aggRow.querySelectorAll('button.action-button').length).toBe(0);
  });
});

describe('shared invariant — Post-2020 ROW (parity check; was coincidentally OK pre-fix)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getPost2020).mockResolvedValue(
      pp([mkPostRow({ location_id: 1, name: 'Alpha' }),
          mkPostRow({ location_id: 2, name: 'Beta' })],
         mkPostRow({ location_id: -1, name: 'All locations' })));
  });

  it('Post-2020: aggregate <td> count === data-row <td> count', async () => {
    render(
      <PostTab
        listId="test"
        lossYears={[2021, 2022, 2023, 2024, 2025]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );
    await screen.findByText('All locations');
    const aggRow = screen.getByText('All locations').closest('tr')!;
    const dataRow = screen.getByText('Alpha').closest('tr')!;
    expect(aggRow.querySelectorAll('td').length).toBe(dataRow.querySelectorAll('td').length);
  });

  it('Post-2020 (driversExpanded): aggregate bp stays 1-per-leaf even with dynamic columns', async () => {
    // Expand driver columns: the visible-leaf column set changes; the shared
    // invariant must keep both rows at parity.
    vi.mocked(getPost2020).mockClear();
    vi.mocked(getPost2020).mockResolvedValue(
      pp([mkPostRow({ location_id: 1, name: 'Alpha' })],
         mkPostRow({ location_id: -1, name: 'All locations' })));
    localStorage.setItem('lucanalytics.driversExpanded', 'true');
    render(
      <PostTab
        listId="test"
        lossYears={[2021, 2022, 2023, 2024, 2025]}
        onLossYearsChange={() => {}}
        alertRange={null}
        onAlertRangeChange={() => {}}
      />,
    );
    await screen.findByText('All locations');
    const aggRow = screen.getByText('All locations').closest('tr')!;
    const dataRow = screen.getByText('Alpha').closest('tr')!;
    expect(aggRow.querySelectorAll('td').length).toBe(dataRow.querySelectorAll('td').length);
    localStorage.removeItem('lucanalytics.driversExpanded');
  });
});

describe('invariant: aggregate row not rendered when tab has no aggregate', () => {
  // A tab with aggregateRow=null must not render any aggregate <tr> at all.
  it('DataTable: aggregateRow===null → no .aggregate-row in DOM', () => {
    render(<DataTable data={[{ a: 1, b: 2 }] as any}
                      columns={[{ accessorKey: 'a', header: 'A' }, { accessorKey: 'b', header: 'B' }] as any}
                      aggregateRow={null as any} />);
    expect(document.querySelectorAll('tr.aggregate-row').length).toBe(0);
  });
});

export {};