// SPDX-License-Identifier: Apache-2.0
//
// useVizgridMap with and without the EF look-back: `ef_lookback=1` / `ef_tcl_years` are sent only with it, and
// without it the ensure and cells requests (and their cache key) are the base ones.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getVizCells, postVizEnsure } from '../api/endpoints';
import { setEfLookback } from '../lib/lossConfig';
import { selectionKeyOf } from './vizgridMapSupport';
import { syntheticJobId, syntheticResponse } from '../test/vizgridCellsFixture';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return { ...actual, postVizEnsure: vi.fn(), getVizCells: vi.fn() };
});

import { baseInput, nativeResponse, renderHarness, tick } from './useVizgridMap.testSupport';

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  setEfLookback({ years: [2001, 2002, 2003], window_years: 20 });
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' });
  vi.mocked(getVizCells).mockResolvedValue(nativeResponse());
});
afterEach(() => {
  vi.useRealTimers();
  setEfLookback(null);
});

describe('the real request URLs', () => {
  it('ensure appends ef_lookback=1 only with the option; cells appends ef_tcl_years only when given', async () => {
    const actual = await vi.importActual<typeof import('../api/endpoints')>('../api/endpoints');
    const urls: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((async (u: unknown) => {
      urls.push(String(u));
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as never);
    await actual.postVizEnsure('L', 7, 16);
    await actual.postVizEnsure('L', 7, 16, { efLookback: true });
    await actual.getVizCells('L', { factor: 16, zoom: 12, bbox: [1, 2, 3, 4], tcl_years: [2022] });
    await actual.getVizCells('L', { factor: 16, zoom: 12, bbox: [1, 2, 3, 4], ef_tcl_years: [2005, 2006] });
    fetchSpy.mockRestore();
    expect(urls[0]).toMatch(/viz\/ensure\?factor=16$/);
    expect(urls[1]).toMatch(/viz\/ensure\?factor=16&ef_lookback=1$/);
    expect(urls[2]).not.toContain('ef_tcl_years');
    expect(urls[3]).toContain('ef_tcl_years=2005&ef_tcl_years=2006');
  });
});

describe('useVizgridMap efLookback', () => {
  it('without efLookback: ensure has no opts and cells has no ef_tcl_years', async () => {
    renderHarness(baseInput({ selection: { tcl_years: [2022, 2023] } }));
    await tick();
    expect(vi.mocked(postVizEnsure).mock.calls.length).toBeGreaterThan(0);
    for (const call of vi.mocked(postVizEnsure).mock.calls) expect(call[3]).toBeUndefined();
    const q = vi.mocked(getVizCells).mock.calls[0][1];
    expect(q).not.toHaveProperty('ef_tcl_years');
    expect(q.tcl_years).toEqual([2022, 2023]);
  });

  it('with efLookback: ensure sends ef_lookback and cells sends the explicit ef_tcl_years list', async () => {
    renderHarness(baseInput({ efLookback: { years: [2002, 2003] } }));
    await tick();
    for (const call of vi.mocked(postVizEnsure).mock.calls) expect(call[3]).toEqual({ efLookback: true });
    expect(vi.mocked(getVizCells).mock.calls[0][1].ef_tcl_years).toEqual([2002, 2003]);
  });

  it('with efLookback and an empty selection: the full pool from meta, explicit', async () => {
    renderHarness(baseInput({ efLookback: { years: [] } }));
    await tick();
    expect(vi.mocked(getVizCells).mock.calls[0][1].ef_tcl_years).toEqual([2001, 2002, 2003]);
  });

  it('a changed ef range re-requests (it is in the cache key); the same range does not', async () => {
    const h = renderHarness(baseInput({ efLookback: { years: [2002, 2003] } }));
    await tick();
    const n = vi.mocked(getVizCells).mock.calls.length;
    await h.set({ efLookback: { years: [2002, 2003] } });
    expect(vi.mocked(getVizCells).mock.calls.length).toBe(n);
    await h.set({ efLookback: { years: [2003] } });
    expect(vi.mocked(getVizCells).mock.calls.length).toBeGreaterThan(n);
    expect(vi.mocked(getVizCells).mock.calls.at(-1)![1].ef_tcl_years).toEqual([2003]);
  });

  it('the session key separates ef ranges and is unchanged for a response with no ef echo', () => {
    const base = syntheticResponse({}).selection;
    expect(selectionKeyOf({ ...base, ef_tcl_years: [2003] })).not.toBe(selectionKeyOf({ ...base, ef_tcl_years: [2002] }));
    expect(selectionKeyOf(base)).toBe(
      [base.tcl_years.join(','), base.alert_start, base.alert_end, base.conf.join(',')].join('|'),
    );
  });
});
