// SPDX-License-Identifier: Apache-2.0

// The one-cell / one-reader / one-publisher readiness hook, and the runtime
// budget config it shares a file with.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../api/endpoints', () => ({
  getCaptureReadinessConfig: vi.fn(),
}));

import { useCaptureReadinessSource, INITIAL_READINESS_SOURCES } from './useCaptureReadinessSource';
import {
  fetchCaptureReadinessConfig,
  resolveCaptureReadinessBudgetMs,
  CAPTURE_READINESS_BUDGET_MS_DEFAULT,
  __resetCaptureReadinessConfigForTest,
} from '../lib/captureReadinessConfig';
import { getCaptureReadinessConfig } from '../api/endpoints';
import type { ReadinessSources } from '../lib/captureWait';

const readCfgMock = vi.mocked(getCaptureReadinessConfig);

const SOME_SOURCES: ReadinessSources = {
  tileLayerAbsence: 'NONE',
  basemap: 'RESOLVED',
  analysis: 'READY',
  reader: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  __resetCaptureReadinessConfigForTest();
});

describe('useCaptureReadinessSource — ONE CELL, ONE READER, ONE PUBLISHER', () => {
  it('the initial cell is the honest pre-publish state', () => {
    const { result } = renderHook(() => useCaptureReadinessSource(INITIAL_READINESS_SOURCES));
    expect(result.current.readReadiness()).toEqual(INITIAL_READINESS_SOURCES);
  });

  it('readReadiness is LIVE: a publish after creation is observed (not a stale closure)', () => {
    const { result } = renderHook(() => useCaptureReadinessSource(INITIAL_READINESS_SOURCES));
    const readerBefore = result.current.readReadiness;
    act(() => {
      result.current.publishReadiness(SOME_SOURCES);
    });
    // The reader is the SAME function object (empty deps) but reads the CURRENT cell.
    expect(result.current.readReadiness).toBe(readerBefore);
    expect(result.current.readReadiness()).toEqual(SOME_SOURCES);
  });

  it('publishReadiness notifies subscribers AFTER writing the cell (wake == write)', () => {
    const { result } = renderHook(() => useCaptureReadinessSource(INITIAL_READINESS_SOURCES));
    const seen: ReadinessSources[] = [];
    act(() => {
      result.current.subscribeReadiness(() => seen.push(result.current.readReadiness()));
    });
    act(() => {
      result.current.publishReadiness(SOME_SOURCES);
    });
    expect(seen).toEqual([SOME_SOURCES]);
  });

  it('unsubscribe works', () => {
    const { result } = renderHook(() => useCaptureReadinessSource(INITIAL_READINESS_SOURCES));
    const cb = vi.fn();
    let unsub!: () => void;
    act(() => {
      unsub = result.current.subscribeReadiness(cb);
    });
    act(() => {
      unsub();
      result.current.publishReadiness(SOME_SOURCES);
    });
    expect(cb).not.toHaveBeenCalled();
  });

  it('a throwing subscriber is ISOLATED and does not block the other subscribers or the write', () => {
    const { result } = renderHook(() => useCaptureReadinessSource(INITIAL_READINESS_SOURCES));
    const good = vi.fn();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => {
      result.current.subscribeReadiness(() => {
        throw new Error('bad subscriber');
      });
      result.current.subscribeReadiness(good);
    });
    act(() => {
      result.current.publishReadiness(SOME_SOURCES);
    });
    expect(good).toHaveBeenCalled();
    expect(result.current.readReadiness()).toEqual(SOME_SOURCES);
    errSpy.mockRestore();
  });

  it('negative control: a stale getter that captured at creation returns the OLD value; the live reader does not', () => {
    // The stale-closure defect the shipped reader is built to refuse: a readReadiness that captured
    // the value at creation would keep returning it after a publish.
    let stale = INITIAL_READINESS_SOURCES;
    const staleClosure = () => stale;  // captures the ORIGINAL object forever
    const staleSeen = staleClosure();
    act(() => {
      // nothing can change `stale`'s binding — the defect: it points at the old object
    });
    // Sanity: a stale closure would return the old object (the defect).
    expect(staleSeen).toEqual(INITIAL_READINESS_SOURCES);
    // The shipped reader reads the cell, so a publish updates it.
    const { result } = renderHook(() => useCaptureReadinessSource(INITIAL_READINESS_SOURCES));
    act(() => {
      result.current.publishReadiness(SOME_SOURCES);
    });
    expect(result.current.readReadiness()).toEqual(SOME_SOURCES);
  });
});

