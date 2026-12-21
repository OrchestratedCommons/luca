// SPDX-License-Identifier: Apache-2.0
//
// useVizgridMap: the readiness read (a separate loop from the drawn one) and the reloadKey
// re-read, driven through the real hook.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  VIZGRID_POLL_MS,
  VIZGRID_POLL_CAP,
  readinessFactor,
  readinessZoom,
} from './useVizgridMap';
import { getVizCells, postVizEnsure } from '../api/endpoints';
import { nativeWindowForBounds, footprintB } from '../lib/renderBands';
import { VIZGRID_CHUNK } from '../lib/vizgridWire';
import type { AppMeta } from '../types/results';
import {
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
import { META, LOCATION_BOUNDS, latest, baseInput, tick, renderHarness, nativeResponse } from './useVizgridMap.testSupport';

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


// The readiness read is a separate loop from the drawn one: no view, no draw floor, no
// selection. These tests assert on the requests it makes and the readiness outcome it commits.
describe('readiness read', () => {
  const B_OF = (bounds: [number, number, number, number]) =>
    footprintB(bounds[0], bounds[1], bounds[2], bounds[3]);

  // The readiness read asks at fR, which is 64 with the default tiers, a factor the native
  // (factor 1) mocks used elsewhere do not answer. Every test in this block starts from a
  // factor-echoing mock and overrides it where it needs another answer.
  beforeEach(() => {
    vi.mocked(getVizCells).mockImplementation(async (_l, q) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [] })],
      }),
    );
  });

  it('readinessFactor divides FOOTPRINT_SNAP_FACTOR; readinessZoom clears the floor', () => {
    expect(readinessFactor([1, 8, 16, 64])).toBe(64);
    expect(readinessFactor([1, 8, 16])).toBe(16);
    // 320 does not divide 64, so it is not a candidate: the default stays 64.
    expect(readinessFactor([1, 8, 16, 64, 320])).toBe(64);
    expect(readinessFactor([320])).toBe(1);
    expect(readinessZoom(64, 2)).toBe(9);
    expect(readinessZoom(1, 2)).toBe(15);
  });

  it('(b) one ensure at fR, block reads at zR with no selection field, and their bboxes union to B', async () => {
    // zoom 8: the drawn path is at the floor, so EVERY /viz/ call below is the readiness read.
    renderHarness(baseInput({ readiness: true, zoom: 8 }));
    await tick();

    expect(vi.mocked(postVizEnsure).mock.calls.map((c) => c[2])).toEqual([64]);

    const fR = 64;
    const zR = readinessZoom(fR, 2);
    const readinessCalls = vi.mocked(getVizCells).mock.calls.filter((c) => c[1].factor === fR);
    expect(readinessCalls.length).toBeGreaterThan(0);
    for (const [, q] of readinessCalls) {
      expect(q.zoom).toBe(zR);
      expect(q.tcl_years).toBeUndefined();
      expect(q.alert_start).toBeUndefined();
      expect(q.alert_end).toBeUndefined();
      expect('conf' in q).toBe(false);
    }

    // The union of the block bboxes equals B's fR cells.
    const B = B_OF(LOCATION_BOUNDS);
    let row0 = Infinity;
    let col0 = Infinity;
    let row1 = -Infinity;
    let col1 = -Infinity;
    for (const [, q] of readinessCalls) {
      const nw = nativeWindowForBounds(q.bbox[0], q.bbox[1], q.bbox[2], q.bbox[3]);
      row0 = Math.min(row0, Math.floor(nw.row0 / fR));
      col0 = Math.min(col0, Math.floor(nw.col0 / fR));
      row1 = Math.max(row1, Math.ceil(nw.row1 / fR));
      col1 = Math.max(col1, Math.ceil(nw.col1 / fR));
    }
    expect({ row0, col0, row1, col1 }).toEqual({
      row0: B.row0 / fR,
      col0: B.col0 / fR,
      row1: B.row1 / fR,
      col1: B.col1 / fR,
    });
    expect(latest.state?.readiness?.outcome).toBe('answered');
  });

  it('(b) case 1: the drawn requests cover the view only while the readiness read covers all of B', async () => {
    const SMALL_VIEW: [number, number, number, number] = [-74.14, 4.56, -74.06, 4.64];
    renderHarness(baseInput({ readiness: true, zoom: 12, view: SMALL_VIEW }));
    await tick();

    const drawn = vi.mocked(getVizCells).mock.calls.filter((c) => c[1].factor === 16);
    const readiness = vi.mocked(getVizCells).mock.calls.filter((c) => c[1].factor === 64);
    expect(drawn.length).toBeGreaterThan(0);
    expect(readiness.length).toBeGreaterThan(0);

    // The drawn request is the view's window (strictly inside B), never all of B.
    const B = B_OF(LOCATION_BOUNDS);
    const nw = nativeWindowForBounds(drawn[0][1].bbox[0], drawn[0][1].bbox[1], drawn[0][1].bbox[2], drawn[0][1].bbox[3]);
    expect(nw.row0).toBeGreaterThan(B.row0);
    expect(nw.row1).toBeLessThan(B.row1);
    expect(nw.col0).toBeGreaterThan(B.col0);
    expect(nw.col1).toBeLessThan(B.col1);
    expect(latest.state?.readiness?.outcome).toBe('answered');
  });

  it('(b) case 2: a fit zoom below the floor makes no drawn request, and the readiness read still runs', async () => {
    renderHarness(baseInput({ readiness: true, zoom: 8 }));
    await tick();

    expect(latest.state?.status).toBe('zoom_floor');
    // The ONLY ensure is the readiness one at fR; the only cells reads are at fR.
    expect(vi.mocked(postVizEnsure).mock.calls.map((c) => c[2])).toEqual([64]);
    expect(vi.mocked(getVizCells).mock.calls.map((c) => c[1].factor)).toEqual(
      vi.mocked(getVizCells).mock.calls.map(() => 64),
    );
    expect(latest.state?.readiness?.outcome).toBe('answered');
  });

  it('(b) case 3: a B spanning 3 x 3 chunks is read in blocks meeting at most 2 x 2 chunks', async () => {
    const fR = 64;
    // 3 fR chunks on a side = 3 * VIZGRID_CHUNK * fR native cells = 9.8304 degrees.
    const span = 3 * VIZGRID_CHUNK * fR * 1e-4;
    const bounds: [number, number, number, number] = [-20, -4, -20 + span, -4 + span];
    renderHarness(baseInput({ readiness: true, zoom: 8, locationBounds: bounds, view: bounds }));
    await tick();

    const readiness = vi.mocked(getVizCells).mock.calls.filter((c) => c[1].factor === fR);
    expect(readiness.length).toBeGreaterThanOrEqual(2);
    const chunkNative = VIZGRID_CHUNK * fR;
    for (const [, q] of readiness) {
      const nw = nativeWindowForBounds(q.bbox[0], q.bbox[1], q.bbox[2], q.bbox[3]);
      const chunksC = Math.ceil(nw.col1 / chunkNative) - Math.floor(nw.col0 / chunkNative);
      const chunksR = Math.ceil(nw.row1 / chunkNative) - Math.floor(nw.row0 / chunkNative);
      expect(chunksC, 'cols per request').toBeLessThanOrEqual(2);
      expect(chunksR, 'rows per request').toBeLessThanOrEqual(2);
    }
    expect(latest.state?.readiness?.outcome).toBe('answered');
  });

  // The job state is the AGGREGATE over the blocks. One block can still compute while another
  // is ready; a per-block overwrite would let the LAST (ready) block leave the job 'ready',
  // drop `job=` on the next pass, and commit 'answered' over the first block's undetermined
  // cells.
  it('(b) a still-computing block keeps the job when the last block answered ready', async () => {
    const fR = 64;
    // 3 chunks tall (two row bands of 2 x 2 chunks) and 2 chunks wide (one col band): the
    // readiness read splits B into more than one block.
    const spanR = 3 * VIZGRID_CHUNK * fR * 1e-4;
    const spanC = 2 * VIZGRID_CHUNK * fR * 1e-4;
    const bounds: [number, number, number, number] = [-20, -4, -20 + spanC, -4 + spanR];
    vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('c'), job_state: 'computing' });

    let stuck: string | null = null;
    vi.mocked(getVizCells).mockImplementation(async (_l, q) => {
      // If the second pass carried no `job`, this arm would answer every block ready and
      // the premature 'answered' outcome would be committed.
      if (q.job == null) {
        return syntheticResponse({
          requested_factor: q.factor,
          served_factor: q.factor,
          job_state: 'ready',
          layers: [],
        });
      }
      const key = JSON.stringify(q.bbox);
      if (stuck === null) stuck = key;
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: key === stuck ? 'computing' : 'ready',
        layers: [],
      });
    });

    renderHarness(baseInput({ readiness: true, zoom: 8, locationBounds: bounds, view: bounds }));
    await tick();

    const firstPass = vi.mocked(getVizCells).mock.calls.length;
    expect(firstPass).toBeGreaterThanOrEqual(2);
    expect(latest.state?.readiness?.outcome).toBe('pending');

    // The next pass STILL carries `job=` for every block (the aggregate is computing).
    await tick(VIZGRID_POLL_MS);
    const secondPass = vi.mocked(getVizCells).mock.calls.slice(firstPass);
    expect(secondPass.length).toBeGreaterThan(0);
    for (const [, q] of secondPass) expect(q.job).not.toBeUndefined();
    expect(latest.state?.readiness?.outcome).toBe('pending');
  });

  it('(b) computing is re-read every 3000 ms, at most 20 re-reads, then timed_out', async () => {
    vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('c'), job_state: 'computing' });
    vi.mocked(getVizCells).mockImplementation(async (_l, q) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'computing',
        layers: [],
      }),
    );
    renderHarness(baseInput({ readiness: true, zoom: 8 }));
    await tick();

    for (let i = 0; i < VIZGRID_POLL_CAP; i++) {
      expect(latest.state?.readiness?.outcome).toBe('pending');
      await tick(VIZGRID_POLL_MS);
    }
    await tick(VIZGRID_POLL_MS);
    expect(latest.state?.readiness?.outcome).toBe('timed_out');
  });

  it('(b) expired gives one re-ensure', async () => {
    vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('e'), job_state: 'ready' });
    vi.mocked(getVizCells)
      .mockResolvedValueOnce(
        syntheticResponse({ requested_factor: 64, served_factor: 64, job_state: 'expired', layers: [] }),
      )
      .mockImplementation(async (_l, q) =>
        syntheticResponse({
          requested_factor: q.factor,
          served_factor: q.factor,
          job_state: 'ready',
          layers: [],
        }),
      );
    renderHarness(baseInput({ readiness: true, zoom: 8 }));
    await tick();

    expect(vi.mocked(postVizEnsure).mock.calls.length).toBe(2);
    expect(latest.state?.readiness?.outcome).toBe('answered');
  });

  it('(b) an answer with served_factor 320 (an opt-in tier) gives failed', async () => {
    const meta: AppMeta = {
      ...META,
      viz: { tier_factors: [1, 8, 16, 64, 320], draw_floor_css_px: 2 },
    };
    vi.mocked(getVizCells).mockImplementation(async (_l, q) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: 320,
        job_state: 'ready',
        layers: [],
      }),
    );
    renderHarness(baseInput({ readiness: true, zoom: 6 }), meta);
    await tick();

    // fR stays 64 (320 does not divide 64), and the coarser served answer is a failure.
    expect(vi.mocked(postVizEnsure).mock.calls.map((c) => c[2])).toContain(64);
    const readinessCalls = vi.mocked(getVizCells).mock.calls.filter((c) => c[1].factor === 64);
    expect(readinessCalls.length).toBeGreaterThan(0);
    expect(latest.state?.readiness?.outcome).toBe('failed');
  });

  it('readiness false (MapView) sends no readiness request and returns readiness null', async () => {
    renderHarness(baseInput({ readiness: false, zoom: 8 }));
    await tick();

    expect(latest.state?.readiness).toBeNull();
    expect(postVizEnsure).not.toHaveBeenCalled();
    expect(getVizCells).not.toHaveBeenCalled();
  });
});

