// SPDX-License-Identifier: Apache-2.0
//
// The readiness derivation behind export.
//
// `vizgridAnalysisStateFor` reads ONLY the whole-Location readiness read. These tests
// build `VizgridMapState` literals (including the STALE and UNAVAILABLE shapes a live mount
// cannot easily reach) and assert the exact `AnalysisReadyState` it derives. Every word
// comes from the SAME `decodeChunk` the painter reads, so the export check cannot disagree
// with the map about what a cell holds.

import { describe, it, expect } from 'vitest';
import { vizgridAnalysisStateFor } from './captureAnalysisInput';
import { decodeWireWords, type DecodedChunk, type VizCellsLayer, type VizCellsResponse } from './vizgridWire';
import type { GridLayerId } from './layerRegistry';
import type { VizgridMapState, VizgridReadiness } from '../hooks/useVizgridMap';

/** word = state (bits 0-2) | highest (bit 3) | coverage (bits 4-10). */
const w = (state: number, coverage = 0, highest = false): number =>
  (state & 7) | (highest ? 8 : 0) | (coverage << 4);

function chunk(factor: number, row0: number, col0: number, h: number, wid: number, words: number[]): DecodedChunk {
  const dec = decodeWireWords(Uint16Array.from(words), factor);
  return { ...dec, factor, R: Math.floor(row0 / 512), C: Math.floor(col0 / 512), row0, col0, h, w: wid };
}

function layer(id: GridLayerId, disclosure: VizCellsLayer['disclosure'] = 'pinned'): VizCellsLayer {
  return {
    id,
    edition: null,
    version_date: null,
    date_source: null,
    disclosure,
    density_exact: true,
    last_data_included: null,
    non_absent_cells: 0,
    chunks: [],
  };
}

/** A minimal DRAWN response (the `/viz/cells` answer for the same Location at the drawn
 *  tier), used as the expected-layer-set oracle in the vacuous-answer tests. */
function drawnResponse(layers: VizCellsLayer[]): VizCellsResponse {
  return {
    state: 'served',
    requested_factor: 64,
    served_factor: 64,
    max_cells: 1,
    selection: { tcl_years: [], alert_start: '', alert_end: '', conf: [] },
    job_state: 'ready',
    persist: 'stored',
    layers,
  };
}

/** A 2 x 2 B window in fR cells, the shape every case below shares. */
const WINDOW = { row0: 0, col0: 0, row1: 2, col1: 2 };

function readiness(overrides: Partial<VizgridReadiness> = {}): VizgridReadiness {
  return {
    locationId: 7,
    factor: 64,
    window: WINDOW,
    outcome: 'answered',
    layers: [],
    chunks: {},
    ...overrides,
  };
}

function state(overrides: Partial<VizgridMapState> = {}): VizgridMapState {
  return {
    status: 'ready',
    requestedFactor: 64,
    servedFactor: 64,
    // The zoom the drawn response was served for, stamped beside the factor.
    servedZoom: 12,
    servedMode: 'max',
    nativeFactor: 1,
    merged: false,
    forcedReason: null,
    response: null,
    chunks: {},
    veil: null,
    sessionOnly: false,
    error: false,
    refreshing: false,
    responseLocationId: 7,
    readiness: null,
    ...overrides,
  };
}

/** A coarse (fR > 1) all-determined chunk: state 2 at coverage 100 over the whole window. */
function determinedCoarse(factor = 64): DecodedChunk {
  return chunk(factor, 0, 0, 2, 2, [w(2, 100), w(2, 100), w(2, 100), w(2, 100)]);
}

/** A native all-determined chunk: state 2 at coverage 0. */
function determinedNative(): DecodedChunk {
  return chunk(1, 0, 0, 2, 2, [w(2, 0), w(2, 0), w(2, 0), w(2, 0)]);
}

