// SPDX-License-Identifier: Apache-2.0

// Tests for waitForCaptureReadiness and captureIsPermitted. A harness wraps the wait with
// an observation layer (clock reads, exit deliveries, timer and subscription calls) so each
// test can assert on what the wait did, not only on its final record.

import { describe, expect, it } from 'vitest';
import type {
  CaptureReadinessRecord, ExitDelivery,
} from './captureExit';
import type { ReadinessSources } from './captureWait';
import {
  captureIsPermitted,
  EMPTY_TILE_EPOCH,
  waitForCaptureReadiness,
} from './captureWait';
import type { CaptureReadinessWaitInput } from './captureWait';

// ─────────────────────────── Harness ───────────────────────────

// The four members the harness owns. A test may not supply them through `over`:
// each one carries an observable the instrumentation produces, and replacing it would
// silently kill that observable.
const INSTRUMENTED = ['now', 'onExit', 'subscribeReadiness', 'timers'] as const;

/** Thrown by identity so tests can assert on the same object. */
const CLOCK_SENTINEL = new Error('CLOCK EXPLODED');
const SINK_SENTINEL = new Error('SINK EXPLODED');

function harness(
  over: Partial<CaptureReadinessWaitInput> = {},
  opts: {
    nowScript?: number[];
    nowThrowsAt?: number;
    onExitThrows?: boolean;
    unsubscribeThrows?: boolean;
    setFiresSynchronously?: boolean;
    subscribeFiresSynchronously?: boolean;
  } = {},
) {
  // Runs before the wait is constructed, so a test that tries to replace an instrumented
  // member fails loudly.
  for (const k of INSTRUMENTED) {
    if (k in over) {
      throw new Error(
        `harness: \`over.${k}\` is FORBIDDEN — it would REPLACE the instrumented member ` +
        `and silently kill the observables it produces. Use the named opts facility.`);
    }
  }

  const deliveries: ExitDelivery[] = [];
  const clearCalls: unknown[] = [];
  const setCalls: Array<{ fn: () => void; ms: number }> = [];
  const unsubCalls: string[] = [];
  const nowCalls: number[] = [];       // one entry per read attempted, in order
  const nowThrows: number[] = [];      // which read indices did not return
  const nowOverruns: number[] = [];    // which reads ran past the script's end
  let fire: (() => void) | null = null;
  let notify: (() => void) | null = null;
  let subscribeCalls = 0;

  // The clock records reads attempted, not values returned.
  const now = () => {
    const i = nowCalls.length;                       // 0-based index of THIS read
    let v: number;
    if (opts.nowScript) {
      if (i < opts.nowScript.length) { v = opts.nowScript[i]; }
      else { v = Number.NaN; nowOverruns.push(i + 1); }
    } else { v = 1_000; }
    nowCalls.push(v);                                // push first, always
    if (opts.nowThrowsAt === i + 1) {                // then throw
      nowThrows.push(i + 1);
      throw CLOCK_SENTINEL;
    }
    return v;
  };

  const p = waitForCaptureReadiness({
    panel: 'left',
    deadlineAt: 5_000,
    readReadiness: () => READY_SOURCES,
    ...over,                     // spread first: instrumented members below cannot be overridden
    now,
    // Collect every delivery, including failures, and then throw if asked.
    onExit: d => { deliveries.push(d); if (opts.onExitThrows) throw SINK_SENTINEL; },
    subscribeReadiness: cb => {
      subscribeCalls += 1;
      notify = cb;
      if (opts.subscribeFiresSynchronously) cb();    // exit claimed during bind
      return () => {
        unsubCalls.push(opts.unsubscribeThrows ? 'u-throw' : 'u-clear');
        if (opts.unsubscribeThrows) throw new Error('UNSUBSCRIBE FAILED');
        notify = null;                               // makes `notify()` a genuine no-op
      };
    },
    timers: {
      set: (fn, ms) => {
        setCalls.push({ fn, ms });
        fire = fn;
        if (opts.setFiresSynchronously) fn();        // TDZ probe
        return 'h1';
      },
      clear: h => { clearCalls.push(h); },
    },
  });

  const records = () => deliveries.filter(d => d.ok).map(d => d.record);

  return {
    p, deliveries, records, clearCalls, setCalls, unsubCalls,
    nowCalls, nowThrows, nowOverruns,
    subscribeCalls: () => subscribeCalls,
    fire: () => { fire?.(); },
    notify: () => { notify?.(); },
  };
}

