// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import { recomputeLossData } from './lossYears';
import { getLossYears } from './lossConfig';
import { Post2020Row } from '../types/results';

// Mock row helper
const createMockRow = (overrides: Partial<Post2020Row>): Post2020Row => {
  return {
    location_id: 1,
    name: "Test Location",
    load_order: 1,
    status: "success",
    error: null,
    centroid_lat: 0,
    centroid_lon: 0,
    total_area_ha: 100,
    sbtn_area_ha: 50,
    jrc_area_ha: 50,
    sbtn_loss_ha: 10,
    jrc_loss_ha: 15,
    sbtn_loss_by_year: { 2021: 2, 2022: 3, 2023: 5, 2024: 0, 2025: 0 },
    jrc_loss_by_year: { 2021: 5, 2022: 5, 2023: 5, 2024: 0, 2025: 0 },
    driver_perm_agric_ha: 0,
    driver_hard_commod_ha: 0,
    driver_shift_cult_ha: 0,
    driver_logging_ha: 0,
    driver_wildfire_ha: 0,
    driver_settle_infra_ha: 0,
    driver_other_nat_ha: 0,
    dominant_driver: "none",
    dominant_share: null,
    is_mixed: false,
    is_none: true,
    sbtn_flag: true,
    jrc_flag: true,
    ...overrides,
  };
};

