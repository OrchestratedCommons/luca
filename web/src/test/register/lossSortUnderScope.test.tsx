// SPDX-License-Identifier: Apache-2.0

/**
 * %-of-Location sort must be computed and sorted on year-scoped %
 * ----------------------------------------------------------------
 * recomputeLossData makes sbtn_loss_ha/jrc_loss_ha year-scoped for the
 * selected subset. In `pct` display mode the sort must use the displayed
 * `loss / total_area_ha`, not the raw accessor (hectares). This is a format-aware sortingFn
 * (makeLossSortingFn) reused by both SBTN and JRC columns in PostTab.tsx,
 * with a pure comparator (pctSortValue) extracted for unit testability.
 *
 * These tests drive the real comparator consumed by the real column defs (the
 * comparator is the sort-key contract). They also drive
 * the real DataTable getSortedRowModel() pipeline to confirm the comparator
 * actually flows into the table's sorted view.
 */
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ColumnDef } from '@tanstack/react-table';
import {
  recomputeLossData,
  pctSortValue,
  makeLossSortingFn,
} from '../../lib/lossYears';
import type { Post2020Row } from '../../types/results';
import DataTable from '../../components/DataTable';

const mkRow = (o: Partial<Post2020Row>): Post2020Row => ({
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

describe('pure helpers', () => {
  it('pctSortValue guards total ≤ 0 → 0 (mirrors pct() "—" branch)', () => {
    expect(pctSortValue(50, 0)).toBe(0);
    expect(pctSortValue(50, -1)).toBe(0);
    expect(pctSortValue(50, 100)).toBeCloseTo(0.5, 7);
    // Covers the null-loss row: loss null/undefined coerces to 0
    expect(pctSortValue(null as unknown as number, 100)).toBe(0);
  });

  it('hectares mode sorts by the (year-scoped) hectares accessor', () => {
    const rows = [
      mkRow({ location_id: 1, name: 'Big', sbtn_loss_ha: 100, total_area_ha: 1000 }),
      mkRow({ location_id: 2, name: 'Small', sbtn_loss_ha: 10, total_area_ha: 10 }),
    ];
    const fn = makeLossSortingFn('sbtn_loss_ha', 'hectares');
    const sorted = [...rows].sort((a, b) => fn({ original: a } as any, { original: b } as any));
    // Ascending hectares: Small (10) before Big (100); hectares, not ratio.
    expect(sorted[0].name).toBe('Small');
    expect(sorted[1].name).toBe('Big');
  });

  it('pct mode sorts by loss/total (year-scoped), NOT raw hectares', () => {
    const rows = [
      mkRow({ location_id: 1, name: 'BigHa', sbtn_loss_ha: 100, total_area_ha: 1000 }), // 10%
      mkRow({ location_id: 2, name: 'SmallHa', sbtn_loss_ha: 10, total_area_ha: 50 }),  // 20%
      mkRow({ location_id: 3, name: 'Null', sbtn_loss_ha: 0, total_area_ha: 100 }),    // null-loss 0%
    ];
    const fn = makeLossSortingFn('sbtn_loss_ha', 'pct');
    const sorted = [...rows].sort((a, b) => fn({ original: a } as any, { original: b } as any));
    // Asc: 0% (Null) -> 10% (BigHa) -> 20% (SmallHa). Note: hectares-sort would have
    // ordered Null->SmallHa(10)->BigHa(100); the %-sort flips SmallHa and BigHa.
    expect(sorted.map(r => r.name)).toEqual(['Null', 'BigHa', 'SmallHa']);
  });
});

describe('sort-under-scope matrix (recomputeLossData + makeLossSortingFn)', () => {
  it('scoped-loss recompute flows into sort at year-subset (pct mode)', () => {
    // Two locations: A loses big in 2022 only; B loses steady across years.
    // Under ALL years: A=20ha, B=10ha  → hectares-sort asc: B before A.
    // Under [2022] only: A=20ha (15% if total=132ha…), B=2ha (1%, total=200ha).
    // pct-sort asc: B(1%) before A(15%) — same order as hectares here.
    // Construct so hectares order differs from pct order:
    const a = mkRow({
      location_id: 1, name: 'A',
      total_area_ha: 100,
      sbtn_loss_ha: 30,       // full window: 30 ha (30%)
      sbtn_loss_by_year: { 2021: 0, 2022: 30, 2023: 0, 2024: 0, 2025: 0 },
    });
    const b = mkRow({
      location_id: 2, name: 'B',
      total_area_ha: 2000,
      sbtn_loss_ha: 100,     // full window: 100 ha (5%)
      sbtn_loss_by_year: { 2021: 0, 2022: 100, 2023: 0, 2024: 0, 2025: 0 },
    });
    // hectares-sort asc: A(30) < B(100) -> [A, B]
    // pct-sort asc:      A(30/100=30%) > B(100/2000=5%) -> [B, A]
    const fullHa = [...sortHa([a, b], 'hectares')].map(r => r.name);
    const fullPct = [...sortHa([a, b], 'pct')].map(r => r.name);
    expect(fullHa).toEqual(['A', 'B']);
    expect(fullPct).toEqual(['B', 'A']);   // proof: hectares != pct in full window

    // Year-subset [2022] only — values are isolated to 2022 (already match the
    // scoped totals we just used). recomputeLossData + pct together must agree.
    const rec = recomputeLossData([a, b], null, [2022]);
    const recPct = [...rec.rows].sort(
      (x, y) => makeLossSortingFn('sbtn_loss_ha', 'pct')(
        { original: x } as any, { original: y } as any));
    expect(recPct.map(r => r.name)).toEqual(['B', 'A']);
  });

  const sortHa = (rows: Post2020Row[], fmt: 'hectares' | 'pct') =>
    [...rows].sort((x, y) => makeLossSortingFn('sbtn_loss_ha', fmt)(
      { original: x } as any, { original: y } as any));
});

describe('DataTable integration: sortingFn flows into getSortedRowModel (pct mode)', () => {
  const rows: Post2020Row[] = [
    mkRow({ location_id: 1, name: 'AlphaBigHa',  total_area_ha: 1000, sbtn_loss_ha: 100 }),  // 10%
    mkRow({ location_id: 2, name: 'BetaSmallHa', total_area_ha: 50,   sbtn_loss_ha: 10 }),    // 20%
    mkRow({ location_id: 3, name: 'GammaZero',   total_area_ha: 100,  sbtn_loss_ha: 0 }),     // 0%
  ];
  const columns: ColumnDef<Post2020Row>[] = [
    { accessorKey: 'name', header: 'Location' },
    {
      accessorKey: 'sbtn_loss_ha',
      header: 'SBTN',
      meta: { numeric: true },
      sortingFn: makeLossSortingFn('sbtn_loss_ha', 'pct'),   // REAL column-def shape
    },
  ];

  it('clicking the SBTN header sorts the displayed rows by scoped-% (NOT hectares)', () => {
    render(<DataTable data={rows} columns={columns} />);
    // Click the SBTN header once: sort by the format-aware key (pct mode).
    fireEvent.click(screen.getByText('SBTN'));
    const bodyRows = document.querySelectorAll('tbody tr.data-row');
    const names = Array.from(bodyRows).map(tr => tr.querySelector('td')?.textContent);
    // Direction-robust assertion:
    // - under hectares sort AlphaBigHa(100ha) sits at index 0 [desc] or 2 [asc]
    // - under pct sort AlphaBigHa(10%) sits at index 1 [desc or asc]
    // Only the %-sort ever puts AlphaBigHa in the middle, so this is direction-independent.
    expect(names.indexOf('AlphaBigHa')).toBe(1);
    // And GammaZero (0% / 0ha) is always at one of the two ends under any sort,
    // which rules out an unsorted fallback.
    expect([0, names.length - 1]).toContain(names.indexOf('GammaZero'));
  });
});

export {};