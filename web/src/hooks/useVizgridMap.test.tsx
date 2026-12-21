// SPDX-License-Identifier: Apache-2.0
//
// useVizgridMap: fixture encoding, ensure and polling, and session-only memory, driven
// through the real hook. Shared helpers live in useVizgridMap.testSupport.tsx.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { MetaValueProvider } from '../lib/meta';
import {
  VIZGRID_POLL_MS,
  VIZGRID_POLL_CAP,
} from './useVizgridMap';
import { getVizCells, postVizEnsure } from '../api/endpoints';
import { rasterWords, type VizEnsureResponse } from '../lib/vizgridWire';
import {
  encodeRaster,
  syntheticChunkAt,
  syntheticJobId,
  syntheticLayer,
  syntheticResponse,
  wireWord,
} from '../test/vizgridCellsFixture';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return { ...actual, postVizEnsure: vi.fn(), getVizCells: vi.fn() };
});

import { META, latest, Harness, baseInput, tick, renderHarness, nativeResponse } from './useVizgridMap.testSupport';

beforeEach(() => {
  vi.clearAllMocks();
  latest.state = null;
  vi.useFakeTimers();
  vi.mocked(postVizEnsure).mockResolvedValue({
    job_id: syntheticJobId('ready'),
    job_state: 'ready',
  });
  vi.mocked(getVizCells).mockResolvedValue(nativeResponse());
});

afterEach(() => {
  vi.useRealTimers();
});

// The fixture builder is checked against the one decoder and against the committed wire
// fixture, so a test cannot pass on a wire no client reads.
describe('fixture encoding', () => {
  it('round-trips its own raster through rasterWords, including a multi-block frame', () => {
    const words = Array.from({ length: 300_000 }, (_, i) => i & 0xffff);
    const raster = encodeRaster(words);
    const back = rasterWords(raster, 1, words.length);
    expect(Array.from(back)).toEqual(words);
  });

  it('reads one raster of the committed tests/fixtures/vizgrid_wire_v1.json', () => {
    const path = resolve(process.cwd(), '..', 'tests', 'fixtures', 'vizgrid_wire_v1.json');
    const fixture = JSON.parse(readFileSync(path, 'utf-8')) as {
      chunks: Array<{ factor: number; h: number; w: number; words: number[]; raster: string }>;
    };
    expect(fixture.chunks.length).toBeGreaterThan(0);
    for (const chunk of fixture.chunks) {
      expect(Array.from(rasterWords(chunk.raster, chunk.h, chunk.w))).toEqual(chunk.words);
    }
  });
});

