// SPDX-License-Identifier: Apache-2.0

// The capture exit protocol: the single exit through which a capture wait resolves or rejects.
// The dependency arrow points one way: captureWait -> captureExit -> captureReady.ts.
// This module is the sole producer of the CaptureReadinessRecord.

import { isFiniteNumber } from './captureReady';
import type {
  TilesSettledState, AnalysisReadyState, CaptureReadyState, TileEpochSnapshot,
} from './captureReady';

export type CapturePanel = 'left' | 'right';

/** An explicit settlement discriminator, not the error's value.
 *  `throw undefined` is legal JavaScript; discriminating on `err !== undefined` would make
 *  `undefined` mean both "no error" and "threw undefined".
 *  `ExitOutcome.tag` is the discriminator; the error's value never is. */
export type ExitOutcome = { tag: 'ok' } | { tag: 'threw'; err: unknown };

export type CaptureReadinessRecord =
  | { kind: 'GATED';                 panel: CapturePanel; waitedMs: number;
      budgetMs: number;              // the clamped remainder; 0 ⇒ EXHAUSTED
      readerPresent: boolean;        snapshot: TileEpochSnapshot;
      tiles: TilesSettledState;      analysis: AnalysisReadyState;
      state: CaptureReadyState;      refusalReasonKey: string | null }
  | { kind: 'UNGATED';               panel: CapturePanel; waitedMs: number;
      applicability: 'NOT_APPLICABLE_NO_TILE_LAYER' }
  | { kind: 'PRECONDITION_REFUSED';  panel: CapturePanel; waitedMs: number;
      refusalReasonKey: 'refusal.clock.invalid' }
  | { kind: 'THREW';                 panel: CapturePanel; waitedMs: number;
      snapshot: TileEpochSnapshot | null;
      refusalReasonKey: 'refusal.internal.threw' };

/** The exit delivery: a single shape with an explicit
 *  discriminator rather than a silence. `ok` discriminates the delivery's own shape,
 *  nothing else. The failure member carries no `panel` and no `waitedMs` because
 *  neither was measured. */
export type ExitDelivery =
  | { ok: true;  record: CaptureReadinessRecord }
  | { ok: false; stampError: unknown };

/** The record minus the two fields `finish` stamps. Every exit site constructs a
 *  draft; `panel` and `waitedMs` are supplied in exactly one place (finish).
 *  A draft's enumerable own properties MUST be plain data. */
export type RecordDraft =
  | { kind: 'GATED'; budgetMs: number; readerPresent: boolean; snapshot: TileEpochSnapshot;
      tiles: TilesSettledState; analysis: AnalysisReadyState;
      state: CaptureReadyState; refusalReasonKey: string | null }
  | { kind: 'UNGATED'; applicability: 'NOT_APPLICABLE_NO_TILE_LAYER' }
  | { kind: 'PRECONDITION_REFUSED'; refusalReasonKey: 'refusal.clock.invalid' }
  | { kind: 'THREW'; snapshot: TileEpochSnapshot | null;
      refusalReasonKey: 'refusal.internal.threw' };

