// SPDX-License-Identifier: Apache-2.0

// The readiness state machine.
// The dependency arrow points one way: captureWait.ts -> captureExit.ts -> captureReady.ts.
//   - This module owns: the source vocabulary, the six exit sites, captureIsPermitted.
//   - This module delegates every exit mechanic (stamp, settlement, delivery, cleanup,
//     isSettled, markStarted, armTimer, bindSubscription) to captureExit's createExitProtocol.
//     No cleanup code is written here.

import { createExitProtocol } from './captureExit';
import type {
  CapturePanel, CaptureReadinessRecord, RecordDraft, ExitDelivery,
} from './captureExit';
import { isFiniteNumber, tilesSettledState, composeCaptureReadiness } from './captureReady';
import type {
  TilesSettledState, AnalysisReadyState, TileEpochSnapshot,
  CaptureReadiness,
} from './captureReady';

// ─────────────────────────────── The types ───────────────────────────────

/** The basemap limb is three-valued. A boolean cannot distinguish "not yet" from
 *  "not ever", and that conflation would refuse at t≈0. */
export type BasemapPresence = 'RESOLVED' | 'PENDING' | 'UNRESOLVED';

/** Why no TileLayer is mounted — structural absence exempts, transient does not.
 *
 * `TRANSIENT_EPOCH_PENDING`: the surface is RESOLVED but is withholding the
 * <TileLayer> mount until the epoch handlers that belong to the resolved basemap
 * arrive. It is transient and resolves in one commit. `waitForCaptureReadiness` branches
 * only on STRUCTURAL_TEMPORAL, so this member falls through to the waiting path — the correct
 * behaviour for a transient state.
 * It is a new member rather than a reused one: publishing TRANSIENT_CONFIG_LOADING here would be
 * false (the config IS loaded) and would put two populations on one value;
 * publishing NONE would make the wiring-error diagnostic in
 * LocationDetailDrawer fire on a state that is not broken.
 *
 * Internal diagnostic state only — no catalog key, no user-facing rendering. It
 * resolves in a single commit, so a translated string for it would be translations of a flicker. */
export type TileLayerAbsence =
  | 'NONE'
  | 'STRUCTURAL_TEMPORAL'
  | 'TRANSIENT_CONFIG_LOADING'
  | 'TRANSIENT_EPOCH_PENDING';

/** Published as ONE object so the pair can never be half-supplied.
 *  Exported and unconsumed here — the substrate limb populates it. */
export interface ReadinessSubstrate {
  basemap: BasemapPresence;
  tileLayerAbsence: TileLayerAbsence;
  /** The tile-layer identity (carries `resolved.id` from the host).
   *  `null` iff no basemap is resolved. NOT the epochKey — `basemapId` is an input
   *  to that composition, never the key itself. */
  basemapId: string | null;
}

/** `snapshot()` only. `createTileEpochTracker` returns `{ handlers, seal, state, snapshot }`
 *  (captureReady.ts) and has no `subscribe`; change notification arrives through
 *  `subscribeReadiness`, and a second route would be two sources for one fact. */
export interface TileEpochReader {
  snapshot(): TileEpochSnapshot;
}

export interface ReadinessSources {
  tileLayerAbsence: TileLayerAbsence;
  basemap: BasemapPresence;
  analysis: AnalysisReadyState;
  reader: TileEpochReader | null;
}

/** The zero epoch. The named disposition for `reader === null`, and the named fallback
 *  for an expiry that never completed an evaluation. All eight fields are supplied
 *  because `TileEpochSnapshot` (`captureReady.ts`) declares eight. */
export const EMPTY_TILE_EPOCH: Readonly<TileEpochSnapshot> = Object.freeze({
  started: 0, pending: 0, errors: 0, discarded: 0, malformed: 0, afterLatch: 0, sealed: false, latch: null,
});