describe('recomputeLossData', () => {
  it('returns original references and asserts numerical equivalence when all years are selected', () => {
    const rows = [
      createMockRow({
        location_id: 1,
        sbtn_loss_ha: 10,
        jrc_loss_ha: 15,
        sbtn_loss_by_year: { 2021: 2, 2022: 3, 2023: 5, 2024: 0, 2025: 0 },
        jrc_loss_by_year: { 2021: 5, 2022: 5, 2023: 5, 2024: 0, 2025: 0 },
      }),
    ];
    const aggregate = createMockRow({
      location_id: -1,
      sbtn_loss_ha: 10,
      jrc_loss_ha: 15,
      sbtn_loss_by_year: { 2021: 2, 2022: 3, 2023: 5, 2024: 0, 2025: 0 },
      jrc_loss_by_year: { 2021: 5, 2022: 5, 2023: 5, 2024: 0, 2025: 0 },
    });

    const consoleAssertSpy = vi.spyOn(console, 'assert').mockImplementation(() => {});

    const result = recomputeLossData(rows, aggregate, getLossYears());

    // References should be exactly the same
    expect(result.rows).toBe(rows);
    expect(result.aggregate).toBe(aggregate);

    // Assert numerical equality
    expect(rows[0].sbtn_loss_ha).toBe(10);
    expect(rows[0].jrc_loss_ha).toBe(15);

    // No assertion failures because the numeric sums agree
    expect(consoleAssertSpy).not.toHaveBeenCalled();

    consoleAssertSpy.mockRestore();
  });

  it('triggers numerical-mismatch assertion when all years are selected but sums do not agree', () => {
    // SBTN loss sum (10) doesn't match server sbtn_loss_ha (100) -> numeric assertion fires
    const rows = [
      createMockRow({
        location_id: 1,
        sbtn_loss_ha: 100,
        sbtn_loss_by_year: { 2021: 2, 2022: 3, 2023: 5, 2024: 0, 2025: 0 },
      }),
    ];
    const consoleAssertSpy = vi.spyOn(console, 'assert').mockImplementation(() => {});

    recomputeLossData(rows, null, getLossYears());

    expect(consoleAssertSpy).toHaveBeenCalled();
    expect(consoleAssertSpy.mock.calls[0][0]).toBe(false); // Assertion failed
    expect(consoleAssertSpy.mock.calls[0][1]).toContain('numerical loss mismatch');

    consoleAssertSpy.mockRestore();
  });

  it('does NOT trigger a numeric-mismatch assertion for an area-only (loss==0) row under contract-v3', () => {
    // The flag is area-based and there is NO equivalence assertion comparing
    // the flag to a loss sum anymore. A row with area>0 & loss==0 must NOT fire any console.assert.
    const rows = [
      createMockRow({
        location_id: 7, sbtn_area_ha: 50, jrc_area_ha: 50,
        sbtn_loss_ha: 0, jrc_loss_ha: 0,
        sbtn_loss_by_year: { 2021: 0, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
        jrc_loss_by_year:  { 2021: 0, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
        sbtn_flag: true, jrc_flag: true,
      }),
    ];
    const consoleAssertSpy = vi.spyOn(console, 'assert').mockImplementation(() => {});
    recomputeLossData(rows, null, getLossYears());
    expect(consoleAssertSpy).not.toHaveBeenCalled();
    consoleAssertSpy.mockRestore();
  });

  it('recomputes YEAR-SCOPED hectares + is_none/is_mixed for a year subset; FLAGS stay STATIC (area>0)', () => {
    const rows = [
      createMockRow({
        location_id: 1,
        sbtn_loss_by_year: { 2021: 2, 2022: 3, 2023: 5, 2024: 0, 2025: 0 },
        jrc_loss_by_year: { 2021: 0, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
        sbtn_flag: true, jrc_flag: true,
        sbtn_loss_ha: 10,
        jrc_loss_ha: 0,
        is_none: false,
        is_mixed: false,
      }),
    ];

    // Selecting only 2021 and 2022: SBTN loss sum -> 5, JRC loss sum -> 0.
    // Year-scoped recompute wins for loss_ha + is_none + is_mixed.
    // sbtn_flag/jrc_flag are AREA-based and STATIC — they must NOT flip
    // even when the year-scoped loss sum becomes 0 (the flags do not follow the year-scoped sums).
    const result = recomputeLossData(rows, null, [2021, 2022]);

    expect(result.rows).not.toBe(rows); // New references
    expect(result.rows[0].sbtn_loss_ha).toBe(5);
    expect(result.rows[0].jrc_loss_ha).toBe(0);
    expect(result.rows[0].sbtn_flag).toBe(true);   // STATIC: stays area-based true (NOT flipped by loss==0)
    expect(result.rows[0].jrc_flag).toBe(true);     // STATIC: stays area-based true
    expect(result.rows[0].is_none).toBe(false);     // sbtn has year-scoped loss
    expect(result.rows[0].is_mixed).toBe(true);      // sbtn-loss disagrees with jrc-loss

    // Test a case where both year-scoped losses are 0: is_none=true, is_mixed=false;
    // flags STILL stay area-based true.
    const resultAllZero = recomputeLossData(rows, null, [2024, 2025]);
    expect(resultAllZero.rows[0].sbtn_loss_ha).toBe(0);
    expect(resultAllZero.rows[0].jrc_loss_ha).toBe(0);
    expect(resultAllZero.rows[0].sbtn_flag).toBe(true);   // STATIC — area>0 stays true
    expect(resultAllZero.rows[0].jrc_flag).toBe(true);    // STATIC
    expect(resultAllZero.rows[0].is_none).toBe(true);      // neither baseline has year-scoped loss
    expect(resultAllZero.rows[0].is_mixed).toBe(false);    // both baselines agree (both 0)
  });

  it('numeric sbtn_loss_ha is a correct sort key (sorting by number ≠ sorting by sbtn_flag boolean)', () => {
    const rowA = createMockRow({
      location_id: 1, name: 'A',
      sbtn_loss_ha: 100, jrc_loss_ha: 100,
      sbtn_loss_by_year: { 2021: 100, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
      jrc_loss_by_year: { 2021: 100, 2022: 0, 2023: 0, 2024: 0, 2025: 0 },
      sbtn_flag: true, jrc_flag: true,
    });
    const rowB = createMockRow({
      location_id: 2, name: 'B',
      sbtn_loss_ha: 50, jrc_loss_ha: 50,
      sbtn_loss_by_year: { 2021: 0, 2022: 50, 2023: 0, 2024: 0, 2025: 0 },
      jrc_loss_by_year: { 2021: 0, 2022: 50, 2023: 0, 2024: 0, 2025: 0 },
      sbtn_flag: true, jrc_flag: true,
    });

    // Full window: numeric sort: 50 < 100 → B before A; year-subset (2022) A=0, B=50 sorts equal-flag rows
    const result = recomputeLossData([rowA, rowB], null, [2022]);
    expect(result.rows[0].sbtn_loss_ha).toBe(0);   // A had 0 loss in 2022
    expect(result.rows[1].sbtn_loss_ha).toBe(50);  // B had 50 loss in 2022
    const sorted = [...result.rows].sort((a, b) => a.sbtn_loss_ha - b.sbtn_loss_ha);
    expect(sorted[0].location_id).toBe(1); // A
    expect(sorted[1].location_id).toBe(2); // B
  });
});