/** The frozen exit signature.
 *
 *  Unconditional guarantees. These hold for every input satisfying the declared
 *  preconditions below (a `null` outcome or a getter that throws on `tag` would skip
 *  both `resolve` and `reject` with `settled === true` — not reachable by a conforming
 *  caller, and narrowed rather than overclaimed):
 *    - Idempotent. The second and every later call is a no-op.
 *    - Exactly one of `resolve` / `reject` is called, exactly once, on every path.
 *    - The promise is never left pending.
 *    - `onExit` is invoked exactly once, before the settlement, on every path.
 *
 *  The outcome -> settlement mapping, in full:
 *    - `{ tag: 'threw', err }`  always rejects, with `err` by identity.
 *    - `{ tag: 'ok' }`          normally resolves with the stamped record.
 *    - `{ tag: 'ok' }` rejects if the stamp itself failed — a `draft` violating the
 *      plain-data precondition, or a broken `elapsedMs`. It rejects with a `TypeError`
 *      whose message begins `captureExit:` and whose `cause` is the original error.
 *      This is the only error this protocol ever synthesises.
 *  An `ok` outcome therefore does NOT imply a resolution.
 *
 *  The delivery mapping, in full:
 *    - `onExit` is invoked exactly once per exit, on every path, before the settlement.
 *    - stamp completed  -> `{ ok: true,  record }`   (the stamped record)
 *    - stamp failed     -> `{ ok: false, stampError }` (the original error, by identity)
 *  The absence of a delivery carries nothing: silence means exactly one thing, no exit.
 *  And `{ ok: false }` is not a readiness record — it carries no `panel`, no `waitedMs`
 *  and no `kind`; it must not enter a readiness aggregate; it is the disclosure that one
 *  row was excluded.
 *
 *  Conditional guarantee — a precondition on the caller, not a promise:
 *    - `finish` does not throw to its caller given a `draft` whose enumerable own
 *      properties are plain data. A draft that throws during the spread propagates
 *      that throw after the promise has settled and after `onExit` has received its
 *      `{ ok: false }` delivery.
 *    - The same plain-data precondition binds `outcome`: the `finally` reads
 *      `outcome.tag` without a guard.
 *    - And the same precondition binds `deps`: `createExitProtocol` reads
 *      `deps` during construction.
 *
 *  Cleanup on exit is unconditional and total on every path, including the stamp-failure
 *  path: the subscription is released and the timer disarmed before the exit, and neither
 *  survives it. The cleanup calls live in the settlement `finally`.
 *
 *  The order inside the `finally` is normative:
 *        cleanup  ->  delivery  ->  settlement
 *  Cleanup-before-delivery lets the `onExit` sink observe `armed === false,
 *  bound === false`, which this contract promises. */
export interface ExitProtocol {
  /** The single exit. See the interface doc above — the frozen contract including the
   *  outcome->settlement mapping, the delivery mapping, the plain-data preconditions,
   *  the cleanup -> delivery -> settlement order, and the non-throwing-`finally`-guard
   *  property (every helper invoked from the `finally` is non-throwing by construction). */
  finish(draft: RecordDraft, outcome: ExitOutcome): void;

  /** Has the single exit been CLAIMED — i.e. has `finish` begun?
   *  This is NOT "has the promise settled". `settled = true` is the second
   *  statement of `finish`; the stamp, the cleanup, the delivery and the branch
   *  selection all run before `resolve`/`reject` is reached. So there is a real,
   *  observable window in which this returns `true` while the promise is still pending.
   *  Exactly three callbacks can observe it:
   *    (1) an `unsubscribe` invoked by `releaseSubscription`;
   *    (2) an injected `timers.clear` invoked by `disarmTimer`;
   *    (3) `onExit` itself.
   *  Repeated calls: pure read, no side effect, safe any number of times. */
  isSettled(): boolean;

  /** Commit the wait's start instant. Until this is called (or a non-finite value is
   *  supplied), `waitedMs` reports its stated 0 floor.
   *  Repeated calls are idempotent by first write: the first call wins; every later call is
   *  silently ignored.
   *  Normative on the value, not only on the call count: `t0` is accepted
   *  only if finite. A non-finite `t0` (`NaN`, `Infinity`, `-Infinity`) is silently
   *  ignored and leaves the protocol un-started, so `waitedMs` reports its stated 0
   *  floor. This is totality by construction. */
  markStarted(t0: number): void;

  /** Arm the deadline timer and record its identity.
   *  Repeated calls are total and leak nothing: a second `armTimer` releases
   *  the prior timer first, then arms the new one. At most one timer is ever armed, and
   *  no timer survives the exit.
   *  Absorbs the post-assignment release: if the protocol settled DURING `timers.set`
   *  (or during the leading release), the new timer is disarmed before this returns.
   *  Precondition on `set`: a conforming `set` either (i) schedules
   *  and returns a handle, or (ii) throws having scheduled nothing. A non-conforming
   *  `set` that schedules and then throws leaves a live timer out of this protocol's
   *  reach; the protocol's own disposition is still total. */
  armTimer(fn: () => void, ms: number): void;

  /** Record the subscription's unsubscribe.
   *  Repeated calls are total and leak nothing: a second `bindSubscription`
   *  releases the prior subscription first, then stores the new one. At most one
   *  subscription is ever held, and none survives the exit.
   *  Absorbs the post-return release: if the protocol settled during binding (or during
   *  the leading release), the subscription is released before returning.
   *  Never throws: the prior unsubscribe's throw is isolated by `releaseSubscription`. */
  bindSubscription(unsubscribe: (() => void) | null): void;

