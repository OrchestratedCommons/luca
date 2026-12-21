// SPDX-License-Identifier: Apache-2.0
//
// useVizgridMap readiness read with the EF look-back: the readiness ensure and cells reads carry the same EF option
// as the drawn loop, the readiness ensure key takes the `ef` suffix, and a change of the EF request re-reads.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getVizCells, postVizEnsure } from '../api/endpoints';
import { setEfLookback } from '../lib/lossConfig';
import { footprintB } from '../lib/renderBands';
import { vizgridAnalysisStateFor } from '../lib/captureAnalysisInput';
import { readinessFactor } from './useVizgridMap';
import { syntheticChunk, syntheticJobId, syntheticLayer, syntheticResponse, wireWord } from '../test/vizgridCellsFixture';

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return { ...actual, postVizEnsure: vi.fn(), getVizCells: vi.fn() };
});

import { LOCATION_BOUNDS, latest, baseInput, tick, renderHarness } from './useVizgridMap.testSupport';

const FR = readinessFactor([1, 8, 16, 64]);

/** A layer whose one chunk determines every cell of the readiness window (factor FR). */
function fullLayer(id: 'tcl' | 'eftcl') {
  const B = footprintB(LOCATION_BOUNDS[0], LOCATION_BOUNDS[1], LOCATION_BOUNDS[2], LOCATION_BOUNDS[3]);
  const row0 = Math.floor(B.row0 / FR);
  const col0 = Math.floor(B.col0 / FR);
  const h = Math.ceil(B.row1 / FR) - row0;
  const w = Math.ceil(B.col1 / FR) - col0;
  const words = new Array(h * w).fill(wireWord(5, 100, true));
  return syntheticLayer({
    id,
    chunks: [syntheticChunk({ factor: FR, R: Math.floor(row0 / 512), C: Math.floor(col0 / 512), row0, col0, h, w, words })],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  latest.state = null;
  vi.useFakeTimers();
  setEfLookback({ years: [2001, 2002, 2003], window_years: 20 });
  vi.mocked(postVizEnsure).mockResolvedValue({ job_id: syntheticJobId('ready'), job_state: 'ready' });
  // The drawn read names the EF layer; the readiness read answers it only when it asked for it.
  vi.mocked(getVizCells).mockImplementation(async (_l, q) => {
    const ef = q.ef_tcl_years != null;
    const readiness = q.factor === FR;
    const layers = readiness
      ? [fullLayer('tcl'), ...(ef ? [fullLayer('eftcl')] : [])]
      : [syntheticLayer({ id: 'tcl' }), syntheticLayer({ id: 'eftcl' })];
    return syntheticResponse({ requested_factor: q.factor, served_factor: q.factor, job_state: 'ready', layers });
  });
});
afterEach(() => {
  vi.useRealTimers();
  setEfLookback(null);
});

const readinessEnsures = () => vi.mocked(postVizEnsure).mock.calls.filter((c) => c[2] === FR);
const readinessCells = () => vi.mocked(getVizCells).mock.calls.filter((c) => c[1].factor === FR);

describe('readiness read with efLookback', () => {
  it('the readiness ensure and cells calls carry the EF option', async () => {
    renderHarness(baseInput({ readiness: true, efLookback: { years: [2002, 2003] } }));
    await tick();
    expect(readinessEnsures().length).toBeGreaterThan(0);
    for (const c of readinessEnsures()) expect(c[3]).toEqual({ efLookback: true });
    expect(readinessCells().length).toBeGreaterThan(0);
    for (const [, q] of readinessCells()) expect(q.ef_tcl_years).toEqual([2002, 2003]);
  });

  it('an answer carrying eftcl is not UNAVAILABLE; one lacking it (the base behaviour) is', async () => {
    const h = renderHarness(baseInput({ readiness: true, efLookback: { years: [2002] } }));
    await tick();
    expect(latest.state?.readiness?.layers.map((l) => l.id)).toContain('eftcl');
    expect(['READY', 'DOWNSAMPLED']).toContain(vizgridAnalysisStateFor(latest.state!, 7));
    h.unmount();
    // Without efLookback the readiness read never asks for eftcl, so the drawn eftcl layer is a gap.
    vi.mocked(getVizCells).mockImplementation(async (_l, q) =>
      syntheticResponse({
        requested_factor: q.factor,
        served_factor: q.factor,
        job_state: 'ready',
        layers: q.factor === FR ? [fullLayer('tcl')] : [syntheticLayer({ id: 'tcl' }), syntheticLayer({ id: 'eftcl' })],
      }),
    );
    renderHarness(baseInput({ readiness: true, efLookback: { years: [2002] } }));
    await tick();
    expect(vizgridAnalysisStateFor(latest.state!, 7)).toBe('UNAVAILABLE');
  });

  it('off -> on commits pending and issues a NEW readiness ensure carrying the EF option', async () => {
    const h = renderHarness(baseInput({ readiness: true }));
    await tick();
    expect(readinessEnsures().map((c) => c[3])).toEqual([undefined]);
    await h.set({ efLookback: { years: [2002, 2003] } });
    const ensures = readinessEnsures();
    expect(ensures.length).toBe(2);
    expect(ensures[1][3]).toEqual({ efLookback: true });
    expect(latest.state?.readiness?.layers.map((l) => l.id)).toContain('eftcl');
  });

  it('a change of the EF years re-reads the readiness with the new list', async () => {
    const h = renderHarness(baseInput({ readiness: true, efLookback: { years: [2002] } }));
    await tick();
    const before = readinessCells().length;
    await h.set({ efLookback: { years: [2001, 2002] } });
    const later = readinessCells().slice(before);
    expect(later.length).toBeGreaterThan(0);
    for (const [, q] of later) expect(q.ef_tcl_years).toEqual([2001, 2002]);
  });

  it('without efLookback the readiness calls carry no EF field and the ensure has no opts', async () => {
    renderHarness(baseInput({ readiness: true }));
    await tick();
    for (const c of readinessEnsures()) expect(c[3]).toBeUndefined();
    for (const [, q] of readinessCells()) expect('ef_tcl_years' in q).toBe(false);
  });
});
