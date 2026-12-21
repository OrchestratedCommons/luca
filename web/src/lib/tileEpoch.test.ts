// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  composeCaptureReadiness,
  tilesSettledState,
} from './captureReady';
import { createTileEpoch } from './tileEpoch';

const NOW = 1_000;
const DEADLINE = 9_999;
const EXPIRED_NOW = 10_000;

/** A well-formed Leaflet-style tile event with a fresh object tile (like a real
 *  TileLayer emits: each tile is a distinct `<img>`-backed object). */
const event = (x: number, y: number, z: number, tile: object) => ({
  coords: { x, y, z },
  tile,
});

const Z = 5;
const derive = (
  snap: ReturnType<ReturnType<typeof createTileEpoch>['snapshot']>,
  now: number,
) =>
  tilesSettledState({
    started: snap.started,
    pending: snap.pending,
    errors: snap.errors,
    sealed: snap.sealed,
    latch: snap.latch,
    now,
    deadlineAt: DEADLINE,
  });

describe('tileEpoch — malformation (witness: malformed)', () => {
  it('a genuinely malformed event raises malformed and does not advance started', () => {
    // tile ABSENT
    const noTile = createTileEpoch();
    noTile.handlers.tileloadstart({ coords: { x: 1, y: 2, z: Z } } as never);
    expect(noTile.snapshot()).toMatchObject({ malformed: 1, started: 0, pending: 0 });

    // coords.x non-finite
    const nonFinite = createTileEpoch();
    nonFinite.handlers.tileloadstart(event(Number.NaN, 2, Z, {}));
    expect(nonFinite.snapshot()).toMatchObject({ malformed: 1, started: 0, pending: 0 });
  });

  it('NEGATIVE CONTROL: a correct event forwarded unmodified stays malformed=0 and advances started — RED under a build that mangles events', () => {
    // If the implementation reconstructed/tidied the event, this correct event
    // would be read as malformed and `malformed` would rise while `started` stayed 0.
    const epoch = createTileEpoch();
    epoch.handlers.tileloadstart(event(1, 2, Z, {}));
    expect(epoch.snapshot()).toMatchObject({ malformed: 0, started: 1, pending: 1 });
    expect(derive(epoch.snapshot(), NOW)).toBe('LOADING');
  });
});

describe('tileEpoch — identity (witness: pending)', () => {
  it('a reconstructed tile object on tileload strands pending forever and never reaches SETTLED even after seal — malformed stays 0', () => {
    // tileloadstart with tile object A, then tileload with a RECONSTRUCTED event
    // carrying a fresh object B.
    const a = {};
    const epoch = createTileEpoch();
    epoch.handlers.tileloadstart(event(1, 2, Z, a));
    epoch.handlers.tileload(event(1, 2, Z, {})); // fresh object B — NOT the same ref as A
    epoch.handlers.load(); // seal

    const snap = epoch.snapshot();
    // `pending` is the witness: it can never return to 0 ...
    expect(snap.pending).toBe(1);
    // ... and `malformed === 0` pins that this defect is invisible to the malformed
    // counter, which is why the identity case is split out.
    expect(snap.malformed).toBe(0);
    // Never reaches SETTLED even after seal.
    expect(derive(snap, NOW)).toBe('LOADING');
    expect(derive(snap, EXPIRED_NOW)).toBe('TIMED_OUT');
  });

  it('NEGATIVE CONTROL: forwarding the ORIGINAL event object drains pending to 0 and reaches SETTLED — RED under an implementation that reconstructs events', () => {
    // If tileEpoch rebuilt events internally, the tileload here would carry a
    // different object than the tileloadstart, and pending could never drain.
    const a = {};
    const epoch = createTileEpoch();
    epoch.handlers.tileloadstart(event(1, 2, Z, a));
    epoch.handlers.tileload(event(1, 2, Z, a)); // ORIGINAL ref
    epoch.handlers.load();
    expect(epoch.snapshot()).toMatchObject({ pending: 0, malformed: 0 });
    expect(derive(epoch.snapshot(), NOW)).toBe('SETTLED');
  });
});

describe('tileEpoch — zero-started residue (conformance with merged captureReady)', () => {
  it('a zero-event epoch reports NOT_STARTED and cannot compose READY — conforms to captureReady.test.ts', () => {
    // captureReady.test.ts `it('zero events are never settled'`: this is settled
    // behaviour, not an open measurement.
    const epoch = createTileEpoch();
    expect(epoch.snapshot()).toMatchObject({ started: 0, sealed: false });
    expect(derive(epoch.snapshot(), NOW)).toBe('NOT_STARTED');

    // Seal it: captureReady checks started===0 before the sealed branch,
    // so sealing a zero-started epoch still yields NOT_STARTED, never SETTLED.
    epoch.handlers.load();
    const sealedSnap = epoch.snapshot();
    expect(sealedSnap.sealed).toBe(true);
    expect(derive(sealedSnap, NOW)).toBe('NOT_STARTED');
    expect(derive(sealedSnap, EXPIRED_NOW)).toBe('TIMED_OUT');

    const composed = composeCaptureReadiness({
      basemapResolved: true,
      tiles: derive(sealedSnap, NOW),
      analysis: 'READY',
      downsampledPolicy: 'declare',
    });
    expect(composed.state).toBe('NOT_READY');
  });

  it('NEGATIVE CONTROL: fabricating started to force SETTLED goes RED here — this row forbids the fabrication', () => {
    // The honest zero-start must be reported. An implementation that injected a
    // synthetic `started` to force SETTLED would make this assertion fail.
    const epoch = createTileEpoch();
    epoch.handlers.load();
    expect(derive(epoch.snapshot(), NOW)).toBe('NOT_STARTED');
  });
});

