// SPDX-License-Identifier: Apache-2.0

import { ListMeta, RecordReportItem } from '../types/results';

export type ListSortKey = 'name' | 'location_count' | 'commodity' | 'last_run' | 'created_at';
export type SortDir = 'asc' | 'desc';

/** Case-insensitive substring match over name + commodity. Empty query returns all. */
export function filterLists(lists: ListMeta[], query: string): ListMeta[] {
  const q = query.trim().toLowerCase();
  if (!q) return lists;
  return lists.filter(l =>
    l.name.toLowerCase().includes(q) ||
    (l.commodity ?? '').toLowerCase().includes(q));
}

/** Stable sort by key/dir. Nulls/undefined always sort last regardless of dir.
 *  Strings via localeCompare; numbers numerically; ISO dates lexically. Returns a copy. */
export function sortLists(lists: ListMeta[], key: ListSortKey, dir: SortDir): ListMeta[] {
  const sign = dir === 'asc' ? 1 : -1;
  const val = (l: ListMeta): string | number | null => l[key] as string | number | null;
  return [...lists].sort((a, b) => {
    const va = val(a), vb = val(b);
    if (va === null || va === undefined) return 1;   // nulls last
    if (vb === null || vb === undefined) return -1;
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sign;
    return String(va).localeCompare(String(vb)) * sign;
  });
}

/**
 * Natural (human) order for names: "1, 2, 10, 11, 100" rather than localeCompare's "1, 10, 100, 11, 2".
 * The collator is built per call site's language, so accented es/fr/pt names order as a reader expects;
 * TanStack's built-in 'alphanumeric' ignores the locale. `sensitivity: 'base'` makes case and accents tie
 * so the order does not depend on how a name happened to be typed.
 */
export function naturalCompare(a: string, b: string, locale?: string): number {
  return new Intl.Collator(locale, { numeric: true, sensitivity: 'base' }).compare(a ?? '', b ?? '');
}

export type RecordStatusFilter = 'all' | 'error' | 'ok';

/**
 * The import review table's status chip AND the text search, in that order. Pure: returns a new array
 * (the caller memoises on its inputs). Search is a case-insensitive substring over the name and the
 * explanation AS DISPLAYED: `explanationOf` renders the row's explanation exactly as the cell shows it
 * (localized from the error code, D9/Q3), so typing the word on screen finds that row and typing the
 * server's English text for a localized row does not. Chip counts are computed by the caller from the
 * UNFILTERED set, so a count never moves while typing.
 */
export function filterRecords(
  records: RecordReportItem[],
  status: RecordStatusFilter,
  query: string,
  explanationOf: (record: RecordReportItem) => string = (record) => record.explanation ?? '',
): RecordReportItem[] {
  const q = query.trim().toLowerCase();
  return records.filter((r) => {
    if (status !== 'all' && r.status !== status) return false;
    if (!q) return true;
    return r.name.toLowerCase().includes(q) || explanationOf(r).toLowerCase().includes(q);
  });
}