describe('readiness derivation', () => {
  it('(a) readiness null or pending -> PENDING; another Location -> STALE_PENDING', () => {
    expect(vizgridAnalysisStateFor(state({ readiness: null }), 7)).toBe('PENDING');
    expect(vizgridAnalysisStateFor(state({ readiness: readiness({ outcome: 'pending' }) }), 7)).toBe('PENDING');
    expect(
      vizgridAnalysisStateFor(state({ readiness: readiness({ outcome: 'pending', locationId: 9 }) }), 7),
    ).toBe('STALE_PENDING');
  });

  it('(a) timed_out -> TIMED_OUT and failed -> FAILED', () => {
    expect(vizgridAnalysisStateFor(state({ readiness: readiness({ outcome: 'timed_out' }) }), 7)).toBe('TIMED_OUT');
    expect(vizgridAnalysisStateFor(state({ readiness: readiness({ outcome: 'failed' }) }), 7)).toBe('FAILED');
  });

  it('(a) an answered readiness for another Location -> STALE_TERMINAL', () => {
    expect(
      vizgridAnalysisStateFor(
        state({ readiness: readiness({ locationId: 9, layers: [layer('tcl')], chunks: { tcl: [determinedCoarse()] } }) }),
        7,
      ),
    ).toBe('STALE_TERMINAL');
  });

  it('(a) READY when every cell is determined and the drawn served factor is 1', () => {
    expect(
      vizgridAnalysisStateFor(
        state({
          servedFactor: 1,
          readiness: readiness({ factor: 1, layers: [layer('tcl')], chunks: { tcl: [determinedNative()] } }),
        }),
        7,
      ),
    ).toBe('READY');
  });

  it('DOWNSAMPLED at a drawn f8, and with nothing drawn', () => {
    for (const servedFactor of [8, null]) {
      expect(
        vizgridAnalysisStateFor(
          state({
            servedFactor,
            readiness: readiness({ layers: [layer('tcl')], chunks: { tcl: [determinedCoarse()] } }),
          }),
          7,
        ),
      ).toBe('DOWNSAMPLED');
    }
  });

  it('(a) one state-1 cell -> UNAVAILABLE', () => {
    const undetermined = chunk(64, 0, 0, 2, 2, [w(2, 100), w(1, 50), w(2, 100), w(2, 100)]);
    expect(
      vizgridAnalysisStateFor(
        state({ readiness: readiness({ layers: [layer('tcl')], chunks: { tcl: [undetermined] } }) }),
        7,
      ),
    ).toBe('UNAVAILABLE');
  });

  it('(a) one state-6 cell -> UNAVAILABLE', () => {
    const rechecking = chunk(64, 0, 0, 2, 2, [w(2, 100), w(6, 50), w(2, 100), w(2, 100)]);
    expect(
      vizgridAnalysisStateFor(
        state({ readiness: readiness({ layers: [layer('tcl')], chunks: { tcl: [rechecking] } }) }),
        7,
      ),
    ).toBe('UNAVAILABLE');
  });

  it('(a) a coarse positive at coverage < 100 -> UNAVAILABLE', () => {
    const partial = chunk(64, 0, 0, 2, 2, [w(2, 100), w(5, 99), w(2, 100), w(2, 100)]);
    expect(
      vizgridAnalysisStateFor(
        state({ readiness: readiness({ layers: [layer('tcl')], chunks: { tcl: [partial] } }) }),
        7,
      ),
    ).toBe('UNAVAILABLE');
  });

  it('(a) an unknown word -> UNAVAILABLE', () => {
    const unknown = chunk(64, 0, 0, 2, 2, [w(2, 100), w(7, 0), w(2, 100), w(2, 100)]);
    expect(
      vizgridAnalysisStateFor(
        state({ readiness: readiness({ layers: [layer('tcl')], chunks: { tcl: [unknown] } }) }),
        7,
      ),
    ).toBe('UNAVAILABLE');
  });

  it('(a) a cell in no chunk -> UNAVAILABLE', () => {
    // The chunk covers only the first column, so the second column is in no chunk.
    const narrow = chunk(64, 0, 0, 2, 1, [w(2, 100), w(2, 100)]);
    expect(
      vizgridAnalysisStateFor(
        state({ readiness: readiness({ layers: [layer('tcl')], chunks: { tcl: [narrow] } }) }),
        7,
      ),
    ).toBe('UNAVAILABLE');
  });

  it('a layer hidden on the map with one undetermined cell still gives UNAVAILABLE', () => {
    // The derivation has NO visibility input: `alerts` is in the answers but not painted
    // (the map carries only `tcl`); hiding a layer must not unlock export.
    const undetermined = chunk(64, 0, 0, 2, 2, [w(2, 100), w(1, 50), w(2, 100), w(2, 100)]);
    expect(
      vizgridAnalysisStateFor(
        state({
          chunks: { tcl: [determinedCoarse()] },
          readiness: readiness({
            layers: [layer('tcl'), layer('alerts')],
            chunks: { tcl: [determinedCoarse()], alerts: [undetermined] },
          }),
        }),
        7,
      ),
    ).toBe('UNAVAILABLE');
  });

  it('(a) a not_captured or partly_captured layer state-1 cells do not block READY', () => {
    for (const disclosure of ['not_captured', 'partly_captured'] as const) {
      expect(
        vizgridAnalysisStateFor(
          state({
            servedFactor: 1,
            readiness: readiness({
              factor: 1,
              layers: [layer('tcl'), layer('alerts', disclosure)],
              chunks: {
                tcl: [determinedNative()],
                // Every alerts cell is state 1 at coverage 0: undetermined for a COUNTED
                // layer, and ignored for one that is labelled in the export rather than counted.
                alerts: [chunk(1, 0, 0, 2, 2, [w(1, 0), w(1, 0), w(1, 0), w(1, 0)])],
              },
            }),
          }),
          7,
        ),
        disclosure,
      ).toBe('READY');
    }
  });

  // A VACUOUS answer must never reach READY. Each of the three guards
  // returns UNAVAILABLE where an unguarded derivation returned DOWNSAMPLED/READY.
  it('an answered readiness with zero layers is not export-ready', () => {
    expect(
      vizgridAnalysisStateFor(state({ readiness: readiness({ layers: [], chunks: {} }) }), 7),
    ).toBe('UNAVAILABLE');
  });

  it('an empty readiness window is not export-ready', () => {
    const empty = { row0: 0, col0: 0, row1: 0, col1: 0 };
    expect(
      vizgridAnalysisStateFor(
        state({
          readiness: readiness({
            window: empty,
            layers: [layer('tcl')],
            chunks: { tcl: [determinedCoarse()] },
          }),
        }),
        7,
      ),
    ).toBe('UNAVAILABLE');
  });

  it('every layer not_captured/partly_captured is not export-ready', () => {
    for (const disclosure of ['not_captured', 'partly_captured'] as const) {
      expect(
        vizgridAnalysisStateFor(
          state({
            readiness: readiness({
              layers: [layer('tcl', disclosure)],
              chunks: { tcl: [determinedCoarse()] },
            }),
          }),
          7,
        ),
        disclosure,
      ).toBe('UNAVAILABLE');
    }
  });

  it('a layer the drawn response served but the readiness answers omit is not export-ready', () => {
    expect(
      vizgridAnalysisStateFor(
        state({
          response: drawnResponse([layer('tcl'), layer('alerts')]),
          readiness: readiness({ layers: [layer('tcl')], chunks: { tcl: [determinedCoarse()] } }),
        }),
        7,
      ),
    ).toBe('UNAVAILABLE');
  });

  // `not_captured` / `partly_captured` layers are excluded from
  // counting, so the expected-layer oracle must not demand them of the readiness
  // answers either. A layer the export proceeds with labelled, omitted from the
  // whole-B read, is not a gap.
  it('a not_captured/partly_captured layer the readiness omits does not refuse export', () => {
    for (const disclosure of ['not_captured', 'partly_captured'] as const) {
      expect(
        vizgridAnalysisStateFor(
          state({
            servedFactor: 1,
            response: drawnResponse([layer('tcl'), layer('alerts', disclosure)]),
            readiness: readiness({
              factor: 1,
              layers: [layer('tcl')],
              chunks: { tcl: [determinedNative()] },
            }),
          }),
          7,
        ),
        disclosure,
      ).toBe('READY');
    }
  });
});
