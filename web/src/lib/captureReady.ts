// SPDX-License-Identifier: Apache-2.0

export type TilesSettledState = 'NOT_STARTED' | 'LOADING' | 'SETTLED' | 'ERRORED' | 'TIMED_OUT';

export interface TileEventLike {
  coords?: {
    x?: unknown;
    y?: unknown;
    z?: unknown;
  };
  tile?: unknown;
}

export interface TileEpochSnapshot {
  started: number;
  pending: number;
  errors: number;
  /** Keys Leaflet DISCARDED while loading (`tileabort` / `tileunload`) that were not
   *  requested again. Never loaded, never pending, never an error — the refusal's "n of m loaded" must exclude them
   *  from both n and m: live = started - discarded; loaded = live - pending - errors. */
  discarded: number;
  malformed: number;
  afterLatch: number;
  sealed: boolean;
  latch: TilesSettledState | null;
}

export interface TilesSettledDerivationInput {
  started: number;
  pending: number;
  errors: number;
  sealed: boolean;
  latch: TilesSettledState | null;
  now: number;
  deadlineAt: number;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function assertFiniteClock(now: number, deadlineAt: number): void {
  if (!isFiniteNumber(now) || !isFiniteNumber(deadlineAt)) {
    throw new TypeError('tilesSettledState: now and deadlineAt must be finite numbers');
  }
}

function isObjectRef(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

function keyOf(event: TileEventLike): string | null {
  const coords = event.coords;
  if (!coords) return null;
  if (!isFiniteNumber(coords.x) || !isFiniteNumber(coords.y) || !isFiniteNumber(coords.z)) return null;
  if (!isObjectRef(event.tile)) return null;
  return `${coords.x}:${coords.y}:${coords.z}`;
}

function isTerminalTilesState(state: TilesSettledState): boolean {
  return state === 'ERRORED' || state === 'SETTLED' || state === 'TIMED_OUT';
}

export function tilesSettledState(input: TilesSettledDerivationInput): TilesSettledState {
  assertFiniteClock(input.now, input.deadlineAt);
  const expired = input.now >= input.deadlineAt;

  if (input.latch !== null) return input.latch;
  if (input.errors > 0) return 'ERRORED';
  if (input.started === 0) return expired ? 'TIMED_OUT' : 'NOT_STARTED';
  if (input.pending > 0) return expired ? 'TIMED_OUT' : 'LOADING';
  if (!input.sealed) return expired ? 'TIMED_OUT' : 'LOADING';
  return 'SETTLED';
}

export function createTileEpochTracker() {
  const started = new Set<string>();
  const pending = new Map<string, object>();
  const errors = new Set<string>();
  // The keys retired by tileabort/tileunload without ever loading. A key leaves this set the
  // moment Leaflet requests it again (tileloadstart), so a re-requested tile is live, not discarded.
  const discarded = new Set<string>();
  let malformed = 0;
  let afterLatch = 0;
  let sealed = false;
  let latch: TilesSettledState | null = null;

  const accept = (event: TileEventLike): { key: string; tile: object } | null => {
    const key = keyOf(event);
    if (key === null || !isObjectRef(event.tile)) {
      malformed += 1;
      return null;
    }

    if (latch !== null) {
      afterLatch += 1;
      return null;
    }

    return { key, tile: event.tile };
  };

  const handlers = {
    tileloadstart(event: TileEventLike): void {
      const accepted = accept(event);
      if (!accepted) return;

      if (errors.has(accepted.key)) errors.delete(accepted.key);
      discarded.delete(accepted.key);
      started.add(accepted.key);
      pending.set(accepted.key, accepted.tile);
    },

    tileload(event: TileEventLike): void {
      const accepted = accept(event);
      if (!accepted) return;

      if (pending.get(accepted.key) !== accepted.tile) return;
      pending.delete(accepted.key);
    },

    tileerror(event: TileEventLike): void {
      const accepted = accept(event);
      if (!accepted) return;

      if (pending.get(accepted.key) !== accepted.tile) return;
      pending.delete(accepted.key);
      errors.add(accepted.key);
    },

    // The abort limb. Leaflet 1.9 TileLayer._abortLoading fires `tileabort`
    // for a tile that was still loading when the tile zoom changed (it sets tile.onload =
    // falseFn, blanks the src and deletes the tile — no `tileload` or `tileerror` will ever
    // follow), and _removeTile fires `tileunload` when a tile leaves the layer. Without these
    // two handlers an aborted tile's key stayed in `pending` for the epoch's life, so any zoom
    // change made while the previous tiles were still loading left tilesSettledState() at
    // LOADING until the deadline (→ TIMED_OUT → REFUSED) on every later export.
    // An aborted tile is NOT a pending tile — Leaflet
    // discarded it and requested the new zoom's tiles, which this tracker sees start and load.
    // Identity-checked exactly like tileload: only the tile object that is pending under that
    // key can retire it (a stale event for a superseded tile is a no-op). The key is recorded as
    // discarded so the refusal copy never counts it as loaded.
    tileabort(event: TileEventLike): void {
      const accepted = accept(event);
      if (!accepted) return;

      if (pending.get(accepted.key) !== accepted.tile) return;
      pending.delete(accepted.key);
      discarded.add(accepted.key);
    },

    tileunload(event: TileEventLike): void {
      const accepted = accept(event);
      if (!accepted) return;

      if (pending.get(accepted.key) !== accepted.tile) return;
      pending.delete(accepted.key);
      discarded.add(accepted.key);
    },
  };

  const seal = (): void => {
    sealed = true;
  };

  const state = (now: number, deadlineAt: number): TilesSettledState => {
    const next = tilesSettledState({
      started: started.size,
      pending: pending.size,
      errors: errors.size,
      sealed,
      latch,
      now,
      deadlineAt,
    });

    if (latch === null && isTerminalTilesState(next)) {
      latch = next;
    }

    return next;
  };

  const snapshot = (): TileEpochSnapshot => ({
    started: started.size,
    pending: pending.size,
    errors: errors.size,
    discarded: discarded.size,
    malformed,
    afterLatch,
    sealed,
    latch,
  });

  return { handlers, seal, state, snapshot };
}

export type AnalysisReadyState =
  | 'NOT_REQUESTED'
  | 'FAILED'
  | 'TIMED_OUT'
  | 'PENDING'
  | 'STALE_PENDING'
  | 'UNAVAILABLE'
  | 'STALE_TERMINAL'
  | 'DOWNSAMPLED'
  | 'READY';

export type CaptureReadyState = 'READY' | 'NOT_READY' | 'REFUSED';

export type DownsampledPolicy = 'refuse' | 'declare';

export interface CaptureReadiness {
  state: CaptureReadyState;
  tiles: TilesSettledState;
  analysis: AnalysisReadyState;
  refusalReasonKey: string | null;
}

export interface ComposeCaptureReadinessInput {
  basemapResolved: boolean;
  tiles: TilesSettledState;
  analysis: AnalysisReadyState;
  downsampledPolicy?: DownsampledPolicy;
  policy?: {
    downsampled: DownsampledPolicy;
  };
}

export function composeCaptureReadiness(input: ComposeCaptureReadinessInput): CaptureReadiness {
  const downsampledPolicy = input.downsampledPolicy ?? input.policy?.downsampled ?? 'declare';

  if (!input.basemapResolved) {
    return {
      state: 'REFUSED',
      tiles: input.tiles,
      analysis: input.analysis,
      refusalReasonKey: 'refusal.basemap.unresolved',
    };
  }

  if (input.tiles === 'ERRORED' || input.tiles === 'TIMED_OUT') {
    return {
      state: 'REFUSED',
      tiles: input.tiles,
      analysis: input.analysis,
      refusalReasonKey: `refusal.tiles.${input.tiles.toLowerCase()}`,
    };
  }

  if (input.analysis === 'UNAVAILABLE' || input.analysis === 'FAILED' || input.analysis === 'TIMED_OUT') {
    return {
      state: 'REFUSED',
      tiles: input.tiles,
      analysis: input.analysis,
      refusalReasonKey: `refusal.analysis.${input.analysis.toLowerCase()}`,
    };
  }

  if (input.analysis === 'STALE_TERMINAL') {
    return {
      state: 'REFUSED',
      tiles: input.tiles,
      analysis: input.analysis,
      refusalReasonKey: 'refusal.analysis.stale_terminal',
    };
  }

  if (input.analysis === 'DOWNSAMPLED' && downsampledPolicy === 'refuse') {
    return {
      state: 'REFUSED',
      tiles: input.tiles,
      analysis: input.analysis,
      refusalReasonKey: 'refusal.analysis.downsampled',
    };
  }

  const analysisReadySet: AnalysisReadyState[] = downsampledPolicy === 'declare'
    ? ['NOT_REQUESTED', 'READY', 'DOWNSAMPLED']
    : ['NOT_REQUESTED', 'READY'];

  if (input.tiles === 'SETTLED' && analysisReadySet.includes(input.analysis)) {
    return {
      state: 'READY',
      tiles: input.tiles,
      analysis: input.analysis,
      refusalReasonKey: null,
    };
  }

  return {
    state: 'NOT_READY',
    tiles: input.tiles,
    analysis: input.analysis,
    refusalReasonKey: null,
  };
}