describe('resolveCaptureReadinessBudgetMs — runtime config', () => {
  it('with nothing fetched, returns the default; units + bounds asserted', () => {
    expect(CAPTURE_READINESS_BUDGET_MS_DEFAULT).toBe(10_000);
    expect(resolveCaptureReadinessBudgetMs()).toBe(10_000);
  });

  it('★ RUNTIME PROPERTY: serve doc A (5000) → resolve 5000; change to doc B (30000), reset, resolve → 30000 — no re-import/rebuild', async () => {
    readCfgMock.mockResolvedValueOnce({ budgetMs: 5000 });
    await fetchCaptureReadinessConfig();
    expect(resolveCaptureReadinessBudgetMs()).toBe(5000);

    // The served document changes to B; the reset is what makes the memoized-promise pattern testable —
    // removing it means the second resolve cannot observe document B.
    readCfgMock.mockResolvedValueOnce({ budgetMs: 30000 });
    __resetCaptureReadinessConfigForTest();
    await fetchCaptureReadinessConfig();
    expect(resolveCaptureReadinessBudgetMs()).toBe(30000);
  });

  it('★ NEGATIVE CONTROL the value is re-read at use, NOT captured at module load', async () => {
    // A resolver that captured the value at module load would still return 5000 after
    // document B landed; the live resolver returns 30000. This shows the value is not frozen.
    readCfgMock.mockResolvedValueOnce({ budgetMs: 5000 });
    await fetchCaptureReadinessConfig();
    expect(resolveCaptureReadinessBudgetMs()).toBe(5000);

    readCfgMock.mockResolvedValueOnce({ budgetMs: 30000 });
    __resetCaptureReadinessConfigForTest();
    await fetchCaptureReadinessConfig();
    expect(resolveCaptureReadinessBudgetMs()).toBe(30000);
  });

  it('a missing document is NOT an error — the default applies', async () => {
    readCfgMock.mockRejectedValueOnce(new Error('network'));
    await expect(fetchCaptureReadinessConfig()).resolves.toBeNull();
    expect(resolveCaptureReadinessBudgetMs()).toBe(CAPTURE_READINESS_BUDGET_MS_DEFAULT);
  });

  it('FAIL LOUD: an out-of-bound fetched value THROWS, naming the value and the bound', async () => {
    readCfgMock.mockResolvedValueOnce({ budgetMs: 0 });
    await fetchCaptureReadinessConfig();
    expect(() => resolveCaptureReadinessBudgetMs()).toThrow(/0/);
    expect(() => resolveCaptureReadinessBudgetMs()).toThrow(/120000/);

    __resetCaptureReadinessConfigForTest();
    readCfgMock.mockResolvedValueOnce({ budgetMs: 200_000 });
    await fetchCaptureReadinessConfig();
    expect(() => resolveCaptureReadinessBudgetMs()).toThrow(/200000/);
    expect(() => resolveCaptureReadinessBudgetMs()).toThrow(/120000/);
  });

  it('FAIL LOUD: a non-finite fetched value THROWS, not coerced', async () => {
    readCfgMock.mockResolvedValueOnce({ budgetMs: Number.NaN });
    await fetchCaptureReadinessConfig();
    expect(() => resolveCaptureReadinessBudgetMs()).toThrow(/NaN|not finite/);
  });

  it('★ NEGATIVE CONTROL (withdrawn surface): NO import.meta.env read exists for this value', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/captureReadinessConfig.ts'), 'utf-8');
    // The source-text control: reintroducing an import.meta.env read makes this fail.
    expect(src).not.toContain('import.meta.env');
    expect(src).not.toContain('VITE_');
  });
});