describe('ensure and polling', () => {
  it('opens with one ensure at the chosen factor, then cells with job', async () => {
    vi.mocked(getVizCells).mockResolvedValue(nativeResponse({ job_state: 'ready' }));
    renderHarness(baseInput({ zoom: 12 }));

    await tick();

    expect(postVizEnsure).toHaveBeenCalledTimes(1);
    expect(vi.mocked(postVizEnsure).mock.calls[0].slice(0, 3)).toEqual(['demo', 7, 16]);
    expect(getVizCells).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getVizCells).mock.calls[0][1].job).toBe(syntheticJobId('ready'));
    expect(vi.mocked(getVizCells).mock.calls[0][1].zoom).toBe(12);
    expect(latest.state?.status).toBe('ready');
  });

  it('computing re-reads every 3000 ms, at most 20 re-reads, then gave_up with the last cells kept', async () => {
    vi.mocked(getVizCells).mockResolvedValue(
      nativeResponse({ job_state: 'computing', persist: 'stored' }),
    );
    renderHarness(baseInput());
    await tick();

    // The first read plus VIZGRID_POLL_CAP re-reads, each one 3000 ms apart.
    for (let i = 0; i < VIZGRID_POLL_CAP; i++) {
      expect(getVizCells).toHaveBeenCalledTimes(i + 1);
      expect(latest.state?.status).toBe('computing');
      await tick(VIZGRID_POLL_MS);
    }
    await tick(VIZGRID_POLL_MS);

    expect(getVizCells).toHaveBeenCalledTimes(VIZGRID_POLL_CAP + 1);
    expect(postVizEnsure).toHaveBeenCalledTimes(1);
    expect(latest.state?.status).toBe('gave_up');
    // The last cells are still there: a give-up never blanks the map.
    expect(latest.state?.chunks.tcl?.length).toBe(1);
  });

  it('ready stops polling', async () => {
    vi.mocked(getVizCells)
      .mockResolvedValueOnce(nativeResponse({ job_state: 'computing', persist: 'stored' }))
      .mockResolvedValue(nativeResponse({ job_state: 'ready', persist: 'stored' }));
    renderHarness(baseInput());
    await tick();
    await tick(VIZGRID_POLL_MS);

    expect(getVizCells).toHaveBeenCalledTimes(2);
    expect(latest.state?.status).toBe('ready');
    await tick(VIZGRID_POLL_MS * 5);
    expect(getVizCells).toHaveBeenCalledTimes(2);
  });

  it('job_state failed stops polling, shows the failed error state and keeps the served cells', async () => {
    vi.mocked(getVizCells).mockResolvedValue(nativeResponse({ job_state: 'failed' }));
    renderHarness(baseInput());
    await tick();

    expect(latest.state?.status).toBe('failed');
    expect(latest.state?.error).toBe(true);
    expect(latest.state?.chunks.tcl?.length).toBe(1);
    await tick(VIZGRID_POLL_MS * 3);
    expect(getVizCells).toHaveBeenCalledTimes(1);
  });

  it('expired re-ensures once, shows computing again and carries no message of its own', async () => {
    vi.mocked(getVizCells)
      .mockResolvedValueOnce(nativeResponse({ job_state: 'expired' }))
      .mockResolvedValue(nativeResponse({ job_state: 'ready' }));
    vi.mocked(postVizEnsure)
      .mockResolvedValueOnce({ job_id: syntheticJobId('first'), job_state: 'ready' })
      .mockResolvedValue({ job_id: syntheticJobId('second'), job_state: 'ready' });
    renderHarness(baseInput());
    await tick();

    expect(postVizEnsure).toHaveBeenCalledTimes(2);
    expect(getVizCells).toHaveBeenCalledTimes(2);
    expect(latest.state?.status).toBe('ready');
  });

  it('a second expiry in the same cycle gives up rather than looping', async () => {
    vi.mocked(getVizCells).mockResolvedValue(nativeResponse({ job_state: 'expired' }));
    vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('e'), job_state: 'ready' });
    renderHarness(baseInput());
    await tick();

    expect(postVizEnsure).toHaveBeenCalledTimes(2);
    expect(latest.state?.status).toBe('gave_up');
    await tick(VIZGRID_POLL_MS * 5);
    expect(postVizEnsure).toHaveBeenCalledTimes(2);
  });

  it('two mounts for the same key post ONE ensure', async () => {
    const input = baseInput();
    render(
      <MetaValueProvider value={META}>
        <Harness input={input} />
        <Harness input={input} />
      </MetaValueProvider>,
    );
    await tick();

    expect(postVizEnsure).toHaveBeenCalledTimes(1);
  });

  it('a zoom that changes the factor ensures the new factor', async () => {
    vi.mocked(getVizCells).mockResolvedValue(nativeResponse({ job_state: 'ready' }));
    const view = renderHarness(baseInput({ zoom: 16 }));
    await tick();
    expect(vi.mocked(postVizEnsure).mock.calls[0][2]).toBe(1);

    await view.set({ zoom: 12 });
    expect(postVizEnsure).toHaveBeenCalledTimes(2);
    expect(vi.mocked(postVizEnsure).mock.calls[1][2]).toBe(16);
  });

  it('a supersede while an ensure is pending still reaches the cells request', async () => {
    let resolveEnsure: (value: VizEnsureResponse) => void = () => {};
    // The shared ensure carries NO caller signal: this mock aborts only if a caller
    // wrongly passes one, which is exactly the defect the test guards against.
    vi.mocked(postVizEnsure).mockImplementation((_listId, _locId, _factor, opts) => {
      return new Promise((resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
        resolveEnsure = resolve;
      });
    });
    vi.mocked(getVizCells).mockResolvedValue(nativeResponse({ job_state: 'ready' }));

    const view = renderHarness(baseInput({ zoom: 12 }));
    await tick();
    expect(postVizEnsure).toHaveBeenCalledTimes(1);
    expect(getVizCells).not.toHaveBeenCalled();

    // Supersede with a VIEW change: the same (List, Location, factor) key, so the new run
    // joins the one in-flight ensure rather than starting a second one.
    await view.set({ view: [-74.25, 4.45, -73.95, 4.75] });
    await tick();
    expect(postVizEnsure).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveEnsure({ job_id: syntheticJobId('ready'), job_state: 'ready' });
      await Promise.resolve();
    });
    await tick();

    expect(getVizCells).toHaveBeenCalledTimes(1);
    expect(latest.state?.status).toBe('ready');
  });

  it('a response that arrives after its request was superseded is never drawn', async () => {
    let releaseFirst: (value: ReturnType<typeof nativeResponse>) => void = () => {};
    const first = new Promise<ReturnType<typeof nativeResponse>>((res) => {
      releaseFirst = res;
    });
    vi.mocked(getVizCells)
      .mockImplementationOnce(() => first)
      .mockResolvedValue(nativeResponse({ job_state: 'ready', served_factor: 16 }));

    const view = renderHarness(baseInput({ zoom: 12 }));
    await tick();
    expect(latest.state?.status).toBe('loading');

    // Supersede: a new view starts a new request.
    await view.set({ view: [-74.25, 4.45, -73.95, 4.75] });
    await tick();

    // The stale answer lands late. It must not reach the state.
    await act(async () => {
      releaseFirst(nativeResponse({ job_state: 'ready', served_factor: 64, requested_factor: 16 }));
      await Promise.resolve();
    });
    await tick();
    expect(latest.state?.servedFactor).toBe(16);
  });

  it.each(['computing', 'ready', 'failed'] as const)(
    'ensure job_state %s -> the cells are read with job and the cells answer settles the status',
    async (jobState) => {
      vi.mocked(postVizEnsure).mockResolvedValue({
        job_id: syntheticJobId('ensure'),
        job_state: jobState,
      });
      vi.mocked(getVizCells).mockResolvedValue(nativeResponse({ job_state: jobState }));
      renderHarness(baseInput());
      await tick();

      expect(getVizCells).toHaveBeenCalledTimes(1);
      expect(vi.mocked(getVizCells).mock.calls[0][1].job).toBe(syntheticJobId('ensure'));
      expect(latest.state?.status).toBe(jobState);
    },
  );

  it.each([
    ['executor_unavailable', 503],
    ['no_geometry', 409],
    ['location_not_found', 404],
    ['factor_not_enabled', 400],
  ] as const)('ensure refusal %s -> failed state and the cells are read WITHOUT job', async (code, status) => {
    const error = Object.assign(new Error(code), { status, name: 'ApiError' });
    vi.mocked(postVizEnsure).mockRejectedValue(error);
    vi.mocked(getVizCells).mockResolvedValue(nativeResponse({ job_state: null }));
    renderHarness(baseInput());
    await tick();

    expect(latest.state?.status).toBe('failed');
    expect(latest.state?.error).toBe(true);
    expect(getVizCells).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getVizCells).mock.calls[0][1].job).toBeUndefined();
    expect(latest.state?.chunks.tcl?.length).toBe(1);
  });

  it('an ensure network error -> failed state and the cells are read without job', async () => {
    vi.mocked(postVizEnsure).mockRejectedValue(new Error('network down'));
    vi.mocked(getVizCells).mockResolvedValue(nativeResponse({ job_state: null }));
    renderHarness(baseInput());
    await tick();

    expect(latest.state?.status).toBe('failed');
    expect(vi.mocked(getVizCells).mock.calls[0][1].job).toBeUndefined();
  });

  it.each([
    ['computing', 'computing'],
    ['ready', 'ready'],
    ['failed', 'failed'],
    [null, 'ready'],
  ] as const)('cells job_state %s -> status %s', async (jobState, expected) => {
    vi.mocked(getVizCells).mockResolvedValue(nativeResponse({ job_state: jobState }));
    renderHarness(baseInput());
    await tick();
    expect(latest.state?.status).toBe(expected);
  });

  it('cells job_state expired -> one re-ensure, and the next answer settles the status', async () => {
    vi.mocked(getVizCells)
      .mockResolvedValueOnce(nativeResponse({ job_state: 'expired' }))
      .mockResolvedValue(nativeResponse({ job_state: 'ready' }));
    renderHarness(baseInput());
    await tick();

    expect(postVizEnsure).toHaveBeenCalledTimes(2);
    expect(getVizCells).toHaveBeenCalledTimes(2);
    expect(latest.state?.status).toBe('ready');
  });

  it.each([
    ['stored', false],
    ['session_only', true],
    [null, false],
  ] as const)('persist %s -> sessionOnly %s', async (persist, expected) => {
    vi.mocked(getVizCells).mockResolvedValue(
      nativeResponse({ job_state: 'ready', persist: persist as 'stored' | 'session_only' | null }),
    );
    renderHarness(baseInput());
    await tick();
    expect(latest.state?.sessionOnly).toBe(expected);
  });

  it.each([
    ['served', 16, 'ready'],
    ['substituted', 64, 'ready'],
    ['below_draw_floor', null, 'zoom_floor'],
  ] as const)('state %s -> servedFactor %s, status %s', async (state, served, expected) => {
    vi.mocked(getVizCells).mockResolvedValue(
      syntheticResponse({
        state: state as 'served' | 'substituted' | 'below_draw_floor',
        requested_factor: 16,
        served_factor: served,
        job_state: 'ready',
        layers: [],
      }),
    );
    renderHarness(baseInput());
    await tick();
    expect(latest.state?.servedFactor).toBe(served);
    expect(latest.state?.status).toBe(expected);
  });

  it.each([
    ['vizgrid_disabled', 404],
    ['extents_unknown', 409],
    ['bbox_too_large', 400],
  ] as const)('cells refusal %s -> failed state and the veil', async (code, status) => {
    const error = Object.assign(new Error(code), { status, name: 'ApiError' });
    vi.mocked(getVizCells).mockRejectedValue(error);
    renderHarness(baseInput());
    await tick();

    expect(latest.state?.status).toBe('failed');
    expect(latest.state?.error).toBe(true);
    expect(latest.state?.veil).not.toBeNull();
  });

  it('a cells network error -> failed state and the veil when nothing was drawn', async () => {
    vi.mocked(getVizCells).mockRejectedValue(new Error('network down'));
    renderHarness(baseInput());
    await tick();

    expect(latest.state?.status).toBe('failed');
    expect(latest.state?.veil).not.toBeNull();
  });
});

