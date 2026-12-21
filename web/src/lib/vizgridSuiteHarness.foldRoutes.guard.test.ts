// SPDX-License-Identifier: Apache-2.0

// Continues the history fold's contract started in vizgridSuiteHarness.foldSurface.guard.test.ts.

import { describe, expect, it } from 'vitest';
// @ts-ignore -- no type declarations for a tests/e2e helper, by design (it is suite-side, not product code).
import { InconclusiveStep, expectedResolution, loadVizgridWire, readinessIdentity, __setVizgridWireForTests } from '../../../tests/e2e/vizgridWire.mjs';
import { PRODUCT_MODULES, read, FoldScene, foldOf, routeOnlyFold, drawerHoldsSixteenScene, SWITCH_CSS_PX, HYSTERESIS, TIER_FACTORS } from './vizgridSuiteHarness.testSupport';

__setVizgridWireForTests(PRODUCT_MODULES);

describe('uncertainty and the named routes', () => {
  it('a possibly-discarded response that does not change the answer still asserts; one that does gives HISTORY-UNCONVERGED', async () => {
    // ── The agreeing ambiguity: the drawer's z12 16 (certain), then a SUPERSEDED z12 response that also writes 16.
    // Whether the product committed it or discarded it, the history is 16 and the z13 step asserts.
    const agree = drawerHoldsSixteenScene();
    agree.respondSuperseded({ zoom: 12, factor: 16, served: 16 });
    const agreePayload = agree.respond({ zoom: 13, factor: 16, served: 16 });
    agree.endAt(agreePayload);
    const ok = await foldOf(agree, 13);
    expect(ok.answer, 'both admissible histories answer 16, so the step asserts').toBe(16);
    expect(ok.histories, 'and the fold really carried the ambiguity').toEqual([16]);

    // ── The disagreeing one: a SUPERSEDED z14 Max-native response writes Auto's 8. Committed -> 8 at z13; discarded
    // -> 16. The two answers differ, so the step reaches HISTORY-UNCONVERGED (exit 2), never a guess.
    const split = drawerHoldsSixteenScene();
    split.respondSuperseded({ zoom: 14, factor: 1, served: 8 });
    const splitPayload = split.respond({ zoom: 13, factor: 16, served: 16 });
    split.endAt(splitPayload);
    const splitErr = await foldOf(split, 13).then(() => null, (err: unknown) => err);
    expect(splitErr).toBeInstanceOf(InconclusiveStep);
    expect(String((splitErr as Error).message)).toContain('HISTORY-UNCONVERGED');
    expect(String((splitErr as Error).message)).toContain('admissible histories');
    // NEGATIVE CONTROL: a fold that COMMITS every response (no set, no discard route) answers 8 — the false
    // expectation the discard route exists to refuse.
    expect(await routeOnlyFold(split, 13), 'a commit-everything fold answers 8').toBe(8);
  }, 30000);

  it('the (fR, zR) readiness entry writes nothing unless the surface read zR, and then it is folded both ways', async () => {
    const readiness = await readinessIdentity({ tierFactors: TIER_FACTORS });
    expect(readiness.fR, 'fR comes from the product').toBe(64);
    expect(readiness.zR, 'zR comes from the product').toBe(9);

    // ── No zR reading in the window: the (fR, zR) entry IS a readiness read and writes nothing. Had it been folded
    // as a drawn response it would write 64 and the z13 answer would be 8, not the drawer's 16.
    const clean = drawerHoldsSixteenScene();
    clean.respond({ zoom: readiness.zR, factor: readiness.fR, served: readiness.fR });
    const cleanPayload = clean.respond({ zoom: 13, factor: 16, served: 16 });
    clean.endAt(cleanPayload);
    const ok = await foldOf(clean, 13);
    expect(ok.answer, 'the readiness read is not a drawn request').toBe(16);
    expect(ok.histories).toEqual([16]);

    // ── A readiness read has NO viewport bbox, so the real recorder resolves NO surface for it
    // (`e.surface == null`); the fold attributes it to the drawer by the product's own (fR, zR) identity instead of
    // refusing it, and a map-dialog window EXCLUDES it (readiness is the drawer's alone).
    const realShape = drawerHoldsSixteenScene();
    realShape.respond({ zoom: readiness.zR, factor: readiness.fR, served: readiness.fR, surface: null });
    const realShapePayload = realShape.respond({ zoom: 13, factor: 16, served: 16 });
    realShape.endAt(realShapePayload);
    const realOk = await foldOf(realShape, 13);
    expect(realOk.answer, 'an unattributed readiness read belongs to the drawer').toBe(16);
    const dialogShape = new FoldScene();
    dialogShape.surface('open', 'map-dialog');
    dialogShape.mode('after', 'max');
    dialogShape.respond({ zoom: readiness.zR, factor: readiness.fR, served: readiness.fR, surface: null }); // the drawer's
    dialogShape.readZoom(13);
    const dialogPayload = dialogShape.respond({ zoom: 13, factor: 8, served: 8, surface: 'map-dialog' });
    dialogShape.endAt(dialogPayload);
    // A map-dialog window: the drawer's readiness read is EXCLUDED (it is not this surface's request) and the
    // dialog's own entry stands. If the readiness read were NOT excluded it would be unattributable and the fold
    // would refuse, so the answer is the discriminator.
    const dialogFold = await foldOf(dialogShape, 13, { surface: 'map-dialog' });
    expect(dialogFold.answer, 'the drawer readiness read is excluded from a map-dialog window').toBe(8);

    // ── The surface ALSO read zR: the entry may be a drawn request at that zoom, so the fold carries both.
    const ambiguous = drawerHoldsSixteenScene();
    ambiguous.readZoom(readiness.zR);
    ambiguous.respond({ zoom: readiness.zR, factor: readiness.fR, served: readiness.fR });
    const ambiguousPayload = ambiguous.respond({ zoom: 13, factor: 16, served: 16 });
    ambiguous.endAt(ambiguousPayload);
    const ambiguousErr = await foldOf(ambiguous, 13).then(() => null, (err: unknown) => err);
    expect(ambiguousErr).toBeInstanceOf(InconclusiveStep);
    expect(String((ambiguousErr as Error).message)).toContain('HISTORY-UNCONVERGED');
    expect(String((ambiguousErr as Error).message), 'both histories are carried').toContain('[8,16]');
  }, 30000);

  it('a mount mark inside the window gives HISTORY-REMOUNT, and a window opened at z16 answers the cold 1', async () => {
    // ── REMOUNT: the product's history restarts on a fresh mount, so a mount mark strictly inside the window makes
    // the history unattributable.
    const remount = drawerHoldsSixteenScene();
    remount.mount('list');
    const remountPayload = remount.respond({ zoom: 13, factor: 16, served: 16 });
    remount.endAt(remountPayload);
    const remountErr = await foldOf(remount, 13).then(() => null, (err: unknown) => err);
    expect(remountErr).toBeInstanceOf(InconclusiveStep);
    expect(String((remountErr as Error).message)).toContain('HISTORY-REMOUNT');
    expect(String((remountErr as Error).message)).toContain('falls inside the drawer window');

    // ── NO CARRY-OVER: an earlier mount held 8, then the step's surface mounts at z16. The fold starts each
    // window with NO history, so it answers the COLD product's 1 at z16 — not the carried-over 8.
    const fresh = new FoldScene();
    fresh.surface('open'); // the EARLIER mount
    fresh.mode('after', 'max');
    fresh.readZoom(14);
    fresh.respond({ zoom: 14, factor: 1, served: 8 }); // a history of 8 on the earlier mount
    fresh.mount('close');
    fresh.surface('open'); // the step's own mount, which IS this window's start
    fresh.mode('after', 'max');
    fresh.readZoom(16);
    const freshPayload = fresh.respond({ zoom: 16, factor: 1, served: 1 });
    fresh.endAt(freshPayload);
    const cold = await foldOf(fresh, 16);
    expect(cold.answer, 'the fresh window answers the cold product’s 1 at z16').toBe(1);
    // NEGATIVE CONTROL: a fold that carried the earlier mount's 8 over would hold it at z16 (the window [15.5, 16.5]
    // overlaps 8's band [12.78, 15.78]) — so the reset is observable, not a coincidence.
    const { vizgridFactorForZoom } = await loadVizgridWire();
    expect(vizgridFactorForZoom({ zoom: 16, factors: TIER_FACTORS, current: 8, hysteresisZoom: HYSTERESIS, switchCssPx: SWITCH_CSS_PX })).toBe(8);
  }, 30000);

  it('every named route throws InconclusiveStep and BOTH suites map it to exit 2', () => {
    // The three routes are thrown as `InconclusiveStep` (asserted by the `rejects.toBeInstanceOf` arms above); the
    // suite's mapping is the other half. This checks both suites (a check of presence-paint alone could not fail
    // on a regression in the pdf-report-layout mapping), and requires the three parts of the mapping together (the
    // class catch, the no-verdict recording, and an exit 2 keyed on that recording) plus the harness's own
    // named-route constants.
    const mappingOffenders = (src: string): string[] => {
      const out: string[] = [];
      if (!/err instanceof InconclusiveStep/.test(src)) out.push('no `err instanceof InconclusiveStep` catch');
      if (!/inconclusive\.push\(/.test(src)) out.push('the catch does not record the no-verdict');
      if (!/inconclusive\.length/.test(src)) out.push('no `inconclusive.length` guard');
      if (!/process\.exit\(2\)/.test(src)) out.push('no `process.exit(2)`');
      return out;
    };
    for (const rel of ['tests/e2e/presence-paint.e2e.mjs', 'tests/e2e/pdf-report-layout.e2e.mjs']) {
      const suite = read(rel);
      expect(mappingOffenders(suite), `${rel} must map the named routes to exit 2`).toEqual([]);
      // POSITIVE CONTROL: the file really is the suite (not an empty read).
      expect(suite, `${rel} must be the suite`).toMatch(/RESULT: INCONCLUSIVE/);
    }
    // NEGATIVE CONTROL: a suite that fails the step instead of recording a no-verdict is REPORTED.
    expect(mappingOffenders('catch (err) { failed = true; }')).not.toEqual([]);
    // The harness itself names all three routes and throws them as `InconclusiveStep` (the behavioural arms above
    // are the proof; this pins that the named constants exist in ONE place).
    const harness = read('tests/e2e/vizgridWire.mjs');
    for (const route of ['HISTORY-UNATTRIBUTABLE', 'HISTORY-UNCONVERGED', 'HISTORY-REMOUNT']) {
      expect(harness, `${route} is named in the harness`).toContain(route);
    }
  });
});

describe('the fold is the product rule at a synthetic hysteresis, not the cold rule', () => {
  it('a synthetic hysteresis of 3 holds factor 1 through the descent, and the answer is DERIVED from the product rule', async () => {
    // The descent (z16, z15, z14, z13 at Max) under a synthetic hysteresis of 3. The
    // expectation is not asserted by hand: the held-factor path at renderBands.ts runs through
    // `vizgridFactorForZoom`, whose 2 CSS px draw floor voids a held factor whose cell is under it. So the guard
    // derives the answer from the product rule at the fold's own history and only then shows it differs from the
    // cold answer, which is the observable difference between the fold and the cold rule.
    const H = 3;
    const s = new FoldScene();
    s.surface();
    s.mode('after', 'max');
    for (const z of [16, 15, 14]) {
      s.readZoom(z);
      // The Max-native request at each of these zooms: native is drawable (4.66 / 2.33 / 1.17 device px), so the
      // product asks native and writes Auto's answer at that zoom. At z14 Auto's answer is already null (the 1x cell
      // is 1.17 CSS px, under the 2 CSS px floor), so the history is left unchanged.
      s.respond({ zoom: z, factor: 1, served: 1 });
    }
    s.readZoom(13);
    const payload = s.respond({ zoom: 13, factor: 1, served: 1 }); // the forced Max request at z13
    s.endAt(payload);

    const fold = await foldOf(s, 13, { hysteresisZoom: H });
    const { vizgridFactorForZoom, vizgridCellCssPx } = await loadVizgridWire();
    // The history the fold carried: 1, held from the z16 mount through the descent.
    expect(fold.histories, 'the synthetic hysteresis holds 1 through the descent').toEqual([1]);
    // THE DERIVED EXPECTATION: the product's own step rule at that history (never a literal 1).
    const derived = vizgridFactorForZoom({ zoom: 13, factors: TIER_FACTORS, current: fold.histories[0], hysteresisZoom: H, switchCssPx: SWITCH_CSS_PX });
    expect(fold.answer, 'the fold’s answer IS the product rule at the folded history').toBe(derived);
    // The held factor 1 at z13 is VOIDED by the product's own 2 CSS px draw floor, so the derived answer is the
    // zoom floor (null), not 1. The guard records which outcome the product rule gives instead of asserting 1.
    expect(vizgridCellCssPx(1, 13) < 2, 'the held 1x cell at z13 is under the product’s 2 CSS px draw floor').toBe(true);
    expect(fold.answer, 'the derived answer at the synthetic hysteresis').toBeNull();

    // THE OBSERVABLE DIFFERENCE: the COLD answer at z13 is 8, so the fold and the cold rule disagree.
    const cold = await expectedResolution({ zoom: 13, devicePixelRatio: 1, tierFactors: TIER_FACTORS, switchCssPx: SWITCH_CSS_PX, hysteresisZoom: H });
    expect(cold.factor, 'the cold rule at z13 answers 8').toBe(8);
    expect(fold.answer, 'and the fold does not answer the cold rule').not.toBe(cold.factor);
  }, 30000);
});