describe('tileEpoch — no latch, retry recovery, reader surface', () => {
  it('latch is null and afterLatch is 0 at EVERY point of a full lifecycle', () => {
    const epoch = createTileEpoch();
    const t1 = {};
    const t2 = {};

    epoch.handlers.tileloadstart(event(1, 1, Z, t1));
    epoch.handlers.tileloadstart(event(2, 1, Z, t2));
    for (const s of [epoch.snapshot()]) {
      expect(s.latch).toBeNull();
      expect(s.afterLatch).toBe(0);
    }

    epoch.handlers.tileload(event(1, 1, Z, t1));
    epoch.handlers.tileload(event(2, 1, Z, t2));
    epoch.handlers.load();

    const final = epoch.snapshot();
    expect(final.latch).toBeNull();
    expect(final.afterLatch).toBe(0);
    expect(derive(final, NOW)).toBe('SETTLED');
  });

  it('a tile that errors and is then retried moves ERRORED → LOADING → SETTLED', () => {
    const epoch = createTileEpoch();
    const a = {};

    epoch.handlers.tileloadstart(event(1, 1, Z, a));
    epoch.handlers.tileerror(event(1, 1, Z, a));
    expect(epoch.snapshot()).toMatchObject({ errors: 1, pending: 0 });
    expect(derive(epoch.snapshot(), NOW)).toBe('ERRORED');

    // Retry: errors is cleared (see captureReady), pending is re-registered.
    epoch.handlers.tileloadstart(event(1, 1, Z, a));
    epoch.handlers.tileload(event(1, 1, Z, a));
    epoch.handlers.load();
    expect(epoch.snapshot()).toMatchObject({ errors: 0, pending: 0, latch: null });
    expect(derive(epoch.snapshot(), NOW)).toBe('SETTLED');
  });

  it('the reader exposes snapshot ONLY — seal and state are not reachable through it', () => {
    const epoch = createTileEpoch();
    const reader = epoch.reader as unknown as Record<string, unknown>;
    expect(Object.keys(reader)).toEqual(['snapshot']);
    expect(reader.seal).toBeUndefined();
    expect(reader.state).toBeUndefined();
    expect(typeof reader.snapshot).toBe('function');
  });

  it('NEGATIVE CONTROL (raw tracker as reader): exposing the raw tracker as the reader would make the "no other members" assertion go RED', () => {
    // This is the structural guard: read the source and assert the reader is built
    // with `snapshot only`. A mutant that returned the raw tracker (which carries
    // `seal` and `state`) would violate the frozen interface; the source-text check
    // below catches that mutation.
    const src = readFileSync(join(process.cwd(), 'src/lib/tileEpoch.ts'), 'utf8');
    const exp = /const reader: TileEpochReader = \{([^}]*)\}/.exec(src);
    expect(exp, 'tileEpoch.ts must construct its reader inline').not.toBeNull();
    const body = exp![1];
    expect(body).toContain('snapshot');
    expect(body).not.toContain('seal');
    expect(body).not.toContain('state');
  });

  it('source-text: tileEpoch never calls state()', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/tileEpoch.ts'), 'utf8');
    expect(src).not.toMatch(/\.state\(/);
  });
});

describe('tileEpoch — LIBRARY-PURE structural rows', () => {
  const sourceFor = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

  it('tileEpoch.ts is React-free and pure — no component, no Leaflet runtime import', () => {
    const src = sourceFor('src/lib/tileEpoch.ts');
    for (const token of ["from 'react'", 'from "react"', "from 'leaflet'", 'from "leaflet"']) {
      expect(src.includes(token), `forbidden token ${token}`).toBe(false);
    }
  });

  it('NEGATIVE CONTROL / structural: the tileEpoch modules import NO component and reference no drawer/host symbol — importing LocationBoundaryMap goes RED', () => {
    // Library-pure must be structural, not conventional: tileEpoch.ts and
    // useTileEpoch.ts may not reference the host component or the drawer subtree.
    for (const p of ['src/lib/tileEpoch.ts', 'src/hooks/useTileEpoch.ts']) {
      const src = sourceFor(p);
      expect(src, `${p} must not import a component`).not.toMatch(/components\//);
      expect(src, `${p} must not reference LocationBoundaryMap`).not.toContain('LocationBoundaryMap');
      expect(src, `${p} must not reference the drawer`).not.toContain('Drawer');
    }
  });
});
