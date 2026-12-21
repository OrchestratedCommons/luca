// SPDX-License-Identifier: Apache-2.0
//
// The per-location emission factor client: one call for years_processed, then one call per year, each limited to
// the location.

import { describe, expect, it, vi } from 'vitest';

vi.mock('./client', () => ({
  BASE: '',
  ApiError: class ApiError extends Error {},
  fetchJson: vi.fn(),
}));

import { fetchJson } from './client';
import { getEf, getEfLocationYears } from './endpoints';

const rowFor = (year: number) => ({ location_id: 4, status: 'ok', ef: { total: year } });

describe('getEf / getEfLocationYears', () => {
  it('getEf sends year and location_id only when given', async () => {
    vi.mocked(fetchJson).mockResolvedValue({});
    await getEf('l1');
    await getEf('l1', 2024, 4);
    expect(vi.mocked(fetchJson).mock.calls.map((c) => c[0])).toEqual([
      '/api/lists/l1/results/ef',
      '/api/lists/l1/results/ef?year=2024&location_id=4',
    ]);
  });

  it('asks once for the years, then once per other year, for that location', async () => {
    vi.mocked(fetchJson).mockReset();
    vi.mocked(fetchJson).mockImplementation(async (url: string) => {
      const year = Number(new URL(url, 'http://x').searchParams.get('year') ?? 2025);
      return { years_processed: [2025, 2024], year, rows: [rowFor(year)] } as never;
    });
    const out = await getEfLocationYears('l1', 4);
    expect(out.map((o) => o.year)).toEqual([2025, 2024]);
    expect(vi.mocked(fetchJson).mock.calls.map((c) => c[0])).toEqual([
      '/api/lists/l1/results/ef?location_id=4',
      '/api/lists/l1/results/ef?year=2024&location_id=4',
    ]);
  });

  it('with no processed year it returns the first response year and the location row', async () => {
    vi.mocked(fetchJson).mockReset();
    const yn = { location_id: 4, status: 'yield_needed', ef: null };
    vi.mocked(fetchJson).mockResolvedValue({ years_processed: [], year: 2025, rows: [yn] } as never);
    const out = await getEfLocationYears('l1', 4);
    expect(out).toEqual([{ year: 2025, row: yn }]);
    expect(vi.mocked(fetchJson)).toHaveBeenCalledTimes(1);
  });
});
