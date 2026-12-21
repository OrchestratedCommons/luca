// SPDX-License-Identifier: Apache-2.0

import { FormatMode, Post2020Row } from '../types/results';
import type { Row } from '@tanstack/react-table';
import { sumYears } from './format';
import { getLossYears } from './lossConfig';

export interface RecomputedData {
  rows: Post2020Row[];
  aggregate: Post2020Row | null;
}

export function recomputeLossData(
  rows: Post2020Row[],
  aggregate: Post2020Row | null,
  selectedYears: number[]
): RecomputedData {
  const pool = getLossYears();
  const isAllSelected = selectedYears.length === pool.length && 
    pool.every(y => selectedYears.includes(y));

  if (isAllSelected) {
    // sbtn_flag/jrc_flag are AREA-based (static) and are NOT compared
    // against a year-scoped loss sum here — that comparison would be semantically wrong.
    const checkEquivalence = (row: Post2020Row) => {
      const clientSbtnLoss = sumYears(row.sbtn_loss_by_year || {}, pool);
      const clientJrcLoss = sumYears(row.jrc_loss_by_year || {}, pool);

      const TOLERANCE = 1e-5;
      const sbtnDiff = Math.abs(clientSbtnLoss - (row.sbtn_loss_ha ?? 0));
      const jrcDiff = Math.abs(clientJrcLoss - (row.jrc_loss_ha ?? 0));

      if (sbtnDiff > TOLERANCE) {
        console.assert(
          sbtnDiff <= TOLERANCE,
          `SBTN numerical loss mismatch at location ${row.location_id}: server=${row.sbtn_loss_ha}, client=${clientSbtnLoss}`
        );
      }
      if (jrcDiff > TOLERANCE) {
        console.assert(
          jrcDiff <= TOLERANCE,
          `JRC numerical loss mismatch at location ${row.location_id}: server=${row.jrc_loss_ha}, client=${clientJrcLoss}`
        );
      }
    };

    rows.forEach(checkEquivalence);
    if (aggregate) {
      checkEquivalence(aggregate);
    }

    return { rows, aggregate };
  }

  // sbtn_flag/jrc_flag are AREA-based and static (do NOT change with year
  // selection), so the spread `...row` carries them THROUGH unchanged. Only the loss
  // hectares and the loss-derived is_none/is_mixed locals get recomputed here.
  const mapRow = (row: Post2020Row): Post2020Row => {
    const sbtn_loss_ha = sumYears(row.sbtn_loss_by_year || {}, selectedYears);
    const jrc_loss_ha = sumYears(row.jrc_loss_by_year || {}, selectedYears);
    const sbtnHasLoss = sbtn_loss_ha > 0;     // loss-derived LOCAL bool (NOT the flag)
    const jrcHasLoss = jrc_loss_ha > 0;
    const is_none = !sbtnHasLoss && !jrcHasLoss;
    const is_mixed = sbtnHasLoss !== jrcHasLoss;

    return {
      ...row,            // carries static area-based sbtn_flag/jrc_flag through unchanged
      sbtn_loss_ha,
      jrc_loss_ha,
      is_none,
      is_mixed,
    };
  };

  return {
    rows: rows.map(mapRow),
    aggregate: aggregate ? mapRow(aggregate) : null,
  };
}

// ─── Year-scoped %-of-Location sort key ────────────────────────────────────────
// `sbtn_loss_ha` / `jrc_loss_ha` leaving recomputeLossData are already year-scoped
// for the selected subset. The remaining gap was only the *sort key* in
// `%` display mode: TanStack default-sorts by the raw accessor (absolute
// hectares), but the cell now displays `loss / total_area_ha`. Sort key must equal
// the displayed value. Extracted as pure unit-testable helpers, reused by BOTH the
// SBTN and JRC column sortingFn callsites in PostTab.tsx.

/** Ratio used as the %-mode sort key. Guards total<=0 → 0 (mirrors pct()'s "—"). */
export function pctSortValue(loss: number, total: number): number {
  return total && total > 0 ? loss / total : 0;
}

/**
 * Comparator for a loss column. In `pct` mode sorts by loss/total ratio (the
 * displayed %); otherwise sorts by the (already year-scoped) hectares accessor.
 * Typed for TanStack SortingFn (Row<Post2020Row>).
 */
export function makeLossSortingFn(key: 'sbtn_loss_ha' | 'jrc_loss_ha', format: FormatMode) {
  return (a: Row<Post2020Row>, b: Row<Post2020Row>): number => {
    const av = a.original[key] ?? 0;
    const bv = b.original[key] ?? 0;
    if (format === 'pct') {
      return pctSortValue(av, a.original.total_area_ha) - pctSortValue(bv, b.original.total_area_ha);
    }
    return av - bv;
  };
}
