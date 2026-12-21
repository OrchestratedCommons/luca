// SPDX-License-Identifier: Apache-2.0
//
// The refusal names WHAT is pending, derived from the record the check refused on.
import { describe, it, expect } from 'vitest';
import { describeReadinessRefusal, refusalCauseCatalogEntry } from './captureRefusalCopy';
import type { CaptureReadinessRecord } from './captureExit';
import type { TileEpochSnapshot } from './captureReady';

const snap = (over: Partial<TileEpochSnapshot> = {}): TileEpochSnapshot => ({
  started: 0, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: false, latch: null, ...over,
});

const gated = (over: Partial<Extract<CaptureReadinessRecord, { kind: 'GATED' }>>): CaptureReadinessRecord => ({
  kind: 'GATED', panel: 'left', waitedMs: 10_000, budgetMs: 10_000, readerPresent: true,
  snapshot: snap(), tiles: 'TIMED_OUT', analysis: 'NOT_REQUESTED', state: 'REFUSED',
  refusalReasonKey: 'refusal.tiles.timed_out', ...over,
});

describe('describeReadinessRefusal', () => {
  it('tiles still pending at the deadline ⇒ "tiles loading loaded of total" (the fast-zoom case measured on 1910174d)', () => {
    const r = gated({ snapshot: snap({ started: 9, pending: 3, sealed: true }) });
    expect(describeReadinessRefusal(r)).toEqual([{ kind: 'tiles_pending', loaded: 6, total: 9 }]);
    expect(refusalCauseCatalogEntry({ kind: 'tiles_pending', loaded: 6, total: 9 }))
      .toEqual({ key: 'report.exportPendingTiles', values: { loaded: 6, total: 9 } });
  });

  it('tiles Leaflet DISCARDED mid-load count as neither loaded nor pending — they leave both n and m', () => {
    // 9 requested, 6 aborted by a zoom change (never loaded), 3 of the live ones still pending ⇒ "0 of 3 loaded",
    // never "6 of 9 loaded"
    const r = gated({ snapshot: snap({ started: 9, pending: 3, discarded: 6, sealed: false }) });
    expect(describeReadinessRefusal(r)).toEqual([{ kind: 'tiles_pending', loaded: 0, total: 3 }]);
    // 9 requested, 2 discarded, 5 loaded, 2 pending ⇒ "5 of 7 loaded"
    const r2 = gated({ snapshot: snap({ started: 9, pending: 2, discarded: 2, sealed: true }) });
    expect(describeReadinessRefusal(r2)).toEqual([{ kind: 'tiles_pending', loaded: 5, total: 7 }]);
    // every requested tile discarded and nothing re-requested ⇒ no live tile ⇒ tiles_not_started
    const r3 = gated({ snapshot: snap({ started: 4, pending: 0, discarded: 4 }) });
    expect(describeReadinessRefusal(r3)).toEqual([{ kind: 'tiles_not_started' }]);
  });

  it('every tile reported but the layer never fired load ⇒ tiles_unsealed (n of n)', () => {
    const r = gated({ snapshot: snap({ started: 4, pending: 0, sealed: false }) });
    expect(describeReadinessRefusal(r)).toEqual([{ kind: 'tiles_unsealed', loaded: 4, total: 4 }]);
  });

  it('tile errors ⇒ tiles_errored, counted against the total', () => {
    const r = gated({ tiles: 'ERRORED', refusalReasonKey: 'refusal.tiles.errored', snapshot: snap({ started: 9, pending: 0, errors: 2, sealed: true }) });
    expect(describeReadinessRefusal(r)).toEqual([{ kind: 'tiles_errored', errors: 2, total: 9 }]);
  });

  it('no tile ever requested ⇒ tiles_not_started (the EMPTY_TILE_EPOCH fallback of a deadline expiry)', () => {
    const r = gated({ readerPresent: false, refusalReasonKey: 'refusal.wait.deadline_expired' });
    expect(describeReadinessRefusal(r)).toEqual([{ kind: 'tiles_not_started' }]);
  });

  it('tiles settled but the analysis render is in flight ⇒ analysis_rendering only', () => {
    const r = gated({ tiles: 'SETTLED', analysis: 'PENDING', refusalReasonKey: 'refusal.wait.deadline_expired', snapshot: snap({ started: 9, sealed: true }) });
    expect(describeReadinessRefusal(r)).toEqual([{ kind: 'analysis_rendering' }]);
  });

  it('tiles pending AND analysis pending ⇒ both, tiles first (the gate evaluates tiles first)', () => {
    const r = gated({ analysis: 'STALE_PENDING', snapshot: snap({ started: 9, pending: 9 }) });
    expect(describeReadinessRefusal(r)).toEqual([{ kind: 'tiles_pending', loaded: 0, total: 9 }, { kind: 'analysis_rendering' }]);
  });

  it('analysis unavailable / failed / timed out / stale ⇒ analysis_render_incomplete', () => {
    for (const analysis of ['UNAVAILABLE', 'FAILED', 'TIMED_OUT', 'STALE_TERMINAL'] as const) {
      const r = gated({ tiles: 'SETTLED', analysis, refusalReasonKey: `refusal.analysis.${analysis.toLowerCase()}`, snapshot: snap({ started: 2, sealed: true }) });
      expect(describeReadinessRefusal(r), analysis).toEqual([{ kind: 'analysis_render_incomplete' }]);
    }
  });

  it('basemap unresolved leads the list', () => {
    const r = gated({ refusalReasonKey: 'refusal.basemap.unresolved', tiles: 'NOT_STARTED' });
    expect(describeReadinessRefusal(r)[0]).toEqual({ kind: 'basemap_unresolved' });
  });

  it('nothing pending for a READY record, an UNGATED record, and the non-GATED refusals', () => {
    expect(describeReadinessRefusal(gated({ state: 'READY', tiles: 'SETTLED', refusalReasonKey: null, snapshot: snap({ started: 4, sealed: true }) }))).toEqual([]);
    expect(describeReadinessRefusal({ kind: 'UNGATED', panel: 'left', waitedMs: 0, applicability: 'NOT_APPLICABLE_NO_TILE_LAYER' } as CaptureReadinessRecord)).toEqual([]);
    expect(describeReadinessRefusal({ kind: 'PRECONDITION_REFUSED', panel: 'left', waitedMs: 0, refusalReasonKey: 'refusal.clock.invalid' } as CaptureReadinessRecord)).toEqual([]);
    expect(describeReadinessRefusal({ kind: 'THREW', panel: 'left', waitedMs: 0, snapshot: null, refusalReasonKey: 'refusal.internal.threw' } as CaptureReadinessRecord)).toEqual([]);
  });

  it('every cause kind has a catalog entry under report.exportPending*', () => {
    const kinds: Parameters<typeof refusalCauseCatalogEntry>[0][] = [
      { kind: 'basemap_unresolved' }, { kind: 'tiles_pending', loaded: 1, total: 2 }, { kind: 'tiles_unsealed', loaded: 2, total: 2 },
      { kind: 'tiles_not_started' }, { kind: 'tiles_errored', errors: 1, total: 2 }, { kind: 'analysis_rendering' }, { kind: 'analysis_render_incomplete' },
    ];
    for (const c of kinds) expect(refusalCauseCatalogEntry(c).key).toMatch(/^report\.exportPending[A-Z]/);
  });
});