  /** Idempotent cleanup limbs. Exposed because a caller may need to release early;
   *  `finish` calls both itself and does not require a caller to have done so.
   *  Repeated calls: no-op after the first. Neither throws. */
  releaseSubscription(): void;
  disarmTimer(): void;
}

export interface ExitProtocolDeps {
  /** Plain data. `createExitProtocol` destructures this object and reads its
   *  `timers` property during construction, so an exotic `deps` throws from the factory
   *  (before any promise exists — nothing hangs). */
  panel: CapturePanel;
  /** Caller-supplied and FALLIBLE. Read only through `elapsedMs`, which guards it. */
  now: () => number;
  /** The single exit-notification sink. Required, not optional.
   *  Invoked exactly once per exit, on every path, before the settlement — including
   *  when the stamp itself failed, in which case it receives `{ ok: false, stampError }`.
   *  The absence of a call is never a failure signal; it means no exit happened.
   *  Whether it returns is not this protocol's contract — a throw is isolated and
   *  reported through the fault channel, never converted into a settlement. */
  onExit: (delivery: ExitDelivery) => void;
  /** A SINGLE optional pair. Half-supply is a type error.
  /** A single optional pair. Half-supply is a type error.
   *  Precondition on `set`: a conforming `set` either schedules and
   *  returns a handle, or throws having scheduled nothing. Precondition on
   *  `clear`: it must tolerate being called with any handle `set` returned. */
  timers?: { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void };
  /** Precondition: these MUST be the `Promise` executor's own
   *  `resolve` / `reject`, which are non-throwing by construction. They are called from
   *  inside `finish`'s `finally` without a guard; wrapping them is a contract violation.
   *  Exactly one of them is called, exactly once, on every path. */
  resolve: (record: CaptureReadinessRecord) => void;
  reject: (err: unknown) => void;
}

/** The declaration region — no fallible call this protocol makes runs here, given a
 *  plain-data `deps`. Nothing fallible runs until everything it might need to exit
 *  through already exists. `now()` is not read during construction. */