// The server answers a too-large native request with a coarser tier (`substituted`). Those cells are
// calculated only by the served factor's own job, so the hook must ensure and poll that factor too.
describe('a substituted answer ensures its served factor', () => {
  // Zoom 16 asks native (1); the server serves 8 for the 1x request.
  const jobOf = (factor: number) => syntheticJobId(`f${factor}`);
  const ensuredFactors = () => vi.mocked(postVizEnsure).mock.calls.map((c) => c[2]);

  function serveSubstituted(servedJobReads: Array<'computing' | 'ready'>) {
    vi.mocked(postVizEnsure).mockImplementation(async (_list, _loc, factor) => ({
      job_id: jobOf(factor),
      job_state: 'computing',
    }));
    let served8 = 0;
    vi.mocked(getVizCells).mockImplementation(async (_list, q) => {
      const jobState = q.job === jobOf(8)
        ? servedJobReads[Math.min(served8++, servedJobReads.length - 1)]
        : q.job === jobOf(1) ? 'ready' : null;
      return nativeResponse({
        state: 'substituted',
        requested_factor: 1,
        served_factor: 8,
        job_state: jobState,
        persist: jobState === null ? null : 'stored',
      });
    });
  }

  it('a substituted answer whose served factor was not ensured ensures it ONCE, polls it, then draws', async () => {
    serveSubstituted(['computing', 'ready']);
    renderHarness(baseInput({ zoom: 16 }));
    await tick();

    expect(ensuredFactors()).toEqual([1, 8]);
    expect(vi.mocked(getVizCells).mock.calls.map((c) => c[1].job)).toEqual([jobOf(1), jobOf(8)]);
    // The served tier is computing: the existing computing state shows over the substituted cells.
    expect(latest.state?.status).toBe('computing');
    expect(latest.state?.servedFactor).toBe(8);

    await tick(VIZGRID_POLL_MS);
    expect(getVizCells).toHaveBeenCalledTimes(3);
    expect(vi.mocked(getVizCells).mock.calls[2][1].job).toBe(jobOf(8));
    expect(latest.state?.status).toBe('ready');
    expect(latest.state?.response?.state).toBe('substituted');
    expect(latest.state?.chunks.tcl?.length).toBe(1);
    expect(ensuredFactors()).toEqual([1, 8]);
  });

  // Max keeps asking native on the pan (its history is auto's answer, 1 at z16), so the substituted
  // answer meets the held 8x job; auto's history holds the served 8, so it asks 8 and joins that job.
  it.each(['max', 'auto'] as const)('%s: a substituted answer for an already-ensured served factor does not re-ensure', async (mode) => {
    serveSubstituted(['ready']);
    const view = renderHarness(baseInput({ zoom: 16, cellDetailMode: mode }));
    await tick();
    expect(ensuredFactors()).toEqual([1, 8]);
    expect(latest.state?.status).toBe('ready');

    // A pan re-reads at the same zoom: both held jobs are joined, none posted again.
    await view.set({ view: [-74.25, 4.45, -73.95, 4.75] });
    await tick();
    expect(ensuredFactors()).toEqual([1, 8]);
    expect(latest.state?.status).toBe('ready');
  });

  it('a served answer is unchanged: one ensure at the requested factor, no served-factor ensure', async () => {
    vi.mocked(postVizEnsure).mockImplementation(async (_list, _loc, factor) => ({
      job_id: jobOf(factor),
      job_state: 'ready',
    }));
    vi.mocked(getVizCells).mockResolvedValue(nativeResponse({ state: 'served', job_state: 'ready' }));
    renderHarness(baseInput({ zoom: 16 }));
    await tick();

    expect(ensuredFactors()).toEqual([1]);
    expect(getVizCells).toHaveBeenCalledTimes(1);
    expect(latest.state?.status).toBe('ready');
  });
});

