// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { composeCaptureReadiness, createTileEpochTracker } from './captureReady';

const NOW = 1_000;
const DEADLINE = 9_999;
const EXPIRED_NOW = 10_000;

const event = (x: unknown, y: unknown, z: unknown, tile: unknown) => ({
  coords: { x, y, z },
  tile,
});

describe('captureReady tile epoch tracker', () => {
  it('reaches five tile states and keeps them distinct', () => {
    const notStarted = createTileEpochTracker();
    const loading = createTileEpochTracker();
    const settled = createTileEpochTracker();
    const errored = createTileEpochTracker();
    const timedOut = createTileEpochTracker();

    const t1 = {};
    loading.handlers.tileloadstart(event(1, 1, 5, t1));

    const t2 = {};
    settled.handlers.tileloadstart(event(1, 1, 5, t2));
    settled.handlers.tileload(event(1, 1, 5, t2));
    settled.seal();

    const t3 = {};
    errored.handlers.tileloadstart(event(1, 1, 5, t3));
    errored.handlers.tileerror(event(1, 1, 5, t3));
    errored.seal();

    const t4 = {};
    timedOut.handlers.tileloadstart(event(1, 1, 5, t4));

    const observed = new Set([
      notStarted.state(NOW, DEADLINE),
      loading.state(NOW, DEADLINE),
      settled.state(NOW, DEADLINE),
      errored.state(NOW, DEADLINE),
      timedOut.state(EXPIRED_NOW, DEADLINE),
    ]);

    expect(observed).toEqual(new Set(['NOT_STARTED', 'LOADING', 'SETTLED', 'ERRORED', 'TIMED_OUT']));
  });

  it('errored tile is not treated as loaded when pending empties', () => {
    const tracker = createTileEpochTracker();
    const a = {};
    const b = {};
    const c = {};
    const d = {};

    tracker.handlers.tileloadstart(event(1, 1, 5, a));
    tracker.handlers.tileloadstart(event(2, 1, 5, b));
    tracker.handlers.tileloadstart(event(3, 1, 5, c));
    tracker.handlers.tileloadstart(event(4, 1, 5, d));

    tracker.handlers.tileload(event(1, 1, 5, a));
    tracker.handlers.tileload(event(2, 1, 5, b));
    tracker.handlers.tileload(event(3, 1, 5, c));
    tracker.handlers.tileerror(event(4, 1, 5, d));
    tracker.seal();

    expect(tracker.snapshot().pending).toBe(0);
    expect(tracker.snapshot().errors).toBe(1);
    expect(tracker.state(NOW, DEADLINE)).toBe('ERRORED');
  });

  it('zero events are never settled', () => {
    const tracker = createTileEpochTracker();
    expect(tracker.state(NOW, DEADLINE)).toBe('NOT_STARTED');

    const composed = composeCaptureReadiness({
      basemapResolved: true,
      tiles: tracker.state(NOW, DEADLINE),
      analysis: 'READY',
      downsampledPolicy: 'declare',
    });
    expect(composed.state).toBe('NOT_READY');
  });

  it('foreign-key tileload and tileerror completions are no-ops', () => {
    const loadTracker = createTileEpochTracker();
    const errorTracker = createTileEpochTracker();

    const a = {};
    const b = {};

    loadTracker.handlers.tileloadstart(event(1, 1, 5, a));
    loadTracker.handlers.tileload(event(2, 1, 5, b));
    expect(loadTracker.snapshot().pending).toBe(1);
    expect(loadTracker.state(NOW, DEADLINE)).toBe('LOADING');

    errorTracker.handlers.tileloadstart(event(1, 1, 5, a));
    errorTracker.handlers.tileerror(event(2, 1, 5, b));
    expect(errorTracker.snapshot().pending).toBe(1);
    expect(errorTracker.snapshot().errors).toBe(0);
    expect(errorTracker.state(NOW, DEADLINE)).toBe('LOADING');
  });

  it('overlapping coordinates discriminate by tile element identity', () => {
    const tracker = createTileEpochTracker();

    const aN = {};
    const bN = {};
    const cN = {};
    tracker.handlers.tileloadstart(event(1, 1, 5, aN));
    tracker.handlers.tileloadstart(event(2, 1, 5, bN));
    tracker.handlers.tileloadstart(event(3, 1, 5, cN));

    const bN1 = {};
    const cN1 = {};
    const dN1 = {};
    tracker.handlers.tileloadstart(event(2, 1, 5, bN1));
    tracker.handlers.tileloadstart(event(3, 1, 5, cN1));
    tracker.handlers.tileloadstart(event(4, 1, 5, dN1));

    tracker.handlers.tileload(event(2, 1, 5, bN));
    expect(tracker.snapshot().pending).toBe(4);
    expect(tracker.state(NOW, DEADLINE)).toBe('LOADING');

    tracker.handlers.tileload(event(2, 1, 5, bN1));
    expect(tracker.snapshot().pending).toBe(3);
  });

  it('malformed input matrix is rejected; finite number row remains valid', () => {
    const reference = createTileEpochTracker();
    reference.handlers.tileloadstart(event(1, 1, 5, {}));
    expect(reference.snapshot()).toMatchObject({ started: 1, pending: 1, malformed: 0 });
    expect(reference.state(NOW, DEADLINE)).toBe('LOADING');

    const forms: Array<{ label: string; evt: any }> = [
      { label: 'numeric string', evt: event('1', 1, 5, {}) },
      { label: 'boolean true', evt: event(true, 1, 5, {}) },
      { label: 'boolean false', evt: event(false, 1, 5, {}) },
      { label: 'null', evt: event(null, 1, 5, {}) },
      { label: 'field absent', evt: { coords: { y: 1, z: 5 }, tile: {} } },
      { label: 'NaN', evt: event(Number.NaN, 1, 5, {}) },
      { label: 'Infinity', evt: event(Number.POSITIVE_INFINITY, 1, 5, {}) },
      { label: 'valueOf object', evt: event({ valueOf: () => 1 }, 1, 5, {}) },
      { label: 'coords absent', evt: { tile: {} } },
      { label: 'tile absent', evt: { coords: { x: 1, y: 1, z: 5 } } },
    ];

    for (const form of forms) {
      const tracker = createTileEpochTracker();
      tracker.handlers.tileloadstart(form.evt);

      expect(tracker.snapshot(), form.label).toMatchObject({
        started: 0,
        pending: 0,
        malformed: 1,
      });
      expect(tracker.state(NOW, DEADLINE), form.label).toBe('NOT_STARTED');
    }
  });

  it('two distinct malformed NaN events cannot discharge each other', () => {
    const tracker = createTileEpochTracker();
    tracker.handlers.tileloadstart(event(Number.NaN, 1, 5, {}));
    tracker.handlers.tileload(event(Number.NaN, 1, 5, {}));

    expect(tracker.snapshot()).toMatchObject({ malformed: 2, started: 0, pending: 0 });
    expect(tracker.state(NOW, DEADLINE)).toBe('NOT_STARTED');
  });

  it('terminal precedence under expiry and timeout while work is pending', () => {
    const settled = createTileEpochTracker();
    const tileSettled = {};
    settled.handlers.tileloadstart(event(1, 1, 5, tileSettled));
    settled.handlers.tileload(event(1, 1, 5, tileSettled));
    settled.seal();
    expect(settled.state(NOW, DEADLINE)).toBe('SETTLED');
    expect(settled.state(EXPIRED_NOW, DEADLINE)).toBe('SETTLED');

    const errored = createTileEpochTracker();
    const tileErrored = {};
    errored.handlers.tileloadstart(event(1, 1, 5, tileErrored));
    errored.handlers.tileerror(event(1, 1, 5, tileErrored));
    errored.seal();
    expect(errored.state(NOW, DEADLINE)).toBe('ERRORED');
    expect(errored.state(EXPIRED_NOW, DEADLINE)).toBe('ERRORED');

    const pending = createTileEpochTracker();
    pending.handlers.tileloadstart(event(1, 1, 5, {}));
    expect(pending.state(EXPIRED_NOW, DEADLINE)).toBe('TIMED_OUT');
  });

  it('invalid clocks throw TypeError and mutate nothing', () => {
    const invalidNowValues: unknown[] = [true, false, Number.NaN, '1000', null, undefined, Number.POSITIVE_INFINITY];

    for (const badNow of invalidNowValues) {
      const tracker = createTileEpochTracker();
      tracker.handlers.tileloadstart(event(1, 1, 5, {}));
      const before = JSON.stringify(tracker.snapshot());

      expect(() => tracker.state(badNow as number, DEADLINE)).toThrow(TypeError);

      const after = JSON.stringify(tracker.snapshot());
      expect(after).toBe(before);
      expect(tracker.snapshot().latch).toBeNull();
    }
  });

  it('machine cannot leave SETTLED terminal; same event pre-seal remains LOADING', () => {
    const tracker = createTileEpochTracker();
    const a = {};
    const b = {};

    tracker.handlers.tileloadstart(event(1, 1, 5, a));
    tracker.handlers.tileloadstart(event(2, 1, 5, b));
    tracker.handlers.tileload(event(1, 1, 5, a));
    tracker.handlers.tileload(event(2, 1, 5, b));
    tracker.seal();

    expect(tracker.state(NOW, DEADLINE)).toBe('SETTLED');

    tracker.handlers.tileloadstart(event(3, 1, 5, {}));
    expect(tracker.state(NOW, DEADLINE)).toBe('SETTLED');
    expect(tracker.snapshot()).toMatchObject({ afterLatch: 1, pending: 0 });

    const conforming = createTileEpochTracker();
    const c = {};
    conforming.handlers.tileloadstart(event(1, 1, 5, c));
    conforming.handlers.tileload(event(1, 1, 5, c));
    expect(conforming.state(NOW, DEADLINE)).toBe('LOADING');
    conforming.handlers.tileloadstart(event(2, 1, 5, {}));
    expect(conforming.state(NOW, DEADLINE)).toBe('LOADING');
    expect(conforming.snapshot().pending).toBe(1);
  });

  it('machine cannot leave ERRORED terminal after retry of errored key', () => {
    const tracker = createTileEpochTracker();
    const a = {};
    const b = {};

    tracker.handlers.tileloadstart(event(1, 1, 5, a));
    tracker.handlers.tileloadstart(event(2, 1, 5, b));
    tracker.handlers.tileerror(event(1, 1, 5, a));
    tracker.handlers.tileload(event(2, 1, 5, b));
    tracker.seal();

    expect(tracker.state(NOW, DEADLINE)).toBe('ERRORED');

    const aRetry = {};
    tracker.handlers.tileloadstart(event(1, 1, 5, aRetry));
    tracker.handlers.tileload(event(1, 1, 5, aRetry));

    expect(tracker.state(NOW, DEADLINE)).toBe('ERRORED');
    expect(tracker.snapshot().afterLatch).toBe(2);
  });

  it('unsealed empty-pending tracker is LOADING and cannot compose READY', () => {
    const tracker = createTileEpochTracker();
    const a = {};
    const b = {};

    tracker.handlers.tileloadstart(event(1, 1, 5, a));
    tracker.handlers.tileloadstart(event(2, 1, 5, b));
    tracker.handlers.tileload(event(1, 1, 5, a));
    tracker.handlers.tileload(event(2, 1, 5, b));

    expect(tracker.snapshot().pending).toBe(0);
    expect(tracker.state(NOW, DEADLINE)).toBe('LOADING');

    const unsealedComposite = composeCaptureReadiness({
      basemapResolved: true,
      tiles: tracker.state(NOW, DEADLINE),
      analysis: 'READY',
      downsampledPolicy: 'declare',
    });
    expect(unsealedComposite.state).toBe('NOT_READY');

    tracker.seal();
    expect(tracker.state(NOW, DEADLINE)).toBe('SETTLED');
    const sealedComposite = composeCaptureReadiness({
      basemapResolved: true,
      tiles: tracker.state(NOW, DEADLINE),
      analysis: 'READY',
      downsampledPolicy: 'declare',
    });
    expect(sealedComposite.state).toBe('READY');
  });
});

