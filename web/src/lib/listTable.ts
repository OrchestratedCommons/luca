// SPDX-License-Identifier: Apache-2.0
/**
 * The list page's per-location table behaviour: rows-per-page (shared by every table on the page and
 * remembered in the prefs store), whole-list search, whole-list status filter, and the "Showing a–b of N"
 * range line. ONE module for PostTab and AlertsTab so the two tables cannot drift apart, and so the page
 * sizes come from the same `DataTable` pagination the new-list review page uses (no second framework).
 *
 * Every predicate here runs on the WHOLE row set the endpoint served, never on the rendered page: the
 * pagination slice is DataTable's, downstream of this filter.
 */
import { useCallback, useMemo, useState } from 'react';
import {
  DEFAULT_LIST_TABLE_PAGE_SIZE,
  LIST_TABLE_PAGE_SIZES,
  getListTablePageSize,
  setListTablePageSize,
} from './prefs';

/** The rows-per-page menu for the list page's tables: 50 (default) or 100. */
export const LIST_PAGE_SIZES = LIST_TABLE_PAGE_SIZES;

/** The list page's rows-per-page state: `[size, setSize]`, where setSize also remembers the choice. */
export function useListTablePageSize(): [number, (size: number) => void] {
  const [pageSize, setPageSize] = useState<number>(() => getListTablePageSize());
  const change = useCallback((size: number) => {
    setPageSize(size);
    setListTablePageSize(size);
  }, []);
  return [pageSize, change];
}

export type ListStatusFilter = 'all' | 'ok' | 'error';

/** The fields the whole-list search reads. Both served row shapes carry them. */
export interface ListTableRow {
  location_id: number;
  name?: string | null;
  status?: string | null;
}

/**
 * A row matches when its name contains the query (case-insensitive, in the reader's locale) or its
 * location id starts with the digits typed. An empty/whitespace query matches every row.
 */
export function matchesLocationQuery(row: ListTableRow, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (needle === '') return true;
  const name = (row.name ?? '').toLocaleLowerCase();
  if (name.includes(needle)) return true;
  return String(row.location_id).startsWith(needle);
}

/** Whole-list search + status filter, applied in that order. */
export function filterLocationRows<T extends ListTableRow>(
  rows: T[],
  query: string,
  status: ListStatusFilter,
): T[] {
  return rows.filter((row) => {
    if (status === 'ok' && row.status !== 'ok') return false;
    if (status === 'error' && row.status === 'ok') return false;
    return matchesLocationQuery(row, query);
  });
}

/** Whole-list counts behind the status chips: every served row, regardless of the active filter. */
export function locationStatusCounts(rows: ListTableRow[]): { all: number; ok: number; error: number } {
  let ok = 0;
  for (const row of rows) if (row.status === 'ok') ok += 1;
  return { all: rows.length, ok, error: rows.length - ok };
}

export interface ListTableFilterState<T> {
  query: string;
  setQuery: (q: string) => void;
  status: ListStatusFilter;
  setStatus: (s: ListStatusFilter) => void;
  /** The rows the table shows, before pagination: the WHOLE served set narrowed by search + filter. */
  rows: T[];
  /** Whole-list chip counts (unaffected by the active search/filter). */
  counts: { all: number; ok: number; error: number };
  clear: () => void;
}

/**
 * Search + status filter over the whole served row set. A new search/filter narrows `rows`, and the
 * table returns to page 1 because its data array changed (DataTable's documented auto-reset).
 */
export function useListTableFilter<T extends ListTableRow>(rows: T[]): ListTableFilterState<T> {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<ListStatusFilter>('all');

  const filtered = useMemo(() => filterLocationRows(rows, query, status), [rows, query, status]);
  const counts = useMemo(() => locationStatusCounts(rows), [rows]);
  const clear = useCallback(() => {
    setQuery('');
    setStatus('all');
  }, []);

  return { query, setQuery, status, setStatus, rows: filtered, counts, clear };
}

export type ListRangeLabel = (from: number, to: number, count: number) => string;

/**
 * The "Showing a–b of N" line. `count` is the rows AFTER search/filter and BEFORE pagination; when a
 * filter narrows the set the whole-list total is stated too, so a narrowed count is never read as the
 * list's size.
 */
export function makeListRangeLabel(
  t: (key: string, opts?: Record<string, unknown>) => string,
  total: number,
): ListRangeLabel {
  return (from, to, count) => (count === total
    ? t('table.rangeAllLocations', { from, to, count })
    : t('table.rangeMatchingLocations', { from, to, count, total }));
}

export { DEFAULT_LIST_TABLE_PAGE_SIZE };
