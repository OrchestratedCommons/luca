// SPDX-License-Identifier: Apache-2.0

// Static rules about the presence-paint suite source: the cell-scoped held form, the fold-sourced forced expectation,
// the canvas-clipped census, and the earlier suite defects that stay held.

import { describe, expect, it } from 'vitest';
import { HARNESS, SUITE, expectCalls, read, stripComments } from './vizgridSuitePresencePaint.testSupport';

// ── 6. the GLOBAL held form is CELL-SCOPED ────────────────────────────────────────────────────

/**
 * The cell-scoped static rule as ONE function: an `expect(...)` call that counts the WHOLE-CANVAS at-authored pixels
 * (`s.atAuthored`) is the vacuous form — the footprint veil and the mapped-area edge fringe can
 * satisfy it without a single cell painting. The cell-scoped form asserts `census.painted === census.union` (the
 * pixels INSIDE the positive cells' projected rectangles) and `census.unpainted` (the per-positive-cell arm).
 */
function rawAtAuthoredExpectations(src: string): string[] {
  return expectCalls(src)
    .filter((call) => /\batAuthored\b/.test(call))
    .map((call) => call.replace(/\s+/g, ' ').trim().slice(0, 140));
}

/** The parts of the cell-scoped shape the suite must carry: the pure census is DEFINED and CALLED, and BOTH arms are
 *  asserted — the per-positive-cell `unpainted` arm and the cell-scoped count (`census.painted` against
 *  `census.union`). */
function cellScopedHeldForm(src: string): { definesCensus: boolean; callsCensus: boolean; assertsPerCell: boolean; assertsScopedCount: boolean } {
  const stripped = stripComments(src);
  const calls = expectCalls(src);
  return {
    definesCensus: /function\s+cellCensus\s*\(/.test(stripped),
    callsCensus: (stripped.match(/cellCensus\s*\(/g) || []).length >= 2, // the definition + at least one call
    assertsPerCell: calls.some((call) => /census\.unpainted/.test(call)),
    assertsScopedCount: calls.some((call) => /census\.painted/.test(call)),
  };
}

/** The SOURCE of a top-level `function NAME(...) { ... }` declaration, read with BALANCED BRACES so the guard
 *  exercises the SUITE'S OWN function instead of a copy that can drift from it. */
function functionSource(src: string, name: string): string | null {
  const stripped = stripComments(src);
  const at = stripped.search(new RegExp(`function\\s+${name}\\s*\\(`));
  if (at < 0) return null;
  const open = stripped.indexOf('{', at);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < stripped.length; i++) {
    if (stripped[i] === '{') depth += 1;
    else if (stripped[i] === '}') {
      depth -= 1;
      if (depth === 0) return stripped.slice(at, i + 1);
    }
  }
  return null;
}

interface CellCensus {
  painted: number;
  union: number;
  perCell: number[];
  unpainted: number[];
}

describe('presence-paint holds the global form to the cell rectangles', () => {
  it('the global held form counts only inside the cells and every positive cell paints', () => {
    const src = read(SUITE);

    // POSITIVE CONTROL: the expect population is not empty, so the empty offender list below is a real sweep.
    expect(expectCalls(src).length, 'the F1 rule has expectations to check').toBeGreaterThan(0);
    // no expectation counts the WHOLE-CANVAS at-authored pixels any more.
    expect(rawAtAuthoredExpectations(src), 'F1: no whole-canvas atAuthored expectation').toEqual([]);
    // and the cell-scoped shape is present in full.
    expect(cellScopedHeldForm(src), 'F1: the pure census is defined, called and asserted on both arms').toEqual({
      definesCensus: true,
      callsCensus: true,
      assertsPerCell: true,
      assertsScopedCount: true,
    });

    // NEGATIVE CONTROL: the pre-fix whole-canvas form is REPORTED by the same rule ...
    expect(rawAtAuthoredExpectations("expect(s.atAuthored >= exp.positives, 'painted >= positives');")).not.toEqual([]);
    // ... while the cell-scoped expectation is not.
    expect(rawAtAuthoredExpectations("expect(held.census.painted === held.census.union, 'inside the cells');")).toEqual([]);
    // NEGATIVE CONTROL: a suite that asserts only the count and drops the per-cell arm is REPORTED ...
    expect(cellScopedHeldForm("expect(held.census.painted === held.census.union);").assertsPerCell).toBe(false);
    // ... and a suite with no census at all fails the definition arm.
    expect(cellScopedHeldForm('expect(1).toBe(1);').definesCensus).toBe(false);

    // The suite's own census, extracted and run (a pure-function unit check). The rule is shown to
    // REFUSE a count over pixels OUTSIDE the rectangles, and to FAIL a dropped positive cell even though a total
    // was painted.
    const source = functionSource(src, 'cellCensus');
    expect(source, 'the suite defines the pure cellCensus').not.toBeNull();
    const census = new Function(`return (${source});`)() as (pixels: number[][], rects: number[][]) => CellCensus;
    const rects = [[0, 0, 2, 2], [10, 10, 12, 12]];
    // every positive cell paints -> every pixel of the 8-pixel union is painted and no cell is unpainted.
    expect(census([[0, 0], [11, 11]], rects)).toEqual({ painted: 2, union: 8, perCell: [1, 1], unpainted: [] });
    // ONLY pixels OUTSIDE the rectangles (the edge-line fringe / the veil): the count INSIDE is 0 -> REFUSED.
    const outside = census([[5, 5], [20, 20]], rects);
    expect(outside.painted, 'a count over pixels outside the rectangles is refused').toBe(0);
    expect(outside.union).toBe(8);
    expect(outside.unpainted).toEqual([0, 1]);
    // a DROPPED positive cell (the second rectangle holds nothing) -> the per-cell arm reports it.
    const dropped = census([[0, 0], [20, 20]], rects);
    expect(dropped.perCell).toEqual([1, 0]);
    expect(dropped.unpainted, 'a dropped positive cell fails the per-cell arm').toEqual([1]);
    expect(dropped.painted, 'and the union arm is short of the union').toBeLessThan(dropped.union);
  });
});

// ── 7. the forced step's expectation is the FOLD's, computed AFTER its own payload, over a surface window ─

/** The argument text of every `NAME(` CALL in `src` (never the `function NAME(` definition), read with BALANCED
 *  parentheses; comments stripped first. */
function callSites(src: string, name: string): Array<{ at: number; args: string }> {
  const stripped = stripComments(src);
  const out: Array<{ at: number; args: string }> = [];
  const re = new RegExp(`\\b${name}\\s*\\(`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped))) {
    if (/function\s+$/.test(stripped.slice(Math.max(0, m.index - 9), m.index))) continue; // the definition
    const from = m.index + m[0].length;
    let depth = 0;
    for (let i = from - 1; i < stripped.length; i++) {
      const c = stripped[i];
      if (c === '(') depth += 1;
      else if (c === ')') {
        depth -= 1;
        if (depth === 0) {
          out.push({ at: m.index, args: stripped.slice(from, i) });
          break;
        }
      }
    }
  }
  return out;
}

