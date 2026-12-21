// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { efYearsUnfinished } from './pdfReportData';
import type { EfRow } from '../types/results';

const row = (status: EfRow['status']) => ({ status }) as EfRow;

describe('efYearsUnfinished', () => {
  it('is true when any year is pending', () => {
    expect(efYearsUnfinished([{ year: 2024, row: row('ok') }, { year: 2023, row: row('pending') }])).toBe(true);
  });
  it('is false when no year is pending (ok, yield_needed, error) and for an empty list', () => {
    expect(efYearsUnfinished([{ year: 2024, row: row('ok') }, { year: 2023, row: row('yield_needed') }, { year: 2022, row: row('error') }])).toBe(false);
    expect(efYearsUnfinished([])).toBe(false);
  });
});