// `reloadKey` is the clear's re-read. A clear removes stored pixels, so the map must ask the
// STORE again, and it must not draw a chunk it kept in session memory BEFORE the clear (the
// in-memory session map outlives a store change by design). The signal is an input, so the
// hook stays a function of its inputs; the two observables are (1) a NEW cells request after
// the bump and (2) the pre-clear session words no longer winning over the store's answer for
// the same chunk.

describe('reloadKey re-reads', () => {
  it('reloadKey re-reads', async () => {
    // Read 1 is `session_only` (storage full), so its word is kept for the tab's life and
    // would be drawn again by any later read of the same chunk. Every later
    // read answers the SAME window from the STORE (state 1, coverage 0) with no J data — the
    // shape in which the kept word wins, which is exactly what the clear must stop.
    vi.mocked(getVizCells)
      .mockResolvedValueOnce(
        syntheticResponse({
          requested_factor: 1,
          served_factor: 1,
          job_state: 'ready',
          persist: 'session_only',
          layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(1, 1, 1, 1, 1, [wireWord(5)])] })],
        }),
      )
      .mockResolvedValue(
        syntheticResponse({
          requested_factor: 1,
          served_factor: 1,
          job_state: 'expired',
          persist: null,
          layers: [syntheticLayer({ id: 'tcl', chunks: [syntheticChunkAt(1, 1, 1, 1, 1, [wireWord(1, 0)])] })],
        }),
      );

    const view = renderHarness(baseInput({ zoom: 16, reloadKey: 0 }));
    await tick();
    expect(latest.state?.chunks.tcl?.[0]?.state[0]).toBe(5);
    const readsBefore = vi.mocked(getVizCells).mock.calls.length;

    // THE CLEAR: the caller bumps the signal and changes nothing else.
    await view.set({ reloadKey: 1 });

    // (1) the map re-reads — a NEW cells request after the clear ...
    expect(vi.mocked(getVizCells).mock.calls.length).toBeGreaterThan(readsBefore);
    // (2) ... and the chunk served BEFORE the clear is not drawn after it: the store's own word
    // (state 1) is what the map holds, where the kept session word (state 5) would have won
    // without the drop.
    const drawn = latest.state?.chunks.tcl ?? [];
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn[0].state[0]).toBe(1);
  });

  it('reloadKey re-reads the readiness signal too', async () => {
    // The readiness loop is what `vizgridExportReady` and the PDF export depend on. A clear
    // removes stored pixels, so readiness must be RE-DERIVED from the store after the bump: a
    // pre-clear 'answered' outcome (and the chunks it decoded) must not stand, or the PDF
    // stays ready for cells the clear just removed. The re-read is held open here, so the
    // window in which the stale 'answered' would otherwise persist is observable.
    let readinessReads = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(getVizCells).mockImplementation(async (_l, q) => {
      readinessReads += 1;
      if (readinessReads > 1) await gate;
      return syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: [syntheticLayer({ id: 'tcl', chunks: [] })],
      });
    });

    const view = renderHarness(baseInput({ readiness: true, zoom: 8, reloadKey: 0 }));
    await tick();
    expect(latest.state?.readiness?.outcome).toBe('answered');
    const readsBefore = vi.mocked(getVizCells).mock.calls.length;

    // THE CLEAR: the caller bumps the signal and changes nothing else.
    await view.set({ reloadKey: 1 });

    // (1) the readiness read is re-issued after the bump ...
    expect(vi.mocked(getVizCells).mock.calls.length).toBeGreaterThan(readsBefore);
    // (2) ... and the pre-clear 'answered' outcome does NOT stand while the re-read is unanswered.
    expect(latest.state?.readiness?.outcome).toBe('pending');

    release();
    await tick();
    expect(latest.state?.readiness?.outcome).toBe('answered');
  });
});