/**
 * The literal rule as ONE function: an `expect(...)` whose condition compares a factor-ish quantity with a
 * NUMERIC LITERAL is a hand-asserted expected factor. The rule's answer comes from the fold, so a literal here would
 * keep passing after the served rule changed — exactly the second oracle the fold replaces.
 */
function literalExpectedFactors(src: string): string[] {
  return expectCalls(src)
    .filter((call) => /(?:factor|served|answer)\b[^\n;]{0,60}?(?:===|==)\s*\d/.test(call))
    .map((call) => call.replace(/\s+/g, ' ').trim().slice(0, 140));
}

/**
 * The window rule as ONE function: a fold call must carry a SURFACE WINDOW — the surface's `windowStart` AND
 * the step's own `payload` (the window's end). A fold call with neither is a route-only fold over
 * every recorded response, which folds a different map's answer into this step's history.
 */
function foldsWithoutWindow(src: string): string[] {
  return callSites(src, 'foldedAnswer')
    .filter((c) => !/\bwindowStart\b/.test(c.args) || !/\bpayload\b/.test(c.args))
    .map((c) => `a fold call with no surface window: foldedAnswer(${c.args.replace(/\s+/g, ' ').trim().slice(0, 120)})`);
}

/**
 * The order rule as ONE function: a fold call must come AFTER the step's own `requireStepPayload`, because the
 * product computes its request from the history it already held — a fold computed before the payload could include
 * the very answer it is predicting.
 */
