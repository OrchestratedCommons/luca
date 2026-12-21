// SPDX-License-Identifier: Apache-2.0

export type CompletenessMeta = {
  status?: string | null;
  computed?: number | null;
  total?: number | null;
};

export function isListIncomplete(m: Pick<CompletenessMeta, 'status'>): boolean {
  return m.status !== 'COMPLETE';
}

/** Twin predicate of app.results.integrity::counts_trustworthy. */
export function hasTrustworthyCounts(m: CompletenessMeta): boolean {
  const { computed, total } = m;
  if (computed == null || total == null || total <= 0 || computed < 0) return false;
  if (!isListIncomplete(m)) return true;
  return computed < total;
}

export function completenessPercent(m: CompletenessMeta): number | null {
  if (!hasTrustworthyCounts(m)) return null;
  const p = Math.round(((m.computed as number) / (m.total as number)) * 100);
  return isListIncomplete(m) ? Math.min(p, 99) : p;
}

export function listCompletenessDisplay(
  m: CompletenessMeta,
): { incomplete: boolean; computed: number; total: number; percent: number } | { incomplete: boolean } {
  const incomplete = isListIncomplete(m);
  const percent = completenessPercent(m);
  if (percent == null) return { incomplete };
  return { incomplete, computed: m.computed as number, total: m.total as number, percent };
}