describe('captureReady composition', () => {
  it('same tiles state can compose differently by analysis and preserves both limbs', () => {
    const ready = composeCaptureReadiness({
      basemapResolved: true,
      tiles: 'SETTLED',
      analysis: 'READY',
      downsampledPolicy: 'declare',
    });

    const refused = composeCaptureReadiness({
      basemapResolved: true,
      tiles: 'SETTLED',
      analysis: 'UNAVAILABLE',
      downsampledPolicy: 'declare',
    });

    expect(ready).toEqual({
      state: 'READY',
      tiles: 'SETTLED',
      analysis: 'READY',
      refusalReasonKey: null,
    });

    expect(refused).toEqual({
      state: 'REFUSED',
      tiles: 'SETTLED',
      analysis: 'UNAVAILABLE',
      refusalReasonKey: 'refusal.analysis.unavailable',
    });
  });

  it('refusal keys are namespaced between tile and analysis timeout', () => {
    const tileTimeout = composeCaptureReadiness({
      basemapResolved: true,
      tiles: 'TIMED_OUT',
      analysis: 'READY',
      downsampledPolicy: 'declare',
    });
    const analysisTimeout = composeCaptureReadiness({
      basemapResolved: true,
      tiles: 'SETTLED',
      analysis: 'TIMED_OUT',
      downsampledPolicy: 'declare',
    });

    expect(tileTimeout.refusalReasonKey).toBe('refusal.tiles.timed_out');
    expect(analysisTimeout.refusalReasonKey).toBe('refusal.analysis.timed_out');
  });

  it('downsampled policy branch: refuse vs declare', () => {
    const refused = composeCaptureReadiness({
      basemapResolved: true,
      tiles: 'SETTLED',
      analysis: 'DOWNSAMPLED',
      downsampledPolicy: 'refuse',
    });
    expect(refused).toMatchObject({
      state: 'REFUSED',
      refusalReasonKey: 'refusal.analysis.downsampled',
    });

    const declared = composeCaptureReadiness({
      basemapResolved: true,
      tiles: 'SETTLED',
      analysis: 'DOWNSAMPLED',
      downsampledPolicy: 'declare',
    });
    expect(declared).toMatchObject({
      state: 'READY',
      refusalReasonKey: null,
    });
  });

  it('basemap unresolved always refuses with basemap namespace', () => {
    const composed = composeCaptureReadiness({
      basemapResolved: false,
      tiles: 'SETTLED',
      analysis: 'READY',
      downsampledPolicy: 'declare',
    });

    expect(composed).toEqual({
      state: 'REFUSED',
      tiles: 'SETTLED',
      analysis: 'READY',
      refusalReasonKey: 'refusal.basemap.unresolved',
    });
  });
});

describe('purity guard', () => {
  it('captureReady.ts has no React/Leaflet/DOM/viewport dependencies', () => {
    const sourcePath = join(process.cwd(), 'src/lib/captureReady.ts');
    const src = readFileSync(sourcePath, 'utf8');

    const forbidden = [
      "from 'react'",
      'from "react"',
      "from 'leaflet'",
      'from "leaflet"',
      'fetch(',
      'document.',
      'window.',
      'snapshotViewport',
      'makeSnapshotViewport',
      'widthPx',
    ];

    for (const token of forbidden) {
      expect(src.includes(token), `forbidden token ${token}`).toBe(false);
    }
  });
});
