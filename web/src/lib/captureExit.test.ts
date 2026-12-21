// SPDX-License-Identifier: Apache-2.0
//
// Acceptance suite for the exit protocol. One property per row; 20 rows (the row ids in the titles).
//
// Every row that asserts "settles" races the promise against an explicit timeout
// and asserts on the race's winner, so a failure reports "did not settle within
// N ms" as a named assertion failure, never as a harness timeout.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createExitProtocol,
} from './captureExit';
import type {
  CaptureReadinessRecord,
  ExitDelivery,
  ExitProtocol,
  ExitProtocolDeps,
  RecordDraft,
} from './captureExit';

const OK_DRAFT: RecordDraft = { kind: 'UNGATED', applicability: 'NOT_APPLICABLE_NO_TILE_LAYER' };
const THREW_DRAFT: RecordDraft = {
  kind: 'THREW',
  snapshot: null,
  refusalReasonKey: 'refusal.internal.threw',
};
const SENTINEL = new Error('the-original-sentinel');
const GETTER_SENTINEL = new Error('draft-getter');

/** A draft that satisfies the TYPE and violates the plain-data precondition. */
function throwingDraft(): RecordDraft {
  return Object.defineProperty(
    { kind: 'UNGATED' } as Record<string, unknown>,
    'applicability',
    { enumerable: true, get() { throw GETTER_SENTINEL; } },
  ) as unknown as RecordDraft;
}

interface TimersCtx {
  seq: string[];
  clearCalls: unknown[];
}

type HarnessOver = {
  throwingSink?: boolean;
  now?: () => number;
  timers?: (ctx: TimersCtx) => ExitProtocolDeps['timers'];
  onExit?: (d: ExitDelivery) => void;
};

function harness(over: HarnessOver = {}) {
  const deliveries: ExitDelivery[] = [];
  const seq: string[] = [];
  const clearCalls: unknown[] = [];
  let proto!: ExitProtocol;
  const timers = over.timers ? over.timers({ seq, clearCalls }) : undefined;
  const p = new Promise<CaptureReadinessRecord>((resolve, reject) => {
    proto = createExitProtocol({
      panel: 'left',
      now: over.now ?? (() => 1_000),
      timers,
      onExit:
        over.onExit ??
        ((d: ExitDelivery) => {
          seq.push('onExit');
          deliveries.push(d);
          if (over.throwingSink) throw new Error('sink-boom');
        }),
      resolve,
      reject,
    });
  });
  return { proto, p, deliveries, seq, clearCalls };
}

/** Pending-promise harness rule: a promise that never settles is detected
 *  by racing, not by awaiting. */
type SettleOutcome =
  | { tag: 'settled'; v: CaptureReadinessRecord }
  | { tag: 'rejected'; e: unknown }
  | { tag: 'PENDING' };
async function settleRace(p: Promise<CaptureReadinessRecord>): Promise<SettleOutcome> {
  return Promise.race<SettleOutcome>([
    p.then(
      (v) => ({ tag: 'settled' as const, v }),
      (e) => ({ tag: 'rejected' as const, e: e as unknown }),
    ),
    new Promise<SettleOutcome>((r) => setTimeout(() => r({ tag: 'PENDING' as const }), 50)),
  ]);
}