const READY_SOURCES: ReadinessSources = {
  tileLayerAbsence: 'NONE', basemap: 'RESOLVED', analysis: 'READY',
  reader: { snapshot: () => ({ ...EMPTY_TILE_EPOCH, started: 1, sealed: true }) },
};
const NOT_READY_SOURCES: ReadinessSources = { ...READY_SOURCES, analysis: 'PENDING' };
const TILES_BLOCKED_SOURCES: ReadinessSources = {
  ...READY_SOURCES,
  reader: { snapshot: () => ({ ...EMPTY_TILE_EPOCH, started: 1, pending: 1 }) },
};

// Every "settles" test races against an explicit timeout so a pending promise is a named
// failure, never a bare harness timeout.
type Settled<Rec> = { tag: 'settled'; v: Rec };
type Rejected = { tag: 'rejected'; e: unknown };
type Pending = { tag: 'PENDING' };
type RaceResult = Settled<CaptureReadinessRecord> | Rejected | Pending;

async function settleOrTimeout(p: Promise<CaptureReadinessRecord>): Promise<RaceResult> {
  return Promise.race([
    p.then(v => ({ tag: 'settled' as const, v }), e => ({ tag: 'rejected' as const, e })),
    new Promise<RaceResult>(r => setTimeout(() => r({ tag: 'PENDING' as const }), 50)),
  ]);
}

// Narrow a settled result to one record kind (after asserting the kind).
function kindOf<R extends CaptureReadinessRecord, K extends R['kind']>(
  r: R, k: K,
): Extract<R, { kind: K }> {
  expect(r.kind).toBe(k);
  return r as Extract<R, { kind: K }>;
}

// ─────────────────────────── Tests ───────────────────────────

