// SPDX-License-Identifier: Apache-2.0

// The "All locations" row rule, ONE copy for the Post-2020 and Alerts tabs (it was AlertsTab's own rule;
// PostTab now follows it). Both served responses mean the same by `pending`: members NOT finished yet.
// A member that finished in error is not pending: the backend (`app/results/queries.py`
// aggregate_verdict()) leaves it out of the totals and counts it in the aggregate's `excluded_count`.
//   - any unfinished member (pending > 0)              -> "N of M pending", no totals (no metric until finished);
//   - no unfinished member and every member in error  -> "M of M without data";
//   - otherwise the totals are shown; when `excluded_count` > 0 each total carries the excluded-locations note.

type Count = number | null | undefined;

const finite = (v: Count): v is number => v != null && Number.isFinite(v);

/** Some member is still unfinished: the aggregate is withheld and labelled "N of M pending". */
export const isPendingAggregate = (pending: Count, total: Count): boolean => (
  finite(pending) && finite(total) && pending > 0 && pending <= total
);

/** No member is unfinished and every member finished in error: "M of M without data". */
export const isNoDataAggregate = (pending: Count, total: Count, locationsError: Count): boolean => (
  pending === 0 && finite(total) && total > 0 && finite(locationsError) && locationsError > 0
  && locationsError >= total
);

/** The aggregate shows no totals: pending, or every member in error. */
export const isWithheldAggregate = (pending: Count, total: Count, locationsError: Count): boolean => (
  isPendingAggregate(pending, total) || isNoDataAggregate(pending, total, locationsError)
);

/** The counts of the excluded-locations note, or null when the totals cover every location (or are withheld). */
export const excludedNoteCounts = (row: {
  location_id: number;
  aggregate_scope?: 'all' | 'disclosed_subset' | null;
  excluded_count?: number | null;
  total?: number | null;
}): { n: number; m: number; k: number } | null => {
  if (row.location_id !== -1 || row.aggregate_scope !== 'disclosed_subset') return null;
  const k = row.excluded_count;
  const m = row.total;
  if (!finite(k) || !finite(m) || k <= 0 || k >= m) return null;
  return { n: m - k, m, k };
};