export function createExitProtocol(deps: ExitProtocolDeps): ExitProtocol {
  const { panel, now, onExit, timers, resolve, reject } = deps;

  const setTimer   = timers ? timers.set   : (fn: () => void, ms: number) => setTimeout(fn, ms);
  // `ReturnType<typeof setTimeout>` rather than `as never`.
  const clearTimer = timers
    ? timers.clear
    : (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>);

  let settled = false;
  let startedAt: number | null = null;   // committed by markStarted ONLY once the clock reads finite

  const unsubRef: { current: (() => void) | null } = { current: null };

  // The cell is declared and initialised here, so `finish` can never read an
  // unassigned binding. Armed-ness is a dedicated boolean, never inferred
  // from the handle's value.
  const timerRef: { armed: boolean; handle: unknown } = { armed: false, handle: null };

  // Non-throwing by construction: its entire body is inside its own try/catch.
  const reportExitFault = (
    step: 'now' | 'unsubscribe' | 'clearTimer' | 'onExit',
    err: unknown,
  ): void => {
    try {
      console.error('captureExit: exit-protocol fault', step, err);
    } catch {
      /* A diagnostic channel must not become a failure mode. Deliberately empty. */
    }
  };

  // The isolation lives inside the helper, not at its call sites.
  // Idempotent by construction: the cell is cleared BEFORE the call.
  const releaseSubscription = (): void => {
    const u = unsubRef.current;
    unsubRef.current = null;
    if (!u) return;
    try { u(); } catch (e) { reportExitFault('unsubscribe', e); }
  };

  // Same treatment. `clearTimer` is reached only through here.
  const disarmTimer = (): void => {
    if (!timerRef.armed) return;          // reads `armed`, NOT the handle's value
    const h = timerRef.handle;
    timerRef.armed = false;
    timerRef.handle = null;
    try { clearTimer(h); } catch (e) { reportExitFault('clearTimer', e); }
  };

  // The exit sink. Caller-supplied and required, so its throw is isolated.
  const deliverExit = (delivery: ExitDelivery): void => {
    try { onExit(delivery); } catch (e) { reportExitFault('onExit', e); }
  };

  // `waitedMs` has exactly one producer, and it cannot throw. 0 is returned when the
  // clock never started or answers unusably — a floor, stated, never an invented duration.
  const elapsedMs = (): number => {
    if (startedAt === null) return 0;
    try {
      const t = now();
      return isFiniteNumber(t) ? Math.max(0, t - startedAt) : 0;
    } catch (e) {
      reportExitFault('now', e);
      return 0;
    }
  };

  // The single exit. Every exit path in the whole wait goes through here.
  const finish = (draft: RecordDraft, outcome: ExitOutcome): void => {
    if (settled) return;          // the idempotence guard
    settled = true;

    // `record` is declared here and constructed inside the `try`, so the
    // settlement `finally` backs up the stamp. `null` means one thing only: the stamp
    // did not complete.
    let record: CaptureReadinessRecord | null = null;
    // The stamp's original error, captured so the synthesised rejection can
    // name the failure rather than only the symptom. Read only in the `finally`.
    let stampErr: unknown = undefined;

    try {
      // Stamp. `panel` and `waitedMs` are supplied here and nowhere else.
      // This `catch` records and re-throws. It is not a second guard — it
      // changes no control flow; it only binds the error so the settlement can carry it.
      try {
        record = { ...draft, panel, waitedMs: elapsedMs() } as CaptureReadinessRecord;
      } catch (e) { stampErr = e; throw e; }
      // The outer `try` encloses the stamp and nothing else. Everything that
      // must happen on every path lives in the `finally` below.

    } finally {
      // The order below is normative: cleanup -> delivery -> settlement.
      // It is not a style choice and must not be reordered.
      //
      // (1) Isolation / cleanup. These two live in the `finally`, so the stamp's throw
      //    cannot jump past them.
      //    Each helper remains self-isolating — which is what makes the
      //    non-throwing-`finally` guard true. A helper that could throw from here
      //    would replace the in-flight completion and leave the promise pending.
      //    Cleanup-before-delivery is load-bearing: it is what lets the
      //    `onExit` sink observe `armed === false, bound === false`.
      releaseSubscription();
      disarmTimer();

      // (2) Delivery. Unconditional, exactly-once, and it precedes the
      //    settlement on every path.
      deliverExit(record === null
        ? { ok: false, stampError: stampErr }
        : { ok: true,  record });

      // (3) Settlement — the guarantee. Unconditional and total.
      //    Exactly one resolve/reject, always, including when the stamp itself threw.
      if (outcome.tag === 'threw') reject(outcome.err);        // the TAG, not the value
      else if (record !== null) resolve(record);
      else {
        // ES2020-safe `cause` attachment. `new TypeError(msg, { cause })` is
        //    TS2554 under this repo's `lib: ["ES2020","DOM","DOM.Iterable"]`.
        const e2 = new TypeError('captureExit: record construction failed');
        (e2 as { cause?: unknown }).cause = stampErr;
        reject(e2);
      }
    }
  };

  // Total on the value, not only on the call count. A non-finite `t0` leaves
  //   the protocol un-started, so `waitedMs` returns its stated 0 floor instead of NaN.
  const markStarted = (t0: number): void => {
    if (startedAt === null && isFiniteNumber(t0)) startedAt = t0;
  };

  // Total on repeated calls. The leading `disarmTimer()` releases any prior
  //   timer, so a second arm cannot leak the first. `disarmTimer` cannot throw and
  //   no-ops when nothing is armed.
  // Absorbs the post-assignment release: an injected `timers.set` may invoke
  //   its callback synchronously; that callback can reach `finish` -> `disarmTimer`,
  //   which sees `armed === false` (the assignment has not happened yet) and correctly
  //   skips — and then control returns here, which would set `armed = true` on a timer
  //   nobody will ever clear. The trailing release closes that.
  // Given a conforming `set`, a throw from `set` leaves nothing armed.
  const armTimer = (fn: () => void, ms: number): void => {
    disarmTimer();                    // totality: release any prior timer FIRST
    const h = setTimer(fn, ms);
    timerRef.armed = true;
    timerRef.handle = h;
    if (settled) disarmTimer();       // safe unguarded: disarmTimer cannot throw
  };

  // Total on repeated calls, the sibling of the above.
  const bindSubscription = (unsubscribe: (() => void) | null): void => {
    releaseSubscription();               // totality: release any prior FIRST
    unsubRef.current = unsubscribe;
    if (settled) releaseSubscription();  // safe unguarded: cannot throw
  };

  const isSettled = (): boolean => settled;

  return { finish, isSettled, markStarted, armTimer, bindSubscription,
           releaseSubscription, disarmTimer };
}