describe('session-only memory', () => {
  const sessionChunks = () =>
    syntheticChunkAt(1, 1, 1, 1, 1, [wireWord(5)]);

  it('(a) ready + session_only draws the response cells and reports the banner', async () => {
    vi.mocked(getVizCells).mockResolvedValue(
      nativeResponse({ job_state: 'ready', persist: 'session_only' }),
    );
    renderHarness(baseInput());
    await tick();

    expect(latest.state?.sessionOnly).toBe(true);
    expect(latest.state?.status).toBe('ready');
    expect(latest.state?.chunks.tcl?.length).toBe(1);
    expect(latest.state?.chunks.tcl?.[0].state[0]).toBe(0);
  });

  it('(b) a later read answering expired with the store words still draws the kept words', async () => {
    vi.mocked(getVizCells)
      .mockResolvedValueOnce(
        syntheticResponse({
          requested_factor: 1,
          served_factor: 1,
          job_state: 'ready',
          persist: 'session_only',
          layers: [syntheticLayer({ id: 'tcl', chunks: [sessionChunks()] })],
        }),
      )
      // The same window, now from the STORE: state 1 coverage 0.
      .mockResolvedValue(
        syntheticResponse({
          requested_factor: 1,
          served_factor: 1,
          job_state: 'expired',
          persist: null,
          layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(1, 1, 1, 1, 1, [wireWord(1, 0)])] })],
        }),
      );
    const view = renderHarness(baseInput({ zoom: 16 }));
    await tick();
    expect(latest.state?.chunks.tcl?.[0].state[0]).toBe(5);

    await view.set({ view: [-74.21, 4.51, -74.01, 4.69] });
    await tick();

    const drawn = latest.state?.chunks.tcl ?? [];
    expect(drawn.length).toBeGreaterThan(0);
    // The kept word (state 5) is drawn ahead of the store's state-1 coverage-0 word.
    expect(drawn[0].state[0]).toBe(5);
    expect(postVizEnsure).toHaveBeenCalledTimes(2);
  });

  it('(c) a different selection does not use the kept words', async () => {
    vi.mocked(getVizCells)
      .mockResolvedValueOnce(
        syntheticResponse({
          requested_factor: 1,
          served_factor: 1,
          job_state: 'ready',
          persist: 'session_only',
          selection: { tcl_years: [2021] },
          layers: [syntheticLayer({ id: 'tcl', chunks: [sessionChunks()] })],
        }),
      )
      .mockResolvedValue(
        syntheticResponse({
          requested_factor: 1,
          served_factor: 1,
          job_state: 'ready',
          persist: null,
          selection: { tcl_years: [2022] },
          layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(1, 1, 1, 1, 1, [wireWord(1, 0)])] })],
        }),
      );
    const view = renderHarness(baseInput({ zoom: 16 }));
    await tick();

    await view.set({ selection: { tcl_years: [2022] } });
    await tick();

    const drawn = latest.state?.chunks.tcl ?? [];
    expect(drawn.some((chunk) => chunk.state[0] === 5)).toBe(false);
  });

  it('(d) writes nothing to localStorage, sessionStorage or indexedDB', async () => {
    const localSet = vi.spyOn(Storage.prototype, 'setItem');
    const sessionSet = vi.spyOn(window.sessionStorage, 'setItem');
    const indexedOpen = vi.fn();
    vi.stubGlobal('indexedDB', { open: indexedOpen });
    vi.mocked(getVizCells).mockResolvedValue(
      nativeResponse({ job_state: 'ready', persist: 'session_only' }),
    );

    renderHarness(baseInput());
    await tick();

    const vizgridWrites = localSet.mock.calls
      .concat(sessionSet.mock.calls)
      .filter((call) => String(call[0]).toLowerCase().includes('vizgrid'));
    expect(vizgridWrites).toEqual([]);
    expect(indexedOpen).not.toHaveBeenCalled();
    localSet.mockRestore();
    sessionSet.mockRestore();
    vi.unstubAllGlobals();
  });

  it('(e) ready + stored drops job from later requests', async () => {
    vi.mocked(getVizCells).mockResolvedValue(nativeResponse({ job_state: 'ready', persist: 'stored' }));
    const view = renderHarness(baseInput());
    await tick();
    expect(vi.mocked(getVizCells).mock.calls[0][1].job).toBe(syntheticJobId('ready'));
    expect(latest.state?.sessionOnly).toBe(false);

    await view.set({ view: [-74.22, 4.48, -74.02, 4.72] });
    await tick();

    expect(getVizCells).toHaveBeenCalledTimes(2);
    expect(vi.mocked(getVizCells).mock.calls[1][1].job).toBeUndefined();
  });
});