describe('captureExit — the capture-readiness exit protocol', () => {
  it('handle-cell-before-guarded-region: finish never reads an unassigned timer cell', async () => {
    // finish is called BEFORE armTimer (or with no arm at all): the timer cell is
    // declared AND initialised in the declaration region, so disarmTimer reads a
    // real object. (Mutant: factory-scope `let timerRef;` assigned only in armTimer
    // -> TypeError on the read-before-initialisation path; an out-of-scope `let handle;`
    // would not compile.)
    const { proto, p, deliveries } = harness();
    expect(() => proto.finish(OK_DRAFT, { tag: 'ok' })).not.toThrow();
    const out = await settleRace(p);
    expect(out.tag).toBe('settled');
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].ok).toBe(true);

    // Positive control: armTimer THEN finish under the same shape also does not throw.
    const c = harness({ timers: () => ({ set: () => 'h1', clear: () => {} }) });
    expect(() => c.proto.armTimer(() => {}, 10)).not.toThrow();
    expect(() => c.proto.finish(OK_DRAFT, { tag: 'ok' })).not.toThrow();
  });

  it('markstarted-nonfinite-holds-the-floor: a NON-FINITE t0 leaves waitedMs at its 0 floor', async () => {
    const { proto, p } = harness();
    proto.markStarted(NaN);
    proto.finish(OK_DRAFT, { tag: 'ok' });
    const out = await settleRace(p);
    expect(out.tag).toBe('settled');
    const rec = (out as { tag: 'settled'; v: CaptureReadinessRecord }).v;
    expect(rec.waitedMs).toBe(0);
    expect(Number.isNaN(rec.waitedMs)).toBe(false);

    // Positive control: a finite t0 with the same clock yields a real duration.
    const c = harness({ now: () => 1_000 });
    c.proto.markStarted(400);
    c.proto.finish(OK_DRAFT, { tag: 'ok' });
    const outc = await settleRace(c.p);
    expect(outc.tag).toBe('settled');
    const recC = (outc as { tag: 'settled'; v: CaptureReadinessRecord }).v;
    expect(recC.waitedMs).toBe(600);
  });

  it('armed-flag-not-nullish-handle: armed-ness is a dedicated boolean, never the handle', async () => {
    // TWO inputs, ONE property: set returning `undefined` and `null` — each is a legal
    // return from a conforming set, and each must still be cleared because the timer is armed.
    for (const handle of [undefined, null]) {
      const { proto, p, clearCalls } = harness({
        timers: (ctx) => ({ set: () => handle, clear: (x) => ctx.clearCalls.push(x) }),
      });
      proto.armTimer(() => {}, 10);
      proto.finish(OK_DRAFT, { tag: 'ok' });
      const out = await settleRace(p);
      expect(out.tag).toBe('settled');
      expect(clearCalls).toHaveLength(1);
    }

    // Positive control: the spy discriminates — a NON-nullish handle (7) also clears.
    const pc = harness({ timers: (ctx) => ({ set: () => 7, clear: (x) => ctx.clearCalls.push(x) }) });
    pc.proto.armTimer(() => {}, 10);
    pc.proto.finish(OK_DRAFT, { tag: 'ok' });
    await settleRace(pc.p);
    expect(pc.clearCalls).toHaveLength(1);
  });

  it('timer-armed-then-released-if-settled: a settlement during timers.set still disarms', async () => {
    const { proto, p, clearCalls } = harness({
      timers: (ctx) => ({ set: (fn) => { fn(); return 'h1'; }, clear: (x) => ctx.clearCalls.push(x) }),
    });
    // The injected set invokes its callback SYNCHRONOUSLY before returning; the callback
    // reaches finish. The trailing `if (settled) disarmTimer()` must still disarm.
    proto.armTimer(() => proto.finish(OK_DRAFT, { tag: 'ok' }), 10);
    const out = await settleRace(p);
    expect(out.tag).toBe('settled');
    expect(clearCalls).toEqual(['h1']);
  });

  it('repeated-arm-releases-prior-timer: a second armTimer releases the first', async () => {
    let hi = 0;
    const handles = ['h1', 'h2'];
    const { proto, p, clearCalls } = harness({
      timers: (ctx) => ({ set: () => handles[hi++], clear: (x) => ctx.clearCalls.push(x) }),
    });
    proto.armTimer(() => {}, 10);
    proto.armTimer(() => {}, 10);
    proto.finish(OK_DRAFT, { tag: 'ok' });
    const out = await settleRace(p);
    expect(out.tag).toBe('settled');
    expect(clearCalls).toEqual(['h1', 'h2']);

    // Positive control: a single arm + finish clears exactly once.
    let hi2 = 0;
    const pc = harness({ timers: (ctx) => ({ set: () => handles[hi2++], clear: (x) => ctx.clearCalls.push(x) }) });
    pc.proto.armTimer(() => {}, 10);
    pc.proto.finish(OK_DRAFT, { tag: 'ok' });
    await settleRace(pc.p);
    expect(pc.clearCalls).toEqual(['h1']);
  });

  it('throwing-sink-still-settles: a throwing REQUIRED onExit must not leave the promise pending', async () => {
    const { proto, p } = harness({ throwingSink: true });
    proto.finish(OK_DRAFT, { tag: 'ok' });
    const out = await settleRace(p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('settled');
  });

  it('sink-throw-preserves-success: a throwing sink still resolves with the record', async () => {
    const { proto, p, deliveries } = harness({ throwingSink: true });
    proto.finish(OK_DRAFT, { tag: 'ok' });
    const out = await settleRace(p);
    expect(out.tag).toBe('settled');
    const rec = (out as { tag: 'settled'; v: CaptureReadinessRecord }).v;
    expect(rec.kind).toBe('UNGATED');
    expect(deliveries).toHaveLength(1);
  });

  it('sink-throw-preserves-original-error: a THROW path still rejects with the ORIGINAL error by identity', async () => {
    const { proto, p, deliveries } = harness({ throwingSink: true });
    proto.finish(THREW_DRAFT, { tag: 'threw', err: SENTINEL });
    const out = await settleRace(p);
    expect(out.tag).toBe('rejected');
    const e = (out as { tag: 'rejected'; e: unknown }).e;
    expect(e).toBe(SENTINEL); // identity, not message
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].ok).toBe(true);

    // Positive control: the unmutated build rejects by identity — already
    // asserted above; this re-states the sink fired and was isolated (n=1).
    const first = deliveries[0];
    if (first.ok === true) {
      expect(first.record).not.toBeUndefined();
    } else {
      throw new Error('expected ok true');
    }
  });

  it('cleanup-faults-are-isolated: a throwing unsubscribe and a throwing clear each still settle and do not skip the remaining cleanup', async () => {
    // Input A — throwing unsubscribe; the timer disarm must still run.
    const a = harness({ timers: (ctx) => ({ set: () => 'h1', clear: (x) => { ctx.seq.push('clear'); ctx.clearCalls.push(x); } }) });
    a.proto.armTimer(() => {}, 10);
    a.proto.bindSubscription(() => { a.seq.push('unsub'); throw new Error('unsub-boom'); });
    a.proto.finish(OK_DRAFT, { tag: 'ok' });
    const outA = await settleRace(a.p);
    expect(outA.tag).not.toBe('PENDING');
    expect(a.clearCalls).toEqual(['h1']);
    expect(a.seq).toEqual(['unsub', 'clear', 'onExit']);

    // Input B — throwing injected clear; the subscription release must still run.
    const b = harness({ timers: (ctx) => ({ set: () => 'h1', clear: () => { ctx.seq.push('clear'); throw new Error('clear-boom'); } }) });
    b.proto.armTimer(() => {}, 10);
    b.proto.bindSubscription(() => { b.seq.push('unsub'); });
    b.proto.finish(OK_DRAFT, { tag: 'ok' });
    const outB = await settleRace(b.p);
    expect(outB.tag).not.toBe('PENDING');
    expect(b.seq).toEqual(['unsub', 'clear', 'onExit']);
  });

  it('repeated-bind-releases-prior-subscription: a second bind releases the first', async () => {
    const unsubCalls: string[] = [];
    const { proto, p } = harness();
    proto.bindSubscription(() => { unsubCalls.push('u1'); });
    proto.bindSubscription(() => { unsubCalls.push('u2'); });
    proto.finish(OK_DRAFT, { tag: 'ok' });
    const out = await settleRace(p);
    expect(out.tag).not.toBe('PENDING');
    expect(unsubCalls).toEqual(['u1', 'u2']);

    // Positive control: a single bind + finish still invokes its unsubscribe.
    const c2: string[] = [];
    const pc = harness();
    pc.proto.bindSubscription(() => { c2.push('u1'); });
    pc.proto.finish(OK_DRAFT, { tag: 'ok' });
    await settleRace(pc.p);
    expect(c2).toEqual(['u1']);
  });

  it('settlement-in-finally: the settlement is unconditional', async () => {
    const { proto, p, deliveries } = harness({ throwingSink: true });
    proto.finish(OK_DRAFT, { tag: 'ok' });
    const out = await settleRace(p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('settled');
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].ok).toBe(true);
  });

  it('stamp-inside-the-guarded-region: a throw during the stamp still settles exactly once', async () => {
    const { proto, p, deliveries } = harness();
    // The stamp throws; the ORIGINAL still propagates out of finish.
    expect(() => proto.finish(throwingDraft(), { tag: 'ok' })).toThrow(GETTER_SENTINEL);
    const out = await settleRace(p);
    expect(out.tag).toBe('rejected');
    const err = (out as { tag: 'rejected'; e: unknown }).e as { message: string; cause?: unknown };
    expect(err.message.startsWith('captureExit:')).toBe(true);
    expect(err.cause).toBe(GETTER_SENTINEL); // cause by identity
    // The stamp failure is DELIVERED, not only rejected.
    expect(deliveries).toHaveLength(1);
    const fail = deliveries[0];
    if (fail.ok === false) {
      expect(fail.stampError).toBe(GETTER_SENTINEL);
    } else {
      throw new Error('expected a failed delivery');
    }
  });

  it('stamp-failure-delivers-an-explicit-failure: onExit is invoked exactly once, even when the stamp fails', async () => {
    const { proto, p, deliveries } = harness();
    expect(() => proto.finish(throwingDraft(), { tag: 'ok' })).toThrow(GETTER_SENTINEL);
    const out = await settleRace(p);
    expect(out.tag).toBe('rejected');
    // (1) exactly one delivery
    expect(deliveries).toHaveLength(1);
    const d = deliveries[0];
    // (2) ok === false, stampError by identity (not by message)
    if (d.ok === true) throw new Error('expected a failed delivery');
    expect(d.stampError).toBe(GETTER_SENTINEL);
    // (3) NO fabricated record fields on the failure delivery
    expect('record' in d).toBe(false);

    // Positive control: the same test with OK_DRAFT yields ok === true — the mutant
    // (delivery moved back into the try) suppresses delivery only on the failure path.
    const c = harness();
    expect(() => c.proto.finish(OK_DRAFT, { tag: 'ok' })).not.toThrow();
    const outc = await settleRace(c.p);
    expect(outc.tag).toBe('settled');
    expect(c.deliveries).toHaveLength(1);
    expect(c.deliveries[0].ok).toBe(true);
  });

  it('cleanup-precedes-delivery-in-the-finally: the sink observes armed===false, bound===false', async () => {
    const { proto, p, seq, clearCalls } = harness({
      timers: (ctx) => ({ set: () => 'h1', clear: (x) => { ctx.seq.push('clear'); ctx.clearCalls.push(x); } }),
    });
    proto.armTimer(() => {}, 10);
    proto.bindSubscription(() => { seq.push('unsub'); });
    proto.finish(OK_DRAFT, { tag: 'ok' });
    const out = await settleRace(p);
    expect(out.tag).toBe('settled');
    expect(seq).toEqual(['unsub', 'clear', 'onExit']);
    expect(clearCalls).toEqual(['h1']);

    // Positive control: no subscription bound -> seq === ['clear','onExit'] (the log
    // records what actually ran rather than a fixed script).
    const pc = harness({ timers: (ctx) => ({ set: () => 'h1', clear: (x) => { ctx.seq.push('clear'); ctx.clearCalls.push(x); } }) });
    pc.proto.armTimer(() => {}, 10);
    pc.proto.finish(OK_DRAFT, { tag: 'ok' });
    await settleRace(pc.p);
    expect(pc.seq).toEqual(['clear', 'onExit']);
  });

  it('timer-arming-throw-emits-and-settles: a throw from timers.set leaves nothing armed, propagates, and the THREW exit clears zero times', async () => {
    const SENT = new Error('set-threw');
    const { proto, p, clearCalls } = harness({
      timers: (ctx) => ({ set: () => { throw SENT; }, clear: (x) => ctx.clearCalls.push(x) }),
    });
    let armingThrow: unknown = null;
    try { proto.armTimer(() => {}, 10); } catch (e) { armingThrow = e; }
    expect(armingThrow).toBe(SENT); // propagates to the caller
    proto.finish(THREW_DRAFT, { tag: 'threw', err: SENT });
    const out = await settleRace(p);
    expect(out.tag).toBe('rejected');
    const e = (out as { tag: 'rejected'; e: unknown }).e;
    expect(e).toBe(SENT); // original by identity
    expect(clearCalls).toEqual([]); // nothing armed, clear zero times
  });

  it('sync-fire-then-arming-throw-precedence: when set fires synchronously then throws, the callback settlement wins', async () => {
    const SENT = new Error('arming-threw');
    const { proto, p, deliveries } = harness({
      timers: (ctx) => ({ set: (fn) => { fn(); throw SENT; }, clear: (x) => ctx.clearCalls.push(x) }),
    });
    let arming: unknown = null;
    // Required drive: the callback MUST call finish, and the caller must
    //   then attempt a SECOND (THREW) exit after the arming throw, so the deleted
    //   idempotence guard has a prior settlement to duplicate.
    try {
      proto.armTimer(() => proto.finish(OK_DRAFT, { tag: 'ok' }), 10);
    } catch (e) { arming = e; }
    expect(arming).toBe(SENT);
    // The following THREW exit must be suppressed by the idempotence guard.
    proto.finish(THREW_DRAFT, { tag: 'threw', err: SENT });
    const out = await settleRace(p);
    expect(out.tag).toBe('settled'); // the callback's outcome wins, not the arming error
    expect(deliveries).toHaveLength(1); // exactly one delivery per exit
  });

  it('nonconforming-set-schedules-then-throws: the protocol disposition is total — nothing armed, clear zero times, original rejected', async () => {
    const SENT = new Error('set-threw-after-scheduling');
    let orphan: (() => void) | null = null;
    const { proto, p, clearCalls } = harness({
      timers: (ctx) => ({
        set: (fn: () => void) => { orphan = fn; throw SENT; },
        clear: (x) => ctx.clearCalls.push(x),
      }),
    });
    try { proto.armTimer(() => {}, 10); } catch { /* non-conforming set */ }
    proto.finish(THREW_DRAFT, { tag: 'threw', err: SENT });
    const out = await settleRace(p);
    expect(out.tag).toBe('rejected');
    const e = (out as { tag: 'rejected'; e: unknown }).e;
    expect(e).toBe(SENT);
    expect(clearCalls).toEqual([]);
    expect(orphan).not.toBeNull(); // the orphaned timer exists (out of protocol reach)
  });

  it('throw-undefined-is-not-success: throw undefined REJECTS and emits a THREW record', async () => {
    const { proto, p, deliveries } = harness();
    proto.finish(THREW_DRAFT, { tag: 'threw', err: undefined });
    const out = await settleRace(p);
    expect(out.tag).toBe('rejected');
    // onExit received { ok: true, record } with kind 'THREW' (a fixed contract)
    expect(deliveries).toHaveLength(1);
    const d = deliveries[0];
    if (d.ok === true) {
      expect(d.record.kind).toBe('THREW');
    } else {
      throw new Error('expected a true delivery on the THREW path');
    }

    // Positive control: a REAL error still rejects under the same call shape.
    const c = harness();
    c.proto.finish(THREW_DRAFT, { tag: 'threw', err: SENTINEL });
    const outc = await settleRace(c.p);
    expect(outc.tag).toBe('rejected');
  });

  it('throwing-unsubscribe-and-throwing-reporter: together they still disarm, deliver once, and settle without finish throwing', async () => {
    const { proto, p, deliveries, clearCalls, seq } = harness({
      timers: (ctx) => ({ set: () => 'h1', clear: (x) => { ctx.seq.push('clear'); ctx.clearCalls.push(x); } }),
    });
    proto.armTimer(() => {}, 10);
    proto.bindSubscription(() => { seq.push('unsub'); throw new Error('unsub-boom'); });
    const origCE = console.error;
    console.error = () => { throw new Error('reporter-boom'); };
    let finishThrew = false;
    try { proto.finish(OK_DRAFT, { tag: 'ok' }); } catch { finishThrew = true; } finally { console.error = origCE; }
    const out = await settleRace(p);
    expect(out.tag).not.toBe('PENDING');
    expect(out.tag).toBe('settled');
    expect(finishThrew).toBe(false);
    expect(clearCalls).toEqual(['h1']);
    expect(seq).toEqual(['unsub', 'clear', 'onExit']);
    expect(deliveries).toHaveLength(1);
  });

  it('seam-imports-only-captureready: captureExit.ts\'s import list names ONLY ./captureReady', () => {
    // The seam's one-directionality is checked, not assumed. Subject is the
    // module's TEXT, so this is a source-text assertion rather than a runtime observable.
    // read via process.cwd()-relative path (repo convention, cf. compositeGrid.test.ts)
    const src = readFileSync(resolve(process.cwd(), 'src/lib/captureExit.ts'), 'utf8');
    const froms = [...src.matchAll(/import[^;]*?from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(froms.length).toBeGreaterThan(0);
    for (const f of froms) {
      expect(f).toBe('./captureReady');
    }
  });
});
