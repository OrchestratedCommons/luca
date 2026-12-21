// SPDX-License-Identifier: Apache-2.0
/**
 * The list page's whole-list search/filter/paging primitives (web/src/lib/listTable.ts) and the prefs entry
 * that remembers the rows-per-page choice. Pure functions: no DOM table needed.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  LIST_PAGE_SIZES,
  filterLocationRows,
  locationStatusCounts,
  makeListRangeLabel,
  matchesLocationQuery,
} from './listTable';
import { DEFAULT_LIST_TABLE_PAGE_SIZE, getListTablePageSize, setListTablePageSize } from './prefs';

const rows = [
  { location_id: 1, name: 'Alpha Farm', status: 'ok' },
  { location_id: 2, name: 'Beta Ranch', status: 'error' },
  { location_id: 3, name: 'Gamma Farm', status: 'ok' },
  { location_id: 250, name: null, status: 'ok' },
];

describe('listTable whole-list search and filter', () => {
  it('offers the two list page sizes with 50 as the default', () => {
    expect([...LIST_PAGE_SIZES]).toEqual([50, 100]);
    expect(DEFAULT_LIST_TABLE_PAGE_SIZE).toBe(50);
    expect(getListTablePageSize()).toBe(50);
  });

  it('matches a name substring case-insensitively and a location id prefix', () => {
    expect(matchesLocationQuery(rows[0], '')).toBe(true);
    expect(matchesLocationQuery(rows[0], '   ')).toBe(true);
    expect(matchesLocationQuery(rows[0], 'alpha')).toBe(true);
    expect(matchesLocationQuery(rows[0], 'FARM')).toBe(true);
    expect(matchesLocationQuery(rows[0], 'Beta')).toBe(false);
    expect(matchesLocationQuery(rows[3], '25')).toBe(true);   // id prefix, name is NULL
    expect(matchesLocationQuery(rows[3], 'farm')).toBe(false);
  });

  it('filters the whole set by search and status, and counts the whole set', () => {
    expect(filterLocationRows(rows, '', 'all').map((r) => r.location_id)).toEqual([1, 2, 3, 250]);
    expect(filterLocationRows(rows, 'farm', 'all').map((r) => r.location_id)).toEqual([1, 3]);
    expect(filterLocationRows(rows, '', 'ok').map((r) => r.location_id)).toEqual([1, 3, 250]);
    expect(filterLocationRows(rows, 'farm', 'error')).toEqual([]);

    // Chip counts are whole-list, not the current page's or the filter's.
    expect(locationStatusCounts(rows)).toEqual({ all: 4, ok: 3, error: 1 });
    expect(locationStatusCounts([])).toEqual({ all: 0, ok: 0, error: 0 });
  });

  it('states the whole-list total when a search or filter narrows the range', () => {
    const t = (key: string, opts?: Record<string, unknown>) => `${key}:${JSON.stringify(opts)}`;
    const range = makeListRangeLabel(t, 5000);

    expect(range(1, 50, 5000)).toBe('table.rangeAllLocations:{"from":1,"to":50,"count":5000}');
    expect(range(1, 50, 500)).toBe(
      'table.rangeMatchingLocations:{"from":1,"to":50,"count":500,"total":5000}',
    );
  });

  it('remembers the chosen rows-per-page and refuses an off-menu size', () => {
    setListTablePageSize(100);
    expect(window.localStorage.getItem('lucanalytics.listTablePageSize')).toBe('100');
    expect(getListTablePageSize()).toBe(100);

    setListTablePageSize(25);                       // not on this menu: ignored, the stored choice stands
    expect(getListTablePageSize()).toBe(100);

    window.localStorage.setItem('lucanalytics.listTablePageSize', 'abc');
    expect(getListTablePageSize()).toBe(50);
  });
});

describe('listTable prefs are independent of the review page menu', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('a review-page size (25) is not adopted by the list page', () => {
    window.localStorage.setItem('lucanalytics.importReviewPageSize', '25');
    expect(getListTablePageSize()).toBe(50);
  });
});
