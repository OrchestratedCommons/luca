// SPDX-License-Identifier: Apache-2.0
/**
 * A list of 5,000 locations is READ, not dumped. The Post-2020 results table pages at 50 rows
 * (or 100) through the same DataTable pagination the new-list review page uses, while search, the status chips
 * and column sort operate on the WHOLE list, and the CSV export still carries every location.
 *
 * The fixture is generated here (never real `data/` content): names `Location 1..5000`, one error row in ten,
 * and a strictly increasing size so a sort is unambiguous.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PostTab from './PostTab';

vi.mock('../api/endpoints', () => ({
  getPost2020: vi.fn(),
  getListVizStatus: vi.fn(() => Promise.resolve({ list_id: 'test-list', rows: [] })),
  postVizTag: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  postVizCancel: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Idle', sort_rank: 2 })),
  postVizRetry: vi.fn(() => Promise.resolve({ ok: true, viz_status: 'Requested', sort_rank: 3 })),
  getExportUrl: vi.fn(() => '/api/lists/test-list/export?analysis=post2020'),
  downloadCsv: vi.fn(() => Promise.resolve()),
  exportErrorMessage: vi.fn(() => 'Export failed.'),
}));

vi.mock('../lib/prefs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/prefs')>()),
  getDriversExpanded: vi.fn(() => false),
}));

vi.mock('./MainMapView', () => ({
  default: vi.fn((props: any) => (
    <div data-testid="main-map" data-location={props.location?.name ?? ''} />
  )),
}));
vi.mock('./LocationDetailDrawer', () => ({ default: vi.fn(() => null) }));

import { getPost2020, getExportUrl, downloadCsv, getListVizStatus } from '../api/endpoints';
import MainMapView from './MainMapView';
import i18n from '../lib/i18n';
import type { Post2020Response } from '../types/results';

const TOTAL = 5000;
const ERROR_EVERY = 10;

const mkRow = (i: number) => ({
  location_id: i,
  name: `Location ${i}`,
  load_order: i,
  status: i % ERROR_EVERY === 0 ? 'error' : 'ok',
  error: i % ERROR_EVERY === 0 ? 'Sample error message' : null,
  wire_state: 'Complete',
  centroid_lat: 0,
  centroid_lon: 0,
  total_area_ha: 100 + i,              // strictly increasing: sort order is unambiguous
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
});

const bigResponse = (): Post2020Response => ({
  list_id: 'test-list',
  aggregate: null,
  rows: Array.from({ length: TOTAL }, (_, idx) => mkRow(idx + 1)),
} as Post2020Response);

const tr = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'common', ...opts });

const renderPostTab = () => render(
  <PostTab
    listId="test-list"
    lossYears={[2021, 2022, 2023, 2024, 2025]}
    onLossYearsChange={() => {}}
    alertRange={null}
    onAlertRangeChange={() => {}}
  />,
);

const dataRows = () => Array.from(document.querySelectorAll('tbody tr.data-row'));
const pageInfo = () => document.querySelector('.pagination-info')?.textContent ?? '';
const rangeLine = () => document.querySelector('.pagination-range')?.textContent ?? '';
const search = () => screen.getByLabelText(tr('table.searchLocations'));
const chip = (label: string) => screen.getByRole('button', { name: label });
const nextPage = () => fireEvent.click(screen.getByRole('button', { name: tr('actions.next') }));

describe('PostTab paginates a 5,000-location list', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getListVizStatus).mockResolvedValue({ list_id: 'test-list', rows: [] } as any);
    vi.mocked(getPost2020).mockResolvedValue(bigResponse());
    vi.mocked(getExportUrl).mockReturnValue('/api/lists/test-list/export?analysis=post2020');
  });

  it('shows 50 rows on page 1 of 100 and states the whole-list range', async () => {
    renderPostTab();
    await screen.findByText('Location 1');

    expect(dataRows()).toHaveLength(50);
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 100 }));
    expect(rangeLine()).toBe(tr('table.rangeAllLocations', { from: 1, to: 50, count: TOTAL }));
    // The whole 5,000 rows are NOT in the document: the page renders one slice.
    expect(document.body.textContent).not.toContain('Location 5000');
  });

  it('offers 50 / 100 rows per page, remembers the choice, and re-slices', async () => {
    renderPostTab();
    await screen.findByText('Location 1');

    const sizeSelect = screen.getByLabelText(tr('table.rowsPerPage')) as HTMLSelectElement;
    expect(Array.from(sizeSelect.options).map((o) => o.value)).toEqual(['50', '100']);
    expect(sizeSelect.value).toBe('50');

    fireEvent.change(sizeSelect, { target: { value: '100' } });

    await waitFor(() => expect(dataRows()).toHaveLength(100));
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 50 }));
    expect(window.localStorage.getItem('lucanalytics.listTablePageSize')).toBe('100');
  });

  it('searches the whole list, so a row on the last page is found', async () => {
    renderPostTab();
    await screen.findByText('Location 1');
    expect(document.body.textContent).not.toContain('Location 5000');

    fireEvent.change(search(), { target: { value: 'Location 5000' } });

    expect(await screen.findByText('Location 5000')).toBeTruthy();
    expect(dataRows()).toHaveLength(1);
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 1 }));
    expect(rangeLine()).toBe(tr('table.rangeMatchingLocations', {
      from: 1, to: 1, count: 1, total: TOTAL,
    }));
  });

  it('sorts across pages and returns to page 1 when the sort changes', async () => {
    renderPostTab();
    await screen.findByText('Location 1');

    nextPage();
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 2, y: 100 }));

    // Sort by size. A first click on an unsorted column sorts DESCENDING (enableSortingRemoval's cycle:
    // desc → asc → none), so the largest location — the last page of the default order — leads page 1.
    const sizeHeader = screen.getByRole('button', { name: new RegExp(tr('table.colSizeHa').replace(/[()]/g, '\\$&')) });
    fireEvent.click(sizeHeader);

    await waitFor(() => expect(dataRows()[0].textContent).toContain('Location 5000'));
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 100 }));

    // The sorted order continues past the first page: page 2 starts at the 51st largest.
    nextPage();
    await waitFor(() => expect(dataRows()[0].textContent).toContain('Location 4950'));
  });

  it('counts the whole list in the status chips and filters the whole list', async () => {
    renderPostTab();
    await screen.findByText('Location 1');

    const okCount = TOTAL - TOTAL / ERROR_EVERY;
    const errorCount = TOTAL / ERROR_EVERY;
    expect(chip(`${tr('actions.all')} (${TOTAL.toLocaleString()})`)).toBeTruthy();
    expect(chip(`${tr('enums.status.ok')} (${okCount.toLocaleString()})`)).toBeTruthy();

    fireEvent.click(chip(`${tr('enums.status.error')} (${errorCount.toLocaleString()})`));

    await waitFor(() => expect(rangeLine()).toBe(tr('table.rangeMatchingLocations', {
      from: 1, to: 50, count: errorCount, total: TOTAL,
    })));
    expect(dataRows()).toHaveLength(50);
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: errorCount / 50 }));
    // Chip counts stay whole-list while the filter is active.
    expect(chip(`${tr('actions.all')} (${TOTAL.toLocaleString()})`)).toBeTruthy();
  });

  it('returns to page 1 when the search changes', async () => {
    renderPostTab();
    await screen.findByText('Location 1');

    nextPage();
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 2, y: 100 }));

    fireEvent.change(search(), { target: { value: 'Location 4999' } });
    await waitFor(() => expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 1 })));
  });

  it('selects a row on page 3 and focuses the map on it', async () => {
    renderPostTab();
    await screen.findByText('Location 1');

    nextPage();
    nextPage();
    expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 3, y: 100 }));

    const firstOnPage3 = dataRows()[0];
    const name = firstOnPage3.querySelectorAll('td')[1].textContent ?? '';
    expect(name).toBe('Location 101');

    const mapButton = Array.from(firstOnPage3.querySelectorAll('button'))
      .find((b) => (b.textContent ?? '').toLowerCase() === tr('actions.map').toLowerCase());
    expect(mapButton).toBeTruthy();
    fireEvent.click(mapButton!);

    expect(screen.getByTestId('main-map').getAttribute('data-location')).toBe(name);
    expect(vi.mocked(MainMapView)).toHaveBeenCalled();
  });

  it('exports the WHOLE list from a filtered, paged view (never only the visible page)', async () => {
    renderPostTab();
    await screen.findByText('Location 1');

    nextPage();
    fireEvent.change(search(), { target: { value: 'Location 4999' } });
    await waitFor(() => expect(pageInfo()).toBe(tr('table.pageOfPages', { x: 1, y: 1 })));

    fireEvent.click(screen.getByRole('button', { name: tr('actions.downloadCsv') }));

    await waitFor(() => expect(vi.mocked(downloadCsv)).toHaveBeenCalled());
    // The export URL is the whole-list export: no page, page size, search or filter rides on it.
    expect(vi.mocked(getExportUrl)).toHaveBeenCalledWith('test-list', 'post2020');
  });
});