export interface CaptureReadinessWaitInput {
  panel: CapturePanel;
  readReadiness: () => ReadinessSources;
  subscribeReadiness: (cb: () => void) => () => void;
  /** Absolute instant, computed once per capture by the caller. May be <= the start:
   *  that is an exhausted remainder, not an invalid clock. */
  deadlineAt: number;
  now: () => number;
  /** The exit sink, passed straight through to `ExitProtocolDeps.onExit`. Required.
   *  Invoked exactly once per exit, on every path, before the
   *  settlement. Consumers branch on `delivery.ok`, never on arrival. */
  onExit: (delivery: ExitDelivery) => void;
  /** A single optional pair. Half-supply is a type error. Passed straight through: the
   *  protocol defaults it to `setTimeout`/`clearTimeout`, so a second
   *  default here would be a second decider on one fact. */
  timers?: { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void };
}

export const captureIsPermitted = (r: CaptureReadinessRecord): boolean =>
  r.kind === 'UNGATED' ? true : r.kind === 'GATED' && r.state === 'READY';

// ─────────────────────────────── The wait ───────────────────────────────

/** The ordering rule: nothing fallible runs until everything it might need to exit
 *  through already exists. The function has exactly two regions — a declaration region
 *  and a runtime region that is one `try` whose `catch` calls
 *  `proto.finish(threwDraft(), { tag: 'threw', err })`. There are exactly three such
 *  `try`s and they do not overlap: the runtime region's, `evaluate`'s own, and
 *  `onDeadline`'s own. */