function foldsBeforePayload(src: string): string[] {
  const stripped = stripComments(src);
  const out: string[] = [];
  for (const c of callSites(src, 'foldedAnswer')) {
    const stepAt = stripped.lastIndexOf('await step(', c.at);
    if (stepAt < 0) {
      out.push(`foldedAnswer at offset ${c.at} is outside a step (no payload to end its window)`);
      continue;
    }
    if (!/requireStepPayload\s*\(/.test(stripped.slice(stepAt, c.at))) {
      out.push(`foldedAnswer at offset ${c.at}: no requireStepPayload before the fold (the expectation must be computed AFTER its own payload)`);
    }
  }
  return out;
}

describe('presence-paint takes the forced expectation from the fold, after its payload', () => {
  it('no expected factor is a literal, every fold carries a surface window, and every fold follows its payload', () => {
    const src = read(SUITE);

    // the suite reaches the ONE fold through its own thin wrapper, which really calls the harness fold.
    const stripped = stripComments(src);
    expect(stripped, 'the suite calls the harness fold').toMatch(/foldSurfaceHistory\s*\(/);
    expect(stripped, 'and reaches it through the step wrapper').toMatch(/function foldedAnswer\s*\(/);
    // the served switch and hysteresis are passed to the harness (the derived expectation comes from the SERVED rule).
    expect(stripped).toMatch(/switchCssPx:\s*SWITCH_CSS_PX/);
    expect(stripped).toMatch(/hysteresisZoom:\s*HYSTERESIS_ZOOM/);
    // the SERVED switch and hold window are READ INSIDE the setup try from /api/meta, never assumed.
    expect(stripped, 'the served switch is read from /api/meta inside the setup try').toMatch(/SWITCH_CSS_PX\s*=\s*meta\.render_bands\?\.\[0\]\?\.cell_px/);
    expect(stripped, 'the served hold window is read from /api/meta inside the setup try').toMatch(/HYSTERESIS_ZOOM\s*=\s*meta\.hysteresis_zoom/);
    // the fold call sites are the population the two rules below check.
    expect(callSites(src, 'foldedAnswer').length, 'the AC-5 rules have fold calls to check').toBeGreaterThan(0);

    // ── no literal expected factor.
    expect(literalExpectedFactors(src), 'AC-5: no expected factor is a literal').toEqual([]);
    // NEGATIVE CONTROL: a hand-asserted expected factor is REPORTED by the same rule ...
    expect(literalExpectedFactors("expect(Number(payload.factor) === 8, 'the request asks 8');")).not.toEqual([]);
    expect(literalExpectedFactors("expect(outcome.served === 16, 'served 16');")).not.toEqual([]);
    // ... while a comparison against the harness's own answer is clean.
    expect(literalExpectedFactors('expect(Number(payload.factor) === Number(folded.answer), "asks the folded factor");')).toEqual([]);

    // ── every fold carries a surface window.
    expect(foldsWithoutWindow(src), 'AC-5: a fold call with no surface window').toEqual([]);
    // NEGATIVE CONTROL: the route-only fold (no window, no payload) is REPORTED by the same rule.
    expect(foldsWithoutWindow("const h = await foldedAnswer({ zoom: 13, mode: 'max' });")).not.toEqual([]);
    expect(foldsWithoutWindow("const h = await foldedAnswer({ windowStart, zoom: 13, mode: 'max' });")).not.toEqual([]);
    // ... while a call carrying both ends of the window is clean.
    expect(foldsWithoutWindow('const h = await foldedAnswer({ windowStart, payload, zoom: 13, mode: "max" });')).toEqual([]);

    // ── every fold follows its own payload.
    expect(foldsBeforePayload(src), 'AC-5: the forced expectation must be computed AFTER its payload').toEqual([]);
    // NEGATIVE CONTROL: a step that folds BEFORE selecting its payload is REPORTED ...
    const early = [
      "await step('x', async () => {",
      '  const h = await foldedAnswer({ windowStart, payload: null, zoom: 13, mode: "max" });',
      "  const p = await requireStepPayload(payloads, 'x', 0, { route: 'global', zoom: 13 });",
      '});',
    ].join('\n');
    expect(foldsBeforePayload(early)).not.toEqual([]);
    // ... and the correct order is clean under the same rule.
    const ordered = [
      "await step('x', async () => {",
      "  const p = await requireStepPayload(payloads, 'x', 0, { route: 'global', zoom: 13 });",
      '  const h = await foldedAnswer({ windowStart, payload: p, zoom: 13, mode: "max" });',
      '});',
    ].join('\n');
    expect(foldsBeforePayload(ordered)).toEqual([]);
  });
});

// ── 8. the census clips to the canvas extent and never passes on a vacuous payload ────────────────────

describe('the census clips to the canvas and refuses a vacuous payload', () => {
  it('cellRects clips each rectangle to the canvas, drops the off-canvas ones, and the vacuous case exits 2 by name', () => {
    const src = read(SUITE);
    const stripped = stripComments(src);
    // the suite really clips (through the two extracted helpers) and names the vacuous refusal.
    expect(stripped, 'cellRects clips through onCanvasRects').toMatch(/onCanvasRects\s*\(/);
    expect(stripped, 'the vacuous refusal is the named line').toMatch(/no on-canvas positive cell/);
    expect(stripped, 'and it is an InconclusiveStep, never a FAIL and never a PASS').toMatch(/throw new InconclusiveStep\(`PRECONDITION-NOT-PRODUCED \$\{stepName\} - no on-canvas positive cell/);

    // THE SUITE'S OWN FUNCTIONS, EXTRACTED AND RUN.
    const clipSrc = functionSource(src, 'clipCellRect');
    const listSrc = functionSource(src, 'onCanvasRects');
    expect(clipSrc, 'the suite defines clipCellRect').not.toBeNull();
    expect(listSrc, 'the suite defines onCanvasRects').not.toBeNull();
    const clip = new Function(`return (${clipSrc});`)() as (r: number[], w: number, h: number) => number[] | null;
    // `onCanvasRects` calls `clipCellRect`, so the extracted clip function is bound into its scope — the SUITE's own
    // two functions run together, never a copy that can drift from them.
    const list = new Function('clipCellRect', `return (${listSrc});`)(clip) as (r: number[][], w: number, h: number) => number[][];

    // a PARTLY off-canvas rectangle keeps only its on-canvas part (zero inclusive, width/height exclusive).
    expect(clip([-5, -5, 3, 3], 10, 10)).toEqual([0, 0, 3, 3]);
    expect(clip([8, 8, 20, 20], 10, 10)).toEqual([8, 8, 10, 10]);
    // a FULLY off-canvas rectangle is dropped.
    expect(clip([20, 20, 30, 30], 10, 10)).toBeNull();
    expect(clip([-30, -30, -20, -20], 10, 10)).toBeNull();
    // an ALL-off-canvas payload keeps NO rectangle — the vacuous case the suite refuses by name.
    expect(list([[20, 20, 30, 30], [-5, -5, -1, -1]], 10, 10)).toEqual([]);
    expect(list([[0, 0, 2, 2], [20, 20, 30, 30]], 10, 10)).toEqual([[0, 0, 2, 2]]);

    // The unclipped variant is reported: the suite's OWN census over the UNCLIPPED rectangles has a
    // union larger than the painted count, so a correct build would FAIL; the clipped list agrees.
    const censusSrc = functionSource(src, 'cellCensus');
    expect(censusSrc, 'the suite defines cellCensus').not.toBeNull();
    const census = new Function(`return (${censusSrc});`)() as (p: number[][], r: number[][]) => { painted: number; union: number };
    const painted = [[0, 0], [1, 0], [0, 1], [1, 1]];
    const unclipped = [[0, 0, 2, 2], [20, 20, 30, 30]];
    const unclippedCensus = census(painted, unclipped);
    expect(unclippedCensus.union, 'the unclipped union counts the off-canvas cell').toBeGreaterThan(unclippedCensus.painted);
    const clippedCensus = census(painted, list(unclipped, 10, 10));
    expect(clippedCensus.union, 'the clipped union is exactly the painted count').toBe(clippedCensus.painted);
  });
});

// ── 9. earlier suite defects, each held by a named assertion ──────────────────────────────

const PDF_SUITE = 'tests/e2e/pdf-report-layout.e2e.mjs';

/** A vitest-style matcher chained on the suites' LOCAL `expect(cond, msg)` helper. The matcher sits
 *  AFTER the call's balanced closing paren, so the reading follows the call to its end first. */
function chainedMatchers(src: string): string[] {
  const stripped = stripComments(src);
  const out: string[] = [];
  const re = /\bexpect\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped))) {
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < stripped.length; i++) {
      const c = stripped[i];
      if (c === '(') depth += 1;
      else if (c === ')') {
        depth -= 1;
        if (depth === 0) {
          const after = stripped.slice(i + 1, i + 40);
          if (/^\s*\.\s*(?:toBe|toEqual|toContain|toMatch|toThrow)\b/.test(after)) {
            out.push(`${stripped.slice(m.index, i + 1).replace(/\s+/g, ' ').trim()}${after.split(/[\n;]/)[0].trim()}`.slice(0, 140));
          }
          break;
        }
      }
    }
  }
  return out;
}

/** A `requireStepPayload` filter that names a numeric literal factor (never selected by the answer). */
function literalSelectionFilters(src: string): string[] {
  return callSites(src, 'requireStepPayload')
    .filter((c) => /factor\s*:\s*\d/.test(c.args))
    .map((c) => `a payload selected by a literal factor: requireStepPayload(${c.args.replace(/\s+/g, ' ').trim().slice(0, 100)})`);
}

describe('the earlier suite blockers stay held', () => {
  it('both served-build suites hold those blockers by a named assertion', () => {
    const suites = [SUITE, PDF_SUITE];
    for (const rel of suites) {
      const src = read(rel);
      const stripped = stripComments(src);
      // no vitest matcher is chained on the suites' LOCAL `expect(cond, msg)`.
      expect(chainedMatchers(src), `${rel}: no chained matcher on the local expect`).toEqual([]);
      // the envelope outcome is a THROWN InconclusiveStep, never a PASS.
      expect(stripped, `${rel}: the envelope outcome is routed to the named INCONCLUSIVE`).toMatch(/throw new InconclusiveStep\(preconditionNotProducedMessage\(/);
      // the payload is selected by its watermark, never by the expected answer.
      expect(stripped, `${rel}: requireStepPayload takes a watermark`).toMatch(/requireStepPayload\([\s\S]{0,240}after/);
      expect(literalSelectionFilters(src), `${rel}: never selected by the expected factor`).toEqual([]);
      // the harness removes its temp bundle (no leak per run).
      expect(stripComments(read(HARNESS)), 'the loader removes its temp bundle').toMatch(/fs\.rmSync\(outDir/);
    }

    // the forced reason is DERIVED from the rule's own reason, in EACH suite's own shape.
    expect(stripComments(read(SUITE)), 'presence-paint selects the copy from the derived reason').toMatch(/reason\s*===\s*['"]envelope['"]\s*\?\s*RES_COPY\.envelopeReason\s*:\s*RES_COPY\.subPixelReason/);
    expect(stripComments(read(PDF_SUITE)), 'pdf-report-layout looks the copy up by the derived reason').toMatch(/REASON_COPY\[outcome\.reason\]/);

    // the dead independently-built request path is GONE from the presence-paint suite.
    expect(stripComments(read(SUITE)), 'the legacy grid()/gridUrl/gridCache helpers are gone').not.toMatch(/\bgridUrl\b|\bgridCache\b/);
    // a mode change ALWAYS settles, not only when the chooser had to zoom.
    expect(stripComments(read(SUITE)), 'setMode settles unconditionally').toMatch(/async function setMode[\s\S]{0,400}await settle\(\)/);
    // the zoom-in assertion is the one route's.
    expect(stripComments(read(SUITE)), 'the z8 zoom-in assertion is on the only route').toMatch(/if \(z <= 8\) \{/);
    // only a VISIBLE forced-reason node answers for a step.
    expect(stripComments(read(SUITE)), 'readForcedReason skips hidden nodes').toMatch(/isVisible\(\)[\s\S]{0,4}continue/);
    // a null pitch prints as `n/a`, never a TypeError.
    expect(stripComments(read(SUITE)), 'the pitch is guarded').toMatch(/pitchText\s*=\s*\(pitch\)\s*=>\s*\(pitch == null \? 'n\/a'/);
    // the veil alpha is checked in code, never from a PR description.
    expect(stripComments(read(SUITE)), 'the veil alpha is asserted outside the authored window in code').toMatch(/VEIL_ALPHA_255/);
    // the native factor comes from the product, never a literal.
    expect(stripComments(read(SUITE)), 'the native factor is read from the product').toMatch(/WIRE\.nativeFactorOf\(TIER_FACTORS\)/);

    // NEGATIVE CONTROLS: each rule is shown able to FAIL on its own wrong variant.
    expect(chainedMatchers("expect(payload.factor === 8, 'x').toBe(true);")).not.toEqual([]);
    expect(literalSelectionFilters("await requireStepPayload(payloads, 'x', 0, { route: 'global', zoom: 13, factor: 8 });")).not.toEqual([]);
  });
});
