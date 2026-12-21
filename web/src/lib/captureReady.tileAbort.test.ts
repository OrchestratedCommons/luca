// SPDX-License-Identifier: Apache-2.0
//
// The stuck-epoch mechanism: the tile tracker binds tileloadstart / tileload / tileerror / load and also `tileabort`.
// Leaflet 1.9's TileLayer._abortLoading fires `tileabort` for a tile still loading when the tile zoom changes (and never a
// `tileload`/`tileerror` for it afterwards). If the abort were ignored, the key would stay in the pending set for the epoch's
// life and every later export would read LOADING → TIMED_OUT → REFUSED: the state after the new zoom's tiles load + seal
// would be TIMED_OUT, not SETTLED.
import { describe, it, expect } from 'vitest';
import { createTileEpochTracker, tilesSettledState } from './captureReady';
import { createTileEpoch } from './tileEpoch';

const tile = () => ({});
const ev = (x: number, y: number, z: number, t: object) => ({ coords: { x, y, z }, tile: t });

describe('P7C — a tile aborted mid-load leaves the pending set; the epoch settles once the new zoom loads', () => {
  it('RED-first witness: tileloadstart then tileabort (zoom changed) then the new tiles load + seal ⇒ SETTLED, never TIMED_OUT', () => {
    const tracker = createTileEpochTracker();
    const oldA = tile(); const oldB = tile();
    // the opening view's tiles start loading …
    tracker.handlers.tileloadstart(ev(0, 0, 16, oldA));
    tracker.handlers.tileloadstart(ev(1, 0, 16, oldB));
    // … the user zooms before they finish: Leaflet aborts them (no tileload will follow)
    tracker.handlers.tileabort(ev(0, 0, 16, oldA));
    tracker.handlers.tileabort(ev(1, 0, 16, oldB));
    // the new zoom's tiles load and the layer fires `load`
    const n = tile();
    tracker.handlers.tileloadstart(ev(0, 0, 13, n));
    tracker.handlers.tileload(ev(0, 0, 13, n));
    tracker.seal();
    const snap = tracker.snapshot();
    expect(snap.pending, 'no aborted key may linger in pending').toBe(0);
    expect(snap.started).toBe(3);
    expect(snap.errors).toBe(0);
    // The two aborted keys are DISCARDED — neither loaded nor pending, so the refusal copy's
    // "n of m" excludes them (live = started - discarded = 1)
    expect(snap.discarded).toBe(2);
    // evaluated the way captureWait does, BEFORE the deadline (now < deadlineAt): SETTLED
    expect(tilesSettledState({ started: snap.started, pending: snap.pending, errors: snap.errors, sealed: snap.sealed, latch: snap.latch, now: 1000, deadlineAt: 11000 })).toBe('SETTLED');
  });

  it('CONTROL — the same sequence WITHOUT the abort events stays LOADING and expires TIMED_OUT (what 1910174d did)', () => {
    const tracker = createTileEpochTracker();
    const oldA = tile();
    tracker.handlers.tileloadstart(ev(0, 0, 16, oldA));
    const n = tile();
    tracker.handlers.tileloadstart(ev(0, 0, 13, n));
    tracker.handlers.tileload(ev(0, 0, 13, n));
    tracker.seal();
    const snap = tracker.snapshot();
    expect(snap.pending).toBe(1);
    expect(tilesSettledState({ ...snap, now: 1000, deadlineAt: 11000 })).toBe('LOADING');
    expect(tilesSettledState({ ...snap, now: 11000, deadlineAt: 11000 })).toBe('TIMED_OUT');
  });

  it('identity: an abort for a tile that is not the pending one under its key is a no-op (a superseded event cannot retire the live tile)', () => {
    const tracker = createTileEpochTracker();
    const stale = tile(); const live = tile();
    tracker.handlers.tileloadstart(ev(0, 0, 13, stale));
    tracker.handlers.tileloadstart(ev(0, 0, 13, live)); // same key, newer tile object
    tracker.handlers.tileabort(ev(0, 0, 13, stale));    // stale abort
    expect(tracker.snapshot().pending, 'the live tile is still pending').toBe(1);
    tracker.handlers.tileload(ev(0, 0, 13, live));
    expect(tracker.snapshot().pending).toBe(0);
  });

  it('a discarded key re-requested by Leaflet is live again (discarded shrinks; started unchanged)', () => {
    const tracker = createTileEpochTracker();
    const a = tile();
    tracker.handlers.tileloadstart(ev(0, 0, 13, a));
    tracker.handlers.tileabort(ev(0, 0, 13, a));
    expect(tracker.snapshot()).toMatchObject({ started: 1, pending: 0, discarded: 1 });
    const a2 = tile();
    tracker.handlers.tileloadstart(ev(0, 0, 13, a2)); // same key, requested again after a zoom back
    expect(tracker.snapshot()).toMatchObject({ started: 1, pending: 1, discarded: 0 });
    tracker.handlers.tileload(ev(0, 0, 13, a2));
    expect(tracker.snapshot()).toMatchObject({ started: 1, pending: 0, discarded: 0 });
    // a stale abort for the superseded tile object does not discard the live key
    tracker.handlers.tileabort(ev(0, 0, 13, a));
    expect(tracker.snapshot().discarded).toBe(0);
  });

  it('tileunload retires a pending tile too (a pruned tile never reports tileload)', () => {
    const tracker = createTileEpochTracker();
    const a = tile();
    tracker.handlers.tileloadstart(ev(2, 2, 14, a));
    tracker.handlers.tileunload(ev(2, 2, 14, a));
    expect(tracker.snapshot().pending).toBe(0);
    expect(tracker.snapshot().discarded).toBe(1);
    // a malformed abort (no coords) is counted as malformed, not applied
    tracker.handlers.tileabort({ tile: a });
    expect(tracker.snapshot().malformed).toBe(1);
  });

  it('createTileEpoch forwards tileabort and tileunload to the tracker (the handlers object Leaflet binds)', () => {
    const epoch = createTileEpoch();
    const a = tile();
    epoch.handlers.tileloadstart(ev(0, 0, 16, a));
    expect(epoch.snapshot().pending).toBe(1);
    epoch.handlers.tileabort(ev(0, 0, 16, a));
    expect(epoch.snapshot().pending).toBe(0);
    const b = tile();
    epoch.handlers.tileloadstart(ev(0, 0, 13, b));
    epoch.handlers.tileunload(ev(0, 0, 13, b));
    expect(epoch.snapshot().pending).toBe(0);
    expect(Object.keys(epoch.handlers).sort()).toEqual(['load', 'tileabort', 'tileerror', 'tileload', 'tileloadstart', 'tileunload']);
  });
});