export function waitForCaptureReadiness(
  input: CaptureReadinessWaitInput,
): Promise<CaptureReadinessRecord> {
  const { panel, readReadiness, subscribeReadiness, deadlineAt, now, onExit, timers } = input;

  return new Promise<CaptureReadinessRecord>((resolve, reject) => {

    // ══════════════════════════════════════════════════════════════════════════
    // DECLARATION REGION. Destructuring, literal initialisers, `const` arrows —
    // and exactly one call, `createExitProtocol`, which must come first because
    // every declaration below it references `proto`.
    // ══════════════════════════════════════════════════════════════════════════

    // The one fallible-by-type call outside the runtime `try`. This object is a
    // plain-data literal, so it cannot throw — the protocol's precondition is satisfied
    // at the construction site, by construction. It cannot be moved inside the
    // runtime `try`: that `try`'s own `catch` calls `proto.finish`, so `proto` must
    // exist before the `try` opens.
    const proto = createExitProtocol({
      panel, now, onExit, timers, resolve, reject,   // resolve/reject unwrapped
    });

    let budgetMs = 0;          // assigned in step 3 of the runtime region; initialised so no read is ever in the TDZ
    let lastEval:
      | { s: ReadinessSources; snap: TileEpochSnapshot;
          tiles: TilesSettledState; r: CaptureReadiness }
      | null = null;

    // The threw draft, built in one place so all three catch sites agree.
    const threwDraft = (): RecordDraft => ({
      kind: 'THREW',
      snapshot: lastEval ? lastEval.snap : null,
      refusalReasonKey: 'refusal.internal.threw',
    });

    // `evaluate` carries its own try/catch. It is bound as the subscriber callback,
    // so the host can invoke it from a context no setup-time `try` encloses.
    // The head guard is `proto.isSettled()`: a
    // subscription whose unsubscribe FAILED is indistinguishable from a live one, so
    // `evaluate` refuses to re-enter caller code after the exit has been claimed.
    const evaluate = (): void => {
      if (proto.isSettled()) return;
      try {
        const s = readReadiness();

        // Applicability, re-decided on every evaluation. There must not be a second
        // place that decides it — a second decider is a second thing that can disagree.
        if (s.tileLayerAbsence === 'STRUCTURAL_TEMPORAL') {
          proto.finish({ kind: 'UNGATED', applicability: 'NOT_APPLICABLE_NO_TILE_LAYER' },
                       { tag: 'ok' });
          return;                    // composeCaptureReadiness is NEVER called on this path
        }

        const snap = s.reader ? s.reader.snapshot() : EMPTY_TILE_EPOCH;
        const tiles = tilesSettledState({
          started: snap.started, pending: snap.pending, errors: snap.errors,
          sealed: snap.sealed, latch: snap.latch, now: now(), deadlineAt,
        });
        const r = composeCaptureReadiness({
          basemapResolved: s.basemap === 'RESOLVED', tiles, analysis: s.analysis,
        });
        lastEval = { s, snap, tiles, r };

        if (r.state === 'NOT_READY') return;      // keep waiting; the timer is the backstop

        proto.finish({
          kind: 'GATED',
          budgetMs,
          readerPresent: s.reader !== null,
          snapshot: snap,
          tiles: r.tiles, analysis: r.analysis,
          state: r.state, refusalReasonKey: r.refusalReasonKey,
        }, { tag: 'ok' });
      } catch (e) {
        proto.finish(threwDraft(), { tag: 'threw', err: e });
      }
    };

    // Declared here, before every reference to it. An injected `timers.set` may invoke
    // its callback synchronously from inside step 4 of the runtime region, so a declaration below
    // the runtime region would be read in its temporal dead zone.
    const onDeadline = (): void => {
      try {
        evaluate();                  // one last chance; `evaluate` has its own catch
        if (proto.isSettled()) return;
        const le = lastEval;
        proto.finish({
          kind: 'GATED',
          budgetMs,
          readerPresent: le ? le.s.reader !== null : false,
          snapshot:      le ? le.snap  : EMPTY_TILE_EPOCH,
          tiles:         le ? le.tiles : 'NOT_STARTED',
          analysis:      le ? le.s.analysis : 'NOT_REQUESTED',
          state: 'REFUSED',
          // Cause-neutral by construction. This finish site is reachable only
          // after the deadline timer fired and `evaluate` did not settle, so
          // "the deadline expired" is true on every path that reaches this line.
          refusalReasonKey: 'refusal.wait.deadline_expired',
        }, { tag: 'ok' });
      } catch (e) {
        proto.finish(threwDraft(), { tag: 'threw', err: e });
      }
    };

    // ══════════════════════════════════════════════════════════════════════════
    // RUNTIME REGION — one `try`. Its extent is stated once, here, by braces.
    // ══════════════════════════════════════════════════════════════════════════

    try {
      // Step 1 — read the clock, inside the guarded region: `now` is caller-supplied and
      //          a throw here must produce a record, not a bare rejection.
      const t0 = now();

      // Step 2 — precondition: finiteness and type only. It routes through `proto.finish`,
      //          which exists, so a throwing `onExit` here is isolated by the protocol and
      //          the promise resolves with the record.
      if (!isFiniteNumber(t0) || !isFiniteNumber(deadlineAt)) {
        proto.finish({ kind: 'PRECONDITION_REFUSED', refusalReasonKey: 'refusal.clock.invalid' },
                     { tag: 'ok' });
        return;
      }

      // Step 2b — commit the start instant. After the precondition, so a refused wait
      //           leaves the protocol un-started and `waitedMs` reports its stated 0 floor.
      proto.markStarted(t0);

      // Step 3 — the clamp. `deadlineAt <= t0` is an exhausted remainder (budgetMs === 0),
      //          never an error.
      budgetMs = Math.max(0, deadlineAt - t0);

      // Step 4 — arm the deadline timer unconditionally, at budgetMs.
      proto.armTimer(onDeadline, budgetMs);

      // Step 5 — bind the subscription. This precedes any evaluation.
      proto.bindSubscription(subscribeReadiness(evaluate));

      // Step 6 — evaluate once immediately, after the binding, never before it.
      evaluate();
    } catch (e) {
      proto.finish(threwDraft(), { tag: 'threw', err: e });
    }
  });
}