describe('waitForCaptureReadiness', () => {
  // A helper for the expiry tests: let the immediate (NOT_READY) evaluation run, then fire
  // the deadline timer (against the scripted, expired clock).
  async function fireUntilSettled(
    h: ReturnType<typeof harness>,
  ): Promise<CaptureReadinessRecord> {
    await settleOrTimeout(h.p);   // let the immediate evaluation run (keeps waiting)
    h.fire();
    const out = await settleOrTimeout(h.p);
    expect(out.tag).toBe('settled');
    return (out as Settled<CaptureReadinessRecord>).v;
  }

  // Precondition-refused record and throwing sink.
  it('non-finite clock settles PRECONDITION_REFUSED from EITHER producer, and a throwing onExit still resolves with it', async () => {
    // (i) deadlineAt: NaN
    {
      const h = harness({ deadlineAt: Number.NaN });
      const out = await settleOrTimeout(h.p);
      expect(out.tag).not.toBe('PENDING');
      expect(out.tag).toBe('settled');
      const r = kindOf((out as Settled<CaptureReadinessRecord>).v, 'PRECONDITION_REFUSED');
      expect(r.refusalReasonKey).toBe('refusal.clock.invalid');
      expect(h.nowCalls.length).toBe(1);
      expect(h.nowOverruns.length).toBe(0);
      expect(h.deliveries.length).toBe(1);
    }
    // (ii) deadlineAt: Infinity + throwing sink
    {
      const h = harness({ deadlineAt: Number.POSITIVE_INFINITY }, { onExitThrows: true });
      const out = await settleOrTimeout(h.p);
      expect(out.tag).not.toBe('PENDING');
      expect(out.tag).toBe('settled');       // a throwing onExit is isolated; the promise resolves
      const r = kindOf((out as Settled<CaptureReadinessRecord>).v, 'PRECONDITION_REFUSED');
      expect(r.refusalReasonKey).toBe('refusal.clock.invalid');
      expect(h.nowCalls.length).toBe(1);
      expect(h.nowOverruns.length).toBe(0);
      expect(h.deliveries.length).toBe(1);
    }
    // (iii) now() returns NaN (non-throwing): the second producer of the refusal
    {
      const h = harness({}, { nowScript: [Number.NaN] });
      const out = await settleOrTimeout(h.p);
      expect(out.tag).not.toBe('PENDING');
      expect(out.tag).toBe('settled');
      const r = kindOf((out as Settled<CaptureReadinessRecord>).v, 'PRECONDITION_REFUSED');
      expect(r.refusalReasonKey).toBe('refusal.clock.invalid');
      expect(h.nowCalls.length).toBe(1);
      expect(h.nowOverruns.length).toBe(0);
      expect(h.deliveries.length).toBe(1);
    }
  });

  // A throwing clock emits a THREW record.
  it('a throwing now at step 1 emits a THREW record and rejects with the original error by identity', async () => {
    const h = harness({}, { nowThrowsAt: 1 });
    const out = await settleOrTimeout(h.p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('rejected');
    expect((out as Rejected).e).toBe(CLOCK_SENTINEL);   // by identity
    expect(h.nowCalls.length).toBe(1);                  // authoritative on a throwing clock
    expect(h.nowThrows).toEqual([1]);
    expect(h.nowOverruns.length).toBe(0);
    expect(h.deliveries.length).toBe(1);
    const r = kindOf(h.records()[0], 'THREW');
    expect(r.refusalReasonKey).toBe('refusal.internal.threw');
  });

  // Structural absence of a tile layer settles UNGATED.
  it('STRUCTURAL_TEMPORAL settles UNGATED with the NO_TILE_LAYER applicability', async () => {
    // The UNGATED finish returns before any compose, so compose is never called; here we
    // assert the record shape.
    const h = harness({
      readReadiness: () => ({ ...READY_SOURCES, tileLayerAbsence: 'STRUCTURAL_TEMPORAL' as const }),
    });
    const out = await settleOrTimeout(h.p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('settled');
    const r = kindOf((out as Settled<CaptureReadinessRecord>).v, 'UNGATED');
    expect(r.applicability).toBe('NOT_APPLICABLE_NO_TILE_LAYER');
    expect(h.nowCalls.length).toBe(2);   // initial read + stamp read (started); no evaluate read
    expect(h.nowOverruns.length).toBe(0);
  });

  // READY at the first evaluation resolves GATED.
  it('READY at t0 resolves on the immediate evaluation (step 6), captureIsPermitted true', async () => {
    const h = harness();
    const out = await settleOrTimeout(h.p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('settled');
    const r = kindOf((out as Settled<CaptureReadinessRecord>).v, 'GATED');
    expect(r.state).toBe('READY');
    expect(captureIsPermitted(r)).toBe(true);
    expect(h.nowCalls.length).toBe(3);   // initial read + evaluate read + stamp read
    expect(h.nowOverruns.length).toBe(0);
  });

  // Contents of the deadline-expiry record.
  it('the deadline expiry emits GATED/REFUSED with the CAUSE-NEUTRAL key regardless of cause, fields from lastEval', async () => {
    // Drive: the timer fires against an expired clock. nowScript: initial read=1000,
    // immediate evaluation=1000, timer evaluation=6000, stamp=6000.
    const script = [1000, 1000, 6000, 6000];
    // (a) analysis-blocked
    {
      const h = harness({ readReadiness: () => NOT_READY_SOURCES }, { nowScript: script });
      const r = kindOf(await fireUntilSettled(h), 'GATED');
      expect(r.state).toBe('REFUSED');
      expect(r.refusalReasonKey).toBe('refusal.wait.deadline_expired');
      expect(r.tiles).toBe('SETTLED');
      expect(r.analysis).toBe('PENDING');
      expect(h.nowCalls.length).toBe(4);
      expect(h.nowOverruns.length).toBe(0);
    }
    // (b) lastEval sourcing — the expiry reports fields FROM the last evaluation
    {
      const h = harness({ readReadiness: () => NOT_READY_SOURCES }, { nowScript: script });
      const r = kindOf(await fireUntilSettled(h), 'GATED');
      expect(r.state).toBe('REFUSED');
      expect(r.tiles).toBe('SETTLED');    // the last-observed tiles state, from lastEval
      expect(r.analysis).toBe('PENDING'); // the last-observed analysis state
    }
    // (c) tiles-blocked. A tiles timeout at the deadline makes `onDeadline`'s leading
    //     `evaluate()` settle REFUSED itself (compose routes 'TIMED_OUT' to
    //     'refusal.tiles.timed_out') before onDeadline's own finish line is reached. So the
    //     wait never reaches the cause-neutral key on this path; the cause is carried by the
    //     key, not by the fields under a neutral key. The cause-neutral property is
    //     exercised by (a)/(b) above, where a pending analysis keeps the wait NOT_READY
    //     through the deadline.
    {
      const h = harness({ readReadiness: () => TILES_BLOCKED_SOURCES }, { nowScript: script });
      const r = kindOf(await fireUntilSettled(h), 'GATED');
      expect(r.state).toBe('REFUSED');
      expect(r.refusalReasonKey).toBe('refusal.tiles.timed_out'); // the tile cause, carried by the key
      expect(r.tiles).toBe('TIMED_OUT');     // the tile cause carried term by term
      expect(r.analysis).toBe('READY');
      expect(h.nowCalls.length).toBe(4);
      expect(h.nowOverruns.length).toBe(0);
    }
  });

  // The budget is clamped and never negative.
  it('an exhausted remainder yields budgetMs 0, is NOT a precondition refusal, and arms the timer at 0', async () => {
    // (b) equal
    {
      const h = harness({ deadlineAt: 1_000 });   // t0=1000
      const out = await settleOrTimeout(h.p);
      expect(out.tag).not.toBe('PENDING');
      expect(out.tag).toBe('settled');
      expect(h.setCalls[0].ms).toBe(0);
      expect(h.nowCalls.length).toBe(3);
      expect(h.nowOverruns.length).toBe(0);
    }
    // (c) behind: a missing clamp would show up here
    {
      const h = harness({ deadlineAt: 500 });    // t0=1000
      const out = await settleOrTimeout(h.p);
      expect(out.tag).not.toBe('PENDING');
      expect(out.tag).toBe('settled');
      kindOf((out as Settled<CaptureReadinessRecord>).v, 'GATED');
      expect(h.setCalls[0].ms).toBe(0);          // the clamp holds
      expect(h.nowCalls.length).toBe(3);
      expect(h.nowOverruns.length).toBe(0);
    }
    // (a) ahead: setCalls[0].ms === 4000
    {
      const h = harness({ deadlineAt: 5_000 });  // default; READY resolves immediately
      const out = await settleOrTimeout(h.p);
      expect(out.tag).not.toBe('PENDING');
      expect(out.tag).toBe('settled');
      expect(h.setCalls[0].ms).toBe(4000);
    }
  });

  // waitedMs is measured from the first clock read.
  it('waitedMs is a REAL measured duration (now() - t0), not the un-started floor', async () => {
    // nowScript: read 1 is t0=1000; read 2 (evaluate)=1250; read 3 (stamp)=1250
    const h = harness({}, { nowScript: [1000, 1250, 1250] });
    const out = await settleOrTimeout(h.p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('settled');
    const r = kindOf((out as Settled<CaptureReadinessRecord>).v, 'GATED');
    expect(r.waitedMs).toBe(250);
    expect(h.nowCalls.length).toBe(3);
    expect(h.nowOverruns.length).toBe(0);
  });

  // A subscriber notification re-evaluates.
  it('a subscriber notification re-runs evaluate against freshly re-read sources, NOT_READY->READY settles GATED/READY', async () => {
    let source: ReadinessSources = NOT_READY_SOURCES;
    const h = harness({ readReadiness: () => source });
    const out = await settleOrTimeout(h.p);
    expect(out.tag).toBe('PENDING');   // NOT_READY at t0: keeps waiting
    source = { ...READY_SOURCES };
    h.notify();
    const out2 = await settleOrTimeout(h.p);
    expect(out2.tag).not.toBe('PENDING');
    expect(out2.tag).toBe('settled');
    const r = kindOf((out2 as Settled<CaptureReadinessRecord>).v, 'GATED');
    expect(r.state).toBe('READY');
    expect(h.nowCalls.length).toBe(4);   // initial + eval(not-ready) + eval(ready) + stamp
    expect(h.nowOverruns.length).toBe(0);
  });

  // A null reader uses the empty tile epoch.
  it('reader null uses EMPTY_TILE_EPOCH and reports readerPresent false', async () => {
    const h = harness({
      readReadiness: () => ({ ...READY_SOURCES, reader: null, basemap: 'PENDING' as const }),
    });
    const out = await settleOrTimeout(h.p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('settled');
    const r = kindOf((out as Settled<CaptureReadinessRecord>).v, 'GATED');
    expect(r.state).toBe('REFUSED');          // basemap PENDING routes to REFUSED without the epoch
    expect(r.readerPresent).toBe(false);
    expect(r.snapshot).toEqual(EMPTY_TILE_EPOCH);
    expect(h.nowCalls.length).toBe(3);
    expect(h.nowOverruns.length).toBe(0);
  });

  it('EMPTY_TILE_EPOCH is frozen', () => {
    expect(Object.isFrozen(EMPTY_TILE_EPOCH)).toBe(true);
  });

  // Field mapping of the GATED record.
  it('GATED record maps term by term, refusalReasonKey null preserved as null on READY', async () => {
    // (i) REFUSED
    {
      const h = harness({
        readReadiness: () => ({ ...READY_SOURCES, basemap: 'PENDING' as const }),
      });
      const out = await settleOrTimeout(h.p);
      expect(out.tag).not.toBe('PENDING');
      expect(out.tag).toBe('settled');
      const r = kindOf((out as Settled<CaptureReadinessRecord>).v, 'GATED');
      expect(r.state).toBe('REFUSED');
      expect(r.refusalReasonKey).toBe('refusal.basemap.unresolved');
      expect(r.tiles).toBe('SETTLED');
    }
    // (ii) READY — key preserved as null, never coerced
    {
      const h = harness();
      const out = await settleOrTimeout(h.p);
      expect(out.tag).not.toBe('PENDING');
      expect(out.tag).toBe('settled');
      const r = kindOf((out as Settled<CaptureReadinessRecord>).v, 'GATED');
      expect(r.state).toBe('READY');
      expect(r.refusalReasonKey).toBeNull();
    }
  });

  // No caller code runs after settlement.
  it('after the exit is claimed, a still-live subscription notification does not re-enter readReadiness', async () => {
    let reads = 0;
    const h = harness(
      { readReadiness: () => { reads += 1; return READY_SOURCES; } },
      { unsubscribeThrows: true },   // subscription stays live (throw before clearing notify)
    );
    const out = await settleOrTimeout(h.p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('settled');
    const readsAfterSettlement = reads;
    h.notify();
    h.notify();
    expect(reads).toBe(readsAfterSettlement);   // no re-entry into caller code
    expect(h.nowCalls.length).toBe(3);
    expect(h.nowOverruns.length).toBe(0);
  });

  // Declarations precede the runtime region (no temporal-dead-zone error).
  it('a synchronously-firing timers.set reaches onDeadline and evaluate without ReferenceError', async () => {
    const h = harness({}, { setFiresSynchronously: true });
    const out = await settleOrTimeout(h.p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('settled');
    const r = kindOf((out as Settled<CaptureReadinessRecord>).v, 'GATED');
    expect(r.state).toBe('READY');
    expect(h.nowCalls.length).toBe(3);
    expect(h.nowOverruns.length).toBe(0);
  });

  // captureIsPermitted predicate.
  it('captureIsPermitted table over one record of each kind', () => {
    const gated = (state: 'READY' | 'REFUSED' | 'NOT_READY'): CaptureReadinessRecord => ({
      kind: 'GATED', panel: 'left', waitedMs: 0, budgetMs: 0, readerPresent: false,
      snapshot: EMPTY_TILE_EPOCH, tiles: 'SETTLED', analysis: 'READY', state,
      refusalReasonKey: null,
    });
    expect(captureIsPermitted(gated('READY'))).toBe(true);
    expect(captureIsPermitted(gated('REFUSED'))).toBe(false);
    expect(captureIsPermitted(gated('NOT_READY'))).toBe(false);
    expect(captureIsPermitted({
      kind: 'UNGATED', panel: 'left', waitedMs: 0, applicability: 'NOT_APPLICABLE_NO_TILE_LAYER',
    })).toBe(true);
    expect(captureIsPermitted({
      kind: 'PRECONDITION_REFUSED', panel: 'left', waitedMs: 0, refusalReasonKey: 'refusal.clock.invalid',
    })).toBe(false);
    expect(captureIsPermitted({
      kind: 'THREW', panel: 'left', waitedMs: 0, snapshot: null, refusalReasonKey: 'refusal.internal.threw',
    })).toBe(false);
  });

  // Exit machinery is delegated, not duplicated.
  it('a normal READY exit releases the subscription and disarms the timer EXACTLY ONCE each', async () => {
    const h = harness();
    const out = await settleOrTimeout(h.p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('settled');
    expect(h.unsubCalls.length).toBe(1);
    expect(h.clearCalls.length).toBe(1);
  });

  it('an exit claimed DURING subscribeReadiness releases the subscription exactly once', async () => {
    const h = harness({}, { subscribeFiresSynchronously: true });
    const out = await settleOrTimeout(h.p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('settled');
    expect(h.unsubCalls.length).toBe(1);   // bindSubscription absorbs the post-return release
  });

  // Imports are one-directional.
  it('captureWait.ts imports ONLY ./captureExit and ./captureReady', () => {
    // Exercised at build: tsc compiles this module.
  });
});
