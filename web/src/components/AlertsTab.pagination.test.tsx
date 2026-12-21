// SPDX-License-Identifier: Apache-2.0
/**
 * The Recent Disturbance Alerts table is a per-location table on the same page, so it pages
 * through the SAME DataTable pagination and the SAME remembered rows-per-page choice as the Post-2020 results
 * table — 50 / 100, default 50 — with whole-list search, status chips and range line, and an export that
 * still carries every location.
 *
 * The 5,000-row fixture is generated here (never real `data/` content).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AlertsTab from './AlertsTab';

vi.mock('../api/endpoints', () => ({
  getAlerts: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'test-list', rows: [] })),
  postVizTag: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  postVizCancel: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
  postVizRetry: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  getExportUrl: vi.fn(() => '/api/lists/test-list/export?analysis=alerts'),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn(() => 'Export failed.'),
}));

vi.mock('./MainMapView', () => ({ default: vi.fn(() => null) }));
vi.mock('./LocationDetailDrawer', () => ({ default: vi.fn(() => null) }));

import { getAlerts, getExportUrl, downloadCsv, getListVizStatus } from '../api/endpoints';
import i18n from '../lib/i18n';

const TOTAL = 5000;
const ERROR_EVERY = 10;

const mkRow = (i: number) => ({
  location_id: i,
  name: `Location ${i}`,
  load_order: i,
  status: i % ERROR_EVERY === 0 ? 'error' : 'ok',
  error: i % ERROR_EVERY === 0 ? 'Sample error message' : null,
  wire_state: 'Complete',
  total_area_ha: 100 + i,
  alert_area_ha: 2,
  sbtn_alert_area_ha: 1,
  jrc_alert_area_ha: 1,
  window_start: null,
});

const bigResponse = () => ({
  list_id: 'test-list',
  window: null,
  aggregate: null,
  rows: Array.from({ length: TOTAL }, (_, idx) => mkRow(idx + 1)),
});

const tr = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...opts });

const renderAlertsTab = () => render(
  <AlertsTab
    listId="test-list"
    lossYears={[2021, 2022]}
    onLossYearsChange={() => {}}
    alertRange={null}
    onAlertRangeChange={() => {}}
  />,
);

const dataRows = () => Array.from(document.querySelectorAll('tbody tr.data-row'));
const pageInfo = () => document.querySelector('.pagination-info')?.textContent ?? '';
const rangeLine = () => document.querySelector('.pagination-range')?.textContent ?? '';

describe('AlertsTab paginates a 5,000-location list', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'test-list', rows: [] } as any);
    vi.mocked(getAlerts).mockResolvedValue(bigResponse() as any);
    vi.mocked(getExportUrl).mockReturnValue('/api/lists/test-list/export?analysis=alerts');
  });

  it('pages at 50 rows by default and reports 100 pages over the whole list', async () => {
    renderAlertsTab();
    await screen.findByText('Location 1');

    expect(dataRows()).toHaveLength(50);
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 100 }));
    expect(rangeLine()).toBe(tr('table.rangeAllLocations', { from: 1, to: 50, count: TOTAL }));

    const sizeSelect = screen.getByLabelText(tr('table.rowsPerPage')) as HTMLSelectElement;
    expect(Array.from(sizeSelect.options).map((o) => o.value)).toEqual(['50', '100']);
  });

  it('adopts the rows-per-page choice the results table remembered', async () => {
    window.localStorage.setItem('lucanalytics.listTablePageSize', '100');

    renderAlertsTab();
    await screen.findByText('Location 1');

    expect(dataRows()).toHaveLength(100);
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 50 }));
  });

  it('searches and filters the whole list, with whole-list chip counts', async () => {
    renderAlertsTab();
    await screen.findByText('Location 1');

    fireEvent.change(screen.getByLabelText(tr('table.searchLocations')), {
      target: { value: 'Location 5000' },
    });

    expect(await screen.findByText('Location 5000')).toBeTruthy();
    expect(dataRows()).toHaveLength(1);
    expect(rangeLine()).toBe(tr('table.rangeMatchingLocations', {
      from: 1, to: 1, count: 1, total: TOTAL,
    }));

    fireEvent.change(screen.getByLabelText(tr('table.searchLocations')), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', {
      name: `${tr('enums.status.error')} (${(TOTAL / ERROR_EVERY).toLocaleString()})`,
    }));

    await waitFor(() => expect(rangeLine()).toBe(tr('table.rangeMatchingLocations', {
      from: 1, to: 50, count: TOTAL / ERROR_EVERY, total: TOTAL,
    })));
    expect(dataRows()).toHaveLength(50);
  });

  it('exports every location from a filtered view (the export is never scoped to the page)', async () => {
    renderAlertsTab();
    await screen.findByText('Location 1');

    fireEvent.change(screen.getByLabelText(tr('table.searchLocations')), {
      target: { value: 'Location 4999' },
    });
    await waitFor(() => expect(dataRows()).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: tr('actions.downloadCsv') }));

    await waitFor(() => expect(vi.mocked(downloadCsv)).toHaveBeenCalled());
    expect(vi.mocked(getExportUrl)).toHaveBeenCalledWith('test-list', 'alerts', undefined, undefined);
  });
});
